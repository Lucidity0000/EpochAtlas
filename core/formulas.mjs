import { calculate, metric } from './analytics.mjs'
import { validMetricKey } from './measurements.mjs'
const symbols = (expr) => [...new Set(expr.match(/[A-Za-z_]\w*/g) || [])]
export function plan(metrics) {
  const byName = new Map(metrics.map((m) => [m.key, m]))
  const seen = new Set(),
    stack = new Set(),
    sorted = []
  function add(key) {
    if (stack.has(key)) throw Error('Formula cycle involving ' + key)
    if (seen.has(key)) return
    const m = byName.get(key)
    if (!m) throw Error('Unknown metric ' + key)
    if (!m.formula) return
    if (typeof m.formula !== 'string' || m.formula.length > 2048) throw Error('Invalid expression')
    stack.add(key)
    calculate(m.formula, {})
    const deps = symbols(m.formula)
    for (const dep of deps) add(dep)
    stack.delete(key)
    seen.add(key)
    sorted.push({ ...m, deps })
  }
  for (const m of metrics) add(m.key)
  return sorted
}
export function derive(r, ordered, points = r.points) {
  for (const f of ordered) {
    if (f.group && r.experiment !== f.group) {
      for (const pt of points) delete pt.values[f.key]
      continue
    }
    for (const pt of points) {
      let data = pt.values
      if (f.missing === 'zero') data = Object.fromEntries(f.deps.map((key) => [key, data[key] ?? 0]))
      pt.values[f.key] = calculate(f.formula, data)
    }
    ;(r.metricVersions ??= {})[f.key] = f.version
  }
}
// Older catalogs replaced the evaluator's source with the editor's name.
// Only recover it when the original definition belongs to the evaluator.
export function isEvaluationMetric(p, m) {
  return (
    m?.key === 'prompt_exact_match' &&
    !m.formula &&
    (m.source === 'Evaluation' ||
      p.metricHistory?.find((prior) => prior.key === m.key)?.source === 'Evaluation')
  )
}
export function saveMetric(p, a, actor) {
  if (!Number.isInteger(a.precision ?? 3) || (a.precision ?? 3) < 0 || (a.precision ?? 3) > 10)
    throw Error('Precision must be an integer from 0 to 10')
  const prior = p.metrics.find((m) => m.key === a.key)
  if (
    (!prior && (!validMetricKey(a.key) || !/^[a-zA-Z_]\w*$/.test(a.key))) ||
    !a.key ||
    Object.hasOwn(Object.prototype, a.key)
  )
    throw Error('Choose a stable key up to 160 characters such as val_accuracy')
  const item = { ...metric(p, a.key) }
  for (const k of [
    'name',
    'split',
    'unit',
    'precision',
    'direction',
    'aggregation',
    'description',
    'formula',
    'group',
    'missing',
    'numericType',
  ])
    if (Object.hasOwn(a, k)) item[k] = a[k]
  if (prior?.formula && !item.formula) throw Error('A calculated metric needs a formula')
  if (
    item.formula &&
    !prior?.formula &&
    (prior || p.runs.some((r) => r.points.some((pt) => Object.hasOwn(pt.values, a.key))))
  )
    throw Error('Choose a new key to preserve raw measurements')
  if (!item.name?.trim() || !['min', 'max'].includes(item.direction))
    throw Error('Name and direction are required')
  item.version = (prior?.version || 0) + 1
  // Imported runs can already use the next version for a different
  // definition. Editing the local display must preserve that distinction.
  if (!item.formula) {
    const versions = new Set(p.runs.map((r) => r.metricVersions?.[item.key]))
    while (Number.isSafeInteger(item.version) && versions.has(item.version)) item.version++
  }
  if (!Number.isSafeInteger(item.version)) throw Error('Invalid metric version')
  item.source = isEvaluationMetric(p, prior) ? 'Evaluation' : actor
  if (prior) (p.metricHistory ??= []).push(prior)
  p.metrics = prior ? p.metrics.map((m) => (m === prior ? item : m)) : [...p.metrics, item]
  const order = plan(p.metrics)
  for (const r of p.runs) {
    if (item.formula && prior?.group !== item.group && prior?.formula)
      for (const pt of r.points) delete pt.values[item.key]
    if (order.length) derive(r, order)
    if (!item.formula && (r.metricVersions?.[item.key] ?? 1) === (prior?.version ?? 1))
      (r.metricVersions ??= {})[item.key] = item.version
  }
  return item
}
