// Every outcome comes from an observed series or a recorded resource total.
// Parameter axes use resolved settings only. A declared change may be untested.
import { compare, differences, finite, score, resultCheckpoint } from './analytics.mjs'

export function axes(p, runs) {
  const metrics = p.metrics.map((m) => ({
    ...m,
    id: 'metric:' + m.key,
    kind: 'metric',
    value: (r) => score(r, m),
  }))
  const resources = [
    ['gpuHours', 'GPU time', 'h', 2],
    ['vram', 'Peak VRAM', 'GiB', 2],
    ['duration', 'Duration', 's', 1],
  ].map(([key, name, unit, precision]) => ({
    key,
    name,
    unit,
    precision,
    id: 'resource:' + key,
    kind: 'resource',
    direction: 'min',
    value: (r) => r[key],
  }))
  const factors = [...new Set(runs.flatMap((r) => Object.keys(r.observed || {})))]
    .map((key) => {
      const value = (r) => r.observed?.[key]
      const values = runs
        .map(value)
        .filter((x) => typeof x === 'string' || typeof x === 'boolean' || finite(x))
      return {
        key,
        name: key,
        id: 'factor:' + key,
        kind: 'factor',
        unit: '',
        precision: 4,
        value,
        values: [...new Set(values)],
        numeric: values.every(finite),
      }
    })
    .filter((f) => f.values.length)
    .sort((a, b) => Number(b.values.length > 1) - Number(a.values.length > 1))
  return { outcomes: [...metrics, ...resources].filter((m) => runs.some((r) => finite(m.value(r)))), factors }
}

export function scale(numbers, direction) {
  const values = numbers.filter(finite)
  if (!values.length) return { normalize: () => undefined }
  const lo = values.reduce((a, b) => Math.min(a, b)),
    hi = values.reduce((a, b) => Math.max(a, b))
  return {
    lo,
    hi,
    normalize: (n) =>
      !finite(n)
        ? undefined
        : hi === lo
          ? 0.5
          : direction === 'min'
            ? (hi - n) / (hi - lo)
            : (n - lo) / (hi - lo),
  }
}

export function eligible(p, runs, dimensions, base, window = 0) {
  const ids = runs.map((r) => r.id)
  const rows = runs.map((run) => ({ run, issues: new Set(), values: {} }))
  for (const axis of dimensions) {
    const checks = axis.kind === 'metric' ? compare(p, ids, base?.id, axis.key, window) : null
    rows.forEach(({ run, issues, values }, i) => {
      const value = axis.value(run)
      values[axis.id] = value
      if (run.status !== 'completed') issues.add(run.status || 'status unknown')
      if (!finite(value)) issues.add(axis.name + ' unavailable')
      if (checks) for (const message of checks[i].warnings) issues.add(message)
      else if (axis.kind === 'resource') {
        // GPU-hours are a recorded cost, not a performance benchmark.
        const fields = ['dataset', 'split', 'preprocessing', 'evaluation', 'hardware']
        if (axis.key !== 'gpuHours') fields.push('precision', 'protocol')
        for (const message of differences(base, run, fields)) issues.add(message)
      }
    })
  }
  return rows.map((row) => ({ ...row, issues: [...row.issues] }))
}

// Compare's Trade-offs tab shares the gallery's two-axis eligibility checks.
export function metricFrontier(p, runs, baseline, first, second, window = 0) {
  const base = p.runs.find((r) => r.id === baseline)
  const [x, y] = [first, second].map((m) => ({
    ...m,
    kind: 'metric',
    id: 'metric:' + m.key,
    value: (r) => score(r, m, window),
  }))
  const rows = eligible(p, runs, [x, y], base, window)
  return frontier(rows, x, y).map((row) => ({
    id: row.run.id,
    x: row.values[x.id],
    y: row.values[y.id],
    issues: row.issues,
    dominated: row.dominated,
  }))
}

