import fs from 'node:fs'
import { validMetricKey, validMetricValue } from './measurements.mjs'
import { referenceAction, prepareEnvironment } from './reproduction.mjs'
import { score, metric as definition } from './analytics.mjs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { fork, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import {
  attachRecorderPipe,
  argv,
  digest,
  display,
  identifyFile,
  machine,
  processStamp,
  processState,
  recentRecorder,
  safeArgv,
  sample,
  sanitized,
  scrub,
  snapshot,
} from './recorder.mjs'

const now = () => new Date().toISOString()
const unused = () => {}
const own = (object, keys) =>
  Object.fromEntries(keys.filter((k) => object[k] != null).map((k) => [k, object[k]]))
const who = (r) => r.run || r.run_id || r.id
const eventID = (a) => a.eventId || a.event_id
const text = (value) => (value == null ? undefined : scrub(value))
const amount = (value) => {
  const number = Number(value ?? 0)
  if (!Number.isFinite(number) || number < 0) throw Error('Resource estimates must be nonnegative')
  return number
}
function requireHuman(ctx) {
  if (!ctx.human) throw Error('Human approval is required. Submit a draft with queue.propose.')
}
function run(p, id) {
  const r = p.runs.find((r) => r.id === id)
  if (!r) throw Error('Unknown run ' + id)
  return r
}
function job(p, id) {
  const j = p.jobs.find((j) => j.id === id || j.run === id)
  if (!j) throw Error('Unknown job ' + id)
  return j
}
function receipt(r, a, action) {
  const key = eventID(a)
  if (!key) return
  if (typeof key !== 'string' || key.length > 256)
    throw Error('Supply a string event ID up to 256 characters')
  ;(r.receipts ??= []).push({ id: key, time: now(), action })
}
function recordingResult(r, a) {
  return a.compact === true ? own(r, ['id', 'status', 'created', 'lastCheckpoint']) : r
}
function mutateRun(ctx, a, action, fn) {
  // The append transaction only provides the tail needed for alert snapshots.
  // Callers requesting the full run must still receive its complete history.
  function update(p) {
    const r = run(p, who(a))
    fn(p, r)
    receipt(r, a, action)
    return recordingResult(r, a)
  }
  return ctx.appendMetrics(who(a), update, {
    eventId: eventID(a),
    full: a.compact !== true,
    replay: (prior) => recordingResult(prior, a),
  })
}

const properties = [
  'experiment',
  'name',
  'brief',
  'purpose',
  'config',
  'observed',
  'seed',
  'dataset',
  'split',
  'preprocessing',
  'evaluation',
  'environment',
  'parent',
  'relation',
  'parentCheckpoint',
  'tags',
  'dependencies',
  'hardware',
  'precision',
  'protocol',
  'hypothesis',
  'initialization',
  'successCriteria',
  'baseline',
  'changes',
  'repeatReason',
  'remoteId',
  'scheduler',
  'schedulerNamespace',
  'transferStatus',
  'revision',
  'host',
  'submission',
  'instrumented',
]
function register(p, ctx, a, status = 'running') {
  if (a.host && a.remoteId) {
    const same = p.runs.find((r) => {
      if (r.host !== a.host || r.remoteId !== a.remoteId) return false
      // Older catalogs stored the scheduler namespace only on the job link.
      const namespace = r.schedulerNamespace ?? p.remoteJobs?.find((j) => j.run === r.id)?.namespace
      return namespace === a.schedulerNamespace
    })
    if (same) {
      receipt(same, a, 'run.register')
      return same
    }
  }
  const fields = sanitized(own(a, properties))
  const id = a.run || a.run_id || a.id || 'R-' + randomUUID().slice(0, 12)
  if (typeof id !== 'string' || !/^[A-Za-z0-9][\w.-]{0,120}$/.test(id) || p.runs.some((r) => r.id === id))
    throw Error('Use a new, unique run ID')
  if (fields.parent) run(p, fields.parent)
  if (fields.config && (typeof fields.config !== 'object' || Array.isArray(fields.config)))
    throw Error('Supply a configuration object')
  const remote = Boolean(a.remoteId || (a.host && a.host !== os.hostname()))
  const created = now()
  const r = {
    id,
    name: fields.experiment || id,
    experiment: 'Unassigned',
    config: {},
    tags: [],
    dependencies: [],
    ...fields,
    created,
    heartbeat: created,
    author: ctx.actor,
    status,
    source: remote ? 'Remote' : 'SDK',
    host: fields.host || os.hostname(),
    location: remote ? fields.host || 'Remote' : process.env.WSL_DISTRO_NAME || os.platform(),
    remote,
    points: [],
    checkpoints: [],
    files: [],
    alerts: [],
    telemetry: [],
    provenance: { registration: { source: ctx.actor, time: created } },
    attempt: p.runs.filter((other) => other.experiment === fields.experiment).length + 1,
  }
  if (a.command) r.command = display(argv(a.command))
  if (a.cwd) r.root = text(a.cwd)
  if (status === 'running') r.started = created
  receipt(r, a, 'run.register')
  p.runs.unshift(r)
  return r
}

function warn(p, r, type, message, pt) {
  const alerts = (p.alerts ??= [])
  const last = alerts.find((x) => x.run === r.id && x.type === type)
  if (last && Date.now() - Date.parse(last.time) < 1000 * (p.settings.cooldown ?? 60)) return
  const near = r.points.slice(-4).map((point) => own(point, ['time', 'step', 'epoch', 'values']))
  const item = {
    id: randomUUID(),
    time: now(),
    type,
    message,
    run: r.id,
    logs: r.logs?.slice(-2048),
    metrics: near,
    telemetry: r.telemetry?.slice(-2),
    batch: pt?.batch,
  }
  alerts.unshift(item)
  alerts.length = Math.min(alerts.length, 1000)
  ;(r.alerts ??= []).push(item.id)
}

function heartbeat(p, r, a = {}) {
  r.heartbeat = now()
  for (const lock of p.reservations || [])
    if (lock.run === r.id && !lock.released) lock.heartbeat = r.heartbeat
  if (a.observed && typeof a.observed === 'object') r.observed = { ...r.observed, ...sanitized(a.observed) }
  if (a.software) r.software = sanitized(a.software)
  if (a.telemetry && typeof a.telemetry === 'object') {
    const t = { ...sanitized(a.telemetry), host: r.host, time: r.heartbeat }
    ;(r.telemetry ??= []).push(t)
    r.telemetry = r.telemetry.slice(-720)
    if (Number.isFinite(t.freeBytes) && t.freeBytes < (p.settings.lowDiskBytes ?? 1e9))
      warn(p, r, 'low-disk', 'Low free space on the output volume')
  }
  if (a.logs) r.logs = ((r.logs || '') + scrub(a.logs)).slice(-131072)
  if (a.gpuHours != null) r.gpuHours = amount(a.gpuHours)
  if (a.vram != null) r.vram = amount(a.vram)
  if (a.transferStatus) r.transferStatus = text(a.transferStatus)
}
function metric(p, r, a) {
  const values = a.values ?? (a.metric || a.key ? { [a.metric || a.key]: a.value } : null)
  if (!values || typeof values !== 'object' || Array.isArray(values) || !Object.keys(values).length)
    throw Error('Supply metric values')
  if (a.checkpoint && !r.checkpoints.some((c) => c.id === a.checkpoint))
    throw Error('Unknown checkpoint for this run')
  const pt = {
    id: randomUUID(),
    ...own(a, ['step', 'epoch', 'checkpoint', 'dataset', 'elapsed', 'split', 'evaluation']),
    time: a.time || now(),
    values: {},
    source: r.remote ? 'Remote' : 'SDK',
  }
  if (a.batch && (r.instrumented === true || a.instrumented === true)) {
    const items = a.batch.samples?.slice(0, 1024)
    pt.batch = {
      id: text(a.batch.id),
      samples: Array.isArray(items)
        ? items.map((sample) =>
            typeof sample === 'object' && sample
              ? { id: text(sample.id), loss: Number.isFinite(sample.loss) ? sample.loss : undefined }
              : { id: text(sample) },
          )
        : undefined,
    }
  }
  for (const [k, value] of Object.entries(values)) {
    if (!validMetricKey(k)) throw Error('Invalid metric key')
    if (!validMetricValue(value)) throw Error('Use numbers, null or explicit non-finite values for ' + k)
    pt.values[k] = value
    let m = p.metrics.find((m) => m.key === k)
    if (m?.formula) throw Error('Calculated fields are read-only. Record source metrics instead.')
    if (!m) {
      m = {
        key: k,
        name: k,
        unit: a.unit || '',
        direction: /loss|latency|error|time/i.test(k) ? 'min' : 'max',
        precision: 3,
        aggregation: 'best',
        source: pt.source,
        version: 1,
      }
      p.metrics.push(m)
    }
    if (m.version) (r.metricVersions ??= {})[k] = m.version
  }
  r.points.push(pt)
  for (const [key, value] of Object.entries(pt.values)) {
    const target = p.settings.targets?.[key]
    if (
      /loss/i.test(key) &&
      value != null &&
      (!Number.isFinite(value) || (p.settings.lossLimit != null && value >= p.settings.lossLimit))
    )
      warn(p, r, 'loss', 'Loss alert for ' + key + ' = ' + value, pt)
    if (Number.isFinite(value) && Number.isFinite(target)) {
      const min = p.metrics.find((m) => m.key === key)?.direction === 'min'
      if (min ? value <= target : value >= target)
        warn(p, r, 'target:' + key, 'Reached target for ' + key, pt)
    }
  }
}

