import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { open } from '../core/catalog.mjs'
import { advanceQueue, recordCommand } from '../core/execution.mjs'
import { remoteAction, serviceRemote } from '../core/remote.mjs'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'epoch-review-execution-'))
  const db = open(path.join(root, 'catalog'))
  t.after(() => {
    db.close()
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { root, ctx: db.context('transformer') }
}

test('Rejected, retried and duplicate requests leave only the accepted source snapshot', async (t) => {
  const { root, ctx } = fixture(t)
  const cwd = path.join(root, 'source')
  fs.mkdirSync(cwd)
  fs.writeFileSync(path.join(cwd, 'train.cjs'), 'process.exitCode = 0')
  const args = { cwd, command: [process.execPath, 'train.cjs'] }
  const approved = await ctx.dispatch('queue.enqueue', { ...args, eventId: 'approved' })
  await assert.rejects(ctx.dispatch('queue.enqueue', args), /Equivalent reservation/)
  const duplicate = await ctx.dispatch('queue.enqueue', { ...args, eventId: 'approved' })
  assert.equal(duplicate.id, approved.id)
  const jobs = path.join(ctx.home, 'jobs')
  assert.deepEqual(fs.readdirSync(jobs), [approved.id])
  const source = path.join(jobs, approved.id, 'source', 'train.cjs')
  fs.writeFileSync(source, 'modified')
  await assert.rejects(ctx.dispatch('queue.repeat', { run: approved.run, confirm: true }), /verification/)
  await assert.rejects(ctx.dispatch('queue.start', { id: approved.id }), /Captured source changed/)
  assert.deepEqual(fs.readdirSync(jobs), [approved.id])
  assert.deepEqual(fs.readdirSync(path.join(jobs, approved.id)), ['source'])
  assert.equal(fs.readFileSync(source, 'utf8'), 'modified')
})

test('Pause starts revokes an automatic launch before the recorder claims the job', async (t) => {
  const { root, ctx } = fixture(t)
  const cwd = path.join(root, 'source')
  fs.mkdirSync(cwd)
  fs.writeFileSync(
    path.join(cwd, 'train.cjs'),
    'require("node:fs").writeFileSync(require("node:path").join(process.env.MLM_OUTPUT, "started"), "yes")',
  )
  const job = await ctx.dispatch('queue.enqueue', {
    cwd,
    experiment: 'pause test',
    command: [process.execPath, 'train.cjs'],
  })
  const state = () => ctx.read().jobs.find((item) => item.id === job.id)
  await ctx.dispatch('queue.batch', { jobs: [job.id], confirm: true })

  // Issue the pause in the same turn as the scheduler hands off to its worker.
  const handoff = advanceQueue(ctx)
  await ctx.dispatch('queue.pause')
  const atPause = state()
  await handoff
  for (let i = 0; i < 200 && ['starting', 'running'].includes(state().status); i++) await delay(25)

  assert.equal(atPause.status, 'queued')
  assert.equal(atPause.batchId, undefined)
  const after = state()
  assert.equal(ctx.read().executionPaused, true)
  assert.equal(fs.existsSync(path.join(job.output, 'started')), false)
  assert.equal(after.status, 'queued')
  const manual = await ctx.dispatch('queue.start', { id: job.id, wait: true })
  assert.equal(manual.status, 'completed')
  assert.equal(fs.existsSync(path.join(job.output, 'started')), true)
})

test('Revoking a batch during staging leaves the job available for a newly reviewed start', async (t) => {
  const { root, ctx } = fixture(t)
  const cwd = path.join(root, 'source')
  fs.mkdirSync(cwd)
  fs.writeFileSync(path.join(cwd, 'train.cjs'), 'process.exitCode = 0')
  const job = await ctx.dispatch('queue.enqueue', { cwd, command: [process.execPath, 'train.cjs'] })
  const review = () => ctx.dispatch('queue.batch', { jobs: [job.id], confirm: true })
  const state = () => ctx.read().jobs.find((item) => item.id === job.id)
  const first = await review()
  const claim = () => recordCommand(ctx, job.id, undefined, new AbortController().signal, () => {}, first.id)
  const staging = claim()
  assert.equal(state().status, 'starting')
  await ctx.dispatch('queue.pause')
  await assert.rejects(staging, /approval was withdrawn/)
  assert.equal(state().status, 'queued')
  assert.equal(state().batchId, undefined)
  assert.equal(fs.existsSync(job.output), false)
  assert.deepEqual(fs.readdirSync(path.dirname(job.output)), ['source'])

  const next = await review()
  await assert.rejects(claim(), /approval was withdrawn/)
  assert.equal(state().batchId, next.id)
  await advanceQueue(ctx)
  for (let i = 0; i < 200 && state().status === 'running'; i++) await delay(25)
  assert.equal(state().status, 'completed')
})

test('Independent scheduler API bases on the same host can reuse a job ID', async (t) => {
  const { ctx } = fixture(t)
  const send = async (url) =>
    Response.json({
      status: 'completed',
      events: [{ id: 'm1', type: 'metric', values: { val_loss: url.includes('/cluster1/') ? 0.1 : 0.9 } }],
    })
  const remote = (op, args) => remoteAction(ctx, 'queue.remote.' + op, args, send)
  async function attach(name) {
    await remote('configure', { url: 'https://compute.invalid/' + name, confirm: true })
    return remote('attach', { experiment: name, remoteId: '110', confirm: true })
  }
  const first = await attach('cluster1')
  await remote('poll', { id: first.id })
  const second = await attach('cluster2')
  assert.notEqual(first.id, second.id)
  const poll = await remote('poll', { id: second.id }).catch((error) => ({ status: error.message }))
  const values = (link) =>
    ctx
      .read()
      .runs.find((run) => run.id === link.run)
      .points.map((point) => point.values.val_loss)
  assert.deepEqual(
    {
      sameRun: first.run === second.run,
      firstLoss: values(first),
      secondLoss: values(second),
      secondPoll: poll.status,
    },
    { sameRun: false, firstLoss: [0.1], secondLoss: [0.9], secondPoll: 'completed' },
  )
  const again = await attach('cluster1')
  assert.equal(again.run, first.run)
  assert.equal(again.status, 'completed')
  assert.equal(ctx.read().remoteJobs.length, 2)
})

test('Only the linked scheduler can end an attempt and cancellation produces one accurate alert', async (t) => {
  const { ctx } = fixture(t)
  await ctx.dispatch('queue.remote.configure', { url: 'https://scheduler.invalid', confirm: true })
  const link = await ctx.dispatch('queue.remote.attach', { remoteId: '123', confirm: true })
  const run = link.run
  for (const action of ['run.finalize', 'run.fail', 'run.interrupt']) {
    await assert.rejects(ctx.dispatch(action, { run }), /scheduler/)
  }
  const poll = (data) =>
    remoteAction(ctx, 'queue.remote.poll', { id: link.id }, async () => Response.json(data))
  await poll({ status: 'canceled', cursor: 'more', more: true })
  assert.equal((await ctx.dispatch('run.status', { run })).status, 'running')
  await poll({ status: 'canceled', events: [{ type: 'metric', id: 'loss', values: { loss: 0.5 } }] })
  await poll({ status: 'failed' })
  const p = ctx.read()
  const attempt = p.runs.find((r) => r.id === run)
  assert.equal(attempt.status, 'canceled')
  assert.equal(p.remoteJobs[0].status, 'canceled')
  assert.equal(attempt.points[0].values.loss, 0.5)
  assert.deepEqual(
    p.alerts.filter((a) => a.run === run).map((a) => a.type),
    ['canceled'],
  )
  await assert.rejects(
    remoteAction(ctx, 'queue.remote.cancel', { id: link.id, confirm: true }, async () =>
      assert.fail('A finished scheduler job must not be canceled again'),
    ),
    /already ended/,
  )
})

test('A late scheduler response cannot add measurements after the final page', async (t) => {
  const { ctx } = fixture(t)
  await ctx.dispatch('queue.remote.configure', { url: 'https://scheduler.invalid', confirm: true })
  const link = await ctx.dispatch('queue.remote.attach', { remoteId: '2', confirm: true })
  const poll = (send) => remoteAction(ctx, 'queue.remote.poll', { id: link.id }, send)
  const { promise, resolve } = Promise.withResolvers()
  const late = poll(() => promise)
  await poll(async () => Response.json({ status: 'completed' }))
  resolve(Response.json({ status: 'running', events: [{ type: 'metric', id: 'late', values: { loss: 3 } }] }))
  assert.equal((await late).status, 'completed')
  const r = await ctx.dispatch('run.status', { run: link.run })
  assert.equal(r.points.length, 0)
})

test('Legacy scheduler links and standalone SDK registrations deduplicate independently', async (t) => {
  const { ctx } = fixture(t)
  const base = { url: 'https://compute.invalid/api', confirm: true }
  const job = { remoteId: '110', confirm: true }
  await ctx.dispatch('queue.remote.configure', base)
  const old = await ctx.dispatch('queue.remote.attach', job)
  ctx.edit((p) => {
    delete p.runs.find((r) => r.id === old.run).schedulerNamespace
  })
  const sdk = { host: 'compute.invalid', remoteId: '110' }
  const standalone = await ctx.dispatch('run.register', sdk)
  assert.notEqual(standalone.id, old.run)
  assert.equal((await ctx.dispatch('run.register', sdk)).id, standalone.id)
  await ctx.dispatch('queue.remote.configure', base)
  assert.equal((await ctx.dispatch('queue.remote.attach', job)).run, old.run)
  await ctx.dispatch('queue.remote.configure', { ...base, user: 'other' })
  const other = await ctx.dispatch('queue.remote.attach', job)
  assert.notEqual(other.run, old.run)
  assert.notEqual(other.run, standalone.id)
})

test('A legacy shared run cannot receive more mixed scheduler observations', async (t) => {
  const { ctx } = fixture(t)
  await ctx.dispatch('queue.remote.configure', { url: 'https://compute.invalid/api', confirm: true })
  const link = await ctx.dispatch('queue.remote.attach', { remoteId: '110', confirm: true })
  ctx.edit((p) => {
    p.remoteJobs.push({ ...link, id: 'other-link', namespace: 'other-cluster' })
  })
  let requests = 0
  const send = async () => {
    requests++
    return Response.json({ status: 'running' })
  }
  await serviceRemote(ctx, send)
  await assert.rejects(
    remoteAction(ctx, 'queue.remote.poll', { id: link.id }, send),
    /Multiple scheduler jobs share this run/,
  )
  assert.equal(requests, 0)
  assert.equal((await ctx.dispatch('run.status', { run: link.run })).points.length, 0)
})

test('An unresolved submission survives a reconnect and can only be reconciled on its scheduler', async (t) => {
  const { ctx } = fixture(t)
  let posts = 0
  const send = async () => {
    posts++
    throw Error('Lost response')
  }
  const remote = (op, args) => remoteAction(ctx, 'queue.remote.' + op, args, send)
  const base = { url: 'https://compute.invalid/cluster1', confirm: true }
  const request = { experiment: 'train', spec: { command: ['train'] }, confirm: true }
  await remote('configure', base)
  const first = await remote('preview', request)
  await assert.rejects(remote('submit', { ...request, fingerprint: first.fingerprint }), /unavailable/)
  const submission = ctx.read().submissions[0].id
  const attach = { submission, remoteId: '110', confirm: true }
  await remote('configure', { ...base, url: 'https://compute.invalid/cluster2' })
  await assert.rejects(remote('attach', attach), /original scheduler/)
  await remote('configure', base)
  await assert.rejects(remote('submit', { ...request, fingerprint: first.fingerprint }), /Review/)
  const next = await remote('preview', request)
  await assert.rejects(remote('submit', { ...request, fingerprint: next.fingerprint }), /previous submission/)
  assert.equal(posts, 1)
  await remote('attach', { remoteId: '110', confirm: true })
  await remote('attach', attach)
  assert.equal(ctx.read().submissions[0].status, 'linked')
  assert.equal(ctx.read().remoteJobs.length, 1)
})
