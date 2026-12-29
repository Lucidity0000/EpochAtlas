import test from 'node:test'
import assert from 'node:assert/strict'
import { axes, eligible, frontier, scale } from '../core/advanced.mjs'
import { example } from '../core/example.mjs'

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