function finish(p, r, status, a = {}) {
  if (!['running', 'queued'].includes(r.status)) throw Error('This attempt has already ended')
  heartbeat(p, r, a)
  r.ended = now()
  if (r.started) r.duration = Math.max(0, (Date.parse(r.ended) - Date.parse(r.started)) / 1000)
  r.status = status
  if (a.exit != null) r.exit = a.exit
  if (a.signal) r.signal = a.signal
  if (a.error) r.error = text(a.error)
  if (a.brief) r.brief = text(a.brief)
  r.pendingBrief = !a.brief
  const j = p.jobs.find((j) => j.run === r.id)
  if (j) Object.assign(j, { status, ended: r.ended, error: r.error })
  for (const lock of p.reservations || []) if (lock.run === r.id && !lock.released) lock.released = now()
  warn(p, r, status, r.name + ' ' + status + (r.error ? ' · ' + r.error : ''))
}

// The last scheduler page and the attempt must commit together. Older clients
// could have saved the close receipt just before losing the link update.
export function finishScheduled(p, r, link, data) {
  const eventId = 'close:' + link.id
  if (r.receipts?.some((e) => e.id === eventId)) return
  finish(p, r, data.status, {
    error: data.error,
    gpuHours: data.gpuHours,
    transferStatus: data.transferStatus || 'Received',
    exit: data.exit,
  })
  receipt(r, { eventId }, 'run.' + data.status)
}

async function checkpoint(ctx, a) {
  const r = run(ctx.metadata(), who(a))
  const specs = a.files || (a.path ? [{ path: a.path, role: a.role || 'weights' }] : [])
  const files = [],
    missing = []
  for (let f of specs) {
    if (typeof f === 'string') f = { path: f, role: 'weights' }
    if (!f.path) throw Error('Provide a path for each shard')
    const role = f.role || 'weights'
    if (r.remote && !a.local) {
      files.push({
        id: randomUUID(),
        name: path.basename(f.path),
        path: f.path,
        role,
        status: 'offline',
        machine: r.host,
        sha256: f.sha256,
        size: f.size,
        remoteId: f.remoteId || r.remoteId,
      })
      continue
    }
    const full = path.resolve(r.root || process.cwd(), f.path)
    try {
      const file = await identifyFile(full, role)
      if (f.sha256 && f.sha256 !== file.sha256) missing.push(f.path + ' (changed)')
      else files.push(file)
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
      missing.push(f.path)
    }
  }
  return mutateRun(ctx, a, 'run.checkpoint', (project, current) => {
    const id = a.checkpoint || a.checkpointId || randomUUID()
    if (project.runs.some((other) => other.checkpoints.some((c) => c.id === id)))
      throw Error('Checkpoint ID already exists')
    const has = (role) => files.some((f) => f.role === role && f.status === 'local' && f.size > 0)
    // Never mark an isolated shard complete just because the user supplied no count.
    const shardSets = new Map()
    for (const f of files) {
      const match = /^(.*?)(\d+)-of-(\d+)(.*)$/.exec(f.name)
      if (!match) continue
      const group = path.join(path.dirname(f.path), match[1] + '*-of-' + match[3] + match[4])
      if (!shardSets.has(group)) shardSets.set(group, { indices: new Set(), total: Number(match[3]) })
      shardSets.get(group).indices.add(Number(match[2]))
    }
    for (const [group, { indices, total }] of shardSets) {
      if (indices.size !== total || total < 1 || [...indices].some((n) => n < 1 || n > total))
        missing.push(group + ' (incomplete group)')
    }
    if (a.expectedFiles != null && files.length !== a.expectedFiles)
      missing.push('Expected ' + a.expectedFiles + ' files')
    const complete =
      a.complete !== false &&
      has('weights') &&
      !missing.length &&
      files.every((f) => f.status === 'local' && f.size > 0)
    const c = {
      id,
      files,
      missing,
      complete,
      recorded: now(),
      ...sanitized(own(a, ['epoch', 'step', 'brief', 'dependencies'])),
      resumable: !!(complete && a.resumable === true && has('state')),
      inference: complete ? a.inference : false,
      source: 'SDK',
    }
    current.checkpoints.push(c)
    if (complete) {
      current.lastCheckpoint = id
      const recent = current.checkpoints.filter((cp) => cp.complete && cp.recorded).slice(-6)
      const sizes = recent.map((cp) => cp.files.reduce((sum, f) => sum + f.size, 0))
      const interval =
        recent.length > 1
          ? (Date.parse(c.recorded) - Date.parse(recent[0].recorded)) / 1000 / (recent.length - 1)
          : null
      const projected = Math.max(...sizes)
      const free = current.telemetry?.findLast((t) => Number.isFinite(t.freeBytes))?.freeBytes
      const nextBytes = projected * 2
      const saves = Number.isFinite(free)
        ? Math.max(0, Math.floor((free - projected) / projected))
        : undefined
      current.capacity = {
        interval,
        projected,
        nextBytes,
        free,
        saves,
        secondsRemaining: interval && saves != null ? saves * interval : null,
        assumption:
          'Retain every save. One temporary copy. Last six complete checkpoints, largest size and mean interval.',
      }
      if (Number.isFinite(free) && nextBytes > free)
        warn(project, current, 'capacity', 'The next save and temporary copy may exceed available space')
    } else
      warn(
        project,
        current,
        'checkpoint',
        'Checkpoint ' + id + ' is incomplete or awaiting local verification',
      )
    heartbeat(project, current, a)
    if (a.values) metric(project, current, { ...a, checkpoint: id })
  })
}

// Both spellings of a Windows mount contend for the same capacity. For native paths
// use the nearest existing ancestor's device, never a directory name as an ID.
function volume(home, output) {
  const raw = output || home
  const drive = /^(?:\/mnt\/([a-z])(?:\/|$)|([a-z]):[\\/])/i.exec(raw)
  const letter = (drive?.[1] || drive?.[2])?.toLowerCase()
  const converted = letter ? raw.replace(/^(?:\/mnt\/[a-z]|[a-z]:)/i, '').replaceAll('\\', '/') : null
  const physical = letter
    ? (process.platform === 'win32' ? letter + ':' : '/mnt/' + letter) + converted
    : path.resolve(raw)
  let parent = physical
  while (!fs.existsSync(parent) && parent !== path.dirname(parent)) parent = path.dirname(parent)
  const rootAvailable = fs.existsSync(parent)
  const stat = fs.statSync(rootAvailable ? parent : home, { bigint: true })
  const s = fs.statfsSync(rootAvailable ? parent : home)
  return {
    volume: letter ? 'win:' + letter : 'dev:' + stat.dev,
    output: letter
      ? 'win:' + letter + path.posix.normalize(converted).toLowerCase()
      : path.join(fs.realpathSync(parent), path.relative(parent, physical)),
    available:
      !rootAvailable ||
      (letter && !fs.existsSync(process.platform === 'win32' ? letter + ':/' : '/mnt/' + letter))
        ? undefined
        : s.bavail * s.bsize,
    collision: !!output && fs.existsSync(physical),
  }
}
const signature = (value) =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  )

