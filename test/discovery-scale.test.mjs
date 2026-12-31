import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { open } from '../core/catalog.mjs'
import { startWatchers } from '../core/discovery.mjs'

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-log-'))
  const root = path.join(base, 'training')
  await fs.mkdir(root)
  const db = open(path.join(base, 'catalog'))
  t.after(async () => {
    db.close()
    await fs.rm(base, { recursive: true, force: true })
  })
  const ctx = db.context((await db.context('transformer').dispatch('create', { name: 'Logs' })).id)
  const write = async (name, data) => {
    const file = path.join(root, name)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, data)
    return file
  }
  async function preview(folder = root) {
    const token = await ctx.dispatch('scan.start', { root: folder })
    for (let i = 0; i < 1000; i++) {
      const result = await ctx.dispatch('scan.status', token)
      if (result.state === 'ready') return result
      assert.equal(result.state, 'scanning', result.error)
      await delay(10)
    }
    assert.fail('Scan timed out')
  }
  return { root, ctx, write, preview }
}

test('Merge imports a long CSV without exhausting the argument stack and keeps complete rows before a partial tail', async (t) => {
  const { ctx, write, preview } = await fixture(t)
  await write('R001/metrics.csv', 'step,loss\n0,1')
  const count = 150000
  await write('R002/metrics.csv', 'step,loss\n' + '1,0.4\n'.repeat(count) + '2,0.3\n3,"unfinished')
  const result = await preview()
  assert.ok(result.warnings.some((w) => w.includes('Unclosed CSV')))
  assert.equal(result.observations, count + 2)
  await ctx.dispatch('scan.import', { id: result.id, edits: { R002: { mergeInto: 'R001' } } })
  const { runs } = ctx.read()
  assert.equal(runs.length, 1)
  assert.equal(runs[0].points.length, count + 2)
  assert.equal(runs[0].points.at(-1).values.loss, 0.3)
})

test('A shared log retains independent checkpoint links and exact preview sizes over multiple blocks', async (t) => {
  const { root, ctx, write, preview } = await fixture(t)
  const file = await write('R001/metrics.csv', 'step,"loss, µ"\n' + '1,0.4\n'.repeat(1025))
  await write('R001/step-1.pt', 'first')
  await write('R002/step-1.pt', 'second')
  await fs.link(file, path.join(root, 'R002', 'metrics.csv'))
  const result = await preview()
  await ctx.dispatch('scan.import', { id: result.id })
  const { runs } = ctx.read()
  assert.equal(runs.length, 2)
  for (const run of runs) {
    assert.equal(run.points.length, 1025)
    assert.equal(run.points[0].source, path.join(root, run.id, 'metrics.csv'))
    assert.equal(run.points[0].checkpoint, run.checkpoints[0].id)
    assert.equal(run.points[0].values['loss, µ'], 0.4)
    assert.equal(
      result.runs.find((r) => r.id === run.id).catalogBytes,
      Buffer.byteLength(JSON.stringify(run)),
    )
  }
})

test('Idle watches skip re-reading unchanged logs and recheck modified files', async (t) => {
  const { ctx, write, preview } = await fixture(t)
  const file = await write('R001/metrics.csv', 'step,loss\n1,0.5\n')
  await ctx.dispatch('scan.import', { id: (await preview()).id, watch: true })
  const openFile = t.mock.method(fs, 'open')
  let ticks = 0
  let event
  const stop = startWatchers(
    {
      ...ctx,
      summary() {
        ticks++
        return ctx.summary()
      },
      read() {
        assert.fail('Monitoring does not need the full project history')
      },
      event(action, target, details) {
        event = { action, details }
      },
    },
    25,
  )
  try {
    for (let i = 0; i < 500 && ticks < 2 && !event; i++) await delay(10)
    assert.equal(event, undefined)
    assert.ok(ticks >= 2)
    assert.equal(openFile.mock.callCount(), 0)
    await fs.appendFile(file, '2,0.1\n')
    for (let i = 0; i < 500 && !event; i++) await delay(10)
    assert.equal(event?.action, 'scan.watch.import', event?.details?.message)
    assert.equal(ctx.read().runs[0].points.length, 2)
  } finally {
    stop()
  }
})

test('A watched formula conflict leaves that log intact and does not block other folders', async (t) => {
  const { ctx, root, write, preview } = await fixture(t)
  await ctx.dispatch('metric', { key: 'score', name: 'Score', formula: '1 - val_loss', direction: 'max' })
  const log = 'step,val_loss\n1,0.75\n'
  for (const id of ['R001', 'R002']) {
    await write(id + '/metrics.csv', log)
    await ctx.dispatch('scan.import', { id: (await preview(path.join(root, id))).id, watch: true })
  }
  await write('R001/metrics.csv', 'step,val_loss,score\n1,0.8,0.5\n')
  const file = await write('R002/metrics.csv', log)
  const modified = new Date(Date.now() - 20000)
  await fs.utimes(file, modified, modified)
  const events = []
  const stop = startWatchers(
    {
      ...ctx,
      event(action, target, details) {
        events.push({ action, target, details })
      },
    },
    10000,
  )
  try {
    for (let i = 0; i < 500 && events.length < 2; i++) await delay(10)
    assert.deepEqual(
      events.map((e) => e.action),
      ['scan.watch.error', 'scan.watch.import'],
    )
    assert.match(events[0].details.message, /Remap score/)
    const [first, second] = ctx.read().runs
    assert.equal(first.points[0].values.score, 0.25)
    assert.equal(second.files[0].status, 'local')
    assert.equal(second.points.length, 1)
    assert.equal((await ctx.dispatch('scan.reconcile')).changed, 0)
  } finally {
    stop()
  }
})
