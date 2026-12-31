import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { formats } from './importFormats.mjs'
import { metricHistory, observationFields, protocolFields } from './observationFields.mjs'
import { allFiles, digest, reconstruct } from './discoveryCatalog.mjs'
import { makeOptions, mounts, nativePath, statusForError, unchanged, walk, within } from './scanWalker.mjs'

const jobs = new Map()
const now = () => new Date().toISOString()
const keyFor = (ctx, id) => path.join(ctx.home, 'scans', digest(ctx.projectId), id + '.json')
const optionsFor = (project, root) => project.roots.find((r) => r.path === root)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

function summary(job) {
  const { id, state, root, visited, current, bytes, hashed, warnings, duplicates, runs, error } = job
  return {
    id,
    state,
    root,
    visited,
    current,
    bytes,
    hashed,
    warnings,
    duplicates,
    runs,
    error,
    phase: job.phase,
    observations: job.observations,
    totalFiles: job.totalFiles,
    processed: job.processed,
  }
}
function formulaConflicts(run, project) {
  const keys = new Set(project.metrics.filter((m) => m.formula).map((m) => m.key))
  if (!keys.size) return []
  const found = new Set()
  for (const point of run.points)
    for (const key of Object.keys(point.values)) if (keys.has(key)) found.add(key)
  return [...found]
}

// Count the exact serialized size without building a second copy of the
// entire measurement history (or exceeding the maximum JS string length).
function catalogBytes(run) {
  let bytes = Buffer.byteLength(JSON.stringify({ ...run, points: [] }))
  for (let i = 0; i < run.points.length; i += 1024) {
    const block = JSON.stringify(run.points.slice(i, i + 1024))
    bytes += Buffer.byteLength(block) - 2 + (i ? 1 : 0)
  }
  return bytes
}

