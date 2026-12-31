import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { open } from '../core/catalog.mjs'
import { compare, rank } from '../core/analytics.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'epochatlas-transfer-'))
  const destination = join(root, 'archive')
  const catalogs = []
  t.after(async () => {
    for (const db of catalogs) db.close()
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(destination)
  async function client(name) {
    const db = open(join(root, name))
    catalogs.push(db)
    const p = await db.context('transformer').dispatch('create', { name })
    const ctx = db.context(p.id)
    await ctx.dispatch('drive.connect', { destination })
    return ctx
  }
  const a = await client('source')
  const b = await client('replica')
  async function link() {
    const origin = a.read().id
    for (const ctx of [a, b]) {
      const { fingerprint } = await ctx.dispatch('drive.sync.preview', { origin })
      await ctx.dispatch('drive.sync.enable', { origin, fingerprint, confirm: true })
    }
  }
  async function record(run, checkpoints, dependencies = []) {
    await a.dispatch('run.register', { run, dependencies })
    for (const [i, checkpoint] of checkpoints.entries()) {
      const files = []
      for (const role of ['weights', 'state']) {
        const path = join(root, checkpoint + '-' + role + '.bin')
        await writeFile(path, checkpoint + role)
        files.push({ path, role })
      }
      await a.dispatch('run.checkpoint', { run, checkpoint, files, epoch: i + 1, resumable: true })
      await a.dispatch('run.metric', { run, checkpoint, epoch: i + 1, values: { val_accuracy: 86 + i } })
    }
    await a.dispatch('run.finalize', { run })
  }
  async function backup(checkpoints) {
    const selection = { include: 'full', checkpoints }
    const { fingerprint } = await a.dispatch('drive.preview', selection)
    const task = await a.dispatch('drive.backup', { ...selection, fingerprint, confirm: true })
    const result = await waitForTransfer(a, task)
    const archive = a.read().archives.find((row) => row.id === result.archive)
    assert.equal(archive.verified, true)
    return archive
  }
  return { root, a, b, link, record, backup }
}

async function waitForTransfer(ctx, task) {
  const end = Date.now() + 10000
  while (Date.now() < end) {
    const row = ctx.read().transfers.find((item) => item.id === task.id)
    if (!['queued', 'running'].includes(row.status)) {
      assert.equal(row.status, 'completed', row.error)
      return row
    }
    await sleep(20)
  }
  assert.fail('Timed out waiting for ' + task.id)
}

test('Full backup includes training state for selected ancestors even when visited as dependencies first', async (t) => {
  const { record, backup } = await fixture(t)
  await record('base', ['parent'])
  await record('derived', ['child'], ['parent'])
  const manifest = await backup(['parent', 'child'])
  const states = manifest.files.filter((f) => f.role === 'state').map((f) => f.checkpoint)
  assert.deepEqual(states.sort(), ['child', 'parent'])
})

test('Metadata sync preserves SDK metric keys containing slashes and their definitions', async (t) => {
  const { a, b, link } = await fixture(t)
  const run = 'training'
  const values = { 'val/loss': 0.23, accuracy: 88 }
  await a.dispatch('run.register', { run })
  await a.dispatch('run.metric', { run, values })
  await a.dispatch('run.finalize', { run })
  assert.deepEqual(a.read().runs[0].points[0].values, values)
  await link()
  const replica = b.read()
  assert.deepEqual(replica.runs[0].points[0].values, values)
  assert.ok(replica.metrics.some((m) => m.key === 'val/loss'))
})

test('Sync cannot silently replace an incoming score with a local calculated metric', async (t) => {
  const { a, b, link, record } = await fixture(t)
  await record('training', ['cp'])
  await a.dispatch('metric', { key: 'score', name: 'Score', formula: 'val_accuracy - 10' })
  await link()
  assert.equal(b.read().runs[0].points[0].values.score, 76)
  // Sending the original calculated values back with an unrelated edit is safe.
  await b.dispatch('project.update', { objective: 'Reviewed on replica' })
  await b.dispatch('drive.sync.now')
  await a.dispatch('drive.sync.now')
  assert.equal(a.read().objective, 'Reviewed on replica')
  const run = 'new-attempt'
  await b.dispatch('run.register', { run })
  await b.dispatch('run.metric', { run, values: { val_accuracy: 80, score: 99 } })
  await b.dispatch('run.finalize', { run })
  await b.dispatch('drive.sync.now')
  await assert.rejects(a.dispatch('drive.sync.now'), /score.*formula/i)
  assert.equal(a.read().runs.length, 1)
  assert.equal(b.read().runs.find((r) => r.id === run).points[0].values.score, 99)
})

test('Metadata sync keeps a test-split observation out of a validation ranking', async (t) => {
  const { a, b, link } = await fixture(t)
  for (const [run, split, accuracy] of [
    ['ref', 'validation', 90],
    ['challenger', 'test', 98],
  ]) {
    await a.dispatch('run.register', {
      run,
      dataset: 'corpus-v1',
      split: 'validation',
      preprocessing: 'v1',
      evaluation: 'v1',
    })
    await a.dispatch('run.metric', { run, split, values: { val_accuracy: accuracy } })
    await a.dispatch('run.finalize', { run })
  }
  await a.dispatch('project.update', { baseline: 'ref' })
  assert.equal(compare(a.read(), ['challenger'])[0].comparable, false)
  assert.equal(rank(a.read())[0].id, 'ref')
  await link()
  assert.deepEqual(
    rank(b.read()).map((r) => r.id),
    ['ref'],
  )
})

test('Restoring a full archive after a metadata-only sync refreshes readiness', async (t) => {
  const { root, a, b, record, link, backup } = await fixture(t)
  await record('training', ['cp'])
  await link()
  assert.equal(b.read().runs[0].checkpoints[0].complete, false)
  const archive = await backup(['cp'])
  await a.dispatch('drive.sync.now')
  await b.dispatch('drive.sync.now')
  const task = await b.dispatch('drive.restore', {
    archive: archive.id,
    destination: join(root, 'restored'),
    confirm: true,
  })
  await waitForTransfer(b, task)
  const cp = b.read().runs[0].checkpoints[0]
  assert.equal(cp.files.length, 2)
  assert.ok(cp.files.every((f) => f.status === 'local' && f.verified))
  assert.deepEqual(
    { complete: cp.complete, resumable: cp.resumable, missing: cp.missing },
    { complete: true, resumable: true, missing: [] },
  )
})

test('Merging two different checkpoint receipts for one run restores both sets of measurements', async (t) => {
  const { b, record, backup } = await fixture(t)
  await record('training', ['cp1', 'cp2'])
  for (const cp of ['cp1', 'cp2']) {
    const manifest = await backup([cp])
    const { fingerprint } = await b.dispatch('drive.recover.preview', { manifest })
    await b.dispatch('drive.recover', { manifest, fingerprint, confirm: true })
  }
  const run = b.read().runs[0]
  assert.deepEqual(run.checkpoints.map((cp) => cp.id).sort(), ['cp1', 'cp2'])
  assert.deepEqual(run.points.map((pt) => [pt.checkpoint, pt.values.val_accuracy]).sort(), [
    ['cp1', 86],
    ['cp2', 87],
  ])
})

test('Incremental sync preserves protocol checks, version history and metric names without sharing raw labels', async (t) => {
  const { a, b, link } = await fixture(t)
  const run = 'run1'
  await a.dispatch('run.register', {
    run,
    dataset: 'public-v1',
    split: 'val',
    preprocessing: 'v1',
    evaluation: 'v1',
  })
  await a.dispatch('run.metric', { run, epoch: 1, values: { 'val/loss': 0.4, val_accuracy: 85 } })
  await a.dispatch('plot.save', {
    runs: [run],
    metrics: ['val/loss'],
    name: 'Loss',
    kind: 'line',
    x: 'epoch',
  })
  await link()
  const values = { 'val/loss': 0.21, 'tokens/second': 'NaN', val_accuracy: 97 }
  await a.dispatch('run.metric', {
    run,
    epoch: 2,
    values,
    dataset: '/never-export-this/data',
    evaluation: 'never-export-this-evaluator',
  })
  await a.dispatch('run.finalize', { run })
  a.edit((p) => {
    const r = p.runs[0]
    r.metricVersions['val/loss'] = 3
    r.mixedMetrics = ['val/loss']
    r.points[0].stale = true
    r.points[1].versions = { 'val/loss': 3 }
  })
  const { report } = await a.dispatch('drive.sync.preview')
  assert.doesNotMatch(JSON.stringify(report), /never-export-this/)
  await a.dispatch('drive.sync.now')
  await b.dispatch('drive.sync.now')
  const replica = b.read()
  assert.deepEqual(replica.plots[0].metrics, ['val/loss'])
  const r = replica.runs[0]
  assert.deepEqual(r.points[1].values, values)
  assert.equal(r.points[1].versions['val/loss'], 3)
  assert.equal(r.points[0].stale, true)
  assert.deepEqual(r.mixedMetrics, ['val/loss'])
  const [comparison] = compare(replica, [run], run)
  assert.deepEqual(comparison.warnings, ['observation dataset mismatch', 'observation evaluation mismatch'])
  assert.equal(compare(replica, [run], run, 'val/loss')[0].comparable, false)
})

test('Overlapping receipts preserve anonymous repeats and allow reimport to repair a previously lost SDK value', async (t) => {
  const { a, b, record, backup } = await fixture(t)
  await record('training', ['cp1', 'cp2'])
  a.edit((p) => {
    const r = p.runs[0]
    r.points[0].values['val/loss'] = 0.51
    const repeat = { checkpoint: 'cp1', epoch: 1, values: { val_accuracy: 80 } }
    r.points.push(repeat, { ...repeat, split: 'test' })
    p.metrics.push({ key: 'val/loss', name: 'Loss', direction: 'min', version: 1 })
  })
  async function recover(manifest) {
    const { fingerprint } = await b.dispatch('drive.recover.preview', { manifest })
    await b.dispatch('drive.recover', { manifest, fingerprint, confirm: true })
  }
  const first = await backup(['cp1'])
  await recover(first)
  assert.equal(b.read().runs[0].points[0].values['val/loss'], 0.51)
  b.edit((p) => {
    const point = p.runs[0].points[0]
    delete point.values['val/loss']
    delete point.protocolMismatches
    p.metrics = p.metrics.filter((m) => m.key !== 'val/loss')
  })
  await recover(first)
  assert.equal(b.read().runs[0].points[0].values['val/loss'], 0.51)
  assert.ok(b.read().metrics.some((m) => m.key === 'val/loss'))
  await recover(await backup(['cp1', 'cp2']))
  const p = b.read()
  assert.equal(p.portable.revisions.length, 2)
  const points = p.runs[0].points
  assert.equal(points.length, 4)
  assert.deepEqual(
    points.filter((pt) => !pt.id).map((pt) => pt.protocolMismatches),
    [[], ['split']],
  )
})

test('Reverse receipt order retains the source order for last, windows and existing citations', async (t) => {
  const { a, b, record, backup } = await fixture(t)
  await record('training', ['cp1', 'cp2'])
  a.edit((p) => {
    p.metrics[0].aggregation = 'last'
    for (const point of p.runs[0].points) delete point.id
  })
  for (const cp of ['cp2', 'cp1']) {
    const manifest = await backup([cp])
    const { fingerprint } = await b.dispatch('drive.recover.preview', { manifest })
    await b.dispatch('drive.recover', { manifest, fingerprint, confirm: true })
    if (cp === 'cp2')
      b.edit((p) => {
        p.notes.push({
          id: 'link',
          subject: 'training',
          text: 'Second',
          evidence: [{ run_id: 'training', observationIndex: 0, metric: 'val_accuracy', value: 87 }],
        })
      })
  }
  const replica = b.read()
  assert.deepEqual(
    replica.runs[0].points.map((pt) => pt.checkpoint),
    ['cp1', 'cp2'],
  )
  assert.equal(replica.notes[0].evidence[0].observationIndex, 1)
  assert.equal(compare(replica, ['training'], 'training')[0].value, 87)
})

test('Merging receipts across a run correction cannot silently pool different validation protocols', async (t) => {
  const { a, b, record, backup } = await fixture(t)
  await record('training', ['cp1', 'cp2'])
  for (const [checkpoint, split] of [
    ['cp1', 'validation'],
    ['cp2', 'test'],
  ]) {
    await a.dispatch('correct', {
      run: 'training',
      dataset: 'v1',
      preprocessing: 'v1',
      evaluation: 'v1',
      split,
    })
    const manifest = await backup([checkpoint])
    const { fingerprint } = await b.dispatch('drive.recover.preview', { manifest })
    await b.dispatch('drive.recover', { manifest, fingerprint, confirm: true })
  }
  const [result] = compare(b.read(), ['training'], 'training')
  assert.equal(result.comparable, false)
  assert.ok(result.warnings.includes('observation split mismatch'))
})

test('Replaying a pre-RC3 receipt fills missing slash keys without duplicating anonymous rows', async (t) => {
  const { a, b, record, backup } = await fixture(t)
  await record('training', ['cp1', 'cp2'])
  a.edit((p) => {
    for (const pt of p.runs[0].points) delete pt.id
    p.runs[0].points[0].values['val/loss'] = 0.32
  })
  const manifest = await backup(['cp1', 'cp2'])
  const recover = async () => {
    const { fingerprint } = await b.dispatch('drive.recover.preview', { manifest })
    await b.dispatch('drive.recover', { manifest, fingerprint, confirm: true })
  }
  await recover()
  b.edit((p) => {
    for (const point of p.runs[0].points) {
      delete point.values['val/loss']
      delete point.protocolMismatches
      delete point.sourceIndex
    }
  })
  await recover()
  await recover()
  const { points } = b.read().runs[0]
  assert.equal(points.length, 2)
  assert.equal(points[0].values['val/loss'], 0.32)
})
