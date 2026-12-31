export const finite = Number.isFinite
// Older catalogs only recorded the text of the featured note.
export const projectBrief = (p) =>
  p.notes.find((n) => n.id === p.featured) || p.notes.find((n) => n.text === p.brief)
export const pct = (n, d = 1) => (finite(n) ? n.toFixed(d) + '%' : '—')
export const format = (n, m) =>
  finite(n)
    ? n.toFixed(m?.precision ?? 3) + (m?.unit ? (m.unit === '%' ? '' : ' ') + m.unit : '')
    : n == null
      ? '—'
      : String(n)
export const bytes = (n) => {
  if (!finite(n)) return '—'
  const i = Math.min(4, Math.max(0, Math.floor(Math.log10(Math.abs(n) || 1) / 3)))
  return +(n / 1000 ** i).toFixed(i ? 2 : 0) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][i]
}
export const duration = (s) =>
  !finite(s)
    ? '—'
    : s >= 3600
      ? Math.floor(s / 3600) + 'h ' + Math.floor((s / 60) % 60) + 'm'
      : s >= 60
        ? Math.floor(s / 60) + 'm ' + Math.floor(s % 60) + 's'
        : Math.round(s) + 's'
export const metric = (p, key = p.metric) =>
  p.metrics.find((m) => m.key === key) ?? {
    key,
    name: key,
    direction: /loss|latency|error|time/i.test(key) ? 'min' : 'max',
    precision: 3,
  }
export const files = (r) => [...r.files, ...r.checkpoints.flatMap((c) => c.files)]
export function storageUsage(runs) {
  const seen = new Set(),
    volumes = new Map()
  let total = 0
  for (const r of runs) {
    for (const f of files(r)) {
      const key = f.identity || f.path || f.id
      if (f.status !== 'local' || seen.has(key)) continue
      seen.add(key)
      const volume = f.volume || r.location || 'Unknown location'
      const amount = f.allocated ?? f.size
      const value = finite(amount) && amount >= 0 ? amount : NaN
      total += value
      volumes.set(volume, (volumes.get(volume) ?? 0) + value)
    }
  }
  return {
    bytes: finite(total) ? total : null,
    volumes: [...volumes].map(([name, bytes]) => ({ name, bytes: finite(bytes) ? bytes : null })),
  }
}
export const totals = (runs) => storageUsage(runs).bytes
export function points(r, m) {
  if (m.group && m.group !== r.experiment) return []
  return r.points.filter((p) => !p.stale && finite(p.values[m.key]))
}