function summarizeRun(run, project) {
  const existing = project.runs.find((r) => r.id === run.id)
  const reviewed = Object.assign({}, run, ...(existing?.corrections ?? []).map((c) => c.changes))
  const { id, name, root, source, experiment, brief, status = 'unknown', parent, ambiguities } = reviewed
  const files = allFiles(run)
  return {
    id,
    name,
    root,
    source,
    experiment,
    brief,
    status,
    parent,
    ambiguities,
    formulaConflicts: formulaConflicts(run, project),
    files: files.length,
    checkpoints: run.checkpoints.length,
    checkpointIds: run.checkpoints.map((c) => c.id),
    checkpointInfo: run.checkpoints.map((c) => ({
      id: c.id,
      epoch: c.epoch,
      step: c.step,
      name: c.files.find((f) => f.role === 'weights')?.name,
      complete: c.complete,
    })),
    points: run.points.length,
    catalogBytes: catalogBytes(run),
    bytes: files.reduce((sum, f) => sum + f.size, 0),
    existing: !!existing,
  }
}
// Save a restart checkpoint in the manager's private directory. No scripts,
// parsed content, or catalog entries are written by a scan.
async function saveProgress(job) {
  const { opts, root, cache, key } = job
  await fs.mkdir(path.dirname(key), { recursive: true, mode: 0o700 })
  await fs.writeFile(key + '.part', JSON.stringify({ opts, root, cache: [...cache] }), { mode: 0o600 })
  await fs.rename(key + '.part', key)
}
async function scan(job, ctx) {
  let saving
  const progress = setInterval(() => {
    if (!saving && !job.background)
      saving = saveProgress(job)
        .catch(() => {})
        .finally(() => {
          saving = null
        })
  }, 3000)
  try {
    const project = ctx.metadata()
    if (!(await walk(job, project, ctx.home))) {
      job.state = 'unchanged'
      return
    }
    const fresh = ctx.metadata()
    job.phase = 'Matching evidence'
    job.results = reconstruct(job, expandAssociations(fresh))
    if (!job.background) {
      job.runs = job.results.map((r) => summarizeRun(r, fresh))
      clearInterval(progress)
      await saving
      await saveProgress(job)
    }
    if (job.state !== 'canceled') job.state = 'ready'
  } catch (e) {
    if (job.state !== 'canceled') {
      job.state = 'failed'
      job.error = e.message
    }
  } finally {
    clearInterval(progress)
    await saving
    if (job.state === 'canceled') await fs.unlink(job.key).catch(() => {})
    for (const field of ['records', 'physical', 'hashes', 'oldByHash', 'folderKeys', 'cache'])
      delete job[field]
    if (!job.background)
      setTimeout(
        () => {
          if (jobs.get(job.key) === job) jobs.delete(job.key)
        },
        30 * 60 * 1000,
      ).unref()
  }
}
async function start(ctx, args, id = randomUUID(), cache = [], background = false) {
  const maps = await mounts()
  const root = await fs.realpath(nativePath(args.root, maps))
  const app = await fs.realpath(ctx.home).catch(() => path.resolve(ctx.home))
  if (root === app || within(path.join(app, 'scans'), root))
    throw Error('Choose a training folder outside the manager’s catalog')
  if (background && root !== args.root) throw Error('The root changed. Review the path before continuing.')
  const key = keyFor(ctx, id)
  if (jobs.has(key)) return jobs.get(key)
  const job = {
    id,
    key,
    root,
    maps,
    opts: makeOptions(args),
    background,
    state: 'scanning',
    visited: 0,
    observations: 0,
    processed: 0,
    bytes: 0,
    hashed: 0,
    current: '',
    warnings: [],
    duplicates: [],
    runs: [],
    records: [],
    folderKeys: new Map(),
    oldByHash: new Map(),
    physical: new Map(),
    hashes: new Map(),
    cache: new Map(cache),
  }
  if (!background) {
    await saveProgress(job)
    jobs.set(key, job)
  }
  job.done = scan(job, ctx)
  return job
}
async function lookup(ctx, id) {
  if (typeof id !== 'string' || !/^[a-f\d-]{36}$/.test(id)) throw Error('Unknown scan')
  const key = keyFor(ctx, id)
  if (jobs.has(key)) return jobs.get(key)
  const data = await fs.readFile(key, 'utf8').catch(() => null)
  if (!data) throw Error('Unknown or expired scan')
  const { root, opts, cache } = JSON.parse(data)
  return start(ctx, { ...opts, root }, id, cache)
}

