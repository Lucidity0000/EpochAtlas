// Append-only catalog exchange. The service never uploads a database, a
// machine-local path or weight bytes. Each machine keeps its own storage roots.
import { randomUUID } from 'node:crypto'
import { getStore, hash, readVerified, putPart, requireThat as check } from './archive-store.mjs'
import { merge, readManifest, sameLineage, clean, validID, conflict } from './portable.mjs'
const now = () => new Date().toISOString()
const fingerprint = (o) => hash(JSON.stringify(o))
const channel = (origin) => hash('mlm/project/v1/' + origin)
const running = new Set()
const revisionLimit = 64 * 1024 * 1024
const partLimit = 4 * 1024 * 1024
const assertObject = (o) =>
  check(
    o &&
      validID(o.id) &&
      Number.isSafeInteger(o.size) &&
      o.size >= 0 &&
      o.size <= partLimit &&
      /^[a-f0-9]{64}$/.test(o.sha256),
    'Invalid revision object',
  )
const revisionKey = (ctx) => ctx.home + '/' + ctx.read().id
function inventory(report) {
  return [
    ...report.runs.map((r) => 'run:' + r.id),
    ...report.runs.flatMap((r) => r.checkpoints.map((c) => 'checkpoint:' + c.id)),
    ...report.notes.map((n) => 'note:' + n.id),
    ...report.plots.map((f) => 'plot:' + f.id),
  ]
}
function snapshot(p, origin, build) {
  const report = build(
    p,
    p.runs,
    p.runs.flatMap((r) => r.checkpoints),
    'metadata',
    false,
  )
  report.project.id = origin
  for (const n of report.notes) if (n.subject === p.id) n.subject = origin
  delete report.history
  // Paths often appear in arbitrary configuration strings. Keep only simple
  // scalar settings and exclude path-like values from unattended exchange.
  const config = (obj) =>
    Object.fromEntries(
      Object.entries(obj || {}).filter(
        ([, v]) =>
          typeof v === 'boolean' ||
          typeof v === 'number' ||
          (typeof v === 'string' && v.length <= 128 && !/[\\/@]/.test(v)),
      ),
    )
  for (const r of report.runs) {
    delete r.corrections
    r.config = config(r.config)
    r.observed = config(r.observed)
  }
  const known = inventory(report)
  const removed = (p.catalogSync?.inventory || []).filter((id) => !known.includes(id))
  return { report, removed, known, hash: fingerprint(report) }
}
async function writeRevision(store, stream, revision) {
  const data = Buffer.from(JSON.stringify(revision))
  check(
    data.length <= revisionLimit,
    'Metadata revision exceeds 64 MiB. Export the selected runs separately.',
  )
  const parts = []
  for (let offset = 0; offset < data.length; offset += partLimit) {
    const obj = await putPart(store, data.subarray(offset, offset + partLimit))
    await readVerified(store, obj)
    parts.push(obj)
  }
  const index = Buffer.from(JSON.stringify({ schema: 1, parts, sha256: hash(data) }))
  const ref = await store.appendRevision(stream, index)
  await readVerified(store, ref)
  return ref
}
async function readRevision(store, ref, origin) {
  assertObject(ref)
  const index = clean(await readVerified(store, ref))
  check(
    index.schema === 1 && Array.isArray(index.parts) && index.parts.length <= revisionLimit / partLimit,
    'Invalid revision index',
  )
  const chunks = []
  for (const obj of index.parts) {
    assertObject(obj)
    chunks.push(await readVerified(store, obj))
  }
  const data = Buffer.concat(chunks)
  check(hash(data) === index.sha256, 'Revision checksum mismatch')
  const revision = clean(data)
  check(
    revision.schema === 1 &&
      revision.project === origin &&
      validID(revision.id) &&
      validID(revision.device) &&
      Array.isArray(revision.removed) &&
      Array.isArray(revision.report?.runs) &&
      Array.isArray(revision.report?.notes),
    'Revision does not belong to this project',
  )
  return revision
}
const pointKey = (q) => q.id || fingerprint([q.step, q.epoch, q.time, q.checkpoint, q.values])
function mergeObservations(local, incoming) {
  const before = new Map()
  // Multiplicity matters. Independent evaluations may have identical values.
  for (const q of local.points) {
    const k = pointKey(q)
    before.set(k, (before.get(k) || 0) + 1)
  }
  for (const q of incoming.points) {
    const key = pointKey(q)
    if (before.get(key) > 0) {
      before.set(key, before.get(key) - 1)
      continue
    }
    local.points.push({
      id: validID(q.id) ? q.id : undefined,
      step: q.step,
      epoch: q.epoch,
      time: q.time,
      checkpoint: q.checkpoint,
      values: Object.fromEntries(
        Object.entries(q.values || {}).filter(
          ([k, v]) =>
            validID(k) && (v === null || Number.isFinite(v) || ['NaN', 'Infinity', '-Infinity'].includes(v)),
        ),
      ),
    })
  }
}
function applyRevision(p, revision, archives) {
  const { report } = revision
  if (p.portable?.revisions.includes(revision.id)) return
  const removed = new Set((p.portable?.deletions || []).map((d) => d.target))
  for (const key of p.catalogSync?.removed || []) removed.add(key)
  // A deletion is an explicit retained tombstone. It never triggers a local
  // file operation, even when a remote project no longer references the copy.
  for (const key of revision.removed) if (typeof key === 'string') removed.add(key)
  report.notes = report.notes.filter((n) => !removed.has('note:' + n.id))
  report.runs = report.runs.filter((r) => !removed.has('run:' + r.id))
  report.plots = (report.plots || []).filter((pl) => !removed.has('plot:' + pl.id))
  for (const r of report.runs) r.checkpoints = r.checkpoints.filter((c) => !removed.has('checkpoint:' + c.id))
  const project = report.project
  const base = revision.base || {}
  if (p.runs.length || p.notes.length) {
    for (const k of ['objective', 'next', 'brief', 'metric', 'baseline']) {
      if (typeof project[k] !== 'string' || p[k] === project[k]) continue
      if (base[k] === fingerprint(p[k] ?? null)) p[k] = project[k]
      else if (base[k] !== fingerprint(project[k]))
        conflict(p, 'project', { id: k, brief: p[k] }, { id: k, brief: project[k] })
    }
  }
  for (const r of report.runs) {
    const local = p.runs.find((x) => x.id === r.id)
    if (!local) continue
    mergeObservations(local, r)
    if (typeof r.brief === 'string' && revision.briefs?.[r.id] === fingerprint(local.brief ?? null))
      local.brief = r.brief
    if (revision.briefs?.[r.id] === fingerprint(r.brief ?? null)) r.brief = local.brief
    if (
      local.source === 'Portable catalog' &&
      ['completed', 'failed', 'canceled', 'interrupted'].includes(r.status)
    )
      local.status = r.status
  }
  merge(p, { main: revision, archives, report })
  for (const target of revision.removed) {
    if (typeof target !== 'string' || !target.match(/^(note|plot|run|checkpoint):[\w.:-]+$/)) continue
    const tombstones = (p.portable.deletions ||= [])
    if (!tombstones.some((z) => z.target === target))
      tombstones.push({ target, revision: revision.id, created: revision.created })
  }
}
function ensureSync(ctx, generation) {
  const p = ctx.read()
  check(
    p.catalogSync?.enabled && p.catalogSync.generation === generation,
    'Synchronization was disabled or reconfigured',
  )
  getStore(ctx, p.catalogSync.drive)
  return p
}
function baseline(report) {
  return {
    base: Object.fromEntries(
      ['objective', 'next', 'brief', 'metric', 'baseline'].map((k) => [
        k,
        fingerprint(report.project[k] ?? null),
      ]),
    ),
    briefs: Object.fromEntries(report.runs.map((r) => [r.id, fingerprint(r.brief ?? null)])),
  }
}
async function cycle(ctx, build) {
  const p = ctx.read()
  const rule = p.catalogSync
  const { origin, device, generation, drive } = rule
  const store = getStore(ctx, drive)
  await store.status()
  const stream = channel(origin)
  const refs = await store.revisions(stream)
  const known = new Set(rule.known || [])
  const pending = refs.filter((r) => !known.has(r.sha256))
  const input = snapshot(p, origin, build)
  const empty = !p.runs.length && !p.notes.length && !p.plots.length
  const send =
    input.hash !== rule.previous && (!empty || !!input.removed.length || (!refs.length && origin === p.id))
  const revisions = []
  const archives = new Map(p.archives.map((a) => [a.id, a]))
  for (const ref of pending) {
    ensureSync(ctx, generation)
    const revision = await readRevision(store, ref, origin)
    check((revision.report.receipts || []).length <= 500, 'Too many linked manifests')
    for (const receipt of revision.report.receipts || []) {
      if (archives.has(receipt.id)) continue
      const archive = await readManifest(store, receipt, drive)
      check(archive.project === origin, 'Incompatible linked archive')
      archives.set(archive.id, archive)
    }
    revisions.push(revision)
    known.add(ref.sha256)
  }
  revisions.sort((a, b) => String(a.created).localeCompare(String(b.created)))
  const added = []
  if (send) {
    ensureSync(ctx, generation)
    const revision = {
      id: randomUUID(),
      schema: 1,
      created: now(),
      project: origin,
      device,
      report: input.report,
      removed: input.removed,
      base: rule.base,
      briefs: rule.briefs,
    }
    const ref = await writeRevision(store, stream, revision)
    known.add(ref.sha256)
    added.push(revision.id)
  }
  ensureSync(ctx, generation)
  const stats = ctx.edit((q) => {
    const state = q.catalogSync
    check(state?.enabled && state.generation === generation, 'Synchronization interrupted')
    const editedWhileSyncing = snapshot(q, origin, build).hash !== input.hash
    state.removed = [...new Set([...(state.removed || []), ...input.removed])]
    for (const revision of revisions) applyRevision(q, revision, [...archives.values()])
    const merged = snapshot(q, origin, build)
    q.portable.revisions.push(...added)
    const result = {
      sent: added.length,
      received: revisions.length,
      at: now(),
      conflicts: q.portable.conflicts.filter((c) => !c.resolution).length,
    }
    Object.assign(state, baseline(editedWhileSyncing ? input.report : merged.report), {
      previous: editedWhileSyncing ? input.hash : merged.hash,
      known: [...known],
      inventory: editedWhileSyncing ? input.known : merged.known,
      status: 'Up to date',
      last: result,
    })
    return result
  })
  if (stats.sent || stats.received) ctx.event('drive.sync', origin, stats)
  return stats
}
export async function syncNow(ctx, build) {
  const key = revisionKey(ctx)
  check(!running.has(key), 'Metadata synchronization is already running')
  check(ctx.read().catalogSync?.enabled, 'Enable metadata synchronization first')
  running.add(key)
  try {
    return await cycle(ctx, build)
  } catch (e) {
    ctx.edit((p) => {
      if (p.catalogSync?.enabled) p.catalogSync.status = 'Unavailable · ' + e.message
    })
    throw e
  } finally {
    running.delete(key)
  }
}
export async function syncCommand(ctx, action, args, build) {
  if (action === 'drive.sync.now') return syncNow(ctx, build)
  if (action === 'drive.sync.disable') {
    ctx.edit((p) => {
      if (p.catalogSync) {
        p.catalogSync.enabled = false
        p.catalogSync.status = 'Paused'
      }
    })
    return { enabled: false }
  }
  const p = ctx.read()
  const origin = String(args.origin || p.portable?.origin || p.id).trim()
  check(validID(origin), 'Use a valid project sync ID')
  sameLineage(p, origin)
  const store = getStore(ctx)
  await store.status()
  const refs = await store.revisions(channel(origin))
  check(
    origin === p.id || p.portable?.origin === origin || refs.length,
    'No revisions for this ID in the connected archive',
  )
  const { report, removed } = snapshot(p, origin, build)
  const digest = fingerprint([p.drive, origin, report, removed, refs.map((o) => o.sha256).sort()])
  const plan = {
    origin,
    report,
    removed,
    destination: p.drive.destination,
    revisions: refs.length,
    fingerprint: digest,
  }
  if (action === 'drive.sync.preview') return plan
  check(
    action === 'drive.sync.enable' && args.confirm === true && args.fingerprint === digest,
    'Review the synchronization preview',
  )
  ctx.edit((q) => {
    check(q.updated === p.updated, 'Project changed. Review the preview again.')
    q.portable ||= { origin, revisions: [], conflicts: [] }
    const prior = q.catalogSync?.origin === origin ? q.catalogSync : {}
    q.catalogSync = {
      ...prior,
      device: prior.device || randomUUID(),
      origin,
      drive: q.drive,
      enabled: true,
      generation: randomUUID(),
      status: 'Connecting',
    }
  })
  return await syncNow(ctx, build)
}