export function frontier(rows, x, y, thresholds = {}, weight = 0.5) {
  const axes = [x, y]
  const sign = (a) => (a.direction === 'min' ? -1 : 1)
  const passes = (row) =>
    axes.every((a) => !finite(thresholds[a.id]) || sign(a) * (row.values[a.id] - thresholds[a.id]) >= 0)
  const valid = rows.filter((r) => !r.issues.length && passes(r))
  const scales = axes.map((a) =>
    scale(
      valid.map((r) => r.values[a.id]),
      a.direction,
    ),
  )
  const compare = (a, b, axis) => sign(axis) * (a.values[axis.id] - b.values[axis.id])
  return rows.map((row) => {
    if (row.issues.length) return row
    if (!passes(row)) return { ...row, issues: ['Outside constraints'] }
    const dominated = valid.some(
      (other) =>
        compare(other, row, x) >= 0 &&
        compare(other, row, y) >= 0 &&
        (compare(other, row, x) > 0 || compare(other, row, y) > 0),
    )
    const weighted =
      weight * scales[0].normalize(row.values[x.id]) + (1 - weight) * scales[1].normalize(row.values[y.id])
    return { ...row, dominated, weighted }
  })
}

export const diagrams = ['Heatmap', 'Radar', 'Parallel coordinates', 'Pareto frontier']
const colors = ['#8562db', '#159d92', '#3374f4', '#ee8a3b', '#d3497c', '#307fac', '#ba539e']
const selected = (axes, id) => axes.find((a) => a.id === id)