function sharedProjects(ctx, p) {
  return [p, ...(ctx.workloads?.() || []).filter((other) => other.id !== p.id)]
}

function hostVolume(ctx, p, output) {
  const raw = String(output || '').replaceAll('\\', '/')
  const unc = /^\/\/(?:wsl\$|wsl\.localhost)\/([^/]+)(.*)$/i.exec(raw)
  if (unc) {
    const mount = sharedProjects(ctx, p)
      .flatMap((x) => x.wslVolumes || [])
      .filter((m) => m.host === os.hostname() && m.name.toLowerCase() === unc[1].toLowerCase())
      .sort((a, b) => b.measured.localeCompare(a.measured))[0]
    if (!mount?.image)
      throw Error('Inspect WSL in Settings to map this guest to its Windows disk before reserving capacity')
    const host = volume(ctx.home, mount.image.replace(/^\\\\\?\\/, ''))
    const alias = unc[2].match(/^\/mnt\/([A-Za-z])\//)
    if (alias) return volume(ctx.home, unc[2])
    const key = 'wsl:' + unc[1].toLowerCase() + path.posix.normalize(unc[2])
    return {
      ...host,
      output: key,
      collision: process.platform === 'win32' && fs.existsSync(output),
      distribution: mount.name,
    }
  }
  return volume(ctx.home, output)
}
function capacity(p, ctx, a) {
  const space = hostVolume(ctx, p, a.output)
  const fields = own(a, [
    'experiment',
    'revision',
    'dataset',
    'split',
    'config',
    'seed',
    'evaluation',
    'parentCheckpoint',
  ])
  const key = digest(signature(sanitized(fields)))
  const active = sharedProjects(ctx, p).flatMap((project) =>
    (project.reservations || [])
      .filter((l) => !l.released && (!a.ignore || l.id !== a.ignore))
      .map((l) => ({
        ...l,
        project: project.id,
        limit: project.settings.diskBudget,
        gpuLimit: project.settings.gpuBudget,
      })),
  )
  const same = active.filter((l) => l.key === key).map((l) => l.id)
  const drive = active.filter((l) => l.volume === space.volume)
  const disk = drive.reduce((n, l) => n + l.bytes, 0)
  const gpu = active.reduce((n, l) => n + l.gpuHours, 0)
  const bytes = amount(a.bytes),
    gpuHours = amount(a.gpuHours)
  const conflicts = []
  const ceiling = Math.min(
    p.settings.diskBudget ?? Infinity,
    space.available ?? Infinity,
    ...drive.map((l) => l.limit ?? Infinity),
  )
  if (same.length && !a.repeatReason?.trim())
    conflicts.push('Equivalent reservation. Give a reason for replication.')
  if (space.collision || (a.output && drive.some((l) => l.output === space.output)))
    conflicts.push('Output path is in use')
  if (disk + bytes > ceiling) conflicts.push('Shared drive capacity exceeded')
  if (
    gpu + gpuHours >
    Math.min(p.settings.gpuBudget ?? Infinity, ...active.map((l) => l.gpuLimit ?? Infinity))
  )
    conflicts.push('GPU hour budget exceeded')
  return {
    key,
    volume: space.volume,
    output: a.output ? space.output : undefined,
    available: space.available,
    duplicates: same,
    otherProjectBytes: drive.filter((l) => l.project !== p.id).reduce((n, l) => n + l.bytes, 0),
    reservedBytes: disk,
    reservedGpuHours: gpu,
    shortfall: Math.max(0, disk + bytes - ceiling),
    conflicts,
    bytes,
    gpuHours,
  }
}
function reserve(p, ctx, a, runId) {
  const info = capacity(p, ctx, { ...a, ignore: undefined })
  if (info.conflicts.length) throw Error(info.conflicts.join(' · '))
  const item = {
    id: randomUUID(),
    actor: ctx.actor,
    created: now(),
    heartbeat: now(),
    run: runId,
    repeatReason: text(a.repeatReason),
    experiment: text(a.experiment),
    ...info,
  }
  ;(p.reservations ??= []).unshift(item)
  return item
}

function rootFor(ctx, id) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid job directory')
  return path.resolve(ctx.home, 'jobs', id)
}

// Only a fresh, exclusively created directory can be removed on failure.
// Release the cleanup once the catalog or the running process owns its files.
async function stagedDirectory(dir, cleanup) {
  await fsp.mkdir(dir, { mode: 0o700 })
  cleanup.defer(() => fsp.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(unused))
}

const draftFields = [...properties, 'cwd', 'bytes', 'gpuHours', 'inputs', 'maxSeconds']
function proposal(ctx, a) {
  const cmd = a.command ? argv(a.command) : []
  if (JSON.stringify(cmd) !== JSON.stringify(safeArgv(cmd)))
    throw Error('Remove credentials from the command and use your local environment')
  const j = {
    ...sanitized(own(a, draftFields)),
    id: randomUUID(),
    created: now(),
    actor: ctx.actor,
    status: 'draft',
    name: text(a.name || a.experiment || 'Proposed run'),
    argv: cmd,
    command: display(cmd),
  }
  return ctx.edit((p) => {
    p.jobs.unshift(j)
    return j
  })
}
async function dependencies(ctx, p, a) {
  const checked = []
  for (const item of a.inputs || []) {
    const f = await identifyFile(path.resolve(a.cwd, typeof item === 'string' ? item : item.path), 'data')
    if (item.sha256 && item.sha256 !== f.sha256) throw Error('Input checksum changed: ' + f.path)
    checked.push(f)
  }
  if (!a.parentCheckpoint) return { inputs: checked }
  const owner = p.runs.find((r) => r.checkpoints.some((c) => c.id === a.parentCheckpoint))
  if (!owner) throw Error('Parent checkpoint was not found')
  const c = owner.checkpoints.find((c) => c.id === a.parentCheckpoint)
  if (c.complete === false || c.missing?.length || c.missingDependencies?.length)
    throw Error('Parent checkpoint is incomplete')
  if (a.relation === 'continue' && !c.resumable)
    throw Error('Exact continuation requires complete training state')
  const needState = a.relation === 'continue'
  const chosen = c.files.filter((f) => needState || f.role !== 'state')
  if (!chosen.some((f) => f.role === 'weights')) throw Error('Parent weights are missing')
  let local = chosen,
    restoredGroup = false
  if (chosen.some((f) => f.status === 'drive')) {
    if (!a.confirm || !a.restoreDestination)
      throw Error('Review the Drive restore and choose a new destination before launching')
    requireHuman(ctx)
    const restored = await ctx.dispatch('drive.branch', {
      checkpoint: c.id,
      destination: a.restoreDestination,
      confirm: true,
      requireState: needState,
    })
    local = restored.files
    restoredGroup = true
  }
  for (const dep of restoredGroup ? [] : c.dependencies || []) {
    const part = p.runs.flatMap((r) => r.checkpoints).find((d) => d.id === dep)
    if (!part?.complete || !part.files.length) throw Error('Missing checkpoint dependency ' + dep)
    local = [...local, ...part.files.filter((f) => f.role !== 'state')]
  }
  let checkpoint
  for (const item of local) {
    if (!item.path || (item.status && item.status !== 'local'))
      throw Error('A checkpoint dependency is unavailable')
    const f = await identifyFile(item.path, item.role)
    if ((item.sha256 && item.sha256 !== f.sha256) || (item.size != null && item.size !== f.size))
      throw Error('Checkpoint verification failed')
    if (item.role === 'weights') checkpoint ??= f.path
    checked.push(f)
  }
  if (!checkpoint) throw Error('Parent weights were not verified')
  return {
    inputs: checked,
    checkpoint,
    parent: owner.id,
    parentCheckpoint: c.id,
    dependencies: [c.id, ...(c.dependencies || [])],
  }
}

