import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { open } from '../core/catalog.mjs'
import { processStamp, processState, recentRecorder } from '../core/recorder.mjs'

const cli = path.resolve(import.meta.dirname, '..', 'cli.mjs')
async function until(fn, description) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const result = fn()
    if (result) return result
    await delay(50)
  }
  assert.fail('Timed out waiting for ' + description)
}
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-recorder-'))
  const home = path.join(dir, 'home'),
    work = path.join(dir, 'work')
  fs.mkdirSync(work)
  // No timing race between a quick example script and the client exit.
  // A bounded timeout stops the fixture even if an assertion fails.
  fs.writeFileSync(
    path.join(work, 'train.cjs'),
    `
    const fs = require('node:fs')
    const path = require('node:path')
    const file = (s) => path.join(process.env.MLM_OUTPUT,s)
    console.log('training started')
    fs.writeFileSync(file('model.pt'),'snapshot')
    const start = Date.now()
    const timer = setInterval(() => {
      if (fs.existsSync(file('finish'))) {
        console.log('finished after disconnect')
        clearInterval(timer)
      } else if (Date.now()-start > 20000) process.exit(2)
    },30)
  `,
  )
  const db = open(home)
  const ctx = db.context('transformer')
  const client = (...options) => {
    const proc = spawn(
      process.execPath,
      [cli, 'run', '--human', '--experiment', 'fixture', ...options, '--', process.execPath, 'train.cjs'],
      {
        cwd: work,
        env: { ...process.env, MLM_HOME: home },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    let output = '',
      error = ''
    proc.stdout.on('data', (v) => (output += v))
    proc.stderr.on('data', (v) => (error += v))
    const done = new Promise((resolve, reject) => {
      proc.on('error', reject)
      proc.on('close', (code, signal) => resolve({ code, signal, output, error }))
    })
    const started = () =>
      until(() => {
        const r = ctx.read().runs.find((r) => r.experiment === 'fixture')
        return r?.status === 'running' && fs.existsSync(path.join(r.output, 'model.pt')) && r
      }, 'training output')
    return { proc, done, started }
  }
  t.after(() => {
    for (const r of ctx.read().runs) {
      if (r.status === 'running' && r.output && fs.existsSync(r.output))
        fs.writeFileSync(path.join(r.output, 'finish'), '')
    }
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const ended = (id) =>
    until(() => {
      const r = ctx.read().runs.find((r) => r.id === id)
      return r.status !== 'running' && r
    }, 'recorder finalization')
  return { client, ctx, home, work, ended }
}
test('A08 killing the waiting CLI leaves a live recorder, new checkpoints and the true exit status', async (t) => {
  const { client, home, ended, ctx } = setup(t)
  const { proc, done, started } = client()
  const r = await started()
  assert.notEqual(r.recorder.pid, proc.pid)
  assert.notEqual(r.recorder.pid, r.pid)
  assert.ok(r.recorder.heartbeat)
  proc.kill('SIGKILL')
  await done
  const db = open(home)
  try {
    const other = db.context('transformer')
    assert.deepEqual((await other.dispatch('run.reconcile')).changed, [])
    const args = { run: r.id, epoch: 2, values: { loss: 0.15 }, eventId: 'same-observation' }
    await other.dispatch('run.metric', args)
    await other.dispatch('run.metric', args)
    await other.dispatch('run.checkpoint', {
      run: r.id,
      epoch: 2,
      path: path.join(r.output, 'model.pt'),
      checkpoint: 'step2',
    })
    fs.writeFileSync(path.join(r.output, 'finish'), '')
    const final = await ended(r.id)
    assert.equal(final.status, 'completed')
    assert.equal(final.exit, 0)
    assert.match(final.logs, /finished after disconnect/)
    assert.equal(final.checkpoints[0].complete, true)
    assert.equal(final.points.length, 1)
    assert.equal(final.pendingBrief, true)
    assert.ok(ctx.read().reservations.find((a) => a.run === r.id).released)
  } finally {
    db.close()
  }
})
test('A detached CLI exits immediately and another client can request cancellation', async (t) => {
  const { client, ended, ctx } = setup(t)
  const { done, started } = client('--detach')
  const r = await started()
  const result = await done
  assert.equal(result.code, 0, result.error)
  assert.equal(JSON.parse(result.output).id, r.id)
  assert.equal(JSON.parse(result.output).status, 'running')
  const ack = await ctx.dispatch('run.cancel', { run: r.id, compact: true })
  assert.equal(ack.id, r.id)
  assert.ok(!Object.hasOwn(ack, 'points'))
  const final = await ended(r.id)
  assert.equal(final.status, 'canceled')
  assert.match(final.error, /Canceled by researcher/)
})
test(
  'A user interrupt still stops the attached command',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { client, ended } = setup(t)
    const { proc, started, done } = client()
    const r = await started()
    proc.kill('SIGINT')
    const result = await done
    assert.equal(result.code, 1, result.error)
    assert.equal((await ended(r.id)).status, 'interrupted')
  },
)
test('Only recent local recorder reports can defer a background process check', async (t) => {
  const { ctx } = setup(t)
  const id = (await ctx.dispatch('run.register', { experiment: 'health' })).id
  const live = {
    host: os.hostname(),
    pid: process.pid,
    processStamp: processStamp(process.pid),
    heartbeat: new Date().toISOString(),
  }
  assert.equal(recentRecorder(live), true)
  assert.equal(recentRecorder({ ...live, pid: 2147483647 }), false)
  assert.equal(recentRecorder({ ...live, host: 'another-host' }), false)
  assert.equal(recentRecorder({ ...live, processStamp: undefined }), false)
  assert.equal(recentRecorder({ ...live, heartbeat: undefined }), false)
  assert.equal(recentRecorder({ ...live, heartbeat: new Date(Date.now() + 60000).toISOString() }), false)
  assert.equal(processState({ ...live, processStamp: 'wrong' }), 'reused')
  const old = new Date(Date.now() - 11000).toISOString()
  ctx.edit((p) => {
    p.runs[0].recorder = { ...live, heartbeat: old }
  })
  await ctx.dispatch('run.heartbeat', { run: id, compact: true, recorder: live })
  const r = ctx.readRun(id)
  assert.equal(r.recorder.heartbeat, old)
  assert.equal(recentRecorder(r.recorder), false)
  assert.notEqual(r.heartbeat, old)
})

test('Reconciliation protects the recorder during finalization and releases only the lost attempt', async (t) => {
  const { ctx } = setup(t)
  const r = await ctx.dispatch('run.register', { experiment: 'recovery' })
  ctx.edit((p) =>
    Object.assign(
      p.runs.find((a) => a.id === r.id),
      {
        job: 'managed',
        pid: 2147483647,
        recorder: { host: os.hostname(), pid: process.pid, processStamp: processStamp(process.pid) },
      },
    ),
  )
  assert.deepEqual((await ctx.dispatch('run.reconcile')).changed, [])
  ctx.edit((p) => {
    p.runs.find((a) => a.id === r.id).recorder.pid = 2147483647
  })
  assert.deepEqual((await ctx.dispatch('run.reconcile')).changed, [r.id])
})
