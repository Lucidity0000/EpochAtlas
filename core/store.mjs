import { plan, derive } from './formulas.mjs'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { createReceipts, eventStore } from './receipts.mjs'
import { mayBeRecording } from './recorder.mjs'

// Project metadata, immutable observations, and frozen figure rows all change
// inside one SQLite transaction. The UI may read a consistent snapshot while
// a separate SDK process appends observations to the same run.
export const schema = 3
const blockSize = 1024
const hash = (data) => createHash('sha256').update(data).digest('hex')
const streamKey = (kind, owner) => JSON.stringify([kind, owner])
const diagnostics = ['logs', 'telemetry']
const lazy = new WeakMap()
const unread = (owner, field) => {
  const original = lazy.get(Object.getOwnPropertyDescriptor(owner, field)?.get)
  if (original?.field === field && original.id === owner.id) return original
}
// Both the Python ML Experiment Manager and early EpochAtlas releases used
// ~/.mlm/catalog.sqlite with user_version=1. Identify the former by its own
// schema before opening a writable handle or trying our v1 migration.
function tableLayout(db) {
  const tables = db
    .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
    .all()
    .map((r) => r.name)
  const fields = (name, expected) => {
    if (!tables.includes(name)) return false
    const columns = db
      .prepare('SELECT name FROM pragma_table_info(?)')
      .all(name)
      .map((r) => r.name)
    return expected.every((key) => columns.includes(key))
  }
  return { tables, fields }
}
export function isManagerCatalog(db) {
  if (db.prepare('PRAGMA user_version').get().user_version !== 1) return false
  const { fields } = tableLayout(db)
  return (
    fields('projects', ['id', 'data']) &&
    fields('tasks', ['id', 'project', 'data']) &&
    fields('audit', ['ts', 'actor', 'fields', 'result']) &&
    fields('migrations', ['version', 'applied'])
  )
}
function checkLayout(db, version) {
  if (version > schema)
    throw Error('This catalog was created by a newer version of EpochAtlas. Update before opening it.')
  if (isManagerCatalog(db))
    throw Error('This location contains another ML Experiment Manager catalog. Choose a separate MLM_HOME.')
  const { tables, fields } = tableLayout(db)
  if (!version && !tables.length) return
  const required = {
    projects: ['id', 'data'],
    audit: ['id', 'project', 'data'],
    preferences: ['id', 'data'],
    migrations: ['version', 'created', 'backup'],
  }
  if (version >= 2) {
    required.projects.push('summary', 'revision')
    required.series = ['project', 'stream', 'block', 'count', 'digest', 'content']
  }
  if (version >= 3) required.run_events = ['project', 'run', 'position', 'data']
  // v1 can have just the projects table. A different application may
  // also use catalog.sqlite, including an unversioned SQLite database.
  if (
    version === 0 ||
    !Object.entries(required).every(
      ([name, columns]) =>
        (version === 1 && name !== 'projects' && !tables.includes(name)) || fields(name, columns),
    )
  )
    throw Error('Unrecognized catalog database. Choose a separate MLM_HOME or restore a verified snapshot.')
}

function databaseLocation(home) {
  const primary = path.join(home, 'catalog.sqlite')
  const sibling = path.join(home, 'epochatlas.sqlite')
  if (!fs.existsSync(primary)) return { filename: fs.existsSync(sibling) ? sibling : primary }
  const probe = new DatabaseSync(primary, { readOnly: true })
  try {
    probe.exec('PRAGMA busy_timeout=15000; PRAGMA trusted_schema=OFF')
    if (isManagerCatalog(probe)) return { filename: sibling, legacy: primary }
  } finally {
    probe.close()
  }
  return { filename: primary }
}

function unpack(block) {
  const raw = inflateRawSync(block.content)
  if (hash(raw) !== block.digest) throw Error('Catalog data failed its integrity check')
  return raw
}

function decode(block) {
  const rows = JSON.parse(unpack(block).toString('utf8'))
  if (!Array.isArray(rows) || rows.length !== block.count) throw Error('Catalog block is incomplete')
  return rows
}

