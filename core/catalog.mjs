import { cite } from './evidence.mjs'
import { saveMetric } from './formulas.mjs'
import { freezeComparisonRuns } from './report.mjs'
import { connect } from './store.mjs'
import { findRecords } from './search.mjs'
import { agentData, prepareAgentSearch } from './agent-data.mjs'
import { sanitized } from './recorder.mjs'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { example, project, now, id } from './example.mjs'
import {
  best,
  projectBrief,
  compare,
  compareCheckpoints,
  metric,
  rank,
  canonical,
  files,
  storageUsage,
} from './analytics.mjs'

const defaults = { read: true, annotate: false, launch: false, transfer: false, share: false, remove: false }
const readable = [
  'context',
  'search',
  'compare',
  'plot',
  'storage.plan',
  'drive.preview',
  'queue.preview',
  'run.system',
  'run.status',
]
export const defaultHome = () => process.env.MLM_HOME || path.join(os.homedir(), '.mlm')
const pick = (v, keys) => Object.fromEntries(keys.filter((k) => Object.hasOwn(v, k)).map((k) => [k, v[k]]))
function summarize(p) {
  const running = p.runs.filter((r) => r.status === 'running').length
  const starting = p.jobs.some((j) => j.status === 'starting')
  const fastPoll = !!(p.scheduler || p.webhook || p.jobs.some((j) => j.batchId && j.status === 'queued'))
  return {
    ...pick(p, ['id', 'name', 'objective', 'updated', 'starred', 'example']),
    busy: [...p.jobs, ...p.runs, ...p.transfers].some((x) =>
      ['queued', 'starting', 'paused', 'running'].includes(x.status),
    ),
    count: p.runs.length,
    running,
    starting,
    fastPoll,
    notifications: !!p.settings?.notifications,
    executionPending: !!(
      fastPoll ||
      running ||
      starting ||
      p.transfers.some((t) => t.status === 'failed' && !p.alerts?.some((a) => a.transfer === t.id))
    ),
    hasRoots: !!p.roots?.length,
    watching: !!p.roots?.some((r) => r.watch),
    archivePending: !!(p.backupRule || p.catalogSync?.enabled || p.offloadRule?.enabled),
    transferring: p.transfers.some((t) =>
      ['queued', 'running', 'uploading', 'downloading'].includes(t.status),
    ),
    ...storageUsage(p.runs),
    warnings: p.runs.filter((r) => ['failed', 'interrupted'].includes(r.status)).length,
    locations: [...new Set(p.runs.map((r) => r.location).filter(Boolean))],
  }
}
export function open(home = defaultHome(), desktop) {
  const store = connect(home, summarize)
  const { db, list, insert, workloads } = store
  const legacyUsage = new Map()
  store.seed(example)
  function context(key, human = true, actor = human ? 'Researcher' : 'Agent', client = 'desktop') {
    const read = () => store.read(key)
    const metadata = (options) => store.read(key, true, options)
    const summary = () => store.summary(key)
    const edit = (fn) => store.edit(key, fn)
    function event(action, target, details = {}) {
      const entry = { id: id(), created: now(), actor, client, action, target, ...details }
      db.prepare('INSERT INTO audit VALUES(?,?,?)').run(entry.id, key, JSON.stringify(entry))
    }
    async function dispatch(action, args = {}) {
      const fields = Object.keys(args).filter((k) => !['token', 'secret', 'password'].includes(k))
      const audit = (outcome, target) =>
        event(action, target || args.run || args.id || key, { outcome, fields })
      const record =
        !human ||
        ![
          'list',
          'preferences',
          'get',
          'activity',
          'drive.status',
          'run.system',
          'scan.status',
          'scan.formats',
          'catalog.location',
          'catalog.search',
          'catalog.previewImport',
          'file.preview',
        ].includes(action)
      try {
        let canRead = human
        if (!human) {
          const policy = { ...defaults, ...metadata().settings.permissions }
          canRead = !!policy.read
          const scope = readable.includes(action)
            ? 'read'
            : [
                  'note',
                  'plot.save',
                  'run.register',
                  'run.metric',
                  'run.checkpoint',
                  'run.heartbeat',
                  'run.finalize',
                  'run.fail',
                  'queue.propose',
                  'queue.reserve',
                  'queue.release',
                  'queue.renew',
                  'run.suggest',
                ].includes(action)
              ? 'annotate'
              : action === 'run.launch'
                ? 'launch'
                : action === 'drive.backup'
                  ? 'transfer'
                  : null
          if (!scope || !policy[scope]) throw Error('Permission denied for ' + action)
          if (action === 'run.launch') action = 'queue.propose'
        }
        const result = await perform(ctx, action, args)
        if (record) audit('ok', result?.id)
        if (!canRead) return { ok: true, ...pick(result || {}, ['id', 'status', 'created']) }
        if (
          !human &&
          (action.startsWith('run.') ||
            action.startsWith('queue.') ||
            ['note', 'context', 'search'].includes(action))
        )
          return agentData(result ?? { ok: true })
        return result ?? { ok: true }
      } catch (e) {
        if (record) audit('error')
        throw e
      }
    }
    const ctx = {
      home,
      projectId: key,
      snapshot: (known, options) => store.snapshot(key, known, options),
      sourceFiles: (digest) => store.sourceFiles(key, digest),
      frozenPlot: (id) => store.frozenPlot(key, id),
      figureEvidence: (run) => store.figureEvidence(key, run),
      // Reconstruct worker hints for catalogs written before they existed.
      serviceSummary: () => summarize(metadata()),
      summary,
      executionPending: () => summary().executionPending !== false,
      appendMetrics: (runId, fn, options) => store.appendMetrics(key, runId, fn, options),
      receipt: (eventId, full) => store.receipt(key, eventId, full),
      readRun: (runId) => store.readRun(key, runId),
      human,
      actor,
      client,
      read,
      metadata,
      edit,
      editMetadata: (fn) => store.editMetadata(key, fn),
      event,
      dispatch,
      list,
      workloads,
      desktop,
    }
    return ctx
  }
  async function perform(ctx, action, a) {
    const { read, edit } = ctx
    if (action === 'readiness.check') return (await import('./readiness.mjs')).checkReadiness(ctx, a)
    if (action === 'catalog.check') return store.check()
    if (action === 'catalog.backup') return store.backup()
    if (action === 'catalog.location') return store.location
    if (action === 'catalog.search') {
      function* metadata() {
        for (const item of list()) yield store.read(item.id, true)
      }
      return findRecords(metadata(), a)
    }
    if (action === 'catalog.previewImport' || action === 'catalog.import')
      return (await import('./manager-import.mjs')).managerImport(store, a, action === 'catalog.import')
    if (action === 'list') {
      const items = list()
      // Older schema-2 summaries gain per-volume totals on their next edit.
      if (a.volumes)
        for (const item of items) {
          if (item.volumes) continue
          if (!legacyUsage.has(item.id) || legacyUsage.get(item.id).revision !== item.revision) {
            legacyUsage.set(item.id, {
              revision: item.revision,
              usage: storageUsage(store.read(item.id, true).runs),
            })
          }
          Object.assign(item, legacyUsage.get(item.id).usage)
        }
      return items
    }
    if (action === 'preferences') {
      const saved = JSON.parse(db.prepare('SELECT data FROM preferences WHERE id=1').get()?.data || '{}')
      if (!a.view) return saved
      const recent = saved.recent || {}
      if (a.current && a.view !== 'Projects') recent[a.current] = pick(a, ['view', 'run'])
      const next = { ...pick(a, ['view', 'current', 'dark', 'run']), recent }
      db.prepare('INSERT OR REPLACE INTO preferences VALUES(1,?)').run(JSON.stringify(next))
      return next
    }
    if (action === 'create') return insert(a.example ? example(id()) : project(a.name, a.objective))
    if (action === 'get') return read()
    if (action === 'activity')
      return db
        .prepare('SELECT data FROM audit WHERE project=? ORDER BY rowid DESC LIMIT 500')
        .all(ctx.projectId)
        .map((r) => JSON.parse(r.data))
    if (action === 'project.update')
      return ctx.editMetadata((p) => {
        if (Object.hasOwn(a, 'name') && !a.name?.trim()) throw Error('Project name is required')
        if (a.metric && !p.metrics.some((m) => m.key === a.metric)) throw Error('Unknown metric')
        if (a.baseline && !p.runs.some((r) => r.id === a.baseline)) throw Error('Unknown baseline')
        Object.assign(
          p,
          pick(a, ['name', 'objective', 'starred', 'baseline', 'metric', 'views', 'experiments', 'testSets']),
        )
        if (a.settings) Object.assign(p.settings, a.settings)
        return summarize(p)
      })
    if (action === 'experiment')
      return edit((p) => {
        const experiments = (p.experiments ??= [])
        let current = experiments.find((e) => e.name === a.name)
        if (!current) {
          current = { name: a.name, id: id(), revisions: [] }
          experiments.push(current)
        }
        const rev = { ...pick(a, ['brief', 'tags', 'hypothesis']), author: ctx.actor, created: now() }
        current.revisions.push(rev)
        Object.assign(current, rev)
        return current
      })
    if (action === 'correct')
      return edit((p) => {
        const r = p.runs.find((r) => r.id === a.run)
        if (!r) throw Error('Unknown run')
        const t = a.checkpoint ? r.checkpoints.find((c) => c.id === a.checkpoint) : r
        if (!t) throw Error('Unknown checkpoint')
        const change = pick(
          a,
          a.checkpoint
            ? ['brief', 'starred', 'pinned', 'published']
            : [
                'brief',
                'starred',
                'tags',
                'name',
                'experiment',
                'parent',
                'relation',
                'dataset',
                'split',
                'preprocessing',
                'evaluation',
                'environment',
                'config',
                'observed',
                'seed',
                'protocol',
                'precision',
                'initialization',
                'revision',
                'hardware',
              ],
        )
        for (const field of ['config', 'observed']) {
          if (Object.hasOwn(change, field)) change[field] = sanitized(change[field])
        }
        if (change.parent) {
          const visited = new Set([r.id])
          let ancestor = change.parent
          while (ancestor) {
            if (visited.has(ancestor)) throw Error('Parent relationship would form a loop')
            visited.add(ancestor)
            let pr = p.runs.find((r) => r.id === ancestor)
            if (!pr) throw Error('Unknown parent')
            ancestor = pr.parent
          }
        }
        ;(t.corrections ??= []).push({
          created: now(),
          author: ctx.actor,
          previous: pick(t, Object.keys(change)),
          changes: change,
        })
        Object.assign(t, change)
        if (!a.checkpoint && Object.hasOwn(change, 'experiment')) void r.points
        return t
      })
    if (action === 'metric') return edit((p) => saveMetric(p, a, ctx.actor))
    if (action === 'comparison.save')
      return edit((p) => {
        if (
          !a.name?.trim() ||
          !p.metrics.some((m) => m.key === a.key) ||
          !p.runs.some((r) => r.id === a.baseline) ||
          !a.runs?.length
        )
          throw Error('Choose a name, baseline, metric and runs')
        const data = {
          ...pick(a, ['name', 'baseline', 'key', 'window', 'threshold', 'runs', 'constraint', 'limit']),
          id: id(),
          created: now(),
        }
        ;(p.comparisons ??= []).unshift(data)
        return data
      })
    if (action === 'verify')
      return edit((p) => {
        const original = p.runs.find((r) => r.id === a.run),
          repeat = p.runs.find((r) => r.id === a.repeat)
        if (!original || !repeat || original === repeat) throw Error('Choose a separate recorded rerun')
        if (!Number.isFinite(a.tolerance) || a.tolerance < 0) throw Error('Provide a nonnegative tolerance')
        const row = compare(p, [a.repeat], a.run, a.metric)[0]
        const drift = ['environment', 'hardware', 'precision', 'revision', 'seed', 'config'].filter(
          (k) => JSON.stringify(original[k]) !== JSON.stringify(repeat[k]),
        )
        const status =
          !row.comparable || row.delta == null || original.status !== 'completed'
            ? 'Inconclusive'
            : !row.delta
              ? 'Exact match'
              : Math.abs(row.delta) <= a.tolerance
                ? 'Within tolerance'
                : 'Outside tolerance'
        const result = {
          id: id(),
          created: now(),
          repeat: a.repeat,
          metric: a.metric,
          tolerance: a.tolerance,
          drift,
          status,
          warnings: row.warnings,
          delta: row.delta,
          description: a.repeat + ' · ' + a.metric + ' · ' + row.change + ' · tolerance ' + a.tolerance,
        }
        ;(original.checks ??= []).push(result)
        if (!original.verification || ['Exact match', 'Within tolerance'].includes(status))
          original.verification = result
        return result
      })
    if (action === 'note')
      return edit((p) => {
        const prior = a.supersedes && p.notes.find((n) => n.id === a.supersedes)
        if (a.supersedes && !prior) throw Error('Previous note not found')
        if (!ctx.human && (prior?.author === 'Researcher' || prior?.private))
          throw Error('Human corrections are protected')
        const evidence = (a.evidence ?? prior?.evidence ?? []).map((e) => {
          const existing = prior?.evidence?.find((ref) => canonical(ref) === canonical(e))
          if (existing) return existing
          const reference = cite(p, e)
          return ctx.human ? reference : agentData(reference)
        })
        const entry = {
          ...pick(a, ['method', 'verdict', 'supersedes', 'kind', 'reproduce_from', 'baseline_run_id']),
          private: !!(a.private ?? prior?.private),
          subject: a.subject || a.run_id || prior?.subject || p.id,
          id: id(),
          created: now(),
          author: ctx.actor,
          text: a.text || a.brief,
          next: a.next || a.next_step,
          evidence,
        }
        if (typeof entry.text !== 'string' || !entry.text.trim()) throw Error('Write a note first')
        const revisingBrief = prior && projectBrief(p) === prior
        p.notes.push(entry)
        if (ctx.human && a.featured === false) {
          if (revisingBrief) {
            p.brief = ''
            p.next = ''
            delete p.featured
          }
        } else if ((ctx.human && (a.featured || revisingBrief)) || !p.brief) {
          p.brief = entry.text
          p.next = entry.next || ''
          p.featured = entry.id
        }
        const r = p.runs.find((r) => r.id === entry.subject)
        if (r) r.pendingBrief = false
        return entry
      })
    if (action === 'plot.save' || action === 'plot') {
      const p = read(),
        query = pick(a, [
          'name',
          'metrics',
          'runs',
          'checkpoints',
          'kind',
          'x',
          'pinned',
          'log',
          'colors',
          'low',
          'high',
          'smooth',
          'xLow',
          'xHigh',
          'logX',
          'group',
          'band',
          'unitOverrides',
          'axisLimits',
          'window',
        ])
      if (a.copyFrom && action === 'plot.save' && a.freeze) {
        const prior = p.plots.find((q) => q.id === a.copyFrom && q.frozen)
        if (!prior) throw Error('Frozen source not found')
        if (prior.gallery && !ctx.human) throw Error('Use the desktop to copy an advanced figure')
        const copy = {
          ...prior,
          id: id(),
          sourcePlot: prior.id,
          author: ctx.actor,
          name: a.name || prior.name,
          pinned: !!a.pinned,
        }
        return edit((q) => {
          q.plots.push(copy)
          return copy
        })
      }
      if (a.gallery) {
        if (action !== 'plot.save' || !ctx.human) throw Error('Use the desktop to save an advanced figure')
        const { galleryPreset } = await import('./advanced.mjs')
        return edit((project) => {
          const plot = {
            ...galleryPreset(project, a),
            id: id(),
            name: a.name?.trim() || a.gallery.kind,
            pinned: !!a.pinned,
            created: now(),
            author: ctx.actor,
          }
          project.plots.push(plot)
          return plot
        })
      }
      query.metrics ??= [p.metric]
      query.x ??= 'epoch'
      if (!Array.isArray(query.metrics) || !query.metrics.length) throw Error('Select a metric')
      if (
        !query.metrics.every(
          (k) =>
            p.metrics.some((m) => m.key === k) ||
            p.runs.some((r) => r.points.some((pt) => Object.hasOwn(pt.values, k))),
        )
      )
        throw Error('Unknown metric')
      if (query.runs?.some((i) => !p.runs.some((r) => r.id === i))) throw Error('Unknown run')
      const rows = (await import('./plotData.mjs')).plotRows(p, query)
      if (action === 'plot') return rows
      if (query.kind && !['bar', 'line', 'scatter'].includes(query.kind)) throw Error('Unknown plot type')
      query.runs ??= p.runs.map((r) => r.id)
      const plot = {
        ...query,
        id: id(),
        created: now(),
        author: ctx.actor,
        ...(a.freeze
          ? { frozen: rows, definitions: p.metrics, frozenRuns: freezeComparisonRuns(p, query) }
          : {}),
      }
      return edit((q) => {
        q.plots.push(plot)
        return plot
      })
    }
    if (action === 'compare') {
      const p = read()
      if (a.checkpoints) {
        if (a.runs?.length) throw Error('Choose either run IDs or checkpoint IDs for a comparison')
        return compareCheckpoints(p, a.checkpoints, a.baseline, a.metric, a.window)
      }
      return compare(p, a.runs || p.runs.map((r) => r.id), a.baseline, a.metric, a.window)
    }
    if (action === 'context' || action === 'search') {
      const p = read(),
        q = String(a.query || '').toLowerCase()
      const superseded = new Set(p.notes.map((n) => n.supersedes).filter(Boolean))
      if (!ctx.human) prepareAgentSearch(p)
      const matches = action === 'search' ? findRecords([p], a, superseded) : null
      const hits = new Set(matches?.items.map((item) => item.run || item.subject))
      const attempts = p.runs
        .filter(
          (r) =>
            hits.has(r.id) ||
            JSON.stringify([
              r.id,
              r.name,
              r.brief,
              r.experiment,
              r.error,
              r.tags,
              r.config,
              r.dataset,
              r.seed,
              r.revision,
              r.evaluation,
              r.observed,
              r.corrections,
              p.notes.filter((n) => n.subject === r.id),
            ])
              .toLowerCase()
              .includes(q),
        )
        .map((r) => {
          const differences = ['revision', 'dataset', 'seed', 'evaluation', 'config'].filter(
            (k) => a[k] != null && canonical(a[k]) !== canonical(r[k]),
          )
          return {
            ...pick(r, [
              'id',
              'brief',
              'name',
              'parent',
              'experiment',
              'status',
              'error',
              'seed',
              'config',
              'dataset',
              'evaluation',
              'revision',
              'pendingBrief',
              'repeatReason',
              'corrections',
              'observed',
              'hypothesis',
              'host',
            ]),
            best: best(r, metric(p))?.id,
            missing: files(r)
              .filter((f) => f.status !== 'local')
              .map((f) => f.name),
            differences,
            match:
              differences.length === 1 && differences[0] === 'seed'
                ? 'new seed'
                : differences.length
                  ? 'related'
                  : a.config
                    ? 'repeat candidate'
                    : undefined,
          }
        })
      return {
        ...summarize(p),
        brief: p.brief,
        next: p.next,
        baseline: p.baseline,
        metric: p.metric,
        ranking: rank(p),
        ...(matches ? { matches } : {}),
        attempts,
        notes: p.notes.filter((n) => !superseded.has(n.id)),
        history: p.notes.filter((n) => superseded.has(n.id)),
        questions: p.notes.filter((n) => n.kind === 'question' && !superseded.has(n.id)),
        reserved: (p.reservations || [])
          .filter((r) => !r.released)
          .map((r) => pick(r, ['run', 'actor', 'gpuHours', 'bytes', 'expires'])),
        jobs: p.jobs.map((j) => pick(j, ['name', 'status', 'run'])),
        budgets: pick(p.settings, ['diskBudget', 'gpuBudget', 'maxSeconds']),
      }
    }
    if (action === 'file.preview') {
      const file = ctx
        .metadata()
        .runs.flatMap(files)
        .find((f) => f.id === a.id)
      if (!file || file.status !== 'local' || file.demo || !file.path || !fs.lstatSync(file.path).isFile())
        throw Error('File unavailable')
      const structured = await (await import('./preview.mjs')).previewFile(file, a)
      if (structured) return structured
      const ext = path.extname(file.path).toLowerCase()
      const media = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.mp3': 'audio/mpeg',
        '.wav': 'audio/wav',
        '.mp4': 'video/mp4',
        '.webm': 'video/webm',
      }[ext]
      if (!media && !/\.(txt|py|md|log|jsonl?|ya?ml|csv|tsv|toml|safetensors)$/.test(ext))
        throw Error('No safe preview for this type')
      const fd = fs.openSync(file.path, 'r')
      try {
        const buf = Buffer.alloc(media ? 16777216 : 262144)
        const data = buf.subarray(0, fs.readSync(fd, buf))
        return {
          media,
          data: media ? data.toString('base64') : null,
          text: media ? null : data.toString(),
          truncated: data.length < file.size,
        }
      } finally {
        fs.closeSync(fd)
      }
    }
    if (action.startsWith('wsl.')) return (await import('./wsl.mjs')).handle(ctx, action, a)
    if (action.startsWith('scan.')) return (await import('./discovery.mjs')).handle(ctx, action, a)
    if (/^(drive|storage)\./.test(action)) return (await import('./archive.mjs')).handle(ctx, action, a)
    if (/^(evaluation|dataset)\./.test(action))
      return (await import('./evaluations.mjs')).handle(ctx, action, a)
    if (/^(queue|run)\./.test(action)) return (await import('./execution.mjs')).handle(ctx, action, a)
    throw Error('Unknown action ' + action)
  }
  return { context, list, version: store.version, close: () => db.close() }
}
