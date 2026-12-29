import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { open } from '../core/catalog.mjs'
import { argv, display, scrub } from '../core/recorder.mjs'

const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mlm-test-'))
  const work = path.join(base, 'source')
  const home = path.join(base, 'home')
  fs.mkdirSync(work)
  const c = open(home)
  const ctx = c.context('transformer')
  t.after(() => {
    c.close()
    fs.rmSync(base, { recursive: true, force: true })
  })
  return { c, ctx, work, home, call: ctx.dispatch }
}

test('A08 preserves partial observations and deduplicates SDK attempts across clients', async (t) => {
  const { call, work, home } = fixture(t)
  const args = { experiment: 'trial', seed: 12, eventId: 'start-1' }
  const r = await call('run.register', args)
  const again = await call('run.register', args)
  assert.equal(r.id, again.id)
  const run = r.id
  const file = path.join(work, 'best.pt')
  fs.writeFileSync(file, 'weights')
  await call('run.checkpoint', { run, path: file, epoch: 1, checkpoint: 'epoch-1' })
  await call('run.checkpoint', { run, path: file, epoch: 2, checkpoint: 'epoch-2', expectedFiles: 2 })
  const point = { run, epoch: 1, values: { val_accuracy: 92.1 }, eventId: 'measure' }
  await call('run.metric', point)
  await call('run.metric', point)
  await call('run.interrupt', { run, error: 'manual interruption' })
  const other = open(home)
  try {
    const saved = await other.context('transformer').dispatch('run.status', { run })
    assert.equal(saved.points.length, 1)
    assert.equal(saved.lastCheckpoint, 'epoch-1')
    assert.equal(saved.status, 'interrupted')
    assert.equal(saved.pendingBrief, true)
    assert.equal(saved.checkpoints[0].resumable, false)
    assert.equal(saved.checkpoints[1].complete, false)
  } finally {
    other.close()
  }
})

test('recovery checks whether the original managed process still exists', async (t) => {
  const { ctx, call } = fixture(t)
  const r = await call('run.register', { experiment: 'lost' })
  ctx.edit((p) =>
    Object.assign(
      p.runs.find((x) => x.id === r.id),
      { job: 'lost', pid: 2147483647 },
    ),
  )
  assert.deepEqual((await call('run.reconcile')).changed, [r.id])
  assert.equal((await call('run.status', { run: r.id })).status, 'interrupted')
})

test('capture command arguments without evaluating shell syntax or disclosing secrets', () => {
  const cmd = argv('"C:\\Program Files\\python.exe" train.py "with space" --token HIDDEN ; echo hi')
  assert.equal(cmd[0], 'C:\\Program Files\\python.exe')
  assert.equal(cmd[2], 'with space')
  assert.equal(cmd.at(-3), ';')
  assert.doesNotMatch(display(cmd), /HIDDEN/)
  for (const input of [
    'Authorization: Bearer HIDDEN',
    'api_key=HIDDEN',
    'https://me:HIDDEN@localhost',
    '{"password":"HIDDEN"}',
  ])
    assert.doesNotMatch(scrub(input), /HIDDEN/)
  assert.throws(() => argv('cmd "bad'))
})

test('B02 queued source is independent of later edits, snapshots exclude secrets and inputs are rechecked', async (t) => {
  const { work, call } = fixture(t)
  const src = path.join(work, 'train.py')
  fs.writeFileSync(src, 'import os\nprint("original", os.getenv("MLM_SEED"))\n')
  fs.writeFileSync(path.join(work, '.env'), 'password=HIDDEN')
  fs.writeFileSync(path.join(work, 'settings.py'), 'password="HIDDEN"')
  const data = path.join(work, 'data.bin')
  fs.writeFileSync(data, 'original')
  const args = {
    cwd: work,
    command: [python, 'train.py'],
    inputs: [data],
    seed: 99,
    config: { token: 'HIDDEN' },
  }
  const j = await call('queue.enqueue', args)
  assert.doesNotMatch(JSON.stringify(j), /HIDDEN/)
  assert.deepEqual(
    j.manifest.files.map((f) => f.path),
    ['train.py'],
  )
  fs.writeFileSync(src, 'print("edited")')
  assert.equal((await call('queue.start', { id: j.id, wait: true })).status, 'completed')
  const r = await call('run.status', { run: j.run })
  assert.match(r.logs, /original 99/)
  assert.notEqual(r.root, work)
  assert.ok(fs.existsSync(r.output))
  const next = await call('queue.enqueue', args)
  fs.writeFileSync(data, 'different')
  await assert.rejects(call('queue.start', { id: next.id }), /Input changed/)
  const p = await call('get')
  assert.equal(p.jobs.find((x) => x.id === next.id).status, 'paused')
  assert.equal((await call('queue.cancel', { id: next.id })).status, 'canceled')
})

