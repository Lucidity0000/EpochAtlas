import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { open } from '../core/catalog.mjs'
import {
  best,
  calculate,
  compare,
  compareCheckpoints,
  evidenceCheckpoint,
  exact,
  latest,
  metric,
  predictions,
  rank,
  rowsFor,
  resultCheckpoint,
  score,
  storageUsage,
  statistics,
  trials,
  csv,
} from '../core/analytics.mjs'
import { example } from '../core/example.mjs'
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'mlm-test-'))
  const catalog = open(home)
  t.after(() => {
    catalog.close()
    rmSync(home, { recursive: true, force: true })
  })
  return { catalog, home, ctx: catalog.context('transformer') }
}

test('UI-01 · location totals count physical copies only once and preserve unknown sizes', async (t) => {
  const { ctx } = fixture(t)
  const [summary] = await ctx.dispatch('list', { volumes: true })
  assert.deepEqual(summary.volumes, [
    { name: 'Windows', bytes: 19.2e9 },
    { name: 'WSL Ubuntu', bytes: 57.6e9 },
  ])
  assert.equal(summary.bytes, 76.8e9)
  const file = { identity: '1:1', status: 'local', size: 12, allocated: 16, volume: '/mnt/d' }
  const runs = [
    { files: [file, { ...file, identity: '1:2', status: 'offline' }], checkpoints: [] },
    {
      files: [{ ...file, identity: '1:3', volume: '/mnt/c' }],
      checkpoints: [{ files: [{ ...file, path: 'alias' }] }],
    },
  ]
  assert.deepEqual(storageUsage(runs), {
    bytes: 32,
    volumes: [
      { name: '/mnt/d', bytes: 16 },
      { name: '/mnt/c', bytes: 16 },
    ],
  })
  runs[1].files.push({ id: 'x', volume: '/mnt/c', status: 'local' })
  assert.deepEqual(storageUsage(runs), {
    bytes: null,
    volumes: [
      { name: '/mnt/d', bytes: 16 },
      { name: '/mnt/c', bytes: null },
    ],
  })
})

