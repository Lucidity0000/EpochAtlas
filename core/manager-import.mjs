// One-way, reviewed transfer from ML Experiment Manager 0.1. An imported
// record describes prior research. It never grants local file or job access.
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isManagerCatalog } from './store.mjs'
import { project } from './example.mjs'
import { cite } from './evidence.mjs'
import { digest } from './recorder.mjs'
import { clean } from './report.mjs'

const limit = 64 * 1024 * 1024
const check = (ok, message) => {
  if (!ok) throw Error(message)
}
const words = (v) => (typeof v === 'string' ? clean(v) : '')
const finite = (v) => (Number.isFinite(v) ? v : undefined)
const timestamp = (v) =>
  typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : undefined
const identifier = (v) => {
  check(
    typeof v === 'string' &&
      /^[\p{L}\p{N}_][\p{L}\p{N}_.:-]{0,179}$/u.test(v) &&
      !Object.hasOwn(Object.prototype, v) &&
      v !== 'prototype',
    'Invalid or missing record ID',
  )
  return v
}
const records = (rows = []) => {
  check(Array.isArray(rows), 'Expected a list of records')
  return rows.filter((row) => row && typeof row === 'object' && !row.private)
}
const strings = (a) => (Array.isArray(a) ? a.map(words).filter(Boolean) : [])
const unique = (set, value) => {
  const id = identifier(value)
  check(!set.has(id), 'Duplicate record ID ' + id)
  set.add(id)
  return id
}
function readSource(file, source) {
  check(
    typeof file === 'string' && path.isAbsolute(file) && fs.lstatSync(file).isFile(),
    'Choose a local SQLite catalog or a portable JSON file',
  )
  if (/\.json$/i.test(file)) {
    check(fs.statSync(file).size <= limit, 'A portable project can be at most 64 MiB')
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    check(
      data.schema === 1 && data.project?.id && data.revision != null,
      'Expected an ML Experiment Manager revision',
    )
    check(!source || source === data.project.id, 'Project changed. Preview the file again.')
    return { raw: data.project, ids: [data.project.id] }
  }
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN')
    check(isManagerCatalog(db), 'Expected an ML Experiment Manager 0.1 catalog')
    const ids = db
      .prepare('SELECT id FROM projects ORDER BY id')
      .all()
      .map((row) => row.id)
    check(ids.length, 'This catalog has no projects')
    const id = source || ids[0]
    check(ids.includes(id), 'Project not found. Preview the file again.')
    const row = db
      .prepare('SELECT data FROM projects WHERE id=? AND length(CAST(data AS BLOB))<=?')
      .get(id, limit)
    check(row, 'A project can be at most 64 MiB')
    const raw = JSON.parse(row.data)
    check(raw.id === id, 'Mismatched project identifier')
    return { raw, ids }
  } finally {
    db.close()
  }
}

function definition(m) {
  const key = identifier(m.key)
  return {
    key,
    name: words(m.name) || key,
    unit: words(m.unit),
    description: words(m.description),
    precision: Number.isInteger(m.precision) && m.precision >= 0 && m.precision <= 12 ? m.precision : 3,
    version: Number.isSafeInteger(m.version) && m.version > 0 ? m.version : 1,
    split: words(m.split),
    source: 'ML Experiment Manager',
    direction: m.direction === 'min' ? 'min' : 'max',
    aggregation: ['best', 'last', 'mean', 'min', 'max', 'p95'].includes(m.aggregation)
      ? m.aggregation
      : 'best',
  }
}
// Only scalar, non-sensitive settings are used for display and comparison.
// Paths, prompts, command lines, and structured payloads stay in the source.
function parameters(raw) {
  const result = {}
  for (const [k, v] of Object.entries(raw || {})) {
    if (
      !/^[\w.-]+$/.test(k) ||
      Object.hasOwn(Object.prototype, k) ||
      /path|directory|file|secret|passwd|password|token|credential|auth|cookie|key|command|script|sample|prompt|input|output|private|url|root|cwd/i.test(
        k,
      )
    )
      continue
    if (
      Number.isFinite(v) ||
      typeof v === 'boolean' ||
      (typeof v === 'string' &&
        v.length <= 200 &&
        !/(?:^|\s)(?:[a-z]:[\\/]|\/|\\\\)/i.test(v) &&
        clean(v) === v)
    )
      result[k] = v
  }
  return result
}