function freeSlot(p) {
  const count = p.jobs.filter((j) => ['running', 'starting'].includes(j.status)).length
  if (count >= (p.settings.concurrency ?? 1))
    throw Error('Concurrency limit reached. Queue the run for later.')
}
async function prepare(ctx, a, direct) {
  requireHuman(ctx)
  if (!a.cwd && !direct) throw Error('Choose the source folder to snapshot')
  const cmd = argv(a.command)
  if (!direct && JSON.stringify(cmd) !== JSON.stringify(safeArgv(cmd)))
    throw Error('Remove credentials from queued commands')
  const cwd = await fsp.realpath(a.cwd || process.cwd())
  if (!(await fsp.stat(cwd)).isDirectory()) throw Error('Choose an existing working directory')
  const p = ctx.metadata()
  if (direct) freeSlot(p)
  const id = randomUUID(),
    dir = rootFor(ctx, id)
  await fsp.mkdir(path.dirname(dir), { recursive: true, mode: 0o700 })
  await using cleanup = new AsyncDisposableStack()
  await stagedDirectory(dir, cleanup)
  const output = path.join(dir, 'output')
  const deps = await dependencies(ctx, p, { ...a, cwd })
  const capture = await snapshot(cwd, path.join(dir, 'source'), ctx.home).catch((error) => {
    if (!direct) throw error
    return { cwd, files: [], warning: text(error.message) }
  })
  const j = {
    ...sanitized(own(a, draftFields)),
    ...deps,
    id,
    cwd,
    output,
    created: now(),
    status: 'queued',
    actor: ctx.actor,
    name: text(a.name || a.experiment || 'Managed run'),
    command: display(cmd),
    argv: safeArgv(cmd),
    direct,
    revision:
      capture.revision ||
      (capture.files?.length ? 'snapshot-' + digest(signature(capture.files)) : undefined),
    manifest: capture,
    approvedBy: ctx.actor,
    approved: now(),
    machine: os.hostname(),
  }
  const result = ctx.editMetadata((project, previous) => {
    const previousRun = previous(eventID(a))
    if (previousRun) return job(project, previousRun.id)
    if (a.draft) {
      const prior = job(project, a.draft)
      if (prior.status !== 'draft') throw Error('This draft was already reviewed')
      prior.status = 'approved'
      prior.approved = now()
      prior.job = id
    }
    const r = register(
      project,
      ctx,
      { ...j, id: undefined, host: undefined, remoteId: undefined, eventId: eventID(a) },
      'queued',
    )
    Object.assign(r, { root: cwd, output, manifest: capture, source: 'Managed', command: j.command, job: id })
    j.run = r.id
    j.reservation = reserve(project, ctx, j, r.id).id
    j.approvalHash = jobFingerprint(j)
    project.jobs.unshift(j)
    return j
  })
  if (result.id === id) cleanup.move()
  return result
}

async function verifyInputs(j) {
  for (const recorded of j.inputs) {
    const current = await identifyFile(recorded.path, recorded.role)
    if (
      current.sha256 !== recorded.sha256 ||
      current.identity !== recorded.identity ||
      current.mtime !== recorded.mtime
    )
      throw Error('Input changed. Review the job again: ' + recorded.path)
  }
}

async function stage(ctx, j, cleanup) {
  const dir = rootFor(ctx, j.id)
  if (
    j.machine !== os.hostname() ||
    j.output !== path.join(dir, 'output') ||
    (await fsp.realpath(dir)) !== dir
  )
    throw Error('This job belongs to a different workspace')
  const work = path.join(dir, 'work-' + randomUUID())
  if (!j.direct) {
    await stagedDirectory(work, cleanup)
    for (const item of j.manifest.files) {
      if (path.isAbsolute(item.path) || item.path.split(/[\\/]/).includes('..'))
        throw Error('Invalid snapshot path')
      const source = path.join(dir, 'source', item.path)
      const content = await fsp.readFile(source)
      if (digest(content) !== item.sha256) throw Error('Captured source changed. Review the job again.')
      const target = path.join(work, item.path)
      await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
      await fsp.writeFile(target, content, { flag: 'wx', mode: (await fsp.stat(source)).mode & 0o700 })
    }
  }
  return j.direct ? j.cwd : work
}
function substitute(j, cmd, cwd) {
  return cmd.map((arg) => {
    if (
      !j.direct &&
      !path.isAbsolute(arg) &&
      /\.(?:py|mjs|cjs|js|r|jl|ps1|sh)$/i.test(arg) &&
      fs.existsSync(path.resolve(j.cwd, arg)) &&
      !fs.existsSync(path.resolve(cwd, arg))
    ) {
      throw Error('Missing from snapshot: ' + arg)
    }
    if (!j.direct && path.isAbsolute(arg) && arg.startsWith(j.cwd + path.sep)) {
      const sub = path.relative(j.cwd, arg)
      if (j.manifest.files.some((f) => f.path === sub)) return path.join(cwd, sub)
      if (!j.inputs.some((f) => f.path === arg)) throw Error('Missing from snapshot: ' + arg)
    }
    if (arg.includes('{checkpoint}') && !j.checkpoint) throw Error('Select a parent checkpoint first')
    return arg
      .replaceAll('{checkpoint}', () => j.checkpoint || '')
      .replaceAll('{output}', () => j.output)
      .replaceAll('{seed}', () => String(j.seed ?? ''))
  })
}

function cancel(ctx, id, options = {}) {
  requireHuman(ctx)
  // Only the recorder has a child handle. Clients leave a request for it.
  const edit = options.compact === true ? ctx.editMetadata : ctx.edit
  return edit((p) => {
    const r = run(p, id)
    if (r.status === 'queued' || (r.status === 'running' && !r.job)) {
      if (r.remote) throw Error('Use the remote scheduler to cancel and report the outcome')
      finish(p, r, 'canceled')
    } else if (r.status === 'running') {
      if (processState(r.recorder || r) !== 'alive')
        throw Error('The recorder could not be identified. Reconcile the attempt before canceling.')
      r.cancelRequested = now()
    }
    return recordingResult(r, options)
  })
}

function tee(stream, onText) {
  let pending = '',
    skipping = false
  const decoder = new StringDecoder('utf8')
  stream.on('data', (chunk) => {
    let text = decoder.write(chunk)
    if (skipping) {
      const end = text.search(/[\r\n]/)
      if (end === -1) return
      text = text.slice(end)
      skipping = false
    }
    // Training progress bars usually redraw with a carriage return.
    const cut = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r'))
    if (cut !== -1) {
      onText(scrub(pending + text.slice(0, cut + 1)))
      pending = text.slice(cut + 1)
    } else pending += text
    if (pending.length > 262144) {
      // Discard the tail too. Its redaction context is no longer available.
      onText('[long console line omitted]')
      pending = ''
      skipping = true
    }
  })
  stream.on('end', () => {
    if (skipping) return
    pending += decoder.end()
    if (pending) onText(scrub(pending))
  })
}

