export const finite = Number.isFinite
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
export function totals(runs) {
  const seen = new Map()
  for (let r of runs)
    for (let f of files(r))
      if (f.status === 'local' && !seen.has(f.identity || f.path || f.id))
        seen.set(f.identity || f.path || f.id, f.allocated ?? f.size)
  return [...seen.values()].reduce((a, b) => a + b, 0)
}
export function points(r, m) {
  return r.points.filter((p) => finite(p.values[m.key]))
}
export function exact(r, c, key) {
  const measures = r.points.filter(
    (p) =>
      p.checkpoint === c.id ||
      (!p.checkpoint &&
        ((c.step != null &&
          p.step === c.step &&
          (p.epoch == null || c.epoch == null || p.epoch === c.epoch)) ||
          (p.step == null && c.epoch != null && p.epoch === c.epoch)) &&
        r.checkpoints.filter((q) => (p.step != null ? q.step === p.step : q.epoch === p.epoch)).length === 1),
  )
  return measures.filter((p) => p.values[key] != null).at(-1)?.values[key]
}
export const latest = (r) =>
  r.checkpoints.toSorted((a, b) => (a.step ?? a.epoch ?? 0) - (b.step ?? b.epoch ?? 0)).at(-1)
export function best(r, m) {
  return r.checkpoints
    .filter((c) => finite(exact(r, c, m.key)))
    .sort((a, b) => (m.direction === 'min' ? 1 : -1) * (exact(r, a, m.key) - exact(r, b, m.key)))[0]
}
export function score(r, m, window = 0) {
  let ps = points(r, m)
    .slice(-window)
    .map((p) => p.values[m.key])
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
export function compare(p, ids, baseline = p.baseline, key = p.metric, window = 0) {
  const m = metric(p, key),
    base = p.runs.find((r) => r.id === baseline),
    fields = ['dataset', 'split', 'preprocessing', 'evaluation']
  if (/latency|vram|speed|throughput|time/i.test(key)) fields.push('hardware', 'precision', 'protocol')
  const ref = base ? score(base, m, window) : null
  return ids.map((id) => {
    const r = p.runs.find((t) => t.id === id)
    if (!r) throw Error('Unknown run ' + id)
    const value = score(r, m, window),
      delta = finite(value) && finite(ref) ? +(value - ref).toPrecision(12) : null
    const warnings = differences(base, r, fields)
    for (const field of ['dataset', 'split', 'evaluation']) {
      if (
        [base, r].some((t) =>
          t?.points.some((pt) => finite(pt.values[key]) && pt[field] != null && pt[field] !== t[field]),
        )
      )
        warnings.push('observation ' + field + ' mismatch')
    }
    if (r.metricVersions?.[key] !== base?.metricVersions?.[key]) warnings.push('metric version mismatch')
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
    .sort((a, b) => (metric(p, key).direction === 'min' ? 1 : -1) * (a.value - b.value))
}
export function trials(r, base) {
  const keys = new Set([...Object.keys(r.config ?? {}), ...Object.keys(r.observed ?? {})])
  const changed = [...keys].filter((k) => base && base.config?.[k] !== r.config?.[k])
  return [...keys].map((k) => ({
    key: k,
    declared: r.config?.[k],
    observed: r.observed?.[k],
    status:
      r.observed?.[k] == null
        ? 'unverified'
        : r.config?.[k] !== r.observed[k]
          ? 'untested'
          : changed.length > 1 && changed.includes(k)
            ? 'confounded'
            : 'matched',
  }))
}
export function statistics(runs, m) {
  const numbers = runs.map((r) => score(r, m)).filter(finite),
    n = numbers.length
  const mean = n ? numbers.reduce((a, b) => a + b, 0) / n : null
  const sd = n > 1 ? Math.sqrt(numbers.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : null
  return { n, mean, sd, ci: n > 1 ? (1.96 * sd) / Math.sqrt(n) : null }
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
      let v = sum()
      if (tokens[i++] !== ')') throw Error('Expected )')
      return v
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
  for (const r of p.runs.filter((r) => !runs || runs.includes(r.id))) {
    for (let i = 0; i < r.points.length; i++) {
      const pt = r.points[i]
      const c =
        r.checkpoints.find((c) => c.id === pt.checkpoint) ||
        (!pt.checkpoint &&
          r.checkpoints.find(
            (c) =>
              (pt.step == null
                ? c.epoch != null && c.epoch === pt.epoch
                : c.step === pt.step && (pt.epoch == null || c.epoch == null || pt.epoch === c.epoch)) &&
              r.checkpoints.filter((d) => (pt.step != null ? d.step === pt.step : d.epoch === pt.epoch))
                .length === 1,
          ))
      if (checkpoints && !checkpoints.includes(c?.id)) continue
      for (const key of metrics) {
        const m = metric(p, key)
        let axis =
          x === 'time'
            ? Date.parse(pt.time)
            : x === 'elapsed'
              ? (pt.elapsed ?? (Date.parse(pt.time) - Date.parse(r.created)) / 1000)
              : (pt[x] ?? pt.values[x])
        rows.push({
          run: r.id,
          checkpoint: c?.id || '',
          epoch: pt.epoch,
          step: pt.step,
          time: pt.time,
          x: finite(axis) ? axis : null,
          metric: key,
          unit: m.unit || '',
          value: pt.values[key] ?? null,
          index: i,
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
