import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { open } from '../core/catalog.mjs'
import { allFiles } from '../core/discoveryCatalog.mjs'
import { aliasesFor } from '../core/scanWalker.mjs'
import { startWatchers } from '../core/discovery.mjs'

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'mlm-scan-'))
  const root = path.join(base, 'training')
  await fs.mkdir(root)
  const db = open(path.join(base, 'catalog'))
  t.after(async () => {
    db.close()
    await fs.rm(base, { recursive: true, force: true })
  })
  const project = await db.context('transformer').dispatch('create', { name: 'Imported' })
  const ctx = db.context(project.id)
  async function write(file, content) {
    const full = path.join(root, file)
    await fs.mkdir(path.dirname(full), { recursive: true })
    await fs.writeFile(
      full,
      typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content),
    )
    return full
  }
  const call = ctx.dispatch
  async function status(id) {
    for (let i = 0; i < 400; i++) {
      const preview = await call('scan.status', { id })
      if (preview.state === 'ready') return preview
      assert.equal(preview.state, 'scanning', preview.error)
      await delay(10)
    }
    assert.fail('Timed out waiting for discovery')
  }
  const preview = async (options) => status((await call('scan.start', { root, ...options })).id)
  const scan = async (options, pick) => call('scan.import', { id: (await preview(options)).id, ...pick })
  return { base, root, ctx, read: ctx.read, call, write, status, preview, scan }
}