function monitor(ctx, j, child, started, interrupt, log) {
  const id = j.run
  let failure,
    reason,
    request,
    pending = '',
    ticking = false,
    closed = false
  const append = (line) => {
    pending = (pending + line).slice(-131072)
    try {
      fs.writeSync(log, line)
    } catch {
      failure = 'Console log could not be written'
    }
  }
  tee(child.stdout, append)
  tee(child.stderr, append)
  const stop = (status, error) => {
    if (closed || request) return
    request = status
    reason = error
    child.kill('SIGTERM')
  }
  const interrupted = () => stop('interrupted', 'Interrupted by terminal')
  if (interrupt.aborted) interrupted()
  else interrupt.addEventListener('abort', interrupted, { once: true })
  const controls = (p, r) => ({
    cancel: r.cancelRequested,
    max: j.maxSeconds || p.settings.maxSeconds,
    gpuStop: p.settings.enforceGpuBudget === true && j.gpuHours > 0 && r.gpuHours >= j.gpuHours,
    halt: p.settings.stopOnLoss === true && p.alerts?.some((e) => e.run === r.id && e.type === 'loss'),
  })
  let nextSample = 0
  const interval = setInterval(async () => {
    if (ticking || closed) return
    ticking = true
    try {
      const telemetry = Date.now() > nextSample ? await sample(j.output) : undefined
      if (telemetry) nextSample = Date.now() + 4800
      if (closed) return
      // Poll controls every second, but let telemetry refresh the heartbeat
      // when the command is quiet and the stall threshold allows it.
      const idle = !pending && !telemetry ? ctx.metadata() : null
      const state =
        idle && (idle.settings.stallSeconds ?? 300) >= 10
          ? controls(idle, run(idle, id))
          : ctx.appendMetrics(id, (p) => {
              const r = run(p, id)
              heartbeat(p, r, { logs: pending, telemetry })
              r.recorder.heartbeat = r.heartbeat
              const proc = telemetry?.processes.find((g) => g.pid === child.pid)
              if (proc?.used != null) {
                r.vram = Math.max(r.vram || 0, proc.used / 1024)
                const seconds = Math.min(10, (Date.now() - Date.parse(r.lastGpuSample || r.started)) / 1000)
                r.gpuHours = (r.gpuHours || 0) + Math.max(0, seconds) / 3600
                r.gpuHoursMethod = 'Sampled NVIDIA process residency'
                r.lastGpuSample = now()
              }
              return controls(p, r)
            })
      pending = ''
      if (state.cancel) stop('canceled', 'Canceled by researcher')
      else if (state.gpuStop) stop('canceled', 'Approved GPU time budget reached')
      else if (state.halt) stop('canceled', 'Stopped by approved loss rule')
      else if (state.max && (Date.now() - Date.parse(started.started)) / 1000 >= state.max)
        stop('canceled', 'Time budget reached')
    } catch (e) {
      failure = text(e.message)
    } finally {
      ticking = false
    }
  }, 1000)
  return new Promise((resolve, reject) => {
    child.once('error', (error) => {
      failure = text(error.message)
    })
    child.once('close', (exit, signal) => {
      closed = true
      clearInterval(interval)
      interrupt.removeEventListener('abort', interrupted)
      try {
        fs.closeSync(log)
        const result = ctx.appendMetrics(id, (p) => {
          const r = run(p, id)
          const status = request || (signal ? 'interrupted' : exit === 0 ? 'completed' : 'failed')
          finish(p, r, status, {
            logs: pending,
            exit,
            signal,
            error:
              reason ||
              failure ||
              (signal ? 'Signal ' + signal : exit ? 'Command exited with ' + exit : undefined),
          })
          // The worker sends only the ID to the client, which can read the
          // full run on demand. Don't hydrate a long run just to close it.
          return { id: r.id, status: r.status }
        })
        ctx.event('run.' + result.status, id, {
          outcome: result.status,
          fields: ['status', 'ended', 'exit', 'signal', 'logs'],
        })
        if (j.verification && result.status === 'completed') {
          ctx
            .dispatch('verify', {
              run: j.verification.run,
              repeat: result.id,
              metric: j.verification.metric,
              tolerance: j.verification.tolerance,
            })
            .then(
              (check) => resolve({ ...result, check }),
              (error) => {
                ctx.event('run.verification', id, { outcome: 'error', message: text(error.message) })
                resolve(result)
              },
            )
        } else resolve(result)
      } catch (e) {
        reject(e)
      }
    })
  })
}

async function launch(ctx, id, wait, { command, batchId } = {}) {
  requireHuman(ctx)
  const p = ctx.metadata()
  const j = job(p, id)
  if (j.direct && !command)
    throw Error('A direct command must be launched from a trusted terminal or the desktop')
  return new Promise((resolve, reject) => {
    // Detached stdio is essential: a waiting CLI or Electron window can
    // disappear without closing the recorder's log pipes or process group.
    const worker = fork(path.join(import.meta.dirname, 'run-worker.mjs'), [], {
      detached: true,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      execArgv: [],
      env: process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env,
    })
    let settled = false
    const interrupt = () => {
      if (worker.connected) worker.send('interrupt', unused)
    }
    function done(error, result) {
      if (settled) return
      settled = true
      if (wait) process.off('SIGINT', interrupt)
      if (worker.connected) worker.disconnect()
      worker.unref()
      if (error) reject(error)
      else resolve(result)
    }
    worker.on('error', done)
    worker.once('exit', () => done(Error('Recorder disconnected. Check the attempt before trying again.')))
    worker.once('message', ({ error, run: rid, check }) => {
      if (error) return done(Error(error))
      try {
        if (rid !== j.run) throw Error('Unexpected recorder response')
        if (!j.direct) return done(null, job(ctx.metadata({ sources: true }), j.id))
        const result = ctx.readRun(rid)
        if (check) result.check = check
        done(null, result)
      } catch (e) {
        done(e)
      }
    })
    if (wait) process.once('SIGINT', interrupt)
    // A trusted direct command may include sensitive arguments. Keep the
    // original argv off the recorder's command line and out of the catalog.
    worker.send(
      {
        home: path.resolve(ctx.home),
        project: p.id,
        actor: ctx.actor,
        client: ctx.client,
        id: j.id,
        wait,
        command,
        batchId,
      },
      (error) => {
        if (error) done(error)
      },
    )
  })
}

// Only an automatic start carries a batch ID. Keep the scheduler's original
// selection through the handoff, even if a client pauses and reviews a new set.
function batchApproved(p, j, batchId) {
  return (
    !p.executionPaused &&
    j.batchId === batchId &&
    p.batches?.some((b) => b.id === batchId && b.jobs.includes(j.id))
  )
}

