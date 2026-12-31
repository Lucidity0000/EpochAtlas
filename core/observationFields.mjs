// Only carry comparison evidence across catalogs. A point can also have
// local source paths, batch samples, or arbitrary instrumentation details.
import { clean } from './report.mjs'

const safeKey = (k) =>
  typeof k === 'string' &&
  k.length > 0 &&
  k.length <= 160 &&
  !Object.hasOwn(Object.prototype, k) &&
  k !== 'prototype' &&
  clean(k) === k

function versions(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return
  const valid = Object.entries(input).filter(([k, v]) => safeKey(k) && Number.isSafeInteger(v) && v > 0)
  if (valid.length) return Object.fromEntries(valid)
}

export function metricHistory(run) {
  const fields = {}
  const map = versions(run.metricVersions)
  if (map) fields.metricVersions = map
  const mixed = Array.isArray(run.mixedMetrics) && run.mixedMetrics.filter(safeKey)
  if (mixed?.length) fields.mixedMetrics = mixed
  return fields
}

export function protocolFields(record, point = false) {
  const fields = {}
  for (const key of ['dataset', 'split', 'evaluation']) {
    const value = record[key]
    if (value == null) continue
    if (
      Number.isFinite(value) ||
      (typeof value === 'string' &&
        value.length <= 240 &&
        !/[\r\n\\]|(?:^|[\s=])(?:[./~]*\/|[a-z]:)|:\/\//i.test(value) &&
        clean(value) === value)
    )
      fields[key] = value
    // A withheld point-level override must never inherit a valid run split.
    else if (point) fields[key] = '[withheld]'
  }
  return fields
}

export function observationFields(point) {
  const fields = protocolFields(point, true)
  // Portable receipts retain evidence of a disagreement without exporting
  // the private labels. Keep even an empty, reviewed set through run.json.
  if (Array.isArray(point.protocolMismatches)) {
    const allowed = ['dataset', 'split', 'evaluation', 'unknown']
    fields.protocolMismatches = allowed.filter((key) => point.protocolMismatches.includes(key))
  }
  if (typeof point.id === 'string' && /^[\w.:-]{1,180}$/.test(point.id) && clean(point.id) === point.id)
    fields.id = point.id
  if (point.stale === true) fields.stale = true
  const map = versions(point.versions)
  if (map) fields.versions = map
  return fields
}
