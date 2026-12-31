// Catalog plans are read only. Transfers are explicit and independently journaled.
// No training data is deserialized and no command from metadata is executed.
import { promises as io, constants as fs, lstatSync, realpathSync, renameSync } from 'node:fs'
import path from 'node:path'
import { checkpointScores, metric, observationMismatches } from './analytics.mjs'
import { validMetricKey, validMetricValue } from './measurements.mjs'
import { budgetCommand } from './archive-budget.mjs'
import { syncCommand, syncNow } from './archive-sync.mjs'
import { cancelSignIn } from './drive-auth.mjs'
import { recover, resolve, refreshPortableCheckpoint } from './portable.mjs'
import { createHash, randomUUID } from 'node:crypto'
import {
  connect,
  disconnect,
  status,
  getStore,
  hash,
  PART,
  putPart,
  readVerified,
  requireThat as check,
  realDirectory,
  freeSpace,
  folderInside,
} from './archive-store.mjs'

const id = () => randomUUID()
const now = () => new Date().toISOString()
const digest = (x) => hash(JSON.stringify(x))
const sameDrive = (a, b) => !!a && !!b && ['provider', 'destination', 'account'].every((k) => a[k] === b[k])
const list = (value) =>
  Array.isArray(value) ? value : value == null ? [] : String(value).split(',').filter(Boolean)
const sum = (items, field = 'size') => items.reduce((a, b) => a + (b[field] || 0), 0)
const active = (r) => ['queued', 'running', 'starting', 'paused'].includes(r.status)
const allCheckpoints = (p) => p.runs.flatMap((run) => run.checkpoints.map((cp) => ({ run, cp })))
const allFiles = (p) => p.runs.flatMap((r) => [...r.files, ...r.checkpoints.flatMap((c) => c.files)])
function matchedCheckpoint(r, q) {
  if (q.checkpoint) return r.checkpoints.find((c) => c.id === q.checkpoint)
  const hits = r.checkpoints.filter((c) => {
    if (q.step != null)
      return c.step === q.step && (q.epoch == null || c.epoch == null || c.epoch === q.epoch)
    return q.epoch != null && c.epoch === q.epoch
  })
  return hits.length === 1 ? hits[0] : undefined
}
// Match Compare's aggregation and keep every tie for the best score. Backup
// rules can restrict the candidates and optionally supply a fixed threshold.
function selectByScore(run, m, candidates = run.checkpoints, threshold) {
  const scores = checkpointScores(run, m)
  const direction = m.direction === 'min' ? -1 : 1
  const scored = candidates.filter((c) => scores.has(c.id))
  const cutoff =
    threshold == null
      ? scored.reduce((n, c) => Math.max(n, scores.get(c.id) * direction), -Infinity)
      : threshold * direction
  return new Set(scored.filter((c) => scores.get(c.id) * direction >= cutoff).map((c) => c.id))
}
const unique = (l) => [...new Set(l)]
const isFileLocal = (f) => (!f.status || f.status === 'local') && f.path
const sidecarRole = (role) => role === 'tokenizer' || role === 'config'
const weightsRole = (role) => role === 'weights' || sidecarRole(role)
const rolesAllowed = new Set(['weights', 'state', 'config', 'tokenizer', 'data', 'log', 'other', 'source'])
const safeString = (s) =>
  String(s ?? '')
    .replace(/(bearer\s+|(?:token|secret|password|api[ _-]?key)\s*[:=]\s*)\S+/gi, '$1[redacted]')
    .replace(
      /(--(?:access[_-]?token|token|password|passwd|credential|client[_-]?secret|api[_-]?key)\s+)(?:"[^"]*"|'[^']*'|\S+)/gi,
      '$1[redacted]',
    )
    .replace(/(^|[\s=(])(?:[A-Za-z]:[\\/]|\\\\|\/(?!\/)|~\/)[^\s]+/g, '$1[local path omitted]')
    .replace(/https?:\/\/\S+/gi, '[private link omitted]')
    .replace(/\b(?:sk-|ghp_|AIza|AKIA)[\w-]{15,}/g, '[redacted]')
const blockedKey =
  /(token|secret|auth|credential|password|key|prompt|sample|prediction|transcript|email|private|cookie|url|path|folder|root|command|log|stdout|stderr|ssh)/i
function sanitize(value, parent = '') {
  if (typeof value === 'string') return safeString(value)
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((v) => sanitize(v, parent))
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([k]) =>
          !blockedKey.test(k) ||
          (parent === 'metrics' && k === 'key') ||
          (parent === 'notes' && k === 'author') ||
          (parent === 'values' && validMetricValue(value[k])) ||
          (['metricVersions', 'versions'].includes(parent) && Number.isSafeInteger(value[k])),
      )
      .map(([k, v]) => [k, sanitize(v, k)]),
  )
}
function pick(x, keys) {
  return Object.fromEntries(
    keys
      .split(' ')
      .filter((k) => x[k] != null)
      .map((k) => [k, x[k]]),
  )
}
// Export a schema of portable scalar settings. Launch manifests, environment
// maps, judge settings and arbitrary lists may contain private inputs or argv.
const privateSetting =
  /(?:arg|manifest|launch|invocation|cmd|judge|expected|answer|prediction|prompt|sample|input|target|output|label|dataset|example|document|content|raw|file|text|conversation|message|environment|^env$|attachment|evaluation|transcript|^data$|^cwd$|^dir$|__proto__|constructor)/i
const settingName = /^[a-zA-Z][a-zA-Z0-9_.-]{0,96}$/
const publicCategory =
  /^(?:optimizer|optimizer_name|model|model_type|architecture|framework|backend|scheduler|precision|dtype|mode|strategy|activation|criterion|loss|device|task|pooling|objective|solver|padding|normalization|method|sampler)$/i
function settingsOnly(input, depth = 0) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || depth > 4) return {}
  const out = {}
  for (const [name, value] of Object.entries(input)) {
    if (!settingName.test(name) || blockedKey.test(name) || privateSetting.test(name)) continue
    if (typeof value === 'boolean' || Number.isFinite(value)) out[name] = value
    else if (publicCategory.test(name) && typeof value === 'string' && /^[\w.+:-]{1,64}$/.test(value))
      out[name] = safeString(value)
    else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const nested = settingsOnly(value, depth + 1)
      if (Object.keys(nested).length) out[name] = nested
    }
  }
  return out
}
function portableRun(r, metadata) {
  const row = pick(
    r,
    'id name experiment brief status parent relation seed duration gpuHours vram revision created ended',
  )
  if (Array.isArray(r.dependencies)) row.dependencies = r.dependencies.filter((v) => typeof v === 'string')
  // Version the evidence on the run to avoid writing an empty list on every
  // point. Older exports omitted mismatches, so absence was inconclusive.
  row.observationProtocol = 1
  if (r.metricVersions) row.metricVersions = portableVersions(r.metricVersions)
  if (r.mixedMetrics) row.mixedMetrics = r.mixedMetrics.filter(validMetricKey)
  for (const key of [
    'dataset',
    'split',
    'preprocessing',
    'evaluation',
    ...(metadata ? ['environment'] : []),
  ]) {
    const value = r[key]
    if (
      typeof value === 'string' &&
      value.length <= 240 &&
      !/[\r\n]/.test(value) &&
      !path.posix.isAbsolute(value) &&
      !path.win32.isAbsolute(value)
    )
      row[key] = safeString(value)
    else if (typeof value === 'number') row[key] = value
  }
  if (metadata) {
    row.config = settingsOnly(r.config)
    row.observed = settingsOnly(r.observed)
    row.tags = Array.isArray(r.tags) ? r.tags.filter((s) => typeof s === 'string') : []
  }
  return row
}

function portableVersions(versions) {
  return Object.fromEntries(
    Object.entries(versions).filter(([k, v]) => validMetricKey(k) && Number.isSafeInteger(v) && v > 0),
  )
}

// References only. In particular log excerpts and configuration values may contain private inputs.
function portableEvidence(e, allowed) {
  const ref = { run_id: e.run_id }
  if (['log', 'config'].includes(e.kind)) return { ...ref, kind: e.kind }
  if (['checkpoint', 'evaluation', 'figure', 'file', 'seeds'].includes(e.kind)) {
    ref.kind = e.kind
    if (typeof e.id === 'string' && (e.kind !== 'checkpoint' || allowed.has(e.id))) ref.id = e.id
    if (e.kind === 'file' && typeof e.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(e.sha256))
      ref.sha256 = e.sha256
    if (e.kind === 'evaluation' && Number.isFinite(e.score)) ref.score = e.score
    if (e.kind === 'seeds' && typeof e.key === 'string') ref.metric = e.key
  } else if (e.kind) return ref
  for (const key of ['metric', 'selection', 'observation']) if (typeof e[key] === 'string') ref[key] = e[key]
  if (allowed.has(e.checkpoint)) ref.checkpoint = e.checkpoint
  for (const key of ['epoch', 'step', 'version', 'value']) if (Number.isFinite(e[key])) ref[key] = e[key]
  return ref
}
function makeReport(p, runs, cps, mode, filter) {
  const metadata = mode === 'metadata'
  const allowed = new Set([...runs.map((r) => r.id), ...cps.map((c) => c.id), p.id])
  const runIds = new Set(runs.map((r) => r.id))
  const visible = (n) => !n.private && allowed.has(n.run || n.subject || n.target || p.id)
  const questions = new Set(
    (p.notes || [])
      .filter((n) => n.kind === 'question' && visible(n) && typeof n.id === 'string')
      .map((n) => n.id),
  )
  return sanitize({
    project: pick(
      p,
      p.notes?.some((n) => n.private && (n.id === p.featured || n.text === p.brief))
        ? 'id name objective baseline metric'
        : 'id name objective brief baseline next metric',
    ),
    metrics: p.metrics.map((m) => pick(m, 'key name unit split direction precision aggregation version')),
    runs: runs.map((r) => ({
      ...portableRun(r, metadata),
      checkpoints: r.checkpoints
        .filter((c) => allowed.has(c.id))
        .map((c) => ({
          ...pick(c, 'id epoch step brief dependencies'),
          ...pick(c.declared || c, 'complete resumable inference'),
          ...(metadata ? { files: c.files.map((f) => pick(f, 'id role size name sha256')) } : {}),
        })),
      points: r.points.flatMap((q, index) => {
        const c = matchedCheckpoint(r, q)
        if (filter && !allowed.has(c?.id)) return []
        // Only the names of mismatched fields leave the machine. Actual
        // observation labels can contain private paths or evaluation inputs.
        const mismatches = observationMismatches(r, q)
        return [
          {
            ...pick(q, 'id epoch step time'),
            sourceIndex: r.source === 'Portable catalog' ? q.sourceIndex : index,
            ...(Number.isFinite(q.elapsed) ? { elapsed: q.elapsed } : {}),
            ...(q.stale ? { stale: true } : {}),
            ...(q.versions ? { versions: portableVersions(q.versions) } : {}),
            ...(mismatches.length ? { protocolMismatches: mismatches } : {}),
            checkpoint: metadata ? q.checkpoint : c?.id,
            values: Object.fromEntries(Object.entries(q.values || {}).filter(([, v]) => validMetricValue(v))),
          },
        ]
      }),
    })),
    notes: (p.notes || [])
      .filter(
        (n) =>
          visible(n) || (metadata && !n.private && questions.has(n.subject) && (!n.run || runIds.has(n.run))),
      )
      .map((n) => ({
        ...(typeof n.kind === 'string' ? { kind: n.kind } : {}),
        ...pick(n, 'id subject target run author text brief verdict created supersedes next'),
        evidence: Array.isArray(n.evidence)
          ? n.evidence.filter((e) => runIds.has(e?.run_id)).map((e) => portableEvidence(e, allowed))
          : [],
      })),
    ...(metadata
      ? {
          receipts: p.archives
            .filter(
              (a) =>
                (a.verified || a.catalogOnly) &&
                !!p.drive &&
                ['account', 'provider', 'destination'].every(
                  (field) => a.drive?.[field] === p.drive[field],
                ) &&
                a.files.some((f) => allowed.has(f.checkpoint)),
            )
            .map((a) => pick(a, 'id object')),
          // Gallery figures can contain resolved parameter values and do not
          // round-trip as training queries in the portable report format.
          plots: (p.plots || [])
            .filter((plot) => !plot.gallery)
            .map((plot) => pick(plot, 'id name metrics runs checkpoints kind x y created pinned')),
          history: (p.events || [])
            .filter((e) => !e.action?.startsWith('drive.'))
            .map((e) => pick(e, 'id time timestamp actor action outcome')),
        }
      : {}),
  })
}