// The recorder owns this transaction and revalidates the approval itself.
// Competing clients can never claim the same job twice.
export async function recordCommand(ctx, id, rawCommand, interrupt, ready, batchId) {
  requireHuman(ctx)
  const recorder = { host: os.hostname(), pid: process.pid, processStamp: processStamp(process.pid) }
  const j = ctx.editMetadata((p) => {
    if (sharedProjects(ctx, p).some((x) => x.wslOperations?.some((item) => item.status === 'running')))
      throw Error('Wait for host maintenance to finish')
    const j = job(p, id)
    if (batchId && (j.status !== 'queued' || !batchApproved(p, j, batchId)))
      throw Error('Queue approval was withdrawn')
    if (j.approvalHash && j.approvalHash !== jobFingerprint(j))
      throw Error('The approved launch has changed. Review it again.')
    if (!['queued', 'paused'].includes(j.status)) throw Error('Only approved queued jobs can start')
    if (!!j.direct !== !!rawCommand || (rawCommand && signature(safeArgv(rawCommand)) !== signature(j.argv)))
      throw Error('Command does not match the reviewed job')
    freeSlot(p)
    j.status = 'starting'
    j.recorder = recorder
    j.launchRequested = now()
    return j
  })
  let child, log
  try {
    await using cleanup = new AsyncDisposableStack()
    const cwd = await stage(ctx, j, cleanup)
    const command = substitute(j, rawCommand || j.argv, cwd)
    const hardware = machine()
    const telemetry = await sample(path.dirname(j.output))
    await verifyInputs(j)
    const metadata = ctx.metadata()
    const settings = metadata.settings
    const check = capacity(metadata, ctx, { ...j, ignore: j.reservation, repeatReason: 'approved launch' })
    if (check.conflicts.length) throw Error(check.conflicts.join(' · '))
    const wanted = check.reservedBytes + check.bytes
    if (wanted > Math.min(telemetry.freeBytes ?? 0, settings.diskBudget ?? Infinity))
      throw Error('Insufficient disk capacity. Review the queue.')
    const config = path.join(path.dirname(j.output), 'config.json')
    const logFile = path.join(path.dirname(j.output), 'console.log')
    const env = {
      ...process.env,
      MLM_HOME: path.resolve(ctx.home),
      MLM_PROJECT: metadata.id,
      MLM_RUN: j.run,
      MLM_OUTPUT: j.output,
      MLM_CONFIG: config,
      MLM_SEED: String(j.seed ?? ''),
      MLM_CHECKPOINT: j.checkpoint || '',
      MLM_NODE: process.execPath,
      MLM_CLI: path.resolve(import.meta.dirname, '../cli.mjs'),
    }
    const wsl = process.platform === 'win32' && command[0].toLowerCase() === 'wsl.exe'
    // The Windows child needs an overlapped handle so it can time out a
    // blocked write as well as a missing reply. No listener or shared token.
    const interpreter = path.basename(command[0])
    const sdkPipe =
      process.platform === 'win32' && /^python(?:\d+(?:\.\d+)?)?(?:\.exe)?$/i.test(interpreter)
        ? 'overlapped'
        : process.platform === 'linux' && /^python(?:\d+(?:\.\d+)?)?$/.test(interpreter)
          ? 'pipe'
          : null
    if (sdkPipe) env.MLM_SDK_PARENT = String(process.pid)
    else delete env.MLM_SDK_PARENT
    if (wsl) {
      command[0] = path.join(process.env.SystemRoot, 'System32', 'wsl.exe')
      env.MLM_WSL_BRIDGE = path.join(path.dirname(process.execPath), 'mlm-wsl')
      env.WSLENV = [
        env.WSLENV,
        'MLM_PROJECT',
        'MLM_RUN',
        'MLM_SEED',
        'MLM_OUTPUT/p',
        'MLM_CONFIG/p',
        'MLM_CHECKPOINT/p',
        'MLM_WSL_BRIDGE/p',
      ]
        .filter(Boolean)
        .join(':')
    }
    const started = ctx.editMetadata((p) => {
      const current = job(p, j.id)
      if (current.status !== 'starting') throw Error('Job was canceled')
      if (batchId && !batchApproved(p, current, batchId)) throw Error('Queue approval was withdrawn')
      if (interrupt.aborted) throw Error('Interrupted before launch')
      // Keep the output path available for a later start if the batch was paused during staging.
      fs.mkdirSync(j.output, { mode: 0o700 })
      fs.writeFileSync(config, JSON.stringify(j.config || {}, null, 2), { flag: 'wx', mode: 0o600 })
      log = fs.openSync(logFile, 'wx', 0o600)
      current.status = 'running'
      const r = run(p, j.run)
      child = spawn(command[0], command.slice(1), {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        stdio: sdkPipe ? ['ignore', 'pipe', 'pipe', sdkPipe] : ['ignore', 'pipe', 'pipe'],
      })
      if (sdkPipe && child.stdio?.[3]) attachRecorderPipe(child, ctx, j.run)
      cleanup.move()
      Object.assign(r, {
        started: now(),
        status: 'running',
        recorder,
        root: cwd,
        pid: child.pid,
        processStamp: processStamp(child.pid),
        hardware: hardware.cpu,
        environment: j.environment || [hardware.platform, hardware.release, hardware.arch].join(' '),
        manifest: {
          ...r.manifest,
          argv: safeArgv(command),
          workingDirectory: cwd,
          logFile,
          hardware,
          config: j.config,
          inputs: j.inputs,
          seed: j.seed,
          dataset: j.dataset,
          gpus: telemetry.gpus,
        },
      })
      if (wsl) r.location = 'WSL ' + (command[command.indexOf('--distribution') + 1] || '')
      heartbeat(p, r, { telemetry })
      r.recorder.heartbeat = r.heartbeat
      return { id: r.id, started: r.started }
    })
    const completed = monitor(ctx, j, child, started, interrupt, log)
    ready(started.id)
    return await completed
  } catch (e) {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.once('error', unused)
      child.kill()
    }
    if (log != null)
      try {
        fs.closeSync(log)
      } catch {}
    ctx.edit((p) => {
      const current = job(p, j.id)
      const r = run(p, j.run)
      if (current.status !== 'starting' && current.status !== 'running') return
      if (batchId && !child && !batchApproved(p, current, batchId)) {
        current.status = 'queued'
        delete current.recorder
        delete current.launchRequested
      } else if (interrupt.aborted && !child) {
        finish(p, r, 'interrupted', { error: 'Interrupted before launch' })
      } else if (!j.direct && !child) {
        current.status = 'paused'
        current.error = text(e.message)
        warn(p, r, 'paused', 'Launch paused. ' + text(e.message))
      } else finish(p, r, 'failed', { error: text(e.message) })
    })
    throw e
  }
}

const stalled = (p, r) =>
  Date.now() - Date.parse(r.heartbeat || r.started || r.created) > (p.settings.stallSeconds ?? 300) * 1000

function reconcile(ctx, known) {
  requireHuman(ctx)
  // A normal heartbeat with a live recorder needs no write, no history,
  // and no new revision. Recheck any suspect state under the write lock.
  const info = known ?? ctx.metadata()
  // Avoid launching PowerShell on the desktop thread every 15 seconds
  // while the recorder is actively reporting. Manual checks, cancellation
  // and any change to a reservation still require the full process identity.
  const recording = (recorder) =>
    recorder &&
    ((known && process.platform === 'win32' && recentRecorder(recorder)) ||
      processState(recorder) === 'alive')
  if (
    !info.jobs.some((j) => j.status === 'starting') &&
    info.runs.every((r) => r.status !== 'running' || (!stalled(info, r) && (!r.job || recording(r.recorder))))
  )
    return { changed: [] }
  return ctx.edit((p) => {
    const changed = []
    for (const r of p.runs) {
      if (r.status !== 'running') continue
      if (r.job) {
        const owner = r.recorder && processState(r.recorder)
        const state = owner === 'alive' ? 'recording' : processState(r)
        // The child may have already exited while its recorder is still
        // draining stdout and committing the exit status.
        if (state === 'gone' || state === 'reused') {
          finish(p, r, 'interrupted', {
            error: 'Recorder disconnected. The original process is no longer present.',
          })
          changed.push(r.id)
          continue
        }
        if (owner === 'gone' || owner === 'reused')
          warn(
            p,
            r,
            'recorder',
            'Recorder disconnected. Check the training process before releasing capacity.',
          )
      }
      if (stalled(p, r))
        warn(
          p,
          r,
          'stalled',
          'No recent heartbeat. Verify the job on ' + r.host + ' before releasing its reservation.',
        )
    }
    for (const j of p.jobs) {
      if (j.status !== 'starting') continue
      const owner = j.recorder && processState(j.recorder)
      if (owner === 'alive') continue
      const expired = Date.now() - Date.parse(j.launchRequested || j.created) > 3600_000
      if (expired || owner === 'gone' || owner === 'reused') {
        if (j.direct) {
          finish(p, run(p, j.run), 'interrupted', {
            error: 'Recorder disconnected before launch was confirmed.',
          })
          changed.push(j.run)
          continue
        }
        j.status = 'paused'
        j.error = 'Launch could not be confirmed. Review before starting again.'
      }
    }
    return { changed }
  })
}

