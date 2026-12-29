import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import {
  argv,
  digest,
  display,
  identifyFile,
  machine,
  processStamp,
  processState,
  safeArgv,
  sample,
  sanitized,
  scrub,
  snapshot,
} from './recorder.mjs'

const now = () => new Date().toISOString()
const live = new Map()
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
function previous(p, a) {
  const key = eventID(a)
  return key && p.runs.find((r) => r.receipts?.some((e) => e.id === key))
}
function receipt(r, a, action) {
  const key = eventID(a)
  if (!key) return
  if (typeof key !== 'string' || key.length > 256)
    throw Error('Supply a string event ID up to 256 characters')
  ;(r.receipts ??= []).push({ id: key, time: now(), action })
}
function mutateRun(ctx, a, action, fn) {
  return ctx.edit((p) => {
    const prior = previous(p, a)
    if (prior) return prior
    const r = run(p, who(a))
    fn(p, r)
    receipt(r, a, action)
    return r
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
  'successCriteria',
  'baseline',
  'changes',
  'repeatReason',
  'remoteId',
  'scheduler',
  'transferStatus',
  'revision',
  'host',
  'submission',
  'instrumented',
]
function register(p, ctx, a, status = 'running') {
  const prior = previous(p, a)
  if (prior) return prior
  if (a.host && a.remoteId) {
    const same = p.runs.find((r) => r.host === a.host && r.remoteId === a.remoteId)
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
    if (!k.trim() || k.length > 160 || ['constructor', '__proto__', 'prototype'].includes(k))
      throw Error('Invalid metric key')
    if (value != null && !Number.isFinite(value) && !['NaN', 'Infinity', '-Infinity'].includes(value))
      throw Error('Use numbers, null or explicit non-finite values for ' + k)
    pt.values[k] = value
    let m = p.metrics.find((m) => m.key === k)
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

async function checkpoint(ctx, a) {
  const p = ctx.read()
  const r = run(p, who(a))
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
    if (complete) current.lastCheckpoint = id
    else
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

function capacity(p, home, a) {
  const space = volume(home, a.output)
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
  const active = (p.reservations || []).filter((l) => !l.released && (!a.ignore || l.id !== a.ignore))
  const same = active.filter((l) => l.key === key).map((l) => l.id)
  const drive = active.filter((l) => l.volume === space.volume)
  const disk = drive.reduce((n, l) => n + l.bytes, 0)
  const gpu = active.reduce((n, l) => n + l.gpuHours, 0)
  const bytes = amount(a.bytes),
    gpuHours = amount(a.gpuHours)
  const conflicts = []
  const ceiling = Math.min(p.settings.diskBudget ?? Infinity, space.available ?? Infinity)
  if (same.length && !a.repeatReason?.trim())
    conflicts.push('Equivalent reservation. Give a reason for replication.')
  if (space.collision || (a.output && drive.some((l) => l.output === space.output)))
    conflicts.push('Output path is in use')
  if (disk + bytes > ceiling) conflicts.push('Shared drive capacity exceeded')
  if (gpu + gpuHours > (p.settings.gpuBudget ?? Infinity)) conflicts.push('GPU hour budget exceeded')
  return {
    key,
    volume: space.volume,
    output: a.output ? space.output : undefined,
    available: space.available,
    duplicates: same,
    reservedBytes: disk,
    reservedGpuHours: gpu,
    shortfall: Math.max(0, disk + bytes - ceiling),
    conflicts,
    bytes,
    gpuHours,
  }
}
function reserve(p, ctx, a, runId) {
  const info = capacity(p, ctx.home, { ...a, ignore: undefined })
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
  let p = ctx.read()
  if (direct) freeSlot(p)
  const id = randomUUID(),
    dir = rootFor(ctx, id)
  await fsp.mkdir(path.dirname(dir), { recursive: true, mode: 0o700 })
  await fsp.mkdir(dir, { mode: 0o700 })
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
    revision: capture.revision,
    manifest: capture,
    approvedBy: ctx.actor,
    approved: now(),
    machine: os.hostname(),
  }
  const result = ctx.edit((project) => {
    const previousRun = previous(project, a)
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
    project.jobs.unshift(j)
    return j
  })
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

async function stage(ctx, j) {
  const dir = rootFor(ctx, j.id)
  if (
    j.machine !== os.hostname() ||
    j.output !== path.join(dir, 'output') ||
    (await fsp.realpath(dir)) !== dir
  )
    throw Error('This job belongs to a different workspace')
  const work = path.join(dir, 'work-' + randomUUID())
  if (!j.direct) {
    await fsp.mkdir(work, { mode: 0o700 })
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

function cancel(ctx, id) {
  requireHuman(ctx)
  const r = ctx.edit((p) => {
    const r = run(p, id)
    if (r.status === 'queued' || (r.status === 'running' && !r.job)) {
      if (r.remote) throw Error('Use the remote scheduler to cancel and report the outcome')
      finish(p, r, 'canceled')
    } else if (r.status === 'running') {
      if (!live.has(id) && processState(r) !== 'alive')
        throw Error('Unknown process identity. Reconcile it before canceling.')
      r.cancelRequested = now()
    }
    return r
  })
  // Only the owner has a child handle. Another client posts a request for its monitor.
  if (r.cancelRequested) live.get(id)?.stop('canceled', 'Canceled by researcher')
  return r
}

function tee(stream, onText) {
  let pending = ''
  const decoder = new StringDecoder('utf8')
  stream.on('data', (chunk) => {
    pending += decoder.write(chunk)
    const cut = pending.lastIndexOf('\n')
    if (cut !== -1) {
      onText(scrub(pending.slice(0, cut + 1)))
      pending = pending.slice(cut + 1)
    }
    if (pending.length > 262144) pending = '[long console line omitted]'
  })
  stream.on('end', () => {
    pending += decoder.end()
    if (pending) onText(scrub(pending))
  })
}

function monitor(ctx, j, child, started, wait, log) {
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
  live.set(id, { stop })
  const interrupted = () => stop('interrupted', 'Interrupted by terminal')
  if (wait) process.once('SIGINT', interrupted)
  let nextSample = 0
  const interval = setInterval(async () => {
    if (ticking || closed) return
    ticking = true
    try {
      const telemetry = Date.now() > nextSample ? await sample(j.output) : undefined
      if (telemetry) nextSample = Date.now() + 4800
      if (closed) return
      const state = ctx.edit((p) => {
        const r = run(p, id)
        heartbeat(p, r, { logs: pending, telemetry })
        const proc = telemetry?.processes.find((g) => g.pid === child.pid)
        if (proc?.used != null) r.vram = Math.max(r.vram || 0, proc.used / 1024)
        return {
          cancel: r.cancelRequested,
          max: j.maxSeconds || p.settings.maxSeconds,
          halt: p.settings.stopOnLoss === true && p.alerts?.some((e) => e.run === r.id && e.type === 'loss'),
        }
      })
      pending = ''
      if (state.cancel) stop('canceled', 'Canceled by researcher')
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
      live.delete(id)
      if (wait) process.off('SIGINT', interrupted)
      try {
        fs.closeSync(log)
        const result = ctx.edit((p) => {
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
          return r
        })
        ctx.event('run.' + result.status, id, {
          outcome: result.status,
          fields: ['status', 'ended', 'exit', 'signal', 'logs'],
        })
        resolve(result)
      } catch (e) {
        reject(e)
      }
    })
  })
}

async function launch(ctx, id, wait, rawCommand) {
  requireHuman(ctx)
  const j = ctx.edit((p) => {
    const j = job(p, id)
    if (!['queued', 'paused'].includes(j.status)) throw Error('Only approved queued jobs can start')
    if (j.direct && !rawCommand)
      throw Error('A direct command must be launched from a trusted terminal or the desktop')
    freeSlot(p)
    j.status = 'starting'
    j.launchRequested = now()
    return j
  })
  let child, log
  try {
    const cwd = await stage(ctx, j)
    const command = substitute(j, rawCommand || j.argv, cwd)
    const hardware = machine()
    const telemetry = await sample(path.dirname(j.output))
    await verifyInputs(j)
    const settings = ctx.read().settings
    const wanted = ctx
      .read()
      .reservations.filter((r) => !r.released && r.volume === volume(ctx.home, j.output).volume)
      .reduce((n, r) => n + r.bytes, 0)
    if (wanted > Math.min(telemetry.freeBytes ?? 0, settings.diskBudget ?? Infinity))
      throw Error('Insufficient disk capacity. Review the queue.')
    if (job(ctx.read(), j.id).status !== 'starting') throw Error('Canceled before launch')
    await fsp.mkdir(j.output, { mode: 0o700 })
    const config = path.join(path.dirname(j.output), 'config.json')
    fs.writeFileSync(config, JSON.stringify(j.config || {}, null, 2), { flag: 'wx', mode: 0o600 })
    const logFile = path.join(path.dirname(j.output), 'console.log')
    log = fs.openSync(logFile, 'wx', 0o600)
    const env = {
      ...process.env,
      MLM_HOME: path.resolve(ctx.home),
      MLM_PROJECT: ctx.read().id,
      MLM_RUN: j.run,
      MLM_OUTPUT: j.output,
      MLM_CONFIG: config,
      MLM_SEED: String(j.seed ?? ''),
      MLM_CHECKPOINT: j.checkpoint || '',
      MLM_NODE: process.execPath,
      MLM_CLI: path.resolve(import.meta.dirname, '../cli.mjs'),
    }
    const wsl = process.platform === 'win32' && command[0].toLowerCase() === 'wsl.exe'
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
    const started = ctx.edit((p) => {
      const current = job(p, j.id)
      if (current.status !== 'starting') throw Error('Job was canceled')
      current.status = 'running'
      const r = run(p, j.run)
      child = spawn(command[0], command.slice(1), {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      Object.assign(r, {
        started: now(),
        status: 'running',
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
      return r
    })
    const completed = monitor(ctx, j, child, started, wait, log)
    if (wait) return await completed
    completed.catch((e) => console.error('Run monitor failed:', text(e.message)))
    return started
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
      if (!j.direct && !child) {
        current.status = 'paused'
        current.error = text(e.message)
        warn(p, r, 'paused', 'Launch paused. ' + text(e.message))
      } else finish(p, r, 'failed', { error: text(e.message) })
    })
    throw e
  }
}

function reconcile(ctx) {
  requireHuman(ctx)
  return ctx.edit((p) => {
    const changed = []
    for (const r of p.runs) {
      if (r.status !== 'running') continue
      const stale =
        Date.now() - Date.parse(r.heartbeat || r.started || r.created) >
        (p.settings.stallSeconds ?? 300) * 1000
      if (r.job && !live.has(r.id)) {
        const state = processState(r)
        if (state === 'gone' || state === 'reused') {
          finish(p, r, 'interrupted', {
            error: 'Recorder disconnected. The original process is no longer present.',
          })
          changed.push(r.id)
          continue
        }
      }
      if (stale)
        warn(
          p,
          r,
          'stalled',
          'No recent heartbeat. Verify the job on ' + r.host + ' before releasing its reservation.',
        )
    }
    for (const j of p.jobs)
      if (j.status === 'starting' && Date.now() - Date.parse(j.launchRequested || j.created) > 3600_000) {
        j.status = 'paused'
        j.error = 'Launch could not be confirmed. Review before starting again.'
      }
    return { changed }
  })
}

export async function handle(ctx, action, a = {}) {
  const key = who(a)
  if (eventID(a) && action.startsWith('run.')) {
    const match = previous(ctx.read(), a)
    if (match) return match
  }
  switch (action) {
    case 'run.system':
      return sample(ctx.home)
    case 'run.status':
      return run(ctx.read(), key)
    case 'run.register':
      return ctx.edit((p) => register(p, ctx, a))
    case 'run.metric':
    case 'run.heartbeat':
      return mutateRun(ctx, a, action, (p, r) => {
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
      return cancel(ctx, key)
    case 'run.launch': {
      const j = await prepare(ctx, a, true)
      return launch(ctx, j.id, !!a.wait, argv(a.command))
    }
    case 'queue.preview':
      return capacity(ctx.read(), ctx.home, { ...a, ignore: undefined })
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
      const j = job(ctx.read(), a.id)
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
    case 'queue.start': {
      const r = await launch(ctx, a.id, !!a.wait)
      return job(ctx.read(), r.job)
    }
    case 'queue.cancel': {
      const j = job(ctx.read(), a.id)
      cancel(ctx, j.run)
      return job(ctx.read(), j.id)
    }
    default:
      throw Error('Unknown execution operation ' + action)
  }
}
