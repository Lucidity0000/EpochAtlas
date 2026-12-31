import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, rm, mkdir, readFile, readdir, writeFile, symlink, rename } from 'node:fs/promises'
import { project } from '../core/example.mjs'
import { handle } from '../core/archive.mjs'
import { hash } from '../core/archive-store.mjs'

async function linked(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mlm-sync-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const destination = path.join(root, 'drive')
  await mkdir(destination)
  const app = async (label) => {
    const p = project(label)
    const ctx = { read: () => structuredClone(p), edit: (f) => f(p), event() {}, human: true, home: root }
    const call = (act, args) => handle(ctx, act, args)
    await call('drive.connect', { destination })
    const enable = async (origin) => {
      const { fingerprint } = await call('drive.sync.preview', { origin })
      return call('drive.sync.enable', { origin, fingerprint, confirm: true })
    }
    return { p, call, enable }
  }
  const a = await app('A'),
    b = await app('B')
  const data = Buffer.from('example-state')
  const f = {
    id: 'f1',
    name: 'weights.pt',
    role: 'weights',
    path: '/private/native/location/weights.pt',
    sha256: hash(data),
    size: data.length,
    status: 'local',
  }
  a.p.runs.push({
    id: 'R01',
    files: [],
    status: 'completed',
    config: { dropout: 0.3, secret: 'token123', input: '/path/to/private/train' },
    points: [{ epoch: 1, values: { accuracy: 57 } }],
    checkpoints: [{ id: 'C01', complete: true, files: [f] }],
  })
  a.p.notes.push({ id: 'n1', subject: 'R01', text: 'First note' })
  return { root, destination, a, b, data }
}