function staticBundle(report) {
  const cell = (v) => {
    let s = String(v ?? '')
    if (typeof v === 'string' && /^\s*[=+@-]/.test(s)) s = "'" + s
    return '"' + s.replaceAll('"', '""') + '"'
  }
  const esc = (v) =>
    String(v ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
  const xml = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="' + (60 + report.runs.length * 116) + '">',
    '<rect width="100%" height="100%" fill="white"/><text x="20" y="30" font-family="sans-serif" font-size="18">' +
      esc(report.project.name) +
      ' · ' +
      esc(report.project.metric) +
      '</text>',
  ]
  const csv = ['run,checkpoint,epoch,step,metric,unit,value']
  for (const [i, r] of report.runs.entries()) {
    const y = 65 + i * 116
    const scores = []
    for (const pt of r.points)
      for (const [k, v] of Object.entries(pt.values)) {
        const unit = report.metrics.find((m) => m.key === k)?.unit
        csv.push([r.id, pt.checkpoint, pt.epoch, pt.step, k, unit, v].map(cell).join(','))
        if (k === report.project.metric && Number.isFinite(v)) scores.push(v)
      }
    xml.push(
      '<text x="20" y="' +
        y +
        '" font-family="sans-serif">' +
        esc(r.id) +
        ' · recorded values in observation order</text>',
    )
    const lo = scores.reduce((a, b) => Math.min(a, b), Infinity)
    const hi = scores.reduce((a, b) => Math.max(a, b), -Infinity)
    scores.forEach((v, j) =>
      xml.push(
        '<circle fill="#126886" cx="' +
          (28 + (735 * j) / Math.max(1, scores.length - 1)) +
          '" cy="' +
          (y + 82 - (50 * (v - lo)) / (hi - lo || 1)) +
          '" r="4"><title>' +
          v +
          '</title></circle>',
      ),
    )
  }
  return {
    'report.json': JSON.stringify(report, null, 2),
    'metrics.csv': csv.join('\r\n'),
    'figure.svg': xml.join('') + '</svg>',
  }
}

function sourceCopy(p, f) {
  if (!f.verified) return
  const source = p.archives.find((a) => a.id === f.archive && a.verified && sameDrive(a.drive, p.drive))
  return source?.files.find((o) => o.id === f.id && o.size === f.size && o.sha256 === f.sha256)
}

async function preview(ctx, a) {
  const p = ctx.read()
  const mode = a.include || 'weights'
  check(['weights', 'full', 'report', 'metadata', 'custom'].includes(mode), 'Invalid archive mode')
  const roles = list(a.roles)
  check(
    roles.every((x) => rolesAllowed.has(x)),
    'Unsupported custom role',
  )
  const ids = list(a.runs ?? a.run)
  const wanted = list(a.checkpoints)
  const epochs = list(a.epochs).map(Number)
  const filter = wanted.length || epochs.length
  const chosen = (c) => !filter || wanted.includes(c.id) || epochs.includes(c.epoch)
  const runs = p.runs.filter(
    (r) =>
      (!ids.length || ids.includes(r.id)) &&
      (!filter ||
        r.checkpoints.some(chosen) ||
        (ids.includes(r.id) && ['report', 'metadata'].includes(mode) && !r.checkpoints.length)),
  )
  const cps = runs.flatMap((r) => r.checkpoints.filter(chosen))
  check(
    ids.every((id) => runs.find((r) => r.id === id)) &&
      wanted.every((id) => cps.find((c) => c.id === id)) &&
      epochs.every((e) => cps.find((c) => c.epoch === e)),
    'Unknown run or checkpoint in selection',
  )
  const report = makeReport(p, runs, cps, mode, filter)
  const overhead = Object.values(staticBundle(report)).reduce((n, s) => n + Buffer.byteLength(s), 0)
  const files = []
  const missing = []
  const warnings = []
  const capabilities = ['History and plotted observations']
  const included = new Set()
  const expanded = new Set()
  const dependencies = []
  const add = (run, cp, f, runShared = false) => {
    if (included.has(f.id)) return
    included.add(f.id)
    const copy = sourceCopy(p, f)
    const existing = !!copy || (!p.drive && f.verified === true && !!f.remoteId)
    files.push({
      ...pick(f, 'id name path size role sha256 mtime identity status'),
      existing,
      run: run.id,
      checkpoint: cp?.id,
      ...(runShared ? { runShared: true } : {}),
    })
    if (!existing && !isFileLocal(f)) missing.push((f.name || f.id) + ' · ' + (f.status || 'not accessible'))
    if (!existing && active(run)) missing.push('Active run ' + run.id + ' may still be writing')
  }
  const addGroup = (r, c, dependency = false) => {
    const selected = (role) =>
      dependency || mode === 'weights'
        ? weightsRole(role)
        : mode === 'full'
          ? weightsRole(role) || role === 'state'
          : roles.includes(role)
    if (c.complete === false || c.missing?.length)
      missing.push(c.id + ' · incomplete checkpoint ' + (c.missing || []).join(', '))
    if ((dependency || mode !== 'custom') && !c.files.some((f) => f.role === 'weights'))
      missing.push(c.id + ' · no weights recorded')
    for (const f of c.files) if (selected(f.role)) add(r, c, f)
    // Keep the original checkpoint association for v1 readers, but mark shared
    // files so any selected checkpoint from this run can restore them.
    for (const f of r.files) if (sidecarRole(f.role) && selected(f.role)) add(r, c, f, true)
    if (!dependency && mode === 'full' && c.resumable === true && !c.files.some((f) => f.role === 'state'))
      missing.push(c.id + ' · training state required for continuation')
    // A selected checkpoint may also be a dependency. Collect both sets of
    // roles, but expand its outgoing dependencies only once.
    if (expanded.has(c.id)) return
    expanded.add(c.id)
    for (const d of unique([...(r.dependencies || []), ...(c.dependencies || [])])) {
      dependencies.push({ checkpoint: c.id, requires: d })
      const dep = allCheckpoints(p).find((x) => x.cp.id === d)
      if (dep) addGroup(dep.run, dep.cp, true)
      else missing.push('Unresolved dependency ' + d)
    }
  }
  if (mode !== 'report' && mode !== 'metadata') {
    for (const r of runs) {
      for (const c of r.checkpoints.filter(chosen)) addGroup(r, c)
      if (mode === 'custom')
        for (const f of r.files) if (roles.includes(f.role)) add(r, null, f, sidecarRole(f.role))
    }
    if (!files.length) missing.push('No matching files in this selection')
    if (!missing.length && cps.length && cps.every((c) => c.inference === true) && mode !== 'custom')
      capabilities.push('Inference prerequisites')
    else warnings.push('Inference has not been established for all selected checkpoints.')
    if (
      !missing.length &&
      mode === 'full' &&
      cps.length &&
      cps.every((c) => c.resumable === true && c.complete === true)
    )
      capabilities.push('Continuation prerequisites')
    else warnings.push('Exact continuation is not established by this selection.')
    if (files.some((f) => !['weights', 'state'].includes(f.role)))
      warnings.push('Review selected raw files. They may contain private data or credentials.')
  }
  const account = p.drive ? await status(ctx) : { connected: false }
  const bytes = sum(files.filter((f) => !f.existing))
  if (!account.connected) warnings.push(account.error || 'Connect a destination to start a backup.')
  if (account.available != null && account.available < bytes + overhead)
    warnings.push('Insufficient space for the proposed transfer.')
  const fingerprint = digest([p.id, p.drive, mode, files, report, missing, dependencies])
  return {
    files,
    missing: unique(missing),
    warnings,
    capabilities,
    report,
    dependencies,
    bytes,
    overhead,
    existingBytes: sum(files) - bytes,
    destination: p.drive?.destination,
    available: account.available,
    connected: account.connected,
    fingerprint,
  }
}

