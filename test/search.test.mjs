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
