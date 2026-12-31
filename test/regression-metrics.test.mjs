import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { open } from '../core/catalog.mjs'
import { project } from '../core/example.mjs'
import {
  best,
  calculate,
  checkpointScores,
  compare,
  compareCheckpoints,
  evidenceCheckpoint,
  exact,
  matchedSeeds,
  metric,
  resultCheckpoint,
} from '../core/analytics.mjs'
import { metricFrontier } from '../core/advanced.mjs'
import { cite } from '../core/evidence.mjs'
import { isEvaluationMetric, saveMetric } from '../core/formulas.mjs'
import { plotRows } from '../core/plotData.mjs'
import { reportChoices, reportHTML } from '../core/report.mjs'

function completedRun(id, seed, points) {
  return {
    id,
    seed,
    status: 'completed',
    dataset: 'images-v1',
    split: 'validation',
    preprocessing: 'resize-v1',
    evaluation: 'accuracy-v1',
    revision: 'revision-1',
    observed: { learning_rate: 0.001 },
    checkpoints: [],
    points,
  }
}

function mismatchedSplit() {
  const p = project('Split check')
  p.baseline = 'A'
  p.runs = [
    completedRun('A', 11, [{ epoch: 1, split: 'validation', values: { val_accuracy: 90 } }]),
    completedRun('B', 22, [{ epoch: 1, split: 'test', values: { val_accuracy: 91 } }]),
  ]
  const q = { kind: 'line', x: 'epoch', runs: ['A', 'B'], metrics: [p.metric] }
  const candidate = compare(p, q.runs)[1]
  assert.equal(candidate.comparable, false)
  assert.ok(candidate.warnings.includes('observation split mismatch'))
  return { p, q }
}

test('Offline report preserves the split mismatch detected by Compare', () => {
  const { p, q } = mismatchedSplit()
  const html = reportHTML(
    { p, q, rows: plotRows(p, q), svg: '<svg></svg>', timestamp: '2026-01-01T00:00:00Z' },
    { compare: true, baseline: p.baseline },
  )
  const comparison = html.split('<h2>Comparison with A</h2>')[1]?.split('</table>')[0]
  const row = comparison?.match(/<tr><td>B<\/td>.*?<\/tr>/)?.[0]
  assert.ok(row, 'The comparison table should include run B')
  assert.match(row, /observation split mismatch/)
})

test('Repeated seeds excludes an observation from the wrong split', () => {
  const { p } = mismatchedSplit()
  const valid = matchedSeeds(p.runs, metric(p))
    .map(({ summary: { n, mean, ci } }) => ({ n, mean, ci }))
    .filter(({ n }) => n > 0)
  assert.deepEqual(valid, [{ n: 1, mean: 90, ci: null }])
})

test('Quick Plot cannot form a confidence interval from one validation and one test score', () => {
  const { p, q } = mismatchedSplit()
  const rows = plotRows(p, { ...q, band: 'ci' })
  const estimates = rows
    .filter((row) => row.n != null && row.n >= 2)
    .map(({ run, n, mean, lower, upper }) => ({ run, n, mean, lower, upper }))
  assert.deepEqual(estimates, [])
})

test('Last N checks the same usable measurements it scores for the baseline and candidate', () => {
  const { p, q } = mismatchedSplit()
  for (const r of p.runs) {
    r.checkpoints.push({ id: r.id + '-cp', epoch: 1 })
    r.points.push(
      { epoch: 1, values: { val_accuracy: 93 } },
      { epoch: 1, split: 'test', values: { val_accuracy: 95 }, stale: true },
      { epoch: 1, split: 'test', values: { val_accuracy: 'NaN' } },
    )
  }
  for (const baseline of q.runs) {
    assert.equal(compare(p, q.runs, baseline)[1].comparable, false)
    assert.ok(compare(p, q.runs, baseline, p.metric, 1).every((d) => d.comparable && d.value === 93))
    const ids = ['A-cp', 'B-cp']
    const rows = compareCheckpoints(p, ids, baseline + '-cp', p.metric, 1)
    assert.ok(rows.every((d) => d.comparable && d.value === 93))
  }
})

test('Changing display settings cannot make different imported measurement versions comparable', () => {
  const { p, q } = mismatchedSplit()
  const [a, b] = p.runs
  b.points[0].split = b.split
  b.metricVersions = { val_accuracy: 2 }
  const versionWarning = () => compare(p, q.runs)[1].warnings
  assert.deepEqual(versionWarning(), ['metric version mismatch'])
  for (const precision of [2, 3]) {
    const edited = saveMetric(p, { key: p.metric, precision }, 'Reviewer')
    assert.equal(a.metricVersions[p.metric], edited.version)
    assert.equal(b.metricVersions[p.metric], 2)
    assert.deepEqual(versionWarning(), ['metric version mismatch'])
    assert.ok(plotRows(p, { ...q, band: 'ci' }).every((d) => d.n === null))
  }
})

