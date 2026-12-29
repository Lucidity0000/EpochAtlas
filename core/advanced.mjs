// Every outcome comes from an observed series or a recorded resource total.
// Parameter axes use resolved settings only. A declared change may be untested.
import { compare, differences, finite, score } from './analytics.mjs'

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

export function eligible(p, runs, dimensions, base) {
  const ids = runs.map((r) => r.id)
  const rows = runs.map((run) => ({ run, issues: new Set(), values: {} }))
  for (const axis of dimensions) {
    const checks = axis.kind === 'metric' ? compare(p, ids, base?.id, axis.key) : null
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