export async function handle(ctx, action, a = {}) {
  if (action.startsWith('queue.remote.') || action.startsWith('queue.webhook.'))
    return (await import('./remote.mjs')).remoteAction(ctx, action, a)
  if (action.startsWith('run.reference.')) return referenceAction(ctx, action, a)
  if (action === 'queue.environment') return prepareEnvironment(ctx, a)
  if (action === 'queue.repeat') return repeat(ctx, a)
  if (action === 'queue.template.save') return saveTemplate(ctx, a)
  if (action === 'queue.template.enqueue') {
    requireHuman(ctx)
    const p = ctx.metadata({ sources: true })
    const template = p.templates?.find((row) => row.id === a.id)
    if (!template || template.hash !== jobFingerprint(job(p, template.job)))
      throw Error('The registered template changed. Register it again.')
    return repeat(ctx, { ...a, run: template.run }, template)
  }
  if (action === 'queue.batch' || action === 'queue.pause') return batch(ctx, action, a)
  if (action === 'run.suggest') return suggest(ctx, a)
  if (action === 'run.suggestion.review') return reviewSuggestion(ctx, a)
  const key = who(a)
  // The transaction already checks receipts. Avoid a second catalog read
  // on high-frequency SDK writes, but still deduplicate before hashing files.
  if (!['run.metric', 'run.heartbeat'].includes(action) && eventID(a) && action.startsWith('run.')) {
    const match = ctx.receipt(eventID(a), a.compact !== true)
    if (match) return recordingResult(match, a)
  }
  switch (action) {
    case 'run.system':
      return sample(ctx.home)
    case 'run.status':
      return ctx.readRun(key)
    case 'run.register':
      return ctx.editMetadata((p, previous) =>
        recordingResult(previous(eventID(a)) || register(p, ctx, a), a),
      )
    case 'run.metric':
    case 'run.heartbeat':
      return mutateRun(ctx, a, action, (p, r) => {
        if (action === 'run.metric' && a.observations != null) {
          const rows = a.observations
          if (!Array.isArray(rows) || !rows.length || rows.length > 128 || a.values || a.metric || a.key)
            throw Error('Supply between 1 and 128 observations in one metric event')
          for (const row of rows) {
            if (!row || !row.values) throw Error('Supply values for each observation')
            heartbeat(p, r, row)
            metric(p, r, row)
          }
          return
        }
        heartbeat(p, r, a)
        if (action === 'run.metric') metric(p, r, a)
      })
    case 'run.checkpoint':
      return checkpoint(ctx, a)
    case 'run.fail':
    case 'run.finalize':
    case 'run.interrupt':
      return mutateRun(ctx, a, action, (p, r) => {
        if (r.job) throw Error('Only the command recorder can finalize a managed launch')
        if (p.remoteJobs?.some((j) => j.run === r.id))
          throw Error('Linked scheduler attempts are reconciled by the scheduler')
        finish(
          p,
          r,
          action === 'run.fail' ? 'failed' : action === 'run.interrupt' ? 'interrupted' : 'completed',
          a,
        )
      })
    case 'run.reconcile':
      return reconcile(ctx)
    case 'run.cancel':
      return cancel(ctx, key, a)
    case 'run.launch': {
      const j = await prepare(ctx, a, true)
      try {
        return await launch(ctx, j.id, !!a.wait, { command: argv(a.command) })
      } catch (error) {
        // A failed handoff cannot be retried with the redacted command.
        // Never release a reservation for work another recorder has claimed.
        ctx.edit((p) => {
          if (job(p, j.id).status === 'queued')
            finish(p, run(p, j.run), 'failed', { error: text(error.message) })
        })
        throw error
      }
    }
    case 'queue.preview':
      return capacity(ctx.metadata(), ctx, { ...a, ignore: undefined })
    case 'queue.reserve':
      return ctx.edit((p) => reserve(p, ctx, a))
    case 'queue.renew':
    case 'queue.release':
      return ctx.edit((p) => {
        const lock = p.reservations?.find((r) => r.id === a.id)
        if (!lock || lock.released) throw Error('Unknown active reservation')
        if (lock.actor !== ctx.actor && !ctx.human)
          throw Error('Only the owner or a researcher can manage this reservation')
        if (action === 'queue.renew') lock.heartbeat = now()
        else {
          if (lock.run && ['running', 'queued'].includes(run(p, lock.run).status))
            throw Error('The reservation belongs to an active job')
          lock.released = now()
        }
        return lock
      })
    case 'queue.propose':
      return proposal(ctx, a)
    case 'queue.enqueue':
      return prepare(ctx, a, false)
    case 'queue.approve': {
      const j = job(ctx.metadata(), a.id)
      if (j.status !== 'draft') throw Error('Expected a draft proposal')
      return prepare(ctx, { ...own(j, draftFields), ...a, command: a.command || j.argv, draft: j.id }, false)
    }
    case 'queue.reject':
      requireHuman(ctx)
      return ctx.edit((p) => {
        const j = job(p, a.id)
        if (j.status !== 'draft') throw Error('Only draft proposals can be rejected')
        j.status = 'rejected'
        j.reason = text(a.reason)
        return j
      })
    case 'queue.start':
      return launch(ctx, a.id, !!a.wait)
    case 'queue.cancel': {
      const j = job(ctx.metadata(), a.id)
      cancel(ctx, j.run, { compact: true })
      return job(ctx.metadata({ sources: true }), j.id)
    }
    default:
      throw Error('Unknown execution operation ' + action)
  }
}

function jobFingerprint(j) {
  return digest(
    signature(
      own(j, [
        'id',
        'run',
        'actor',
        'machine',
        'output',
        'cwd',
        'argv',
        'seed',
        'checkpoint',
        'inputs',
        'manifest',
        'config',
        'maxSeconds',
        'gpuHours',
        'bytes',
        'verification',
      ]),
    ),
  )
}

// A repeat starts with the original captured files, even if the checkout and
// its Git history have since changed. Input hashes and the job identity are rechecked.
function saveTemplate(ctx, a) {
  requireHuman(ctx)
  if (a.confirm !== true || !a.name?.trim()) throw Error('Name and review this template first')
  return ctx.edit((p) => {
    const j = job(p, a.id)
    if (
      !j.approved ||
      !j.manifest?.files?.length ||
      j.approvalHash !== jobFingerprint(j) ||
      j.argv.some((x) => x.includes('[redacted]'))
    )
      throw Error('A verified local snapshot and command are required')
    if (p.templates?.some((t) => t.name === a.name.trim())) throw Error('Use a unique template name')
    const template = {
      id: randomUUID(),
      name: text(a.name.trim()),
      job: j.id,
      run: j.run,
      hash: j.approvalHash,
      created: now(),
      actor: ctx.actor,
    }
    ;(p.templates ??= []).unshift(template)
    return template
  })
}
async function repeat(ctx, a, template) {
  requireHuman(ctx)
  const p = ctx.metadata({ sources: true }),
    sourceRun = run(p, a.run),
    source = job(p, sourceRun.job)
  if (
    !source.manifest?.files?.length ||
    source.machine !== os.hostname() ||
    !source.approved ||
    source.argv.some((v) => v.includes('[redacted]'))
  )
    throw Error('The complete launch snapshot is unavailable on this machine')
  if (source.approvalHash !== jobFingerprint(source))
    throw Error('Original launch is unavailable or changed. Capture a new approved run.')
  if (a.confirm !== true) throw Error('Confirm the captured command, environment and input references')
  const tolerance = amount(a.tolerance)
  const metric = a.metric || p.metric
  if (!p.metrics.some((m) => m.key === metric)) throw Error('Select a recorded metric')
  await verifyInputs(source)
  const environment =
    a.environment && p.preparedEnvironments?.find((e) => e.id === a.environment && e.status === 'ready')
  if (a.environment && !environment) throw Error('Choose a prepared environment')
  const command = [...source.argv]
  if (environment) {
    if (!/^python(?:\d+(?:\.\d+)?)?(?:\.exe)?$/i.test(path.basename(command[0])))
      throw Error('Only a Python command can switch to a prepared interpreter')
    command[0] = environment.bin
  }
  const id = randomUUID(),
    dir = rootFor(ctx, id)
  await using cleanup = new AsyncDisposableStack()
  await stagedDirectory(dir, cleanup)
  await fsp.mkdir(path.join(dir, 'source'), { mode: 0o700 })
  for (const item of source.manifest.files) {
    if (path.isAbsolute(item.path) || item.path.split(/[\\/]/).includes('..'))
      throw Error('Invalid source path')
    const old = path.join(rootFor(ctx, source.id), 'source', item.path)
    const content = await fsp.readFile(old)
    if (digest(content) !== item.sha256) throw Error('The captured source failed verification')
    const dest = path.join(dir, 'source', item.path)
    await fsp.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 })
    await fsp.writeFile(dest, content, { mode: (await fsp.stat(old)).mode & 0o700, flag: 'wx' })
  }
  const j = {
    ...own(source, [...draftFields, 'manifest', 'checkpoint', 'revision', 'inputs']),
    id,
    created: now(),
    machine: os.hostname(),
    actor: ctx.actor,
    status: 'queued',
    output: path.join(dir, 'output'),
    argv: command,
    command: display(command),
    name: source.name + ' · rerun',
    parent: a.run,
    relation: 'reproduction',
    environment: environment ? environment.environment.python : source.environment,
    approvedBy: ctx.actor,
    approved: now(),
    repeatReason: text(a.repeatReason || 'Controlled reproducibility check'),
    verification: { run: a.run, metric, tolerance },
    seed: a.seed ?? source.seed,
  }
  if (template) {
    j.name = template.name
    j.template = template.id
    j.relation = 'recipe'
    j.config = sanitized(a.config || source.config || {})
    if (!j.config || Array.isArray(j.config) || typeof j.config !== 'object')
      throw Error('Supply a configuration object')
    delete j.verification
  }
  const result = ctx.edit((project) => {
    const r = register(project, ctx, { ...j, id: undefined, host: undefined, remoteId: undefined }, 'queued')
    Object.assign(r, {
      root: j.cwd,
      output: j.output,
      manifest: j.manifest,
      source: 'Managed',
      command: j.command,
      job: id,
    })
    j.run = r.id
    j.reservation = reserve(project, ctx, j, r.id).id
    j.approvalHash = jobFingerprint(j)
    project.jobs.unshift(j)
    return j
  })
  cleanup.move()
  return result
}