// Rebuild the scanner's folder view before a rescan. User-confirmed merges
// and splits are reapplied afterwards, preserving run and checkpoint IDs.
function expandAssociations(project) {
  const runs = project.runs.filter((r) => !r.splitFrom).map((r) => ({ ...r }))
  for (const r of [...runs]) {
    for (const info of r.merged ?? []) {
      const files = r.files.filter((f) => info.files.includes(f.id))
      const checkpoints = r.checkpoints.filter((c) => info.checkpoints.includes(c.id))
      r.files = r.files.filter((f) => !files.includes(f))
      r.checkpoints = r.checkpoints.filter((c) => !checkpoints.includes(c))
      runs.push({ ...info, files, checkpoints })
    }
    for (const split of project.runs.filter((x) => x.splitFrom === r.id))
      r.checkpoints = [...r.checkpoints, ...split.checkpoints]
  }
  return { ...project, runs }
}
function associate(runs, decisions, actor) {
  for (const r of [...runs]) {
    const decision = Object.hasOwn(decisions, r.id) ? decisions[r.id] : null
    if (!decision) continue
    const changes = {}
    for (const field of ['name', 'brief', 'parent', 'experiment']) {
      if (typeof decision[field] === 'string' && r[field] !== decision[field])
        changes[field] = decision[field]
    }
    if (Object.keys(changes).length) {
      r.corrections.push({
        author: actor,
        created: now(),
        changes,
        previous: Object.fromEntries(Object.keys(changes).map((k) => [k, r[k]])),
      })
      Object.assign(r, changes)
    }
    if (decision.split?.length) {
      const split = new Set(decision.split)
      const checkpoints = r.checkpoints.filter((c) => split.has(c.id))
      if (!checkpoints.length) continue
      r.checkpoints = r.checkpoints.filter((c) => !split.has(c.id))
      const points = r.points.filter((p) => split.has(p.checkpoint))
      r.points = r.points.filter((p) => !split.has(p.checkpoint))
      const id = 'R-' + digest(r.id + ':split:' + decision.split.join(','))
      runs.push({ ...r, id, name: r.name + ' · split', splitFrom: r.id, points, checkpoints, files: [] })
    }
    if (decision.mergeInto) {
      const target = runs.find((other) => other.id === decision.mergeInto)
      if (!target || target === r || decisions[target.id]?.mergeInto)
        throw Error('Choose a separate selected run as the merge destination')
      // A long log can exceed V8's function argument limit.
      for (const key of ['points', 'files', 'checkpoints']) for (const item of r[key]) target[key].push(item)
      ;(target.merged ??= []).push({
        id: r.id,
        root: r.root,
        scanRoot: r.scanRoot,
        folderIdentity: r.folderIdentity,
        provenance: r.provenance,
        files: r.files.map((f) => f.id),
        checkpoints: r.checkpoints.map((c) => c.id),
      })
      runs.splice(runs.indexOf(r), 1)
    }
  }
}
function mergeRun(old, run) {
  if (!old) return run
  if (
    !old.scanRoot ||
    (old.root !== run.root &&
      old.folderIdentity !== run.folderIdentity &&
      !allFiles(old).some((f) => allFiles(run).some((g) => g.id === f.id)))
  )
    throw Error('The catalog changed. Scan again before importing.')
  // A verified migration retains the original path as a rollback target.
  // Re-scanning the old folder must not reverse the managed location switch.
  const migrated = new Map(
    allFiles(old)
      .filter((f) => f.migration && f.original?.path)
      .map((f) => [f.original.path, f]),
  )
  for (const file of allFiles(run)) {
    const previous = migrated.get(file.path)
    if (previous?.sha256 && previous.sha256 === file.sha256) Object.assign(file, previous)
  }
  const merged = { ...old, ...run }
  // Inferred metadata must never overwrite a later human correction.
  merged.corrections = [
    ...(old.corrections ?? []),
    ...run.corrections.filter((c) => !same(c.changes, old.corrections?.at(-1)?.changes)),
  ]
  for (const [field, prior] of Object.entries(old.provenance ?? {})) {
    if (run.provenance[field] && !same(prior, run.provenance[field])) {
      ;(merged.inferenceHistory ??= []).push({ field, ...prior, replaced: now() })
    }
    if (!same(prior?.value, old[field])) merged[field] = old[field]
  }
  for (const correction of merged.corrections) Object.assign(merged, correction.changes)
  merged.provenance = { ...old.provenance, ...run.provenance }
  merged.tags = old.tags
  if (!run.missingDependencies) delete merged.missingDependencies
  const fileIds = new Set(allFiles(run).map((f) => f.id))
  const extra = old.files.filter((f) => !fileIds.has(f.id) && !run.files.some((g) => g.path === f.path))
  merged.files = [...run.files, ...extra]
  const checkpoints = new Map(old.checkpoints.map((c) => [c.id, c]))
  for (const cp of run.checkpoints) {
    const prior = checkpoints.get(cp.id)
    const current = { ...prior, ...cp }
    if (prior) {
      if (cp.epoch == null && prior.epoch != null) current.epoch = prior.epoch
      if (cp.step == null && prior.step != null) current.step = prior.step
      if (cp.inference == null) delete current.inference
      if (cp.resumable == null) delete current.resumable
      if (!cp.missingDependencies) delete current.missingDependencies
    }
    for (const correction of prior?.corrections ?? []) Object.assign(current, correction.changes)
    checkpoints.set(cp.id, current)
  }
  merged.checkpoints = [...checkpoints.values()]
  // Missing sources retain their historical observations. A metrics file
  // observed again replaces its own rows, including valid same-step repeats.
  const updated = new Set(run.points.map((p) => p.source))
  for (const file of allFiles(run)) {
    if (updated.has(file.path)) for (const alias of file.aliases ?? []) updated.add(alias)
  }
  merged.points = [...old.points.filter((p) => !updated.has(p.source)), ...run.points]
  return merged
}
async function commit(ctx, job, args = {}) {
  if (job.state !== 'ready') throw Error('Wait for a completed scan preview')
  const chosen = job.results.filter((r) => !args.runs || args.runs.includes(r.id))
  if (!chosen.length) throw Error('Select at least one detected run')
  for (const r of chosen)
    for (const f of allFiles(r)) {
      if (!(await unchanged(f))) throw Error(f.name + ' changed after preview. Scan again.')
    }
  if (job.state !== 'ready') throw Error('Scan no longer available')
  const result = ctx.edit((p) => {
    const root = optionsFor(p, job.root)
    const edits = { ...root?.edits }
    for (const r of chosen) if (args.edits?.[r.id]) edits[r.id] = { ...edits[r.id], ...args.edits[r.id] }
    // Associations rearrange the arrays. Only formula evaluation mutates
    // point values, so keep a retryable preview without cloning every row.
    const selected = p.metrics.some((m) => m.formula)
      ? structuredClone(chosen)
      : chosen.map(({ points, ...run }) => ({ ...structuredClone(run), points: points.slice() }))
    for (const run of selected) {
      // Recheck inside the write transaction. Definitions can change since
      // preview, and watched folders use the same import path.
      const conflicts = formulaConflicts(run, p)
      if (conflicts.length)
        throw Error(
          run.id +
            ' has raw columns that conflict with calculated metrics. Remap ' +
            conflicts.join(', ') +
            ' in Column mapping and scan again.',
        )
      const edit = edits[run.id]
      if (edit?.mergeInto && p.runs.some((r) => r.id === run.id))
        throw Error('Merge runs during initial import to preserve referenced histories')
      if (edit?.split?.length && p.runs.some((r) => r.id === run.id) && !root?.edits?.[run.id]?.split)
        throw Error('Split runs during initial import')
    }
    associate(selected, edits, ctx.actor)
    const ids = []
    const metrics = new Set(p.metrics.map((m) => m.key))
    const empty = !p.runs.length
    const seen = new Set()
    for (const run of selected) {
      const index = p.runs.findIndex((r) => r.id === run.id)
      const merged = mergeRun(p.runs[index], run)
      if (index === -1) p.runs.push(merged)
      else p.runs[index] = merged
      ids.push(run.id)
      for (const point of run.points)
        for (const key of Object.keys(point.values)) {
          seen.add(key)
          if (metrics.has(key)) continue
          metrics.add(key)
          p.metrics.push({
            key,
            name: key,
            unit: '',
            precision: 3,
            source: point.source,
            version: 1,
            direction: /loss|latency|error|time|perplexity/i.test(key) ? 'min' : 'max',
            aggregation: 'best',
          })
        }
    }
    if (empty && seen.size && !seen.has(p.metric)) p.metric = [...seen][0]
    // Merge and split decisions describe relationships between folders. Field
    // corrections live on the run, so a later human edit always wins.
    const associations = Object.fromEntries(
      Object.entries(edits)
        .filter(([, d]) => d.mergeInto || d.split?.length)
        .map(([key, { mergeInto, split }]) => [key, { mergeInto, split }]),
    )
    const volume = job.volume
    const next = {
      ...job.opts,
      path: job.root,
      volume,
      edits: associations,
      watch: args.watch ?? root?.watch ?? job.opts.watch,
      status: 'local',
      lastScan: now(),
    }
    if (root) Object.assign(root, next)
    else p.roots.push(next)
    return { ids, imported: ids.length }
  })
  job.state = 'imported'
  delete job.results
  await fs.unlink(job.key).catch(() => {})
  await reconcile(ctx, { root: job.root })
  return result
}
async function reconcile(ctx, args) {
  const project = ctx.metadata()
  const roots = project.roots.filter((r) => !args.root || r.path === args.root)
  const result = { checked: 0, changed: 0, offline: 0, missing: 0, denied: 0 }
  const changes = []
  const rootChanges = []
  for (const root of roots) {
    const status = await fs.lstat(root.path, { bigint: true }).then(
      (s) => (s.isDirectory() && (!root.volume || root.volume === String(s.dev)) ? 'local' : 'offline'),
      (e) => statusForError(e, true),
    )
    if (status !== root.status) rootChanges.push({ path: root.path, status })
    for (const r of project.runs.filter((r) => r.scanRoot === root.path))
      for (const f of allFiles(r)) {
        if (!f.path || f.quarantine || ['drive', 'removed'].includes(f.status) || !within(root.path, f.path))
          continue
        result.checked++
        let state = status
        if (status === 'local') {
          try {
            const st = await fs.lstat(f.path, { bigint: true })
            const id = String(st.dev) + ':' + String(st.ino)
            if (
              !st.isFile() ||
              !within(root.path, await fs.realpath(f.path)) ||
              (f.identity && f.identity !== id) ||
              f.size !== Number(st.size) ||
              f.mtime !== Number(st.mtimeNs) / 1e6
            )
              state = 'missing'
          } catch (e) {
            state = statusForError(e)
          }
        }
        if (state !== 'local') result[state]++
        if (state !== f.status) changes.push({ id: f.id, path: f.path, previous: f.status, status: state })
      }
  }
  if (!changes.length && !rootChanges.length) return result
  ctx.edit((p) => {
    for (const change of rootChanges) {
      const root = optionsFor(p, change.path)
      if (root) Object.assign(root, { status: change.status, lastChecked: now() })
    }
    const index = new Map(changes.map((c) => [c.id + '\0' + c.path, c]))
    for (const r of p.runs)
      for (const f of allFiles(r)) {
        const change = index.get(f.id + '\0' + f.path)
        if (change && change.previous === f.status && !f.quarantine) {
          f.status = change.status
          f.lastChecked = now()
          result.changed++
        }
      }
  })
  return result
}

