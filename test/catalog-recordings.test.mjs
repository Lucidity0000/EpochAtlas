import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, constants } from 'node:sqlite'
import { test } from 'node:test'
import { deflateRawSync } from 'node:zlib'
import { open } from '../core/catalog.mjs'
import { example } from '../core/example.mjs'
import { connect as openStore } from '../core/store.mjs'
import { digest, processStamp } from '../core/recorder.mjs'
import { restoreProject } from '../web/src/project.mjs'

// Reproduce the on-disk schema used by previous Windows installers without
// requiring a checkout of an old build or writing to the operator's catalog.
function legacy(t, change = () => {}) {
  const home = mkdtempSync(join(tmpdir(), 'epochatlas upgrade Δ '))
  const file = join(home, 'catalog.sqlite')
  const db = new DatabaseSync(file)
  const handles = [db]
  t.after(() => {
    for (const handle of handles.reverse()) handle.close()
    rmSync(home, { recursive: true, force: true })
  })
  db.exec(`
    CREATE TABLE projects(id TEXT PRIMARY KEY,data TEXT NOT NULL,summary TEXT,revision INTEGER NOT NULL);
    CREATE TABLE audit(id TEXT PRIMARY KEY,project TEXT,data TEXT NOT NULL);
    CREATE TABLE preferences(id INTEGER PRIMARY KEY,data TEXT NOT NULL);
    CREATE TABLE migrations(version INTEGER PRIMARY KEY,created TEXT,backup TEXT);
    CREATE TABLE series(project TEXT NOT NULL REFERENCES projects(id),stream TEXT NOT NULL,block INTEGER NOT NULL,
      count INTEGER NOT NULL,digest TEXT NOT NULL,content BLOB NOT NULL,PRIMARY KEY(project,stream,block)) WITHOUT ROWID;
    PRAGMA user_version=2;
  `)
  const p = example()
  const r = p.runs[0]
  r.logs = 'loss ↘\rstep 1\n'
  r.telemetry = [{ time: r.created, host: 'local', cpu: 12 }]
  r.receipts = Array.from({ length: 2050 }, (_, i) => ({
    id: 'event-' + i,
    time: r.created,
    action: 'run.metric',
  }))
  Object.assign(p.runs[1], { logs: '', telemetry: [], receipts: [] })
  p.plots = [{ id: 'test', frozen: [{ value: 0.25 }] }, { id: 'empty', frozen: [] }, { id: 'live' }]
  change(p)
  const original = JSON.parse(JSON.stringify(p))
  db.prepare("INSERT INTO projects VALUES(?,'{}','{}',7)").run(p.id)
  const block = db.prepare('INSERT INTO series VALUES(?,?,?,?,?,?)')
  for (const [field, kind, items] of [
    ['points', 'run', p.runs],
    ['frozen', 'plot', p.plots],
  ]) {
    for (const item of items) {
      if (item.frozen) item.frozenSnapshot = true
      const rows = item[field] || []
      item[field + 'Length'] = rows.length
      if (rows.length) {
        const raw = JSON.stringify(rows)
        block.run(p.id, JSON.stringify([kind, item.id]), 0, rows.length, digest(raw), deflateRawSync(raw))
      }
      delete item[field]
    }
  }
  db.prepare('UPDATE projects SET data=? WHERE id=?').run(JSON.stringify(p), p.id)
  const connect = () => {
    const catalog = open(home)
    handles.push(catalog)
    return catalog.context(p.id)
  }
  const data = () => JSON.parse(db.prepare('SELECT data FROM projects').get().data)
  return { connect, db, data, original, handles, home }
}

test('Schema 2 upgrade backs up inline history, preserves exact receipts and protects against old writers', async (t) => {
  const { db, data, original, handles, connect } = legacy(t)
  const before = data()
  const measurements = db.prepare(
    'SELECT stream,digest FROM series WHERE stream LIKE \'["run",%\' ORDER BY stream',
  )
  const digests = measurements.all()
  const ctx = connect()
  const check = await ctx.dispatch('catalog.check')
  assert.equal(check.schema, 3)
  const backup = new DatabaseSync(check.migrations.at(-1).backup, { readOnly: true })
  handles.push(backup)
  assert.equal(backup.prepare('PRAGMA user_version').get().user_version, 2)
  assert.deepEqual(JSON.parse(backup.prepare('SELECT data FROM projects').get().data), before)
  assert.deepEqual(ctx.read(), original)
  assert.deepEqual(measurements.all(), digests)
  const after = data().runs[0]
  assert.equal(after.receiptsLength, 2050)
  assert.equal(after.telemetryLength, 1)
  assert.equal(after.logsLength, 1)
  for (const field of ['logs', 'telemetry', 'receipts']) {
    assert.ok(!Object.hasOwn(after, field))
    assert.ok(!Object.hasOwn(ctx.metadata().runs[0], field))
  }
  assert.throws(
    () => db.prepare("UPDATE projects SET data=?,summary='{}'").run(JSON.stringify(before)),
    /upgraded/,
  )
  const revision = ctx.list()[0].revision
  const other = connect()
  for (const eventId of ['event-0', 'event-1024', 'event-2049']) {
    const replay = await other.dispatch('run.metric', {
      run: 'R005',
      compact: true,
      eventId,
      values: { x: 1 },
    })
    assert.equal(replay.id, 'R004')
  }
  assert.equal(ctx.list()[0].revision, revision)
  assert.deepEqual(ctx.read(), original)
})

