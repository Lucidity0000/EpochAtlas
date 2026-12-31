import test from 'node:test'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { open } from '../core/catalog.mjs'
import { advanceQueue } from '../core/execution.mjs'
import { remoteAction, serviceRemote } from '../core/remote.mjs'
import { compareOutputs } from '../core/reproduction.mjs'
import { handle as wsl } from '../core/wsl.mjs'

const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
function fixture(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mlm-automation-'))
  const home = path.join(folder, 'state'),
    cwd = path.join(folder, 'source')
  fs.mkdirSync(cwd)
  const credentials = []
  const vault = {
    encrypt(value) {
      credentials.push(value)
      return 'mock:' + credentials.length
    },
    decrypt(key) {
      return credentials[Number(key.split(':')[1]) - 1]
    },
  }
  const catalog = open(home, vault)
  const ctx = catalog.context('transformer')
  t.after(() => {
    catalog.close()
    fs.rmSync(folder, { recursive: true, force: true })
  })
  return { catalog, ctx, cwd, home, call: ctx.dispatch }
}
function response(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}
test('C05 gateway review, reconnect, cursor replay, remote result attribution and terminal dedup', async (t) => {
  const { ctx, call } = fixture(t)
  const requests = []
  const pages = [
    {
      status: 'running',
      host: 'compute18',
      cursor: 'page1',
      events: [{ id: 'm', type: 'metric', values: { val_loss: 0.123 } }],
    },
    {
      status: 'completed',
      host: 'compute18',
      cursor: 'page2',
      environment: 'CUDA remote',
      results: { throughput: 51 },
      gpuHours: 3,
      events: [
        { id: 'm', type: 'metric', values: { val_loss: 0.123 } },
        { id: 'm2', type: 'metric', values: { val_loss: 0.1 } },
      ],
    },
  ]
  const send = async (url, info) => {
    requests.push({ url, info })
    if (info.method === 'POST') return response({ id: 'job1' })
    if (requests.length === 2) throw Error('offline')
    return response(pages.shift())
  }
  const cmd = (name, a) => remoteAction(ctx, 'queue.remote.' + name, a, send)
  await assert.rejects(cmd('configure', { url: 'http://insecure.invalid', confirm: true }), /HTTPS/)
  await cmd('configure', { url: 'https://test.invalid/api', token: 'test-token', confirm: true })
  assert.doesNotMatch(JSON.stringify(ctx.read()), /test-token/)
  const args = { experiment: 'frozen', spec: { command: ['python3', 'train.py'] } }
  const plan = await cmd('preview', args)
  await assert.rejects(
    cmd('submit', { ...args, spec: { command: ['changed'] }, confirm: true, fingerprint: plan.fingerprint }),
    /Review/,
  )
  assert.equal(requests.length, 0)
  const j = await cmd('submit', { ...args, confirm: true, fingerprint: plan.fingerprint })
  assert.equal(requests[0].info.redirect, 'error')
  assert.equal(requests[0].info.headers.Authorization, 'Bearer test-token')
  assert.equal(requests[0].info.body, JSON.stringify(plan.body))
  await assert.rejects(cmd('poll', { id: j.id }), /unavailable/)
  assert.equal(ctx.read().remoteJobs[0].failures, 1)
  const full = t.mock.method(ctx, 'read')
  const events = t.mock.method(ctx, 'dispatch')
  const job = await cmd('poll', { id: j.id })
  assert.equal(job.cursor, 'page1')
  await cmd('poll', { id: j.id })
  assert.match(requests.at(-1).url, /cursor=page1/)
  await cmd('poll', { id: j.id })
  assert.equal(full.mock.callCount(), 0)
  assert.deepEqual(
    events.mock.calls.map((entry) => entry.arguments[1].compact),
    [true, true, true],
  )
  const r = await call('run.status', { run: j.run })
  assert.equal(requests.length, 4)
  assert.equal(r.status, 'completed')
  assert.equal(r.executionHost, 'compute18')
  assert.equal(r.points.length, 2)
  assert.equal(r.gpuHours, 3)
  assert.equal(r.remoteResults.throughput, 51)
  assert.equal(r.environment, 'CUDA remote')
})

