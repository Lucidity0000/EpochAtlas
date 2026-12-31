// Import only immutable metadata and object references. Never import native
// paths, permissions, local jobs, launch commands, settings or authentication.
import { randomUUID } from 'node:crypto'
import { readVerified, getStore, hash, PART, requireThat as check } from './archive-store.mjs'
import { derive, plan } from './formulas.mjs'
import { projectBrief } from './analytics.mjs'
import { validMetricKey, validMetricValue } from './measurements.mjs'

const digest = (x) => hash(JSON.stringify(x))
const validID = (v) =>
  typeof v === 'string' &&
  /^[a-zA-Z0-9][\w.:-]{0,179}$/.test(v) &&
  !['prototype', 'constructor', '__proto__'].includes(v)
const only = (record, keys) =>
  Object.fromEntries(
    keys
      .split(' ')
      .filter((k) => record[k] != null)
      .map((k) => [k, record[k]]),
  )
const hex = (h) => /^[0-9a-f]{64}$/.test(h)
const size = (n) => Number.isSafeInteger(n) && n >= 0
const text = (v) => (typeof v === 'string' ? v : undefined)
const entries = (v) => (Array.isArray(v) ? v : [])
const clean = (raw) => {
  const data = JSON.parse(raw, (k, v) => {
    check(!['__proto__', 'prototype', 'constructor'].includes(k), 'Unsafe catalog field')
    return v
  })
  return data
}
function requireObject(o, limit) {
  check(
    o && validID(o.id) && size(o.size) && o.size <= limit && hex(o.sha256),
    'Invalid archive object reference',
  )
}
async function readManifest(store, receipt, drive) {
  requireObject(receipt.object, 32 * 1024 * 1024)
  const manifest = clean(await readVerified(store, receipt.object))
  check(
    manifest.schema === 1 && validID(manifest.id) && validID(manifest.project) && receipt.id === manifest.id,
    'Unsupported or mismatched manifest',
  )
  check(Array.isArray(manifest.files) && Array.isArray(manifest.dependencies), 'Malformed file index')
  for (const f of manifest.files) {
    check(
      validID(f.id) &&
        hex(f.sha256) &&
        size(f.size) &&
        typeof f.name === 'string' &&
        typeof f.relative === 'string' &&
        f.relative.split('/').every((x) => x && x !== '.' && x !== '..' && !/[\\:]/.test(x)) &&
        Array.isArray(f.parts) &&
        f.parts.every((o) => {
          requireObject(o, PART)
          return true
        }) &&
        f.parts.reduce((n, b) => n + b.size, 0) === f.size,
      'Invalid recovery file',
    )
  }
  return {
    ...only(manifest, 'id schema project created files dependencies'),
    drive,
    object: only(receipt.object, 'id size sha256'),
    bytes: manifest.files.reduce((n, f) => n + f.size, 0),
    verified: false,
    catalogOnly: true,
    name: 'Recovered archive · ' + manifest.id.slice(0, 8),
  }
}
async function readReport(store, a) {
  const descriptor = a.files.find((f) => f.role === 'report' && f.name === 'report.json')
  check(descriptor && descriptor.size <= 32 * 1024 * 1024, 'No supported catalog report')
  const parts = []
  for (const obj of descriptor.parts) parts.push(await readVerified(store, obj))
  const data = Buffer.concat(parts)
  check(data.byteLength === descriptor.size && hash(data) === descriptor.sha256, 'Catalog checksum mismatch')
  const report = clean(data)
  check(report.project && Array.isArray(report.runs) && Array.isArray(report.notes), 'Invalid project report')
  return report
}
// Portable declarations bound the capabilities a newly available copy can restore.
export function refreshPortableCheckpoint(cp) {
  if (!cp.declared) return
  cp.missing = cp.files
    .filter((f) => !(f.status === 'drive' && f.archive) && !(f.status === 'local' && f.path))
    .map((f) => f.name || f.id)
  cp.complete = cp.declared.complete && !cp.missing.length && cp.files.some((f) => f.role === 'weights')
  cp.resumable = cp.complete && cp.declared.resumable && cp.files.some((f) => f.role === 'state')
  cp.inference = cp.complete && cp.declared.inference
}
function metricKey(key) {
  // Older catalogs also accepted record IDs up to 180 characters.
  check(validMetricKey(key) || validID(key), 'Invalid portable metric key')
  return key
}
function versions(record) {
  return Object.fromEntries(
    Object.entries(record).map(([key, version]) => {
      check(Number.isSafeInteger(version) && version > 0, 'Invalid portable metric version')
      return [metricKey(key), version]
    }),
  )
}
function pointRecord(q, reviewed) {
  const mismatches = q.protocolMismatches ?? []
  check(
    Array.isArray(mismatches) &&
      mismatches.every((key) => ['dataset', 'split', 'evaluation', 'unknown'].includes(key)),
    'Invalid observation protocol',
  )
  return {
    ...only(q, 'id step time epoch checkpoint'),
    ...(size(q.sourceIndex) ? { sourceIndex: q.sourceIndex } : {}),
    ...(Number.isFinite(q.elapsed) ? { elapsed: q.elapsed } : {}),
    ...(q.stale === true ? { stale: true } : {}),
    ...(q.versions ? { versions: versions(q.versions) } : {}),
    protocolMismatches: reviewed ? [...new Set(mismatches)] : ['unknown'],
    values: Object.fromEntries(
      Object.entries(q.values || {}).map(([key, value]) => {
        check(validMetricValue(value), 'Invalid portable measurement')
        return [metricKey(key), value]
      }),
    ),
  }
}
function mergeFiles(files, incoming, includeMissing) {
  const byId = new Map(files.map((f) => [f.id, f]))
  for (const f of incoming) {
    const prev = byId.get(f.id)
    if (!prev) {
      if (includeMissing || f.status === 'drive') {
        files.push(f)
        byId.set(f.id, f)
      }
      continue
    }
    if (prev.sha256 && f.sha256) check(prev.sha256 === f.sha256, 'Conflicting file content for ' + f.id)
    if (f.status === 'drive' && prev.status === 'missing' && prev.sha256 === f.sha256) Object.assign(prev, f)
  }
}
function runRecord(raw, archives) {
  check(validID(raw.id) && Array.isArray(raw.checkpoints) && Array.isArray(raw.points), 'Invalid run')
  const run = {
    ...only(raw, 'id config observed seed duration gpuHours vram'),
    ...Object.fromEntries(
      'name experiment brief status parent relation dataset split preprocessing evaluation revision created ended environment'
        .split(' ')
        .filter((k) => text(raw[k]))
        .map((k) => [k, raw[k]]),
    ),
    tags: entries(raw.tags).filter(validID),
    source: 'Portable catalog',
    location: 'Archive',
    files: [],
    checkpoints: [],
    ...(raw.metricVersions ? { metricVersions: versions(raw.metricVersions) } : {}),
    ...(raw.mixedMetrics ? { mixedMetrics: entries(raw.mixedMetrics).map(metricKey) } : {}),
    points: raw.points.map((q) => pointRecord(q, raw.observationProtocol === 1)),
    dependencies: entries(raw.dependencies).filter(validID),
  }
  if (!['completed', 'failed', 'interrupted', 'canceled'].includes(run.status)) run.status = 'interrupted'
  const byCheckpoint = new Map()
  const shared = []
  for (const archive of archives) {
    for (const f of archive.files) {
      if (f.run !== run.id || f.role === 'report') continue
      const file = {
        ...only(f, 'id role size name sha256'),
        archive: archive.id,
        remoteId: archive.object.id,
        status: 'drive',
      }
      if (f.runShared === true && ['config', 'tokenizer'].includes(f.role)) shared.push(file)
      else {
        if (!byCheckpoint.has(f.checkpoint)) byCheckpoint.set(f.checkpoint, [])
        byCheckpoint.get(f.checkpoint).push(file)
      }
    }
  }
  mergeFiles(run.files, shared)
  for (const c of raw.checkpoints) {
    check(validID(c.id), 'Invalid checkpoint ID')
    const files = entries(c.files)
      .filter((f) => validID(f.id) && size(f.size))
      .map((f) => ({ ...only(f, 'id role size name sha256'), status: 'missing' }))
    mergeFiles(files, byCheckpoint.get(c.id) || [])
    const cp = {
      ...only(c, 'id step epoch'),
      declared: {
        complete: c.complete === true,
        resumable: c.resumable === true,
        inference: c.inference === true,
      },
      brief: text(c.brief),
      files,
      dependencies: entries(c.dependencies).filter(validID),
      source: 'Archive manifest',
    }
    refreshPortableCheckpoint(cp)
    run.checkpoints.push(cp)
  }
  return run
}
function noteRecord(n) {
  check(validID(n.id) && typeof n.text === 'string', 'Invalid note')
  const out = only(n, 'id')
  for (const k of ['subject', 'kind', 'author', 'text', 'verdict', 'created', 'supersedes', 'next'])
    if (text(n[k])) out[k] = n[k]
  out.evidence = entries(n.evidence)
    .filter((e) => validID(e.run_id))
    .map((e) =>
      Object.fromEntries(
        Object.entries(
          only(
            e,
            'run_id kind id metric selection epoch step checkpoint observation version score value sha256',
          ),
        ).filter(([_, v]) => Number.isFinite(v) || text(v)),
      ),
    )
  return out
}
function sameLineage(p, source) {
  check(
    (p.portable?.origin || p.id) === source ||
      (!p.portable && !p.runs.length && !p.notes.length && !p.archives.length),
    'Choose an empty project or the matching original project to merge this catalog',
  )
}
function conflict(p, type, local, remote) {
  const key = digest([type, local.id, remote.id, remote.text || remote.brief])
  if (p.portable.conflicts.some((c) => c.id === key)) return
  p.portable.conflicts.push({ id: key, kind: type, local, remote, created: new Date().toISOString() })
}
// Both a receipt and a synced revision can overlap an earlier selection. A
// repeated scalar without an ID is significant, so match occurrences one for
// one against the original set rather than deduplicating the incoming series.
function pointKey(q) {
  if (q.id) return 'id:' + q.id
  const values = Object.keys(q.values)
    .sort()
    .map((key) => [key, q.values[key]])
  return digest([q.step, q.epoch, q.time, q.checkpoint, values])
}
function takePrior(prior, q, portable) {
  const exact = prior.get(pointKey(q))?.pop()
  if (exact || q.id || !portable) return exact
  // RC2 dropped tracker keys from anonymous rows. Only repair an unreviewed
  // row matching the exact subset its reader would have retained.
  const keys = Object.keys(q.values)
  if (keys.every(validID)) return
  const values = Object.fromEntries(keys.filter(validID).map((k) => [k, q.values[k]]))
  const candidates = prior.get(pointKey({ ...q, values }))
  const legacy = candidates?.at(-1)
  if (legacy && (!legacy.protocolMismatches || legacy.protocolMismatches.includes('unknown')))
    return candidates.pop()
}