test('An interrupted upgrade keeps the older schema and inline records usable', (t) => {
  const { db, data, connect } = legacy(t)
  const before = data()
  db.exec("UPDATE series SET digest='invalid' WHERE block=0")
  assert.throws(connect, /integrity/)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2)
  assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='run_events'").get(), undefined)
  assert.deepEqual(data(), before)
})

test('A local recorder without a readable process stamp prevents the upgrade before any backup', (t) => {
  const { home, db, connect } = legacy(t, (p) => {
    p.runs[0].status = 'running'
    p.runs[0].recorder = { host: hostname(), pid: process.pid }
  })
  assert.throws(connect, /Finish active managed commands/)
  assert.equal(existsSync(join(home, 'backups')), false)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2)
})

test('Settings and registration can skip histories while returning detached, consistent snapshots', async (t) => {
  const { original, handles, connect } = legacy(t, (p) => {
    p.runs[0].manifest = { files: [{ path: 'train.py', size: 37 }] }
  })
  const ctx = connect()
  const store = openStore(ctx.home, (p) => ({ id: p.id, updated: p.updated }))
  handles.push(store.db)
  // SQLite authorizers are available on Node 24.10 and later.
  store.db.setAuthorizer?.((action, table, column) =>
    action === constants.SQLITE_READ &&
    ((table === 'series' && column === 'content') || (table === 'run_events' && column === 'data'))
      ? constants.SQLITE_DENY
      : constants.SQLITE_OK,
  )
  let leaked
  store.editMetadata(original.id, (p) => {
    leaked = p.runs[0]
    p.settings.notifications = false
  })
  store.db.setAuthorizer?.(null)
  for (const key of ['logs', 'telemetry', 'points', 'receipts'])
    assert.throws(() => leaked[key], /edit has ended/)
  assert.throws(() => leaked.manifest.files, /edit has ended/)
  const saved = ctx.editMetadata((p, previous) => ({
    run: previous('event-2049'),
    plot: p.plots[0],
  }))
  const other = connect()
  const newRun = { run: 'new', eventId: 'registration', compact: true }
  const created = await other.dispatch('run.register', newRun)
  assert.equal((await ctx.dispatch('run.register', newRun)).id, created.id)
  await other.dispatch('run.metric', { run: 'R004', compact: true, eventId: 'later', values: { loss: 2 } })
  assert.deepEqual(saved.run, original.runs[0])
  assert.deepEqual(saved.plot, original.plots[0])
  assert.equal(ctx.readRun('R004').receipts.at(-1).id, 'later')
  assert.equal(ctx.readRun('new').receipts.length, 1)
  assert.equal(store.check().result, 'ok')
})

test('A metadata edit cannot rewrite the expected length of a truncated measurement history', async (t) => {
  const { db, data, connect } = legacy(t)
  const ctx = connect()
  const before = data()
  db.prepare('DELETE FROM series WHERE stream=?').run(JSON.stringify(['run', 'R004']))
  await assert.rejects(ctx.dispatch('project.update', { name: 'New title' }), /Missing catalog measurements/)
  assert.deepEqual(data(), before)
})