function hydrate(object, field, blocks) {
  const set = (value) =>
    Object.defineProperty(object, field, { value, configurable: true, enumerable: true, writable: true })
  const get = () => {
    const loaded = []
    for (const [index, b] of (typeof blocks === 'function' ? blocks() : blocks).entries()) {
      if (b.block !== index) throw Error('Missing catalog data block')
      for (const row of decode(b)) loaded.push(row)
    }
    const value = field === 'logs' || field === 'files' ? loaded[0] : loaded
    set(value)
    return value
  }
  lazy.set(get, { id: object.id, field, length: object[field + 'Length'] })
  Object.defineProperty(object, field, { configurable: true, enumerable: true, get, set })
  return get
}

export function connect(home, summarize) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  const location = databaseLocation(home)
  const db = new DatabaseSync(location.filename)
  const events = eventStore(db)
  const current = () => db.prepare('PRAGMA user_version').get().user_version
  try {
    db.exec(
      'PRAGMA busy_timeout=15000; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;',
    )
    // A second CLI can be initializing or upgrading this same catalog.
    // Read the version and table definitions in one consistent snapshot.
    db.exec('BEGIN')
    checkLayout(db, current())
    db.exec('COMMIT')
    db.exec('PRAGMA journal_mode=WAL;')
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    db.close()
    throw error
  }
  const transact = (fn, write = false) => {
    if (db.isTransaction) return fn()
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN')
    try {
      const result = fn()
      if (result?.then) throw Error('A catalog transaction must finish synchronously')
      db.exec('COMMIT')
      return result
    } catch (e) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw e
    }
  }
  function backup(label = 'manual') {
    const destination = path.join(home, 'backups')
    fs.mkdirSync(destination, { recursive: true, mode: 0o700 })
    const file = path.join(
      destination,
      'catalog-' +
        label +
        '-' +
        new Date().toISOString().replaceAll(':', '-') +
        '-' +
        randomUUID().slice(0, 8) +
        '.sqlite',
    )
    // VACUUM needs its own connection while the upgrader holds the writer
    // lock. No other client can commit between this copy and the migration.
    const source = new DatabaseSync(location.filename, { readOnly: true })
    try {
      source.exec('PRAGMA busy_timeout=15000; PRAGMA trusted_schema=OFF')
      source.prepare('VACUUM INTO ?').run(file)
    } finally {
      source.close()
    }
    if (process.platform !== 'win32') fs.chmodSync(file, 0o600)
    const copy = new DatabaseSync(file, { readOnly: true })
    try {
      if (copy.prepare('PRAGMA quick_check').get().quick_check !== 'ok')
        throw Error('Catalog backup could not be verified')
      return {
        path: file,
        bytes: fs.statSync(file).size,
        version: copy.prepare('PRAGMA user_version').get().user_version,
      }
    } finally {
      copy.close()
    }
  }
  function record(key) {
    const row = db.prepare('SELECT data,revision FROM projects WHERE id=?').get(key)
    if (!row) throw Error('Project not found')
    return { project: JSON.parse(row.data), revision: row.revision }
  }
  function historyBlocks(key, kind, id, length) {
    const blocks = db
      .prepare('SELECT block,count,digest,content FROM series WHERE project=? AND stream=? ORDER BY block')
      .all(key, streamKey(kind, id))
    if (blocks.reduce((n, b) => n + b.count, 0) !== length)
      throw Error('Missing ' + (kind === 'run' ? 'points' : kind) + ' for ' + id)
    return blocks
  }
  function recordingBlocks(key, r, field) {
    return historyBlocks(key, field === 'points' ? 'run' : field, r.id, r[field + 'Length'])
  }
  // A captured command and its run have the same source list. Reruns
  // often have that list too. Pin one verified block per distinct list
  // but decode separate mutable arrays for writers and full API callers.
  const pinnedSources = new WeakMap()
  function sourceBlocks(key, digest, blocks = new Map()) {
    const stream = streamKey('source', digest)
    if (!blocks.has(stream))
      blocks.set(stream, db.prepare('SELECT * FROM series WHERE project=? AND stream=?').all(key, stream))
    const rows = blocks.get(stream)
    if (rows.length !== 1 || rows[0].digest !== digest || rows[0].block || rows[0].count !== 1)
      throw Error('Missing catalog source list')
    return rows
  }
  function restoreSources(key, owners, blocks = new Map(), defer) {
    for (const { manifest } of owners) {
      const reference = manifest?.files
      const digest = reference?.sourceBlock
      if (!digest) continue
      const load = () => sourceBlocks(key, digest, blocks)
      pinnedSources.set(hydrate(manifest, 'files', defer ? defer(load) : load()), reference)
    }
  }
  function deferSourceLists(owners) {
    for (const { manifest } of owners) {
      if (!manifest?.files?.sourceBlock) continue
      manifest.filesDeferred = manifest.files.sourceBlock
      manifest.fileCount = manifest.files.length
      delete manifest.files
    }
  }
  // CLI status and the launch handshake don't need to pin every other
  // attempt's compressed blocks and receipt history.
  const readRun = (key, id) =>
    transact(() => {
      const r = record(key).project.runs.find((r) => r.id === id)
      if (!r) throw Error('Unknown run ' + id)
      for (const field of ['points', ...diagnostics]) {
        if (r[field + 'Length'] == null) continue
        hydrate(r, field, recordingBlocks(key, r, field))
        delete r[field + 'Length']
      }
      events.restore(key, r)
      restoreSources(key, [r])
      return r
    })
  function read(key, metadataOnly = false, { sources = !metadataOnly, defer } = {}) {
    return transact(() => {
      const { project: p } = record(key)
      const all = new Map()
      if (!metadataOnly && !defer) {
        for (const row of db
          .prepare('SELECT * FROM series WHERE project=? ORDER BY stream,block')
          .iterate(key)) {
          if (!all.has(row.stream)) all.set(row.stream, [])
          all.get(row.stream).push(row)
        }
      }
      for (const [kind, field, list] of [
        ['run', 'points', p.runs],
        ['plot', 'frozen', p.plots],
        ...diagnostics.map((field) => [field, field, p.runs]),
      ]) {
        for (const owner of list) {
          const detail = diagnostics.includes(field)
          if (detail && owner[field + 'Length'] == null) continue
          const id = owner.id
          const length = owner[field + 'Length']
          const blocks = defer
            ? defer(() => historyBlocks(key, kind, id, length))
            : all.get(streamKey(kind, id)) || []
          if (!metadataOnly && !defer && length !== blocks.reduce((n, row) => n + row.count, 0))
            throw Error('Missing catalog measurements for ' + owner.id)
          if (kind === 'run' || (detail && !metadataOnly) || owner.frozenLength || owner.frozenSnapshot)
            hydrate(owner, field, blocks)
          delete owner[field + 'Length']
          delete owner.frozenSnapshot
        }
      }
      for (const r of p.runs) {
        if (metadataOnly) delete r.receiptsLength
        else events.restore(key, r, defer)
      }
      const owners = [...p.runs, ...p.jobs]
      if (sources) restoreSources(key, owners, all, defer)
      else deferSourceLists(owners)
      return p
    })
  }
  // Pin metadata and compressed blocks in one read transaction. The caller
  // can then stream the JSON without holding a SQLite snapshot open or
  // expanding a second copy of the whole project in the server.
  const snapshot = (key, known, { deferFigures, detailRun, metadataOnly, onlyRun, deferSources } = {}) =>
    transact(() => {
      if (onlyRun != null && (typeof onlyRun !== 'string' || !onlyRun)) throw Error('Invalid run selection')
      if (metadataOnly || onlyRun) {
        deferFigures = true
        detailRun = metadataOnly ? null : onlyRun
      }
      const { project, revision } = record(key)
      const streams = new Map()
      const missing = new Map()
      const cached = new Set(known)
      if (deferSources) {
        deferSourceLists(project.jobs)
        deferSourceLists(project.runs.filter((r) => r.id !== detailRun))
        const digest = project.runs.find((r) => r.id === detailRun)?.manifest?.files?.sourceBlock
        if (digest && !cached.has(digest)) missing.set(digest, sourceBlocks(key, digest)[0].content)
      } else restoreSources(key, [...project.runs, ...project.jobs])
      function add(kind, owner, field) {
        const digests = (owner[field] = [])
        streams.set(streamKey(kind, owner.id), { digests, remaining: owner[field + 'Length'] })
      }
      for (const r of project.runs) {
        delete r.receiptsLength // Replay receipts are internal to the recorder.
        // Only Run detail needs the console and device history. A null
        // selection requests neither. Unscoped callers keep the full data.
        for (const field of diagnostics) {
          const length = r[field + 'Length']
          if (length == null) continue
          if (detailRun !== undefined && detailRun !== r.id) {
            if (length) r.diagnosticsDeferred = true
          } else hydrate(r, field, recordingBlocks(key, r, field))
          delete r[field + 'Length']
        }
        if (metadataOnly || (onlyRun && r.id !== onlyRun)) delete r.pointsLength
        else add('run', r, 'points')
      }
      for (const q of project.plots) {
        if (q.frozenSnapshot || q.frozenLength) {
          if (deferFigures) {
            q.frozenDeferred = true
            delete q.definitions
            delete q.frozenRuns
          } else add('plot', q, 'frozen')
        }
        delete q.frozenSnapshot
        if (!q.frozen) delete q.frozenLength
      }
      // Projects and Queue don't render measurements. Do not even walk
      // the SQLite series index when monitoring jobs in those views.
      if (metadataOnly) return { project, json }
      const content = db.prepare('SELECT content FROM series WHERE project=? AND stream=? AND block=?')
      const where = onlyRun
        ? ' AND stream=?'
        : deferFigures
          ? ` AND stream LIKE '["run",%'`
          : ` AND (stream LIKE '["run",%' OR stream LIKE '["plot",%')`
      const params = onlyRun ? [key, streamKey('run', onlyRun)] : [key]
      for (const b of db
        .prepare(
          'SELECT stream,block,count,digest FROM series WHERE project=?' + where + ' ORDER BY stream,block',
        )
        .iterate(...params)) {
        const stream = streams.get(b.stream)
        if (!stream || stream.digests.length !== b.block) throw Error('Missing catalog data block')
        stream.digests.push(b.digest)
        stream.remaining -= b.count
        if (!cached.has(b.digest) && !missing.has(b.digest))
          missing.set(b.digest, content.get(key, b.stream, b.block).content)
      }
      for (const stream of streams.values())
        if (stream.remaining !== 0) throw Error('Missing catalog measurements')
      function* json() {
        const header = metadataOnly
          ? { project, revision, metadataOnly: true }
          : { project, revision, onlyRun }
        if (metadataOnly && !missing.size) {
          yield JSON.stringify(header)
          return
        }
        yield JSON.stringify(header).slice(0, -1) + ',"blocks":{'
        let separator = ''
        for (const [digest, content] of missing) {
          yield separator + JSON.stringify(digest) + ':'
          yield unpack({ digest, content })
          separator = ','
        }
        yield '}}'
      }
      return { project, json }
    })
  // Pin one immutable figure at a time. Stream its original rows in blocks
  // so the Electron main process never materializes the whole JSON array.
  const frozenPlot = (key, id) =>
    transact(() => {
      const plot = record(key).project.plots.find((q) => q.id === id)
      if (!plot || !(plot.frozenSnapshot || plot.frozenLength)) throw Error('Frozen figure not found')
      const blocks = db
        .prepare('SELECT block,count,digest,content FROM series WHERE project=? AND stream=? ORDER BY block')
        .all(key, streamKey('plot', id))
      let count = 0
      for (const [i, block] of blocks.entries()) {
        if (block.block !== i || block.count < 1) throw Error('Missing catalog data block')
        count += block.count
      }
      if (count !== plot.frozenLength) throw Error('Missing catalog measurements for ' + id)
      delete plot.frozenSnapshot
      delete plot.frozenLength
      return function* json() {
        yield JSON.stringify(plot).slice(0, -1) + ',"frozen":['
        for (const block of blocks) {
          if (block.block) yield ','
          yield unpack(block).subarray(1, -1)
        }
        yield ']}'
      }
    })
  // The selection in a saved query may include runs with no plotted row.
  // Link only actual evidence, retaining at most one decoded block at a time.
  const figureEvidence = (key, run) =>
    transact(() => {
      const ids = []
      const rows = db.prepare(
        'SELECT content,digest,count FROM series WHERE project=? AND stream=? ORDER BY block',
      )
      for (const q of record(key).project.plots) {
        if (!q.frozenLength || (Array.isArray(q.runs) && !q.runs.includes(run))) continue
        for (const block of rows.iterate(key, streamKey('plot', q.id))) {
          if (decode(block).some((pt) => pt.run === run)) {
            ids.push(q.id)
            break
          }
        }
      }
      return ids
    })
  // SQLite's data_version changes only for commits on OTHER connections.
  // Count our own saves too. A rollback merely causes an extra refresh.
  const dataVersion = db.prepare('PRAGMA data_version')
  let localChanges = 0
  const version = () => localChanges + '/' + dataVersion.get().data_version
  function saveProject(p, data, insert = false) {
    const info = JSON.stringify({ ...summarize(p), catalogVersion: schema })
    if (insert)
      db.prepare('INSERT INTO projects(id,data,summary,revision) VALUES(?,?,?,1)').run(p.id, data, info)
    else if (
      db.prepare('UPDATE projects SET data=?,summary=?,revision=revision+1 WHERE id=?').run(data, info, p.id)
        .changes !== 1
    )
      throw Error('Missing project')
    localChanges++
  }
  function putBlock(put, key, stream, block, part, previousDigest) {
    const raw = Buffer.from(JSON.stringify(part)),
      digest = hash(raw)
    if (previousDigest !== digest)
      put.run(key, stream, block, part.length, digest, deflateRawSync(raw, { level: 3 }))
  }
  const insertBlock = () =>
    db.prepare('INSERT OR REPLACE INTO series(project,stream,block,count,digest,content) VALUES(?,?,?,?,?,?)')
  const pruneBlocks = () => db.prepare('DELETE FROM series WHERE project=? AND stream=? AND block>=?')
  function saveWithSources(p, metadata = p, insert = false, cached = new Map()) {
    const used = new Set()
    const pending = []
    function pack(owner) {
      const source = owner.manifest
      if (!source || !Object.hasOwn(source, 'files')) return owner
      let reference = pinnedSources.get(Object.getOwnPropertyDescriptor(source, 'files').get)
      let raw
      if (!reference) {
        if (!Array.isArray(source.files)) throw Error('Invalid source file list')
        if (!source.files.length) return owner
        // One list is one content-addressed row, independent of job IDs.
        raw = Buffer.from(JSON.stringify([source.files]))
        reference = { sourceBlock: hash(raw), length: source.files.length }
      }
      const digest = reference.sourceBlock
      const stream = streamKey('source', digest)
      if (!used.has(stream)) {
        if (!cached.delete(stream)) {
          // A caller can also be copying an earlier, pinned snapshot.
          raw ??= Buffer.from(JSON.stringify([source.files]))
          pending.push([p.id, stream, 0, 1, digest, deflateRawSync(raw, { level: 3 })])
        }
        used.add(stream)
      }
      const manifest = Object.create(null)
      for (const key of Object.keys(source)) manifest[key] = key === 'files' ? reference : source[key]
      return { ...owner, manifest }
    }
    const data = { ...metadata, runs: metadata.runs.map(pack), jobs: metadata.jobs.map(pack) }
    saveProject(p, JSON.stringify(data), insert)
    if (pending.length) {
      const put = insertBlock()
      for (const args of pending) put.run(...args)
    }
  }
  function saveBlocks(key, { stream, rows, before }, put, prune) {
    for (let start = 0; start < rows.length; start += blockSize) {
      const block = start / blockSize
      putBlock(put, key, stream, block, rows.slice(start, start + blockSize), before[block]?.digest)
    }
    if (before.length > Math.ceil(rows.length / blockSize))
      prune.run(key, stream, Math.ceil(rows.length / blockSize))
  }
  // Compact writes supply only new receipts. Schema 2 stored the entire
  // receipt list and both diagnostic fields inline, so it can use the same
  // path with an empty starting offset. Never touch old measurement blocks.
  function saveRecording(key, run, loaded = {}) {
    if (run.receipts) {
      if (!Array.isArray(run.receipts)) throw Error('Invalid catalog event receipts')
      run.receiptsLength = events.append(key, run.id, run.receipts, run.receiptsLength)
      delete run.receipts
    }
    for (const field of diagnostics) {
      if (!unread(run, field) && run[field] != null) {
        const rows = field === 'logs' ? [run.logs] : run.telemetry
        if (!Array.isArray(rows)) throw Error('Invalid catalog telemetry')
        const stream = streamKey(field, run.id)
        saveBlocks(key, { stream, rows, before: loaded[field] || [] }, insertBlock(), pruneBlocks())
        run[field + 'Length'] = rows.length
      }
      delete run[field]
    }
  }

  // Compact SDK acknowledgements need only the open block and enough history
  // for the four-point alert context. Keep receipts, formulas and new rows
  // inside the same write lock, even with several training clients.
  const appendMetrics = (key, runId, fn, { eventId, replay, full } = {}) =>
    transact(() => {
      const { project: p } = record(key)
      const prior = events.lookup(p, eventId)
      if (prior) return full ? readRun(key, prior.id) : replay(prior)
      const run = p.runs.find((r) => r.id === runId)
      if (!run) throw Error('Unknown run ' + runId)
      const stream = streamKey('run', runId)
      const first = Math.max(0, Math.floor((run.pointsLength - 4) / blockSize))
      // All earlier blocks must be present and full. Check their headers
      // without pulling their compressed contents into JavaScript.
      if (first > 0) {
        const prefix = db
          .prepare(
            'SELECT count(*) AS n FROM series WHERE project=? AND stream=? AND block>=0 AND block<? AND count=?',
          )
          .get(key, stream, first, blockSize)
        if (prefix.n !== first) throw Error('Missing catalog measurements for ' + runId)
      }
      const rows = []
      let index = first
      for (const block of db
        .prepare('SELECT * FROM series WHERE project=? AND stream=? AND block>=? ORDER BY block')
        .iterate(key, stream, first)) {
        if (
          block.block !== index++ ||
          block.count !== Math.min(blockSize, run.pointsLength - block.block * blockSize)
        )
          throw Error('Missing catalog data block')
        for (const pt of decode(block)) rows.push(pt)
      }
      const offset = rows.length
      if (first * blockSize + offset !== run.pointsLength)
        throw Error('Missing catalog measurements for ' + runId)
      run.points = rows
      // Only an alert, a checkpoint or an actual diagnostic update needs
      // these blocks. The loaders live entirely inside this transaction.
      const loaded = {}
      for (const field of diagnostics)
        if (run[field + 'Length'] != null)
          hydrate(run, field, () => (loaded[field] = recordingBlocks(key, run, field)))
      const result = fn(p)
      if (result?.then) throw Error('Async transaction')
      if (rows.length > offset) {
        if (p.metrics.some((m) => m.formula)) derive(run, plan(p.metrics), rows.slice(offset))
        const put = insertBlock()
        for (let i = Math.floor(offset / blockSize) * blockSize; i < rows.length; i += blockSize)
          putBlock(put, key, stream, first + i / blockSize, rows.slice(i, i + blockSize))
        run.pointsLength += rows.length - offset
      }
      delete run.points
      saveRecording(key, run, loaded)
      p.updated = new Date().toISOString()
      saveProject(p, JSON.stringify(p))
      return full ? readRun(key, runId) : result
    }, true)

  function write(p, insert = false, eventRuns = new Set(), original = new Set()) {
    const cached = new Map()
    const previous = db.prepare(
      'SELECT stream,block,count,digest FROM series WHERE project=? ORDER BY stream,block',
    )
    for (const b of previous.iterate(p.id)) {
      if (!cached.has(b.stream)) cached.set(b.stream, [])
      cached.get(b.stream).push(b)
    }
    const put = insertBlock()
    const prune = pruneBlocks()
    const todo = [],
      seen = new Set()
    const split = (kind, field, owner, info) => {
      const stream = streamKey(kind, owner.id)
      if (seen.has(stream)) throw Error('Duplicate ' + kind + ' ID ' + owner.id)
      seen.add(stream)
      const before = cached.get(stream) || []
      cached.delete(stream)
      const pending = original.has(owner) && unread(owner, field)
      if (pending) {
        info[field + 'Length'] = before.reduce((n, b) => n + b.count, 0)
        if (info[field + 'Length'] !== pending.length)
          throw Error('Missing catalog measurements for ' + owner.id)
        if (kind === 'plot') info.frozenSnapshot = true
        return
      }
      const rows = field === 'logs' ? [owner.logs] : (owner[field] ?? [])
      if (!Array.isArray(rows)) throw Error('Invalid measurement series')
      info[field + 'Length'] = rows.length
      if (kind === 'plot' && owner.frozen) info.frozenSnapshot = true
      todo.push({ stream, rows, before })
    }
    const thin = (kind, owner) => {
      const info = {}
      const skip = kind === 'run' ? ['points', 'receipts', ...diagnostics] : ['frozen']
      for (const key of Object.keys(owner)) if (!skip.includes(key)) info[key] = owner[key]
      if (kind === 'run') {
        split('run', 'points', owner, info)
        for (const field of diagnostics)
          if (Object.hasOwn(owner, field) && (unread(owner, field) || owner[field] != null))
            split(field, field, owner, info)
        events.save(p.id, owner, info, eventRuns.delete(owner.id), original.has(owner))
      } else split('plot', 'frozen', owner, info)
      return info
    }
    const metadata = {
      ...p,
      runs: p.runs.map((r) => thin('run', r)),
      plots: p.plots.map((q) => thin('plot', q)),
    }
    saveWithSources(p, metadata, insert, cached)
    for (const [stream] of cached) prune.run(p.id, stream, 0)
    for (const run of eventRuns) events.remove(p.id, run)
    for (const part of todo) saveBlocks(p.id, part, put, prune)
    return p
  }
  function checkRecorders() {
    const active = (row) =>
      row.recorder && ['running', 'starting'].includes(row.status) && mayBeRecording(row.recorder)
    for (const row of db.prepare(`SELECT data FROM projects WHERE instr(data, '"recorder"') > 0`).iterate()) {
      const p = JSON.parse(row.data)
      if (p.runs?.some(active) || p.jobs?.some(active))
        throw Error('Finish active managed commands in the previous EpochAtlas before upgrading the catalog.')
    }
  }
  try {
    if (current() < schema) {
      transact(() => {
        const from = current()
        if (from === schema) return
        checkLayout(db, from)
        if (from) checkRecorders()
        const recovery = from ? backup('before-v' + schema) : null
        if (from < 2)
          db.exec(`
         CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,data TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS preferences(id INTEGER PRIMARY KEY,data TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS audit(id TEXT PRIMARY KEY,project TEXT,data TEXT NOT NULL);
         CREATE INDEX IF NOT EXISTS audit_project ON audit(project);
         CREATE TABLE IF NOT EXISTS migrations(version INTEGER PRIMARY KEY,created TEXT,backup TEXT);
         ALTER TABLE projects ADD COLUMN summary TEXT;
         ALTER TABLE projects ADD COLUMN revision INTEGER DEFAULT 0 NOT NULL;
         CREATE TABLE series(project TEXT NOT NULL REFERENCES projects(id),stream TEXT NOT NULL,block INTEGER NOT NULL,count INTEGER NOT NULL,digest TEXT NOT NULL,content BLOB NOT NULL,PRIMARY KEY(project,stream,block)) WITHOUT ROWID;
       `)
        createReceipts(db)
        // An older client already open during the upgrade may have passed
        // its user_version check. Abort its transaction before it can prune
        // the new streams or replace the receipt counts.
        for (const [name, operation] of [
          ['insert', 'INSERT'],
          ['update', 'UPDATE OF data'],
        ])
          db.exec(`CREATE TRIGGER require_v3_${name} BEFORE ${operation} ON projects
            WHEN json_extract(NEW.summary,'$.catalogVersion') IS NULL
            BEGIN SELECT RAISE(ABORT, 'Catalog upgraded. Reopen with the updated EpochAtlas.'); END;`)
        for (const { id } of db.prepare('SELECT id FROM projects').all()) {
          const p = record(id).project
          if (from === 2) {
            for (const r of p.runs) saveRecording(id, r)
            saveWithSources(p)
          } else write(p)
          checkProject(id)
        }
        db.prepare('INSERT INTO migrations VALUES(?,?,?)').run(
          schema,
          new Date().toISOString(),
          recovery?.path || null,
        )
        db.exec('PRAGMA user_version=' + schema)
      }, true)
    }
  } catch (error) {
    db.close()
    throw error
  }
  const list = () =>
    db
      .prepare('SELECT summary,revision FROM projects')
      .all()
      .map((r) => ({ ...JSON.parse(r.summary), revision: r.revision }))
      .sort((a, b) => b.updated.localeCompare(a.updated))
  const workloads = () => transact(() => list().map((p) => read(p.id, true)))
  const edit = (key, fn, defer) =>
    transact(() => {
      const p = read(key, false, { defer })
      // A replacement object can have the same ID but come from a different
      // project or an earlier revision. Only reuse this transaction's getters.
      const original = new Set([...p.runs, ...p.plots])
      const eventRuns = new Set(p.runs.filter((r) => Object.hasOwn(r, 'receipts')).map((r) => r.id))
      const result = defer ? fn(p, (id) => events.lookup(p, id)) : fn(p)
      if (result?.then) throw Error('Async transaction')
      if (p.metrics.some((m) => m.formula)) {
        const order = plan(p.metrics)
        for (const r of p.runs) if (!original.has(r) || !unread(r, 'points')) derive(r, order)
      }
      p.updated = new Date().toISOString()
      const response = defer ? structuredClone(result) : result
      write(p, false, eventRuns, original)
      return response
    }, true)
  // Registration, job startup and settings edits rarely use old history.
  // Keep those getters within the write transaction and detach the result
  // before committing. A callback must never keep a live project reference.
  function editMetadata(key, fn) {
    let active = true
    const defer = (load) => () => {
      if (!active) throw Error('Catalog edit has ended')
      return load()
    }
    try {
      return edit(key, fn, defer)
    } finally {
      active = false
    }
  }
  // Check a single block at a time, including during an upgrade.
  function checkProject(key) {
    const { project: p } = record(key)
    events.check(p)
    const remaining = new Map()
    for (const r of p.runs) remaining.set(streamKey('run', r.id), r.pointsLength)
    for (const q of p.plots)
      if (q.frozenSnapshot || q.frozenLength) remaining.set(streamKey('plot', q.id), q.frozenLength)
    let rows = 0
    const measurements = new Set(remaining.keys())
    const sources = new Map()
    for (const { manifest } of [...p.runs, ...p.jobs]) {
      const ref = manifest?.files
      if (!ref?.sourceBlock) continue
      const stream = streamKey('source', ref.sourceBlock)
      if (sources.has(stream) && sources.get(stream).length !== ref.length)
        throw Error('Conflicting source list lengths')
      sources.set(stream, ref)
      remaining.set(stream, 1)
    }
    for (const r of p.runs)
      for (const field of diagnostics)
        if (r[field + 'Length'] != null) remaining.set(streamKey(field, r.id), r[field + 'Length'])
    for (const block of db
      .prepare('SELECT * FROM series WHERE project=? ORDER BY stream DESC,block DESC')
      .iterate(key)) {
      const length = remaining.get(block.stream)
      if (length !== block.block * blockSize + block.count || block.count < 1 || block.count > blockSize)
        throw Error('Missing catalog data block')
      const part = decode(block)
      const ref = sources.get(block.stream)
      if (
        ref &&
        (ref.sourceBlock !== block.digest || !Array.isArray(part[0]) || part[0].length !== ref.length)
      )
        throw Error('Invalid catalog source list')
      if (measurements.has(block.stream)) rows += part.length
      remaining.set(block.stream, length - block.count)
    }
    for (const count of remaining.values()) if (count !== 0) throw Error('Missing catalog measurements')
    return { series: measurements.size, rows }
  }
  const check = () => {
    const result = db.prepare('PRAGMA quick_check').get().quick_check
    if (result !== 'ok') throw Error('Catalog integrity check failed: ' + result)
    let series = 0,
      rows = 0
    for (const info of list()) {
      const counts = transact(() => checkProject(info.id))
      series += counts.series
      rows += counts.rows
    }
    return {
      schema,
      result,
      series,
      rows,
      migrations: db.prepare('SELECT * FROM migrations ORDER BY version').all(),
    }
  }
  return {
    db,
    location,
    version,
    list,
    workloads,
    snapshot,
    sourceFiles: (key, digest) => decode(sourceBlocks(key, digest)[0])[0],
    frozenPlot,
    figureEvidence,
    appendMetrics,
    readRun,
    receipt: (key, eventId, full) =>
      transact(() => {
        const prior = events.lookup(record(key).project, eventId)
        return prior && full ? readRun(key, prior.id) : prior
      }),
    summary: (key) => {
      const row = db.prepare('SELECT summary FROM projects WHERE id=?').get(key)
      if (!row) throw Error('Project not found')
      return JSON.parse(row.summary)
    },
    read,
    edit,
    editMetadata,
    backup,
    check,
    insert: (p) => transact(() => write(p, true), true),
    seed: (make) =>
      transact(() => {
        if (!db.prepare('SELECT 1 FROM projects LIMIT 1').get()) write(make(), true)
      }, true),
  }
}
