import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { open } from '../core/catalog.mjs'
import { csv } from '../core/analytics.mjs'
import { example } from '../core/example.mjs'
import { axisTicks, plotRows, downsample } from '../core/plotData.mjs'
import { reportHTML, reportChoices } from '../core/report.mjs'
const q = { kind: 'line', runs: ['R006'], metrics: ['val_accuracy', 'val_loss', 'val_macro_f1'], x: 'epoch' }

test('PLOT-02 · readable epoch intervals preserve the selected endpoints', () => {
  assert.deepEqual(axisTicks(0, 100, 9, true), [0, 20, 40, 60, 80, 100])
  assert.deepEqual(axisTicks(75, 100, 6, true), [75, 80, 85, 90, 95, 100])
  assert.deepEqual(axisTicks(76, 81, 9, true), [76, 77, 78, 79, 80, 81])
  assert.deepEqual(axisTicks(7, 7, 0), [7])
  assert.deepEqual(axisTicks(-0.01, 0.01, 4), [-0.01, -0.005, 0, 0.005, 0.01])
  assert.deepEqual(axisTicks(12, 0, 7), [])
  assert.deepEqual(axisTicks(NaN, 2, 7), [])
})

test('PLOT-01, PLOT-02 · exact range, raw and displayed values, log exclusions and bar reduction', () => {
  const p = example()
  const selected = plotRows(p, {
    ...q,
    xLow: 75,
    xHigh: 100,
    checkpoints: ['R006-E50', 'R006-E75', 'R006-E100'],
    unitOverrides: { val_accuracy: 'fraction' },
  })
  assert.deepEqual(
    selected.map((d) => d.value),
    [94.8, 0.172, 92.3, 94.5, 0.196, 92.7],
  )
  assert.equal(selected[0].displayUnit, 'fraction')
  assert.equal(selected[0].unit, '%')
  assert.ok(Math.abs(selected[0].plotted - 0.948) < 1e-13)
  assert.equal(plotRows(p, { ...q, xLow: 71, xHigh: 74 }).length, 0)
  const bars = plotRows(p, { ...q, kind: 'bar' })
  assert.deepEqual(
    bars.map((d) => d.epoch),
    [75, 75, 100],
  )
  const rows = plotRows(p, { ...q, logX: true, log: true })
  assert.ok(rows.slice(0, 3).every((d) => d.x === 0 && d.plotted === null))
  assert.ok(rows.some((d) => d.plotted > 0))
})
test('PLOT-02 · smooth only contiguous non-checkpoint values, retain gaps, extrema and selected records', () => {
  const p = example()
  const r = p.runs[2]
  r.points = [1, 3, 5, null, 4, 10, 25].map((value, i) => ({
    values: { score: value },
    epoch: i,
    checkpoint: i === 6 ? 'R006-E25' : undefined,
  }))
  const rows = plotRows(p, { ...q, metrics: ['score'], smooth: true, window: 3 })
  assert.deepEqual(
    rows.map((d) => d.plotted),
    [1, 2, 3, null, 4, 7, 25],
  )
  assert.deepEqual(
    rows.map((d) => d.value),
    [1, 3, 5, null, 4, 10, 25],
  )
  const data = Array.from({ length: 90000 }, (_, i) => ({ x: i, value: i % 10 }))
  data[11111].value = -300
  data[11112].value = 400
  data[32000].checkpoint = 'important'
  data[14000].value = null
  const reduced = downsample(data, 560)
  assert.ok(reduced.length < 2000)
  for (const i of [0, 11111, 11112, 14000, 32000, 89999]) assert.ok(reduced.includes(data[i]))
})
test('PLOT-02 · sample extrema and gaps in display units while retaining original rows', () => {
  const data = Array.from({ length: 1000 }, (_, i) => ({ x: i, value: i, plotted: 10 }))
  data[440].plotted = 20
  data[441].plotted = 5
  data[442].plotted = null
  data[443].checkpoint = 'important'
  const reduced = downsample(data, 10)
  assert.ok(reduced.length < 30)
  for (const i of [0, 440, 441, 442, 443, 999]) {
    assert.ok(reduced.includes(data[i]))
    assert.equal(data[i].value, i)
  }
})
test('PLOT-02 · independent seeds only, Student t interval, same-coordinate observations, no split pooling', () => {
  const p = example()
  const original = p.runs[2]
  p.runs = [10, 20, 30].map((n, i) => ({
    ...original,
    id: 'run' + i,
    seed: i,
    points: [{ epoch: 1, values: { score: n } }],
  }))
  const query = { metrics: ['score'], runs: p.runs.map((r) => r.id), x: 'epoch', band: 'ci' }
  const [d] = plotRows(p, query)
  assert.equal(d.n, 3)
  assert.equal(d.mean, 20)
  assert.ok(Math.abs(d.upper - 44.84138) < 0.0001)
  assert.equal(plotRows(p, { ...query, band: 'sd' })[1].lower, 10)
  for (const run of p.runs)
    run.points.push({ epoch: 2, values: { score: null } }, { epoch: 3, values: { score: 20 } })
  const contiguous = plotRows(p, query)
  assert.equal(contiguous[1].cohort, null)
  assert.notEqual(contiguous[0].cohort, contiguous[2].cohort)
  for (const run of p.runs) run.points.splice(1)
  p.runs[2].split = 'different'
  assert.equal(plotRows(p, query)[0].n, 2)
  p.runs[1].seed = 0
  assert.ok(plotRows(p, query).every((d) => !d.n))
  p.runs[1].seed = 1
  p.runs[1].points[0].epoch = 2
  assert.ok(plotRows(p, query).every((d) => !d.n))
  p.runs[1].points[0].epoch = 1
  p.runs[1].points.push({ ...p.runs[1].points[0] })
  assert.ok(plotRows(p, query).every((d) => !d.n))
})
test('PLOT-04 · frozen query, plotted CSV and definitions survive score pruning and repinning', async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'mlm-plot-'))
  const app = open(home)
  t.after(async () => {
    app.close()
    await fs.rm(home, { recursive: true, force: true })
  })
  const ctx = app.context('transformer')
  const query = {
    ...q,
    freeze: true,
    xLow: 75,
    xHigh: 100,
    group: 'experiment',
    checkpoints: ['R006-E75', 'R006-E100'],
    unitOverrides: { val_accuracy: 'fraction' },
  }
  const saved = await ctx.dispatch('plot.save', query)
  assert.equal(saved.frozen.length, 6)
  const values = csv(saved.frozen)
  assert.ok(values.includes('R006-E75') && values.includes('fraction'))
  ctx.edit((p) => {
    p.runs[2].points = []
    p.metrics[0].unit = 'different'
  })
  const copy = await ctx.dispatch('plot.save', {
    copyFrom: saved.id,
    freeze: true,
    pinned: true,
    name: 'Retained',
  })
  assert.equal(csv(copy.frozen), values)
  assert.equal(copy.definitions[0].unit, '%')
  assert.equal(copy.created, saved.created)
})
test('PLOT-05, B07 · exact offline report contains reviewed evidence only, escaped markup and no external resources', () => {
  const p = example()
  p.runs[2].config = {
    dropout: 0.3,
    prompt: 'sensitive quote',
    secret: 'abc',
    password: 'hidden',
    project_path: '/private',
    privateSample: 'secret sample',
  }
  p.runs[2].logs = 'internal logs'
  p.notes.push({
    id: 'user',
    author: 'Human',
    subject: 'R006',
    text: 'Correction <script>unsafe()</script>',
    evidence: [{ run_id: 'R006', epoch: 75, metric: 'val_accuracy', value: 94.8 }],
  })
  const query = { ...q, runs: ['R005', 'R006'] },
    rows = plotRows(p, query)
  const snapshot = {
    p,
    q: query,
    rows,
    timestamp: '2026-12-28T00:00:00Z',
    svg: '<svg><title>Figure</title></svg>',
  }
  const choices = reportChoices(p, query, rows)
  assert.ok(!choices.settings.includes('prompt'))
  assert.ok(choices.settings.includes('dropout'))
  const plain = reportHTML(snapshot)
  for (const privateValue of [
    'Correction',
    'secret sample',
    'hidden',
    'sensitive quote',
    '/private',
    'internal logs',
    'https://',
    '<script',
  ])
    assert.ok(!plain.includes(privateValue))
  const selected = {
    compare: true,
    baseline: 'R005',
    notes: 'token=redactme',
    conclusions: ['user'],
    settings: ['prompt', 'dropout', 'secret', 'password'],
    reproduce: 'Use a matched seed.',
    links: [
      { url: 'https://example.org/private', checkpoint: 'secret' },
      { url: 'https://drive.google.com/file/d/abcdefghij/view', checkpoint: 'R006-E75' },
    ],
  }
  const reviewed = reportHTML(snapshot, selected)
  assert.equal(reportHTML(snapshot, selected), reviewed)
  for (const privateValue of [
    'redactme',
    '<script',
    'hidden',
    'sensitive quote',
    'example.org',
    'internal logs',
  ])
    assert.ok(!reviewed.includes(privateValue))
  for (const text of [
    'Correction',
    '+1.2 percentage points',
    'R006-E75',
    'Use a matched seed.',
    'dropout',
    'https://drive.google.com/file/d/abcdefghij/view',
    '94.8',
    'series1',
  ])
    assert.ok(reviewed.includes(text), text)
})
