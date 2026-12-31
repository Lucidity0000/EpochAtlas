import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { open } from '../core/catalog.mjs'
import { restoreProject } from '../web/src/project.mjs'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'epochatlas-series-'))
  const a = open(home)
  const b = open(home)
  const db = new DatabaseSync(join(home, 'catalog.sqlite'))
  t.after(() => {
    db.close()
    b.close()
    a.close()
    rmSync(home, { recursive: true, force: true })
  })
  const ctx = a.context('transformer')
  const writer = b.context('transformer')
  writer.edit((p) => {
    p.runs[0].points = Array.from({ length: 4095 }, (_, step) => ({
      step,
      values: { val_loss: step, 'μ loss': step / 10 },
    }))
    p.plots = [{ id: 'empty', frozen: [] }, { id: 'live' }, { id: 'f', frozen: [{ value: 3 }] }]
  })
  return { ctx, writer, db }
}

const readWire = (snapshot) => JSON.parse([...snapshot.json()].join(''))

test('Desktop refresh streams one consistent revision and reuses unchanged blocks including frozen data', async (t) => {
  const { ctx, writer } = fixture(t)
  const initial = ctx.snapshot([])
  const expected = JSON.parse(JSON.stringify(ctx.read()))
  await writer.dispatch('run.heartbeat', { run: 'R004', compact: true, eventId: 'first', logs: 'Ready' })
  const first = restoreProject(readWire(initial))
  assert.deepEqual(first.project, expected)
  assert.ok(first.discovered.has('μ loss'))
  const next = readWire(ctx.snapshot([...first.cache.keys()]))
  assert.ok(next.revision > first.revision)
  assert.deepEqual(next.blocks, {})
  const second = restoreProject(next, first)
  assert.equal(second.project.runs[0].points, first.project.runs[0].points)
  assert.equal(second.project.runs[0].logs, 'Ready')
  assert.equal(second.project.runs[0].receipts, undefined)
  assert.equal(ctx.read().runs[0].receipts[0].id, 'first')

  await writer.dispatch('run.metric', { run: 'R004', compact: true, step: 4095, values: { gain: 9 } })
  const delta = readWire(ctx.snapshot([...second.cache.keys()]))
  assert.equal(Object.keys(delta.blocks).length, 1)
  assert.throws(() => restoreProject({ ...structuredClone(delta), blocks: {} }, second), /Missing/)
  const third = restoreProject(delta, second)
  assert.ok(third.discovered.has('gain'))
  assert.equal(third.project.runs[0].points[0], first.project.runs[0].points[0])
  assert.equal(first.project.runs[0].points.length, 4095)
  assert.equal(third.project.runs[0].points.at(-1).values.gain, 9)
  assert.equal(third.project.plots[2].frozen, first.project.plots[2].frozen)
  assert.equal(third.cache.size, first.cache.size)

  writer.edit((p) => {
    p.runs[0].points = []
    p.plots.pop()
  })
  const last = restoreProject(readWire(ctx.snapshot([...third.cache.keys()])), third)
  assert.deepEqual(last.project.runs[0].points, [])
  assert.deepEqual(last.project.plots, [{ id: 'empty', frozen: [] }, { id: 'live' }])
  assert.ok(!last.discovered.has('gain'))
  assert.ok(last.cache.size < third.cache.size)
})

