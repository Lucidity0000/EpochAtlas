// Metric names can be tracker paths such as "validation/loss". Record IDs have
// a different grammar. Keep the SDK and both portable readers in agreement.
export const validMetricKey = (key) =>
  typeof key === 'string' &&
  key.trim().length > 0 &&
  key.length <= 160 &&
  !['constructor', '__proto__', 'prototype'].includes(key)

export const validMetricValue = (value) =>
  value === null || Number.isFinite(value) || ['NaN', 'Infinity', '-Infinity'].includes(value)