function restoreSourceOrder(run, notes) {
  // Never infer recording order from epoch, which can repeat or reset.
  const rows = run.points
  if (
    !rows.every((pt) => size(pt.sourceIndex)) ||
    !rows.some((pt, i) => i && pt.sourceIndex < rows[i - 1].sourceIndex)
  )
    return
  const sorted = rows.toSorted((a, b) => a.sourceIndex - b.sourceIndex)
  const positions = new Map(sorted.map((pt, i) => [pt, i]))
  for (const note of notes) {
    for (const e of note.evidence || []) {
      if (e.run_id === run.id && size(e.observationIndex) && e.observationIndex < rows.length)
        e.observationIndex = positions.get(rows[e.observationIndex])
    }
  }
  run.points = sorted
}

// The store recomputes local formulas on write. Check newly imported values
// first, allowing unchanged results to round-trip between linked machines.
function checkFormulas(run, point, formulas) {
  if (!formulas.some(({ key }) => Object.hasOwn(point.values, key))) return
  const copy = { values: { ...point.values } }
  derive({ experiment: run.experiment }, formulas, [copy])
  for (const { key } of formulas)
    check(
      !Object.hasOwn(point.values, key) || copy.values[key] === point.values[key],
      'Incoming ' +
        key +
        ' in ' +
        run.id +
        ' conflicts with a local formula. Review the metric before merging.',
    )
}