test('Identical source lists share storage and desktop blocks without sharing edits or breaking history', async (t) => {
  const files = Array.from({ length: 1500 }, (_, i) => ({
    path: 'models/train Δ ' + i + '.py',
    size: 250,
    sha256: digest('content' + i),
  }))
  const { db, data, original, connect } = legacy(t, (p) => {
    for (const r of p.runs) {
      r.manifest = { files, seed: r.id }
      p.jobs.push({ id: 'job-' + r.id, run: r.id, status: r.status, manifest: { files } })
    }
  })
  const ctx = connect()
  const count = () => db.prepare(`SELECT count(*) AS n FROM series WHERE stream LIKE '["source",%'`).get().n
  assert.deepEqual(ctx.read(), original)
  assert.equal(count(), 1)
  assert.equal(data().jobs[0].manifest.files.sourceBlock, data().runs[1].manifest.files.sourceBlock)
  const prior = ctx.metadata({ sources: true })
  const options = { deferSources: true, deferFigures: true }
  const ui = (scope, cache = []) =>
    JSON.parse([...ctx.snapshot(cache, { ...options, ...scope }).json()].join(''))
  const queue = ui({ metadataOnly: true })
  assert.equal(queue.blocks, undefined)
  assert.equal(queue.project.jobs[0].manifest.fileCount, files.length)
  assert.equal(ctx.metadata().jobs[0].manifest.files, undefined)
  assert.deepEqual(ctx.sourceFiles(queue.project.jobs[0].manifest.filesDeferred), files)
  const scope = { onlyRun: 'R004' }
  const initial = ui(scope)
  assert.equal(Object.keys(initial.blocks).length, 2)
  const first = restoreProject(initial)
  assert.deepEqual(first.project.runs[0].manifest.files, files)
  assert.equal(first.project.runs[1].manifest.files, undefined)
  assert.equal(first.project.jobs[0].manifest.files, undefined)
  await ctx.dispatch('run.metric', { run: 'R004', compact: true, values: { val_loss: 1 } })
  const same = ui(scope, first.cache.keys())
  assert.equal(Object.keys(same.blocks).length, 1)
  const next = restoreProject(same, first)
  assert.equal(next.project.runs[0].manifest.files, first.project.runs[0].manifest.files)
  ctx.edit((p) => {
    p.jobs[0].manifest.files[0].path = 'new.py'
    assert.equal(p.runs[0].manifest.files[0].path, files[0].path)
  })
  assert.equal(count(), 2)
  const changed = ui({ metadataOnly: true })
  assert.equal(changed.blocks, undefined)
  const third = restoreProject(changed, next)
  assert.equal(third.cache.size, 0)
  assert.equal(ctx.sourceFiles(third.project.jobs[0].manifest.filesDeferred)[0].path, 'new.py')
  assert.deepEqual(ctx.sourceFiles(third.project.jobs[1].manifest.filesDeferred), files)
  assert.deepEqual(ctx.readRun('R004').manifest.files, files)
  ctx.edit((p) => {
    for (const r of p.runs) delete r.manifest
    p.jobs.length = 1
  })
  assert.equal(count(), 1)
  assert.deepEqual(prior.jobs[0].manifest.files, files)
  assert.equal((await ctx.dispatch('catalog.check')).result, 'ok')
  const key = data().jobs[0].manifest.files.sourceBlock
  db.prepare('UPDATE series SET digest=? WHERE digest=?').run('invalid', key)
  assert.throws(() => ctx.read(), /Missing catalog source list/)
  await assert.rejects(ctx.dispatch('catalog.check'), /integrity/)
})

test('Renaming a run in a full edit preserves unread measurements, diagnostics and retry IDs', async (t) => {
  const { connect, original } = legacy(t)
  const ctx = connect()
  ctx.edit((p) => {
    p.runs[0].id = 'renamed'
  })
  assert.deepEqual(ctx.readRun('renamed'), { ...original.runs[0], id: 'renamed' })
  assert.equal(ctx.receipt('event-2049').id, 'renamed')
  assert.equal((await ctx.dispatch('catalog.check')).result, 'ok')
})

test('A pinned run or project copy keeps its own revision of every deferred field', async (t) => {
  const { connect, original, handles } = legacy(t, (p) => {
    p.runs[0].manifest = { files: [{ path: 'train.py', sha256: digest('original') }] }
  })
  const ctx = connect()
  const prior = ctx.read()
  await ctx.dispatch('run.metric', {
    run: 'R004',
    eventId: 'later',
    compact: true,
    values: { val_loss: 0.5 },
    logs: 'added',
    telemetry: { cpu: 99 },
  })
  ctx.edit((p) => {
    p.runs[0].manifest.files[0].path = 'edited.py'
    p.plots[0].frozen.push({ value: 8 })
  })
  assert.ok(ctx.receipt('later'))
  ctx.edit((p) => {
    p.runs[0] = prior.runs[0]
    p.plots[0] = prior.plots[0]
  })
  assert.equal(ctx.receipt('later'), undefined)
  assert.deepEqual(ctx.readRun('R004'), original.runs[0])
  assert.deepEqual(ctx.read().plots, original.plots)
  const store = openStore(ctx.home, (p) => ({ id: p.id, updated: p.updated }))
  handles.push(store.db)
  const copy = store.read(original.id)
  copy.id = 'copy'
  store.insert(copy)
  assert.deepEqual(store.read('copy').runs, original.runs)
  assert.deepEqual(store.read('copy').plots, original.plots)
  assert.equal(store.check().result, 'ok')
})

