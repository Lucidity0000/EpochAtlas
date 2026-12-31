import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { open } from '../core/catalog.mjs'
import { getStore, putPart, readVerified } from '../core/archive-store.mjs'
import { identifyFile } from '../core/recorder.mjs'

// Exercise the public catalog actions against a fresh SQLite database and local archive.
async function fixture(t, extraMeasurement = false) {
  const temp = mkdtempSync(join(tmpdir(), 'epochatlas-review-'))
  const db = open(temp)
  t.after(() => {
    db.close()
    rmSync(temp, { recursive: true, force: true })
  })
  const destination = join(temp, 'archive')
  mkdirSync(destination)
  async function create(name) {
    const p = await db.context('transformer').dispatch('create', { name })
    const ctx = db.context(p.id)
    await ctx.dispatch('drive.connect', { destination })
    return ctx
  }
  const sourceCtx = await create('Source')
  const secondCtx = await create('Second')
  const source = sourceCtx.dispatch
  const second = secondCtx.dispatch

  async function record(run, checkpoint, epoch, dependencies = []) {
    const files = ['weights', 'state'].map((role) => {
      const path = join(temp, checkpoint + '-' + role + '.bin')
      writeFileSync(path, checkpoint + role)
      return { path, role }
    })
    await source('run.checkpoint', { run, checkpoint, epoch, files, dependencies, resumable: true })
    await source('run.metric', { run, checkpoint, epoch, values: { val_accuracy: 70 + epoch } })
    return files
  }

  async function backup(checkpoints, include = 'full', roles) {
    const request = { checkpoints, include, roles }
    const { fingerprint, missing } = await source('drive.preview', request)
    assert.deepEqual(missing, [])
    const { id } = await source('drive.backup', { ...request, fingerprint, confirm: true })
    for (let i = 0; i < 500; i++) {
      await delay(10)
      const p = await source('get')
      const tr = p.transfers.find((item) => item.id === id)
      if (['running', 'queued'].includes(tr.status)) continue
      assert.equal(tr.status, 'completed', tr.error)
      const archive = p.archives.find((a) => a.id === tr.archive)
      assert.ok(archive.verified)
      return archive
    }
    assert.fail('Local backup timed out')
  }

  await source('run.register', { run: 'R1' })
  const firstFiles = await record('R1', 'C1', 1)
  await record('R1', 'C2', 2)
  if (extraMeasurement)
    await source('run.metric', { run: 'R1', checkpoint: 'C2', epoch: 2, values: { val_accuracy: 50 } })
  await source('run.finalize', { run: 'R1' })
  return { source, second, record, firstFiles, backup, sourceCtx, secondCtx, temp }
}

test('Manual quarantine protects a checkpoint newly used by a running project', async (t) => {
  const { source, second, firstFiles, backup } = await fixture(t)
  await backup(['C1'])
  const request = { checkpoints: ['C1'] }
  const original = await source('storage.plan', request)
  assert.equal(original.items[0].eligible, true)

  await second('run.register', { run: 'R2' })
  await second('run.checkpoint', { run: 'R2', checkpoint: 'Shared', files: firstFiles })
  const plan = await source('storage.plan', request)
  assert.equal(plan.items[0].eligible, false)
  assert.ok(plan.items[0].protections.includes('Used by another project'))
  await assert.rejects(
    source('storage.offload', { ...request, fingerprint: original.fingerprint, confirm: true }),
    /Stale plan/,
  )
  assert.ok(firstFiles.every((f) => existsSync(f.path)))
})

test('Cleanup protects a parent needed by a later checkpoint in the same run', async (t) => {
  const { source, record, backup } = await fixture(t)
  await source('run.register', { run: 'R2' })
  const parent = await record('R2', 'Parent', 1)
  await record('R2', 'Child', 2, ['Parent'])
  await source('run.finalize', { run: 'R2' })
  await backup(['Parent'])
  const selection = { checkpoints: ['Parent'] }
  const plan = await source('storage.plan', selection)
  assert.equal(plan.items[0].eligible, false)
  assert.deepEqual(plan.items[0].consumers, ['R2'])
  assert.equal(plan.reclaimable, 0)
  await assert.rejects(
    source('storage.offload', { ...selection, fingerprint: plan.fingerprint, confirm: true }),
    /Protected/,
  )
  assert.ok(parent.every((f) => existsSync(f.path)))
})