function points(raw, run, metrics, warnings) {
  // The earlier catalog stored one metric per row. Combine the values for
  // one event without overwriting repeated measurements at the same step.
  const rows = [],
    events = new Map()
  for (const o of records(raw.observations)) {
    if (o.evaluation_id) {
      warnings.add('Separate evaluations stay in the source to keep their results out of training curves.')
      continue
    }
    const key = identifier(o.metric)
    if (!metrics.has(key)) {
      metrics.set(key, definition({ key, direction: /loss|error|time|latency/i.test(key) ? 'min' : 'max' }))
      warnings.add('Some observed metrics had no definition. Review their units and direction.')
    }
    const value = finite(o.value) ?? (['NaN', 'Infinity', '-Infinity'].includes(o.value) ? o.value : null)
    const recordedVersion = o.definition ?? raw.metric_versions?.[key]
    const version = Number.isSafeInteger(recordedVersion) && recordedVersion > 0 ? recordedVersion : 1
    if (run.metricVersions[key] && run.metricVersions[key] !== version) {
      warnings.add('Mixed metric definitions are excluded from ranking.')
      run.mixedMetrics ??= []
      if (!run.mixedMetrics.includes(key)) run.mixedMetrics.push(key)
    }
    run.metricVersions[key] = version
    const fields = {
      checkpoint: o.checkpoint ? identifier(o.checkpoint) : undefined,
      epoch: finite(o.epoch),
      step: finite(o.step),
      elapsed: finite(o.elapsed),
      time: timestamp(o.timestamp),
      dataset: words(o.dataset) || undefined,
      split: words(o.split) || undefined,
      evaluation: words(o.evaluation) || undefined,
      stale: !!o.stale,
    }
    const event = JSON.stringify(fields)
    let pt = events.get(event)
    if (!pt || Object.hasOwn(pt.values, key)) {
      pt = { ...fields, values: {}, id: 'imported-' + rows.length }
      events.set(event, pt)
      rows.push(pt)
    }
    pt.values[key] = value
    ;(pt.versions ??= {})[key] = version
    if (o.id) (pt.sourceIds ??= {})[key] = words(o.id)
  }
  return rows
}

function transferPlots(raw, p, warnings) {
  const plotIds = new Set(),
    runs = new Set(p.runs.map((r) => r.id))
  for (const q of records(raw.plots)) {
    const query = q.frozen ? q.data : q.query
    if (!query || (query.type && !['line', 'bar', 'scatter'].includes(query.type))) {
      warnings.add('Unsupported chart types remain in the original catalog.')
      continue
    }
    const x =
      query.x === 'timestamp' ? 'time' : ['epoch', 'step', 'elapsed'].includes(query.x) ? query.x : 'epoch'
    const item = {
      id: unique(plotIds, q.id),
      name: words(q.name) || q.id,
      created: timestamp(q.created),
      kind: query.type || 'line',
      pinned: !!q.pinned,
      x,
      runs: query.runs ? strings(query.runs).filter((id) => runs.has(id)) : [...runs],
      metrics: query.metrics ? strings(query.metrics).map(identifier) : [p.metric],
      checkpoints: query.checkpoints ? strings(query.checkpoints) : undefined,
    }
    if (!item.runs.length || !item.metrics.length) continue
    if (q.frozen) {
      item.definitions = records(query.definitions).map(definition)
      item.frozen = records(query.rows)
        .filter((d) => item.runs.includes(d.run) && item.metrics.includes(d.metric))
        .map((d, index) => ({
          index,
          run: d.run,
          metric: d.metric,
          epoch: finite(d.epoch),
          step: finite(d.step),
          time: timestamp(d.timestamp),
          x: finite(x === 'time' ? Date.parse(d.timestamp) : d[x]) ?? null,
          checkpoint: words(d.checkpoint),
          value: d.stale ? null : (finite(d.value) ?? null),
          unit: words(d.unit),
          state: d.stale ? 'stale' : Number.isFinite(d.value) ? 'measured' : 'missing',
        }))
    }
    p.plots.push(item)
  }
}

