// Shared by the catalog, CLI, desktop rendering, exports and frozen figures.
// A displayed value never replaces the raw measurement or source unit.
import { rowsFor, metric, finite, tCritical } from './analytics.mjs'

// Align interior ticks to readable increments, while retaining both ends
// of the selected range. Bound the iteration for huge or tiny coordinates.
export function axisTicks(start, end, count, integer = false) {
  if (!finite(start) || !finite(end) || start > end) return []
  if (start === end) return [start]
  const target = (end - start) / Math.max(1, Math.min(20, count))
  const unit = 10 ** Math.floor(Math.log10(target))
  let step = ([1, 2, 2.5, 5, 10].find((v) => v * unit >= target) || 10) * unit
  if (integer && step < 1) step = 1
  if (integer && step === 2.5) step = 5
  const ticks = [start]
  const first = Math.ceil(start / step)
  for (let i = 0; i <= 20; i++) {
    const tick = Number(((first + i) * step).toPrecision(14))
    if (tick >= end) break
    if (tick - ticks.at(-1) >= target * 0.78 && end - tick >= target * 0.78) ticks.push(tick)
  }
  return [...ticks, end]
}

export const conversions = {
  percent: { source: ['', 'fraction', 'ratio'], factor: 100, unit: '%' },
  fraction: { source: ['%'], factor: 0.01, unit: 'fraction' },
  milliseconds: { source: ['s', 'seconds'], factor: 1000, unit: 'ms' },
  seconds: { source: ['ms'], factor: 0.001, unit: 's' },
  gibibytes: { source: ['B', 'bytes'], factor: 1 / 1024 ** 3, unit: 'GiB' },
  mebibytes: { source: ['B', 'bytes'], factor: 1 / 1024 ** 2, unit: 'MiB' },
}
export function displayDefinition(m, q) {
  const option = conversions[q.unitOverrides?.[m.key]]
  return option?.source?.includes(m.unit || '')
    ? {
        ...m,
        unit: option.unit,
        factor: option.factor,
        precision: option.unit === 'fraction' ? Math.max(m.precision || 0, 4) : m.precision,
      }
    : { ...m, factor: 1 }
}
export const bound = (v) => (v != null && v !== '' && finite(Number(v)) ? Number(v) : undefined)
export function downsample(set, width) {
  if (set.length <= width * 2) return set
  const out = [],
    size = Math.max(1, Math.ceil(set.length / Math.max(width, 1)))
  for (let i = 0; i < set.length; i += size) {
    let lo, hi, lower, upper
    const end = Math.min(i + size, set.length)
    for (let j = i; j < end; j++) {
      const d = set[j]
      if (finite(d.value)) {
        if (!lo || d.value < lo.value) lo = d
        if (!hi || d.value > hi.value) hi = d
      }
      if (finite(d.lower) && (!lower || d.lower < lower.lower)) lower = d
      if (finite(d.upper) && (!upper || d.upper > upper.upper)) upper = d
    }
    for (let j = i; j < end; j++) {
      const d = set[j]
      if (
        j === 0 ||
        j === set.length - 1 ||
        d === lo ||
        d === hi ||
        d === lower ||
        d === upper ||
        d.checkpoint ||
        (d.cohort && (d.cohort !== set[j - 1]?.cohort || d.cohort !== set[j + 1]?.cohort)) ||
        (!finite(d.value) && finite(set[j - 1]?.value))
      )
        out.push(d)
    }
  }
  return out
}

