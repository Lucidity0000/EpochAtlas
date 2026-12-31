// Collection primitives for explicitly launched commands. Discovery never invokes these.
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID, createHash } from 'node:crypto'

const execute = promisify(execFile)
const privateKey =
  /(?:secret|key[_-]?id|password|passwd|api[_-]?key|token|credentials?|authorization|cookie|private[_-]?key|signature)/i
const credential =
  /((?:secret|password|passwd|api[_-]?key|token|credentials?|authorization|cookie|private[_-]?key|signature)["']?\s*(?:[:=]\s*|\s+)(?:bearer\s+|basic\s+)?)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}]+)/gi
export function scrub(s) {
  return String(s)
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[redacted]@')
    .replace(
      /\b(?:sk-[\w-]{12,}|gh[pousr]_\w+|(?:github_pat_|hf_|ya29\.)[\w.-]{8,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g,
      '[redacted]',
    )
    .replace(/\b(bearer|basic)\s+[\w+/=._-]{8,}/gi, '$1 [redacted]')
    .replace(credential, '$1[redacted]')
}

// One request at a time on the private pipe inherited by the training child.
// Only acknowledge committed writes. A dropped reply is retried via the CLI
// with the original event ID, so the catalog can deduplicate it.
export function attachRecorderPipe(child, ctx, run) {
  const pipe = child.stdio[3]
  child.once('exit', () => pipe.destroy())
  pipe.on('error', () => pipe.destroy())
  let frame = '',
    busy = false
  pipe.setEncoding('utf8')
  pipe.on('data', async (chunk) => {
    if (busy || frame.length + chunk.length > 1024 * 1024) return pipe.destroy()
    frame += chunk
    if (!chunk.includes('\n')) return
    let request
    try {
      request = JSON.parse(frame)
    } catch {
      return pipe.destroy()
    }
    frame = ''
    const { project, action, payload } = request || {}
    if (
      project !== ctx.projectId ||
      !['run.metric', 'run.heartbeat'].includes(action) ||
      payload?.run !== run ||
      payload.compact !== true ||
      typeof payload.eventId !== 'string' ||
      !payload.eventId ||
      payload.eventId.length > 256
    )
      return pipe.destroy()
    busy = true
    const reply = { eventId: payload.eventId }
    try {
      reply.result = await ctx.dispatch(action, payload)
    } catch (e) {
      reply.error = scrub(e.message)
    }
    busy = false
    if (!pipe.destroyed) pipe.write(JSON.stringify(reply) + '\n')
  })
}

export function sanitized(value) {
  if (value && typeof value === 'object') {
    if (Array.isArray(value)) return value.map(sanitized)
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => !['__proto__', 'constructor', 'prototype'].includes(k))
        .map(([k, v]) => [k, privateKey.test(k) ? '[redacted]' : sanitized(v)]),
    )
  }
  return typeof value === 'string' ? scrub(value) : value
}

// Tokenize without invoking a shell. Within quotes escape only the quote itself.
export function argv(command) {
  if (Array.isArray(command)) {
    if (!command[0] || command.some((x) => typeof x !== 'string' || x.includes('\0')))
      throw Error('Expected an executable and string arguments')
    return [...command]
  }
  if (typeof command !== 'string' || !command.trim()) throw Error('Enter a command')
  let quote = '',
    token = '',
    started = false
  const out = []
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (ch === '\\' && (command[i + 1] === quote || (!quote && /\s/.test(command[i + 1])))) {
      token += command[++i]
      started = true
    } else if (quote) {
      if (ch === quote) quote = ''
      else token += ch
    } else if (ch === '"' || ch === "'") {
      started = true
      quote = ch
    } else if (/\s/.test(ch)) {
      if (started) out.push(token)
      started = false
      token = ''
    } else {
      started = true
      token += ch
    }
  }
  if (quote) throw Error('Close the quoted argument')
  if (started) out.push(token)
  return argv(out)
}

export function safeArgv(list) {
  let mask = false
  return list.map((v) => {
    const item = mask ? '[redacted]' : scrub(v)
    mask = !mask && /^[-/]/.test(v) && !v.includes('=') && privateKey.test(v)
    return item
  })
}
export function display(list) {
  return safeArgv(list)
    .map((x) => (/\s|["']/.test(x) ? '"' + x.replaceAll('"', '\\"') + '"' : x))
    .join(' ')
}

export const digest = (data) => createHash('sha256').update(data).digest('hex')
export async function identifyFile(filename, role = 'weights') {
  if (!path.isAbsolute(filename)) throw Error('An absolute input path is required')
  const file = await fsp.open(filename, 'r')
  try {
    const stat = await file.stat({ bigint: true })
    if (!stat.isFile()) throw Error('Expected a regular file')
    const h = createHash('sha256')
    for await (const b of file.createReadStream({ autoClose: false })) h.update(b)
    const after = await fsp.stat(filename, { bigint: true })
    if (
      stat.dev !== after.dev ||
      stat.ino !== after.ino ||
      stat.size !== after.size ||
      stat.mtimeNs !== after.mtimeNs
    )
      throw Error('File changed during verification: ' + filename)
    return {
      id: randomUUID(),
      path: filename,
      name: path.basename(filename),
      machine: os.hostname(),
      role,
      size: Number(stat.size),
      allocated: stat.blocks != null && process.platform !== 'win32' ? Number(stat.blocks * 512n) : undefined,
      volume: String(stat.dev),
      identity: String(stat.dev) + ':' + String(stat.ino),
      links: Number(stat.nlink),
      mtime: Number(stat.mtimeNs) / 1e6,
      sha256: h.digest('hex'),
      status: 'local',
      aliases: [],
    }
  } finally {
    await file.close()
  }
}

async function utility(bin, args, cwd) {
  try {
    const { stdout } = await execute(bin, args, {
      windowsHide: true,
      timeout: 3500,
      maxBuffer: 4 * 1024 * 1024,
      cwd,
    })
    return stdout
  } catch {
    return undefined
  }
}

const source =
  /(?:\.(?:py|pyi|ipynb\.py|rs|h|hpp|cc|cpp|c|cu|cuh|r|m|jl|go|java|lua|js|cjs|mjs|ts|sh|ps1|toml|ya?ml|json|ini|cfg|lock)|requirements[^/]*\.txt|^Dockerfile|^Makefile)$/i
const exclude =
  /^(?:\..*|__pycache__|node_modules|dist|build|out|outputs?|runs?|target|cache|checkpoints?|venv|env|site-packages|datasets?|logs?|wandb|mlruns)$/i
// Snapshot only selected text sources. A user reviewing a launch can inspect exclusions.
export async function snapshot(cwd, target, home) {
  const base = await fsp.realpath(cwd)
  const app = await fsp.realpath(home)
  if (!path.relative(path.parse(base).root, base) || base === os.homedir() || base === app)
    throw Error('Choose a specific source folder, outside the application data folder')
  const git = (...args) =>
    utility('git', ['-c', 'core.fsmonitor=false', '--no-optional-locks', ...args], base)
  const revision = (await git('rev-parse', '--verify', 'HEAD'))?.trim()
  const changes = (await git('status', '--porcelain', '--untracked-files=normal', '--', '.'))?.trimEnd()
  const candidates = await git('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.')
  const gitFiles = candidates != null ? new Set(candidates.split('\0')) : null
  const manifest = {
    cwd: base,
    revision,
    changes: changes != null ? scrub(changes).slice(0, 16_384) : undefined,
    files: [],
    excluded: [],
    excludedCount: 0,
    bytes: 0,
  }
  await fsp.mkdir(target, { mode: 0o700 })
  function skip(file, reason) {
    if (manifest.excludedCount++ < 100) manifest.excluded.push({ file, reason })
  }
  let count = 0
  async function add(sub) {
    const dir = path.join(base, sub)
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
      if (++count > 20000) {
        manifest.truncated = true
        return
      }
      const relative = path.join(sub, e.name)
      const filename = path.join(base, relative)
      if (
        e.isSymbolicLink() ||
        exclude.test(e.name) ||
        privateKey.test(e.name) ||
        filename === app ||
        filename === target
      ) {
        skip(relative, 'excluded name or link')
        continue
      }
      if (e.isDirectory()) {
        await add(relative)
        if (manifest.truncated) return
        continue
      }
      if (
        !e.isFile() ||
        !source.test(e.name) ||
        (gitFiles && !gitFiles.has(relative.split(path.sep).join('/')))
      ) {
        skip(relative, 'not source or ignored by Git')
        continue
      }
      const st = await fsp.lstat(filename)
      if (
        !st.isFile() ||
        st.size > 1024 * 1024 ||
        st.size + manifest.bytes > 32 * 1024 * 1024 ||
        manifest.files.length >= 2000
      ) {
        skip(relative, 'size or file count limit')
        continue
      }
      const data = await fsp.readFile(filename)
      const text = data.toString('utf8')
      if (data.includes(0) || text.includes('-----BEGIN ') || scrub(text) !== text) {
        skip(relative, 'binary or possible credential')
        continue
      }
      const dest = path.join(target, relative)
      await fsp.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 })
      await fsp.writeFile(dest, data, { flag: 'wx', mode: st.mode & 0o700 })
      manifest.bytes += data.length
      manifest.files.push({ path: relative, sha256: digest(data), size: data.length })
    }
  }
  await add('')
  return manifest
}

export function machine() {
  const cpus = os.cpus()
  return {
    host: os.hostname(),
    platform: os.platform(),
    release: os.release(),
    arch: os.arch(),
    cpu: cpus[0]?.model,
    cores: cpus.length,
    ram: os.totalmem(),
    node: process.version,
    wsl: process.env.WSL_DISTRO_NAME,
  }
}

let priorCpu
export async function sample(dir) {
  const cpu = os
    .cpus()
    .map((c) => c.times)
    .reduce(
      (out, t) => ({
        idle: out.idle + t.idle,
        total: out.total + Object.values(t).reduce((a, b) => a + b, 0),
      }),
      { idle: 0, total: 0 },
    )
  const old = priorCpu
  priorCpu = cpu
  const totalRam = os.totalmem(),
    freeRam = os.freemem()
  const result = {
    time: new Date().toISOString(),
    host: os.hostname(),
    totalRam,
    freeRam,
    ram: 100 * (1 - freeRam / totalRam),
    cpu:
      old && cpu.total > old.total ? 100 * (1 - (cpu.idle - old.idle) / (cpu.total - old.total)) : undefined,
  }
  try {
    const s = await fsp.statfs(dir)
    result.freeBytes = s.bavail * s.bsize
    result.totalBytes = s.blocks * s.bsize
    result.volume = String((await fsp.stat(dir, { bigint: true })).dev)
  } catch {
    result.diskUnavailable = true
  }
  const query = async (what, fields) =>
    (await utility('nvidia-smi', ['--query-' + what + '=' + fields, '--format=csv,noheader,nounits']))?.trim()
  const [gpus, procs] = await Promise.all([
    query('gpu', 'uuid,name,driver_version,utilization.gpu,memory.used,memory.total'),
    query('compute-apps', 'gpu_uuid,pid,process_name,used_gpu_memory'),
  ])
  const lines = (s) => (s ? s.split(/\r?\n/).map((line) => line.split(/,\s*/)) : [])
  const num = (s) => (Number.isFinite(Number(s)) ? Number(s) : undefined)
  result.gpus = lines(gpus).map(([uuid, name, driver, utilization, used, total]) => ({
    uuid,
    name,
    driver,
    utilization: num(utilization),
    used: num(used),
    total: num(total),
  }))
  result.processes = lines(procs).map(([uuid, pid, name, used]) => ({
    uuid,
    pid: num(pid),
    name,
    used: num(used),
  }))
  result.gpuAvailable = !!gpus
  return result
}

export function processStamp(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return
  try {
    if (process.platform === 'linux') {
      const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8')
      return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
    }
    if (process.platform === 'win32')
      return execFileSync(
        path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '(Get-Process -Id ' + pid + ').StartTime.ToUniversalTime().Ticks',
        ],
        { encoding: 'utf8', timeout: 3000, windowsHide: true },
      ).trim()
  } catch {}
}

function probe(r) {
  if (!Number.isSafeInteger(r.pid) || r.pid <= 0 || r.host !== os.hostname()) return 'unknown'
  try {
    process.kill(r.pid, 0)
    return 'present'
  } catch (e) {
    return e.code === 'ESRCH' ? 'gone' : 'unknown'
  }
}

// This hint can defer a background check, never authorize an action on
// a process. Only the recorder itself refreshes this timestamp.
export function recentRecorder(r) {
  const age = Date.now() - Date.parse(r.heartbeat)
  return !!r.processStamp && age >= 0 && age < 10000 && probe(r) === 'present'
}

export function processState(r) {
  const state = probe(r)
  if (state !== 'present') return state
  const current = processStamp(r.pid)
  if (!current || !r.processStamp) return 'unknown'
  return r.processStamp === current ? 'alive' : 'reused'
}

// A local PID with an unavailable creation stamp could still be recording.
// Let its owner finish before changing the catalog format.
export function mayBeRecording(r) {
  const state = processState(r)
  return state === 'alive' || (state === 'unknown' && probe(r) === 'present')
}
