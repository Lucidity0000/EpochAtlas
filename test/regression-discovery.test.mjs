import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { open } from '../core/catalog.mjs'
import { compare, metric, score } from '../core/analytics.mjs'
import { parseFile, streamReader } from '../core/importFormats.mjs'

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-review-'))
  const root = path.join(dir, 'training')
  await fs.mkdir(root)
  const db = open(path.join(dir, 'db'))
  t.after(async () => {
    db.close()
    await fs.rm(dir, { recursive: true, force: true })
  })
  const create = async (name) => db.context((await db.context('transformer').dispatch('create', { name })).id)
  const target = await create('New project')
  async function preview(filename, content, options = {}) {
    if (content != null) await fs.writeFile(path.join(root, filename), content)
    const token = await target.dispatch('scan.start', { root, ...options })
    for (let i = 0; i < 500; i++) {
      const status = await target.dispatch('scan.status', token)
      if (status.state === 'ready') return status
      assert.equal(status.state, 'scanning', status.error)
      await delay(10)
    }
    assert.fail('Timed out waiting for scan preview')
  }
  async function scan(...args) {
    const { id } = await preview(...args)
    return target.dispatch('scan.import', { id })
  }
  async function roundTrip(source, run) {
    const exported = await source.dispatch('scan.export', { run })
    await scan('run.json', JSON.stringify(exported))
    return target.read()
  }
  return { dir, db, target, create, preview, scan, roundTrip }
}

test('A stale score from a legacy catalog stays excluded after exporting and scanning run.json', async (t) => {
  const { dir, db, target, roundTrip } = await fixture(t)
  const file = path.join(dir, 'legacy.json')
  const project = {
    name: 'Migrated',
    id: 'legacy',
    files: [],
    metrics: [{ key: 'val_accuracy', direction: 'max' }],
    runs: [
      {
        id: 'R1',
        status: 'completed',
        observations: [
          { metric: 'val_accuracy', epoch: 1, value: 90 },
          { metric: 'val_accuracy', epoch: 2, value: 99, stale: true },
        ],
      },
    ],
  }
  await fs.writeFile(file, JSON.stringify({ schema: 1, revision: 1, project }))
  const preview = await target.dispatch('catalog.previewImport', { file })
  const result = await target.dispatch('catalog.import', { file, ...preview, confirm: true })
  const source = db.context(result.id)
  const before = source.read()
  assert.equal(score(before.runs[0], metric(before)), 90)
  const after = await roundTrip(source, 'R1')
  assert.equal(score(after.runs[0], metric(after)), 90)
})

test('A test observation in a validation run stays ineligible after a JSON round trip', async (t) => {
  const { create, roundTrip } = await fixture(t)
  const source = await create('SDK source')
  const run = 'R1'
  await source.dispatch('run.register', {
    run,
    dataset: 'D',
    split: 'validation',
    evaluation: 'accuracy',
    preprocessing: 'v1',
  })
  await source.dispatch('run.metric', { run, epoch: 1, values: { val_accuracy: 91 }, split: 'test' })
  await source.dispatch('run.finalize', { run })
  const warnings = (p) => compare(p, [run], run)[0].warnings
  assert.ok(warnings(source.read()).includes('observation split mismatch'))
  const after = await roundTrip(source, run)
  assert.deepEqual(warnings(after), warnings(source.read()))
})

test('Portable protocol checks survive a subsequent JSON scan without exporting private labels', async (t) => {
  const { scan, target } = await fixture(t)
  await scan(
    'run.json',
    JSON.stringify({
      schema: 1,
      run_id: 'R2',
      source: 'Portable catalog',
      dataset: 'D',
      split: 'validation',
      preprocessing: 'p1',
      evaluation: 'E',
      metricVersions: { val_accuracy: 2 },
      mixedMetrics: ['val_loss'],
      points: [
        { id: 'pt1', epoch: 1, values: { val_accuracy: 70 }, protocolMismatches: ['split'] },
        { id: 'pt2', epoch: 2, values: { val_accuracy: 72 }, protocolMismatches: [] },
      ],
    }),
  )
  const [run] = target.read().runs
  assert.deepEqual(
    run.points.map((q) => q.protocolMismatches),
    [['split'], []],
  )
  assert.deepEqual(run.metricVersions, { val_accuracy: 2 })
  assert.deepEqual(run.mixedMetrics, ['val_loss'])
  const exported = await target.dispatch('scan.export', { run: run.id })
  assert.deepEqual(
    exported.points.map((q) => q.protocolMismatches),
    [['split'], []],
  )
  assert.ok(compare(target.read(), [run.id], run.id)[0].warnings.includes('observation split mismatch'))
})

test('Folder import must not silently replace a raw CSV score with an existing formula', async (t) => {
  const { target, preview, scan } = await fixture(t)
  const csv = 'epoch,val_accuracy,val_loss,score\n1,90,0.5,77\n'
  const before = await preview('metrics.csv', csv)
  assert.deepEqual(before.runs[0].formulaConflicts, [])
  await target.dispatch('metric', {
    name: 'Score',
    key: 'score',
    direction: 'max',
    formula: 'val_accuracy - 10 * val_loss',
  })
  const after = await preview('metrics.csv')
  assert.deepEqual(after.runs[0].formulaConflicts, ['score'])
  for (const { id } of [before, after]) {
    await assert.rejects(target.dispatch('scan.import', { id }), /Remap score/)
    assert.equal(target.read().runs.length, 0)
    await target.dispatch('scan.control', { id, command: 'cancel' })
  }
  await scan('metrics.csv', csv, { mapping: { score: 'logged_score' } })
  const values = target.read().runs[0].points[0].values
  assert.equal(values.logged_score, 77)
  assert.equal(values.score, 85)
})

test('Buffered and streaming readers preserve structured evidence and exclude private fields', () => {
  const point = {
    id: 'obs-1',
    epoch: 1,
    stale: true,
    split: 'test',
    dataset: 42,
    evaluation: 'acc',
    versions: { accuracy: 2 },
    values: { accuracy: 70 },
  }
  const bytes = Buffer.from(
    JSON.stringify({
      schema: 1,
      run_id: 'A',
      points: [
        { ...point, batches: [{ sample: 'private' }] },
        { ...point, id: 'obs-2', split: '/private/path' },
      ],
    }),
  )
  const reader = streamReader('run.json')
  for (let i = 0; i < bytes.length; i += 17) reader.write(bytes.subarray(i, i + 17))
  for (const result of [reader.finish(), parseFile({ name: 'run.json', path: 'run.json' }, bytes)]) {
    assert.deepEqual(result.points, [point, { ...point, id: 'obs-2', split: '[withheld]' }])
  }
})