export function startWatchers(ctx, interval = 60000) {
  let running = false,
    closed = false
  async function refresh(root) {
    const job = await start(ctx, { ...root, root: root.path }, randomUUID(), [], true)
    await job.done
    if (closed || job.state === 'unchanged') return
    if (job.state === 'failed') throw Error(job.error)
    const current = ctx.metadata()
    if (!optionsFor(current, root.path)?.watch) return
    const old = new Map(
      expandAssociations(current)
        .runs.filter((r) => r.scanRoot === root.path)
        .map((r) => [r.id, r]),
    )
    const known = job.results.filter((r) => old.has(r.id))
    const changed = known.some((r) => {
      const previous = new Map(allFiles(old.get(r.id)).map((f) => [f.original?.path || f.path, f]))
      return allFiles(r).some((f) => {
        const prior = previous.get(f.path)
        // Rewriting identical data retains the file ID. Refresh its stat
        // evidence too, or reconciliation keeps reporting a missing file.
        return (
          !prior ||
          prior.id !== f.id ||
          (!prior.original && (prior.changedNs !== f.changedNs || prior.mtime !== f.mtime))
        )
      })
    })
    if (changed) {
      const result = await commit(ctx, job, { runs: known.map((r) => r.id) })
      ctx.event('scan.watch.import', root.path, { ids: result.ids, outcome: 'ok' })
    }
  }
  async function tick() {
    if (running || closed) return
    running = true
    try {
      const summary = ctx.summary()
      if (summary.hasRoots === false) return
      await reconcile(ctx, {})
      if (closed || summary.watching === false) return
      for (const root of ctx.metadata().roots) {
        if (!root.watch || root.status !== 'local' || closed) continue
        try {
          await refresh(root)
        } catch (e) {
          // An unresolved mapping in one folder must not block other roots.
          if (!closed) ctx.event('scan.watch.error', root.path, { message: e.message, outcome: 'error' })
        }
      }
    } catch (e) {
      if (!closed) ctx.event('scan.watch.error', 'discovery', { message: e.message, outcome: 'error' })
    } finally {
      running = false
    }
  }
  void tick()
  const timer = setInterval(tick, interval)
  timer.unref()
  return () => {
    closed = true
    clearInterval(timer)
  }
}