test('Explicit sync publishes metadata only, converges, retains note conflicts and avoids copies of private paths', async (t) => {
  const { a, b, destination } = await linked(t)
  const preview = await a.call('drive.sync.preview')
  assert.doesNotMatch(JSON.stringify(preview.report), /token123|private/)
  assert.deepEqual(await readdir(destination), [])
  await assert.rejects(a.call('drive.sync.enable', { fingerprint: 'wrong', confirm: true }), /Review/)
  const first = await a.enable()
  assert.equal(first.sent, 1)
  const second = await b.enable(a.p.id)
  assert.equal(second.received, 1)
  assert.equal(second.sent, 0)
  assert.equal(b.p.runs[0].checkpoints[0].files[0].status, 'missing')
  assert.equal(b.p.runs[0].checkpoints[0].files[0].path, undefined)
  assert.equal(b.p.runs[0].config.dropout, 0.3)
  assert.equal(b.p.runs[0].points.length, 1)
  a.p.runs[0].points.push({ epoch: 1, values: { accuracy: 57 } })
  a.p.notes.push({ id: 'n2', text: 'A correction', subject: 'R01', supersedes: 'n1' })
  b.p.notes.push({ id: 'n3', text: 'B correction', subject: 'R01', supersedes: 'n1' })
  assert.equal((await a.call('drive.sync.now')).sent, 1)
  assert.equal((await b.call('drive.sync.now')).conflicts, 1)
  assert.equal(b.p.runs[0].points.length, 2)
  assert.equal((await a.call('drive.sync.now')).conflicts, 1)
  assert.equal(a.p.runs[0].points.length, 2)
  assert.equal((await b.call('drive.sync.now')).received, 0)
  await b.call('drive.resolve', { id: b.p.portable.conflicts[0].id, choice: 'remote' })
  assert.equal(b.p.notes.at(-1).text, 'A correction')
  await b.call('drive.sync.disable')
  await assert.rejects(b.call('drive.sync.now'), /Enable/)
  assert.equal(b.p.runs.length, 1)
})
test('Sync keeps observation protocol, stale data and equal readings without duplicating them on replay', async (t) => {
  const { a, b } = await linked(t)
  const source = a.p.runs[0]
  await a.enable()
  await b.enable(a.p.id)
  source.metricVersions = { accuracy: 2 }
  source.mixedMetrics = ['accuracy']
  const reading = {
    epoch: 1,
    values: { accuracy: 57 },
    split: 'test',
    stale: true,
    versions: { accuracy: 2 },
  }
  source.points.push(reading, structuredClone(reading), {
    ...reading,
    id: 'reading-3',
    dataset: 'D',
    evaluation: 'v2',
  })
  await a.call('drive.sync.now')
  await b.call('drive.sync.now')
  source.points.push({ epoch: 2, values: { accuracy: 89 } })
  await a.call('drive.sync.now')
  await b.call('drive.sync.now')
  await a.call('drive.sync.now')
  const target = b.p.runs[0]
  assert.equal(source.points.length, 5)
  assert.deepEqual(
    target.points,
    source.points.map(({ dataset, split, evaluation, ...pt }, sourceIndex) => ({
      ...pt,
      sourceIndex,
      protocolMismatches: Object.entries({ dataset, split, evaluation })
        .filter(([, v]) => v != null)
        .map(([k]) => k),
    })),
  )
  assert.deepEqual(target.metricVersions, source.metricVersions)
  assert.deepEqual(target.mixedMetrics, source.mixedMetrics)
})
test('Sync after a disconnect preserves offline changes, records deletions, and never removes another device’s file', async (t) => {
  const { a, b, destination } = await linked(t)
  await a.enable()
  await b.enable(a.p.id)
  await b.call('drive.disconnect')
  b.p.notes.push({ id: 'offline', text: 'Offline finding', subject: 'R01' })
  await assert.rejects(b.call('drive.sync.now'), /Connect/)
  assert.match(b.p.catalogSync.status, /Unavailable/)
  await b.call('drive.connect', { destination })
  await b.call('drive.sync.now')
  await a.call('drive.sync.now')
  assert.equal(a.p.notes.at(-1).text, 'Offline finding')
  b.p.notes = b.p.notes.filter((n) => n.id !== 'offline')
  await b.call('drive.sync.now')
  await a.call('drive.sync.now')
  assert.equal(a.p.portable.deletions[0].target, 'note:offline')
  assert.ok(a.p.notes.some((n) => n.id === 'offline'))
  assert.equal(a.p.runs[0].checkpoints[0].files[0].status, 'local')
})
test('Local root mapping rejects changed and ambiguous matches and attaches only uniquely verified content', async (t) => {
  const { a, b, root, data } = await linked(t)
  await a.enable()
  await b.enable(a.p.id)
  const dir = path.join(root, 'new-root')
  await mkdir(dir)
  const file = path.join(dir, 'renamed.pt')
  await writeFile(file, data)
  const args = { root: dir, run: 'R01' }
  const plan = await b.call('drive.map.preview', args)
  assert.equal(plan.matches.length, 1)
  await writeFile(path.join(dir, 'duplicate.pt'), data)
  const two = await b.call('drive.map.preview', args)
  assert.deepEqual(two.ambiguous, ['weights.pt'])
  await assert.rejects(
    b.call('drive.map', { ...args, confirm: true, fingerprint: plan.fingerprint }),
    /Review/,
  )
  await rename(path.join(dir, 'duplicate.pt'), path.join(root, 'outside.pt'))
  await symlink(dir, path.join(dir, 'loop'), 'junction')
  await b.call('drive.map', { ...args, confirm: true, fingerprint: plan.fingerprint })
  const cp = b.p.runs[0].checkpoints[0]
  assert.equal(cp.files[0].path, file)
  assert.equal(cp.complete, true)
  assert.equal(cp.files[0].status, 'local')
  assert.deepEqual(await readFile(file), data)
  await b.call('drive.sync.now')
  await a.call('drive.sync.now')
  assert.notEqual(a.p.runs[0].checkpoints[0].files[0].path, file)
})
test('A damaged revision can never replace local metadata', async (t) => {
  const { a, b, destination } = await linked(t)
  await a.enable()
  const folder = path.join(destination, '.mlm-archive')
  const parts = (await readdir(folder)).filter((f) => f.endsWith('.part'))
  await writeFile(path.join(folder, parts[0]), 'corruption')
  await assert.rejects(b.enable(a.p.id), /mismatch/)
  assert.equal(b.p.runs.length, 0)
  assert.equal(b.p.notes.length, 0)
})