test('Automatic backups cannot reintroduce excluded checkpoints through dependencies', async (t) => {
  const { source, record, temp } = await fixture(t)
  const run = 'PrivateTraining'
  const checkpoint = 'PrivateBase'
  const path = join(temp, 'base.bin')
  writeFileSync(path, 'base')
  await source('run.register', { run })
  await source('run.checkpoint', { run, path, checkpoint, epoch: 1 })
  await source('run.finalize', { run })
  await source('run.register', { run: 'Adapter', dependencies: [checkpoint] })
  await record('Adapter', 'Child', 2)
  await source('run.finalize', { run: 'Adapter' })
  for (const settings of [
    { include: 'full', select: 'latest', exclusions: [run] },
    { include: 'weights', select: 'latest', exclusions: [checkpoint] },
    { include: 'metadata', exclusions: [checkpoint] },
  ]) {
    const plan = await source('drive.policy.preview', { settings })
    assert.match(plan.missing.join(), /exclu/i)
    await assert.rejects(
      source('drive.policy.enable', { settings, ruleFingerprint: plan.ruleFingerprint, confirm: true }),
      /exclu/i,
    )
  }
  assert.equal((await source('get')).backupRule, undefined)
})

test('Undo after a branch points back to the original file identities and keeps the branch copy', async (t) => {
  const { source, backup, temp } = await fixture(t)
  await backup(['C1'])
  const files = async () => (await source('get')).runs[0].checkpoints[0].files
  const originals = await files()
  const selection = { checkpoints: ['C1'] }
  const { fingerprint } = await source('storage.plan', selection)
  const op = await source('storage.offload', { ...selection, fingerprint, confirm: true })
  const branch = await source('drive.branch', {
    checkpoint: 'C1',
    destination: join(temp, 'branch'),
    confirm: true,
  })
  assert.notEqual((await files())[0].identity, originals[0].identity)
  assert.equal((await source('storage.plan', selection)).items[0].eligible, false)
  await source('storage.undo', { id: op.id, confirm: true })
  const restored = await files()
  for (const [i, f] of restored.entries()) {
    assert.equal(f.path, originals[i].path)
    assert.equal(f.identity, originals[i].identity)
    assert.equal(f.restoredBy, undefined)
  }
  assert.ok(branch.files.every((f) => existsSync(f.path)))
  await source('storage.migrate.preview', { ...selection, destination: join(temp, 'moved') })
})

test('Branch uses a matching backup on the connected drive after switching destinations', async (t) => {
  const { source, backup, temp } = await fixture(t)
  await backup(['C1'])
  const destination = join(temp, 'other-archive')
  mkdirSync(destination)
  await source('drive.connect', { destination })
  const connected = await backup(['C1'])
  const branch = await source('drive.branch', {
    checkpoint: 'C1',
    destination: join(temp, 'branch'),
    confirm: true,
  })
  assert.ok(existsSync(branch.path))
  assert.equal((await source('get')).transfers.at(-1).archive, connected.id)
})

test('Quarantine rechecks other projects before each move and can undo partial progress', async (t) => {
  const { source, sourceCtx, secondCtx, firstFiles, backup } = await fixture(t)
  await backup(['C1'])
  const request = { checkpoints: ['C1'] }
  const { fingerprint } = await source('storage.plan', request)
  const edit = sourceCtx.edit
  // Introduce a queued job between the two moves, after archive validation.
  let queued = false
  t.mock.method(sourceCtx, 'edit', (fn) => {
    const result = edit(fn)
    if (!queued && sourceCtx.read().quarantine?.at(-1).files[0]?.status === 'quarantined') {
      queued = true
      secondCtx.edit((p) => p.jobs.push({ status: 'queued', inputs: [firstFiles[1]] }))
    }
    return result
  })
  await assert.rejects(
    source('storage.offload', { ...request, fingerprint, confirm: true }),
    /New protection/,
  )
  const [op] = (await source('get')).quarantine
  assert.equal(op.status, 'failed')
  assert.equal(op.files.length, 1)
  assert.equal(existsSync(firstFiles[0].path), false)
  assert.equal(existsSync(firstFiles[1].path), true)
  await source('storage.undo', { id: op.id, confirm: true })
  assert.ok(firstFiles.every((f) => existsSync(f.path)))
})

test('Full backup includes the state of an explicitly selected parent visited via its child', async (t) => {
  const { source, record, backup } = await fixture(t)
  await source('run.register', { run: 'R2', parent: 'R1', parentCheckpoint: 'C1', dependencies: ['C1'] })
  await record('R2', 'Child', 3)
  await source('run.finalize', { run: 'R2' })
  const archive = await backup(['Child', 'C1'])
  const archived = archive.files
    .filter((f) => f.role !== 'report')
    .map((f) => f.name)
    .sort()
  assert.deepEqual(archived, ['C1-state.bin', 'C1-weights.bin', 'Child-state.bin', 'Child-weights.bin'])
  const childOnly = await source('drive.preview', { checkpoints: ['Child'], include: 'full' })
  assert.deepEqual(childOnly.files.map((f) => f.name).sort(), [
    'C1-weights.bin',
    'Child-state.bin',
    'Child-weights.bin',
  ])
})