// New recordings have stable observation IDs. Older series and file imports
// may only have a row position, so also check the reviewed coordinates and
// raw measurement when committing a citation after a refresh or rescan.
export function observationEvidence(r, m, index) {
  const pt = r.points[index]
  if (!pt || pt.stale || !finite(pt.values[m.key])) throw Error('Review a current measurement first')
  return {
    run_id: r.id,
    metric: m.key,
    epoch: pt.epoch,
    observation: pt.id,
    observationIndex: pt.id ? undefined : index,
    reviewed: {
      value: pt.values[m.key],
      version: pt.versions?.[m.key] ?? m.version,
      unit: m.unit,
      epoch: pt.epoch,
      step: pt.step,
      time: pt.time,
      elapsed: pt.elapsed,
      checkpoint: pt.checkpoint,
      dataset: pt.dataset,
      split: pt.split,
      evaluation: pt.evaluation,
    },
  }
}
// A nearby step, a different epoch at the same step, or an ambiguous group
// cannot establish a checkpoint observation. Explicit identifiers win.
function locator(r) {
  const byID = new Map(),
    steps = new Map(),
    epochs = new Map()
  function add(map, k, c) {
    if (k != null) map.set(k, map.has(k) ? null : c)
  }
  for (const cp of r.checkpoints) {
    byID.set(cp.id, cp)
    add(steps, cp.step, cp)
    add(epochs, cp.epoch, cp)
  }
  return (pt) => {
    if (pt.checkpoint) return byID.get(pt.checkpoint)
    const cp = pt.step != null ? steps.get(pt.step) : epochs.get(pt.epoch)
    if (cp && (pt.epoch == null || cp.epoch == null || cp.epoch === pt.epoch)) return cp
  }
}
const exactIndex = new WeakMap()
function observations(r) {
  const prev = exactIndex.get(r)
  if (
    prev &&
    prev.points === r.points &&
    prev.size === r.points.length &&
    prev.checkpoints === r.checkpoints &&
    prev.count === r.checkpoints.length
  )
    return prev.values
  const match = locator(r),
    values = new Map()
  for (const pt of r.points) {
    const cp = match(pt)
    if (!cp || pt.stale) continue
    if (!values.has(cp.id)) values.set(cp.id, new Map())
    const readings = values.get(cp.id)
    for (const [key, value] of Object.entries(pt.values)) {
      if (value == null) continue
      if (!readings.has(key)) readings.set(key, [])
      readings.get(key).push(value)
    }
  }
  exactIndex.set(r, {
    points: r.points,
    size: r.points.length,
    checkpoints: r.checkpoints,
    count: r.checkpoints.length,
    values,
  })
  return values
}
// Preserve the last reading for key-only lookups. With a metric definition,
// score displays and Best use the same aggregation as Compare.
export function exact(r, c, metricOrKey) {
  const readings = observations(r).get(c.id)
  if (typeof metricOrKey === 'string') return readings?.get(metricOrKey)?.at(-1)
  const m = metricOrKey
  if (m.group && m.group !== r.experiment) return
  const values = readings?.get(m.key)
  if (!values || values.length === 1) return values?.[0]
  return aggregate(values.filter(finite), m) ?? values.at(-1)
}
// Storage rules use the same aggregated values as Best and Compare. Missing
// or non-finite scores do not participate in threshold or tie decisions.
export function checkpointScores(r, m) {
  const scores = new Map()
  for (const cp of r.checkpoints) {
    const value = exact(r, cp, m)
    if (finite(value)) scores.set(cp.id, value)
  }
  return scores
}
export const latest = (r) =>
  r.checkpoints
    .toSorted((a, b) =>
      a.step != null && b.step != null
        ? a.step - b.step
        : a.epoch != null && b.epoch != null
          ? a.epoch - b.epoch
          : Date.parse(a.recorded) - Date.parse(b.recorded),
    )
    .at(-1)
