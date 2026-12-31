import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { open } from '../core/catalog.mjs'
import { best, latest, metric, rank, totals } from '../core/analytics.mjs'

function legacy() {
  const attempt = (id, epochs) => ({
    id,
    experiment: 'Attempt ' + id,
    status: 'completed',
    dataset: 'Data v1',
    split: 'held out',
    preprocessing: 'v1',
    evaluation: 'top1',
    revision: 'v3',
    environment: { hardware: 'Example GPU' },
    config: { lr: 0.01, token: 'omit-this', prompt: 'omit-this', path: '/private/cwd' },
    command: 'omit-this',
    tags: ['sample'],
    files: [],
    checkpoints: [],
    observations: epochs.map(([epoch, value]) => ({
      id: id + '-' + epoch,
      metric: 'accuracy',
      value,
      epoch,
    })),
  })
  const a = attempt('R005', [[50, 93.6]])
  const b = attempt('R006', [
    [75, 94.8],
    [100, 94.5],
  ])
  b.parent = a.id
  b.checkpoints = b.observations.map((o) => ({
    id: (o.checkpoint = 'E' + o.epoch),
    epoch: o.epoch,
    files: ['F' + o.epoch],
    complete: true,
    resumable: true,
  }))
  b.files = ['F75', 'F100']
  b.observations.push({ metric: 'loss', epoch: 75, value: 0.17, checkpoint: 'E75' })
  const data = {
    type: 'line',
    runs: ['R006'],
    metrics: ['accuracy'],
    x: 'epoch',
    definitions: [{ key: 'accuracy', unit: '%', precision: 1 }],
    rows: b.observations.slice(0, 2).map((o) => ({ ...o, run: b.id, unit: '%' })),
  }
  return {
    id: 'transformer',
    name: 'Imported study',
    metric: 'accuracy',
    baseline: a.id,
    settings: { webhook: 'omit-this' },
    jobs: [{ command: 'omit-this', status: 'queued' }],
    roots: ['/private/cwd'],
    metrics: [...data.definitions, { key: 'loss', direction: 'min' }],
    files: b.files.map((id) => ({
      id,
      role: 'weights',
      size: 4000,
      path: '/private/cwd/' + id + '.pt',
      remote_verified: true,
      remoteId: 'omit-this',
      status: 'local',
    })),
    runs: [a, b, { id: 'private', private: true, brief: 'omit-this' }],
    notes: [
      {
        id: 'n1',
        subject: b.id,
        text: 'Peak at 75',
        evidence: [{ run_id: b.id, metric: 'accuracy', epoch: 75 }],
      },
      { id: 'n2', private: true, text: 'omit-this' },
    ],
    questions: [{ id: 'q', text: 'Does it generalize?' }],
    plots: [{ id: 'plot1', name: 'Fixed', frozen: true, data }],
  }
}
function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-import-'))
  const dbs = []
  t.after(() => {
    dbs.forEach((db) => db.close())
    fs.rmSync(home, { recursive: true, force: true })
  })
  const connect = () => {
    const db = open(home)
    dbs.push(db)
    return db
  }
  const file = path.join(home, 'catalog.sqlite')
  const json = path.join(home, 'revision.json')
  const write = (project) => fs.writeFileSync(json, JSON.stringify({ schema: 1, project, revision: 1 }))
  return { home, file, json, connect, write }
}
test('An unrelated SQLite database at either catalog path is left alone', (t) => {
  const { home, file, connect } = setup(t)
  function prepare(target, version) {
    const db = new DatabaseSync(target)
    db.exec(
      "CREATE TABLE inventory(id TEXT PRIMARY KEY); INSERT INTO inventory VALUES('keep'); PRAGMA user_version=" +
        version,
    )
    db.close()
    const original = fs.readFileSync(target)
    assert.throws(connect, /Unrecognized catalog/)
    assert.deepEqual(fs.readFileSync(target), original)
    assert.ok(!fs.existsSync(target + '-wal'))
    assert.ok(!fs.existsSync(path.join(home, 'backups')))
  }
  prepare(file, 0)
  fs.renameSync(file, file + '.old')
  createOriginal(file)
  prepare(path.join(home, 'epochatlas.sqlite'), 1)
})