test('B02 a reviewed parent checkpoint becomes a verified input in a new attempt', async (t) => {
  const { work, call } = fixture(t)
  const parent = await call('run.register', { experiment: 'parent' })
  const file = path.join(work, 'weights.pt')
  fs.writeFileSync(file, 'weights')
  const { lastCheckpoint } = await call('run.checkpoint', { run: parent.id, path: file })
  await call('run.finalize', { run: parent.id })
  const args = {
    experiment: 'branch',
    cwd: work,
    parentCheckpoint: lastCheckpoint,
    command: [python, '-c', 'import os; print(open(os.environ["MLM_CHECKPOINT"]).read())'],
  }
  await assert.rejects(call('queue.enqueue', { ...args, relation: 'continue' }), /training state/)
  const j = await call('queue.enqueue', { ...args, relation: 'initialize' })
  await call('queue.start', { id: j.id, wait: true })
  const branch = await call('run.status', { run: j.run })
  assert.equal(branch.parent, parent.id)
  assert.equal(branch.parentCheckpoint, lastCheckpoint)
  assert.match(branch.logs, /weights/)
  assert.notEqual(branch.id, parent.id)
  assert.equal(fs.readFileSync(file, 'utf8'), 'weights')
})

test('B06 loss alerts have telemetry and only instrumented runs include samples', async (t) => {
  const { call } = fixture(t)
  await call('project.update', { settings: { lossLimit: 10 } })
  for (const instrumented of [false, true]) {
    const r = await call('run.register', { instrumented })
    await call('run.metric', {
      run: r.id,
      values: { loss: instrumented ? 11 : 'NaN' },
      batch: { id: 'b-1', samples: [{ id: 's1', loss: 20, text: 'PRIVATE' }] },
      telemetry: { gpu: 88 },
      logs: 'token=HIDDEN',
    })
    const alert = (await call('get')).alerts[0]
    assert.equal(alert.type, 'loss')
    assert.equal(alert.telemetry[0].gpu, 88)
    assert.equal(alert.batch?.samples[0]?.id, instrumented ? 's1' : undefined)
    assert.doesNotMatch(JSON.stringify(alert), /HIDDEN|PRIVATE/)
  }
})

test('C01 Windows and WSL spellings share capacity and equivalent reservations', async (t) => {
  const { call } = fixture(t)
  await call('project.update', { settings: { diskBudget: 300, gpuBudget: 8 } })
  const args = { experiment: 'reservation', seed: 1, config: { dropout: 0.3 }, bytes: 200, gpuHours: 3 }
  const lock = await call('queue.reserve', { ...args, output: 'D:\\ML\\trial' })
  const req = { ...args, output: '/mnt/d/ml/other' }
  const preview = await call('queue.preview', req)
  assert.deepEqual(preview.duplicates, [lock.id])
  assert.equal(preview.shortfall, 100)
  await assert.rejects(call('queue.reserve', { ...req, repeatReason: 'replication' }), /Shared drive/)
  await assert.rejects(
    call('queue.reserve', { ...req, output: '/mnt/d/ml/trial', repeatReason: 'second', bytes: 1 }),
    /path is in use/,
  )
  const replica = await call('queue.reserve', { ...req, bytes: 100, repeatReason: 'seed check' })
  assert.equal(replica.volume, lock.volume)
  await call('queue.release', { id: lock.id })
})

test('C05 remote job replay deduplicates without replacing local hardware or reattributing observations', async (t) => {
  const { call } = fixture(t)
  const registration = {
    host: 'gpu-box',
    remoteId: 'slurm-101',
    environment: 'CUDA 12.9',
    submission: 'scheduler',
    eventId: 'e1',
  }
  const r = await call('run.register', registration)
  const m = { run: r.id, eventId: 'e2', values: { reward: 9 }, telemetry: { gpu: 80 } }
  await call('run.metric', m)
  await call('run.finalize', { run: r.id, eventId: 'e3', gpuHours: 2, transferStatus: 'returned' })
  await call('run.register', { ...registration, eventId: 'e4' })
  const replay = await call('run.metric', m)
  assert.equal(replay.status, 'completed')
  assert.equal(replay.gpuHours, 2)
  assert.equal(replay.telemetry[0].host, 'gpu-box')
  assert.equal(replay.points.length, 1)
  assert.equal((await call('get')).runs.filter((x) => x.remoteId === 'slurm-101').length, 1)
})

