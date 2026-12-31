import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { deflateRawSync } from 'node:zlib'
import { open } from '../core/catalog.mjs'
import { advanceQueue, handle, recordCommand } from '../core/execution.mjs'
import { remoteAction } from '../core/remote.mjs'

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epochatlas-queue-'))
  const catalog = open(path.join(dir, 'catalog'))
  t.after(() => {
    catalog.close()
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  const ctx = catalog.context('transformer')
  const remote = (op, args, send = async () => assert.fail('Unexpected request')) =>
    remoteAction(ctx, 'queue.remote.' + op, args, send)
  return { dir, ctx, remote }
}

test('A corrupt or missing source list blocks launch before the job is claimed', async (t) => {
  const { ctx, dir } = fixture(t)
  const cwd = path.join(dir, 'src')
  fs.mkdirSync(cwd)
  fs.writeFileSync(path.join(cwd, 'train.cjs'), 'process.exit(0)')
  const job = await ctx.dispatch('queue.enqueue', { cwd, command: [process.execPath, 'train.cjs'] })
  const db = new DatabaseSync(path.join(ctx.home, 'catalog.sqlite'))
  try {
    const source = db.prepare(`SELECT stream FROM series WHERE stream LIKE '["source",%'`).get()
    db.prepare('UPDATE series SET content=? WHERE stream=?').run(deflateRawSync('[[]]'), source.stream)
    const start = () => recordCommand(ctx, job.id, undefined, new AbortController().signal, () => {})
    await assert.rejects(start(), /integrity/)
    assert.equal(ctx.metadata().jobs[0].status, 'queued')
    db.prepare('DELETE FROM series WHERE stream=?').run(source.stream)
    await assert.rejects(start(), /Missing catalog source list/)
    assert.equal(fs.existsSync(job.output), false)
  } finally {
    db.close()
  }
})

test('Pausing between batch selection and recorder claim prevents the automatic start', async (t) => {
  const { ctx, dir } = fixture(t)
  const cwd = path.join(dir, 'src')
  fs.mkdirSync(cwd)
  fs.writeFileSync(path.join(cwd, 'train.cjs'), 'process.exit(0)')
  const job = await ctx.dispatch('queue.enqueue', { cwd, command: [process.execPath, 'train.cjs'] })
  await ctx.dispatch('queue.batch', { jobs: [job.id], confirm: true })

  // Hold the SQLite write lock while the scheduler selects the job. The recorder
  // cannot claim it until the real pause operation commits, even on a fast host.
  let pending
  const edit = (pause) =>
    ctx.edit((project) => {
      pending = advanceQueue(ctx)
      return pause(project)
    })
  await handle({ ...ctx, edit }, 'queue.pause')
  assert.ok(pending, 'The pause transaction should overlap a scheduler tick')
  await pending

  // Let an incorrectly launched command finish before removing its catalog.
  const status = () => ctx.read().runs.find((r) => r.id === job.run)
  const deadline = Date.now() + 15000
  while (status().status === 'running' && Date.now() < deadline) await delay(25)
  assert.equal(ctx.read().executionPaused, true)
  assert.equal(
    status().started,
    undefined,
    'The recorder started a job after its batch approval was withdrawn',
  )
  const manual = await ctx.dispatch('queue.start', { id: job.id, wait: true })
  assert.equal(manual.status, 'completed', 'Pausing automatic starts must still allow an explicit start')
})

test('A new batch cannot renew an old approval while the recorder is staging files', async (t) => {
  const { ctx, dir } = fixture(t)
  const cwd = path.join(dir, 'src')
  fs.mkdirSync(cwd)
  const args = { cwd, command: [process.execPath, '-e', 'process.exit(0)'] }
  const first = await ctx.dispatch('queue.enqueue', { ...args, seed: 1 })
  const second = await ctx.dispatch('queue.enqueue', { ...args, seed: 2 })
  const batch = await ctx.dispatch('queue.batch', { jobs: [first.id], confirm: true })
  // The claim is synchronous, then staging yields for filesystem I/O.
  const pending = assert.rejects(
    recordCommand(ctx, first.id, undefined, new AbortController().signal, () => {}, batch.id),
    /approval was withdrawn/,
  )
  assert.equal(ctx.read().jobs.find((j) => j.id === first.id).status, 'starting')
  await handle(ctx, 'queue.pause')
  await handle(ctx, 'queue.batch', { jobs: [second.id], confirm: true })
  await pending
  assert.equal(fs.existsSync(first.output), false)
  const deferred = ctx.read().jobs.find((j) => j.id === first.id)
  assert.equal(deferred.status, 'queued')
  assert.equal(deferred.batchId, undefined)
  await ctx.dispatch('queue.batch', { jobs: [first.id], confirm: true })
})

test('Two scheduler API bases on the same host can each own job 42', async (t) => {
  const { ctx, remote } = fixture(t)
  async function attach(cluster) {
    await remote('configure', { url: 'https://scheduler.invalid/' + cluster, confirm: true })
    return remote('attach', { remoteId: '42', experiment: cluster, confirm: true })
  }
  const a = await attach('cluster-a')
  // Simulate a catalog where only the link carries a scheduler namespace.
  ctx.edit((p) => {
    const run = p.runs.find((r) => r.id === a.run)
    delete run.schedulerNamespace
    delete run.receipts
  })
  const sdk = await ctx.dispatch('run.register', { host: 'scheduler.invalid', remoteId: '42' })
  assert.notEqual(a.run, sdk.id)
  const b = await attach('cluster-b')
  assert.notEqual(a.id, b.id)
  assert.notEqual(a.run, b.run, 'Independent scheduler jobs must not append metrics to the same run')
  assert.notEqual(sdk.id, b.run)
  assert.equal((await attach('cluster-a')).run, a.run, 'Reconnecting must preserve the original run')
  assert.equal((await attach('cluster-a/')).run, a.run, 'Trailing slashes must not create a second job')
})

test('A lost submission response still blocks duplicate work after reconnect', async (t) => {
  const { ctx, remote } = fixture(t)
  const configure = (suffix = '') =>
    remote('configure', { url: 'https://scheduler.invalid/api' + suffix, confirm: true })
  const job = { experiment: 'trial', spec: { command: ['python', 'train.py'], seed: 42 } }
  let posts = 0
  async function submit() {
    const { fingerprint } = await remote('preview', job)
    return remote('submit', { ...job, fingerprint, confirm: true }, async () => {
      if (++posts === 1) throw Error('Response lost after acceptance')
      return Response.json({ id: 'duplicate' })
    })
  }
  await configure()
  await assert.rejects(submit(), /unavailable/)
  await assert.rejects(submit(), /previous submission/)
  const submission = ctx.read().submissions[0].id
  const preview = await remote('preview', job)
  await remote('configure', { url: 'https://scheduler.invalid/other', confirm: true })
  await assert.rejects(remote('attach', { submission, remoteId: '42', confirm: true }), /original scheduler/)
  await configure()
  await assert.rejects(submit(), /previous submission/)
  await configure('/')
  await assert.rejects(
    remote('submit', { ...job, fingerprint: preview.fingerprint, confirm: true }),
    /Review/,
  )
  job.spec = { seed: 42, command: job.spec.command }
  await assert.rejects(
    submit(),
    /previous submission/,
    'Reconnect allowed an unresolved job to be sent twice',
  )
  assert.equal(posts, 1)
  await remote('dismiss', { id: submission, confirm: true })
  await submit()
  assert.equal(posts, 2, 'A confirmed absence permits a reviewed retry')
})

test('An unresolved legacy submission can be reconciled with an existing link after reconnect', async (t) => {
  const { ctx, remote } = fixture(t)
  const job = { experiment: 'legacy', spec: { command: ['train'] } }
  ctx.edit((p) => {
    p.submissions = [
      {
        id: 'old',
        name: job.experiment,
        host: 'scheduler.invalid',
        status: 'unconfirmed',
        fingerprint: 'v1',
      },
    ]
  })
  await remote('configure', { url: 'https://scheduler.invalid/api', confirm: true })
  const { fingerprint } = await remote('preview', job)
  await assert.rejects(remote('submit', { ...job, fingerprint, confirm: true }), /previous submission/)
  const args = { remoteId: '123', confirm: true }
  const link = await remote('attach', args)
  await remote('attach', { ...args, submission: 'old' })
  const row = ctx.read().submissions[0]
  assert.equal(row.status, 'linked')
  assert.equal(row.run, link.run)
})