function transferNotes(raw, p, warnings) {
  const ids = new Set()
  const questions = records(raw.questions).map((n) => ({ ...n, kind: 'question' }))
  for (const n of [...questions, ...records(raw.notes)]) {
    const note = {
      id: unique(ids, n.id),
      subject: n.subject && n.subject !== raw.id ? words(n.subject) : p.id,
      text: words(n.text),
      kind: words(n.kind).toLowerCase() || 'finding',
      author: words(n.author) || 'Imported',
      created: timestamp(n.timestamp),
      method: words(n.method),
      verdict: words(n.verdict),
      next: words(n.next_step),
      evidence: [],
      supersedes: words(n.supersedes) || undefined,
    }
    for (const e of records(n.evidence)) {
      if (!e.run_id || (e.kind && e.kind !== 'metric')) {
        warnings.add('Some citations could not be verified and remain in the source.')
        continue
      }
      try {
        const ref = cite(p, {
          run_id: e.run_id,
          metric: words(e.metric),
          epoch: finite(e.epoch),
          selection: words(e.selection),
          checkpoint: words(e.checkpoint || e.checkpoint_id),
        })
        if (Number.isFinite(e.value) && e.value !== ref.value) throw Error('Changed evidence')
        note.evidence.push(ref)
      } catch {
        warnings.add('Some citations could not be verified and remain in the source.')
      }
    }
    p.notes.push(note)
  }
  const superseded = new Set(p.notes.map((n) => n.supersedes))
  const brief = p.notes.findLast((n) => n.kind !== 'question' && !superseded.has(n.id))
  if (brief) Object.assign(p, { brief: brief.text, featured: brief.id, next: brief.next })
}

