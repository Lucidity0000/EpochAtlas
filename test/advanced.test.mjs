import test from 'node:test'
import assert from 'node:assert/strict'
import { axes, eligible, frontier, scale, galleryModel, galleryPreset, diagrams } from '../core/advanced.mjs'
import { open } from '../core/catalog.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { example } from '../core/example.mjs'

test('PLOT-04 · frozen gallery figures retain only selected axes, warnings, raw values and exact checkpoint links', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'gallery-'))
  let catalog = open(home)
  t.after(() => {
    catalog.close()
    rmSync(home, { recursive: true, force: true })
  })
  const ctx = catalog.context('transformer')
  ctx.edit((p) => {
    p.runs[0].observed.privateSample = 'omit-this-text'
    p.runs[0].observed.optimizer = 'Adam'
  })
  const runs = ctx.read().runs.map((r) => r.id)
  const expected = []
  for (const kind of diagrams) {
    const gallery = {
      kind,
      base: 'R005',
      weight: 30,
      'resource:gpuHours': 8,
      ...(kind === 'Heatmap' ? { x: 'factor:optimizer', y: 'factor:learning_rate' } : {}),
    }
    const options = { name: kind, runs, gallery, pinned: true }
    const live = await ctx.dispatch('plot.save', options)
    assert.equal(live.frozen, undefined)
    assert.ok(live.pinned)
    const frozen = await ctx.dispatch('plot.save', { ...options, freeze: true })
    assert.ok(!JSON.stringify(frozen).includes('omit-this-text'))
    assert.equal(frozen.frozen[2].values['metric:val_accuracy'], 94.8)
    assert.equal(frozen.frozen[2].checkpoints['metric:val_accuracy'], 'R006-E75')
    assert.ok(frozen.frozen[3].issues.includes('failed'))
    expected.push(frozen)
  }
  ctx.edit((p) => {
    p.runs = []
    p.metrics = []
  })
  catalog.close()
  catalog = open(home)
  const next = catalog.context('transformer')
  const saved = next.read().plots.filter((q) => q.frozen)
  assert.equal(saved.length, diagrams.length)
  for (const [i, q] of saved.entries()) {
    assert.deepEqual(q.frozen, JSON.parse(JSON.stringify(expected[i].frozen)))
    const restored = galleryModel(null, null, q.gallery, q)
    assert.equal(restored.kind, diagrams[i])
    assert.ok(restored.displayable && !restored.changed)
    assert.deepEqual(
      restored.shown.map((r) => r.run.id),
      ['R004', 'R005', 'R006'],
    )
    assert.equal(restored.tableAxes.find((a) => a.key === 'val_accuracy').value(restored.runs[2]), 94.8)
    if (restored.pareto) {
      assert.equal(restored.weight, 30)
      assert.equal(restored.rows[2].dominated, false)
    }
    const copy = await next.dispatch('plot.save', {
      copyFrom: q.id,
      freeze: true,
      pinned: true,
      name: 'Repinned',
    })
    assert.equal(copy.created, q.created)
    assert.deepEqual(copy.frozen, q.frozen)
  }
})

test('PLOT-04 · gallery selection rejects missing axes, invalid weights and unavailable data', () => {
  const p = example()
  const save = (gallery) => galleryPreset(p, { runs: p.runs.map((r) => r.id), gallery })
  assert.throws(() => save({ kind: 'Unknown' }), /diagram/)
  assert.throws(() => save({ kind: 'Radar', active: ['metric:missing'] }), /axes/)
  assert.throws(() => save({ kind: 'Pareto frontier', weight: -1 }), /weight/)
  assert.throws(() => save({ kind: 'Heatmap', x: 'factor:absent' }), /axes/)
  assert.throws(() => save({ kind: 'Heatmap', base: 'bogus' }), /axes/)
  assert.throws(() => save({ kind: 'Pareto frontier', 'resource:gpuHours': 0 }), /axes/)
})

test('Gallery axes read observed factors and preserve original score units', () => {
  const p = example()
  p.runs[0].config.dropout = 0.8
  const { outcomes, factors } = axes(p, p.runs)
  assert.deepEqual(factors.find((f) => f.key === 'dropout').values, [0.3])
  assert.equal(outcomes.find((a) => a.key === 'val_accuracy').unit, '%')
  assert.equal(scale([5, 5], 'max').normalize(5), 0.5)
  assert.equal(scale([3, 9], 'min').normalize(3), 1)
  assert.equal(scale([3, 9], 'min').normalize(9), 0)
  assert.equal(scale([null], 'min').normalize(null), undefined)
})
test('Pareto decisions respect ties, constraints, split mismatches and failures', () => {
  const p = example(),
    runs = p.runs
  const base = runs[1]
  const dominates = { ...base, id: 'cheap', gpuHours: 2 }
  const tie = { ...dominates, id: 'tie' }
  const mismatched = { ...base, id: 'different', gpuHours: 1, split: 'validation B' }
  runs.push(dominates, tie, mismatched)
  const { outcomes } = axes(p, runs)
  const x = outcomes.find((a) => a.key === 'gpuHours'),
    y = outcomes.find((a) => a.key === 'val_accuracy')
  const rows = eligible(p, runs, [x, y], base)
  const result = frontier(rows, x, y)
  assert.deepEqual(
    result.filter((r) => r.dominated === false).map((r) => r.run.id),
    ['R006', 'cheap', 'tie'],
  )
  assert.ok(result.find((r) => r.run.id === 'different').issues.includes('split mismatch'))
  assert.ok(result.find((r) => r.run.id === 'R007').issues.includes('failed'))
  const constrained = frontier(rows, x, y, { [x.id]: 4 }, 1)
  assert.deepEqual(
    constrained.filter((r) => r.dominated === false).map((r) => r.run.id),
    ['cheap', 'tie'],
  )
  assert.equal(constrained.find((r) => r.run.id === 'cheap').weighted, 1)
})