test('UI-02 · dashboard links refer to exact observations and rank ties by run ID', () => {
  const p = example(),
    r = p.runs[2],
    m = metric(p),
    e = p.notes[0].evidence[1]
  assert.equal(resultCheckpoint(r, m).id, 'R006-E75')
  assert.equal(resultCheckpoint(r, { ...m, aggregation: 'mean' }), undefined)
  assert.equal(evidenceCheckpoint(p, r, e).id, 'R006-E75')
  for (const mismatch of [{ epoch: 76 }, { step: 100 }, { value: 94.7 }, { version: 4 }])
    assert.equal(evidenceCheckpoint(p, r, { ...e, ...mismatch }), undefined)
  r.points.push({ ...r.points.find((pt) => pt.epoch === 75), values: { val_accuracy: 94.6 } })
  assert.equal(evidenceCheckpoint(p, r, e), undefined)
  assert.equal(resultCheckpoint(r, m).id, 'R006-E75')
  r.points.push({ checkpoint: 'R006-E100', epoch: 100, values: { val_accuracy: 94.8 } })
  assert.equal(resultCheckpoint(r, m), undefined)
  p.runs.push({ ...r, id: 'R001' })
  assert.equal(rank(p)[0].id, 'R001')
})
test('A03 · change the preferred measure and search the interpretation with persistent view state', async (t) => {
  const { ctx, home } = fixture(t)
  const search = await ctx.dispatch('search', { query: 'extending training' })
  assert.deepEqual(
    search.attempts.map((r) => r.id),
    ['R006'],
  )
  assert.equal(search.attempts[0].parent, 'R005')
  let p = ctx.read(),
    r = p.runs.find((r) => r.id === 'R006')
  assert.equal(best(r, metric(p)).epoch, 75)
  await ctx.dispatch('project.update', { metric: 'val_macro_f1' })
  await ctx.dispatch('preferences', { view: 'Run', run: r.id, dark: true, current: p.id })
  const reopened = open(home)
  try {
    const fresh = reopened.context(p.id)
    p = fresh.read()
    assert.equal((await fresh.dispatch('preferences')).run, 'R006')
    assert.equal(best(r, metric(p)).epoch, 100)
    assert.equal(latest(r).epoch, 100)
  } finally {
    reopened.close()
  }
})
test('A04 · comparison, zero baseline, unknowns and incompatible evaluation protocols', () => {
  const p = example(),
    ids = ['R005', 'R006'],
    check = () => compare(p, ids)[1]
  assert.equal(check().change, '+1.2 percentage points')
  assert.equal(check().comparable, true)
  assert.equal(rank(p)[0].id, 'R006')
  p.runs[2].split = 'validation B'
  assert.deepEqual(check().warnings, ['split mismatch'])
  assert.equal(rank(p)[0].id, 'R005')
  p.runs[2].split = p.runs[1].split
  p.runs[2].points[1].evaluation = 'v2'
  assert.equal(check().comparable, false)
  delete p.runs[2].points[1].evaluation
  delete p.runs[2].preprocessing
  assert.equal(check().comparable, false)
  for (const pt of p.runs[1].points) pt.values.val_accuracy = 0
  assert.equal(check().relative, null)
})
test('MET-03 · compare the selected checkpoints, including two states of one run', async (t) => {
  const { ctx } = fixture(t),
    checkpoints = ['R006-E75', 'R006-E100']
  const rows = await ctx.dispatch('compare', { checkpoints })
  assert.equal(rows[0].value, 94.8)
  assert.equal(rows[1].value, 94.5)
  assert.equal(rows[1].change, '-0.3 percentage points')
  assert.equal(rows[1].checkpoint, 'R006-E100')
  assert.equal(rows[1].run, 'R006')
  const switched = await ctx.dispatch('compare', {
    checkpoints,
    baseline: 'R006-E100',
    metric: 'val_macro_f1',
  })
  assert.equal(switched[0].delta, -0.4)
  assert.equal(switched[0].unit, '%')
  await assert.rejects(ctx.dispatch('compare', { checkpoints, runs: ['R006'] }), /either run IDs/)
  await assert.rejects(ctx.dispatch('compare', { checkpoints, baseline: 'R006' }), /Unknown checkpoint/)
})
test('MET-02, MET-03 · disambiguate exact points and preserve missing, stale and non-finite states', () => {
  const p = example(),
    r = p.runs[2],
    cp = r.checkpoints[2]
  r.checkpoints.push({ ...cp, id: 'other' })
  const compare = (id) => compareCheckpoints(p, [id], 'R006-E75')[0]
  r.points.push({ step: cp.step, epoch: 75, values: { val_accuracy: 100 } })
  assert.equal(compare('other').state, 'missing')
  r.points.push({ checkpoint: 'other', values: { val_accuracy: 11 }, stale: true })
  assert.equal(compare('other').state, 'stale')
  r.points.push({ checkpoint: 'other', values: { val_accuracy: 'NaN' } })
  assert.equal(compare('other').state, 'non-finite')
  const obs = (value) => ({ checkpoint: 'other', values: { val_accuracy: value } })
  r.points.push(obs(90), obs(96))
  p.metrics[0].aggregation = 'mean'
  const result = compare('other')
  assert.equal(result.value, 93)
  assert.equal(result.observations, 2)
  assert.equal(result.comparable, true)
  r.points.push({ ...obs(80), split: 'test' })
  assert.equal(compare('other').comparable, false)
  assert.ok(compare('other').warnings.includes('observation split mismatch'))
  p.runs[0].checkpoints.push({ ...cp, id: 'other' })
  assert.throws(() => compare('other'), /Ambiguous/)
})
test('A05, A10 · offline chart selection uses exact checkpoint IDs, immutable figures and safe CSV', async (t) => {
  const { ctx } = fixture(t),
    p = ctx.read()
  const query = {
    runs: ['R006'],
    checkpoints: ['R006-E75', 'R006-E100'],
    x: 'epoch',
    metrics: p.metrics.map((m) => m.key),
  }
  const rows = rowsFor(p, query)
  assert.deepEqual(
    rows.map((v) => v.value),
    [94.8, 0.172, 92.3, 94.5, 0.196, 92.7],
  )
  assert.ok(csv(rows).includes('R006-E75'))
  assert.ok(csv([{ run: '=cmd()' }]).includes("'=cmd()"))
  const plot = await ctx.dispatch('plot.save', { ...query, freeze: true })
  ctx.edit((p) => (p.runs[2].points = []))
  assert.deepEqual(ctx.read().plots[0].frozen, plot.frozen)
  assert.equal((await ctx.dispatch('plot', query)).length, 0)
  const r = p.runs[2],
    cp = r.checkpoints[2]
  r.points = [{ epoch: 75, step: cp.step + 1, values: { val_accuracy: 100 } }]
  assert.equal(exact(r, cp, 'val_accuracy'), undefined)
  assert.equal(rowsFor(p, query).length, 0)
})
test('The journal honors the project brief checkbox on new entries and revisions', async (t) => {
  const { catalog, ctx } = fixture(t)
  const study = await ctx.dispatch('create', { name: 'Journal' })
  const notes = catalog.context(study.id)
  await notes.dispatch('note', { text: 'Scratch note', featured: false })
  assert.equal(notes.read().brief, '')
  const brief = await notes.dispatch('note', { text: 'Result', next: 'Repeat', featured: true })
  const other = await notes.dispatch('note', { text: 'Result', featured: false })
  await notes.dispatch('note', { text: 'Different finding', supersedes: other.id })
  assert.equal(notes.read().featured, brief.id)
  await notes.dispatch('note', { text: 'Withdrawn result', supersedes: brief.id, featured: false })
  const project = notes.read()
  assert.equal(project.brief, '')
  assert.equal(project.next, '')
  assert.equal(project.featured, undefined)
  assert.equal(project.notes.at(-1).supersedes, brief.id)
})
test('A11 · correction supersedes a conclusion in the handoff and keeps original evidence', async (t) => {
  const { catalog, ctx } = fixture(t)
  const agent = catalog.context('transformer', false, 'Codex', 'mcp')
  await assert.rejects(agent.dispatch('note', { text: 'Unapproved' }), /Permission/)
  await ctx.dispatch('project.update', { settings: { permissions: { read: true, annotate: true } } })
  const first = ctx.read().notes[0]
  const revision = await ctx.dispatch('note', {
    text: 'Verify the validation split.',
    supersedes: first.id,
    next: 'Re-evaluate',
  })
  const handoff = await agent.dispatch('context')
  assert.equal(handoff.brief, revision.text)
  assert.equal(handoff.next, 'Re-evaluate')
  assert.equal(handoff.notes[0].evidence[1].value, 94.8)
  assert.equal(handoff.history[0].id, first.id)
  await assert.rejects(agent.dispatch('note', { text: 'Override', supersedes: revision.id }), /protected/)
  await assert.rejects(
    agent.dispatch('note', {
      text: 'Unmeasured',
      evidence: [{ run_id: 'R006', metric: 'val_loss', epoch: 73 }],
    }),
    /not found/,
  )
  await assert.rejects(agent.dispatch('storage.offload', {}), /Permission/)
  const log = await ctx.dispatch('activity')
  assert.ok(log.some((e) => e.actor === 'Codex' && e.outcome === 'error'))
})
test('B01 · declared setting, unverified value, and confounding are distinguished', () => {
  const base = { config: { dropout: 0.1, lr: 0.01 } }
  const run = { config: { dropout: 0.3, lr: 0.01 }, observed: { dropout: 0.1 } }
  assert.equal(trials(run, base)[0].status, 'untested')
  delete run.observed
  assert.equal(trials(run, base)[0].status, 'unverified')
  run.observed = run.config
  run.config.lr = 0.001
  assert.equal(trials(run, base)[0].status, 'confounded')
})
test('B03 · stable sample join, 40 improvements, 20 regressions and unmatched data', () => {
  const a = Array.from({ length: 1000 }, (_, id) => ({
    id,
    version: 'v1',
    expected: true,
    prediction: id >= 40,
  }))
  const b = a.map((r) => ({ ...r, prediction: r.id < 40 || r.id >= 60 }))
  const diff = predictions(a, b.reverse())
  const better = diff.filter((r) => r.status === 'Newly correct')
  const worse = diff.filter((r) => r.status === 'Newly incorrect')
  assert.equal(better.length, 40)
  assert.equal(worse.length, 20)
  assert.equal((100 * (better.length - worse.length)) / diff.length, 2)
  b[0].version = 'v2'
  assert.equal(predictions(a, b).filter((r) => r.status === 'Unmatched').length, 2)
})
test('B04 · a proposed variation, three seed results, aggregate and question evidence', async (t) => {
  const { ctx } = fixture(t),
    config = { dropout: 0.3, lr: 0.005 },
    data = ctx.read()
  const q = await ctx.dispatch('note', { kind: 'question', text: 'Does dropout help?' })
  const plan = await ctx.dispatch('queue.propose', { config, baseline: data.baseline })
  assert.deepEqual(plan.config, config)
  const ids = []
  for (const seed of [11, 12, 13]) {
    const run = await ctx.dispatch('run.register', { seed, config })
    ids.push(run.id)
    await ctx.dispatch('run.metric', { run: run.id, epoch: 1, values: { val_accuracy: 80 + seed } })
    await ctx.dispatch('run.finalize', { run: run.id })
  }
  const stats = statistics(
    ctx.read().runs.filter((r) => ids.includes(r.id)),
    metric(data),
  )
  assert.equal(stats.n, 3)
  assert.equal(stats.mean, 92)
  assert.equal(stats.sd, 1)
  const note = await ctx.dispatch('note', {
    kind: 'conclusion',
    subject: q.id,
    text: 'Check matched baselines',
    evidence: ids.map((run_id) => ({ run_id, metric: data.metric })),
  })
  assert.deepEqual(
    note.evidence.map((e) => e.value),
    [91, 92, 93],
  )
})
test('Calculated fields never execute input, preserve missing data and version changes', async (t) => {
  const { ctx } = fixture(t),
    item = {
      key: 'reward',
      name: 'Reward',
      direction: 'max',
      precision: 2,
      formula: 'val_accuracy - 10 * val_loss',
    }
  assert.throws(() => calculate('process.exit(1)', {}))
  assert.equal(calculate('1 / 0', {}), null)
  assert.equal(calculate('x+y', { x: 1 }), null)
  await ctx.dispatch('metric', item)
  const p = ctx.read()
  assert.equal(+score(p.runs[2], item).toFixed(2), 93.08)
  await ctx.dispatch('metric', { ...item, formula: 'val_accuracy/2' })
  assert.equal(ctx.read().metricHistory[0].formula, item.formula)
  await assert.rejects(ctx.dispatch('metric', { ...item, key: 'val_accuracy' }))
})
test('Rerun tolerance is auditable and later failures preserve an earlier verification', async (t) => {
  const { ctx } = fixture(t)
  ctx.edit((p) => {
    const r = structuredClone(p.runs[2])
    r.id = 'R008'
    p.runs.push(r)
  })
  const request = { run: 'R006', repeat: 'R008', tolerance: 0.25, metric: 'val_accuracy' }
  assert.equal((await ctx.dispatch('verify', request)).status, 'Exact match')
  assert.equal((await ctx.dispatch('verify', { ...request, repeat: 'R007' })).status, 'Inconclusive')
  assert.equal(ctx.read().runs[2].verification.status, 'Exact match')
  assert.equal(ctx.read().runs[2].checks.length, 2)
})
