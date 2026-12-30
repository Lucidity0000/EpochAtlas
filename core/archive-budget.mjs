// A retention rule authorizes only exact manager-created copies listed in the
// reviewed preview. It never adds new paths or reuses a filename after changes.
import { lstatSync, realpathSync, unlinkSync, promises as io } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { hash, requireThat as check, getStore, status } from './archive-store.mjs'

const now = () => new Date().toISOString()
const digest = (v) => hash(JSON.stringify(v))
const listCP = (p) => p.runs.flatMap((r) => r.checkpoints.map((c) => ({ r, c })))
const allFiles = (p) => p.runs.flatMap((r) => [...r.files, ...r.checkpoints.flatMap((c) => c.files)])
const pending = (t) => ['running', 'queued', 'copying', 'starting', 'paused'].includes(t.status)
const active = new Set()

function generation(f) {
  return digest([f.id, f.path, f.identity, f.size, f.mtime, f.sha256, f.archive, f.migration, f.restoredBy])
}
function managerMade(p, f) {
  if (f.migration) {
    const m = p.migrations?.find((m) => m.id === f.migration && m.status === 'completed' && m.verified)
    return m?.files.some(
      (x) => x.to === f.path && x.id === f.id && x.sha256 === f.sha256 && f.managedIdentity === f.identity,
    )
  }
  const t = p.transfers.find(
    (t) => t.kind === 'restore' && t.id === f.restoredBy && t.status === 'completed' && t.verified,
  )
  return t?.restored.some(
    (x) => x.id === f.id && x.sha256 === f.sha256 && x.path === f.path && x.identity === f.identity,
  )
}