function mergeObservations(local, incoming, notes, formulas) {
  const portable = local.source === 'Portable catalog'
  // Each observation was checked against its own source run. A later
  // receipt can have different headers while the retained run stays local.
  const changed = ['dataset', 'split', 'evaluation'].filter((field) => local[field] !== incoming[field])
  if (local.preprocessing !== incoming.preprocessing) changed.push('unknown')
  // Consume matches in source order, including equal readings with distinct evidence.
  const prior = Map.groupBy(local.points.toReversed(), pointKey)
  for (const q of incoming.points) {
    const match = takePrior(prior, q, portable)
    if (!match) {
      checkFormulas(local, q, formulas)
      if (changed.length) q.protocolMismatches = [...new Set([...q.protocolMismatches, ...changed])]
      local.points.push(q)
      continue
    }
    if (!portable) continue
    // A newer export may supply evidence or SDK keys omitted by an older
    // reader. Preserve all existing observations and never rewrite scores.
    let added = false
    for (const [key, value] of Object.entries(q.values)) {
      if (Object.hasOwn(match.values, key)) continue
      match.values[key] = value
      added = true
    }
    if (added) checkFormulas(local, match, formulas)
    if (q.stale) match.stale = true
    if (q.versions) match.versions = { ...q.versions, ...match.versions }
    if (Number.isFinite(q.elapsed)) match.elapsed ??= q.elapsed
    if (size(q.sourceIndex)) match.sourceIndex ??= q.sourceIndex
    if (!q.protocolMismatches.includes('unknown')) {
      const retained = (match.protocolMismatches || []).filter((field) => field !== 'unknown')
      match.protocolMismatches = [...new Set([...retained, ...q.protocolMismatches, ...changed])]
    }
  }
  if (portable) restoreSourceOrder(local, notes)
  const mixed = new Set([...(local.mixedMetrics || []), ...(incoming.mixedMetrics || [])])
  for (const [key, version] of Object.entries(incoming.metricVersions || {})) {
    const previous = local.metricVersions?.[key]
    if (previous != null && previous !== version) mixed.add(key)
    else if (local.source === 'Portable catalog') (local.metricVersions ??= {})[key] = version
  }
  if (mixed.size) local.mixedMetrics = [...mixed]
}
function merge(p, snapshot) {
  const { main, archives, report } = snapshot
  sameLineage(p, main.project)
  const fresh = !p.runs.length && !p.notes.length
  p.portable ||= { origin: main.project, revisions: [], conflicts: [] }
  // Explicitly importing an old receipt again can repair missing measurements.
  // Only refresh existing observations and immutable file references on replay.
  const replay = p.portable.revisions.includes(main.id)
  for (const a of archives) {
    const prior = p.archives.find((z) => z.id === a.id)
    if (prior) check(prior.object.sha256 === a.object.sha256, 'Contradictory archive IDs')
    else p.archives.push(a)
  }
  if (fresh && !replay) {
    for (const k of ['objective', 'brief', 'next', 'metric', 'baseline'])
      if (text(report.project[k])) p[k] = report.project[k]
  }
  for (const metric of entries(report.metrics)) {
    metricKey(metric.key)
    const safe = {
      key: metric.key,
      name: text(metric.name) || metric.key,
      unit: text(metric.unit) || '',
      precision:
        Number.isInteger(metric.precision) && metric.precision >= 0 && metric.precision <= 12
          ? metric.precision
          : 3,
      direction: metric.direction === 'min' ? 'min' : 'max',
      source: 'Portable catalog',
      ...only(metric, 'split aggregation version'),
    }
    const i = p.metrics.findIndex((m) => m.key === metric.key)
    if (i < 0) p.metrics.push(safe)
    else if (fresh && !replay && !p.metrics[i].formula) p.metrics[i] = safe
  }
  const formulas = plan(p.metrics)
  for (const raw of report.runs) {
    const run = runRecord(raw, archives)
    const local = p.runs.find((r) => r.id === run.id)
    if (local) mergeObservations(local, run, p.notes, formulas)
    if (!local) {
      if (replay) continue
      if (formulas.length) for (const point of run.points) checkFormulas(run, point, formulas)
      check(
        !p.runs.some((r) => r.checkpoints.some((c) => run.checkpoints.some((d) => c.id === d.id))),
        'Duplicate checkpoint ID in another run',
      )
      p.runs.push(run)
      continue
    }
    mergeFiles(local.files, run.files)
    if (!replay && local.brief !== run.brief && local.brief && run.brief)
      conflict(p, 'brief', only(local, 'id brief'), only(run, 'id brief'))
    for (const c of run.checkpoints) {
      const existing = local.checkpoints.find((x) => x.id === c.id)
      if (!existing) {
        if (replay) continue
        check(
          !p.runs.some((r) => r !== local && r.checkpoints.some((d) => d.id === c.id)),
          'Duplicate checkpoint ID in another run',
        )
        local.checkpoints.push(c)
        continue
      }
      mergeFiles(existing.files, c.files, !!existing.declared)
      refreshPortableCheckpoint(existing)
    }
  }
  if (replay) return
  for (const raw of report.notes) {
    const note = noteRecord(raw)
    if (note.subject === main.project) note.subject = p.id
    const existing = p.notes.find((n) => n.id === note.id)
    const alternate =
      note.supersedes && p.notes.find((n) => n.supersedes === note.supersedes && n.id !== note.id)
    if (existing?.text === note.text) continue
    if (existing || alternate) conflict(p, 'note', existing || alternate, note)
    else p.notes.push(note)
  }
  for (const plot of entries(report.plots)) {
    if (!validID(plot.id) || p.plots.some((it) => it.id === plot.id)) continue
    p.plots.push({
      id: plot.id,
      name: text(plot.name) || 'Imported plot',
      kind: text(plot.kind) || 'line',
      x: text(plot.x) || 'epoch',
      runs: entries(plot.runs).filter(validID),
      checkpoints: plot.checkpoints ? entries(plot.checkpoints).filter(validID) : undefined,
      metrics: entries(plot.metrics).map(metricKey),
      created: text(plot.created),
    })
  }
  p.portable.revisions.push(main.id)
}
export async function recover(ctx, args, apply) {
  const p = ctx.read()
  const store = getStore(ctx)
  const main = await readManifest(store, args.manifest, p.drive)
  sameLineage(p, main.project)
  const report = await readReport(store, main)
  const archives = [main]
  const missing = []
  check(entries(report.receipts).length <= 250, 'Too many linked manifests. Import them separately.')
  for (const ref of entries(report.receipts)) {
    if (archives.some((a) => a.id === ref.id)) continue
    try {
      const linked = await readManifest(store, ref, p.drive)
      check(linked.project === main.project, 'Wrong project')
      archives.push(linked)
    } catch {
      missing.push(ref.id)
    }
  }
  const snapshot = { main, archives, report }
  const merged = structuredClone(p)
  merge(merged, snapshot)
  const fingerprint = digest([p.drive, p.updated, main.id, archives.map((a) => a.object.sha256)])
  const plan = {
    fingerprint,
    name: text(report.project.name),
    project: main.project,
    archives: archives.length,
    runs: report.runs.length,
    notes: report.notes.length,
    missing,
    conflicts: merged.portable.conflicts.filter((c) => !c.resolution).length,
  }
  if (!apply) return plan
  check(
    args.confirm === true && fingerprint === args.fingerprint,
    'Preview the latest catalog before merging',
  )
  ctx.edit((q) => {
    check(q.updated === p.updated, 'Local project changed. Refresh the preview.')
    merge(q, snapshot)
  })
  return plan
}
export function resolve(ctx, a) {
  return ctx.edit((p) => {
    const c = p.portable?.conflicts.find((c) => c.id === a.id)
    check(c && !c.resolution && ['local', 'remote'].includes(a.choice), 'Choose an unresolved revision')
    if (a.choice === 'remote') {
      if (c.kind === 'note') {
        const proposal = {
          ...c.remote,
          id: randomUUID(),
          supersedes: c.local.id,
          created: new Date().toISOString(),
          author: ctx.actor,
        }
        p.notes.push(proposal)
        if (projectBrief(p)?.id === c.local.id) {
          p.featured = proposal.id
          p.brief = proposal.text
        }
      } else if (c.kind === 'project') {
        check(
          ['objective', 'next', 'brief', 'metric', 'baseline'].includes(c.local.id) &&
            p[c.local.id] === c.local.brief,
          'Project field changed since merge',
        )
        p[c.local.id] = c.remote.brief
      } else {
        const r = p.runs.find((r) => r.id === c.local.id)
        check(r?.brief === c.local.brief, 'Run brief changed since merge')
        r.brief = c.remote.brief
      }
    }
    c.resolution = { choice: a.choice, author: ctx.actor, created: new Date().toISOString() }
    return c.resolution
  })
}

export { clean, readManifest, merge, sameLineage, validID, conflict }