function convert(raw, target, fingerprint) {
  check(
    Array.isArray(raw.runs) && Array.isArray(raw.metrics) && Array.isArray(raw.files),
    'Incomplete source project',
  )
  const p = project(words(raw.name), words(raw.objective), target)
  check(!raw.private, 'A private project cannot be imported')
  p.managerImport = { id: raw.id, fingerprint, created: p.created }
  p.settings.permissions = { read: false }
  p.starred = !!raw.starred
  const warnings = new Set()
  const metrics = new Map()
  for (const m of records(raw.metrics)) {
    check(!metrics.has(m.key), 'Duplicate metric definition')
    metrics.set(m.key, definition(m))
    if (m.formula)
      warnings.add('Computed fields retain recorded values only. Recreate formulas after review.')
  }
  const files = new Map(),
    used = new Set()
  for (const f of records(raw.files)) {
    const id = identifier(f.id)
    check(!files.has(id), 'Duplicate file ID ' + id)
    files.set(id, {
      id,
      role: words(f.role) || 'other',
      name: path.win32.basename(words(f.relative_path || f.path)) || id,
      status: 'offline',
      size: Number.isSafeInteger(f.size) && f.size >= 0 ? f.size : undefined,
      sha256: typeof f.sha256 === 'string' && /^[a-f0-9]{64}$/.test(f.sha256) ? f.sha256 : undefined,
      dependencies: strings(f.dependencies),
      volume: 'Other device',
    })
  }
  const lookup = (id) => {
    const f = files.get(id)
    if (!f) warnings.add('Missing file references are kept as unavailable.')
    used.add(id)
    return f || { id: identifier(id), role: 'other', name: id, status: 'missing' }
  }
  const runIds = new Set(),
    cpIds = new Set()
  let count = 0
  for (const rawRun of records(raw.runs)) {
    const id = unique(runIds, rawRun.id)
    const active = !['completed', 'failed', 'canceled', 'interrupted'].includes(rawRun.status)
    if (active)
      warnings.add(
        'Open attempts are historical snapshots marked interrupted. Live processes stay with the original application.',
      )
    const env = rawRun.environment
    const r = {
      id,
      name: words(rawRun.experiment) || id,
      experiment: words(rawRun.experiment) || id,
      brief: words(rawRun.brief),
      pendingBrief: !!rawRun.pending_brief || active,
      author: words(rawRun.author) || 'Imported',
      tags: strings(rawRun.tags),
      starred: !!rawRun.starred,
      source: 'ML Experiment Manager',
      location: 'Other device',
      status: active ? 'interrupted' : rawRun.status,
      parent: rawRun.parent ? identifier(rawRun.parent) : null,
      relation: words(rawRun.relationship) || 'recipe',
      config: parameters(rawRun.config),
      observed: parameters(rawRun.observed),
      seed: finite(rawRun.seed),
      dataset: words(rawRun.dataset),
      split: words(rawRun.split),
      preprocessing: words(rawRun.preprocessing),
      evaluation: words(rawRun.evaluation),
      revision: words(rawRun.revision),
      error: words(rawRun.error),
      hardware: words(env?.hardware),
      protocol: words(env?.protocol),
      precision: words(env?.precision),
      environment:
        words(env) ||
        Object.entries(parameters(env))
          .map(([k, v]) => k + ' ' + v)
          .join(' · '),
      created: timestamp(rawRun.started),
      started: timestamp(rawRun.started),
      ended: timestamp(rawRun.ended),
      duration: finite(rawRun.duration),
      gpuHours: finite(rawRun.gpu_hours),
      vram: finite(rawRun.vram),
      metricVersions: {},
      checkpoints: [],
      dependencies: strings(rawRun.dependencies),
    }
    const attached = new Set()
    for (const c of records(rawRun.checkpoints)) {
      const ids = strings(c.files)
      for (const fid of ids) attached.add(fid)
      r.checkpoints.push({
        id: unique(cpIds, c.id),
        epoch: finite(c.epoch),
        step: finite(c.step),
        files: ids.map(lookup),
        dependencies: strings(c.dependencies),
        brief: words(c.notes),
        starred: !!c.starred,
        complete: false,
        missing: ['Offline files need verification'],
        recordedComplete: c.complete === true,
      })
    }
    r.files = strings(rawRun.files)
      .filter((id) => !attached.has(id))
      .map(lookup)
    r.points = points(rawRun, r, metrics, warnings)
    count += r.points.reduce((n, pt) => n + Object.keys(pt.values).length, 0)
    p.runs.push(r)
  }
  const byId = new Map(p.runs.map((r) => [r.id, r]))
  for (const r of p.runs) {
    if (r.parent && !byId.has(r.parent)) {
      warnings.add('Some parent runs are unavailable. Their links remain in the source.')
      r.parent = null
    }
    const seen = new Set([r.id])
    for (let parent = r.parent; parent; parent = byId.get(parent)?.parent) {
      check(!seen.has(parent), 'Circular run ancestry')
      seen.add(parent)
    }
  }
  if ([...files.keys()].some((id) => !used.has(id)))
    warnings.add('Unattached files remain in the source catalog.')
  if (metrics.size) p.metrics = [...metrics.values()]
  p.metric = metrics.has(raw.metric) ? raw.metric : p.metrics[0].key
  if (byId.has(raw.baseline)) p.baseline = raw.baseline
  transferPlots(raw, p, warnings)
  transferNotes(raw, p, warnings)
  return {
    p,
    warnings: [...warnings],
    counts: {
      runs: p.runs.length,
      checkpoints: cpIds.size,
      observations: count,
      files: used.size,
      notes: p.notes.length,
      plots: p.plots.length,
    },
  }
}

export function managerImport(store, args, apply = false) {
  const { raw, ids } = readSource(args.file || store.location.legacy, args.source)
  const source = identifier(raw.id)
  const fingerprint = digest(JSON.stringify(raw))
  const existing = store.db
    .prepare("SELECT id FROM projects WHERE json_extract(data,'$.managerImport.fingerprint')=?")
    .get(fingerprint)
  const taken = new Set(store.list().map((item) => item.id))
  const target = existing?.id || (!taken.has(source) ? source : source + '-mlm-' + fingerprint.slice(0, 10))
  const { p, warnings, counts } = convert(raw, target, fingerprint)
  const preview = { source, ids, fingerprint, target, existing: !!existing, name: p.name, warnings, counts }
  if (!apply) return preview
  check(
    args.confirm === true &&
      args.source === source &&
      args.fingerprint === fingerprint &&
      args.target === target,
    'The source or destination changed. Preview the catalog again.',
  )
  check(!existing && !taken.has(target), 'This project has already been imported')
  store.insert(p)
  return { id: p.id, name: p.name, counts }
}
