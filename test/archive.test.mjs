import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, readFile, writeFile, mkdir, stat, readdir, access, link } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { handle } from '../core/archive.mjs'
import { hash, PART } from '../core/archive-store.mjs'
import { example, project } from '../core/example.mjs'

async function fixture(t, size = 30) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'mlm-archives-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const destination = path.join(home, 'archive')
  await mkdir(destination)
  const p = project('Test')
  const files = []
  for (const [name, role] of [
    ['01.bin', 'weights'],
    ['02.bin', 'weights'],
    ['optimizer.bin', 'state'],
  ]) {
    const file = path.join(home, name)
    const data = Buffer.alloc(name === '01.bin' ? size : 100, name)
    await writeFile(file, data)
    const s = await stat(file)
    files.push({
      id: name,
      path: file,
      name,
      size: s.size,
      role,
      identity: s.dev + ':' + s.ino,
      mtime: s.mtimeMs,
      allocated: s.blocks * 512,
      status: 'local',
      sha256: hash(data),
    })
  }
  p.runs.push({
    id: 'R001',
    name: 'Test',
    status: 'completed',
    files: [],
    checkpoints: [
      { id: 'C1', epoch: 1, files, complete: true },
      { id: 'C2', epoch: 2, files: [], complete: true, resumable: true },
    ],
    points: [
      { epoch: 1, checkpoint: 'C1', values: { val_accuracy: 80 } },
      { epoch: 2, checkpoint: 'C2', values: { val_accuracy: 90 } },
    ],
  })
  const ctx = {
    home,
    human: true,
    actor: 'User',
    read: () => structuredClone(p),
    edit: (f) => f(p),
    event: () => {},
  }
  const call = (action, a = {}) => handle(ctx, action, a)
  const dest = await call('drive.connect', { destination })
  assert.equal(dest.connected, true)
  const wait = async (tid) => {
    for (let i = 0; i < 500; i++) {
      const tr = p.transfers.find((x) => x.id === tid)
      if (tr && !['running', 'queued'].includes(tr.status)) return tr
      await delay(10)
    }
    throw Error('Transfer timeout')
  }
  const backup = async (extra = {}) => {
    const request = { checkpoints: ['C1'], include: 'full', ...extra }
    const { fingerprint } = await call('drive.preview', request)
    const tr = await call('drive.backup', { ...request, fingerprint, confirm: true })
    return await wait(tr.id)
  }
  return { p, home, destination, call, backup, wait, files, ctx }
}

test('A05: selected R006 checkpoints account for a verified copy without uploading', async () => {
  const ctx = { read: example }
  const project = example()
  ctx.read = () => project
  for (const [epochs, include, bytes] of [
    [null, 'weights', 7.2e9],
    [null, 'full', 28.8e9],
    [[75, 100], 'weights', 4.8e9],
    [[75, 100], 'full', 19.2e9],
    [[75, 100], 'report', 0],
  ]) {
    const plan = await handle(ctx, 'drive.preview', { run: 'R006', epochs, include })
    assert.equal(plan.bytes, bytes)
    assert.equal(project.transfers.length, 0)
    if (epochs)
      assert.deepEqual(
        plan.report.runs[0].points.map((pt) => pt.epoch),
        epochs,
      )
  }
})
test('A07: dependent adapters, protected records and unavailable archives stay out of savings', async (t) => {
  const { p, call } = await fixture(t)
  for (const id of ['A', 'B']) p.runs.push({ id, files: [], checkpoints: [], dependencies: ['C1'] })
  const plan = await call('storage.plan', { free: '100GB', checkpoints: ['C1'] })
  assert.deepEqual(plan.items[0].consumers, ['A', 'B'])
  assert.equal(plan.reclaimable, 0)
  assert.equal(plan.shortfall, 100e9)
  assert.ok(plan.items[0].losses.some((l) => l.includes('A, B')))
})
test('A dependency contributes weights alongside explicitly selected roles in either traversal order', async (t) => {
  const { p, call, files } = await fixture(t)
  const checkpoints = p.runs[0].checkpoints
  checkpoints[1].dependencies = ['C1']
  checkpoints[1].files = files.map((f) => ({ ...f, id: 'child-' + f.id }))
  for (let i = 0; i < 2; i++) {
    const custom = await call('drive.preview', { include: 'custom', roles: ['state'] })
    assert.deepEqual(custom.files.map((f) => f.id).sort(), [
      '01.bin',
      '02.bin',
      'child-optimizer.bin',
      'optimizer.bin',
    ])
    const child = await call('drive.preview', { include: 'full', checkpoints: ['C2'] })
    assert.deepEqual(
      child.files.filter((f) => f.role === 'state').map((f) => f.checkpoint),
      ['C2'],
    )
    checkpoints.reverse()
  }
})
test('Full backup refuses a claimed resumable checkpoint whose state is absent', async (t) => {
  const { p, call } = await fixture(t)
  const cp = p.runs[0].checkpoints[0]
  cp.resumable = true
  cp.files = cp.files.filter((f) => f.role !== 'state')
  const req = { include: 'full', checkpoints: [cp.id] }
  const preview = await call('drive.preview', req)
  assert.match(preview.missing.join(), /training state/)
  assert.ok(!preview.capabilities.includes('Continuation prerequisites'))
  await assert.rejects(call('drive.backup', { ...req, confirm: true, fingerprint: preview.fingerprint }))
  assert.equal(p.transfers.length, 0)
  assert.deepEqual((await call('drive.preview', { ...req, include: 'weights' })).missing, [])
})

