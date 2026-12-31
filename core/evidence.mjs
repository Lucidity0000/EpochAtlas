import { files, matchedSeeds, metric, score, points, canonical, observationEvidence } from './analytics.mjs'
import { scrub, sanitized } from './recorder.mjs'
export function cite(p, e) {
  const r = p.runs.find((r) => r.id === e.run_id)
  if (!r) throw Error('Evidence run not found')
  const ref = { run_id: r.id }
  if (e.kind === 'config') {
    const values = e.source === 'observed' ? r.observed : r.config
    if (!Object.hasOwn(values || {}, e.field)) throw Error('Configuration field not found')
    return { ...ref, kind: e.kind, source: e.source, field: e.field, value: sanitized(values)[e.field] }
  }
  if (e.kind === 'log') {
    if (!e.excerpt?.trim() || e.excerpt.length > 2048 || !r.logs?.includes(e.excerpt))
      throw Error('Paste an exact excerpt up to 2,048 characters from the recorded log')
    return { ...ref, kind: e.kind, excerpt: scrub(e.excerpt) }
  }
  if (e.kind === 'file') {
    const f = files(r).find((f) => f.id === e.id)
    if (!f) throw Error('File not found')
    return { ...ref, kind: e.kind, id: f.id, name: f.name, sha256: f.sha256 }
  }
  if (e.kind === 'checkpoint') {
    const c = r.checkpoints.find((c) => c.id === e.id)
    if (!c) throw Error('Checkpoint not found')
    return { ...ref, kind: e.kind, id: c.id, step: c.step, epoch: c.epoch }
  }
  if (e.kind === 'figure') {
    const figure = p.plots.find((q) => q.id === e.id && q.frozen?.some((d) => d.run === r.id))
    if (!figure) throw Error('Choose a frozen figure containing this run')
    return { ...ref, kind: e.kind, id: figure.id, name: figure.name, created: figure.created }
  }
  if (e.kind === 'evaluation') {
    const item = p.evaluations?.find((t) => t.run === r.id && t.id === e.id && t.result)
    if (!item) throw Error('Collect this evaluation first')
    return {
      ...ref,
      kind: e.kind,
      id: item.id,
      name: item.name,
      version: item.version,
      checkpoint: item.checkpoint,
      score: item.result.score,
    }
  }
  if (e.kind === 'seeds') {
    const runs = [...new Set(e.ids)].map((id) => p.runs.find((r) => r.id === id))
    if (!runs.includes(r) || runs.some((r) => !r)) throw Error('Check the selected attempts')
    const m = metric(p, e.key)
    const groups = matchedSeeds(runs, m)
    if (groups.length !== 1 || !groups[0].summary.n) throw Error('No matched observations')
    const { summary, warnings, included } = groups[0]
    return {
      ...ref,
      kind: e.kind,
      ids: runs.map((r) => r.id),
      key: m.key,
      metricVersion: m.version,
      method: 'Student t · 95%',
      summary,
      warnings,
      measurements: runs.map((r) => ({
        id: r.id,
        seed: r.seed,
        status: r.status,
        value: score(r, m),
        included: included.includes(r),
      })),
    }
  }
  if (!e.metric) return ref
  const m = metric(p, e.metric),
    selection = e.selection || 'best'
  if (!['best', 'min', 'max', 'last', 'p95', 'mean'].includes(selection))
    throw Error('Invalid metric selection')
  let candidates = points(r, m)
  if (e.epoch != null) candidates = candidates.filter((pt) => pt.epoch === e.epoch)
  if (e.checkpoint) candidates = candidates.filter((pt) => pt.checkpoint === e.checkpoint)
  if (e.observation) candidates = candidates.filter((pt) => pt.id === e.observation)
  if (e.observationIndex != null) {
    if (!Number.isSafeInteger(e.observationIndex) || !e.reviewed)
      throw Error('Review the selected observation again')
    candidates = candidates.filter((pt) => pt === r.points[e.observationIndex])
  }
  if (e.reviewed) {
    const [pt] = candidates
    if (
      candidates.length !== 1 ||
      canonical(observationEvidence(r, m, r.points.indexOf(pt)).reviewed) !== canonical(e.reviewed)
    )
      throw Error('The selected observation changed. Review the latest data before saving.')
  }
  if (e.observation && candidates.length > 1) throw Error('Ambiguous observation ID')
  if (e.epoch != null && candidates.length > 1) throw Error('Select an individual observation for this epoch')
  const value = score({ ...r, points: candidates }, { ...m, aggregation: selection })
  if (!Number.isFinite(value)) throw Error('Evidence not found for ' + e.metric)
  const single =
    selection === 'last'
      ? candidates.at(-1)
      : selection === 'mean'
        ? undefined
        : candidates.find((pt) => pt.values[e.metric] === value)
  return {
    ...ref,
    metric: m.key,
    selection,
    value,
    unit: m.unit,
    version: single?.versions?.[m.key] ?? m.version,
    epoch: e.epoch ?? single?.epoch,
    step: single?.step,
    observation: single?.id,
    observationIndex: single && !single.id ? e.observationIndex : undefined,
    time: single?.time,
    checkpoint: single?.checkpoint,
  }
}