test('Slurm submission uses explicit credentials, uncertain outcomes require reconciliation before retry', async (t) => {
  const { ctx } = fixture(t)
  const calls = []
  let offline = true
  const send = async (url, info) => {
    calls.push({ url, info })
    if (offline) throw Error('server offline')
    return response({ jobs: [{ job_id: 345, job_state: ['COMPLETED'], nodes: 'node5' }] })
  }
  const cmd = (op, a) => remoteAction(ctx, 'queue.remote.' + op, a, send)
  await cmd('configure', {
    url: 'https://cluster.invalid/slurm/v0.0.42',
    type: 'slurm',
    user: 'a',
    token: 'SLURMJWT',
    confirm: true,
  })
  const spec = { job: { name: 'test' }, script: '#!/bin/sh\npython train.py' }
  const args = { experiment: 'test', spec }
  const plan = await cmd('preview', args)
  const submit = { ...args, fingerprint: plan.fingerprint, confirm: true }
  await assert.rejects(cmd('submit', submit), /unavailable/)
  await assert.rejects(cmd('submit', submit), /previous submission/)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].info.headers['X-SLURM-USER-TOKEN'], 'SLURMJWT')
  assert.equal(calls[0].url, 'https://cluster.invalid/slurm/v0.0.42/job/submit')
  offline = false
  const link = await cmd('attach', {
    submission: ctx.read().submissions[0].id,
    remoteId: '345',
    confirm: true,
  })
  await serviceRemote(ctx, send)
  assert.equal(ctx.read().remoteJobs[0].status, 'completed')
  assert.equal(ctx.read().runs.find((r) => r.id === link.run).executionHost, 'node5')
})

test('AG-05 webhook is off by default, sends only approved metadata and retries with one event ID', async (t) => {
  const { ctx, call } = fixture(t)
  const requests = []
  const send = async (url, req) => {
    requests.push(req)
    return response({}, requests.length === 1 ? 500 : 200)
  }
  await serviceRemote(ctx, send)
  assert.equal(requests.length, 0)
  const configure = { url: 'https://alerts.invalid/incoming/SECRET', token: 'SECRET' }
  await assert.rejects(remoteAction(ctx, 'queue.webhook.configure', configure, send), /Review/)
  await remoteAction(ctx, 'queue.webhook.configure', { ...configure, confirm: true }, send)
  await delay(2)
  const r = await call('run.register', { experiment: 'private-samples' })
  await call('run.fail', { run: r.id, error: 'private failure', logs: 'raw transcript' })
  await serviceRemote(ctx, send)
  assert.match(ctx.read().delivery.error, /HTTP 500/)
  await remoteAction(ctx, 'queue.webhook.retry', {}, send)
  await serviceRemote(ctx, send)
  assert.equal(requests.length, 2)
  assert.equal(requests[0].headers['Idempotency-Key'], requests[1].headers['Idempotency-Key'])
  assert.deepEqual(Object.keys(JSON.parse(requests[0].body)).sort(), ['event', 'kind', 'run', 'time'])
  assert.doesNotMatch(requests[0].body, /private|transcript/)
  assert.doesNotMatch(JSON.stringify(ctx.read()), /SECRET/)
})

test('C01 shared host capacity and duplicate checks are atomic across projects and WSL drive paths', async (t) => {
  const { catalog, ctx, call } = fixture(t)
  const other = await call('create', { name: 'second' })
  const second = catalog.context(other.id).dispatch
  await call('project.update', { settings: { diskBudget: 1000 } })
  const args = { experiment: 'test', seed: 3, bytes: 700, output: 'D:\\work\\r1' }
  await call('queue.reserve', args)
  const plan = await second('queue.preview', { ...args, output: '/mnt/d/work/r2' })
  assert.equal(plan.otherProjectBytes, 700)
  assert.equal(plan.shortfall, 400)
  assert.equal(plan.duplicates.length, 1)
  await assert.rejects(
    second('queue.reserve', { ...args, output: '/mnt/d/work/r2', repeatReason: 'replicate' }),
    /capacity/,
  )
  ctx.edit((p) => {
    p.wslVolumes = [{ host: os.hostname(), name: 'Ubuntu', image: 'D:\\distros\\ubuntu\\ext4.vhdx' }]
  })
  await assert.rejects(
    second('queue.reserve', {
      ...args,
      output: '\\\\wsl.localhost\\Ubuntu\\home\\guest',
      repeatReason: 'test',
    }),
    /capacity/,
  )
})