// The UI and the catalog resolve presets in exactly the same way. Frozen figures
// use only saved values and eligibility decisions, even when runs are pruned.
export function galleryModel(p, runs, q, snapshot) {
  const kind = q.kind
  if (!diagrams.includes(kind)) throw Error('Unknown diagram')
  if (snapshot) runs = snapshot.frozen.map((row) => ({ id: row.run, values: row.values }))
  const frozenAxes = snapshot?.definitions.map((a) => ({ ...a, value: (r) => r.values[a.id] }))
  const { outcomes, factors } = frozenAxes
    ? {
        outcomes: frozenAxes.filter((a) => a.kind !== 'factor'),
        factors: frozenAxes.filter((a) => a.kind === 'factor'),
      }
    : axes(p, runs)
  if (!runs.length || (!outcomes.length && kind !== 'Parallel coordinates')) return null
  const heat = kind === 'Heatmap',
    radar = kind === 'Radar',
    pareto = kind === 'Pareto frontier',
    profile = !heat && !pareto
  const anchor =
    runs.find((r) => r.id === (q.base || p?.baseline)) ||
    runs.find((r) => r.status === 'completed') ||
    runs[0]
  const outcome = selected(outcomes, q.outcome) || selected(outcomes, 'metric:' + p?.metric) || outcomes[0]
  const xOptions = heat ? factors : outcomes.filter((a) => a !== outcome)
  const x = selected(xOptions, q.x) || (!heat && selected(xOptions, 'resource:gpuHours')) || xOptions[0]
  const yOptions = factors.filter((a) => a !== x)
  const y = heat ? selected(yOptions, q.y) || yOptions[0] : outcome
  const profileOptions = radar ? outcomes : [...outcomes, ...factors.filter((f) => f.numeric)]
  const coverage = (a) => runs.filter((r) => r.status === 'completed' && finite(a.value(r))).length
  const preferred = profileOptions.toSorted((a, b) => coverage(b) - coverage(a))
  const active =
    q.active ??
    preferred
      .slice(
        0,
        Math.min(6, Math.max(3, preferred.filter((a) => coverage(a) === coverage(preferred[0])).length)),
      )
      .map((a) => a.id)
  const dims = profile
    ? profileOptions.filter((a) => active.includes(a.id))
    : pareto
      ? [x, y].filter(Boolean)
      : [outcome]

  const tableAxes = heat ? [x, y, outcome].filter(Boolean) : dims
  const limits = dims.filter((a) => q[a.id] != null && q[a.id] !== '')
  const constraints = Object.fromEntries(limits.map((a) => [a.id, Number(q[a.id])]))
  const weight = q.weight ?? 50
  if (!finite(weight) || weight < 0 || weight > 100 || Object.values(constraints).some((n) => !finite(n)))
    throw Error('Check your limits and objective weight')
  let rows
  if (snapshot) {
    rows = snapshot.frozen.map((entry, i) => ({ ...entry, run: runs[i] }))
  } else {
    rows = eligible(p, runs, dims, anchor)
    for (const row of rows) {
      row.checkpoints = {}
      for (const axis of tableAxes) {
        if (axis.kind === 'factor') {
          const v = axis.value(row.run)
          if (axis.values.includes(v)) row.values[axis.id] = v
          else if (heat) row.issues.push(axis.name + ' unavailable')
        }
        if (axis.kind === 'metric') {
          const c = resultCheckpoint(row.run, axis, row.values[axis.id])
          if (c) row.checkpoints[axis.id] = c.id
        }
      }
    }
    if (pareto && x) rows = frontier(rows, x, y, constraints, weight / 100)
  }
  rows = rows.map((r, i) => ({ ...r, color: colors[i % colors.length] }))
  const plotted = rows.filter((r) => !r.issues.length)
  const shown =
    !pareto && q.showRaw
      ? rows.filter((r) =>
          tableAxes.every((a) =>
            a.kind === 'factor' && heat ? r.values[a.id] != null : finite(r.values[a.id]),
          ),
        )
      : plotted
  const displayable = !!(
    shown.length &&
    (profile
      ? dims.length >= (radar ? 3 : 2)
      : heat
        ? x && y && x.values.length * y.values.length <= 1000
        : x)
  )
  const options = {
    kind,
    base: anchor.id,
    ...(profile ? { active: dims.map((a) => a.id) } : { outcome: outcome.id, x: x?.id }),
    ...(heat ? { y: y?.id } : {}),
    ...(pareto ? { weight, ...constraints } : { showRaw: !!q.showRaw }),
  }
  const changed = !!(
    (q.base && q.base !== anchor.id) ||
    (!profile &&
      ((q.x && q.x !== x?.id) ||
        (q.outcome && q.outcome !== outcome.id) ||
        (heat && q.y && q.y !== y?.id))) ||
    (profile && q.active && dims.length !== q.active.length)
  )
  return {
    runs,
    kind,
    heat,
    radar,
    pareto,
    profile,
    anchor,
    outcomes,
    outcome,
    xOptions,
    x,
    yOptions,
    y,
    profileOptions,
    active,
    dims,
    weight,
    rows,
    plotted,
    shown,
    displayable,
    tableAxes,
    options,
    changed,
  }
}

export function galleryPreset(p, { gallery, runs, freeze }) {
  if (!Array.isArray(runs) || (gallery.active && !Array.isArray(gallery.active)))
    throw Error('Check the selected runs and axes')
  const selected = p.runs.filter((r) => runs.includes(r.id))
  if (selected.length !== runs.length) throw Error('Unknown or repeated run')
  const model = galleryModel(p, selected, gallery)
  if (!model?.displayable || model.changed)
    throw Error('Review the selected runs, axes and measurements before saving')
  const { options, tableAxes, rows } = model
  const metrics = tableAxes.filter((a) => a.kind === 'metric').map((a) => a.key)
  const preset = { gallery: options, runs: selected.map((r) => r.id), metrics }
  if (freeze) {
    preset.definitions = tableAxes.map((a) =>
      Object.fromEntries(Object.entries(a).filter(([name]) => name !== 'value')),
    )
    preset.frozen = rows.map(({ run, values, issues, checkpoints, dominated, weighted }) => ({
      run: run.id,
      values,
      issues,
      checkpoints,
      dominated,
      weighted,
    }))
  }
  return preset
}
