// Catalog plans are read only. Transfers are explicit and independently journaled.
// No training data is deserialized and no command from metadata is executed.
import { promises as io, constants as fs } from 'node:fs'
import path from 'node:path'
import { recover, resolve } from './portable.mjs'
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
const values = (r, c, key) =>
  r.points
    .filter((q) => matchedCheckpoint(r, q)?.id === c.id)
    .map((q) => q.values?.[key])
    .filter(Number.isFinite)
const unique = (l) => [...new Set(l)]
const isFileLocal = (f) => (!f.status || f.status === 'local') && f.path
const weightsRole = (r) => ['weights', 'tokenizer', 'config'].includes(r)
const rolesAllowed = new Set(['weights', 'state', 'config', 'tokenizer', 'data', 'log', 'other', 'source'])
const safeString = (s) =>
  String(s ?? '')
    .replace(/(bearer\s+|(?:token|secret|password|api[ _-]?key)\s*[:=]\s*)\S+/gi, '$1[redacted]')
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
          (parent === 'values' && (value[k] === null || typeof value[k] === 'number')),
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
function makeReport(p, runs, cps, mode, filter) {
  const metadata = mode === 'metadata'
  const allowed = new Set([...runs.map((r) => r.id), ...cps.map((c) => c.id), p.id])
  return sanitize({
    project: pick(p, 'id name objective brief baseline next metric'),
    metrics: p.metrics.map((m) => pick(m, 'key name unit split direction precision aggregation version')),
    runs: runs.map((r) => ({
      ...pick(
        r,
        'id name experiment brief status parent relation dataset split seed preprocessing evaluation duration gpuHours vram revision created ended dependencies',
      ),
      ...(metadata ? sanitize(pick(r, 'config observed tags environment corrections')) : {}),
      checkpoints: r.checkpoints
        .filter((c) => allowed.has(c.id))
        .map((c) => ({
          ...pick(c, 'id epoch step brief complete resumable inference dependencies'),
          ...(metadata ? { files: c.files.map((f) => pick(f, 'id role size name sha256')) } : {}),
        })),
      points: r.points.flatMap((q) => {
        const c = matchedCheckpoint(r, q)
        if (filter && !allowed.has(c?.id)) return []
        return [
          {
            ...pick(q, 'epoch step time'),
            checkpoint: c?.id,
            values: Object.fromEntries(
              Object.entries(q.values || {}).filter(([, v]) => v === null || typeof v === 'number'),
            ),
          },
        ]
      }),
    })),
    notes: (p.notes || [])
      .filter((n) => !n.private && allowed.has(n.run || n.subject || n.target || p.id))
      .map((n) =>
        pick(n, 'id subject target run author text brief verdict created supersedes evidence next'),
      ),
    ...(metadata
      ? {
          receipts: p.archives
            .filter(
              (a) =>
                a.verified &&
                digest(a.drive) === digest(p.drive) &&
                a.files.some((f) => allowed.has(f.checkpoint)),
            )
            .map((a) => pick(a, 'id object')),
          plots: (p.plots || []).map((plot) =>
            pick(plot, 'id name metrics runs checkpoints kind x y created pinned'),
          ),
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
  const source = p.archives.find(
    (a) => a.id === f.archive && a.verified && digest(a.drive) === digest(p.drive),
  )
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
  const visited = new Set()
  const dependencies = []
  const add = (run, cp, f) => {
    if (included.has(f.id)) return
    included.add(f.id)
    const copy = sourceCopy(p, f)
    const existing = !!copy || (!p.drive && f.verified === true && !!f.remoteId)
    files.push({
      ...pick(f, 'id name path size role sha256 mtime identity status'),
      existing,
      run: run.id,
      checkpoint: cp?.id,
    })
    if (!existing && !isFileLocal(f)) missing.push((f.name || f.id) + ' · ' + (f.status || 'not accessible'))
    if (!existing && active(run)) missing.push('Active run ' + run.id + ' may still be writing')
  }
  const addGroup = (r, c, dependency = false) => {
    if (visited.has(c.id)) return
    visited.add(c.id)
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
    for (const f of [...c.files, ...r.files.filter((f) => ['tokenizer', 'config'].includes(f.role))])
      if (selected(f.role)) add(r, c, f)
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
      if (mode === 'custom') for (const f of r.files) if (roles.includes(f.role)) add(r, null, f)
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
    const prefix = safeComponent(f.run) + '/' + safeComponent(f.checkpoint || 'other') + '/'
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
async function currentFile(f) {
  check(f.path && path.isAbsolute(f.path), 'Unavailable source path')
  const s = await io.lstat(f.path)
  check(
    s.isFile() && s.size === f.size && (f.mtime == null || Math.abs(s.mtimeMs - f.mtime) < 0.01),
    'Source changed: ' + f.name,
  )
  const big = await io.lstat(f.path, { bigint: true })
  const identity = big.dev + ':' + big.ino
  check(!f.identity || f.identity === identity, 'File identity changed: ' + f.name)
  return { identity, mtime: s.mtimeMs, links: s.nlink, size: s.size }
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
  const action = ctx.read().transfers.find((x) => x.id === t.id)?.request || live.get(t.id)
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
async function preflight(ctx, t, f, handle) {
  if (t.drive.provider !== 'google' || !handle) return
  check(f.sha256, 'Verify local file contents before uploading')
  const whole = createHash('sha256'),
    parts = []
  for (let n = 0; n < f.size; n += PART) {
    guard(ctx, t)
    const data = await readBlock(handle, n, Math.min(f.size - n, PART))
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
      const approved = await preflight(ctx, t, f, h)
      for (let offset = 0, i = 0; offset < f.size; offset += PART, ++i) {
        guard(ctx, t)
        const data = report
          ? Buffer.from(generated[f.name]).subarray(offset, offset + PART)
          : await readBlock(h, offset, Math.min(PART, f.size - offset))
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
  const files = t.files.map((f) => pick(f, 'id name relative size role sha256 parts run checkpoint'))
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
  const files = archive.files.filter((f) => !required.size || required.has(f.checkpoint))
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
      ...pick(f, 'id name role size sha256 checkpoint run'),
      path: target,
      ...(await currentFile({ ...f, path: target })),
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
        Object.assign(f, pick(copy, 'path mtime identity'), { status: 'local', links: 1 })
      }
    }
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
      if (f.sha256) hashes.set(f.sha256, (hashes.get(f.sha256) || 0) + 1)
    }
  }
  return { known, hashes, shared, allocated, uncertain, logical: sum(files) }
}
function storagePlan(p, a) {
  const { known, hashes, ...stats } = inventory(p)
  const items = []
  const ids = list(a.checkpoints)
  const protect = list(a.protect)
  const candidates = allCheckpoints(p).filter(({ cp }) => !ids.length || ids.includes(cp.id))
  const sign = []
  const projectBusy = [...p.jobs, ...p.runs].some(active)
  const direction = p.metrics.find((m) => m.key === p.metric)?.direction === 'min' ? -1 : 1
  for (const { run, cp } of candidates) {
    const local = cp.files.filter(isFileLocal)
    const reasons = []
    const consumers = unique(
      p.runs
        .filter(
          (r) =>
            r.id !== run.id &&
            (r.dependencies?.includes(cp.id) ||
              r.parentCheckpoint === cp.id ||
              (r.parent === run.id && !r.parentCheckpoint && !['recipe', 'code'].includes(r.relation)) ||
              r.checkpoints.some((c) => c.dependencies?.includes(cp.id)) ||
              [...r.files, ...r.checkpoints.flatMap((c) => c.files)].some(
                (f) => f.identity && local.some((x) => x.identity === f.identity),
              )),
        )
        .map((r) => r.id),
    )
    if (consumers.length) reasons.push('Shared with ' + consumers.join(', '))
    if (projectBusy) reasons.push('Active or queued work')
    if (run.starred || cp.starred) reasons.push('Starred')
    if (run.published || cp.published) reasons.push('Published')
    if (run.pinned || cp.pinned || cp.retained || cp.important || run.important)
      reasons.push('Explicitly retained')
    if (run.id === p.baseline) reasons.push('Baseline')
    if (!['completed', 'failed', 'canceled'].includes(run.status)) reasons.push('Unfinished or unknown run')
    if (protect.some((tag) => (run.tags || []).includes(tag) || (cp.tags || []).includes(tag)))
      reasons.push('Protected tag')
    const bestScore = run.checkpoints
      .flatMap((c) => values(run, c, p.metric))
      .reduce((n, v) => Math.max(n, v * direction), -Infinity)
    if (cp.best || values(run, cp, p.metric).some((v) => v * direction === bestScore))
      reasons.push('Best ' + p.metric)
    const resume = run.checkpoints
      .filter((c) => c.complete && c.resumable)
      .sort((a, b) => (b.step ?? b.epoch ?? 0) - (a.step ?? a.epoch ?? 0))
    if (cp.id === resume[0]?.id) reasons.push('Latest resumable')
    if (!cp.complete || cp.missing?.length || cp.missingDependencies?.length)
      reasons.push('Incomplete checkpoint')
    if (!local.length || local.length !== cp.files.length) reasons.push('Local group unavailable')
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
    const duplicate = local.length && local.every((f) => f.sha256 && hashes.get(f.sha256) > 1)
    const alternatives = [
      duplicate && 'Verified duplicate',
      run.status === 'failed' && 'Failed attempt',
      local.some((f) => f.role === 'state') && 'Save weights separately',
      'Migrate to another drive',
      'Verified offload',
    ].filter(Boolean)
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
      alternatives,
      eligible,
      restoreBytes: sum(cp.files),
      priority: duplicate ? 0 : run.status === 'failed' ? 1 : 2,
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
async function offload(ctx, a) {
  check(ctx.human && a.confirm === true && a.fingerprint, 'Review a plan and confirm quarantine')
  const verifyPlan = () => {
    const plan = storagePlan(ctx.read(), a)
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
      const entry = { id: f.id, path: f.path, quarantine, sha256: f.sha256, size: f.size, status: 'moving' }
      op.files.push(entry)
      record('in progress')
      check(
        (await currentFile(f)).links === 1 && (await io.realpath(f.path)) === f.path,
        'Source changed during review',
      )
      const latest = storagePlan(ctx.read(), {
        ...a,
        checkpoints: [allCheckpoints(ctx.read()).find((c) => c.cp.files.some((z) => z.id === f.id))?.cp.id],
      })
      // Earlier files in this same group are already safely quarantined.
      check(
        latest.items.every((x) => x.protections.every((reason) => reason === 'Local group unavailable')),
        'New protection detected',
      )
      getStore(ctx, ctx.read().archives.find((z) => z.id === f.archive)?.drive)
      await io.rename(f.path, quarantine)
      entry.status = 'quarantined'
      ctx.edit((p) => {
        const original = allFiles(p).find((z) => z.id === f.id)
        check(original && original.path === f.path, 'Catalog changed while quarantining')
        Object.assign(original, { status: 'drive', quarantine })
        Object.assign(
          p.quarantine.find((q) => q.id === op.id),
          op,
        )
      })
    }
    record('completed')
  } catch (e) {
    record('failed', e.message)
    throw e
  }
  return op
}

async function undo(ctx, a) {
  check(ctx.human && a.confirm === true, 'Confirm quarantine recovery')
  const op = ctx.read().quarantine?.find((q) => q.id === a.id)
  check(op, 'Quarantine record not found')
  for (const file of op.files.filter((f) => ['quarantined', 'moving'].includes(f.status))) {
    check((await hashSource({ ...file, path: file.quarantine })) === file.sha256, 'Quarantined file changed')
    // Native exclusive hard link avoids replacing a file from a subsequent run.
    await io.link(file.quarantine, file.path)
    await io.unlink(file.quarantine)
    await io.rmdir(path.dirname(file.quarantine)).catch(() => {})
    file.status = 'restored'
    ctx.edit((p) => {
      const f = allFiles(p).find((z) => z.id === file.id)
      if (f) {
        Object.assign(f, { path: file.path, status: 'local' })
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
      (z.verified || z.catalogOnly) &&
      required.every((f) => z.files.some((x) => x.id === f.id && x.sha256 === f.sha256)),
  )
  check(archive, 'No single verified archive has all required files')
  const t = await launch(ctx, { ...a, archive: archive.id, checkpoints: [cp.id] }, 'restore', true)
  check(t.status === 'completed', t.error || 'The restore did not complete')
  const files = t.restored.sort((a, b) => Number(b.checkpoint === cp.id) - Number(a.checkpoint === cp.id))
  return { directory: t.destination, path: files.find((f) => f.role === 'weights')?.path, files }
}

export async function handle(ctx, action, a = {}) {
  if (action === 'drive.preview') return preview(ctx, a)
  if (action === 'storage.plan') return storagePlan(ctx.read(), a)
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
    case 'drive.connect':
      return connect(ctx, a)
    case 'drive.disconnect':
      return disconnect(ctx)
    case 'drive.status':
      return status(ctx)
    case 'drive.restore.preview':
      return restorePlan(ctx, a)
    case 'drive.restore':
      return launch(ctx, a, 'restore')
    case 'drive.control':
      return control(ctx, a)
    case 'drive.branch':
      return branch(ctx, a)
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
  const metric = settings.metric || p.metric
  const target = settings.select || 'starred'
  check(['best', 'starred', 'latest', 'threshold'].includes(target), 'Unknown checkpoint rule')
  const excluded = list(settings.exclusions)
  if (include === 'metadata')
    return { include, runs: p.runs.filter((r) => !excluded.includes(r.id)).map((r) => r.id) }
  const direction = p.metrics.find((m) => m.key === metric)?.direction === 'min' ? -1 : 1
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
      const threshold =
        target === 'threshold'
          ? Number(settings.threshold) * direction
          : candidates
              .flatMap((c) => values(r, c, metric))
              .reduce((n, v) => Math.max(n, v * direction), -Infinity)
      if (target === 'threshold') check(Number.isFinite(threshold), 'A numeric threshold is required')
      for (const cp of candidates)
        if (values(r, cp, metric).some((v) => v * direction >= threshold)) checkpoints.push(cp.id)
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
      .filter((a) => a.verified && digest(a.drive) === digest(p.drive))
      .reduce((s, a) => s + a.bytes, 0)
    if (plan.bytes + plan.overhead + total > parseBytes(settings.budget))
      plan.missing.push('Archive budget would be exceeded')
  }
  if (
    settings.exclusions &&
    plan.files.some((f) => list(settings.exclusions).some((s) => f.path?.includes(s)))
  )
    plan.missing.push('A required dependency matches an exclusion')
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
  check(plan.connected && !plan.missing.length, 'A connected destination and valid selection are required')
  return ctx.edit(
    (p) =>
      (p.backupRule = {
        settings,
        drive: p.drive,
        approved: p.runs.map((r) => r.id),
        created: now(),
        status: 'enabled',
      }),
  )
}
async function applyPolicy(ctx) {
  const p = ctx.read()
  const rule = p.backupRule
  if (!rule || p.transfers.some((t) => ['running', 'queued'].includes(t.status))) return
  const update = (state) =>
    ctx.edit((p) => {
      if (p.backupRule?.created === rule.created) Object.assign(p.backupRule, state)
    })
  try {
    if (!p.drive || digest(p.drive) !== digest(rule.drive)) throw Error('Reconnect the approved destination')
    const s = rule.settings
    const hour = new Date().getHours()
    const quiet =
      s.quietStart > s.quietEnd
        ? hour >= s.quietStart || hour < s.quietEnd
        : hour >= s.quietStart && hour < s.quietEnd
    if (quiet || (s.pauseDuringTraining && p.runs.some(active))) return
    const plan = await policyPlan(ctx, s)
    check(plan.connected && !plan.missing.length, plan.missing.join(', ') || 'Destination unavailable')
    check(!plan.report.runs.some((r) => !rule.approved.includes(r.id)), 'New runs require a new review')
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
  const project = ctx.read()
  const interrupted = (t) => ['queued', 'running'].includes(t.status) && !live.has(t.id) && !otherWorker(t)
  if (project.transfers.some(interrupted))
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
      await applyPolicy(ctx)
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
const physicalCopies = (f) => [f, f.original, f.alternative].filter(Boolean)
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
