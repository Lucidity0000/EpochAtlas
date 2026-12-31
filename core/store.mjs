import { plan, derive } from './formulas.mjs'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { deflateRawSync, inflateRawSync } from 'node:zlib'

// Project metadata, immutable observations, and frozen figure rows all change
// inside one SQLite transaction. The UI may read a consistent snapshot while
// a separate SDK process appends observations to the same run.
export const schema = 2
const blockSize = 1024
const hash = (data) => createHash('sha256').update(data).digest('hex')
const streamKey = (kind, owner) => JSON.stringify([kind, owner])
const lazy = new WeakMap()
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
  if (version === schema) {
    required.projects.push('summary', 'revision')
    required.series = ['project', 'stream', 'block', 'count', 'digest', 'content']
  }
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

function hydrate(object, field, blocks) {
  let rows
  const isPending = () => rows === undefined
  lazy.set(object, isPending)
  Object.defineProperty(object, field, {
    enumerable: true,
    configurable: true,
    get() {
      if (!rows) {
        const loaded = []
        for (const [index, b] of blocks.entries()) {
          if (b.block !== index) throw Error('Missing catalog data block')
          const raw = inflateRawSync(b.content)
          if (hash(raw) !== b.digest) throw Error('Catalog data failed its integrity check')
          const values = JSON.parse(raw.toString('utf8'))
          if (values.length !== b.count) throw Error('Catalog block is incomplete')
          for (const row of values) loaded.push(row)
        }
        rows = loaded
      }
      return rows
    },
    set(value) {
      rows = value
    },
  })
}

export function connect(home, summarize) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  const location = databaseLocation(home)
  const db = new DatabaseSync(location.filename)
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
    db.prepare('VACUUM INTO ?').run(file)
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
  function read(key, metadataOnly = false) {
    return transact(() => {
      const record = db.prepare('SELECT data FROM projects WHERE id=?').get(key)
      if (!record) throw Error('Project not found')
      const p = JSON.parse(record.data)
      const all = new Map()
      if (!metadataOnly) {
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
      ]) {
        for (const owner of list) {
          const blocks = all.get(streamKey(kind, owner.id)) || []
          if (!metadataOnly && owner[field + 'Length'] !== blocks.reduce((n, row) => n + row.count, 0))
            throw Error('Missing catalog measurements for ' + owner.id)
          if (kind === 'run' || owner.frozenLength || owner.frozenSnapshot) hydrate(owner, field, blocks)
          delete owner[field + 'Length']
          delete owner.frozenSnapshot
        }
      }
      return p
    })
  }
  function write(p, insert = false) {
    const cached = new Map()
    const previous = db.prepare('SELECT stream,block,count,digest FROM series WHERE project=?')
    for (const b of previous.iterate(p.id)) {
      if (!cached.has(b.stream)) cached.set(b.stream, [])
      cached.get(b.stream).push(b)
    }
    const put = db.prepare(
      'INSERT OR REPLACE INTO series(project,stream,block,count,digest,content) VALUES(?,?,?,?,?,?)',
    )
    const prune = db.prepare('DELETE FROM series WHERE project=? AND stream=? AND block>=?')
    const todo = [],
      seen = new Set()
    const thin = (kind, field, owner) => {
      const stream = streamKey(kind, owner.id)
      if (seen.has(stream)) throw Error('Duplicate ' + kind + ' ID ' + owner.id)
      seen.add(stream)
      const before = cached.get(stream) || []
      cached.delete(stream)
      const info = {}
      for (const key of Object.keys(owner)) if (key !== field) info[key] = owner[key]
      if (lazy.get(owner)?.()) {
        info[field + 'Length'] = before.reduce((n, b) => n + b.count, 0)
        if (kind === 'plot') info.frozenSnapshot = true
        return info
      }
      const rows = owner[field] ?? []
      if (!Array.isArray(rows)) throw Error('Invalid measurement series')
      info[field + 'Length'] = rows.length
      if (kind === 'plot' && owner.frozen) info.frozenSnapshot = true
      todo.push({ stream, rows, before })
      return info
    }
    const data = JSON.stringify({
      ...p,
      runs: p.runs.map((r) => thin('run', 'points', r)),
      plots: p.plots.map((q) => thin('plot', 'frozen', q)),
    })
    const info = JSON.stringify(summarize(p))
    if (insert)
      db.prepare('INSERT INTO projects(id,data,summary,revision) VALUES(?,?,?,1)').run(p.id, data, info)
    else if (
      db.prepare('UPDATE projects SET data=?,summary=?,revision=revision+1 WHERE id=?').run(data, info, p.id)
        .changes !== 1
    )
      throw Error('Missing project')
    for (const [stream] of cached) prune.run(p.id, stream, 0)
    for (const { stream, rows, before } of todo) {
      const old = new Map(before.map((b) => [b.block, b.digest]))
      for (let start = 0; start < rows.length; start += blockSize) {
        const block = start / blockSize,
          part = rows.slice(start, start + blockSize),
          raw = Buffer.from(JSON.stringify(part)),
          digest = hash(raw)
        if (old.get(block) !== digest)
          put.run(p.id, stream, block, part.length, digest, deflateRawSync(raw, { level: 3 }))
      }
      if (before.length > Math.ceil(rows.length / blockSize))
        prune.run(p.id, stream, Math.ceil(rows.length / blockSize))
    }
    return p
  }
  try {
    const prior = current()
    if (prior < schema) {
      const recovery = prior ? backup('before-v' + schema) : null
      transact(() => {
        if (current() === schema) return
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
        for (const { id } of db.prepare('SELECT id FROM projects').all()) {
          const p = JSON.parse(db.prepare('SELECT data FROM projects WHERE id=?').get(id).data)
          write(p)
          const check = read(id)
          for (const r of check.runs) void r.points
          for (const q of check.plots) void q.frozen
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
  const edit = (key, fn) =>
    transact(() => {
      const p = read(key)
      const result = fn(p)
      if (result?.then) throw Error('Async transaction')
      if (p.metrics.some((m) => m.formula)) {
        const order = plan(p.metrics)
        for (const r of p.runs) if (!lazy.get(r)?.()) derive(r, order)
      }
      p.updated = new Date().toISOString()
      write(p)
      return result
    }, true)
  const check = () => {
    const result = db.prepare('PRAGMA quick_check').get().quick_check
    if (result !== 'ok') throw Error('Catalog integrity check failed: ' + result)
    let series = 0,
      rows = 0
    for (const info of list()) {
      const p = read(info.id)
      for (const r of p.runs) {
        rows += r.points.length
        series++
      }
      for (const q of p.plots)
        if (q.frozen) {
          rows += q.frozen.length
          series++
        }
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
    list,
    workloads,
    read,
    edit,
    backup,
    check,
    insert: (p) => transact(() => write(p, true), true),
    seed: (make) =>
      transact(() => {
        if (!db.prepare('SELECT 1 FROM projects LIMIT 1').get()) write(make(), true)
      }, true),
  }
}