test('AG04 automation runs only the reviewed batch and captures a fresh frozen repeat', async (t) => {
  const { ctx, call, cwd } = fixture(t)
  fs.writeFileSync(path.join(cwd, 'train.py'), 'print("original")')
  const req = {
    experiment: 'first',
    cwd,
    command: [python, 'train.py'],
    seed: 42,
    dataset: 'v1',
    evaluation: 'protocol',
    split: 'test',
    preprocessing: 'v1',
  }
  const first = await call('queue.enqueue', req)
  await call('queue.batch', { jobs: [first.id], confirm: true })
  const later = await call('queue.enqueue', { ...req, seed: 2 })
  fs.writeFileSync(path.join(cwd, 'train.py'), 'raise ValueError("edited")')
  await advanceQueue(ctx)
  for (let n = 0; n < 200 && ctx.read().jobs.find((j) => j.id === first.id).status === 'running'; n++)
    await delay(25)
  assert.equal((await call('run.status', { run: first.run })).status, 'completed')
  assert.equal((await call('run.status', { run: later.run })).status, 'queued')
  const rerun = await call('queue.repeat', { run: first.run, confirm: true, tolerance: 0.01 })
  assert.notEqual(rerun.output, first.output)
  await call('queue.start', { id: rerun.id, wait: true })
  const result = await call('run.status', { run: rerun.run })
  assert.match(result.logs, /original/)
  assert.equal(result.parent, first.run)
  assert.equal((await call('run.status', { run: first.run })).checks.at(-1).repeat, rerun.run)
})

test('ST07 explicit reference preview checks identity and records environment drift and score tolerance', async (t) => {
  const { call, cwd } = fixture(t)
  const script = path.join(cwd, 'ref.py'),
    input = path.join(cwd, 'input.json')
  fs.writeFileSync(script, 'import sys,json\nprint(json.dumps(json.load(sys.stdin)))')
  fs.writeFileSync(input, '[1,2,3]')
  const args = { script, input, first: python, second: python, tolerance: 0.01 }
  const plan = await call('run.reference.preview', args)
  const approved = { ...args, fingerprint: plan.fingerprint, confirm: true }
  const result = await call('run.reference.execute', approved)
  assert.equal(result.status, 'Exact match', result.error)
  assert.equal(result.compared, 3)
  assert.ok(result.firstEnvironment.python)
  fs.writeFileSync(input, '[4,5,6]')
  await assert.rejects(call('run.reference.execute', approved), /changed/)
  assert.equal(compareOutputs({ x: [1, 2] }, { x: [1, 2.001] }, 0.01).status, 'Within tolerance')
  assert.equal(compareOutputs([1], [1, 2], 0.01).status, 'Outside tolerance')
  const file = path.join(cwd, 'bad.lock')
  fs.writeFileSync(file, '--index-url https://example.invalid')
  await assert.rejects(
    call('queue.environment', { confirm: true, requirements: file, wheelhouse: cwd }),
    /pinned/,
  )
})

test('Wsl maintenance is separately approved, simulated, protected, journaled and measured', async (t) => {
  const { ctx } = fixture(t)
  const d = {
    id: 'Ubuntu-id',
    name: 'Ubuntu',
    version: 2,
    running: true,
    image: 'D:\\WSL\\ext4.vhdx',
    imageBytes: 2e9,
    identity: 'X',
    host: { free: 1e9 },
  }
  const calls = []
  const inspect = async () => ({
    verified: true,
    platform: 'win32',
    host: 'host',
    distributions: [structuredClone(d)],
  })
  const operation = async (op) => {
    calls.push(op)
    if (op === 'shutdown') d.running = false
    if (op === 'compact') {
      d.imageBytes -= 500
      d.host.free += 400
    }
  }
  const invoke = (op, a = {}) => wsl(ctx, 'wsl.' + op, { ...a, id: d.id }, inspect, operation)
  const status = await invoke('status')
  await assert.rejects(invoke('shutdown', { fingerprint: status.fingerprint }), /approve/)
  const approved = { fingerprint: status.fingerprint, confirm: true, phrase: 'SHUT DOWN WSL' }
  ctx.edit((p) => p.jobs.push({ id: 'x', status: 'running', name: 'protected' }))
  await assert.rejects(invoke('shutdown', approved), /Protected/)
  ctx.edit((p) => p.jobs.pop())
  assert.equal(calls.length, 0)
  await invoke('shutdown', approved)
  const refreshed = await invoke('status')
  const record = await invoke('review', { confirm: true })
  const args = {
    fingerprint: refreshed.fingerprint,
    record: record.id,
    confirm: true,
    phrase: 'COMPACT Ubuntu',
  }
  await invoke('compact', args)
  assert.deepEqual(calls, ['shutdown', 'compact'])
  assert.equal(ctx.read().wslMaintenance[0].hostFreeChange, 400)
  assert.equal(ctx.read().wslMaintenance[0].imageReduction, 500)
  await assert.rejects(invoke('compact', args), /again/)
})