export function best(r, m) {
  if (m.group && m.group !== r.experiment) return
  let selected, winning
  for (const cp of r.checkpoints) {
    const value = exact(r, cp, m)
    if (finite(value) && (!selected || (m.direction === 'min' ? value < winning : value > winning))) {
      selected = cp
      winning = value
    }
  }
  return selected
}
// A run aggregate only identifies a checkpoint if the same observation
// produced that result. Do not match a nearby epoch or a repeated scalar.
export function resultCheckpoint(r, m, value = score(r, m)) {
  if (!finite(value) || (m.aggregation && m.aggregation !== 'best')) return
  const match = locator(r)
  let owner
  for (const pt of points(r, m)) {
    if (pt.values[m.key] !== value) continue
    const cp = match(pt)
    if (!cp || (owner && owner !== cp)) return
    owner = cp
  }
  if (owner && exact(r, owner, m) === value) return owner
}
export function evidenceCheckpoint(p, r, e) {
  const cp = e.kind === 'checkpoint' ? e.id : e.checkpoint
  if (!e.metric) return cp && r.checkpoints.find((c) => c.id === cp)
  if (!finite(e.value) || (e.version != null && metric(p, e.metric).version !== e.version)) return
  const identified = e.observation || e.observationIndex != null
  let point
  if (identified) {
    if (e.observation) {
      const matches = r.points.filter((pt) => pt.id === e.observation)
      if (matches.length !== 1) return
      point = matches[0]
    } else point = r.points[e.observationIndex]
    if (!point || point.stale || point.values[e.metric] !== e.value) return
    if (e.version != null && point.versions?.[e.metric] != null && point.versions[e.metric] !== e.version)
      return
  }
  const owner = point && locator(r)(point)
  if (identified && !owner) return
  const target = cp || owner?.id
  const candidates = r.checkpoints.filter((c) =>
    target ? c.id === target : e.step != null ? c.step === e.step : e.epoch != null && c.epoch === e.epoch,
  )
  if (candidates.length !== 1) return
  const [c] = candidates
  if ((e.step != null && e.step !== c.step) || (e.epoch != null && e.epoch !== c.epoch)) return
  if (identified) return owner === c ? c : undefined
  const readings = observations(r).get(c.id)?.get(e.metric)
  if (readings?.length === 1 && readings[0] === e.value) return c
}
// Only usable readings count toward Last N. Keep the selection with its
// score so protocol checks cover exactly the same observations.
function scoreWindow(r, m, window) {
  const series = points(r, m)
  const selected = window ? series.slice(-window) : series
  const values = selected.map((pt) => pt.values[m.key])
  return { selected, value: aggregate(values, m) }
}
export function score(r, m, window = 0) {
  return scoreWindow(r, m, window).value
}
function aggregate(ps, m) {
  if (!ps.length) return null
  switch (m.aggregation) {
    case 'last':
      return ps.at(-1)
    case 'mean':
      return ps.reduce((a, b) => a + b, 0) / ps.length
    case 'p95':
      return ps.sort((a, b) => a - b)[Math.ceil(ps.length * 0.95) - 1]
    case 'min':
      return ps.reduce((a, b) => Math.min(a, b))
    case 'max':
      return ps.reduce((a, b) => Math.max(a, b))
    default:
      return ps.reduce((a, b) => (m.direction === 'min' ? Math.min(a, b) : Math.max(a, b)))
  }
}
export function differences(a, b, fields) {
  return fields
    .filter((k) => !a?.[k] || !b?.[k] || JSON.stringify(a[k]) !== JSON.stringify(b[k]))
    .map((k) => (!a?.[k] || !b?.[k] ? k + ' unknown' : k + ' mismatch'))
}
const observationFields = ['dataset', 'split', 'evaluation']
export function observationMismatches(run, point) {
  const saved = point.protocolMismatches
  const fields = observationFields.filter(
    (key) => (point[key] != null && point[key] !== run[key]) || (Array.isArray(saved) && saved.includes(key)),
  )
  if (Array.isArray(saved) ? saved.includes('unknown') : run.source === 'Portable catalog')
    fields.push('unknown')
  return fields
}
function observationWarnings(run, selected) {
  const issues = new Set()
  for (const point of selected) {
    for (const field of observationMismatches(run, point))
      issues.add(field === 'unknown' ? 'observation protocol unknown' : 'observation ' + field + ' mismatch')
  }
  return [...issues]
}
const benchmark = (key) => /latency|vram|speed|throughput|time/i.test(key)
export function compare(p, ids, baseline = p.baseline, key = p.metric, window = 0) {
  const m = metric(p, key),
    base = p.runs.find((r) => r.id === baseline),
    fields = ['dataset', 'split', 'preprocessing', 'evaluation']
  if (benchmark(key)) fields.push('hardware', 'precision', 'protocol')
  function assess(run) {
    const { selected, value } = scoreWindow(run, m, window)
    return { value, issues: observationWarnings(run, selected) }
  }
  const reference = base ? assess(base) : { value: null, issues: [] }
  const ref = reference.value
  return ids.map((id) => {
    const r = p.runs.find((t) => t.id === id)
    if (!r) throw Error('Unknown run ' + id)
    const { value, issues } = r === base ? reference : assess(r)
    const delta = finite(value) && finite(ref) ? +(value - ref).toPrecision(12) : null
    const warnings = differences(base, r, fields)
    warnings.push(...new Set([...reference.issues, ...issues]))
    if ((r.metricVersions?.[key] ?? 1) !== (base?.metricVersions?.[key] ?? 1))
      warnings.push('metric version mismatch')
    if (r.mixedMetrics?.includes(key) || base?.mixedMetrics?.includes(key))
      warnings.push('mixed metric definitions')
    if (base && base.status !== 'completed' && r !== base) warnings.push('baseline incomplete')
    if (m.group && r.experiment !== m.group) warnings.push('different experiment group')
    if (base && !finite(ref) && r !== base) warnings.push('baseline unavailable')
    if (r.status !== 'completed') warnings.push(r.status || 'status unknown')
    if (!finite(value)) warnings.push('metric unavailable')
    return {
      id,
      value,
      delta,
      relative: ref && finite(delta) ? (100 * delta) / Math.abs(ref) : null,
      change:
        delta == null
          ? '—'
          : (delta > 0 ? '+' : '') +
            delta.toFixed(m.precision) +
            (m.unit === '%' ? ' percentage points' : ' ' + (m.unit || '')),
      warnings,
      comparable: !warnings.length,
    }
  })
}
export function rank(p, key = p.metric) {
  const rows = compare(
    p,
    p.runs.map((r) => r.id),
    p.baseline,
    key,
  )
  return rows
    .filter((x) => x.comparable)
    .sort(
      (a, b) =>
        (metric(p, key).direction === 'min' ? 1 : -1) * (a.value - b.value) || a.id.localeCompare(b.id),
    )
}