function createOriginal(file) {
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE projects(id TEXT PRIMARY KEY,data TEXT NOT NULL);
    CREATE TABLE tasks(id TEXT PRIMARY KEY,project TEXT,data TEXT);
    CREATE TABLE audit(project TEXT,id TEXT,ts TEXT,actor TEXT,client TEXT,action TEXT,target TEXT,outcome TEXT,fields TEXT,result TEXT,PRIMARY KEY(project,id));
    CREATE TABLE migrations(version INTEGER PRIMARY KEY,applied TEXT);
    PRAGMA user_version=1`)
  db.prepare('INSERT INTO projects VALUES(?,?)').run('transformer', JSON.stringify(legacy()))
  db.close()
}
test('Detect both v1 schemas before writing and import a separate project without touching the original', async (t) => {
  const { home, file, connect } = setup(t)
  createOriginal(file)
  const bytes = fs.readFileSync(file)
  const db = connect(),
    ctx = db.context('transformer')
  assert.deepEqual(await ctx.dispatch('catalog.location'), {
    filename: path.join(home, 'epochatlas.sqlite'),
    legacy: file,
  })
  const before = ctx.read()
  const preview = await ctx.dispatch('catalog.previewImport')
  assert.deepEqual(preview.counts, { runs: 2, checkpoints: 2, observations: 4, files: 2, notes: 2, plots: 1 })
  assert.equal(db.list().length, 1)
  assert.notEqual(preview.target, before.id)
  await assert.rejects(ctx.dispatch('catalog.import', preview), /Preview/)
  const { id } = await ctx.dispatch('catalog.import', { ...preview, confirm: true })
  assert.deepEqual(ctx.read(), before)
  const other = connect().context(id)
  const p = other.read()
  assert.equal(p.runs[1].parent, 'R005')
  assert.equal(p.notes[1].evidence[0].value, 94.8)
  assert.equal(p.notes[0].kind, 'question')
  assert.equal(best(p.runs[1], metric(p)).id, 'E75')
  assert.equal(latest(p.runs[1]).id, 'E100')
  assert.equal(rank(p)[0].delta, 1.2)
  assert.equal(p.runs[1].files.length, 0)
  assert.equal(p.runs[1].checkpoints[0].files[0].name, 'F75.pt')
  assert.equal(p.runs[1].checkpoints[0].files[0].status, 'offline')
  assert.equal(p.runs[1].checkpoints[0].complete, false)
  assert.equal(totals(p.runs), 0)
  assert.equal(p.runs[1].points[0].sourceIds.accuracy, 'R006-75')
  assert.equal(p.runs[1].config.lr, 0.01)
  assert.doesNotMatch(JSON.stringify(p), /omit-this|private\/cwd/)
  assert.deepEqual(p.jobs, [])
  assert.deepEqual(p.roots, [])
  await assert.rejects(db.context(id, false).dispatch('context'), /Permission denied/)
  other.edit((q) => (q.runs[1].points.length = 0))
  assert.deepEqual(
    other.read().plots[0].frozen.map((d) => d.value),
    [94.8, 94.5],
  )
  assert.equal((await ctx.dispatch('catalog.previewImport')).existing, true)
  await assert.rejects(ctx.dispatch('catalog.import', { ...preview, confirm: true }), /already been imported/)
  assert.deepEqual(fs.readFileSync(file), bytes)
  fs.renameSync(file, file + '.moved')
  assert.equal(connect().context(id).read().name, 'Imported study')
})
test('Importing portable metadata needs a current review, human permission and unambiguous IDs', async (t) => {
  const { connect, json, write } = setup(t),
    db = connect(),
    agent = db.context('transformer', false),
    ctx = db.context('transformer')
  const raw = legacy()
  write(raw)
  const args = { file: json }
  for (const action of ['catalog.location', 'catalog.previewImport', 'catalog.import'])
    await assert.rejects(agent.dispatch(action, args), /Permission denied/)
  const preview = await ctx.dispatch('catalog.previewImport', args)
  raw.name = 'Edited after preview'
  write(raw)
  await assert.rejects(ctx.dispatch('catalog.import', { ...args, ...preview, confirm: true }), /changed/)
  raw.runs[0].parent = 'R006'
  write(raw)
  await assert.rejects(ctx.dispatch('catalog.previewImport', args), /Circular/)
  raw.runs[0].parent = null
  raw.runs.push(raw.runs[0])
  write(raw)
  await assert.rejects(ctx.dispatch('catalog.previewImport', args), /Duplicate/)
  assert.equal(db.list().length, 1)
})
test('A recovered running attempt is historical and mixed definitions cannot win a ranking', async (t) => {
  const { connect, json, write } = setup(t),
    db = connect(),
    ctx = db.context('transformer')
  const raw = legacy()
  raw.runs[1].observations[0].definition = 2
  raw.runs.push({ id: 'R007', status: 'running', observations: [], pid: 123 })
  write(raw)
  const preview = await ctx.dispatch('catalog.previewImport', { file: json })
  assert.ok(preview.warnings.some((line) => line.includes('Mixed metric')))
  const { id } = await ctx.dispatch('catalog.import', { file: json, ...preview, confirm: true })
  const p = db.context(id).read()
  assert.deepEqual(
    rank(p).map((d) => d.id),
    ['R005'],
  )
  assert.equal(p.runs[2].status, 'interrupted')
  assert.equal(p.runs[2].pendingBrief, true)
  assert.equal(p.runs[2].pid, undefined)
})
