import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { open } from '../core/catalog.mjs'
import {
  best,
  compare,
  compareCheckpoints,
  csv,
  evidenceCheckpoint,
  exact,
  matchedSeeds,
  metric,
} from '../core/analytics.mjs'
import { example } from '../core/example.mjs'
import { plotRows } from '../core/plotData.mjs'
import { reportHTML } from '../core/report.mjs'

test('Offline HTML retains a split mismatch on the winning observation', () => {
  const p = example()
  const q = { kind: 'line', runs: ['R005', 'R006'], metrics: ['val_accuracy'], x: 'epoch' }
  const candidate = p.runs.find((r) => r.id === 'R006')
  candidate.points.find((pt) => pt.epoch === 75).split = 'private-test-split'
  const [result] = compare(p, [candidate.id], 'R005')
  assert.equal(result.comparable, false)
  assert.deepEqual(result.warnings, ['observation split mismatch'])

  const render = (q) =>
    reportHTML(
      { p, q, rows: plotRows(p, q), svg: '<svg/>', timestamp: '2026-01-01T00:00:00Z' },
      { compare: true, baseline: 'R005' },
    )
  const html = render(q)
  assert.doesNotMatch(html + csv(plotRows(p, q)), /private-test-split/)
  const row = html.match(/<tr><td>R006<\/td>.*?<\/tr>/)?.[0]
  assert.ok(row, 'Expected an R006 comparison row in the report')
  assert.match(row, /observation split mismatch/, 'The exported comparison lost the split warning')
  assert.doesNotMatch(row, /Comparable|percentage points/, 'An ineligible score has no reportable gain')
  const filtered = render({ ...q, checkpoints: ['R005-E50', 'R006-E100'] })
  assert.doesNotMatch(filtered, /observation split mismatch/)
  assert.match(filtered, /\+1.3 percentage points/)
})

test('Frozen comparisons retain the selected protocol evidence after run pruning', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'atlas-report-'))
  const db = open(home)
  t.after(async () => {
    db.close()
    await rm(home, { recursive: true, force: true })
  })
  const ctx = db.context('transformer')
  ctx.edit((p) => {
    for (const r of p.runs) r.dataset = 'private-v1'
    p.runs.find((r) => r.id === 'R004').dataset = 'private-v2'
    p.runs.find((r) => r.id === 'R006').points[0].split = 'private-split'
  })
  const plot = await ctx.dispatch('plot.save', {
    runs: ['R004', 'R005', 'R006'],
    metrics: ['val_accuracy'],
    freeze: true,
  })
  ctx.edit((p) => {
    p.runs = []
  })
  const p = ctx.read()
  const q = p.plots.find((item) => item.id === plot.id)
  const render = (q) =>
    reportHTML(
      { p, q, rows: q.frozen, svg: '<svg/>', timestamp: q.created },
      { compare: true, baseline: 'R005' },
    )
  const html = render(q)
  assert.match(html, /dataset mismatch/)
  assert.match(html, /observation split mismatch/)
  assert.doesNotMatch(html + JSON.stringify(q), /private-(v1|v2|split)/)
  const legacy = render({ ...q, frozenRuns: undefined })
  assert.match(legacy, /Comparison unavailable/)
  assert.doesNotMatch(legacy, /Comparable|percentage points/)
})

test('Repeated seeds and Quick Plot exclude duplicate runtime seeds from uncertainty estimates', () => {
  const p = example()
  const original = p.runs.find((r) => r.id === 'R006')
  p.runs = [11, 22].map((seed, i) => ({
    ...original,
    id: 'trial-' + seed,
    seed,
    observed: { ...original.observed, seed },
    points: [{ epoch: 1, values: { val_accuracy: 90 + i * 2 } }],
    checkpoints: [],
  }))
  const q = { kind: 'line', runs: p.runs.map((r) => r.id), metrics: [p.metric], x: 'epoch', band: 'ci' }
  const estimates = () => ({
    summary: matchedSeeds(p.runs, metric(p)).some(({ summary }) => summary.n > 1 || summary.ci != null),
    chart: plotRows(p, q).some((row) => row.n > 1 || row.lower != null || row.upper != null),
  })
  assert.deepEqual(estimates(), { summary: true, chart: true })
  for (const r of p.runs) r.observed.seed = 42
  assert.match(matchedSeeds(p.runs, metric(p))[0].warnings.join(), /Observed seed conflicts/)
  assert.deepEqual(
    estimates(),
    { summary: false, chart: false },
    'The two declared seeds both executed as seed 42, so no independent interval can be estimated',
  )
})