test(
  'A running managed recorder prevents migration of its catalog',
  { skip: !processStamp(process.pid) },
  (t) => {
    const { db, connect } = legacy(t, (p) => {
      p.jobs.push({
        status: 'starting',
        recorder: {
          host: hostname(),
          pid: process.pid,
          processStamp: processStamp(process.pid),
        },
      })
    })
    assert.throws(connect, /Finish active managed commands/)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2)
  },
)

test('Changed diagnostics, rejected batches, corrections and run removal preserve exactly the right records', async (t) => {
  const { db, connect, original } = legacy(t)
  const ctx = connect()
  const writer = connect()
  const pinned = ctx.readRun('R004')
  const event = { run: 'R004', compact: true, eventId: 'retry-Δ' }
  await assert.rejects(
    writer.dispatch('run.metric', {
      ...event,
      observations: [
        { logs: 'rejected', telemetry: { cpu: 9 }, values: { val_loss: 2 } },
        { values: { val_loss: 'oops' } },
      ],
    }),
    /numbers/,
  )
  assert.deepEqual(ctx.read(), original)
  const row = { ...event, logs: 'next\n', telemetry: { cpu: 10 }, values: { val_loss: 'NaN' } }
  const reply = await writer.dispatch('run.metric', row)
  assert.deepEqual(await ctx.dispatch('run.metric', row), reply)
  await ctx.dispatch('correct', { run: 'R004', brief: 'Saved' })
  const latest = await ctx.dispatch('run.status', { run: 'R004' })
  assert.equal(latest.receipts.length, 2051)
  assert.equal(latest.receipts.at(-1).id, event.eventId)
  assert.equal(latest.logs, original.runs[0].logs + 'next\n')
  assert.equal(latest.telemetry.length, 2)
  const alert = ctx.metadata().alerts[0]
  assert.equal(alert.logs, latest.logs)
  assert.deepEqual(alert.telemetry, latest.telemetry)
  assert.deepEqual(pinned, original.runs[0])
  ctx.edit((p) => {
    p.runs[0].receipts.splice(1, 1)
    delete p.runs[0].logs
    p.runs[0].telemetry = []
  })
  assert.equal(ctx.receipt('event-1'), undefined)
  assert.equal(ctx.readRun('R004').logs, undefined)
  assert.deepEqual(ctx.readRun('R004').telemetry, [])
  ctx.edit((p) => p.runs.shift())
  assert.equal(db.prepare('SELECT count(*) AS n FROM run_events').get().n, 0)
  assert.equal((await ctx.dispatch('catalog.check')).result, 'ok')
})

test('Unrelated histories stay off the compact path, and integrity checks detect missing receipts or bad logs', async (t) => {
  const { db, connect } = legacy(t)
  const ctx = connect()
  const stream = JSON.stringify(['logs', 'R004'])
  const sha = db.prepare('SELECT digest FROM series WHERE stream=?').get(stream).digest
  const overwrite = db.prepare('UPDATE series SET digest=? WHERE stream=?')
  overwrite.run('invalid', stream)
  const event = { run: 'R005', compact: true, values: { val_loss: 0.1 }, eventId: 'other' }
  await ctx.dispatch('run.metric', event)
  assert.equal(ctx.readRun('R005').receipts.length, 1)
  const wire = JSON.parse([...ctx.snapshot([], { detailRun: null, metadataOnly: true }).json()].join(''))
  assert.ok(wire.project.runs[0].diagnosticsDeferred)
  assert.throws(() => ctx.readRun('R004').logs, /integrity/)
  await assert.rejects(ctx.dispatch('catalog.check'), /integrity/)
  overwrite.run(sha, stream)
  db.exec("DELETE FROM run_events WHERE run='R004' AND position=100")
  await assert.rejects(ctx.dispatch('catalog.check'), /receipt/)
  assert.throws(() => ctx.readRun('R004'), /receipt/)
})

test('Full and compact clients share exact event IDs, including escaped and unusual Unicode strings', async (t) => {
  const { connect } = legacy(t)
  const a = connect()
  const b = connect()
  const ids = ['a', 'a\u0000b', 'a\u0000c', '\ud800', '\ud801', 'üλ\\"🚀']
  for (const [step, eventId] of ids.entries()) {
    const event = { eventId, run: 'R005', values: { val_loss: step }, step }
    const first = await a.dispatch('run.metric', { ...event, compact: step % 2 === 0 })
    const version = a.list()[0].revision
    const again = await b.dispatch('run.metric', event)
    assert.equal(again.id, first.id)
    assert.equal(again.receipts.length, step + 1)
    assert.equal(again.points.at(-1).step, step)
    assert.equal(again.receipts.at(-1).id, eventId)
    assert.equal(a.list()[0].revision, version)
  }
  assert.equal((await a.dispatch('catalog.check')).result, 'ok')
})