for (const parentFirst of [true, false]) {
  test(
    'Custom backup unions explicit state and required weights with ' +
      (parentFirst ? 'parent' : 'child') +
      ' first',
    async (t) => {
      const { source, record, backup } = await fixture(t)
      await source('run.register', { run: 'R2' })
      if (parentFirst) await record('R2', 'Parent', 1)
      await record('R2', 'Child', 2, ['Parent'])
      if (!parentFirst) await record('R2', 'Parent', 1)
      await source('run.finalize', { run: 'R2' })
      const archive = await backup(['Parent', 'Child'], 'custom', ['state'])
      assert.deepEqual(archive.dependencies, [{ checkpoint: 'Child', requires: 'Parent' }])
      assert.deepEqual(
        archive.files
          .filter((f) => f.role !== 'report')
          .map((f) => f.name)
          .sort(),
        ['Child-state.bin', 'Parent-state.bin', 'Parent-weights.bin'],
      )
    },
  )
}

for (const legacy of [false, true]) {
  const catalog = legacy ? 'a legacy archive in its original catalog' : 'an imported receipt'
  test('Selective restore includes shared config and tokenizer from ' + catalog, async (t) => {
    const { source, sourceCtx, second, record, backup, temp } = await fixture(t)
    async function sidecar(name, role) {
      const path = join(temp, name)
      writeFileSync(path, name)
      return identifyFile(path, role)
    }
    await source('run.register', { run: 'R2' })
    await record('R2', 'Other', 3)
    await source('run.finalize', { run: 'R2' })
    const config = await sidecar('config.json', 'config')
    const tokenizer = await sidecar('tokenizer.json', 'tokenizer')
    const earlyOnly = await sidecar('early.json', 'config')
    const unrelated = await sidecar('unrelated.json', 'tokenizer')
    sourceCtx.edit((p) => {
      const run = p.runs.find((r) => r.id === 'R1')
      run.files.push(config, tokenizer)
      run.checkpoints[0].files.push(earlyOnly)
      p.runs.find((r) => r.id === 'R2').files.push(unrelated)
    })
    const archive = await backup(['C1', 'C2', 'Other'])
    assert.equal(archive.files.filter((f) => f.runShared).length, 3)
    if (legacy) {
      // Simulate the v1 manifest layout with the original checksum and file
      // records in the catalog, but no explicit shared flag in the archive.
      const store = getStore(sourceCtx)
      const manifest = JSON.parse(await readVerified(store, archive.object))
      for (const f of manifest.files.filter((f) => f.runShared)) {
        delete f.runShared
        f.relative = [f.run, f.checkpoint, f.name].join('/')
      }
      const object = await putPart(store, Buffer.from(JSON.stringify(manifest)), 'json')
      sourceCtx.edit((p) => Object.assign(p.archives[0], { files: manifest.files, object }))
    } else {
      const manifest = { id: archive.id, object: archive.object }
      const { fingerprint } = await second('drive.recover.preview', { manifest })
      await second('drive.recover', { manifest, fingerprint, confirm: true })
    }
    const call = legacy ? source : second
    const destination = join(temp, 'later-only')
    const preview = await call('drive.restore.preview', {
      archive: archive.id,
      checkpoints: ['C2'],
      destination,
    })
    const names = (files) => files.map((f) => f.name).sort()
    const expected = ['C2-state.bin', 'C2-weights.bin', 'config.json', 'tokenizer.json']
    assert.deepEqual(names(preview.files), expected)
    assert.equal(
      preview.bytes,
      archive.files.filter((f) => expected.includes(f.name)).reduce((n, f) => n + f.size, 0),
    )
    const branch = await call('drive.branch', {
      checkpoint: 'C2',
      requireState: true,
      destination,
      confirm: true,
    })
    assert.deepEqual(names(branch.files), expected)
    for (const f of branch.files.filter((f) => f.name.endsWith('.json')))
      assert.equal(readFileSync(f.path, 'utf8'), f.name)
    if (!legacy) {
      const next = await second('drive.preview', { checkpoints: ['C2'], include: 'full' })
      assert.deepEqual(names(next.files), expected)
      assert.deepEqual(names(next.files.filter((f) => f.runShared)), ['config.json', 'tokenizer.json'])
    }
  })
}