// A checkpoint can have repeated observations. Scope the existing comparison
// to exactly those points before applying the metric's aggregation or window.
// Use the same locator as charts so ambiguous or nearby steps stay missing.
export function compareCheckpoints(p, ids, baseline, key = p.metric, window = 0) {
  if (!Array.isArray(ids) || !ids.length) throw Error('Select at least one checkpoint')
  baseline ??= ids[0]
  const wanted = new Set([baseline, ...ids])
  const owners = new Map()
  for (const r of p.runs) {
    const selected = r.checkpoints.filter((c) => wanted.has(c.id))
    if (!selected.length) continue
    for (const c of selected) {
      if (owners.has(c.id)) throw Error('Ambiguous checkpoint ID ' + c.id)
      owners.set(c.id, { r, c, points: [] })
    }
    const match = locator(r)
    for (const point of r.points) {
      const cp = match(point)
      if (cp && wanted.has(cp.id)) owners.get(cp.id).points.push(point)
    }
  }
  const m = metric(p, key)
  const runs = [...wanted].map((id) => {
    const item = owners.get(id)
    if (!item) throw Error('Unknown checkpoint ' + id)
    const { r, points } = item
    return { ...r, id, points }
  })
  return compare({ ...p, runs }, [...new Set(ids)], baseline, key, window).map((row) => {
    const { r, c, points: raw } = owners.get(row.id)
    const count = raw.filter((pt) => !pt.stale && finite(pt.values[key])).length
    const state = finite(row.value)
      ? 'measured'
      : raw.some((pt) => !pt.stale && pt.values[key] != null && !finite(pt.values[key]))
        ? 'non-finite'
        : raw.some((pt) => pt.stale && pt.values[key] != null)
          ? 'stale'
          : 'missing'
    return {
      ...row,
      run: r.id,
      checkpoint: c.id,
      epoch: c.epoch,
      step: c.step,
      metric: key,
      unit: m.unit || '',
      observations: count,
      aggregation: m.aggregation || 'best',
      state,
    }
  })
}
export function canonical(value) {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  )
}
export function trials(r, base) {
  const keys = new Set([...Object.keys(r.config ?? {}), ...Object.keys(r.observed ?? {})])
  const same = (x, y) => canonical(x) === canonical(y)
  const changed = [...keys].filter((k) => base && !same(base.config?.[k], r.config?.[k]))
  const drift = ['revision', 'dataset', 'split', 'evaluation', 'preprocessing'].filter(
    (k) => base?.[k] && r[k] && !same(base[k], r[k]),
  )
  for (const k of keys)
    if (base?.observed?.[k] != null && r.observed?.[k] != null && !same(base.observed[k], r.observed[k]))
      drift.push(k)
  return [...keys].map((k) => {
    const declared = r.config?.[k],
      observed = r.observed?.[k]
    const confounders = changed.includes(k)
      ? [...new Set([...changed, ...drift])].filter((name) => name !== k)
      : []
    const status =
      observed == null || declared == null
        ? 'unverified'
        : !same(declared, observed)
          ? 'untested'
          : confounders.length
            ? 'confounded'
            : 'matched'
    return { key: k, declared, observed, confounders, status }
  })
}
const seedFields = ['seed', 'random_seed', 'random_state']
// Summaries and chart bands must agree on which runs can supply an
// independent observation. Bands additionally check duplicates at each X.
export function repeatGroup(r, key) {
  const resolved = r.observed
  return canonical([
    key,
    r.dataset,
    r.split,
    r.preprocessing,
    r.evaluation,
    r.revision,
    r.metricVersions?.[key] ?? 1,
    resolved
      ? Object.fromEntries(Object.entries(resolved).filter(([k]) => !seedFields.includes(k)))
      : r.config,
    benchmark(key) ? [r.hardware, r.precision, r.protocol] : null,
  ])
}
export function repeatWarnings(r, key) {
  if (r.mixedMetrics?.includes(key)) return ['Mixed metric definitions']
  if (
    !r.dataset ||
    !r.split ||
    !r.preprocessing ||
    !r.evaluation ||
    !r.revision ||
    !Object.keys(r.observed || {}).length
  )
    return ['Unverified settings or protocol']
  if (benchmark(key) && (!r.hardware || !r.precision || !r.protocol)) return ['Missing benchmark conditions']
  if (r.seed == null || !String(r.seed).trim()) return ['Missing seed']
  if (seedFields.some((k) => r.observed[k] != null && String(r.observed[k]) !== String(r.seed)))
    return ['Observed seed conflicts with recorded seed']
  return observationWarnings(r, points(r, { key }))
}
export function matchedSeeds(runs, m) {
  const groups = new Map()
  for (const r of runs) {
    const key = repeatGroup(r, m.key)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(r)
  }
  return [...groups.values()].map((group) => {
    const warnings = new Set(),
      bySeed = new Map()
    for (const r of group) {
      if (r.status !== 'completed') continue
      const issues = repeatWarnings(r, m.key)
      if (issues.length) {
        for (const issue of issues) warnings.add(issue)
        continue
      }
      if (!finite(score(r, m))) continue
      const key = String(r.seed)
      if (bySeed.has(key)) {
        warnings.add('Repeated seed excluded')
        bySeed.set(key, null)
      } else bySeed.set(key, r)
    }
    const included = [...bySeed.values()].filter(Boolean)
    const summary = statistics(included, m)
    if (summary.sd > 0 && summary.sd > Math.abs(summary.mean) * 0.1) warnings.add('SD > 10% of mean')
    return { group, included, summary, warnings: [...warnings] }
  })
}
// Student t quantiles at 0.975. Conservative lower-bound degrees of freedom
// buckets beyond 30 keep small-sample intervals from being understated.
export function tCritical(df) {
  const quantiles = [
    0, 12.706205, 4.302653, 3.182447, 2.776445, 2.570582, 2.446912, 2.364625, 2.306004, 2.262158, 2.228139,
    2.200986, 2.178813, 2.160369, 2.144787, 2.13145, 2.119906, 2.109816, 2.100923, 2.093025, 2.085964,
    2.079614, 2.073874, 2.068658, 2.063899, 2.059539, 2.055529, 2.051831, 2.048408, 2.04523, 2.042273,
  ]
  return quantiles[df] ?? (df >= 120 ? 1.98 : df >= 60 ? 2.001 : df >= 40 ? 2.022 : 2.043)
}
export function statistics(runs, m) {
  const numbers = runs.map((r) => score(r, m)).filter(finite),
    n = numbers.length
  const mean = n ? numbers.reduce((a, b) => a + b, 0) / n : null
  const sd = n > 1 ? Math.sqrt(numbers.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : null
  const t = tCritical(n - 1)
  return { n, mean, sd, ci: n > 1 ? (t * sd) / Math.sqrt(n) : null }
}
export function predictions(a, b) {
  const index = (data) => {
    const map = new Map()
    for (const d of data) {
      if (d.id == null || !d.version || d.expected == null || d.prediction == null)
        throw Error('Each sample needs id, version, expected and prediction')
      const k = JSON.stringify([d.version, d.id])
      if (map.has(k)) throw Error('Duplicate sample ' + d.id)
      map.set(k, d)
    }
    return map
  }
  const x = index(a),
    y = index(b)
  return [...new Set([...x.keys(), ...y.keys()])].map((k) => {
    const l = x.get(k),
      r = y.get(k),
      record = l || r
    const before = l?.expected === l?.prediction,
      after = r?.expected === r?.prediction
    return {
      ...record,
      before: l?.prediction,
      after: r?.prediction,
      status:
        !r || !l || l.expected !== r.expected
          ? 'Unmatched'
          : before === after
            ? before
              ? 'Both correct'
              : 'Both incorrect'
            : after
              ? 'Newly correct'
              : 'Newly incorrect',
    }
  })
}
// Arithmetic only. Parsing never evaluates user code.
export function calculate(expr, values) {
  const tokens = expr.match(/[A-Za-z_]\w*|(?:\d+\.?\d*|\.\d+)|[^\s]/g) || []
  if (tokens.length > 200) throw Error('Expression too long')
  let i = 0
  function atom() {
    let t = tokens[i++]
    if (t === '(') {
      const v = sum()
      if (tokens[i++] !== ')') throw Error('Expected )')
      // A reciprocal of Infinity would turn a division by zero or overflow
      // inside parentheses into a seemingly valid score of zero.
      return finite(v) ? v : NaN
    }
    if (t === '-') return -atom()
    if (finite(Number(t))) return Number(t)
    if (t && /^[A-Za-z_]/.test(t)) return Object.hasOwn(values, t) && finite(values[t]) ? values[t] : NaN
    throw Error('Expected metric or number')
  }
  function product() {
    let n = atom()
    while (['*', '/'].includes(tokens[i])) n = tokens[i++] === '*' ? n * atom() : n / atom()
    return n
  }
  function sum() {
    let n = product()
    while (['+', '-'].includes(tokens[i])) n = tokens[i++] === '+' ? n + product() : n - product()
    return n
  }
  let value = sum()
  if (i !== tokens.length) throw Error('Invalid formula')
  return finite(value) ? value : null
}
export function rowsFor(p, { runs, metrics, checkpoints, x = 'epoch' }) {
  const rows = []
  const definitions = metrics.map((key) => metric(p, key))
  const allowed = checkpoints ? new Set(checkpoints) : null
  for (const r of p.runs.filter((r) => !runs || runs.includes(r.id))) {
    const match = locator(r)
    for (let i = 0; i < r.points.length; i++) {
      const pt = r.points[i],
        c = match(pt)
      if (allowed && !allowed.has(c?.id)) continue
      const protocolMismatches = observationMismatches(r, pt)
      const axis =
        x === 'time'
          ? Date.parse(pt.time)
          : x === 'elapsed'
            ? (pt.elapsed ?? (Date.parse(pt.time) - Date.parse(r.created)) / 1000)
            : x === 'epoch' || x === 'step'
              ? pt[x]
              : pt.values[x]
      for (const m of definitions) {
        const key = m.key
        if (m.group && m.group !== r.experiment) continue
        rows.push({
          run: r.id,
          checkpoint: c?.id || '',
          epoch: pt.epoch,
          step: pt.step,
          time: pt.time,
          x: finite(axis) ? axis : null,
          metric: key,
          unit: m.unit || '',
          value: pt.stale ? null : (pt.values[key] ?? null),
          state: pt.stale
            ? 'stale'
            : pt.values[key] == null
              ? 'missing'
              : finite(pt.values[key])
                ? 'measured'
                : 'non-finite',
          index: i,
          protocolMismatches,
        })
      }
    }
  }
  return rows
}
export function csv(rows) {
  const quote = (v) => {
    let t = String(v ?? '')
    if (typeof v === 'string' && /^[\s]*[=+@-]/.test(t)) t = "'" + t
    return '"' + t.replaceAll('"', '""') + '"'
  }
  const keys = Object.keys(rows[0] || {})
  return [keys.join(','), ...rows.map((r) => keys.map((k) => quote(r[k])).join(','))].join('\r\n')
}

// Rolling estimate for actively monitored storage. Never mix guest/host volumes.
export function forecast(r) {
  const cps = r.checkpoints
    .filter(
      (c) =>
        c.complete &&
        c.recorded &&
        c.files.length &&
        c.files.every((f) => finite(f.size) && f.status === 'local'),
    )
    .map((c) => ({
      time: Date.parse(c.recorded),
      size: c.files.reduce((n, f) => n + f.size, 0),
      volume: c.files[0].volume,
      mixed: c.files.some((f) => f.volume !== c.files[0].volume),
    }))
    .filter((c) => finite(c.time))
    .sort((a, b) => a.time - b.time)
    .slice(-6)
  const latest = cps.at(-1)
  if (!latest || cps.length < 2 || cps.some((c) => c.mixed || c.volume !== latest.volume)) return
  const cadence = (latest.time - cps[0].time) / (1000 * (cps.length - 1))
  const newBytes = cps.reduce((a, b) => a + b.size, 0) / cps.length
  if (!(cadence > 0 && newBytes > 0)) return
  const free = r.telemetry?.findLast(
    (t) => t.volume != null && String(t.volume) === String(latest.volume) && finite(t.freeBytes),
  )?.freeBytes
  const peak = 2 * Math.max(...cps.map((c) => c.size))
  return {
    samples: cps.length,
    cadence,
    newBytes,
    peak,
    free,
    remaining: finite(free) ? Math.floor(Math.max(0, free - peak) / newBytes) * cadence : undefined,
  }
}