test('An invalid intermediate formula result cannot become a finite score', () => {
  assert.equal(calculate('1 / (a / b)', { a: 2, b: 0 }), null)
  assert.equal(calculate('1 / (a * a)', { a: Number.MAX_VALUE }), null)
  assert.equal(calculate('1 / (a / b)', { a: 2, b: 6 }), 3)
  assert.throws(() => calculate('1 / (a / b) +', { a: 2, b: 0 }))
})

test('New metric keys must be recordable while existing tracker paths stay editable', () => {
  const p = project('Metric editor')
  for (const key of ['prototype', 'a'.repeat(161)]) {
    assert.throws(() => saveMetric(p, { key, name: 'Score' }, 'Reviewer'), /stable key/)
  }
  p.metrics.push({ key: 'val/loss', name: 'Loss', direction: 'min', version: 1 })
  assert.equal(saveMetric(p, { key: 'val/loss', precision: 2 }, 'Reviewer').precision, 2)
})

test('Scatter plots use the selected numeric metric even when its name matches observation metadata', () => {
  const { p, q } = mismatchedSplit()
  const [a, b] = p.runs
  a.points[0].id = 'observation-1'
  a.points[0].values.id = 10
  b.points[0].id = 99
  const rows = plotRows(p, { ...q, x: 'id', kind: 'scatter' })
  assert.deepEqual(
    rows.map((d) => d.x),
    [10, null],
  )
  assert.deepEqual(
    rows.map((d) => d.plotted),
    [90, null],
  )
})

test('Best checkpoint agrees with Compare when a checkpoint has repeated measurements', () => {
  const p = project('Checkpoint check')
  const r = completedRun('run-1', 11, [
    { id: 'first', checkpoint: 'A', epoch: 1, values: { val_accuracy: 96 } },
    { checkpoint: 'A', epoch: 1, values: { val_accuracy: 90 } },
    { checkpoint: 'B', epoch: 2, values: { val_accuracy: 92 } },
  ])
  r.checkpoints = [
    { id: 'A', epoch: 1 },
    { id: 'B', epoch: 2 },
  ]
  p.runs = [r]
  const m = metric(p)
  assert.equal(m.aggregation, 'best')
  assert.equal(m.direction, 'max')
  const rows = compareCheckpoints(p, ['A', 'B'], 'A')
  assert.deepEqual(
    rows.map(({ id, value }) => [id, value]),
    [
      ['A', 96],
      ['B', 92],
    ],
  )
  const winner = rows.toSorted((a, b) => b.value - a.value)[0]
  assert.equal(best(r, m)?.id, winner.id)
  assert.equal(resultCheckpoint(r, m)?.id, winner.id)
  const citation = { observation: 'first', metric: m.key, value: 96, checkpoint: 'A', epoch: 1 }
  assert.equal(evidenceCheckpoint(p, r, citation)?.id, 'A')
  r.points.push({ checkpoint: 'B', epoch: 2, values: { val_accuracy: 96 } })
  assert.equal(resultCheckpoint(r, m), undefined)
  assert.equal(evidenceCheckpoint(p, r, citation)?.id, 'A')
})

test('Checkpoint scores honor aggregation without turning an average into a raw citation', () => {
  const p = project('Raw evidence')
  const r = completedRun('run', 1, [
    { epoch: 1, values: { val_accuracy: 92 } },
    { epoch: 1, values: { val_accuracy: 84 } },
    { epoch: 1, values: { val_accuracy: 100 }, stale: true },
    { epoch: 2, values: { val_accuracy: 90 } },
    { epoch: 3, values: { val_accuracy: 'NaN' } },
  ])
  const c = { id: 'A', epoch: 1 }
  r.checkpoints = [c, { id: 'B', epoch: 2 }, { id: 'C', epoch: 3 }]
  const m = metric(p)
  assert.equal(best(r, m).id, 'A')
  m.aggregation = 'mean'
  assert.deepEqual(
    [...checkpointScores(r, m)],
    [
      ['A', 88],
      ['B', 90],
    ],
  )
  assert.equal(best(r, m).id, 'B')
  assert.equal(exact(r, c, m), 88)
  assert.equal(exact(r, c, m.key), 84)
  assert.equal(evidenceCheckpoint(p, r, { metric: m.key, epoch: 1, value: 88 }), undefined)
  assert.equal(evidenceCheckpoint(p, r, { metric: m.key, epoch: 1, value: 84 }), undefined)
  assert.equal(evidenceCheckpoint(p, r, { metric: m.key, epoch: 1, observationIndex: 1, value: 84 }), c)
  assert.equal(exact(r, r.checkpoints[2], m), 'NaN')
  assert.equal(checkpointScores(r, { ...m, group: 'Other experiment' }).size, 0)
})