test('trusted launch records exit, stderr, redacted log and source manifest', async (t) => {
  const { call, work } = fixture(t)
  fs.writeFileSync(
    path.join(work, 'main.py'),
    'import sys\nprint("token=HIDDEN", file=sys.stderr)\nraise SystemExit(3)',
  )
  const r = await call('run.launch', { cwd: work, command: [python, 'main.py'], wait: true })
  assert.equal(r.exit, 3)
  assert.equal(r.status, 'failed')
  assert.doesNotMatch(r.logs, /HIDDEN/)
  assert.match(fs.readFileSync(r.manifest.logFile, 'utf8'), /redacted/)
  assert.ok(r.pendingBrief)
})

test('A08 canceling an active child preserves observations and releases its reservation', async (t) => {
  const { call, work } = fixture(t)
  const r = await call('run.launch', { command: [python, '-c', 'import time; time.sleep(5)'], cwd: work })
  const run = r.id
  await call('run.metric', { run, epoch: 1, values: { loss: 0.21 } })
  await call('run.cancel', { run })
  let current
  for (let i = 0; i < 80; i++) {
    current = await call('run.status', { run })
    if (current.status !== 'running') break
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.equal(current.status, 'canceled')
  assert.equal(current.points[0].values.loss, 0.21)
  assert.equal(current.pendingBrief, true)
  assert.ok((await call('get')).reservations.find((x) => x.run === run).released)
})

test('B02 offloaded branch restores the verified archive and starts frozen code with fresh output', async (t) => {
  const { call, work, home } = fixture(t)
  const archive = path.join(home, 'test-archive')
  fs.mkdirSync(archive)
  await call('drive.connect', { destination: archive })
  const { id: run } = await call('run.register', { experiment: 'branch source' })
  const pathToWeights = path.join(work, 'weights.bin')
  fs.writeFileSync(pathToWeights, 'original checkpoint')
  const { lastCheckpoint } = await call('run.checkpoint', { run, path: pathToWeights, epoch: 2 })
  await call('run.finalize', { run })
  const selection = { checkpoints: [lastCheckpoint] }
  const { fingerprint } = await call('drive.preview', selection)
  const transfer = await call('drive.backup', { ...selection, fingerprint, confirm: true })
  let tr
  for (let i = 0; i < 200; i++) {
    tr = (await call('get')).transfers.find((r) => r.id === transfer.id)
    if (!['running', 'queued'].includes(tr.status)) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.equal(tr.status, 'completed', tr.error)
  const plan = await call('storage.plan', selection)
  await call('storage.offload', { ...selection, fingerprint: plan.fingerprint, confirm: true })
  assert.equal(fs.existsSync(pathToWeights), false)
  const code = path.join(work, 'continue.py')
  fs.writeFileSync(code, 'import sys\nprint(open(sys.argv[1]).read())')
  const args = {
    experiment: 'fresh',
    parentCheckpoint: lastCheckpoint,
    cwd: work,
    relation: 'initialize',
    command: [python, 'continue.py', '{checkpoint}'],
  }
  await assert.rejects(call('queue.enqueue', args), /Review the Drive restore/)
  const j = await call('queue.enqueue', {
    ...args,
    restoreDestination: path.join(home, 'restore'),
    confirm: true,
  })
  fs.writeFileSync(code, 'raise RuntimeError("changed code")')
  await call('queue.start', { id: j.id, wait: true })
  const child = await call('run.status', { run: j.run })
  assert.equal(child.status, 'completed', child.error)
  assert.equal(child.parent, run)
  assert.notEqual(child.root, work)
  assert.equal(fs.existsSync(pathToWeights), false)
  assert.match(child.logs, /original checkpoint/)
})

test('recorded shard names and missing ignored scripts fail closed', async (t) => {
  const { call, work } = fixture(t)
  const { id: run } = await call('run.register', {})
  const shard = path.join(work, 'model-00001-of-00002.safetensors')
  fs.writeFileSync(shard, 'a')
  const updated = await call('run.checkpoint', { run, path: shard, resumable: true })
  assert.equal(updated.checkpoints[0].complete, false)
  assert.equal(updated.checkpoints[0].resumable, false)
  assert.match(updated.checkpoints[0].missing[0], /incomplete group/)
  fs.writeFileSync(path.join(work, 'ignored.py'), 'password="HIDDEN"')
  const j = await call('queue.enqueue', { cwd: work, command: [python, 'ignored.py'] })
  await assert.rejects(call('queue.start', { id: j.id }), /Missing from snapshot/)
})
