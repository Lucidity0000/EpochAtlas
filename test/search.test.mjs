import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { open } from '../core/catalog.mjs'
import { example } from '../core/example.mjs'
import { findRecords } from '../core/search.mjs'

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-search-'))
  const db = open(home)
  t.after(() => {
    db.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  return { db, ctx: db.context('transformer'), agent: db.context('transformer', false) }
}

test('UI-01 · typed search ranks exact identifiers, filters categories and skips heavy data', () => {
  const p = example()
  p.plots.push({
    id: 'f',
    name: 'A frozen figure',
    get frozen() {
      assert.fail('Search loaded frozen observations')
    },
  })
  for (const r of p.runs) {
    Object.defineProperty(r, 'points', { get: () => assert.fail('Search loaded a run stream') })
    r.config.token = 'secret-sentinel'
    r.logs = 'log-sentinel'
  }
  const search = (query, kind, limit) => findRecords([p], { query, kind, limit })
  assert.equal(search('R006-e75').items[0].kind, 'Checkpoint')
  assert.equal(search('R006-e75').items[0].run, 'R006')
  assert.equal(search('Ｒ００６').items[0].kind, 'Run')
  assert.equal(search('epoch 75 longer').items[0].id, 'R006')
  assert.equal(search('r006 LOSS').total, 0)
  assert.equal(search('R006-e75-weights').items[0].kind, 'File')
  assert.equal(search('weights.safetensors').total, 8)
  const limited = search('safetensors', 'File', 2)
  assert.equal(limited.items.length, 2)
  assert.equal(limited.counts.File, 16)
  assert.equal(limited.total, 16)
  assert.equal(search('accuracy', 'Metric').items[0].id, 'val_accuracy')
  assert.equal(search('A frozen figure').items[0].kind, 'Plot')
  assert.equal(search('learning_rate=0.005').items[0].id, 'R007')
  assert.equal(search('extending').items[0].kind, 'Journal')
  assert.equal(search('sentinel').items.length, 0)
  assert.equal(search('  ').total, 0)
})
test('UI-01 · cross-project lookups are desktop-only and the CLI keeps its own project scope', async (t) => {
  const { db, ctx, agent } = fixture(t)
  const project = await ctx.dispatch('create', { name: 'Elsewhere' })
  await db.context(project.id).dispatch('note', { text: 'Unusual color regularizer' })
  const query = { query: 'Unusual regularizer' }
  const result = await ctx.dispatch('catalog.search', query)
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].project, project.id)
  await assert.rejects(agent.dispatch('catalog.search', query), /Permission denied/)
  assert.equal((await agent.dispatch('search', query)).matches.total, 0)
  const file = await agent.dispatch('search', { query: 'R006-E100-state' })
  assert.equal(file.matches.items[0].kind, 'File')
  assert.deepEqual(
    file.attempts.map((r) => r.id),
    ['R006'],
  )
  await ctx.dispatch('preferences', { current: 'transformer', view: 'Run', run: 'R006' })
  await ctx.dispatch('preferences', { current: 'transformer', view: 'Projects' })
  await ctx.dispatch('preferences', { current: project.id, view: 'Queue' })
  const recent = (await ctx.dispatch('preferences')).recent
  assert.equal(recent.transformer.run, 'R006')
  assert.equal(recent[project.id].view, 'Queue')
})

test('A11 · private revisions stay out of agent handoffs without reinstating an outdated finding', async (t) => {
  const { ctx, agent } = fixture(t)
  const previous = ctx.read().notes[0]
  await ctx.dispatch('note', {
    supersedes: previous.id,
    private: true,
    featured: true,
    text: 'Private wording sentinel',
    next: 'Private next step sentinel',
  })
  for (const action of ['context', 'search']) {
    const result = await agent.dispatch(action, { query: 'sentinel' })
    assert.doesNotMatch(JSON.stringify(result), /sentinel/)
    assert.equal(result.brief, '')
    assert.equal(result.notes.length, 0)
    assert.equal(result.history[0].id, previous.id)
  }
  const local = await ctx.dispatch('catalog.search', { query: 'sentinel' })
  assert.equal(local.total, 1)
  assert.match(local.items[0].detail, /Private/)
})

test('AG-03 · private configuration fields are excluded before matching and in status, citations and acknowledgments', async (t) => {
  const { ctx, agent } = fixture(t)
  ctx.edit((p) => {
    const r = p.runs[2]
    p.settings.permissions = { read: true, annotate: true }
    r.config = { ...r.config, token: 'old-token-sentinel', nested: { prompt: 'older-prompt-sentinel' } }
    r.command = 'train with command-sentinel'
    r.logs = 'console-sentinel'
    r.points[0].batch = { samples: [{ id: 'private-sample-sentinel' }] }
    r.points[0].values.loss_per_token = 0.4
  })
  await ctx.dispatch('correct', {
    run: 'R006',
    config: { lr: 0.05, prompt: 'prompt-sentinel', token: 'new-token-sentinel' },
    observed: { apiKey: 'new-key-sentinel', layers: 3 },
  })
  const note = await ctx.dispatch('note', {
    subject: 'R006',
    text: 'Source references',
    evidence: [
      { kind: 'config', run_id: 'R006', field: 'prompt', source: 'config' },
      { kind: 'log', run_id: 'R006', excerpt: 'console-sentinel' },
    ],
  })
  assert.equal(note.evidence[0].value, 'prompt-sentinel')
  const local = await ctx.dispatch('run.status', { run: 'R006' })
  assert.equal(local.config.prompt, 'prompt-sentinel')
  assert.equal(local.logs, 'console-sentinel')
  assert.equal(local.config.token, '[redacted]')
  assert.equal(local.observed.apiKey, '[redacted]')
  for (const action of ['context', 'run.status', 'search']) {
    const result = await agent.dispatch(action, { run: 'R006', query: 'sentinel' })
    assert.doesNotMatch(JSON.stringify(result), /sentinel/, action)
    if (action === 'search') {
      assert.equal(result.matches.total, 0)
      assert.deepEqual(result.attempts, [])
    }
    if (action === 'run.status') {
      assert.equal(result.config.lr, 0.05)
      assert.equal(result.observed.layers, 3)
      assert.equal(result.points[0].values.val_accuracy, 78.1)
      assert.equal(result.points[0].values.loss_per_token, 0.4)
    }
  }
  const answer = await agent.dispatch('note', {
    text: 'Checked the original setting',
    evidence: [{ kind: 'config', run_id: 'R006', field: 'prompt' }],
  })
  assert.equal(answer.evidence[0].value, '[redacted]')
  assert.equal(ctx.read().notes.at(-1).evidence[0].value, '[redacted]')
  const record = await agent.dispatch('run.register', {
    experiment: 'write check',
    config: { prompt: 'private-sentinel' },
  })
  assert.doesNotMatch(JSON.stringify(record), /sentinel/)
  ctx.edit((p) => {
    p.settings.permissions = { read: false, annotate: true }
  })
  const ack = await agent.dispatch('run.metric', { run: record.id, epoch: 1, values: { loss: 0.25 } })
  assert.deepEqual(ack, { ok: true, id: record.id, status: 'running', created: record.created })
  await assert.rejects(agent.dispatch('run.status', { run: record.id }), /Permission denied/)
  const own = await ctx.dispatch('run.status', { run: record.id })
  assert.equal(own.points[0].values.loss, 0.25)
  assert.equal(own.config.prompt, 'private-sentinel')
})