function safeComponent(name) {
  const s = String(name || '')
    .replace(/[^\p{L}\p{N}._-]/gu, '_')
    .slice(0, 110)
    .replace(/^\.+|[. ]+$/g, '')
  return /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s) ? '_' + s : s || 'untitled'
}
function sourceEntries(plan, p) {
  const entries = []
  const paths = new Set()
  const catalog = allFiles(p)
  for (const f of plan.files) {
    const original = catalog.find((x) => x.id === f.id)
    check(!original?.demo, 'Example files cannot be copied. Select report or metadata instead.')
    check(original && (original.path === f.path || !f.path), 'File changed after preview')
    const remote = sourceCopy(p, original)
    check(!f.existing || remote, 'Existing archive unavailable')
    const folder = f.runShared ? 'shared' : safeComponent(f.checkpoint || 'other')
    const prefix = safeComponent(f.run) + '/' + folder + '/'
    const name = safeComponent(f.name || path.basename(f.path))
    let relative = prefix + name
    let n = 1
    while (paths.has(relative.toLowerCase())) relative = prefix + safeComponent(n++ + '-' + name)
    paths.add(relative.toLowerCase())
    entries.push({
      ...f,
      relative,
      priorArchive: remote ? original.archive : undefined,
      parts: remote?.parts || [],
    })
  }
  for (const [name, data] of Object.entries(staticBundle(plan.report)))
    entries.push({
      id: id(),
      name,
      relative: 'summary/' + name,
      size: Buffer.byteLength(data),
      role: 'report',
      parts: [],
    })
  return entries
}
function checkedFile(f, s) {
  const mtime = Number(s.mtimeNs) / 1e6
  check(
    s.isFile() && Number(s.size) === f.size && (f.mtime == null || Math.abs(mtime - f.mtime) < 0.01),
    'Source changed: ' + f.name,
  )
  const identity = s.dev + ':' + s.ino
  check(!f.identity || f.identity === identity, 'File identity changed: ' + f.name)
  return { identity, mtime, links: Number(s.nlink), size: Number(s.size) }
}
async function currentFile(f) {
  check(f.path && path.isAbsolute(f.path), 'Unavailable source path')
  return checkedFile(f, await io.lstat(f.path, { bigint: true }))
}
async function sourceHandle(f) {
  const expected = await currentFile(f)
  const h = await io.open(f.path, fs.O_RDONLY | (fs.O_NOFOLLOW || 0))
  try {
    const actual = await h.stat({ bigint: true })
    check(
      actual.isFile() &&
        expected.identity === actual.dev + ':' + actual.ino &&
        actual.size === BigInt(f.size),
      'Source replaced while opening',
    )
    return h
  } catch (e) {
    await h.close()
    throw e
  }
}
async function readBlock(h, offset, len) {
  const data = Buffer.allocUnsafe(len)
  let n = 0
  while (n < len) {
    const { bytesRead } = await h.read(data, n, len - n, offset + n)
    check(bytesRead, 'Source truncated during transfer')
    n += bytesRead
  }
  return data
}
async function hashSource(f) {
  const h = await sourceHandle(f)
  const digest = createHash('sha256')
  try {
    for await (const b of h.createReadStream({ autoClose: false })) digest.update(b)
  } finally {
    await h.close()
  }
  return digest.digest('hex')
}
const live = new Map()
function otherWorker(t) {
  if (!t.worker || t.worker === process.pid || !['running', 'queued'].includes(t.status)) return false
  try {
    process.kill(t.worker, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}
const stopTransfer = Symbol('interrupt')
function save(ctx, t) {
  ctx.edit((p) => {
    const index = p.transfers.findIndex((v) => v.id === t.id)
    check(index !== -1, 'Unknown transfer')
    const pending = p.transfers[index].request
    p.transfers[index] = structuredClone(t)
    if (pending && t.status === 'running') p.transfers[index].request = pending
  })
}
function guard(ctx, t) {
  const action =
    (ctx.metadata?.() ?? ctx.read()).transfers.find((x) => x.id === t.id)?.request || live.get(t.id)
  if (action === 'pause' || action === 'cancel') {
    t.status = action === 'pause' ? 'paused' : 'canceled'
    throw stopTransfer
  }
  getStore(ctx, t.drive)
}
async function pace(ctx, t, start) {
  guard(ctx, t)
  const cap = Number(t.bandwidth)
  if (Number.isFinite(cap) && cap > 0) {
    const waitUntil = start + (t.progress / cap) * 1000
    while (Date.now() < waitUntil) {
      await new Promise((res) => setTimeout(res, Math.min(300, waitUntil - Date.now())))
      guard(ctx, t)
    }
  }
}
async function verifyFile(store, f, checkActive = () => {}, onData = () => {}) {
  let size = 0
  const hasher = createHash('sha256')
  for (const part of f.parts) {
    checkActive()
    let data
    try {
      data = await readVerified(store, part)
    } catch (e) {
      part.failed = true
      throw e
    }
    size += data.length
    hasher.update(data)
    await onData(data)
  }
  check(size === f.size && hasher.digest('hex') === f.sha256, 'File integrity error: ' + f.name)
}
function invalidate(ctx, archive, error) {
  ctx.edit((p) => {
    const found = p.archives.find((x) => x.id === archive)
    if (!found) return
    found.verified = false
    found.catalogOnly = true
    found.issue = error.message
    for (const f of allFiles(p)) if (f.archive === archive) f.verified = false
  })
}
async function preflight(ctx, t, f, handle, unit) {
  if (t.drive.provider !== 'google' || !handle) return
  check(f.sha256, 'Verify local file contents before uploading')
  const whole = createHash('sha256'),
    parts = []
  for (let n = 0; n < f.size; n += unit) {
    guard(ctx, t)
    const data = await readBlock(handle, n, Math.min(f.size - n, unit))
    whole.update(data)
    parts.push(hash(data))
  }
  check(whole.digest('hex') === f.sha256, 'Source changed before upload')
  return parts
}
async function runBackup(ctx, t, store) {
  const started = Date.now()
  const generated = staticBundle(t.report)
  t.progress = 0
  for (const f of t.files) {
    guard(ctx, t)
    if (f.existing) continue
    t.file = f.name
    t.fileTotal = f.size
    t.fileProgress = 0
    const report = f.role === 'report'
    const h = report ? null : await sourceHandle(f)
    const hasher = createHash('sha256')
    try {
      const unit = t.partSize || PART
      const approved = await preflight(ctx, t, f, h, unit)
      for (let offset = 0, i = 0; offset < f.size; offset += unit, ++i) {
        guard(ctx, t)
        const data = report
          ? Buffer.from(generated[f.name]).subarray(offset, offset + unit)
          : await readBlock(h, offset, Math.min(unit, f.size - offset))
        if (approved) check(approved[i] === hash(data), 'Source changed during upload')
        hasher.update(data)
        if (f.parts[i] && !f.parts[i].failed) {
          check(f.parts[i].sha256 === hash(data), 'Source changed during pause')
        } else {
          f.parts[i] = await putPart(store, data)
        }
        t.fileProgress += data.length
        t.progress += data.length
        save(ctx, t)
        await pace(ctx, t, started)
      }
    } finally {
      await h?.close()
    }
    const actual = hasher.digest('hex')
    check(!f.sha256 || f.sha256 === actual, 'Source checksum mismatch: ' + f.name)
    f.sha256 = actual
    if (!report) Object.assign(f, await currentFile(f))
  }

  t.phase = 'verifying'
  save(ctx, t)
  for (const f of t.files) {
    t.file = f.name
    try {
      await verifyFile(store, f, () => guard(ctx, t))
    } catch (e) {
      if (e !== stopTransfer && f.existing) {
        invalidate(ctx, f.priorArchive, e)
        if (isFileLocal(f)) {
          f.existing = false
          t.total += f.size
        }
      }
      throw e
    }
  }
  for (const f of t.files) if (f.path && !f.existing) await currentFile(f)
  guard(ctx, t)
  const files = t.files.map((f) =>
    pick(f, 'id name relative size role sha256 parts run checkpoint runShared'),
  )
  const manifest = {
    schema: 1,
    id: t.archive,
    project: ctx.read().portable?.origin || ctx.read().id,
    created: now(),
    files,
    dependencies: t.dependencies,
  }
  const object = await putPart(store, Buffer.from(JSON.stringify(manifest)), 'json')
  await readVerified(store, object)
  guard(ctx, t)
  const archive = { ...manifest, name: t.name, drive: t.drive, object, verified: true, bytes: sum(files) }
  ctx.edit((p) => {
    const catalog = allFiles(p)
    for (const f of t.files.filter((f) => f.role !== 'report')) {
      const matches = catalog.filter((z) => z.id === f.id)
      check(
        matches.length &&
          matches.every(
            (z) => z.path === f.path && z.size === f.size && (!z.sha256 || z.sha256 === f.sha256),
          ),
        'Catalog changed during transfer',
      )
      for (const z of matches)
        Object.assign(z, { verified: true, sha256: f.sha256, remoteId: object.id, archive: archive.id })
    }
    p.archives.push(archive)
    t.verified = true
    t.status = 'completed'
    t.phase = 'verified'
    delete t.report
    delete t.files
    Object.assign(
      p.transfers.find((x) => x.id === t.id),
      { files: undefined, report: undefined },
      t,
    )
  })
}

async function confirmManifest(store, archive) {
  check((archive?.verified || archive?.catalogOnly) && archive.schema === 1, 'A verified archive is required')
  const manifest = JSON.parse(await readVerified(store, archive.object))
  check(
    manifest.id === archive.id &&
      digest(manifest.files) === digest(archive.files) &&
      digest(manifest.dependencies) === digest(archive.dependencies),
    'Manifest was modified',
  )
}
async function cleanPath(target) {
  check(
    typeof target === 'string' && path.isAbsolute(target) && !['', '.', '..'].includes(path.basename(target)),
    'Choose a new absolute restore folder',
  )
  const parent = await realDirectory(path.dirname(target))
  const final = path.join(parent, path.basename(target))
  try {
    await io.lstat(final)
    throw Error('Destination already exists. Choose a new folder.')
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
  return final
}
function restoredPath(base, relative) {
  const pieces = relative.split('/')
  check(pieces.length > 1 && pieces.every((s) => s && safeComponent(s) === s), 'Invalid manifest path')
  const target = path.join(base, ...pieces)
  check(folderInside(target, base), 'Invalid destination')
  return target
}
async function parentFor(file) {
  const folder = path.dirname(file)
  await io.mkdir(folder, { recursive: true, mode: 0o700 })
  check((await realDirectory(folder)) === folder, 'Unexpected link in restore destination')
}
async function restorePlan(ctx, a) {
  const p = ctx.read()
  const archive = p.archives.find((z) => z.id === a.archive)
  check(archive?.verified || archive?.catalogOnly, 'Select an archive with a confirmed manifest')
  const destination = await cleanPath(a.destination)
  const available = (await freeSpace(path.dirname(destination))).available
  const missing = []
  const required = new Set(list(a.checkpoints))
  if (required.size) {
    for (const cp of required) {
      check(
        archive.files.some((f) => f.checkpoint === cp),
        'Checkpoint absent from this archive',
      )
      for (const d of archive.dependencies.filter((d) => d.checkpoint === cp)) required.add(d.requires)
    }
  }
  const runs = new Set()
  for (const f of archive.files) if (f.run && required.has(f.checkpoint)) runs.add(f.run)
  // Older manifests assigned shared files to the first checkpoint only. Use
  // the original run's file ID and checksum when available. A filename alone
  // cannot distinguish a shared tokenizer from a checkpoint-specific one.
  const shared = new Map()
  for (const run of p.runs) {
    if (!runs.has(run.id)) continue
    shared.set(run.id, new Map(run.files.filter((f) => sidecarRole(f.role)).map((f) => [f.id, f])))
  }
  const files = archive.files.filter((f) => {
    if (!required.size || required.has(f.checkpoint)) return true
    if (!sidecarRole(f.role) || !runs.has(f.run)) return false
    if (f.runShared === true) return true
    const original = shared.get(f.run)?.get(f.id)
    return !!original?.sha256 && original.role === f.role && original.sha256 === f.sha256
  })
  for (const dep of archive.dependencies)
    if (
      (!required.size || required.has(dep.checkpoint)) &&
      !files.some((f) => f.checkpoint === dep.requires && f.role === 'weights')
    )
      missing.push(dep.requires)
  return { destination, files, bytes: sum(files), available, missing }
}
async function runRestore(ctx, t, store) {
  const archive = ctx.read().archives.find((a) => a.id === t.archive)
  try {
    await confirmManifest(store, archive)
  } catch (e) {
    invalidate(ctx, t.archive, e)
    throw e
  }
  const plan = await restorePlan(ctx, t)
  const remaining = plan.bytes - (t.staging ? t.progress : 0)
  check(remaining <= plan.available && !plan.missing.length, 'Not enough space or missing dependencies')
  const parent = path.dirname(plan.destination)
  const stage = t.staging || (await io.mkdtemp(path.join(parent, '.mlm-restore-')))
  check(
    path.dirname(stage) === parent &&
      path.basename(stage).startsWith('.mlm-restore-') &&
      (await realDirectory(stage)) === stage,
    'Staging folder changed',
  )
  t.staging = stage
  t.progress = 0
  t.staged ||= []
  save(ctx, t)
  const start = Date.now()
  // Re-read every completed block from private staging before resuming. Resume
  // only by appending to the identical file, never by replacing local bytes.
  for (const f of plan.files) {
    guard(ctx, t)
    t.file = f.name
    t.fileProgress = 0
    t.fileTotal = f.size
    const target = restoredPath(stage, f.relative)
    await parentFor(target)
    const resume = t.staged.find((x) => x.path === target)
    const h = await io.open(target, resume ? fs.O_RDWR | fs.O_APPEND | (fs.O_NOFOLLOW || 0) : 'wx+', 0o600)
    try {
      const s = await h.stat({ bigint: true })
      const identity = s.dev + ':' + s.ino
      check(
        s.isFile() && s.nlink === 1n && (!resume || resume.identity === identity),
        'Staging identity changed',
      )
      if (!resume) {
        t.staged.push({ path: target, identity })
        save(ctx, t)
      }
      const stored = Number(s.size)
      check(stored <= f.size, 'Staged data is larger than expected')
      const hasher = createHash('sha256')
      for (const part of f.parts) {
        guard(ctx, t)
        const previous = t.fileProgress < stored
        let data
        if (previous) {
          check(
            t.fileProgress + part.size <= stored,
            'Staging file contains an incomplete part. Choose a fresh restore.',
          )
          data = await readBlock(h, t.fileProgress, part.size)
          check(hash(data) === part.sha256, 'Staged data changed. Choose a fresh restore.')
        } else {
          try {
            data = await readVerified(store, part)
          } catch (e) {
            invalidate(ctx, t.archive, e)
            throw e
          }
          await h.writeFile(data)
          await h.sync()
        }
        hasher.update(data)
        t.progress += data.length
        t.fileProgress += data.length
        save(ctx, t)
        if (!previous) await pace(ctx, t, start)
      }
      check(t.fileProgress === f.size && hasher.digest('hex') === f.sha256, 'File integrity error: ' + f.name)
    } finally {
      await h.close()
    }
    check((await hashSource({ ...f, path: target })) === f.sha256, 'Restore verification failed')
  }
  guard(ctx, t)
  await io.mkdir(plan.destination, { mode: 0o700 })
  const restored = []
  for (const f of plan.files) {
    const target = restoredPath(plan.destination, f.relative)
    await parentFor(target)
    const temp = restoredPath(stage, f.relative)
    try {
      await io.link(temp, target)
    } catch (e) {
      if (!['ENOSYS', 'ENOTSUP', 'EPERM', 'EXDEV', 'EOPNOTSUPP'].includes(e.code)) throw e
      await io.copyFile(temp, target, fs.COPYFILE_EXCL)
    }
    check((await hashSource({ ...f, path: target })) === f.sha256, 'Restore finalization failed')
    restored.push({
      ...pick(f, 'id name role size sha256 checkpoint run runShared'),
      path: target,
      ...(await currentFile({ ...f, path: target })),
      volume: String((await io.lstat(target, { bigint: true })).dev),
      allocated: process.platform === 'win32' ? undefined : (await io.stat(target)).blocks * 512,
    })
    await io.unlink(temp)
  }
  // Remove only directories that are still empty and were created in our private staging folder.
  const folders = new Set()
  for (const f of plan.files) {
    let dir = path.dirname(restoredPath(stage, f.relative))
    while (dir !== stage) {
      folders.add(dir)
      dir = path.dirname(dir)
    }
  }
  for (const dir of [...folders].sort((a, b) => b.length - a.length)) await io.rmdir(dir).catch(() => {})
  await io.rmdir(stage).catch(() => {})
  delete t.staging
  delete t.staged
  t.restored = restored
  t.verified = true
  ctx.edit((p) => {
    const record = p.archives.find((a) => a.id === t.archive)
    if (record && plan.files.length === record.files.length) {
      record.verified = true
      delete record.catalogOnly
      delete record.issue
    }
    for (const f of allFiles(p)) {
      const copy = restored.find((x) => x.id === f.id && x.sha256 === f.sha256)
      if (!copy) continue
      if (record?.verified && f.archive === record.id) f.verified = true
      ;(f.copies ||= []).push(copy.path)
      if (['drive', 'missing', 'removed', 'offline'].includes(f.status)) {
        f.previous = f.path
        Object.assign(f, pick(copy, 'path mtime identity allocated volume'), {
          status: 'local',
          links: 1,
          restoredBy: t.id,
          aliases: [],
        })
        delete f.eviction
      }
    }
    const affected = new Set(restored.map((f) => f.checkpoint))
    for (const { cp } of allCheckpoints(p)) if (affected.has(cp.id)) refreshPortableCheckpoint(cp)
  })
}

async function runTransfer(ctx, t) {
  check(!live.has(t.id), 'Transfer already running')
  t.worker = process.pid
  t.status = 'running'
  t.phase = t.kind === 'restore' ? 'downloading' : 'uploading'
  delete t.error
  save(ctx, t)
  live.set(t.id, 'running')
  try {
    const store = getStore(ctx, t.drive)
    if (t.kind === 'backup') await runBackup(ctx, t, store)
    else await runRestore(ctx, t, store)
    t.status = 'completed'
    t.phase = 'verified'
  } catch (e) {
    if (e !== stopTransfer) {
      if (t.kind === 'restore' && /Archive (size|checksum)|File integrity|Drive size/.test(e.message))
        invalidate(ctx, t.archive, e)
      t.status = 'failed'
      t.error = e.message
      t.verified = false
    }
  } finally {
    live.delete(t.id)
    t.updated = now()
    save(ctx, t)
    ctx.event('drive.' + t.kind, t.id, { status: t.status, archive: t.archive, error: t.error })
  }
  return t
}
async function launch(ctx, a, kind, wait = false) {
  check(a.confirm === true, 'Review the selection and explicitly confirm to proceed')
  const p = ctx.read()
  const t = {
    id: id(),
    kind,
    worker: process.pid,
    progress: 0,
    created: now(),
    status: 'queued',
    drive: p.drive,
    verified: false,
    bandwidth: Number(a.bandwidth) || undefined,
  }
  getStore(ctx, p.drive)
  if (kind === 'backup') {
    const plan = await preview(ctx, a)
    check(a.fingerprint === plan.fingerprint, 'Preview changed. Review the new file selection.')
    check(!plan.missing.length, 'Missing files: ' + plan.missing.join(', '))
    check(
      plan.connected && (plan.available == null || plan.bytes + plan.overhead <= plan.available),
      'Destination unavailable or insufficient free space',
    )
    const files = sourceEntries(plan, p)
    Object.assign(t, {
      archive: id(),
      name: p.name + ' · ' + (a.include || 'weights'),
      files,
      report: plan.report,
      total: plan.bytes + plan.overhead,
      partSize: p.drive.provider === 'google' ? 4 * 1024 * 1024 : PART,
      dependencies: plan.dependencies,
    })
  } else {
    const plan = await restorePlan(ctx, a)
    check(plan.bytes <= plan.available && !plan.missing.length, 'Not enough space or missing dependencies')
    const archive = p.archives.find((x) => x.id === a.archive)
    getStore(ctx, archive.drive)
    Object.assign(t, {
      archive: a.archive,
      total: plan.bytes,
      destination: plan.destination,
      checkpoints: a.checkpoints,
    })
  }
  ctx.edit((p) => p.transfers.push(structuredClone(t)))
  const task = runTransfer(ctx, t)
  if (wait) return await task
  void task.catch((e) => console.error('Transfer journal error:', e.message))
  return pick(t, 'id kind status total progress archive')
}
function control(ctx, a) {
  const t = ctx.read().transfers.find((x) => x.id === a.id)
  check(t && !['completed', 'canceled'].includes(t.status), 'Transfer is unavailable')
  if (a.action === 'resume' || a.action === 'retry') {
    check(!live.has(t.id) && !otherWorker(t), 'Wait for the current transfer to pause')
    getStore(ctx, t.drive)
    void runTransfer(ctx, t).catch((e) => console.error('Transfer journal error:', e.message))
  } else {
    check(['pause', 'cancel'].includes(a.action), 'Invalid transfer action')
    if (live.has(t.id)) live.set(t.id, a.action)
    else if (otherWorker(t))
      ctx.edit((p) => {
        p.transfers.find((x) => x.id === t.id).request = a.action
      })
    else {
      t.status = a.action === 'pause' ? 'paused' : 'canceled'
      save(ctx, t)
    }
  }
  return pick(t, 'id kind status total progress archive')
}

function parseBytes(value) {
  const m = /^([0-9]+(?:\.[0-9]+)?)\s*([kmgtp])?(i)?b?$/i.exec(String(value ?? '0').trim())
  check(m, 'Use an amount such as 20GB or 20GiB')
  const bytes = Number(m[1]) * (m[3] ? 1024 : 1000) ** ' kmgtp'.indexOf(m[2]?.toLowerCase() || ' ')
  check(Number.isSafeInteger(Math.round(bytes)), 'Invalid budget')
  return Math.ceil(bytes)
}
function inventory(p) {
  const files = allFiles(p).flatMap(physicalCopies).filter(isFileLocal)
  const known = new Map()
  const hashes = new Map()
  let shared = 0
  let allocated = 0
  let uncertain = 0
  for (const f of files) {
    if (!f.identity || f.demo) {
      uncertain += f.size
      continue
    }
    if (known.has(f.identity)) {
      if (known.get(f.identity).length === 1) shared += f.size
      known.get(f.identity).push(f)
    } else {
      known.set(f.identity, [f])
      if (f.allocated != null) allocated += f.allocated
      else uncertain += f.size
      if (/^[a-f0-9]{64}$/i.test(f.sha256) && !f.active && !f.writing) {
        const key = f.sha256 + ':' + f.size
        if (!hashes.has(key)) hashes.set(key, new Set())
        hashes.get(key).add(f.identity)
      }
    }
  }
  return { known, hashes, shared, allocated, uncertain, logical: sum(files) }
}
function lastRestoreRate(p) {
  for (const t of [...(p.transfers || [])].reverse()) {
    if (t.kind !== 'restore' || !t.verified || t.status !== 'completed' || !sameDrive(t.drive, p.drive))
      continue
    const ms = Date.parse(t.updated) - Date.parse(t.created)
    if (ms > 0 && Number.isFinite(t.total) && t.total > 0) return (t.total * 1000) / ms
  }
  return null
}
// Scenario sizes overlap and are never added to the executable plan's savings.
function scenarios(run, cp, local, hashes) {
  const ids = new Set(local.map((f) => f.identity))
  const copies = local.filter(
    (f) =>
      !f.demo &&
      f.identity &&
      !f.active &&
      !f.writing &&
      [...(hashes.get(f.sha256 + ':' + f.size) || [])].some((id) => !ids.has(id)),
  )
  const older = run.checkpoints.some(
    (c) =>
      c.complete &&
      (Number.isFinite(cp.step) && Number.isFinite(c.step)
        ? c.step > cp.step
        : Number.isFinite(cp.epoch) && Number.isFinite(c.epoch) && c.epoch > cp.epoch),
  )
  const state = local.filter((f) => f.role === 'state')
  const optimizer = state.filter((f) => /^optimizer(?:[._-]|$)/i.test(f.name))
  const measured =
    local.length &&
    local.every(
      (f) =>
        f.compression?.measured === true &&
        /^[a-f0-9]{64}$/i.test(f.sha256) &&
        f.sha256 === f.compression.sha256 &&
        Number.isSafeInteger(f.compression.compressedBytes) &&
        f.compression.compressedBytes > 0,
    )
  const bytes = sum(local)
  const options = []
  function add(name, bytes, impact) {
    options.push({ name, bytes, impact, rank: options.length + 1 })
  }
  if (copies.length)
    add(
      'Verified duplicate',
      sum(copies),
      'Independent SHA-256 match. Recheck before relying on another copy.',
    )
  if (run.status === 'failed' && bytes) add('Failed attempt', bytes, 'Preserve any useful partial progress.')
  if (older && bytes)
    add('Older intermediate', bytes, 'This point would need restoring for inference or branching.')
  if (state.length)
    add(
      'Optimizer state only',
      optimizer.length ? sum(optimizer) : null,
      'Separate optimizer files by name. Losing them prevents exact continuation. Keep weights unchanged.',
    )
  if (bytes) {
    add(
      'Migrate to another drive',
      bytes,
      'Needs destination space. Source remains until separately released.',
    )
    add('Verified offload', bytes, 'Restore from an independently verified archive to use locally.')
    add(
      'Compression',
      measured ? Math.max(0, bytes - local.reduce((s, f) => s + f.compression.compressedBytes, 0)) : null,
      measured
        ? 'Measured size reduction for matching file hashes. Decompress before use.'
        : 'Requires measured compressed sizes for these exact files.',
    )
  }
  return {
    options,
    priority:
      copies.length && copies.length === local.length ? 0 : run.status === 'failed' ? 1 : older ? 2 : 3,
  }
}
function otherProjectReferences(ctx, p) {
  const references = new Set()
  function add(f) {
    for (const address of [f.identity, f.path, ...(f.aliases || []), ...(f.copies || [])])
      if (address) references.add(address)
  }
  for (const project of ctx.workloads?.() || []) {
    if (project.id === p.id) continue
    for (const file of allFiles(project)) for (const copy of physicalCopies(file)) add(copy)
    for (const job of project.jobs || []) {
      if (!active(job) && job.status !== 'approved') continue
      for (const input of job.inputs || []) add(typeof input === 'string' ? { path: input } : input)
    }
  }
  return references
}
function storagePlan(ctx, p, a) {
  const restoreRateBps = lastRestoreRate(p)
  const { known, hashes, ...stats } = inventory(p)
  const other = otherProjectReferences(ctx, p)
  const items = []
  const ids = list(a.checkpoints)
  const protect = list(a.protect)
  const candidates = allCheckpoints(p).filter(({ cp }) => !ids.length || ids.includes(cp.id))
  const sign = []
  const projectBusy = [...p.jobs, ...p.runs].some(active)
  const primary = metric(p)
  const winners = new Map()
  for (const { run, cp } of candidates) {
    const local = cp.files.filter(isFileLocal)
    const reasons = []
    const consumers = unique(
      p.runs
        .filter(
          (r) =>
            r.checkpoints.some((c) => c.dependencies?.includes(cp.id)) ||
            (r.id !== run.id &&
              (r.dependencies?.includes(cp.id) ||
                r.parentCheckpoint === cp.id ||
                (r.parent === run.id && !r.parentCheckpoint && !['recipe', 'code'].includes(r.relation)) ||
                [...r.files, ...r.checkpoints.flatMap((c) => c.files)].some(
                  (f) => f.identity && local.some((x) => x.identity === f.identity),
                ))),
        )
        .map((r) => r.id),
    )
    if (consumers.length) reasons.push('Shared with ' + consumers.join(', '))
    if (cp.files.some((f) => other.has(f.path) || other.has(f.identity)))
      reasons.push('Used by another project')
    if (projectBusy) reasons.push('Active or queued work')
    if (run.starred || cp.starred) reasons.push('Starred')
    if (run.published || cp.published) reasons.push('Published')
    if (run.pinned || cp.pinned || cp.retained || cp.important || run.important)
      reasons.push('Explicitly retained')
    if (run.id === p.baseline) reasons.push('Baseline')
    if (!['completed', 'failed', 'canceled'].includes(run.status)) reasons.push('Unfinished or unknown run')
    if (protect.some((tag) => (run.tags || []).includes(tag) || (cp.tags || []).includes(tag)))
      reasons.push('Protected tag')
    if (!winners.has(run)) winners.set(run, selectByScore(run, primary))
    if (cp.best || winners.get(run).has(cp.id)) reasons.push('Best ' + p.metric)
    const resume = run.checkpoints
      .filter((c) => c.complete && c.resumable)
      .sort((a, b) => (b.step ?? b.epoch ?? 0) - (a.step ?? a.epoch ?? 0))
    if (cp.id === resume[0]?.id) reasons.push('Latest resumable')
    if (!cp.complete || cp.missing?.length || cp.missingDependencies?.length)
      reasons.push('Incomplete checkpoint')
    if (!local.length || local.length !== cp.files.length) reasons.push('Local group unavailable')
    if (local.some((f) => f.quarantine)) reasons.push('An earlier copy is still in quarantine')
    if (local.some((f) => !f.identity || f.mtime == null || f.demo))
      reasons.push('Unconfirmed physical identity')
    if (local.some((f) => f.links > 1 || f.aliases?.length || known.get(f.identity)?.length > 1))
      reasons.push('Shared or aliased location')
    if (local.some((f) => f.active || f.writing)) reasons.push('Active write')
    if (
      local.some(
        (f) =>
          f.synced ||
          /(?:^|[\\/])(OneDrive[^\\/]*|Google Drive|Dropbox|iCloud Drive|My Drive)(?:[\\/]|$)/i.test(f.path),
      )
    )
      reasons.push('Synchronized folder')
    if (p.drive?.provider === 'local' && local.some((f) => folderInside(f.path, p.drive.destination)))
      reasons.push('Archive and source locations overlap')
    if (!p.drive || local.some((f) => !sourceCopy(p, f))) reasons.push('No verified independent archive')
    const { options, priority } = scenarios(run, cp, local, hashes)
    const restoreBytes =
      cp.complete && cp.files.length && cp.files.every((f) => Number.isSafeInteger(f.size) && f.size >= 0)
        ? sum(cp.files)
        : null
    const losses = []
    if (cp.files.some((f) => f.role === 'weights')) losses.push('Local inference and initialization')
    if (cp.resumable || cp.files.some((f) => f.role === 'state')) losses.push('Local continuation')
    if (cp.files.some((f) => ['config', 'source', 'data'].includes(f.role)))
      losses.push('Local reproduction inputs')
    if (consumers.length) losses.push('Inputs used by ' + consumers.join(', '))
    const bytes = sum(local)
    const uniqueBytes = local.every((f) => f.allocated != null) ? sum(local, 'allocated') : null
    const eligible = !reasons.length
    items.push({
      run: run.id,
      checkpoint: cp.id,
      paths: cp.files.map((f) => f.path),
      bytes,
      uniqueBytes,
      consumers,
      protections: reasons,
      losses,
      alternatives: options.map((o) => o.name),
      options,
      eligible,
      restoreBytes,
      restoreRateBps,
      restoreSeconds:
        restoreRateBps && restoreBytes != null ? Math.ceil(restoreBytes / restoreRateBps) : null,
      observedGpuHours: Number.isFinite(run.gpuHours) && run.gpuHours >= 0 ? run.gpuHours : null,
      priority,
    })
    sign.push(cp.files.map((f) => pick(f, 'id path identity mtime sha256 size archive role')))
  }
  check(
    ids.every((id) => items.some((m) => m.checkpoint === id)),
    'Invalid checkpoint selection',
  )
  items.sort(
    (a, b) => Number(b.eligible) - Number(a.eligible) || a.priority - b.priority || b.bytes - a.bytes,
  )
  const budget = a.budget == null ? undefined : parseBytes(a.budget)
  const target = budget == null ? parseBytes(a.free) : Math.max(0, stats.allocated + stats.uncertain - budget)
  const reclaimable = sum(
    items.filter((i) => i.eligible),
    'uniqueBytes',
  )
  const fingerprint = digest([p.id, p.drive, items, sign, target])
  return {
    ...stats,
    items,
    target,
    reclaimable,
    shortfall: Math.max(0, target - reclaimable),
    fingerprint,
    warning:
      'Quarantine keeps files on the same volume. It frees no space until you separately remove the retained copies.',
  }
}

async function validateOffload(ctx, files) {
  const p = ctx.read()
  const validated = new Set()
  for (const f of files) {
    const a = p.archives.find((a) => a.id === f.archive)
    const store = getStore(ctx, a?.drive)
    check(a?.verified && sourceCopy(p, f), 'Archive not verified')
    if (!validated.has(a.id)) {
      try {
        await confirmManifest(store, a)
        for (const part of a.files) await verifyFile(store, part)
      } catch (e) {
        invalidate(ctx, a.id, e)
        throw e
      }
      validated.add(a.id)
    }
    const stat = await currentFile(f)
    check(stat.links === 1 && (await io.realpath(f.path)) === f.path, 'Refusing shared or redirected path')
    check((await hashSource(f)) === f.sha256, 'Stale preview: source checksum changed')
  }
}
async function offload(ctx, a, checkRule) {
  check(ctx.human && a.confirm === true && a.fingerprint, 'Review a plan and confirm quarantine')
  const verifyPlan = () => {
    const plan = storagePlan(ctx, ctx.read(), a)
    check(plan.fingerprint === a.fingerprint, 'Stale plan. Review the changed selection.')
    check(plan.items.length && plan.items.every((i) => i.eligible), 'Protected or unavailable checkpoint')
    return plan
  }
  const plan = verifyPlan()
  const ids = new Set(plan.items.map((i) => i.checkpoint))
  const files = allCheckpoints(ctx.read())
    .filter((i) => ids.has(i.cp.id))
    .flatMap((i) => i.cp.files)
  await validateOffload(ctx, files)
  checkRule?.()
  verifyPlan()
  const op = { id: id(), created: now(), status: 'in progress', files: [], released: 0 }
  ctx.edit((p) => (p.quarantine ||= []).push(structuredClone(op)))
  const record = (status, error) => {
    op.status = status
    op.error = error
    ctx.edit((p) =>
      Object.assign(
        p.quarantine.find((q) => q.id === op.id),
        op,
      ),
    )
  }
  try {
    for (const f of files) {
      const dir = await io.mkdtemp(path.join(path.dirname(f.path), '.mlm-quarantine-'))
      const quarantine = path.join(dir, path.basename(f.path))
      const entry = { ...pick(f, 'id path sha256 size restoredBy'), quarantine, status: 'moving' }
      op.files.push(entry)
      record('in progress')
      // Serialize the last cross-project check and rename with catalog writers.
      // File and archive checks that require streaming run outside this transaction.
      ctx.edit((p) => {
        const group = allCheckpoints(p).find(({ cp }) => cp.files.some((z) => z.id === f.id))
        const original = group?.cp.files.find((z) => z.id === f.id)
        check(
          original &&
            isFileLocal(original) &&
            original.path === f.path &&
            original.identity === f.identity &&
            original.sha256 === f.sha256 &&
            original.archive === f.archive,
          'Catalog changed while quarantining',
        )
        const latest = storagePlan(ctx, p, { ...a, checkpoints: [group.cp.id] })
        // Earlier files in this same group are already safely quarantined.
        check(
          latest.items.every((x) => x.protections.every((reason) => reason === 'Local group unavailable')),
          'New protection detected',
        )
        getStore(ctx, p.archives.find((z) => z.id === f.archive)?.drive)
        checkRule?.()
        const current = checkedFile(f, lstatSync(f.path, { bigint: true }))
        check(current.links === 1 && realpathSync(f.path) === f.path, 'Source changed during review')
        renameSync(f.path, quarantine)
        entry.status = 'quarantined'
        Object.assign(original, { status: 'drive', quarantine })
        Object.assign(
          p.quarantine.find((q) => q.id === op.id),
          op,
        )
      })
    }
    record('completed')
  } catch (e) {
    // A blocked move has no private copy to undo. Keep the successful moves.
    if (op.files.at(-1)?.status === 'moving') {
      const unmoved = op.files.pop()
      await io.rmdir(path.dirname(unmoved.quarantine)).catch(() => {})
    }
    record('failed', e.message)
    throw e
  }
  return op
}

async function undo(ctx, a) {
  check(ctx.human && a.confirm === true, 'Confirm quarantine recovery')
  const op = ctx.read().quarantine?.find((q) => q.id === a.id)
  check(
    op && !['releasing', 'offloaded', 'in progress'].includes(op.status),
    'This operation requires verified archive restore or is still active',
  )
  for (const file of op.files.filter((f) => ['quarantined', 'moving'].includes(f.status))) {
    // A branch or map may have attached another verified copy since the move.
    // Recover the original identity along with the path when switching back.
    const original = await locationForCopy(file, file.quarantine)
    // Native exclusive hard link avoids replacing a file from a subsequent run.
    await io.link(file.quarantine, file.path)
    await io.unlink(file.quarantine)
    await io.rmdir(path.dirname(file.quarantine)).catch(() => {})
    file.status = 'restored'
    ctx.edit((p) => {
      const f = allFiles(p).find((z) => z.id === file.id)
      if (f && f.quarantine === file.quarantine && f.sha256 === file.sha256) {
        if (f.identity !== original.identity || f.path !== file.path)
          Object.assign(f, original, { path: file.path, restoredBy: file.restoredBy })
        f.status = 'local'
        delete f.changedNs // Linking and unlinking changed the inode's ctime.
        delete f.quarantine
      }
      Object.assign(
        p.quarantine.find((q) => q.id === op.id),
        op,
      )
    })
  }
  op.status = 'restored'
  ctx.edit((p) =>
    Object.assign(
      p.quarantine.find((q) => q.id === op.id),
      op,
    ),
  )
  return op
}

async function branch(ctx, a) {
  const p = ctx.read()
  const cp = allCheckpoints(p).find((x) => x.cp.id === a.checkpoint)?.cp
  check(cp?.complete, 'Choose a complete checkpoint')
  const required = cp.files.filter((f) => a.requireState || f.role !== 'state')
  const archive = p.archives.find(
    (z) =>
      sameDrive(z.drive, p.drive) &&
      (z.verified || z.catalogOnly) &&
      required.every((f) => z.files.some((x) => x.id === f.id && x.sha256 === f.sha256)),
  )
  check(archive, 'Connect a destination with a verified archive containing all required files')
  const t = await launch(ctx, { ...a, archive: archive.id, checkpoints: [cp.id] }, 'restore', true)
  check(t.status === 'completed', t.error || 'The restore did not complete')
  const files = t.restored.sort((a, b) => Number(b.checkpoint === cp.id) - Number(a.checkpoint === cp.id))
  return { directory: t.destination, path: files.find((f) => f.role === 'weights')?.path, files }
}

export async function handle(ctx, action, a = {}) {
  if (action === 'drive.preview') return preview(ctx, a)
  if (action === 'storage.plan') return storagePlan(ctx, ctx.read(), a)
  if (action === 'drive.backup') {
    if (!ctx.human) {
      const approval = ctx.read().driveApproval
      check(
        a.fingerprint && approval?.fingerprint === a.fingerprint && approval.expires > Date.now(),
        'A human must review this selection before delegating the transfer',
      )
      ctx.edit((p) => {
        delete p.driveApproval
      })
    }
    return launch(ctx, a, 'backup')
  }
  check(ctx.human, 'This action requires human review')
  switch (action) {
    case 'drive.publish.preview':
      return publishReport(ctx, a, false)
    case 'drive.publish':
      return publishReport(ctx, a, true)
    case 'drive.share.preview':
      return shareReport(ctx, a, false)
    case 'drive.share':
      return shareReport(ctx, a, true)
    case 'drive.sync.preview':
    case 'drive.sync.enable':
    case 'drive.sync.disable':
    case 'drive.sync.now':
      return syncCommand(ctx, action, a, makeReport)
    case 'drive.map.preview':
    case 'drive.map':
      return mapLocalRoot(ctx, a, action === 'drive.map')
    case 'drive.recover.preview':
      return recover(ctx, a, false)
    case 'drive.recover':
      return recover(ctx, a, true)
    case 'drive.resolve':
      return resolve(ctx, a)
    case 'drive.policy.preview':
      return policyPlan(ctx, a.settings || {})
    case 'drive.policy.enable':
      return setPolicy(ctx, a)
    case 'drive.policy.disable':
      return ctx.edit((p) => {
        delete p.backupRule
        return { enabled: false }
      })
    case 'drive.approve': {
      const plan = await preview(ctx, a)
      check(
        a.confirm && plan.fingerprint === a.fingerprint && plan.connected && !plan.missing.length,
        'Review the current selection first',
      )
      return ctx.edit(
        (p) => (p.driveApproval = { fingerprint: plan.fingerprint, expires: Date.now() + 15 * 60 * 1000 }),
      )
    }
    case 'drive.oauth.cancel':
      return cancelSignIn(ctx)
    case 'drive.oauth':
      return connect(ctx, { ...a, provider: 'google', authorize: true })
    case 'drive.connect':
      return connect(ctx, a)
    case 'drive.disconnect':
      return disconnect(ctx)
    case 'drive.status':
      return { ...(await status(ctx)), desktopOAuth: !!ctx.desktop?.openExternal }
    case 'drive.restore.preview':
      return restorePlan(ctx, a)
    case 'drive.restore':
      return launch(ctx, a, 'restore')
    case 'drive.control':
      return control(ctx, a)
    case 'drive.branch':
      return branch(ctx, a)
    case 'storage.budget.preview':
    case 'storage.budget.enable':
    case 'storage.budget.disable':
    case 'storage.budget.run':
      return budgetCommand(ctx, action, a, { storagePlan, validateOffload, offload })
    case 'storage.migrate.preview':
      return migrationPlan(ctx, a)
    case 'storage.migrate':
      return migrate(ctx, a)
    case 'storage.rollback':
      return rollbackMigration(ctx, a)
    case 'storage.cancel':
      return ctx.edit((p) => {
        const m = p.migrations?.find((x) => x.id === a.id)
        check(m?.status === 'copying', 'No migration in progress')
        m.status = 'canceled'
        return { id: m.id, status: m.status }
      })
    case 'storage.offload':
      return offload(ctx, a)
    case 'storage.undo':
      return undo(ctx, a)
    default:
      throw Error('Unknown archive operation')
  }
}

// Automation is scoped to a specific destination and approved inputs. Never
// schedule quarantine, sharing or a guessed source from a newly discovered run.
function ruleRequest(p, settings) {
  const include = settings.include || 'metadata'
  check(['metadata', 'weights', 'full'].includes(include), 'Invalid automatic preservation set')
  const target = settings.select || 'starred'
  check(['best', 'starred', 'latest', 'threshold'].includes(target), 'Unknown checkpoint rule')
  const excluded = list(settings.exclusions)
  if (include === 'metadata')
    return { include, runs: p.runs.filter((r) => !excluded.includes(r.id)).map((r) => r.id) }
  const selectedMetric = metric(p, settings.metric || p.metric)
  const threshold = target === 'threshold' ? Number(settings.threshold) : undefined
  if (target === 'threshold') check(Number.isFinite(threshold), 'A numeric threshold is required')
  const checkpoints = []
  for (const r of p.runs) {
    if (excluded.includes(r.id) || active(r) || r.status !== 'completed') continue
    const candidates = r.checkpoints.filter(
      (c) =>
        c.complete &&
        !excluded.includes(c.id) &&
        !c.files.some((f) => f.demo || excluded.some((s) => f.path?.includes(s))),
    )
    if (target === 'latest') {
      const cp = candidates
        .filter((c) => c.resumable)
        .sort((a, b) => (b.step ?? b.epoch ?? 0) - (a.step ?? a.epoch ?? 0))[0]
      if (cp) checkpoints.push(cp.id)
    } else if (target === 'starred') {
      checkpoints.push(...candidates.filter((c) => c.starred).map((c) => c.id))
    } else {
      for (const id of selectByScore(r, selectedMetric, candidates, threshold)) checkpoints.push(id)
    }
  }
  check(checkpoints.length, 'No eligible checkpoints match the rule')
  return { include, checkpoints }
}
async function policyPlan(ctx, settings) {
  const p = ctx.read()
  const request = ruleRequest(p, settings)
  check(!request.runs || request.runs.length || !p.runs.length, 'No runs match the rule')
  const plan = await preview(ctx, request)
  if (settings.budget) {
    const total = p.archives
      .filter((a) => a.verified && sameDrive(a.drive, p.drive))
      .reduce((s, a) => s + a.bytes, 0)
    if (plan.bytes + plan.overhead + total > parseBytes(settings.budget))
      plan.missing.push('Archive budget would be exceeded')
  }
  // Expanding a selected child's dependencies can pull an excluded parent
  // back into the plan, even when its path contains neither record ID.
  const excluded = list(settings.exclusions)
  if (
    plan.files.some(
      (f) =>
        excluded.includes(f.run) ||
        excluded.includes(f.checkpoint) ||
        excluded.some((s) => f.path?.includes(s)),
    )
  )
    plan.missing.push('A required dependency matches an exclusion')
  if (
    request.include === 'metadata' &&
    plan.report.runs.some((r) => r.checkpoints.some((cp) => excluded.includes(cp.id)))
  )
    plan.missing.push('Metadata includes an excluded checkpoint. Exclude its run to omit it.')
  return { ...plan, request, ruleFingerprint: digest([settings, plan.fingerprint]) }
}
async function setPolicy(ctx, a) {
  const settings = pick(
    a.settings || {},
    'include select metric threshold exclusions bandwidth budget quietStart quietEnd pauseDuringTraining',
  )
  const plan = await policyPlan(ctx, settings)
  check(
    plan.ruleFingerprint === a.ruleFingerprint && a.confirm === true,
    'Review the rule preview and confirm',
  )
  check(plan.connected && !plan.missing.length, plan.missing.join(', ') || 'Connect a backup destination')
  return ctx.edit(
    (p) =>
      (p.backupRule = {
        settings,
        drive: p.drive,
        approved: p.runs.map((r) => r.id),
        reviewedSidecars: plan.files
          .filter((f) => !['weights', 'state'].includes(f.role))
          .map((f) => digest([f.id, f.path, f.role, f.sha256])),
        created: now(),
        status: 'enabled',
      }),
  )
}
async function applyPolicy(ctx) {
  const p = ctx.metadata()
  const rule = p.backupRule
  if (!rule || p.transfers.some((t) => ['running', 'queued'].includes(t.status))) return
  const update = (state) =>
    ctx.edit((p) => {
      if (p.backupRule?.created === rule.created) Object.assign(p.backupRule, state)
    })
  try {
    if (!p.drive || !sameDrive(p.drive, rule.drive)) throw Error('Reconnect the approved destination')
    const s = rule.settings
    const hour = new Date().getHours()
    const quiet =
      s.quietStart > s.quietEnd
        ? hour >= s.quietStart || hour < s.quietEnd
        : hour >= s.quietStart && hour < s.quietEnd
    if (quiet || (s.pauseDuringTraining && p.runs.some(active))) return
    const plan = await policyPlan(ctx, s)
    check(plan.connected && !plan.missing.length, plan.missing.join(', ') || 'Destination unavailable')
    check(
      plan.report.runs.every((r) => rule.approved.includes(r.id)) &&
        plan.files.every((f) => rule.approved.includes(f.run)),
      'New runs require a new review',
    )
    check(
      plan.files.every(
        (f) =>
          ['weights', 'state'].includes(f.role) ||
          (f.sha256 && rule.reviewedSidecars?.includes(digest([f.id, f.path, f.role, f.sha256]))),
      ),
      'Review new or changed raw configuration and tokenizer files',
    )
    if (plan.fingerprint === rule.previous || (s.include !== 'metadata' && !plan.bytes)) return
    check(ctx.read().backupRule?.created === rule.created, 'Rule changed')
    const t = await launch(
      ctx,
      { ...plan.request, fingerprint: plan.fingerprint, confirm: true, bandwidth: s.bandwidth },
      'backup',
    )
    update({ last: t.id, status: 'enabled', previous: plan.fingerprint })
  } catch (e) {
    if (rule.status !== e.message) update({ status: e.message })
  }
}
export function startArchive(ctx) {
  const interrupted = (t) => ['queued', 'running'].includes(t.status) && !live.has(t.id) && !otherWorker(t)
  if (ctx.summary().transferring !== false && ctx.metadata().transfers.some(interrupted))
    ctx.edit((p) => {
      for (const t of p.transfers.filter(interrupted)) {
        t.status = 'paused'
        t.phase = 'interrupted'
      }
    })
  let busy = false
  const timer = setInterval(async () => {
    if (busy) return
    busy = true
    try {
      if (ctx.summary().archivePending === false) return
      await applyPolicy(ctx)
      if (ctx.metadata().catalogSync?.enabled) await syncNow(ctx, makeReport)
      if (ctx.metadata().offloadRule?.enabled)
        await budgetCommand(ctx, 'storage.budget.run', {}, { storagePlan, validateOffload, offload })
    } catch (e) {
      console.error('Archive rule check failed:', e.message)
    } finally {
      busy = false
    }
  }, 60000)
  timer.unref()
  return () => clearInterval(timer)
}

// Migration is deliberately copy-first. The original and migrated locations
// remain recoverable even if the process exits before the catalog switch.
const locationFields =
  'path name status identity sha256 size allocated links aliases volume machine distribution mtime changedNs'
const physicalCopies = (f) =>
  [
    f,
    f.original,
    f.alternative,
    f.quarantine && f.status === 'drive' ? { ...f, path: f.quarantine, status: 'local' } : null,
  ].filter(Boolean)
function migrationIdle(p) {
  check(![...p.runs, ...p.jobs].some(active), 'Wait for running or queued jobs before switching paths')
  check(
    !p.transfers.some((t) => ['running', 'queued'].includes(t.status)),
    'Wait for transfers before switching paths',
  )
}
async function migrationPlan(ctx, a) {
  const p = ctx.read()
  migrationIdle(p)
  check(!p.migrations?.some((m) => m.status === 'copying'), 'Another migration is in progress')
  const destination = await cleanPath(a.destination)
  const { available } = await freeSpace(path.dirname(destination))
  const ids = new Set(list(a.checkpoints))
  check(ids.size, 'Choose one or more complete checkpoints')
  const files = [],
    warnings = new Set(),
    targets = new Set(),
    seen = new Set()
  for (const key of ids) {
    const record = allCheckpoints(p).find((x) => x.cp.id === key)
    check(record?.cp.complete && record.cp.files.length, 'Missing or incomplete checkpoint ' + key)
    const { run, cp } = record
    check(!cp.missingDependencies?.length, 'Unresolved dependency for ' + key)
    for (const dep of [...(run.dependencies || []), ...(cp.dependencies || [])]) ids.add(dep)
    if (run.command) warnings.add('Review the recorded command for ' + run.id + ' before reusing it.')
    for (const f of run.files.filter((f) => f.role === 'source'))
      warnings.add('Check hard-coded paths in ' + f.path)
    for (const f of cp.files) {
      check(
        !f.demo && isFileLocal(f) && f.identity && f.sha256 && f.mtime != null,
        'Only online, indexed files with verified contents can move',
      )
      check(
        !f.migration && !f.quarantine && !f.alternative,
        'This file already has a retained copy. Review its history first.',
      )
      check(!seen.has(f.id), 'A file is shared by multiple checkpoint groups. Migrate one group at a time.')
      check((await io.realpath(f.path)) === f.path, 'Refusing a redirected file')
      await currentFile(f)
      seen.add(f.id)
      const name = path.basename(f.path)
      check(
        !/[<>:"\\|?*]/.test(name) && !/[ .]$/.test(name),
        'Filename is unsupported on the target filesystem',
      )
      const to = path.join(destination, safeComponent(run.id), safeComponent(cp.id), name)
      check(folderInside(to, destination) && !targets.has(to.toLowerCase()), 'Duplicate destination filename')
      targets.add(to.toLowerCase())
      files.push({
        ...pick(f, 'id path size sha256 identity mtime name role'),
        run: run.id,
        checkpoint: cp.id,
        to,
      })
    }
  }
  const bytes = sum(files)
  const fingerprint = digest([p.id, destination, files, ...warnings])
  return { destination, files, bytes, available, fingerprint, warnings: [...warnings] }
}
async function locationForCopy(f, target) {
  const s = await io.lstat(target, { bigint: true })
  const data = {
    path: target,
    name: path.basename(target),
    identity: String(s.dev) + ':' + s.ino,
    links: Number(s.nlink),
    volume: String(s.dev),
    size: Number(s.size),
    sha256: f.sha256,
    aliases: [],
    mtime: Number(s.mtimeNs) / 1e6,
    changedNs: String(s.ctimeNs),
    status: 'local',
    allocated: process.platform === 'win32' ? undefined : Number(s.blocks) * 512,
  }
  check(
    s.isFile() &&
      data.size === f.size &&
      (await io.realpath(target)) === target &&
      (await hashSource(data)) === f.sha256,
    'Destination integrity check failed',
  )
  return data
}
function migrationMember(p, row) {
  return p.runs
    .find((r) => r.id === row.run)
    ?.checkpoints.find((c) => c.id === row.checkpoint)
    ?.files.find((f) => f.id === row.id)
}
function switchLocation(f, location) {
  for (const field of locationFields.split(' ')) delete f[field]
  Object.assign(f, location)
}
async function migrate(ctx, a) {
  const plan = await migrationPlan(ctx, a)
  check(
    a.confirm === true && plan.fingerprint === a.fingerprint,
    'Review the exact migration paths and confirm',
  )
  check(plan.available >= plan.bytes, 'Insufficient free space at migration destination')
  const op = {
    id: id(),
    created: now(),
    files: plan.files,
    destination: plan.destination,
    bytes: plan.bytes,
    progress: 0,
    status: 'copying',
  }
  ctx.edit((p) => {
    migrationIdle(p)
    check(!p.migrations?.some((m) => m.status === 'copying'), 'Another migration is in progress')
    ;(p.migrations ||= []).push(structuredClone(op))
  })
  const progress = () =>
    ctx.edit((p) => {
      const record = p.migrations.find((m) => m.id === op.id)
      check(record?.status === 'copying', 'Migration canceled')
      record.progress = op.progress
    })
  try {
    await io.mkdir(plan.destination, { mode: 0o700 })
    for (const f of plan.files) {
      progress()
      await parentFor(f.to)
      const input = await sourceHandle(f)
      try {
        const output = await io.open(f.to, 'wx', 0o600)
        try {
          const hasher = createHash('sha256')
          for (let offset = 0; offset < f.size; offset += PART) {
            const part = await readBlock(input, offset, Math.min(f.size - offset, PART))
            hasher.update(part)
            await output.writeFile(part)
            op.progress += part.length
            progress()
          }
          await output.sync()
          check(hasher.digest('hex') === f.sha256, 'Source contents changed during migration')
        } finally {
          await output.close()
        }
      } finally {
        await input.close()
      }
    }
    const verified = []
    for (const f of plan.files) {
      await currentFile(f)
      const copy = await locationForCopy(f, f.to)
      check(copy.identity !== f.identity, 'Destination is an alias of the source')
      verified.push(copy)
    }
    return ctx.edit((p) => {
      migrationIdle(p)
      const job = p.migrations.find((m) => m.id === op.id)
      check(job?.status === 'copying', 'Migration canceled')
      const members = plan.files.map((row) => {
        const f = migrationMember(p, row)
        check(
          isFileLocal(f || {}) &&
            f.path === row.path &&
            f.identity === row.identity &&
            f.sha256 === row.sha256,
          'Catalog changed during migration',
        )
        return f
      })
      members.forEach((f, i) => {
        f.original = pick(f, locationFields)
        f.migration = op.id
        f.managedIdentity = verified[i].identity
        switchLocation(f, verified[i])
      })
      job.status = 'completed'
      job.verified = now()
      return job
    })
  } catch (e) {
    ctx.edit((p) => {
      const job = p.migrations.find((m) => m.id === op.id)
      if (job.status !== 'canceled') job.status = 'failed'
      job.error = e.message
    })
    throw e
  }
}
async function rollbackMigration(ctx, a) {
  const p = ctx.read()
  migrationIdle(p)
  const job = p.migrations?.find((m) => m.id === a.id)
  check(job?.status === 'completed' && a.confirm === true, 'Review a completed migration before rollback')
  for (const row of job.files) {
    const f = migrationMember(p, row)
    check(
      f?.migration === job.id && f.original?.path === row.path && f.path === row.to && !f.quarantine,
      'The current file reference has changed',
    )
    check(
      (await io.realpath(row.path)) === row.path && (await hashSource(row)) === row.sha256,
      'Original copy changed or unavailable',
    )
  }
  return ctx.edit((p) => {
    migrationIdle(p)
    const record = p.migrations.find((m) => m.id === a.id)
    check(record.status === 'completed', 'Migration changed')
    for (const row of record.files) {
      const f = migrationMember(p, row)
      check(
        f?.migration === record.id && f.original?.path === row.path && f.path === row.to && !f.quarantine,
        'The current file reference has changed',
      )
      f.alternative = pick(f, locationFields)
      switchLocation(f, f.original)
      delete f.original
      delete f.migration
      delete f.managedIdentity
    }
    record.status = 'rolled back'
    record.ended = now()
    return record
  })
}

// A shareable document has its own ID. Neither archive parts nor Drive folders
// can be permission targets. Save and grant are independent reviewed actions.
const htmlText = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';')
function reportDocument(report, notes) {
  const sections = report.runs.map((r) => {
    const rows = r.points.flatMap((pt) =>
      Object.entries(pt.values).map(
        ([metric, v]) =>
          '<tr>' +
          [pt.checkpoint, pt.epoch, pt.step, metric, v, report.metrics.find((m) => m.key === metric)?.unit]
            .map((cell) => '<td>' + htmlText(cell ?? '—') + '</td>')
            .join('') +
          '</tr>',
      ),
    )
    const heading = '<h2>' + htmlText(r.id) + ' · ' + htmlText(r.name || r.experiment) + '</h2>'
    const brief = notes ? '<p>' + htmlText(r.brief) + '</p>' : ''
    return (
      heading +
      brief +
      '<details open><summary>' +
      rows.length +
      ' measurements</summary><table><thead><tr><th>Checkpoint</th><th>Epoch</th><th>Step</th><th>Metric</th><th>Value</th><th>Unit</th></tr></thead><tbody>' +
      rows.join('') +
      '</tbody></table></details>'
    )
  })
  return (
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;"><title>Experiment results</title>' +
    '<style>body{max-width:860px;margin:24px auto;padding:0 16px;color:#1b2840;background:white;font:15px/1.6 system-ui}svg{max-width:100%;height:auto}table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:6px;text-align:left;border-bottom:1px solid #e0e5ed}summary{cursor:pointer}p{white-space:pre-wrap}</style>' +
    '<h1>' +
    htmlText(report.project.name) +
    '</h1>' +
    staticBundle(report)['figure.svg'] +
    sections.join('') +
    (notes ? '<h2>Notes</h2>' + report.notes.map((n) => '<p>' + htmlText(n.text) + '</p>').join('') : '') +
    '</html>'
  )
}
async function publishReport(ctx, a, save) {
  const drive = ctx.read().drive
  check(drive?.provider === 'google', 'Connect a private Google Drive first')
  const plan = await preview(ctx, { ...a, include: 'report' })
  check(plan.connected, 'Reconnect before saving a report')
  const html = reportDocument(plan.report, a.notes === true)
  const data = Buffer.from(html)
  check(data.length <= 5 * 1024 * 1024, 'Select fewer observations to publish a report smaller than 5 MiB')
  const fingerprint = digest([drive, html])
  const name = 'MLM-report-' + fingerprint.slice(0, 12) + '.html'
  const review = { account: drive.account, name, html, size: data.length, fingerprint }
  if (!save) return review
  check(a.confirm === true && fingerprint === a.fingerprint, 'Review the report contents before saving')
  const store = getStore(ctx, drive)
  const file = await store.put(data, 'html', name)
  const object = { id: file, size: data.length, sha256: hash(data) }
  await readVerified(store, object)
  const state = await store.reportState(file)
  check(!state.shared, 'Check report permissions in Google Drive before granting access')
  const record = { id: id(), name, drive, created: now(), object, grants: [] }
  ctx.edit((p) => (p.reports ||= []).push(record))
  return record
}
async function shareReport(ctx, a, grant) {
  const record = ctx.read().reports?.find((r) => r.id === a.id)
  check(record && record.drive?.provider === 'google', 'Select a published Google report')
  const recipient = String(a.recipient || '').trim()
  check(
    recipient.length <= 254 && /^[^\s,;<>@]+@[^\s,;<>@]+\.[^\s,;<>@]+$/.test(recipient),
    'Enter one recipient email address',
  )
  check(!a.role || a.role === 'reader', 'Only read-only access is supported')
  const store = getStore(ctx, record.drive)
  const file = record.object.id
  const state = await store.reportState(file)
  const html = (await readVerified(store, record.object)).toString('utf8')
  const fingerprint = digest([record.id, record.object, state.name, state.version, recipient, 'reader'])
  const plan = {
    name: state.name,
    recipient,
    role: 'reader',
    html,
    fingerprint,
    account: record.drive.account,
  }
  if (!grant) return plan
  check(
    a.confirm === true && a.fingerprint === fingerprint,
    'Review the recipient and file before granting access',
  )
  const permission = await store.grantRead(file, recipient)
  const entry = { recipient, role: 'reader', permission, created: now(), actor: ctx.actor }
  ctx.edit((p) => p.reports.find((r) => r.id === record.id).grants.push(entry))
  return entry
}

// A portable revision never supplies a native path. Walk the explicitly chosen
// root and hash size candidates in place. Even a uniquely named file needs a
// complete hash match before its path can be attached to a logical artifact.
async function mapLocalRoot(ctx, a, apply) {
  const p = ctx.read()
  const run = p.runs.find((r) => r.id === a.run)
  check(run && !active(run), 'Select a stopped run')
  const root = await realDirectory(a.root)
  const target = run.checkpoints
    .flatMap((cp) => cp.files)
    .filter((f) => !isFileLocal(f) && f.sha256 && f.size != null)
  check(target.length, 'No unavailable files with known checksums in this run')
  const sizes = new Set(target.map((f) => f.size))
  const byHash = new Map()
  const seen = new Set()
  let walked = 0,
    skipped = 0
  async function visit(folder, depth) {
    for (const ent of await io.readdir(folder, { withFileTypes: true })) {
      check(++walked <= 100000, 'Choose a narrower root with fewer than 100,000 entries')
      if (
        ent.name.startsWith('.') ||
        ['node_modules', '__pycache__'].includes(ent.name) ||
        ent.isSymbolicLink()
      )
        continue
      const file = path.join(folder, ent.name)
      try {
        if (ent.isDirectory() && depth < 12 && (await io.realpath(file)) === file)
          await visit(file, depth + 1)
        if (!ent.isFile()) continue
        const stat = await io.lstat(file, { bigint: true })
        if (!stat.isFile() || !sizes.has(Number(stat.size)) || (await io.realpath(file)) !== file) continue
        const identity = stat.dev + ':' + stat.ino
        if (seen.has(identity)) continue
        seen.add(identity)
        const found = {
          path: file,
          name: ent.name,
          size: Number(stat.size),
          identity,
          mtime: Number(stat.mtimeNs) / 1e6,
        }
        const sha256 = await hashSource(found)
        if (!byHash.has(sha256)) byHash.set(sha256, [])
        byHash.get(sha256).push({ ...found, sha256 })
      } catch (e) {
        if (!['EACCES', 'EPERM', 'ENOENT'].includes(e.code)) throw e
        skipped++
      }
    }
  }
  await visit(root, 0)
  const matches = [],
    missing = [],
    ambiguous = []
  for (const f of target) {
    const candidates = byHash.get(f.sha256) || []
    if (!candidates.length) missing.push(f.name)
    else if (candidates.length !== 1) ambiguous.push(f.name)
    else matches.push({ ...candidates[0], id: f.id, expected: f.name })
  }
  const fingerprint = digest([run.id, root, matches, missing, ambiguous])
  const plan = { root, matches, missing, ambiguous, skipped, fingerprint }
  if (!apply) return plan
  check(
    a.confirm === true && a.fingerprint === fingerprint && matches.length,
    'Review the verified path matches first',
  )
  const copies = []
  for (const m of matches) copies.push(await locationForCopy(m, m.path))
  ctx.edit((q) => {
    const r = q.runs.find((r) => r.id === run.id)
    check(r && !active(r), 'Run changed during mapping')
    for (const cp of r.checkpoints) {
      for (const file of cp.files) {
        const i = matches.findIndex((x) => x.id === file.id)
        if (i < 0) continue
        check(
          !isFileLocal(file) && file.sha256 === copies[i].sha256,
          'Local reference changed during mapping',
        )
        switchLocation(file, copies[i])
      }
      refreshPortableCheckpoint(cp)
    }
    ;(q.rootMappings ||= []).push({ id: id(), run: r.id, root, count: copies.length, created: now() })
  })
  return plan
}