function repeatKey(r, key) {
  // Compare actual settings where available. A trial with no resolved
  // configuration or protocol does not silently become a matched replicate.
  if (r.status !== 'completed' || r.seed == null || !r.observed || !Object.keys(r.observed).length) return
  const criteria = [r.dataset, r.split, r.preprocessing, r.evaluation, r.revision]
  if (/latency|vram|speed|throughput|time/i.test(key)) criteria.push(r.hardware, r.precision, r.protocol)
  if (criteria.some((x) => !x)) return
  const config = Object.entries(r.observed)
    .filter(([k]) => !['seed', 'random_seed', 'random_state'].includes(k))
    .sort(([a], [b]) => a.localeCompare(b))
  return JSON.stringify([criteria, config, r.metricVersions?.[key], key])
}
function addBands(groups, mode) {
  let index = 0
  for (const series of groups.values()) {
    const group = 'replicates-' + ++index
    const cells = new Map()
    for (const { rows, seed } of series) {
      for (const d of rows) {
        if (!finite(d.x)) continue
        if (!cells.has(d.x)) cells.set(d.x, new Map())
        if (!finite(d.plotted)) continue
        // One independent contribution per distinct seed. Conflicting duplicate
        // measurements at the same coordinate cannot inflate sample size.
        const seeds = cells.get(d.x)
        if (!seeds.has(seed)) seeds.set(seed, [])
        seeds.get(seed).push(d)
      }
    }
    // A coordinate without a valid estimate breaks the rendered band. Split
    // before display downsampling so that tiny gaps remain visible.
    let segment = 0
    for (const x of [...cells.keys()].sort((a, b) => a - b)) {
      const seeds = cells.get(x)
      const values = [...seeds.values()].filter((items) => items.length === 1).map(([d]) => d)
      const n = values.length
      if (n < 2) {
        segment++
        continue
      }
      const mean = values.reduce((sum, d) => sum + d.plotted, 0) / n
      const sd = Math.sqrt(values.reduce((sum, d) => sum + (d.plotted - mean) ** 2, 0) / (n - 1))
      const margin = mode === 'ci' ? (sd * tCritical(n - 1)) / Math.sqrt(n) : sd
      for (const d of values)
        Object.assign(d, {
          cohort: group + '-' + segment,
          n,
          mean,
          lower: mean - margin,
          upper: mean + margin,
        })
    }
  }
}

export function plotRows(p, q) {
  const rows = rowsFor(p, q)
  const low = bound(q.xLow),
    high = bound(q.xHigh)
  const runs = new Map(p.runs.map((r) => [r.id, r]))
  const defs = new Map(q.metrics.map((key) => [key, displayDefinition(metric(p, key), q)]))
  const axisUnit =
    q.x === 'elapsed' ? 's' : q.x === 'time' ? 'UTC ms' : p.metrics.find((m) => m.key === q.x)?.unit || ''
  const series = new Map(),
    result = []
  const groupBy = ['experiment', 'dataset', 'location', 'source'].includes(q.group) ? q.group : null
  const window = Math.max(2, Math.min(100, Math.round(Number(q.window) || 3)))
  for (const d of rows) {
    const m = defs.get(d.metric),
      run = runs.get(d.run)
    if ((low != null || high != null) && (!finite(d.x) || d.x < low || d.x > high)) continue
    const key = JSON.stringify([d.run, d.metric])
    if (!series.has(key)) series.set(key, [])
    const raw = finite(d.value) ? d.value * m.factor : null
    const plotted =
      raw == null || (q.log && raw <= 0) || (q.kind !== 'bar' && (!finite(d.x) || (q.logX && d.x <= 0)))
        ? null
        : raw
    Object.assign(d, {
      plotted,
      displayUnit: m.unit || '',
      axis: q.x || 'epoch',
      axisUnit,
      group: groupBy ? run[groupBy] || 'Unknown' : d.run,
    })
    if (q.band && q.band !== 'none')
      Object.assign(d, { cohort: null, n: null, mean: null, lower: null, upper: null })
    series.get(key).push(d)
    if (q.kind !== 'bar' || q.checkpoints) result.push(d)
  }
  const groups = new Map()
  for (const data of series.values()) {
    const first = data[0],
      run = runs.get(first.run),
      m = defs.get(first.metric)
    if (q.kind === 'bar' && !q.checkpoints) {
      const selected = data
        .filter((d) => finite(d.plotted))
        .reduce(
          (a, b) => (!a || (m.direction === 'min' ? b.plotted < a.plotted : b.plotted > a.plotted) ? b : a),
          null,
        )
      if (selected) result.push(selected)
      continue
    }
    if (q.kind === 'scatter' || q.kind === 'bar') continue
    if (q.smooth) {
      const pending = []
      let sum = 0
      for (const d of data) {
        if (!finite(d.plotted)) {
          pending.length = 0
          sum = 0
          continue
        }
        pending.push(d.plotted)
        sum += d.plotted
        if (pending.length > window) sum -= pending.shift()
        if (!d.checkpoint) d.plotted = sum / pending.length
      }
    }
    if (['ci', 'sd'].includes(q.band)) {
      const group = repeatKey(run, m.key)
      if (!group) continue
      if (!groups.has(group)) groups.set(group, [])
      groups.get(group).push({ rows: data, seed: String(run.seed) })
    }
  }
  if (groups.size) addBands(groups, q.band)
  if (groupBy) result.sort((a, b) => String(a.group).localeCompare(String(b.group)))
  return result
}