test('Only verified, compatible observations contribute to repeated-seed estimates', () => {
  const p = example()
  const original = p.runs.find((r) => r.id === 'R006')
  p.runs = [1, 2, 3].map((seed) => ({
    ...original,
    id: 'trial-' + seed,
    seed,
    points: [{ epoch: 1, values: { val_accuracy: seed === 3 ? 100 : 90 } }],
  }))
  const candidate = p.runs[2]
  candidate.source = 'Portable catalog'
  const pt = candidate.points[0]
  const q = { metrics: [p.metric], x: 'epoch', band: 'sd' }
  for (const mismatches of [undefined, ['unknown'], ['dataset'], ['split'], ['evaluation']]) {
    pt.protocolMismatches = mismatches
    const [{ summary, warnings }] = matchedSeeds(p.runs, metric(p))
    assert.equal(summary.n, 2)
    assert.equal(summary.mean, 90)
    assert.ok(warnings.some((s) => s.includes('observation')))
    assert.equal(compare(p, [candidate.id], p.runs[0].id)[0].comparable, false)
    assert.deepEqual(
      plotRows(p, q).map((d) => d.n),
      [2, 2, null],
    )
  }
  pt.protocolMismatches = []
  assert.equal(matchedSeeds(p.runs, metric(p))[0].summary.n, 3)
  assert.equal(plotRows(p, q)[0].n, 3)
  pt.split = 'test'
  assert.equal(matchedSeeds(p.runs, metric(p))[0].summary.n, 2)
  assert.equal(plotRows(p, q)[0].n, 2)
})

test('Best agrees with checkpoint comparison when a checkpoint has repeated measurements', () => {
  const p = example()
  const run = p.runs.find((r) => r.id === 'R006')
  run.points.push({ checkpoint: 'R006-E75', epoch: 75, values: { val_accuracy: 90 } })
  const [first, second] = compareCheckpoints(p, ['R006-E75', 'R006-E100'])
  assert.equal(first.aggregation, 'best')
  assert.equal(first.observations, 2)
  assert.deepEqual([first.value, second.value], [94.8, 94.5])
  assert.equal(best(run, metric(p))?.id, first.id, 'The second reading of 90 must not replace the peak 94.8')
  const cp = run.checkpoints.find((c) => c.id === first.id)
  run.points.push({ checkpoint: cp.id, values: { val_accuracy: 'NaN' } })
  for (const aggregation of ['best', 'last', 'mean', 'min', 'max', 'p95']) {
    const m = metric(p)
    m.aggregation = aggregation
    const [a, b] = compareCheckpoints(p, [cp.id, second.id])
    assert.equal(exact(run, cp, m), a.value, aggregation)
    assert.equal(best(run, m)?.id, a.value > b.value ? a.id : b.id, aggregation)
  }
})

test('Repeated checkpoint evidence links only a uniquely identified, current measurement', () => {
  const p = example()
  const run = p.runs.find((r) => r.id === 'R006')
  const cp = run.checkpoints.find((c) => c.id === 'R006-E75')
  const point = { id: 'first', checkpoint: cp.id, epoch: 75, values: { val_accuracy: 90 } }
  const index = run.points.push(point) - 1
  run.points.push({ ...point, id: 'second', values: { val_accuracy: 92 } })
  const evidence = { metric: 'val_accuracy', epoch: 75, value: 90 }
  const link = (fields) => evidenceCheckpoint(p, run, { ...evidence, ...fields })
  assert.equal(link({ observation: point.id }), cp)
  assert.equal(link({ observationIndex: index }), cp)
  assert.equal(link({ value: 92 }), undefined)
  assert.equal(link({ observation: point.id, value: 92 }), undefined)
  assert.equal(link({ observation: point.id, checkpoint: 'R006-E100' }), undefined)
  point.stale = true
  assert.equal(link({ observation: point.id }), undefined)
  point.stale = false
  run.points.push({ ...point })
  assert.equal(link({ observation: point.id }), undefined)
})