test('A01 · previews are read-only, hard links share identity and a copied file remains distinct', async (t) => {
  const { write, root, call, read, preview, scan } = await fixture(t)
  const model = await write('R004/epoch-10.pt', 'opaque weights')
  await fs.link(model, path.join(root, 'R004', 'latest.pt'))
  await fs.copyFile(model, path.join(root, 'R004', 'independent.pt'))
  await fs.symlink(root, path.join(root, 'R004', 'loop'), 'junction')
  await write('R004/discard/other.pt', 'excluded')
  await write('R004/.env', 'TOKEN=hidden')
  await write('R004/another.pt.tmp', 'staging part')
  await write('R004/train.py', 'raise RuntimeError("Never run me")')
  const before = await fs.stat(model)
  const opts = { exclusions: ['discard'] }
  const p = await preview(opts)
  assert.equal(p.runs.length, 1)
  assert.equal(p.runs[0].checkpoints, 2)
  assert.equal(p.runs[0].files, 3)
  assert.equal(p.duplicates.length, 1)
  assert.equal(p.duplicates[0].paths.length, 2)
  assert.equal(read().runs.length, 0)
  await call('scan.import', { id: p.id })
  const first = read().runs[0]
  const physical = first.checkpoints.flatMap((c) => c.files)
  assert.notEqual(physical[0].identity, physical[1].identity)
  assert.ok(physical.some((f) => f.aliases.includes(path.join(root, 'R004', 'latest.pt'))))
  await scan(opts)
  const after = read()
  assert.equal(after.runs.length, 1)
  assert.deepEqual(after.runs[0].checkpoints, first.checkpoints)
  assert.equal((await fs.stat(model)).mtimeMs, before.mtimeMs)
  assert.equal(await fs.readFile(model, 'utf8'), 'opaque weights')
})
test('Windows, WSL, custom mounts and UNC retain native spellings', () => {
  assert.deepEqual(aliasesFor('D:\\ML\\run6\\best.pt'), ['/mnt/d/ML/run6/best.pt'])
  assert.deepEqual(aliasesFor('/mnt/d/ML/run6/best.pt'), ['D:\\ML\\run6\\best.pt'])
  assert.deepEqual(aliasesFor('/drives/d/ML', [{ drive: 'D', dir: '/drives/d' }]), ['D:\\ML'])
  assert.deepEqual(aliasesFor('/home/train', [], 'Ubuntu'), ['\\\\wsl.localhost\\Ubuntu\\home\\train'])
  assert.deepEqual(aliasesFor('\\\\wsl$\\Ubuntu\\home\\train'), ['/home/train'])
})
test('A02 · inferred parent corrections survive, unknowns stay absent and moved files retain IDs', async (t) => {
  const { write, root, read, call, scan } = await fixture(t)
  await write('R004/manifest.json', { id: 'R004' })
  await write('R005/run.json', { run_id: 'R005' })
  await write('R006/run.json', { parent: 'R004', command: 'train --token hidden' })
  const model = await write('R006/epoch-75.pt', 'checkpoint')
  await write('R006/metrics.csv', 'epoch,accuracy\n75,94.8\n75,94.7')
  await scan()
  const first = read().runs.find((r) => r.id === 'R006')
  assert.equal(first.config, undefined)
  assert.equal(first.parent, 'R004')
  assert.equal(first.points.length, 2)
  assert.equal(first.command.includes('hidden'), false)
  await call('correct', { run: 'R006', parent: 'R005', brief: 'Human correction' })
  await call('correct', { run: 'R006', checkpoint: first.checkpoints[0].id, starred: true })
  const next = path.join(root, 'R006', 'step-750.pt')
  await fs.rename(model, next)
  await scan()
  const second = read().runs.find((r) => r.id === 'R006')
  assert.equal(second.config, undefined)
  assert.equal(second.parent, 'R005')
  assert.equal(second.corrections[0].previous.parent, 'R004')
  assert.equal(second.provenance.parent.value, 'R004')
  assert.equal(second.brief, 'Human correction')
  assert.equal(second.checkpoints.length, 1)
  assert.equal(second.checkpoints[0].id, first.checkpoints[0].id)
  assert.equal(second.checkpoints[0].files[0].path, next)
  assert.equal(second.checkpoints[0].starred, true)
  assert.equal(second.points.length, 2)
})
function tensorFile() {
  const header = Buffer.from(JSON.stringify({ bias: { dtype: 'F32', shape: [1], data_offsets: [0, 4] } }))
  const length = Buffer.alloc(8)
  length.writeBigUInt64LE(BigInt(header.length))
  return Buffer.concat([length, header, Buffer.alloc(4)])
}
test('A06 · shard group integrity, weight-only evidence and no nearest-step attribution', async (t) => {
  const { write, read, scan } = await fixture(t)
  await write('R010/checkpoint-10/model.safetensors', tensorFile())
  await write('R010/checkpoint-20/model-00001-of-00002.safetensors', tensorFile())
  await write('R010/checkpoint-20/model.safetensors.index.json', {
    weight_map: { a: 'model-00001-of-00002.safetensors', b: 'model-00002-of-00002.safetensors' },
  })
  await write('R010/checkpoint-20/optimizer.pt', 'binary')
  await write('R010/trainer_state.json', {
    log_history: [
      { step: 10, eval_loss: 0.1 },
      { step: 19, eval_loss: 0 },
    ],
  })
  await write('R011/model-00002-of-00003.bin', 'middle')
  await scan()
  const [trainer, other] = read().runs
  assert.equal(trainer.checkpoints.length, 2)
  const [weights, partial] = trainer.checkpoints
  assert.equal(weights.step, 10)
  assert.equal(weights.complete, true)
  assert.equal(weights.resumable, false)
  assert.equal(weights.files[0].tensors[0].name, 'bias')
  assert.equal(partial.complete, false)
  assert.equal(partial.resumable, false)
  assert.deepEqual(partial.missing, ['model-00002-of-00002.safetensors'])
  assert.equal(trainer.points[0].checkpoint, weights.id)
  assert.equal(trainer.points[1].checkpoint, undefined)
  assert.equal(other.checkpoints[0].missing.length, 2)
})
test('A07 · adapter dependencies resolve and offline/remounted storage differs from missing', async (t) => {
  const { write, base, root, read, call, scan } = await fixture(t)
  const model = await write('base/model.bin', 'base weights')
  for (const name of ['adapter1', 'adapter2']) {
    await write(name + '/adapter_config.json', { base_model_name_or_path: '../base' })
    await write(name + '/adapter_model.bin', 'adapter')
  }
  await scan()
  const [a, b, c] = read().runs
  assert.deepEqual(a.dependencies, [c.checkpoints[0].id])
  assert.deepEqual(b.checkpoints[0].dependencies, a.dependencies)
  const offline = path.join(base, 'detached')
  await fs.rename(root, offline)
  assert.equal((await call('scan.reconcile')).offline, 5)
  assert.equal(read().roots[0].status, 'offline')
  await fs.rename(offline, root)
  await fs.unlink(model)
  const result = await call('scan.reconcile')
  assert.equal(result.offline, 0)
  assert.equal(result.missing, 1)
  assert.equal(read().runs[2].checkpoints[0].files[0].status, 'missing')
})
test('Mapped CSV, YAML, JSONL, trainer metadata and tracker layouts are read safely', async (t) => {
  const { write, read, scan, preview } = await fixture(t)
  await write('train/config.yaml', 'dropout: 0.25\nseed: 42\napi_key: secret-value\n')
  await write('train/metrics.csv', '"iteration","loss, val"\n12,0.5\n13,NaN')
  await write('train/history.jsonl', '{"epoch":1,"val_loss":0.1}\n{unfinished')
  await write('train/args.yaml', '!!python/object/apply:os.system ["never-execute"]')
  await write('train/run.json', { status: 'completed' })
  await write('mlflow/meta.yaml', 'run_id: m-1\nstatus: 3\n')
  await write('mlflow/metrics/loss', '123 0.7 3\n124 0.1 4')
  await write('mlflow/params/optimizer', 'SGD')
  await write('wandb/files/config.yaml', 'lr:\n  value: 0.1\n')
  await write('wandb/files/wandb-summary.json', { accuracy: 87.2 })
  await write('custom/data.table', 'episode|key,y\n1,15')
  const opts = {
    mapping: { 'loss, val': 'val_loss', iteration: 'step' },
    rules: [{ name: 'data.table', format: 'csv', mapping: { 'episode|key': 'epoch', y: 'reward' } }],
  }
  const report = await preview(opts)
  assert.ok(report.warnings.some((s) => s.includes('malformed')))
  await scan(opts)
  const { runs } = read()
  assert.equal(runs.length, 4)
  const train = runs.find((r) => r.name === 'train')
  assert.equal(train.config.dropout, 0.25)
  assert.equal(train.seed, 42)
  assert.equal(JSON.stringify(train).includes('secret-value'), false)
  assert.equal(train.points.find((p) => p.step === 13).values.val_loss, 'NaN')
  const mlflow = runs.find((r) => r.id === 'm-1')
  assert.equal(mlflow.config.optimizer, 'SGD')
  assert.equal(mlflow.points.length, 2)
  assert.equal(mlflow.status, 'completed')
  const wandb = runs.find((r) => r.source === 'Weights & Biases')
  assert.equal(wandb.config.lr, 0.1)
  assert.equal(wandb.points[0].values.accuracy, 87.2)
  assert.equal(runs.find((r) => r.name === 'custom').points[0].values.reward, 15)
})
test('Depth, pause, cancel, late writes and stale review checks do not import partial records', async (t) => {
  const { write, root, read, call, preview, status } = await fixture(t)
  const file = await write('nested/model.bin', 'a')
  assert.equal((await preview({ depth: 0 })).runs.length, 0)
  const { id } = await call('scan.start', { root })
  assert.equal((await call('scan.control', { id, command: 'pause' })).state, 'paused')
  await delay(140)
  assert.equal((await call('scan.status', { id })).state, 'paused')
  await call('scan.control', { id, command: 'resume' })
  await status(id)
  await fs.appendFile(file, 'b')
  await assert.rejects(call('scan.import', { id }), /changed after preview/)
  const cancel = await call('scan.start', { root })
  await call('scan.control', { ...cancel, command: 'cancel' })
  assert.equal((await call('scan.status', cancel)).state, 'canceled')
  await assert.rejects(call('scan.import', cancel))
  assert.equal(read().runs.length, 0)
})
test('Watched roots update existing runs, leaving newly discovered folders for explicit review', async (t) => {
  const { ctx, write, scan, read } = await fixture(t)
  await write('A/metrics.csv', 'step,value\n1,0.2')
  await scan({ watch: true })
  await write('A/metrics.csv', 'step,value\n1,0.2\n2,0.3')
  await write('B/unreviewed.ckpt', 'state')
  const stop = startWatchers(ctx, 10000)
  try {
    for (let i = 0; i < 100 && read().runs[0].points.length < 2; i++) await delay(20)
    assert.equal(read().runs.length, 1)
    assert.equal(read().runs[0].points.length, 2)
    assert.equal(allFiles(read().runs[0]).length, 1)
  } finally {
    stop()
  }
})
test('TensorBoard scalar summaries and tensor scalars require valid record checksums', async (t) => {
  const { write, read, scan, preview } = await fixture(t)
  // Tiny TFRecords. The first contains train/loss as simple_value and the
  // second a double val/acc scalar tensor. Both contain an Event wall_time.
  const simple =
    '200000000000000029eda9500900000000cddcd941101e2a130a110a0a747261696e2f6c6f7373150000003e622f409d'
  const tensor =
    '2600000000000000734fe3000900000000cddcd941101f2a190a170a0776616c2f616363420c08022208000000000020574026e1e9ae'
  await write('R012/events.out.tfevents.1', Buffer.from(simple + tensor, 'hex'))
  await write('R012/events.out.tfevents.bad', Buffer.from(simple.slice(0, -2) + 'ff', 'hex'))
  const mapping = { 'train/loss': 'train_loss', 'val/acc': 'val_accuracy' }
  assert.ok((await preview({ mapping })).warnings.some((msg) => msg.includes('tfevents.bad')))
  await scan({ mapping })
  const [r] = read().runs
  assert.equal(r.source, 'TensorBoard')
  assert.equal(r.points.length, 2)
  assert.equal(r.points[0].step, 30)
  assert.equal(r.points[0].values.train_loss, 0.125)
  assert.equal(r.points[1].values.val_accuracy, 92.5)
  assert.equal(Date.parse(r.points[1].time), 1735603200000)
})
test('Review-time splitting, merging and subsequent corrections survive rescans', async (t) => {
  const { write, read, call, scan, preview } = await fixture(t)
  await write('R001/epoch-1.bin', 'a')
  await write('R001/epoch-2.bin', 'b')
  await write('R001/results.csv', 'epoch,score\n1,10\n2,11')
  await write('R002/epoch-20.bin', 'c')
  await write('R003/epoch-30.bin', 'd')
  const first = await preview()
  const cp = first.runs.find((r) => r.id === 'R001').checkpointIds[1]
  await call('scan.import', {
    id: first.id,
    edits: {
      R001: { split: [cp], brief: 'Manual note' },
      R003: { mergeInto: 'R002' },
    },
  })
  await call('correct', { run: 'R001', brief: 'Later correction' })
  const previous = read().runs
  assert.equal(previous.length, 3)
  await scan()
  const { runs } = read()
  assert.equal(runs.length, 3)
  assert.equal(runs.find((r) => r.id === 'R001').brief, 'Later correction')
  assert.equal(runs.find((r) => r.splitFrom === 'R001').points[0].epoch, 2)
  assert.deepEqual(
    runs.find((r) => r.id === 'R002').checkpoints.map((c) => c.epoch),
    [20, 30],
  )
  assert.deepEqual(
    runs.map((r) => r.id),
    previous.map((r) => r.id),
  )
})
test('Incomplete safetensors and malformed manifests remain indexed, unknown capabilities never imply resume', async (t) => {
  const { write, read, scan } = await fixture(t)
  await write('R100/model.safetensors', tensorFile().subarray(0, -4))
  await write('R100/run.json', {
    run_id: 'R100',
    checkpoints: [
      { id: 'C1', complete: true, resumable: true, files: ['model.safetensors', '../private/optimizer.bin'] },
    ],
  })
  await write('R101/model.safetensors', 'bad header')
  await write('R101/run.json', '{"run_id":')
  await scan()
  const [r, s] = read().runs
  assert.equal(r.checkpoints[0].complete, false)
  assert.equal(r.checkpoints[0].resumable, false)
  assert.ok(r.checkpoints[0].missing.includes('../private/optimizer.bin'))
  assert.equal(r.checkpoints[0].files.length, 1)
  assert.equal(s.checkpoints[0].complete, false)
  assert.equal(s.config, undefined)
})
test('An exported run sidecar preserves record IDs, source and observations on another catalog', async (t) => {
  const one = await fixture(t),
    two = await fixture(t)
  await one.write('R033/epoch-1.pt', 'opaque')
  await one.write('R033/metrics.csv', 'epoch,score\n1,82')
  await one.scan()
  const payload = await one.call('scan.export', { run: 'R033' })
  await two.write('imported/run.json', payload)
  await two.scan()
  const [r] = two.read().runs
  assert.equal(r.id, 'R033')
  assert.equal(r.source, 'PyTorch')
  assert.equal(r.points[0].values.score, 82)
  assert.equal(r.points[0].checkpoint, r.checkpoints[0].id)
  assert.equal(r.checkpoints[0].complete, false)
})

