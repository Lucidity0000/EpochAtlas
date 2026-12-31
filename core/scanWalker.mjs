import fs from 'node:fs/promises'
import { constants } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { allFiles, digest, slash } from './discoveryCatalog.mjs'
import { parseFile, roleFor, streamReader } from './importFormats.mjs'

function preserveArchiveInfo(target, prior) {
  if (!prior) return
  for (const key of ['remoteId', 'verified', 'archive', 'quarantine', 'copies', 'previous'])
    if (prior[key] != null) target[key] = prior[key]
}
const machine = os.hostname()
const ignored =
  /^(?:\.mlm(?:-|$)|\.git$|\.hg$|\.svn$|\.aws$|\.ssh$|\.gnupg$|\.env(?:[.].*)?$|\.venv$|venv$|node_modules$|__pycache__$|\.ipynb_checkpoints$|[.~]?#|~\$|\.(?!cache$)|id_rsa|credentials?\.|secrets?\.|.*\.(?:pem|key|pfx|partial|part|tmp|temp|lock|crdownload|swp|incomplete)$)|~$/i
const denied = (err) => ['EACCES', 'EPERM'].includes(err.code)
export const statusForError = (err, root = false) =>
  denied(err) ? 'denied' : !root && ['ENOENT', 'ENOTDIR'].includes(err.code) ? 'missing' : 'offline'
export const within = (dir, file) => {
  const rel = path.relative(dir, file)
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
}
const physical = (s) => (s.ino !== 0n ? String(s.dev) + ':' + String(s.ino) : undefined)
const ms = (s) => Number(s.mtimeNs) / 1e6

// Translate display aliases only. Physical allocation and merge decisions always
// use the native filesystem's device and file IDs, never a spelling heuristic.
export async function mounts() {
  const list = []
  if (process.platform === 'linux' && process.env.WSL_DISTRO_NAME) {
    const data = await fs.readFile('/proc/self/mountinfo', 'utf8').catch(() => '')
    for (const line of data.split('\n')) {
      const [fields, details = ''] = line.split(' - ')
      const [type, device] = details.split(' ')
      if (!['9p', 'drvfs'].includes(type) || !/^[A-Za-z]:/.test(device)) continue
      list.push({ drive: device[0].toUpperCase(), dir: fields.split(' ')[4].replaceAll('\\040', ' ') })
    }
  }
  return list
}
export function aliasesFor(filename, maps = [], distro = process.env.WSL_DISTRO_NAME) {
  const f = slash(filename)
  const windows = f.match(/^([a-z]):\/(.*)/i)
  const unc = f.match(/^\/\/wsl(?:\.localhost|\$)\/([^/]+)(\/.*)?$/i)
  if (windows) {
    const drive = windows[1].toUpperCase()
    const dir = maps.find((m) => m.drive === drive)?.dir ?? '/mnt/' + drive.toLowerCase()
    return [dir + '/' + windows[2]]
  }
  if (unc) return [unc[2] || '/']
  const custom = maps.find((m) => f.startsWith(m.dir + '/') || f === m.dir)
  const linux = f.match(/^\/mnt\/([a-z])(?:\/(.*))?$/i)
  if (custom || linux) {
    const drive = custom?.drive ?? linux[1].toUpperCase()
    const rest = custom ? f.slice(custom.dir.length + 1) : linux[2] || ''
    return [drive + ':\\' + rest.replaceAll('/', '\\')]
  }
  if (distro && f.startsWith('/')) return ['\\\\wsl.localhost\\' + distro + f.replaceAll('/', '\\')]
  return []
}
export function nativePath(input, maps) {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0'))
    throw Error('Choose an absolute folder path')
  let dir = input.trim()
  if (process.platform === 'win32' && /^\/mnt\/[a-z](?:\/|$)/i.test(dir)) dir = aliasesFor(dir, maps)[0]
  if (
    process.platform !== 'win32' &&
    process.env.WSL_DISTRO_NAME &&
    (/^[a-z]:[\\/]/i.test(dir) ||
      slash(dir)
        .toLowerCase()
        .startsWith('//wsl.localhost/' + process.env.WSL_DISTRO_NAME.toLowerCase() + '/'))
  )
    dir = aliasesFor(dir, maps)[0]
  if (!path.isAbsolute(dir)) throw Error('Choose an absolute folder path')
  return path.resolve(dir)
}
export function makeOptions(args) {
  const depth = Number(args.depth ?? 8)
  if (!Number.isSafeInteger(depth) || depth < 0 || depth > 128) throw Error('Depth must be between 0 and 128')
  const exclusions = (
    Array.isArray(args.exclusions) ? args.exclusions : String(args.exclusions || '').split(/[,\n]/)
  )
    .map((x) => slash(String(x).trim()))
    .filter(Boolean)
  if (exclusions.length > 256 || exclusions.some((x) => x.length > 512)) throw Error('Too many exclusions')
  const mapping = args.mapping || {}
  const rules = args.rules || []
  if (
    !Array.isArray(rules) ||
    rules.length > 100 ||
    rules.some(
      (r) =>
        !r ||
        typeof r.name !== 'string' ||
        !['csv', 'tsv', 'json', 'jsonl', 'yaml', 'log'].includes(r.format),
    )
  )
    throw Error('Invalid import rule')
  if (!mapping || typeof mapping !== 'object' || Object.values(mapping).some((v) => typeof v !== 'string'))
    throw Error('Map each column name to a metric key')
  return { depth, exclusions, mapping, rules, watch: !!args.watch }
}
function warning(job, message) {
  if (job.warnings.length < 100) job.warnings.push(message)
  else if (job.warnings.length === 100) job.warnings.push('Further warnings omitted')
}
export async function gate(job) {
  while (job.state === 'paused') await sleep(100)
  if (job.state === 'canceled') throw Error('Scan canceled')
}
function same(a, b) {
  return (
    a.isFile() &&
    b.isFile() &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  )
}
function matchesRecord(f, st) {
  return (
    st.isFile() &&
    physical(st) === f.identity &&
    Number(st.size) === f.size &&
    ms(st) === f.mtime &&
    (f.changedNs == null || String(st.ctimeNs) === f.changedNs)
  )
}
export async function unchanged(f) {
  try {
    return matchesRecord(f, await fs.lstat(f.path, { bigint: true }))
  } catch {
    return false
  }
}
async function readRecord(job, entry, existing, buf) {
  const { filename, stat: s } = entry
  const name = path.basename(filename)
  const role = roleFor(filename)
  const size = Number(s.size)
  const identity = physical(s)
  const key = identity ?? filename
  if (job.physical.has(key)) {
    job.hashed += size
    const found = job.physical.get(key)
    for (const r of found) if (!r.file.aliases.includes(filename)) r.file.aliases.push(filename)
    if (path.dirname(found[0].file.path) !== path.dirname(filename)) {
      const first = found[0]
      const aliased = {
        file: {
          ...first.file,
          name,
          path: filename,
          aliases: [first.file.path, ...first.file.aliases.filter((a) => a !== filename)],
        },
        parsed: first.parsed,
      }
      job.records.push(aliased)
      found.push(aliased)
    }
    return
  }
  if (!within(job.root, await fs.realpath(filename))) throw Error('Outside scan root')
  const fd = await fs.open(
    filename,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  )
  try {
    if (!same(s, await fd.stat({ bigint: true }))) throw Error('Changed before scan')
    const hash = createHash('sha256')
    const header = /\.safetensors$/i.test(name)
    const inspect =
      header ||
      name === 'trainer_state.json' ||
      ['config', 'log'].includes(role) ||
      job.opts.rules.some((r) => r.name === name)
    const limit = 8 * 1024 * 1024
    const stream =
      inspect && !header
        ? streamReader(filename, job.opts, (msg) => warning(job, name + ': ' + msg), size)
        : null
    const sample =
      inspect && !stream && (header || size <= limit) ? Buffer.alloc(Math.min(size, limit)) : null
    if (inspect && !sample && !stream)
      warning(job, name + ' exceeds this format’s bounded sidecar limit. Metadata only.')
    const priorCount = job.observations
    if (stream) job.phase = 'Reading log'
    const token = key + ':' + s.size + ':' + s.mtimeNs + ':' + s.ctimeNs
    // Persist only large-file digests. A resumed scan must have the very same
    // file identity, size, mtime and ctime before reusing completed hash work.
    const known = existing.get(key)
    const samePrevious =
      job.background &&
      known?.changedNs === String(s.ctimeNs) &&
      known?.mtime === ms(s) &&
      known?.size === size &&
      known?.sha256
    const cached = size > limit && identity && (job.cache.get(token) || samePrevious)
    const count = cached && !stream ? sample?.length || 0 : size
    for (let offset = 0; offset < count;) {
      await gate(job)
      const { bytesRead } = await fd.read(buf, 0, Math.min(count - offset, buf.length), offset)
      if (!bytesRead) throw Error('Short read')
      if (!cached) hash.update(buf.subarray(0, bytesRead))
      if (stream) {
        stream.write(buf.subarray(0, bytesRead))
        job.observations = priorCount + stream.count()
      }
      if (sample && offset < sample.length) buf.copy(sample, offset, 0, bytesRead)
      offset += bytesRead
      job.hashed += bytesRead
    }
    if (cached) job.hashed += size - count
    if (!same(s, await fd.stat({ bigint: true })) || !same(s, await fs.lstat(filename, { bigint: true })))
      throw Error('Changed during scan')
    const sha256 = cached || hash.digest('hex')
    if (identity && size > limit) job.cache.set(token, sha256)
    const prior = existing.get(key)
    const previous = prior && prior.sha256 === sha256 ? prior : null
    const aliases = Array.from(
      new Set(
        [...(previous?.aliases || []), previous?.path, ...aliasesFor(filename, job.maps)].filter(
          (a) => a && a !== filename,
        ),
      ),
    )
    const file = {
      id: previous?.id ?? 'F-' + digest(machine + ':' + key + ':' + sha256),
      name,
      path: filename,
      role,
      size,
      identity,
      sha256,
      allocated: s.blocks != null && process.platform !== 'win32' ? Number(s.blocks * 512n) : undefined,
      mtime: ms(s),
      changedNs: String(s.ctimeNs),
      links: Number(s.nlink),
      volume: String(s.dev),
      machine,
      aliases,
      status: 'local',
      distribution:
        process.env.WSL_DISTRO_NAME ?? slash(filename).match(/^\/\/wsl(?:\.localhost|\$)\/([^/]+)/i)?.[1],
    }
    if (!identity) file.uncertain = true
    preserveArchiveInfo(file, previous)
    const parsed = stream
      ? stream.finish()
      : sample
        ? parseFile(file, sample, job.opts, (msg) => warning(job, name + ': ' + msg))
        : undefined
    job.observations = priorCount + (parsed?.points?.length || 0)
    const record = { file, parsed }
    job.records.push(record)
    job.physical.set(key, [record])
    if (!job.hashes.has(sha256)) job.hashes.set(sha256, [])
    job.hashes.get(sha256).push(file)
  } finally {
    await fd.close()
  }
}
export async function walk(job, project, home) {
  const queue = []
  const directories = new Set()
  const app = home ? path.resolve(home) : null
  if (app && (app === job.root || within(path.join(app, 'scans'), job.root)))
    throw Error('Choose a training folder outside the manager’s catalog')
  async function visit(dir, depth) {
    await gate(job)
    const st = await fs.lstat(dir, { bigint: true })
    if (!st.isDirectory() || !within(job.root, await fs.realpath(dir)))
      throw Error('Directory is no longer accessible')
    if (depth === 0) job.volume = String(st.dev)
    const key = physical(st)
    if (key && directories.has(key)) return
    if (key) {
      job.folderKeys.set(dir, key)
      directories.add(key)
    }
    const entries = await fs.readdir(dir, { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      await gate(job)
      const filename = path.join(dir, entry.name)
      const rel = slash(path.relative(job.root, filename))
      if (
        entry.isSymbolicLink() ||
        filename === app ||
        ignored.test(entry.name) ||
        job.opts.exclusions.some(
          (glob) => path.posix.matchesGlob(rel, glob) || path.posix.matchesGlob(entry.name, glob),
        )
      )
        continue
      job.visited++
      job.current = rel
      try {
        if (entry.isDirectory() && depth < job.opts.depth) await visit(filename, depth + 1)
        else if (entry.isFile()) {
          const stat = await fs.lstat(filename, { bigint: true })
          if (!stat.isFile()) continue
          job.bytes += Number(stat.size)
          queue.push({ filename, stat })
        }
      } catch (e) {
        if (job.state === 'canceled') throw e
        warning(job, rel + ' skipped · ' + (e.code ?? e.message))
      }
    }
  }
  job.phase = 'Finding files'
  await visit(job.root, 0)
  job.totalFiles = queue.length
  // Reconciliation has already checked missing files. Avoid parsing the
  // entire history each minute when every encountered file is unchanged.
  if (job.background) {
    const watched = new Map()
    for (const run of project.runs)
      if (run.scanRoot === job.root)
        for (const file of allFiles(run))
          if (!file.demo && (!file.machine || file.machine === machine)) watched.set(file.path, file)
    if (
      queue.every(({ filename, stat }) => {
        const old = watched.get(filename)
        return old?.identity && old.sha256 && old.changedNs != null && matchesRecord(old, stat)
      })
    )
      return false
  }
  const existing = new Map()
  for (const run of project.runs)
    for (const file of allFiles(run)) {
      if (file.demo) continue
      if (!file.machine || file.machine === machine) existing.set(file.identity ?? file.path, file)
      if (!file.sha256) continue
      if (!job.oldByHash.has(file.sha256)) job.oldByHash.set(file.sha256, [])
      job.oldByHash.get(file.sha256).push(file)
    }
  // A second observation after a quiet interval catches incomplete writes that
  // were already active when enumeration reached the folder.
  await sleep(120)
  // If an opaque alias sorts before its conventional checkpoint name, use
  // the name carrying the format information for classification.
  queue.sort((a, b) => Number(roleFor(b.filename) === 'weights') - Number(roleFor(a.filename) === 'weights'))
  const buf = Buffer.alloc(256 * 1024)
  for (let i = 0; i < queue.length; i++) {
    const entry = queue[i]
    queue[i] = null
    await gate(job)
    job.phase = 'Checking files'
    job.current = slash(path.relative(job.root, entry.filename))
    const observations = job.observations
    try {
      await readRecord(job, entry, existing, buf)
    } catch (e) {
      job.observations = observations
      if (job.state === 'canceled') throw e
      warning(job, job.current + ' deferred · ' + (e.code ?? e.message))
    }
    job.processed++
  }
  for (const [sha256, files] of job.hashes) {
    if (files.length > 1 && files[0].size > 0)
      job.duplicates.push({ sha256, size: files[0].size, paths: files.map((f) => f.path) })
    // If there are several matching copies, content alone is ambiguous.
    if (files.length !== 1 || files[0].size === 0) continue
    const file = files[0]
    const candidates = job.oldByHash.get(sha256)
    if (candidates?.length !== 1) continue
    const old = candidates[0]
    if (old.id === file.id || old.quarantine || !within(job.root, old.path)) continue
    const gone = await fs.lstat(old.path).then(
      () => false,
      (e) => e.code === 'ENOENT',
    )
    if (gone) {
      file.id = old.id
      file.aliases.push(old.path)
      preserveArchiveInfo(file, old)
    }
  }
  job.current = ''
  await gate(job)
  return true
}