test('A09: pause and retry after corruption of an already uploaded shard, verify then restore cleanly', async (t) => {
  const { p, call, backup, wait, home, destination, files } = await fixture(t, PART + 3)
  const req = { checkpoints: ['C1'], include: 'full' }
  const preview = await call('drive.preview', req)
  const tr = await call('drive.backup', {
    ...req,
    fingerprint: preview.fingerprint,
    confirm: true,
    bandwidth: 1e6,
  })
  while (!p.transfers[0].progress) await delay(10)
  await call('drive.control', { id: tr.id, action: 'pause' })
  const paused = await wait(tr.id)
  assert.equal(paused.status, 'paused', paused.error)
  const stored = paused.files[0].parts[0]
  const bad = path.join(destination, '.mlm-archive', stored.id)
  await writeFile(bad, Buffer.alloc(stored.size, 9))
  delete paused.bandwidth
  await call('drive.control', { id: tr.id, action: 'resume' })
  const failed = await wait(tr.id)
  assert.equal(failed.status, 'failed')
  assert.match(failed.error, /checksum mismatch/)
  assert.equal(failed.verified, false)
  assert.equal(p.archives.length, 0)
  assert.equal(hash(await readFile(files[0].path)), files[0].sha256)
  await call('drive.control', { id: tr.id, action: 'retry' })
  const complete = await wait(tr.id)
  assert.equal(complete.status, 'completed', complete.error)
  assert.equal(p.archives.length, 1)
  const again = await call('drive.preview', req)
  assert.equal(again.bytes, 0)
  const restored = path.join(home, 'restored')
  const req2 = { archive: complete.archive, destination: restored, confirm: true }
  const plan = await call('drive.restore.preview', req2)
  assert.ok(plan.bytes >= PART)
  const down = await wait((await call('drive.restore', req2)).id)
  assert.equal(down.status, 'completed', down.error)
  for (const f of files)
    assert.equal(hash(await readFile(down.restored.find((r) => r.id === f.id).path)), f.sha256)
  await assert.rejects(call('drive.restore', req2), /already exists/)
  const againBackup = await backup()
  assert.equal(againBackup.status, 'completed', againBackup.error)
})
test('B05: stale and protected plans fail closed, reviewed quarantine is reversible', async (t) => {
  const { p, files, call, backup } = await fixture(t)
  const done = await backup()
  assert.equal(done.status, 'completed', done.error)
  const req = { checkpoints: ['C1'] }
  const plan = await call('storage.plan', req)
  assert.deepEqual(plan.items[0].protections, [])
  const apply = { ...req, fingerprint: plan.fingerprint, confirm: true }
  p.runs[0].checkpoints[0].starred = true
  await assert.rejects(call('storage.offload', apply), /Stale/)
  p.runs[0].checkpoints[0].starred = false
  const op = await call('storage.offload', apply)
  assert.equal(op.released, 0)
  assert.equal(files[0].status, 'drive')
  await assert.rejects(access(files[0].path))
  await call('storage.undo', { id: op.id, confirm: true })
  assert.equal(files[0].status, 'local')
  assert.equal(hash(await readFile(files[0].path)), files[0].sha256)
  await writeFile(files[0].path, 'different')
  await assert.rejects(call('storage.offload', apply), /Source changed/)
  assert.equal(await readFile(files[0].path, 'utf8'), 'different')
})
test('B05: offloaded checkpoints can branch only after a verified restore', async (t) => {
  const { call, home, backup, files } = await fixture(t)
  const done = await backup()
  assert.equal(done.status, 'completed', done.error)
  const req = { checkpoints: ['C1'] }
  const plan = await call('storage.plan', req)
  await call('storage.offload', { ...req, fingerprint: plan.fingerprint, confirm: true })
  const result = await call('drive.branch', {
    checkpoint: 'C1',
    destination: path.join(home, 'branch'),
    confirm: true,
  })
  assert.equal(files[0].status, 'local')
  assert.equal(hash(await readFile(result.path)), files[0].sha256)
})
test('C03: corrupted remote, active or aliased source and incomplete checkpoint never removed', async (t) => {
  const { p, call, backup, files, destination, home } = await fixture(t)
  const done = await backup()
  assert.equal(done.status, 'completed', done.error)
  const req = { checkpoints: ['C1'] }
  p.runs[0].checkpoints[0].complete = false
  await assert.rejects(backup(), /Missing files/)
  assert.equal((await call('storage.plan', req)).reclaimable, 0)
  p.runs[0].checkpoints[0].complete = true
  p.runs[0].status = 'running'
  assert.equal((await call('storage.plan', req)).reclaimable, 0)
  p.runs[0].status = 'completed'
  const plan = await call('storage.plan', req)
  const apply = { ...req, fingerprint: plan.fingerprint, confirm: true }
  await link(files[0].path, path.join(home, 'alias'))
  await assert.rejects(call('storage.offload', apply), /shared/)
  const last = p.archives[0].files.at(-1).parts.at(-1)
  await writeFile(path.join(destination, '.mlm-archive', last.id), Buffer.alloc(last.size, 2))
  await assert.rejects(call('storage.offload', apply), /checksum/)
  for (const f of files) await access(f.path)
})
test('Report selection redacts secrets, backup requires a fresh preview, no writes on preview', async (t) => {
  const { p, call, destination } = await fixture(t)
  p.runs[0].config = { api_key: 'test-private-key', secret: 'test-secret', dropout: 0.3 }
  p.notes.push({ subject: 'R001', text: 'token=test-token' })
  const req = { include: 'metadata' }
  const plan = await call('drive.preview', req)
  assert.equal(plan.files.length, 0)
  assert.doesNotMatch(JSON.stringify(plan.report), /test-/)
  assert.equal(plan.report.runs[0].config.dropout, 0.3)
  p.runs[0].config.dropout = 0.4
  await assert.rejects(
    call('drive.backup', { ...req, fingerprint: plan.fingerprint, confirm: true }),
    /Preview changed/,
  )
  assert.deepEqual(await readdir(destination), [])
})
test('A partial receipt leaves missing state blocked until the full archive arrives', async (t) => {
  const { p, ctx, backup } = await fixture(t)
  Object.assign(p.runs[0].checkpoints[0], { resumable: true, inference: true })
  const second = project('Recovered')
  second.drive = p.drive
  const other = { ...ctx, read: () => structuredClone(second), edit: (fn) => fn(second) }
  const importReceipt = async (include) => {
    const transfer = await backup({ include })
    assert.equal(transfer.status, 'completed', transfer.error)
    const manifest = p.archives.find((a) => a.id === transfer.archive)
    const { fingerprint } = await handle(other, 'drive.recover.preview', { manifest })
    await handle(other, 'drive.recover', { manifest, fingerprint, confirm: true })
    return second.runs[0].checkpoints[0]
  }
  const initial = await importReceipt('metadata')
  assert.equal(initial.missing.length, 3)
  const partial = await importReceipt('weights')
  assert.deepEqual(partial.missing, ['optimizer.bin'])
  assert.equal(partial.complete, false)
  assert.equal(partial.resumable, false)
  const full = await importReceipt('full')
  assert.deepEqual(full.missing, [])
  assert.equal(full.complete, true)
  assert.equal(full.resumable, true)
  assert.equal(full.inference, true)
  assert.ok(full.files.every((f) => f.status === 'drive'))
})
test('C02: portable catalog reads manifests only, resolves concurrent revisions and fetches weights on demand', async (t) => {
  const { p, ctx, home, backup } = await fixture(t)
  p.notes.push({ id: 'n1', subject: 'R001', text: 'Initial' })
  const full = await backup()
  assert.equal(full.status, 'completed', full.error)
  const meta = await backup({ include: 'metadata' })
  const manifest = p.archives.find((z) => z.id === meta.archive)
  const second = project('Recovered')
  second.drive = p.drive
  const other = { ...ctx, read: () => structuredClone(second), edit: (fn) => fn(second) }
  const submit = async (manifest) => {
    const plan = await handle(other, 'drive.recover.preview', { manifest })
    return await handle(other, 'drive.recover', { manifest, fingerprint: plan.fingerprint, confirm: true })
  }
  const plan = await submit(manifest)
  assert.equal(plan.archives, 2)
  assert.equal(second.runs[0].checkpoints[0].files[0].status, 'drive')
  assert.equal(second.runs[0].checkpoints[0].files[0].path, undefined)
  assert.equal(second.archives[0].verified, false)
  p.notes.push({ id: 'n2', subject: 'R001', text: 'Remote interpretation', supersedes: 'n1' })
  second.notes.push({ id: 'n3', subject: 'R001', text: 'Local interpretation', supersedes: 'n1' })
  const update = await backup({ include: 'metadata' })
  const merged = await submit(p.archives.find((z) => z.id === update.archive))
  assert.equal(merged.conflicts, 1)
  assert.equal(second.notes.length, 2)
  await handle(other, 'drive.resolve', { id: second.portable.conflicts[0].id, choice: 'remote' })
  assert.equal(second.notes.at(-1).text, 'Remote interpretation')
  assert.equal(second.notes.at(-1).supersedes, 'n3')
  const branch = await handle(other, 'drive.branch', {
    checkpoint: 'C1',
    destination: path.join(home, 'new-machine'),
    confirm: true,
  })
  assert.equal(hash(await readFile(branch.path)), p.runs[0].checkpoints[0].files[0].sha256)
  assert.equal(second.runs[0].checkpoints[0].files[0].status, 'local')
  await assert.rejects(
    handle(other, 'drive.recover.preview', {
      manifest: { ...manifest, object: { ...manifest.object, sha256: 'f'.repeat(64) } },
    }),
    /checksum/,
  )
})
test('A09: simulated Drive uses verified parts, a bad final shard blocks publication, credentials stay transient', async (t) => {
  const { p, call, files, backup, wait } = await fixture(t)
  const objects = new Map()
  const secret = 'fake-bearer-token-for-test'
  t.mock.method(globalThis, 'fetch', async (url, req) => {
    assert.match(url, /^https:\/\/www\.googleapis\.com\//)
    assert.equal(req.headers.Authorization, 'Bearer ' + secret)
    if (url.includes('drive/v3/about?'))
      return Response.json({
        user: { emailAddress: 'test@example.invalid' },
        storageQuota: { limit: 1e9, usage: 40 },
      })
    if (url.includes('files/root?'))
      return Response.json({
        mimeType: 'application/vnd.google-apps.folder',
        capabilities: { canAddChildren: true },
      })
    if (req.method === 'POST') {
      const boundary = req.headers['Content-Type'].split('boundary=')[1]
      const header = 'Content-Type: application/octet-stream\r\n\r\n'
      const start = req.body.indexOf(header) + Buffer.byteLength(header)
      const end = req.body.length - Buffer.byteLength('\r\n--' + boundary + '--\r\n')
      const id = 'GoogleFile' + objects.size
      const data = Buffer.from(req.body.subarray(start, end))
      if (objects.size === 2) data[0] ^= 1
      objects.set(id, data)
      return Response.json({ id })
    }
    const id = url.split('/').at(-1).split('?')[0]
    assert.ok(objects.has(id))
    return new Response(objects.get(id))
  })
  const connection = await call('drive.connect', { provider: 'google', destination: 'root', token: secret })
  assert.equal(connection.available, 1e9 - 40)
  const preview = await call('drive.preview', { include: 'full', checkpoints: ['C1'] })
  assert.equal(preview.bytes, 230)
  assert.equal(objects.size, 0)
  const interrupted = await backup()
  assert.equal(interrupted.status, 'failed')
  assert.match(interrupted.error, /checksum mismatch/)
  assert.equal(p.archives.length, 0)
  await call('drive.control', { id: interrupted.id, action: 'retry' })
  const restored = await wait(interrupted.id)
  assert.equal(restored.status, 'completed', restored.error)
  assert.equal(p.archives[0].verified, true)
  await call('drive.disconnect')
  assert.equal((await call('drive.status')).connected, false)
  assert.ok(!JSON.stringify(p).includes(secret))
  assert.ok(files.every((f) => f.status === 'local'))
})
test('Paused restore resumes its private validated blocks and leaves no staging hard links', async (t) => {
  const { p, call, backup, wait, home } = await fixture(t)
  const done = await backup()
  const req = { archive: done.archive, destination: path.join(home, 'resumed'), confirm: true, bandwidth: 1 }
  const tr = await call('drive.restore', req)
  while (!p.transfers.at(-1).progress) await delay(10)
  await call('drive.control', { id: tr.id, action: 'pause' })
  const paused = await wait(tr.id)
  assert.equal(paused.status, 'paused')
  const staged = paused.staging
  assert.ok(staged)
  delete paused.bandwidth
  await call('drive.control', { id: tr.id, action: 'resume' })
  const complete = await wait(tr.id)
  assert.equal(complete.status, 'completed', complete.error)
  await assert.rejects(access(staged))
  assert.equal((await stat(complete.restored[0].path)).nlink, 1)
})
test('Storage automation needs a matching dry preview and connected destination', async (t) => {
  const { p, call } = await fixture(t)
  const settings = { include: 'metadata', select: 'best' }
  const plan = await call('drive.policy.preview', { settings })
  assert.equal(plan.bytes, 0)
  assert.equal(p.backupRule, undefined)
  await assert.rejects(call('drive.policy.enable', { settings }), /Review/)
  await call('drive.policy.enable', { settings, ruleFingerprint: plan.ruleFingerprint, confirm: true })
  assert.equal(p.backupRule.status, 'enabled')
  assert.equal(p.transfers.length, 0)
  await call('drive.policy.disable')
  assert.equal(p.backupRule, undefined)
})
test('ST-05: copy, verify, switch and roll back with originals and independent copies intact', async (t) => {
  const { p, call, home, files } = await fixture(t)
  const old = files.map((f) => ({ ...f }))
  const req = { checkpoints: ['C1'], destination: path.join(home, 'migrated') }
  const plan = await call('storage.migrate.preview', req)
  await assert.rejects(call('storage.migrate', { ...req, confirm: true }), /Review/)
  await assert.rejects(access(req.destination))
  const op = await call('storage.migrate', { ...req, confirm: true, fingerprint: plan.fingerprint })
  assert.equal(op.status, 'completed')
  assert.equal(op.progress, op.bytes)
  for (const [i, f] of files.entries()) {
    assert.notEqual(old[i].identity, f.identity)
    assert.equal(f.original.path, old[i].path)
    assert.equal(hash(await readFile(f.path)), old[i].sha256)
    assert.equal(hash(await readFile(old[i].path)), old[i].sha256)
  }
  await assert.rejects(call('storage.migrate.preview', req), /already exists/)
  p.runs[0].status = 'running'
  await assert.rejects(call('storage.rollback', { id: op.id, confirm: true }), /running/)
  p.runs[0].status = 'completed'
  const rollback = await call('storage.rollback', { id: op.id, confirm: true })
  assert.equal(rollback.status, 'rolled back')
  for (const [i, f] of files.entries()) {
    assert.equal(f.path, old[i].path)
    await access(f.alternative.path)
  }
})
test('ST-05: changed source invalidates migration review', async (t) => {
  const { call, files, home } = await fixture(t)
  const req = { checkpoints: ['C1'], destination: path.join(home, 'migrated') }
  const plan = await call('storage.migrate.preview', req)
  await writeFile(files[2].path, 'changed')
  await assert.rejects(
    call('storage.migrate', { ...req, confirm: true, fingerprint: plan.fingerprint }),
    /Source changed/,
  )
  await assert.rejects(access(req.destination))
})
test('Exact checkpoint joins and metric definitions survive report sanitization', async () => {
  const p = example(),
    r = p.runs[2],
    c = r.checkpoints[1]
  r.checkpoints.push({ ...c, id: 'C-other', step: c.step + 1 })
  r.points.push(
    { step: c.step + 20, epoch: c.epoch, values: { val_accuracy: 99 } },
    { epoch: c.epoch, values: { val_accuracy: 98 } },
  )
  const plan = await handle({ read: () => p }, 'drive.preview', { include: 'report', checkpoints: [c.id] })
  assert.equal(plan.report.metrics[0].key, 'val_accuracy')
  assert.equal(plan.report.notes[0].author, 'Codex')
  assert.deepEqual(
    plan.report.runs[0].points.map((q) => q.values.val_accuracy),
    [92.9],
  )
})

test('DRV-08: a reviewed standalone Google report is private until a separate reader grant', async (t) => {
  const { p, call, ctx } = await fixture(t)
  let report, name, permission
  const fileID = 'testStandaloneGoogleID'
  p.notes.push({ id: 'n1', subject: 'R001', text: 'Do not publish by default' })
  p.runs[0].name = '<script>alert(1)</script>'
  t.mock.method(globalThis, 'fetch', async (url, req) => {
    assert.match(url, /^https:\/\/www\.googleapis\.com\//)
    if (url.includes('/about?'))
      return Response.json({ user: { emailAddress: 'test@example.invalid' }, storageQuota: {} })
    if (url.includes('/files/root?'))
      return Response.json({
        mimeType: 'application/vnd.google-apps.folder',
        capabilities: { canAddChildren: true },
      })
    if (url.includes('/upload/')) {
      const boundary = req.headers['Content-Type'].split('boundary=')[1]
      const parts = req.body.toString().split('--' + boundary)
      const metadata = JSON.parse(parts[1].split('\r\n\r\n')[1].trim())
      assert.deepEqual(metadata.parents, ['root'])
      assert.equal(metadata.mimeType, 'text/html')
      name = metadata.name
      report = parts[2].slice(parts[2].indexOf('\r\n\r\n') + 4, -2)
      return Response.json({ id: fileID })
    }
    assert.ok(url.includes('/files/' + fileID))
    if (url.includes('/permissions?')) {
      assert.match(url, /sendNotificationEmail=false/)
      permission = JSON.parse(req.body)
      return Response.json({ id: 'Permission', role: 'reader', type: 'user' })
    }
    if (url.includes('alt=media')) return new Response(report)
    return Response.json({
      id: fileID,
      mimeType: 'text/html',
      ownedByMe: true,
      version: 1,
      name,
      shared: false,
    })
  })
  await call('drive.connect', { provider: 'google', destination: 'root', token: 'a-test-token' })
  const data = await call('drive.publish.preview', { runs: ['R001'] })
  assert.ok(data.html.includes('measurements'))
  assert.doesNotMatch(data.html, /<script|Do not publish|\.bin/)
  assert.equal(report, undefined)
  await assert.rejects(call('drive.publish', { runs: ['R001'], confirm: true }), /Review/)
  const saved = await call('drive.publish', { runs: ['R001'], confirm: true, fingerprint: data.fingerprint })
  assert.equal(report, data.html)
  assert.equal(permission, undefined)
  const args = { id: saved.id, recipient: 'viewer@example.invalid' }
  const share = await call('drive.share.preview', args)
  assert.equal(permission, undefined)
  await assert.rejects(
    handle({ ...ctx, human: false }, 'drive.share', {
      ...args,
      fingerprint: share.fingerprint,
      confirm: true,
    }),
    /human/,
  )
  await assert.rejects(
    call('drive.share', {
      ...args,
      recipient: 'other@example.invalid',
      fingerprint: share.fingerprint,
      confirm: true,
    }),
    /Review/,
  )
  await assert.rejects(
    call('drive.share', { ...args, role: 'writer', fingerprint: share.fingerprint, confirm: true }),
    /read-only/,
  )
  assert.equal(permission, undefined)
  await call('drive.share', { ...args, fingerprint: share.fingerprint, confirm: true })
  assert.deepEqual(permission, { type: 'user', role: 'reader', emailAddress: args.recipient })
  assert.equal(p.reports[0].grants.length, 1)
  assert.equal(p.archives.length, 0)
})

async function managedFixture(t) {
  const state = await fixture(t)
  const { call, files, home, backup } = state
  const contents = new Map()
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.match(url, /^https:\/\/www\.googleapis\.com\//)
    if (url.includes('/about?'))
      return Response.json({
        user: { emailAddress: 'simulated@example.invalid' },
        storageQuota: { limit: '10000000', usage: '0' },
      })
    if (url.includes('/files/root?'))
      return Response.json({
        mimeType: 'application/vnd.google-apps.folder',
        capabilities: { canAddChildren: true },
      })
    if (url.includes('/upload/')) {
      const boundary = init.headers['Content-Type'].split('boundary=')[1]
      const key = 'testDriveID' + contents.size
      const parts = init.body.toString('latin1').split('--' + boundary)
      const payload = parts[2].slice(parts[2].indexOf('\r\n\r\n') + 4, -2)
      contents.set(key, Buffer.from(payload, 'latin1'))
      return Response.json({ id: key })
    }
    const key = url.split('/').at(-1).split('?')[0]
    if (contents.has(key)) return new Response(contents.get(key))
    throw Error('Unexpected request ' + url)
  })
  await call('drive.connect', { provider: 'google', token: 'simulated-google-token', destination: 'root' })
  const result = await backup()
  assert.equal(result.status, 'completed', result.error)
  const unmanaged = await call('storage.budget.preview', { days: 0, budget: '0B' })
  assert.ok(unmanaged.items.every((i) => !i.eligible))
  const req = { checkpoints: ['C1'], destination: path.join(home, 'managed') }
  const { fingerprint } = await call('storage.migrate.preview', req)
  const job = await call('storage.migrate', { ...req, confirm: true, fingerprint })
  assert.equal(job.status, 'completed')
  const budget = files.reduce((s, f) => s + f.original.allocated, 0)
  const settings = { days: 0, budget, checkpoints: ['C1'] }
  const activate = async (extra) => {
    const options = { ...settings, ...extra }
    const plan = await call('storage.budget.preview', options)
    await call('storage.budget.enable', { ...options, fingerprint: plan.fingerprint, confirm: true })
    return plan
  }
  return { ...state, contents, activate, settings }
}
test('C03: reviewed managed offload leaves originals intact and allows fresh verified restore', async (t) => {
  const { activate, files, p, call, home, wait } = await managedFixture(t)
  const plan = await activate()
  assert.deepEqual(plan.selected, ['C1'])
  assert.equal(plan.shortfall, 0)
  const result = await call('storage.budget.run')
  assert.equal(result.bytes, plan.release)
  assert.equal(p.quarantine[0].status, 'offloaded')
  for (const f of files) {
    assert.equal(f.status, 'drive')
    await assert.rejects(access(f.path))
    assert.equal(hash(await readFile(f.original.path)), f.sha256)
  }
  const restored = await call('drive.restore', {
    archive: p.archives[0].id,
    destination: path.join(home, 'restored'),
    confirm: true,
  })
  const done = await wait(restored.id)
  assert.equal(done.status, 'completed', done.error)
  for (const f of files) assert.equal(hash(await readFile(f.path)), f.sha256)
  const stale = await call('storage.budget.run')
  assert.equal(stale.bytes, 0)
  for (const f of files) await access(f.path)
})
test('C03: constraints, a new star and a changed archive cannot silently relax protections', async (t) => {
  const { activate, files, p, call, contents } = await managedFixture(t)
  await activate({ budget: 1 })
  let result = await call('storage.budget.run')
  assert.ok(result.shortfall > 0)
  assert.equal(result.bytes, 0)
  await activate()
  p.runs[0].checkpoints[0].starred = true
  result = await call('storage.budget.run')
  assert.equal(result.bytes, 0)
  p.runs[0].checkpoints[0].starred = false
  p.settings.synchronizedRoots = [path.dirname(files[0].path)]
  assert.equal((await call('storage.budget.run')).bytes, 0)
  p.settings.synchronizedRoots = []
  contents.get(p.archives[0].files[0].parts[0].id)[0] ^= 1
  await assert.rejects(call('storage.budget.run'), /checksum/)
  assert.equal(p.archives[0].verified, false)
  for (const f of files) await access(f.path)
  await call('storage.budget.disable')
  await assert.rejects(call('storage.budget.run'), /Enable/)
})
test('C03: cross-project consumers block a managed copy and a replaced source is untouched', async (t) => {
  const { activate, files, ctx, call } = await managedFixture(t)
  await activate()
  ctx.workloads = () => [{ id: 'other', runs: [{ files: [files[0]], checkpoints: [] }] }]
  assert.equal((await call('storage.budget.run')).bytes, 0)
  ctx.workloads = () => []
  await writeFile(files[1].path, 'different')
  await assert.rejects(call('storage.budget.run'), /Source changed/)
  assert.equal(await readFile(files[1].path, 'utf8'), 'different')
})

test('CK-05 scenarios rank independent copies and distinguish estimates from protected savings', async (t) => {
  const { p, files, call } = await fixture(t)
  const item = async () => (await call('storage.plan', { checkpoints: ['C1'] })).items[0]
  const initial = await item()
  assert.equal(initial.restoreRateBps, null)
  assert.equal(initial.restoreSeconds, null)
  assert.equal(initial.options.find((o) => o.name === 'Optimizer state only').bytes, 100)
  assert.equal(initial.options.find((o) => o.name === 'Compression').bytes, null)
  assert.equal(initial.options[0].name, 'Older intermediate')
  assert.equal(initial.observedGpuHours, null)
  p.runs[0].gpuHours = 2.25
  p.runs[0].files.push({ ...files[0], id: 'alias' })
  assert.equal((await item()).options[0].name, 'Older intermediate')
  p.runs[0].files.push({ ...files[0], id: 'copy', path: 'other', identity: 'independent' })
  p.transfers.push({
    kind: 'restore',
    status: 'completed',
    verified: true,
    drive: p.drive,
    total: 200,
    created: new Date(1000).toISOString(),
    updated: new Date(3000).toISOString(),
  })
  for (const f of files) f.compression = { measured: true, sha256: f.sha256, compressedBytes: 10 }
  const row = await item()
  assert.equal(row.options[0].name, 'Verified duplicate')
  assert.equal(row.options[0].bytes, 30)
  assert.equal(row.options.find((o) => o.name === 'Compression').bytes, 200)
  assert.equal(row.restoreRateBps, 100)
  assert.equal(row.restoreSeconds, 3)
  assert.equal(row.observedGpuHours, 2.25)
  assert.equal(row.eligible, false)
  assert.equal((await call('storage.plan')).reclaimable, 0)
  files[0].compression.sha256 = 'wrong'
  assert.equal((await item()).options.find((o) => o.name === 'Compression').bytes, null)
})

test('metadata carries public question threads with reference-only sensitive evidence', async (t) => {
  const { p, call } = await fixture(t)
  p.notes.push(
    { id: 'q', subject: p.id, text: 'Question?', kind: 'question' },
    {
      id: 'a',
      subject: 'q',
      text: 'Answer',
      kind: 'finding',
      evidence: [
        { run_id: 'R001', kind: 'log', excerpt: 'PRIVATE' },
        { run_id: 'R001', kind: 'config', value: 'PRIVATE' },
        { run_id: 'R001', kind: 'evaluation', id: 'eval', score: 1, prompt: 'PRIVATE' },
        { run_id: 'R001', kind: 'checkpoint', id: 'C1', epoch: 1, metric: { raw: 'PRIVATE' } },
      ],
    },
    { id: 'private', subject: p.id, text: 'PRIVATE', private: true, kind: 'question' },
    { id: 'hidden', subject: 'private', text: 'PRIVATE' },
  )
  const { report } = await call('drive.preview', { include: 'metadata' })
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/)
  assert.equal(report.notes.find((n) => n.id === 'q').kind, 'question')
  const answer = report.notes.find((n) => n.id === 'a')
  assert.equal(answer.subject, 'q')
  assert.equal(answer.evidence[2].score, 1)
  assert.equal(answer.evidence[3].id, 'C1')
})