export async function handle(ctx, action, args = {}) {
  if (action === 'scan.formats') return formats
  if (action === 'scan.pending') {
    const folder = path.dirname(keyFor(ctx, 'pending'))
    const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => [])
    const pending = []
    for (const entry of entries) {
      if (!entry.isFile() || !/^[a-f\d-]{36}\.json$/.test(entry.name)) continue
      const key = path.join(folder, entry.name)
      if (jobs.has(key)) continue
      try {
        const { root, opts } = JSON.parse(await fs.readFile(key, 'utf8'))
        const { mtime } = await fs.stat(key)
        pending.push({ id: entry.name.slice(0, -5), root, opts, saved: mtime.toISOString() })
      } catch {
        /* A concurrently completed scan may have removed its journal. */
      }
    }
    return pending.sort((a, b) => b.saved.localeCompare(a.saved))
  }
  if (action === 'scan.discard') {
    if (!/^[a-f\d-]{36}$/.test(args.id)) throw Error('Unknown scan')
    const key = keyFor(ctx, args.id)
    if (jobs.has(key)) throw Error('Cancel this active scan before discarding it.')
    await fs.unlink(key)
    return { discarded: true }
  }
  if (action === 'scan.start') {
    const job = await start(ctx, args)
    return { id: job.id }
  }
  if (action === 'scan.reconcile') return reconcile(ctx, args)
  if (action === 'scan.watch')
    return ctx.edit((p) => {
      const root = optionsFor(p, args.root)
      if (!root) throw Error('Import this root before enabling watch')
      root.watch = !!args.watch
      return root
    })
  if (action === 'scan.export') {
    const run = ctx.read().runs.find((r) => r.id === args.run)
    if (!run) throw Error('Unknown run')
    return {
      schema: 1,
      run_id: run.externalId || run.id,
      source: run.source,
      name: run.name,
      status: run.status,
      experiment: run.experiment,
      ...protocolFields(run),
      ...metricHistory(run),
      preprocessing: run.preprocessing,
      points: run.points.map((pt) => ({
        ...observationFields(pt),
        step: pt.step,
        epoch: pt.epoch,
        time: pt.time,
        elapsed: pt.elapsed,
        checkpoint: pt.checkpoint,
        values: pt.values,
      })),
      checkpoints: run.checkpoints.map((c) => ({
        id: c.id,
        step: c.step,
        epoch: c.epoch,
        files: c.files.map((f) => ({ name: f.name, sha256: f.sha256, size: f.size })),
      })),
    }
  }
  const job = await lookup(ctx, args.id)
  if (action === 'scan.status') return summary(job)
  if (action === 'scan.control') {
    const command = args.command
    if (command === 'pause' && job.state === 'scanning') job.state = 'paused'
    else if (command === 'resume' && job.state === 'paused') job.state = 'scanning'
    else if (command === 'cancel' && job.state !== 'imported') {
      job.state = 'canceled'
      delete job.results
      await fs.unlink(job.key).catch(() => {})
    } else throw Error('Invalid scan command for ' + job.state)
    return summary(job)
  }
  if (action === 'scan.import') return commit(ctx, job, args)
  throw Error('Unknown scan action')
}