function additionalProtections(p, r, c, other, rule, volume) {
  const reasons = []
  const stamp = Date.parse(r.ended || r.created)
  if (rule.days && (!Number.isFinite(stamp) || Date.now() - stamp < rule.days * 86400000))
    reasons.push('Inactivity threshold not met')
  if (p.transfers.some(pending) || p.migrations?.some(pending))
    reasons.push('Another file operation is active')
  if (p.jobs.some((j) => j.status === 'approved') || p.reservations?.some((lock) => !lock.released))
    reasons.push('Reserved or approved work')
  if (!c.files.every((f) => managerMade(p, f))) reasons.push('Original or unmanaged file')
  if (c.files.some((f) => other.has(f.path) || other.has(f.identity))) reasons.push('Used by another project')
  if (
    c.files.some(
      (f) =>
        !f.sha256 ||
        f.status !== 'local' ||
        f.links !== 1 ||
        f.quarantine ||
        f.active ||
        f.synced ||
        f.uncertain,
    )
  )
    reasons.push('Uncertain local ownership')
  if (
    c.files.some((f) =>
      (p.settings?.synchronizedRoots || []).some((root) =>
        f.path?.toLowerCase().startsWith(root.toLowerCase()),
      ),
    )
  )
    reasons.push('Synchronized root')
  if (p.drive?.provider === 'local' && (!volume || c.files.some((f) => !f.volume || f.volume === volume)))
    reasons.push('No independent archive volume')
  if (!p.drive) reasons.push('Archive disconnected')
  const archive = c.files.length && p.archives.find((a) => a.id === c.files[0].archive && a.verified)
  if (
    !archive ||
    c.files.some(
      (f) => f.archive !== archive.id || !archive.files.some((x) => x.id === f.id && f.sha256 === x.sha256),
    )
  )
    reasons.push('One complete verified archive required')
  else
    for (const dep of [...(r.dependencies || []), ...(c.dependencies || [])]) {
      const cp = listCP(p).find((a) => a.c.id === dep)?.c
      if (
        !cp?.complete ||
        !cp.files.some((f) => f.role === 'weights') ||
        cp.files
          .filter((f) => f.role !== 'state')
          .some((f) => !archive.files.some((x) => x.id === f.id && x.sha256 === f.sha256))
      ) {
        reasons.push('Missing verified dependency ' + dep)
      }
    }
  if (
    p.runs.some(
      (otherRun) =>
        otherRun.id !== r.id &&
        c.files.some((f) => f.path && String(otherRun.command || '').includes(f.path)),
    )
  )
    reasons.push('Referenced by another command')
  if (p.notes?.some((n) => n.subject === c.id && ['published', 'retained'].includes(n.kind)))
    reasons.push('Publication or retention note')
  if (p.plots?.some((fig) => fig.pinned && fig.checkpoints?.includes(c.id))) reasons.push('Pinned figure')
  return reasons
}
function references(ctx, p) {
  const other = new Set()
  for (const project of ctx.workloads?.() || [])
    if (project.id !== p.id) {
      for (const f of allFiles(project))
        for (const address of [f.identity, f.path, ...(f.aliases || [])]) if (address) other.add(address)
    }
  return other
}
async function volumeFor(p) {
  if (p.drive?.provider !== 'local') return
  const s = await io.stat(p.drive.destination, { bigint: true })
  return String(s.dev)
}
function inspect(ctx, p, settings, volume, ops) {
  const plan = ops.storagePlan(p, { budget: settings.budget, protect: settings.protect })
  const others = references(ctx, p)
  const candidates = listCP(p)
  const items = plan.items.map((item) => {
    const { r, c } = candidates.find((x) => x.c.id === item.checkpoint)
    const protections = [...item.protections, ...additionalProtections(p, r, c, others, settings, volume)]
    const key = digest(c.files.map(generation))
    if (settings.approved && !settings.approved.some((m) => m.id === c.id && m.key === key))
      protections.push('Outside reviewed selection')
    return { ...item, key, archive: c.files[0]?.archive, protections, eligible: !protections.length }
  })
  const available = items.filter((item) => item.eligible)
  const total = plan.allocated + plan.uncertain
  let remaining = plan.target
  const selected = []
  for (const item of available) {
    if (remaining <= 0) break
    selected.push(item.checkpoint)
    remaining -= item.uniqueBytes ?? item.bytes
  }
  const shortfall = Math.max(0, remaining)
  const release = plan.target - remaining
  return {
    items,
    total,
    target: plan.target,
    selected,
    shortfall,
    release,
    remaining: Math.max(0, total - release),
    restoreBytes: items.filter((i) => selected.includes(i.checkpoint)).reduce((n, i) => n + i.bytes, 0),
    uncertain: plan.uncertain,
    fingerprint: digest([p.id, p.drive, settings, items, plan.target]),
  }
}
function reviewSettings(a) {
  const days = Number(a.days ?? 30)
  check(
    Number.isSafeInteger(days) && days >= 0 && days <= 36500,
    'Choose an inactivity period from 0 to 36500 days',
  )
  check(a.budget !== undefined && String(a.budget).trim(), 'Provide a local storage budget')
  const protect = Array.isArray(a.protect) ? a.protect.map(String) : []
  return { budget: a.budget, days, protect }
}
function eligibleRule(rule, expected) {
  check(rule?.enabled && rule.generation === expected.generation, 'Offload rule was disabled or changed')
}
function recheck(ctx, p, rule, planned, op, volume, ops) {
  eligibleRule(p.offloadRule, rule)
  const simulated = structuredClone(p)
  for (const entry of op.files) {
    const f = allFiles(simulated).find((f) => f.id === entry.id && entry.path === f.path)
    check(
      f?.status === 'drive' && (f.quarantine === entry.quarantine || f.eviction === op.id),
      'Quarantine changed',
    )
    f.status = 'local'
    delete f.quarantine
  }
  const plan = inspect(ctx, simulated, rule.settings, volume, ops)
  check(
    planned.fingerprint === plan.fingerprint,
    'The approved plan changed. Retained files are recoverable from quarantine.',
  )
}
async function run(ctx, ops) {
  const p = ctx.read()
  const rule = p.offloadRule
  check(rule?.enabled, 'Enable a reviewed offload rule first')
  const key = ctx.home + '/' + p.id
  check(!active.has(key), 'Budget check in progress')
  active.add(key)
  let op
  const update = (state) =>
    ctx.edit((q) => {
      if (q.offloadRule?.generation === rule.generation) Object.assign(q.offloadRule, state)
    })
  try {
    const store = getStore(ctx, rule.drive)
    await store.status()
    const volume = await volumeFor(p)
    const plan = inspect(ctx, p, rule.settings, volume, ops)
    const result = { checked: now(), shortfall: plan.shortfall, bytes: 0 }
    if (plan.shortfall || !plan.selected.length) {
      result.status = plan.shortfall ? 'Budget infeasible · no files removed' : 'Within budget'
      update(result)
      return result
    }
    const selection = { checkpoints: plan.selected, protect: rule.settings.protect }
    const files = listCP(p)
      .filter((x) => plan.selected.includes(x.c.id))
      .flatMap((x) => x.c.files)
    const review = ops.storagePlan(p, selection)
    const ensureActive = () => {
      const current = ctx.read()
      eligibleRule(current.offloadRule, rule)
      getStore(ctx, rule.drive)
    }
    // First stage every reviewed file in same-volume private quarantine. A
    // failed or canceled recheck leaves a recoverable operation in history.
    op = await ops.offload(
      ctx,
      { ...selection, confirm: true, fingerprint: review.fingerprint },
      ensureActive,
    )
    const privateFiles = op.files.map((entry) => {
      const f = files.find((x) => x.id === entry.id)
      check(f && f.path === entry.path, 'Unrecognized file in quarantine')
      return { ...f, path: entry.quarantine }
    })
    ensureActive()
    const stat = []
    for (const f of privateFiles) {
      const s = await io.lstat(f.path, { bigint: true })
      check(s.isFile() && s.nlink === 1n && s.dev + ':' + s.ino === f.identity, 'Quarantine identity changed')
      stat.push(s)
    }
    await ops.validateOffload(ctx, privateFiles)
    ensureActive()
    recheck(ctx, ctx.read(), rule, plan, op, volume, ops)
    ctx.edit((q) => {
      const record = q.quarantine.find((x) => x.id === op.id)
      record.status = 'releasing'
      record.automated = true
      record.restore = plan.items
        .filter((x) => plan.selected.includes(x.checkpoint))
        .map((x) => ({ checkpoint: x.checkpoint, archive: x.archive }))
    })
    for (const [i, entry] of op.files.entries()) {
      const source = privateFiles[i]
      ensureActive()
      const liveVolume = await volumeFor(ctx.read())
      check(volume === liveVolume, 'Archive volume changed')
      // Serialize the last protection check and unlink against catalog writers.
      // Only the private, independently backed-up, manager-created copy is removed.
      ctx.edit((q) => {
        recheck(ctx, q, rule, plan, op, volume, ops)
        const x = q.quarantine.find((x) => x.id === op.id)
        const f = allFiles(q).find((z) => z.id === entry.id)
        const st = lstatSync(entry.quarantine, { bigint: true })
        check(
          st.isFile() &&
            st.nlink === 1n &&
            st.ino === stat[i].ino &&
            st.dev === stat[i].dev &&
            st.ctimeNs === stat[i].ctimeNs &&
            st.mtimeNs === stat[i].mtimeNs &&
            st.size === stat[i].size &&
            realpathSync(entry.quarantine) === entry.quarantine,
          'Private copy changed after verification',
        )
        check(
          path.basename(path.dirname(entry.quarantine)).startsWith('.mlm-quarantine-') &&
            f.quarantine === entry.quarantine,
          'Unexpected staging path',
        )
        unlinkSync(entry.quarantine)
        delete f.quarantine
        f.eviction = x.id
        x.files[i].status = 'offloaded'
        x.released += source.allocated ?? source.size
        result.bytes = x.released
      })
      ctx.event('storage.managed.offload', entry.id, {
        outcome: 'offloaded',
        operation: op.id,
        archive: source.archive,
      })
    }
    ctx.edit((q) => {
      q.quarantine.find((x) => x.id === op.id).status = 'offloaded'
    })
    result.status = 'Offloaded · restore available'
    update(result)
    return result
  } catch (error) {
    if (op)
      ctx.edit((q) => {
        const x = q.quarantine.find((x) => x.id === op.id)
        if (x) {
          x.status = 'failed'
          x.error = error.message
        }
      })
    update({ status: 'Blocked · ' + error.message, checked: now() })
    ctx.event('storage.managed.blocked', p.id, { outcome: 'blocked', reason: error.message })
    throw error
  } finally {
    active.delete(key)
  }
}
export async function budgetCommand(ctx, action, a, ops) {
  if (action === 'storage.budget.disable') {
    ctx.edit((p) => {
      if (p.offloadRule) {
        p.offloadRule.enabled = false
        p.offloadRule.status = 'Disabled'
      }
    })
    return { enabled: false }
  }
  if (action === 'storage.budget.run') return run(ctx, ops)
  const settings = reviewSettings(a)
  const p = ctx.read()
  const remote = await status(ctx)
  const volume = remote.connected ? await volumeFor(p) : undefined
  const preview = inspect(ctx, p, settings, volume, ops)
  if (action === 'storage.budget.preview')
    return { ...preview, connected: remote.connected, destination: p.drive?.destination }
  check(
    action === 'storage.budget.enable' && a.confirm === true && a.fingerprint === preview.fingerprint,
    'Review the budget plan and explicitly confirm the scope',
  )
  check(remote.connected, 'Connect a verified independent archive')
  const approved = preview.items
    .filter((x) => x.eligible && a.checkpoints?.includes(x.checkpoint))
    .map((x) => ({ id: x.checkpoint, key: x.key }))
  check(approved.length > 0, 'Select manager-created copies with independent verified archives')
  return ctx.edit((q) => {
    check(q.updated === p.updated, 'Catalog changed during review')
    q.offloadRule = {
      generation: randomUUID(),
      enabled: true,
      drive: q.drive,
      settings: { ...settings, approved },
      created: now(),
      status: 'Enabled',
    }
    return { enabled: true, approved: approved.length }
  })
}