test('A retained original cannot silently switch a migrated managed reference back during rescan', async (t) => {
  const { ctx, write, base, read, scan } = await fixture(t)
  const a = await write('R005/epoch-5.pt', 'state')
  await scan()
  const b = path.join(base, 'new-drive.pt')
  await fs.copyFile(a, b)
  ctx.edit((p) => {
    const file = p.runs[0].checkpoints[0].files[0]
    Object.assign(file, { migration: 'move-1', original: { ...file }, path: b, identity: 'new-volume:test' })
  })
  await scan()
  const [run] = read().runs
  assert.equal(run.checkpoints.length, 1)
  const [managed] = run.checkpoints[0].files
  assert.equal(managed.path, b)
  assert.equal(managed.original.path, a)
  assert.equal(managed.migration, 'move-1')
})

test('A folder-name parent is only an inference, and reuse with another run ID retains the previous history', async (t) => {
  const { write, read, scan } = await fixture(t)
  await write('trial-from-R005/run.json', { run_id: 'R006' })
  await write('trial-from-R005/metrics.csv', 'step,loss\n1,.2')
  await scan()
  const first = read().runs[0]
  assert.equal(first.parent, 'R005')
  assert.equal(first.provenance.parent.confidence, 'inferred')
  await write('trial-from-R005/run.json', { run_id: 'R007' })
  await write('trial-from-R005/metrics.csv', 'step,loss\n1,.9')
  await scan()
  const [old, next] = read().runs
  assert.equal(old.id, 'R006')
  assert.equal(old.points[0].values.loss, 0.2)
  assert.equal(next.id, 'R007')
  assert.equal(next.points[0].values.loss, 0.9)
})
test('CAP-02 · incremental adapters preserve multiline records and UTF-8 across arbitrary byte boundaries', async () => {
  const { streamReader } = await import('../core/importFormats.mjs')
  const input = [
    [
      'metrics.csv',
      'epoch,"score, µ",note\n1,0.25,"line 1\nline 2"\n2,0.5,"""quote"""',
      { 'score, µ': 'value' },
    ],
    ['history.jsonl', '{"epoch":1,"value":0.25}\n{"epoch":2,"value":0.5}', {}],
    [
      'trainer_state.json',
      '{"epoch":2,"log_history":[{"epoch":1,"value":0.25},{"epoch":2,"value":0.5}],"global_step":8}',
      {},
    ],
    ['metrics.json', '[{"epoch":1,"value":0.25},{"epoch":2,"value":0.5}]', {}],
  ]
  for (const [filename, text, mapping] of input) {
    const reader = streamReader(filename, { mapping })
    for (const byte of Buffer.from(text)) reader.write(Buffer.from([byte]))
    const result = reader.finish()
    assert.deepEqual(
      result.points.map((p) => p.values.value),
      [0.25, 0.5],
      filename,
    )
    if (filename === 'trainer_state.json') assert.equal(result.meta.global_step, 8)
  }
  const event = Buffer.from(
    '200000000000000029eda9500900000000cddcd941101e2a130a110a0a747261696e2f6c6f7373150000003e622f409d',
    'hex',
  )
  const reader = streamReader('events.out.tfevents.demo')
  for (let i = 0; i < 2; i++) for (const byte of event) reader.write(Buffer.from([byte]))
  assert.deepEqual(
    reader.finish().points.map((p) => p.values['train/loss']),
    [0.125, 0.125],
  )
})
test('CAP-01, CAP-02 · CSV logs over 8 MiB are streamed and rescans remain idempotent', async (t) => {
  const { write, preview, call, read, scan } = await fixture(t)
  const payload = 'z'.repeat(4096)
  const csv =
    'step,score,context\n' +
    Array.from({ length: 2100 }, (_, i) => i + ',' + i * 0.5 + ',' + payload).join('\n')
  await write('R202/measurements.csv', csv)
  const report = await preview()
  assert.equal(report.runs[0].points, 2100)
  assert.equal(report.observations, 2100)
  assert.equal(report.hashed, report.bytes)
  assert.equal(report.processed, 1)
  await call('scan.import', { id: report.id })
  await scan()
  assert.equal(read().runs[0].points.length, 2100)
  assert.equal(read().runs[0].points.at(-1).values.score, 1049.5)
  assert.ok(!JSON.stringify(read()).includes(payload))
})