test('Two SQLite catalogs exchange notes without losing nonfinite data or duplicating historical observations', async (t) => {
  const { open } = await import('../core/catalog.mjs')
  const root = await mkdtemp(path.join(os.tmpdir(), 'mlm-portable-roundtrip-'))
  const destination = path.join(root, 'archive')
  await mkdir(destination)
  const first = open(path.join(root, 'a')),
    second = open(path.join(root, 'b'))
  t.after(async () => {
    first.close()
    second.close()
    await rm(root, { recursive: true, force: true })
  })
  const a = first.context('transformer')
  const b = second.context((await second.context('transformer').dispatch('create', { name: 'Replica' })).id)
  const original = a.read().runs.map((r) => r.points)
  for (const c of [a, b]) {
    await c.dispatch('drive.connect', { destination })
    const origin = a.read().id
    const { fingerprint } = await c.dispatch('drive.sync.preview', { origin })
    await c.dispatch('drive.sync.enable', { origin, fingerprint, confirm: true })
  }
  assert.equal(b.read().runs.find((r) => r.id === 'R007').points[0].values.val_loss, 'NaN')
  await b.dispatch('note', { subject: 'R006', text: 'Run extension' })
  await b.dispatch('drive.sync.now')
  await a.dispatch('drive.sync.now')
  assert.equal(a.read().notes.at(-1).text, 'Run extension')
  assert.deepEqual(
    a.read().runs.map((r) => r.points),
    original,
  )
})

test('Metadata and sync omit private evaluations, dataset records, batch attribution, judge data, arguments and logs', async (t) => {
  const { a } = await linked(t)
  const p = a.p,
    r = p.runs[0]
  const secret = 'PVT-DO-NOT-EXPORT'
  p.datasets = [{ name: 'private', file: { name: secret, path: '/home/' + secret } }]
  p.evaluations = [
    {
      id: 'evaluation',
      judge: { threshold: secret },
      answers: secret,
      prompts: [{ prompt: secret }],
      result: { key: secret },
    },
  ]
  p.jobs = [{ argv: ['--token', secret], manifest: { files: [{ path: secret }] }, logs: secret }]
  r.command = 'python eval.py --token ' + secret
  r.manifest = p.jobs[0].manifest
  r.dataset = '/private/' + secret + '/dataset.json'
  r.config = {
    optimizer: 'AdamW',
    epochs: 10,
    judge: { temperature: 42, prompt: secret },
    promptSet: secret,
    argv: [secret],
    inputs: [secret],
    env: { VALUE: secret },
    nested: { dropout: 0.3, secret },
    manifest: { rev: secret },
    dataset: [{ question: secret, expected: secret }],
  }
  r.observed = {
    args: secret,
    output: secret,
    expected: secret,
    answer: secret,
    environment: { VALUE: secret },
    dropout: 0.3,
  }
  r.corrections = [{ previous: { command: secret }, changes: { args: secret } }]
  r.logs = 'private logs ' + secret
  r.points.push({
    id: 'eval',
    epoch: 4,
    values: { prompt_exact_match: 75 },
    batch: { samples: [{ id: secret }] },
  })
  p.metrics.push({ key: 'prompt_exact_match', name: 'Prompt exact match', unit: '%', direction: 'max' })
  p.notes.push({
    id: 'n4',
    subject: r.id,
    text: 'Completed with --token ' + secret,
    evidence: [{ run_id: r.id, metric: 'prompt_exact_match', value: 75, excerpt: secret }],
  })
  for (const command of ['drive.preview', 'drive.sync.preview']) {
    const { report } = await a.call(command, { include: 'metadata' })
    assert.doesNotMatch(JSON.stringify(report), /PVT-DO-NOT-EXPORT|temperature|promptSet|judge|argv/)
    assert.equal(report.runs[0].points.at(-1).values.prompt_exact_match, 75)
    assert.equal(report.runs[0].config.optimizer, 'AdamW')
    assert.equal(report.runs[0].observed.dropout, 0.3)
  }
})