test('Compact writes cross block boundaries with derived values and leave previous history unchanged', async (t) => {
  const { ctx, writer, db } = fixture(t)
  await writer.dispatch('metric', { key: 'twice', formula: 'val_loss * 2', name: 'Twice' })
  const original = ctx.read()
  const id = original.runs[0].id
  const stream = JSON.stringify(['run', id])
  const digests = () => db.prepare('SELECT digest FROM series WHERE stream=? ORDER BY block').all(stream)
  const before = digests()
  assert.equal(before.length, 4)
  const record = (via, step) =>
    via.dispatch('run.metric', { run: id, compact: true, step, values: { val_loss: step } })
  await record(ctx, 4095)
  await record(writer, 4096)
  await record(ctx, 4097)
  assert.equal(original.runs[0].points.length, 4095)
  const saved = writer.read()
  assert.deepEqual(saved.runs[0].points.slice(0, 4095), original.runs[0].points)
  assert.deepEqual(
    saved.runs[0].points.slice(-3).map((pt) => pt.values.twice),
    [8190, 8192, 8194],
  )
  assert.deepEqual(saved.plots, original.plots)
  assert.deepEqual(saved.runs.slice(1), original.runs.slice(1))
  const after = digests()
  assert.equal(after.length, 5)
  assert.deepEqual(after.slice(0, 3), before.slice(0, 3))
  assert.equal((await ctx.dispatch('catalog.check')).result, 'ok')
  db.prepare('UPDATE series SET digest=? WHERE stream=? AND block=4').run('corrupt', stream)
  const revision = ctx.list()[0].revision
  await assert.rejects(record(writer, 4098), /integrity/)
  assert.equal(ctx.list()[0].revision, revision)
  assert.throws(() => readWire(ctx.snapshot([])), /integrity/)
})

test('Compact retries leave revision unchanged and missing earlier blocks stop new appends', async (t) => {
  const { ctx, writer, db } = fixture(t)
  const event = { run: 'R004', compact: true, eventId: 'event', values: { val_loss: 0.01 } }
  const result = await ctx.dispatch('run.metric', event)
  const revision = ctx.list()[0].revision
  assert.deepEqual(await writer.dispatch('run.metric', event), result)
  assert.equal(ctx.list()[0].revision, revision)
  db.prepare('DELETE FROM series WHERE stream=? AND block=0').run(JSON.stringify(['run', 'R004']))
  await assert.rejects(writer.dispatch('run.metric', { ...event, eventId: 'next' }), /Missing catalog/)
  assert.equal(ctx.list()[0].revision, revision)
})

test('Idle project hints follow external changes and fall back safely on earlier schema-2 summaries', async (t) => {
  const { ctx, writer, db } = fixture(t)
  assert.equal(ctx.executionPending(), false)
  assert.equal(ctx.summary().watching, false)
  assert.equal(ctx.summary().archivePending, false)
  db.prepare("UPDATE projects SET summary='{}' WHERE id=?").run(ctx.projectId)
  assert.equal(ctx.executionPending(), true)
  await writer.dispatch('run.register', { run: 'new' })
  assert.equal(ctx.executionPending(), true)
  await writer.dispatch('run.finalize', { run: 'new', compact: true })
  assert.equal(ctx.executionPending(), false)
  writer.edit((p) => {
    p.roots = [{ watch: true }]
    p.backupRule = { status: 'enabled' }
    p.jobs = [{ batchId: 'approved', status: 'queued' }]
  })
  assert.equal(ctx.executionPending(), true)
  assert.equal(ctx.summary().watching, true)
  assert.equal(ctx.summary().archivePending, true)
})

test(
  'Server starts monitoring projects created later by another client',
  {
    skip: !process.env.MLM_LOOPBACK_TESTS,
  },
  async (t) => {
    const { serve } = await import('../server.mjs')
    const { ctx, writer } = fixture(t)
    // Drive the server poll directly without waiting for a real ten-second interval.
    const schedule = t.mock.method(globalThis, 'setInterval')
    const server = await serve({ home: ctx.home })
    const poll = schedule.mock.calls.find(({ arguments: args }) => args[1] === 10000).arguments[0]
    const other = open(ctx.home)
    try {
      const { id } = await writer.dispatch('create', { name: 'Later' })
      const local = other.context(id)
      await local.dispatch('run.register', { run: 'external' })
      local.edit((p) => {
        p.runs[0].heartbeat = '2000-01-01T00:00:00Z'
      })
      assert.equal(server.busy(), true)
      await poll()
      assert.equal(local.metadata().alerts[0].type, 'stalled')
      const started = schedule.mock.callCount()
      await poll()
      assert.equal(schedule.mock.callCount(), started)
      await local.dispatch('run.finalize', { run: 'external', compact: true })
      assert.equal(server.busy(), false)
    } finally {
      server.close()
      other.close()
    }
  },
)