test('AG06 suggestions validate observations and formula fields never accept external values', async (t) => {
  const { call } = fixture(t)
  await call('metric', { formula: 'val_accuracy * 2', key: 'double', name: 'Double', direction: 'max' })
  const { id: run } = await call('run.register', {})
  await assert.rejects(call('run.metric', { run, values: { double: 100 } }), /Calculated/)
  const args = {
    kind: 'board',
    text: 'Comparison',
    evidence: [{ run_id: 'R006', metric: 'val_accuracy', epoch: 75 }],
  }
  const suggestion = await call('run.suggest', args)
  assert.equal(suggestion.evidence[0].value, 94.8)
  await assert.rejects(
    call('run.suggest', { ...args, evidence: [{ ...args.evidence[0], value: 100 }] }),
    /differs/,
  )
  await call('run.suggestion.review', { id: suggestion.id, accept: true })
})

test('registered commands freeze their source and bind fresh input settings, with early stops for changed files', async (t) => {
  const { call, cwd } = fixture(t)
  const src = path.join(cwd, 'train.py')
  fs.writeFileSync(src, 'import os, json\nprint(json.load(open(os.environ["MLM_CONFIG"]))["depth"])')
  const req = { experiment: 'template', cwd, command: [python, 'train.py'], config: { depth: 5 } }
  const job = await call('queue.enqueue', req)
  const tmpl = await call('queue.template.save', { id: job.id, name: 'template', confirm: true })
  fs.writeFileSync(src, 'raise Error()')
  const child = await call('queue.template.enqueue', { id: tmpl.id, confirm: true, config: { depth: 10 } })
  await call('queue.start', { id: child.id, wait: true })
  const result = await call('run.status', { run: child.run })
  assert.equal(result.logs.trim(), '10')
  assert.equal(result.parent, job.run)
})

test('offline preparation builds a fresh interpreter from hash-locked wheels only', async (t) => {
  const { call, cwd } = fixture(t)
  const script = `
from zipfile import ZipFile
from pathlib import Path
from hashlib import sha256
f=Path("mlm_fixture-1.0-py3-none-any.whl")
d="mlm_fixture-1.0.dist-info/"
with ZipFile(f,'w') as archive:
    archive.writestr("mlm_fixture.py", "result=42")
    archive.writestr(d+"METADATA","Metadata-Version: 2.1\\nName: mlm-fixture\\nVersion: 1.0\\n")
    archive.writestr(d+"WHEEL","Wheel-Version: 1.0\\nGenerator: test\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n")
    archive.writestr(d+"RECORD","mlm_fixture.py,,\\n"+d+"METADATA,,\\n"+d+"WHEEL,,\\n"+d+"RECORD,,\\n")
Path("requirements.lock").write_text("mlm-fixture==1.0 --hash=sha256:"+sha256(f.read_bytes()).hexdigest())
`
  execFileSync(python, ['-I', '-c', script], { cwd })
  const req = { python, requirements: path.join(cwd, 'requirements.lock'), wheelhouse: cwd }
  await assert.rejects(call('queue.environment', req), /Approve/)
  const result = await call('queue.environment', { ...req, confirm: true })
  assert.equal(result.status, 'ready', result.error)
  const value = execFileSync(result.bin, ['-I', '-c', 'import mlm_fixture; print(mlm_fixture.result)'], {
    encoding: 'utf8',
  })
  assert.equal(value.trim(), '42')
})