test('Later receipts add observations and update availability for an existing checkpoint', async (t) => {
  const { second, secondCtx, backup, temp } = await fixture(t)
  async function recover({ id, object }) {
    const manifest = { id, object }
    const { fingerprint } = await second('drive.recover.preview', { manifest })
    await second('drive.recover', { manifest, fingerprint, confirm: true })
  }
  await recover(await backup(['C1'], 'metadata'))
  const full = await backup(['C1', 'C2'])
  await recover(full)
  assert.equal((await second('get')).runs[0].points.length, 2)
  // An older reader may have remembered the receipt without importing C2's score.
  secondCtx.edit((p) => {
    p.runs[0].points.pop()
  })
  await recover(full)
  await recover(full)
  assert.equal((await second('get')).portable.revisions.length, 2)
  const [run] = (await second('get')).runs
  const first = run.checkpoints.find((cp) => cp.id === 'C1')
  assert.deepEqual(
    first.files.map((f) => f.status),
    ['drive', 'drive'],
  )
  assert.deepEqual(
    {
      complete: first.complete,
      resumable: first.resumable,
      missing: first.missing,
      observations: run.points.map((q) => [q.checkpoint, q.values.val_accuracy]),
    },
    {
      complete: true,
      resumable: true,
      missing: [],
      observations: [
        ['C1', 71],
        ['C2', 72],
      ],
    },
  )
  const branch = await second('drive.branch', {
    checkpoint: 'C1',
    requireState: true,
    destination: join(temp, 'resumed'),
    confirm: true,
  })
  assert.ok(existsSync(branch.path))
  assert.equal(branch.files.find((f) => f.role === 'state')?.name, 'C1-state.bin')
})

test('Cleanup protects the checkpoint with the best mean when the primary metric uses mean', async (t) => {
  const { source, backup } = await fixture(t, true)
  await source('metric', { key: 'val_accuracy', aggregation: 'mean' })
  const rows = await source('compare', { checkpoints: ['C1', 'C2'] })
  assert.deepEqual(
    rows.map((r) => [r.id, r.value]),
    [
      ['C1', 71],
      ['C2', 61],
    ],
  )
  await backup(['C1'])
  const { items } = await source('storage.plan', { checkpoints: ['C1'] })
  assert.equal(items[0].eligible, false, 'The highest mean should be protected')
  assert.ok(items[0].protections.includes('Best val_accuracy'))
  for (const select of ['best', 'threshold']) {
    const settings = { select, include: 'weights', threshold: 70 }
    const { request } = await source('drive.policy.preview', { settings })
    assert.deepEqual(request.checkpoints, ['C1'])
  }
})

test('Cleanup and automatic backup both preserve ties under a minimizing metric', async (t) => {
  const { source, record } = await fixture(t)
  await source('run.register', { run: 'R3' })
  for (const [epoch, loss] of [
    [1, 1],
    [2, 1],
    [3, 2],
  ]) {
    const checkpoint = 'E' + epoch
    await record('R3', checkpoint, epoch)
    await source('run.metric', { run: 'R3', checkpoint, epoch, values: { val_loss: loss } })
  }
  await source('run.finalize', { run: 'R3' })
  await source('project.update', { metric: 'val_loss' })
  const { items } = await source('storage.plan')
  const winners = items.filter((item) => item.protections.includes('Best val_loss'))
  assert.deepEqual(winners.map((item) => item.checkpoint).sort(), ['E1', 'E2'])
  const settings = { select: 'best', include: 'weights' }
  assert.deepEqual((await source('drive.policy.preview', { settings })).request.checkpoints, ['E1', 'E2'])
})

test('A portable metadata receipt preserves a conflicting measurement split', async (t) => {
  const { source, second, secondCtx, backup } = await fixture(t)
  const run = 'R3'
  await source('run.register', {
    run,
    dataset: 'D',
    split: 'validation',
    preprocessing: 'v1',
    evaluation: 'accuracy',
  })
  await source('run.metric', { run, epoch: 1, values: { val_accuracy: 91 }, split: 'test' })
  await source('run.finalize', { run })
  const warnings = async (call) => (await call('compare', { runs: [run], baseline: run }))[0].warnings
  assert.ok((await warnings(source)).includes('observation split mismatch'))
  const { id, object } = await backup([], 'metadata')
  const manifest = { id, object }
  const { fingerprint } = await second('drive.recover.preview', { manifest })
  await second('drive.recover', { manifest, fingerprint, confirm: true })
  assert.deepEqual(await warnings(second), await warnings(source))
  // Before RC3, receipts kept the same ID but lost the point-level override.
  secondCtx.edit((p) => {
    const point = p.runs.find((r) => r.id === run).points[0]
    assert.ok(point.id)
    assert.deepEqual(point.protocolMismatches, ['split'])
    assert.equal(point.split, undefined)
    delete point.protocolMismatches
  })
  assert.ok(!(await warnings(second)).includes('observation split mismatch'))
  assert.ok((await warnings(second)).includes('observation protocol unknown'))
  const updated = await backup([], 'metadata')
  const preview = await second('drive.recover.preview', { manifest: updated })
  await second('drive.recover', { manifest: updated, fingerprint: preview.fingerprint, confirm: true })
  assert.deepEqual(await warnings(second), await warnings(source))
  assert.equal((await second('get')).runs.find((r) => r.id === run).points.length, 1)
})