// Automation applies to an exact reviewed set. A proposal arriving tomorrow cannot
// inherit last night's approval. The scheduler uses the same launching transaction.
function batch(ctx, action, a) {
  requireHuman(ctx)
  return ctx.edit((p) => {
    if (action === 'queue.pause') {
      p.executionPaused = true
      for (const j of p.jobs) if (['queued', 'starting'].includes(j.status)) delete j.batchId
      return { paused: true }
    }
    if (a.confirm !== true || !Array.isArray(a.jobs) || !a.jobs.length)
      throw Error('Review at least one queued command')
    const id = randomUUID(),
      jobs = a.jobs.map((key) => job(p, key))
    for (const j of jobs) {
      if (
        j.status !== 'queued' ||
        j.direct ||
        j.approvalHash !== jobFingerprint(j) ||
        !j.approved ||
        j.machine !== os.hostname()
      )
        throw Error('The reviewed queue changed. Inspect each captured command first.')
      j.batchId = id
    }
    p.executionPaused = false
    const record = { id, jobs: jobs.map((j) => j.id), created: now(), actor: ctx.actor }
    ;(p.batches ??= []).unshift(record)
    return record
  })
}
function suggest(ctx, a) {
  const kind = a.kind
  if (!['metric', 'annotation', 'board', 'report', 'experiment'].includes(kind) || !a.text?.trim())
    throw Error('Supply a supported suggestion and description')
  return ctx.edit((p) => {
    const evidence = (a.evidence || []).map((item) => {
      const r = run(p, item.run_id)
      if (!item.metric) return { run_id: r.id }
      const m = definition(p, item.metric)
      const points = r.points.filter(
        (pt) =>
          Number.isFinite(pt.values[item.metric]) &&
          (item.epoch == null || pt.epoch === item.epoch) &&
          (item.checkpoint == null || pt.checkpoint === item.checkpoint),
      )
      if (!points.length) throw Error('Missing observation for ' + r.id + ' / ' + item.metric)
      const value = score({ ...r, points }, m)
      if (item.value != null && item.value !== value)
        throw Error('A claimed value differs from the stored observation')
      return {
        run_id: r.id,
        metric: item.metric,
        epoch: item.epoch,
        checkpoint: item.checkpoint,
        value,
        unit: m.unit,
      }
    })
    if (['annotation', 'board', 'report'].includes(kind) && !evidence.some((e) => e.metric))
      throw Error('Link a recorded measurement')
    if (
      kind === 'metric' &&
      (!/^[a-zA-Z_]\w*$/.test(a.definition?.key) || p.metrics.some((m) => m.key === a.definition.key))
    )
      throw Error('Propose a new metric key')
    const record = {
      id: randomUUID(),
      actor: ctx.actor,
      created: now(),
      status: 'draft',
      kind,
      text: text(a.text),
      evidence,
      definition: sanitized(a.definition),
      gpuHours: amount(a.gpuHours),
      bytes: amount(a.bytes),
    }
    ;(p.suggestions ??= []).unshift(record)
    return record
  })
}
async function reviewSuggestion(ctx, a) {
  requireHuman(ctx)
  const record = ctx.metadata().suggestions?.find((s) => s.id === a.id && s.status === 'draft')
  if (!record) throw Error('Draft is no longer available')
  if (a.accept === true) {
    if (record.kind === 'metric') await ctx.dispatch('metric', record.definition)
    else if (record.kind === 'experiment')
      await ctx.dispatch('queue.propose', {
        ...record.definition,
        brief: record.text,
        gpuHours: record.gpuHours,
        bytes: record.bytes,
      })
    else
      await ctx.dispatch('note', {
        text: record.text,
        kind: record.kind,
        evidence: record.evidence,
        subject: record.evidence[0]?.run_id,
      })
  }
  return ctx.edit((p) => {
    const item = p.suggestions.find((s) => s.id === a.id)
    Object.assign(item, {
      status: a.accept === true ? 'accepted' : 'rejected',
      reviewed: now(),
      reviewer: ctx.actor,
    })
    return item
  })
}
export async function advanceQueue(ctx) {
  const p = ctx.metadata()
  if (p.executionPaused || !ctx.human) return
  const waiting = p.jobs
    .filter((j) => j.batchId && j.status === 'queued' && batchApproved(p, j, j.batchId))
    .reverse()
  for (const j of waiting) {
    const latest = ctx.metadata()
    if (
      latest.executionPaused ||
      latest.jobs.filter((row) => ['running', 'starting'].includes(row.status)).length >=
        (latest.settings.concurrency ?? 1)
    )
      return
    try {
      await launch(ctx, j.id, false, { batchId: j.batchId })
      ctx.event('queue.automatic', j.run, { outcome: 'started', batch: j.batchId })
    } catch (e) {
      if (/Concurrency limit|Only approved queued|Queue approval was withdrawn/.test(e.message)) return
      ctx.edit((project) => {
        const current = job(project, j.id)
        if (current.status === 'queued' && current.batchId === j.batchId) {
          current.status = 'paused'
          current.error = text(e.message)
        }
      })
      ctx.event('queue.automatic', j.run, { outcome: 'paused', message: text(e.message) })
    }
  }
}
export function executionService(ctx) {
  let active = false,
    remote = false,
    closed = false,
    last = 0
  const tick = async () => {
    if (closed || active) return
    active = true
    try {
      const summary = ctx.summary()
      if (summary.executionPending === false || (summary.fastPoll === false && Date.now() - last <= 15000))
        return
      const p = ctx.metadata()
      if (p.jobs.some((j) => j.batchId && j.status === 'queued')) await advanceQueue(ctx)
      if (closed) return
      if (!remote && (p.scheduler || p.webhook)) {
        remote = true
        import('./remote.mjs')
          .then(({ serviceRemote }) => serviceRemote(ctx))
          .catch((e) => {
            if (!closed) ctx.event('scheduler.service', p.id, { outcome: 'error', message: scrub(e.message) })
          })
          .finally(() => {
            remote = false
          })
      }
      if (Date.now() - last > 15000) {
        last = Date.now()
        if (p.runs.some((r) => r.status === 'running') || p.jobs.some((j) => j.status === 'starting'))
          reconcile(ctx, p)
        const failures = p.transfers.filter(
          (t) => t.status === 'failed' && !p.alerts?.some((e) => e.transfer === t.id),
        )
        if (failures.length)
          ctx.edit((project) => {
            for (const t of failures)
              (project.alerts ??= []).unshift({
                id: randomUUID(),
                time: now(),
                transfer: t.id,
                type: 'transfer',
                message: text(t.error || 'Transfer failed'),
              })
          })
      }
    } catch (e) {
      if (!closed) ctx.event('queue.tick', 'service', { outcome: 'error', message: text(e.message) })
    } finally {
      active = false
    }
  }
  return {
    tick,
    close() {
      closed = true
    },
  }
}