test('Seed summaries, citations and bands reject conflicts with runtime seed aliases', () => {
  const { p, q } = mismatchedSplit()
  const [a, b] = p.runs
  b.points[0].split = b.split
  a.observed.seed = 11
  for (const key of ['seed', 'random_seed', 'random_state']) {
    b.observed = { learning_rate: 0.001, [key]: 11 }
    const [group] = matchedSeeds(p.runs, metric(p))
    assert.equal(group.summary.n, 1)
    assert.ok(group.warnings.includes('Observed seed conflicts with recorded seed'))
    assert.ok(plotRows(p, { ...q, band: 'ci' }).every((d) => d.n === null))
    const citation = cite(p, { kind: 'seeds', key: p.metric, run_id: 'A', ids: q.runs })
    assert.deepEqual(
      citation.measurements.map((d) => d.included),
      [true, false],
    )
    b.observed[key] = '22'
    assert.equal(matchedSeeds(p.runs, metric(p))[0].summary.n, 2)
    assert.ok(plotRows(p, { ...q, band: 'sd' }).every((d) => d.n === 2))
  }
  b.mixedMetrics = [p.metric]
  assert.equal(matchedSeeds(p.runs, metric(p))[0].summary.n, 1)
  assert.ok(plotRows(p, { ...q, band: 'ci' }).every((d) => d.n === null))
})

test('The secondary objective cannot dominate with an incompatible measurement protocol', () => {
  const { p } = mismatchedSplit()
  const latency = { key: 'latency', name: 'Latency', direction: 'min', precision: 1 }
  p.metrics.push(latency)
  for (const [i, r] of p.runs.entries()) {
    Object.assign(r, { precision: 'FP32', protocol: 'benchmark 1', hardware: 'GPU ' + i })
    r.points[0].split = r.split
    r.points[0].values.latency = i ? 5 : 10
  }
  const tradeoffs = (window) => metricFrontier(p, p.runs, p.baseline, metric(p), latency, window)
  const [a, b] = tradeoffs()
  assert.equal(a.dominated, false)
  assert.ok(b.issues.includes('hardware mismatch'))
  assert.equal(b.dominated, undefined)
  p.runs[1].hardware = p.runs[0].hardware
  assert.equal(tradeoffs()[0].dominated, true)
  p.runs[1].points.push({ epoch: 2, values: { val_accuracy: 85, latency: 15 } })
  assert.equal(tradeoffs(1)[1].dominated, true)
})

test('Editing an unrelated metric with the reserved name does not transfer ownership', () => {
  const p = project('User metrics')
  const key = 'prompt_exact_match'
  saveMetric(p, { key, name: 'Existing measurement', direction: 'max' }, 'Researcher')
  const edited = saveMetric(p, { key, precision: 2 }, 'Reviewer')
  assert.equal(edited.source, 'Reviewer')
  assert.equal(isEvaluationMetric(p, edited), false)
})

test('Reports check only selected measurements and exclude a private project brief', () => {
  const { p, q } = mismatchedSplit()
  p.brief = 'Private conclusion'
  p.notes.push({ id: 'private', private: true, subject: 'A', text: p.brief })
  p.runs[1].points.push({ epoch: 2, split: 'validation', values: { val_accuracy: 94 } })
  p.runs[0].points.push({ epoch: 2, values: { val_accuracy: 93 } })
  q.xLow = 2
  const rows = plotRows(p, q)
  const choices = reportChoices(p, q, rows)
  assert.equal(choices.brief, undefined)
  const html = reportHTML(
    { p, q, rows, svg: '<svg/>' },
    { compare: true, baseline: 'A', conclusions: ['private'] },
  )
  assert.match(html, /\+1\.0 percentage points/)
  assert.doesNotMatch(html, /observation split mismatch|Private conclusion/)
})

test('Frozen reports preserve selected protocol checks without exposing source metadata', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'epochatlas-report-'))
  const db = open(home)
  t.after(() => {
    db.close()
    rmSync(home, { recursive: true, force: true })
  })
  const ctx = db.context('transformer')
  ctx.edit((p) => {
    const candidate = p.runs.find((r) => r.id === 'R006')
    candidate.points[0].evaluation = 'PRIVATE-EVALUATOR'
    for (const r of p.runs) r.dataset = '/PRIVATE-DATASET'
  })
  const query = { runs: ['R005', 'R006'], metrics: ['val_accuracy'], name: 'Results', freeze: true }
  const saved = await ctx.dispatch('plot.save', query)
  assert.doesNotMatch(JSON.stringify(saved), /PRIVATE-EVALUATOR|PRIVATE-DATASET/)
  ctx.edit((p) => {
    for (const r of p.runs) {
      r.points = []
      r.status = 'failed'
    }
  })
  const p = ctx.read()
  const q = p.plots.find((plot) => plot.id === saved.id)
  const render = () =>
    reportHTML({ p, q, rows: q.frozen, svg: '<svg/>' }, { compare: true, baseline: 'R005' })
  const html = render()
  assert.match(html, /observation evaluation mismatch/)
  assert.doesNotMatch(html, /PRIVATE-EVALUATOR|PRIVATE-DATASET|failed|\+1\.2 percentage points/)
  delete q.frozenRuns
  assert.match(render(), /no saved protocol evidence/)
})
