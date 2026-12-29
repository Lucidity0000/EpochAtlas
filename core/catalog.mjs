import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { example, project, now, id } from './example.mjs'
import { best, compare, metric, rank, rowsFor, score, calculate, files, totals } from './analytics.mjs'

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
  return {
    ...pick(p, ['id', 'name', 'objective', 'updated', 'starred', 'example']),
    busy: [...p.jobs, ...p.runs, ...p.transfers].some((x) =>
      ['queued', 'starting', 'paused', 'running'].includes(x.status),
    ),
    count: p.runs.length,
    running: p.runs.filter((r) => r.status === 'running').length,
    bytes: totals(p.runs),
    warnings: p.runs.filter((r) => ['failed', 'interrupted'].includes(r.status)).length,
    locations: [...new Set(p.runs.map((r) => r.location).filter(Boolean))],
  }
}
export function open(home = defaultHome()) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path.join(home, 'catalog.sqlite'))
  db.exec('PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;')
  if (!db.prepare('PRAGMA user_version').get().user_version) {
    db.exec(
      'BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,data TEXT NOT NULL);CREATE TABLE IF NOT EXISTS audit(id TEXT PRIMARY KEY,project TEXT,data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS audit_project ON audit(project); PRAGMA user_version=1;COMMIT;',
    )
  }
  db.exec('CREATE TABLE IF NOT EXISTS preferences(id INTEGER PRIMARY KEY,data TEXT NOT NULL)')
  function insert(p) {
    db.prepare('INSERT INTO projects VALUES(?,?)').run(p.id, JSON.stringify(p))
    return p
  }
  if (!db.prepare('SELECT 1 FROM projects LIMIT 1').get())
    db.prepare('INSERT OR IGNORE INTO projects VALUES(?,?)').run('transformer', JSON.stringify(example()))
  const list = () =>
    db
      .prepare('SELECT data FROM projects')
      .all()
      .map((o) => summarize(JSON.parse(o.data)))
      .sort((a, b) => b.updated.localeCompare(a.updated))
  function context(key, human = true, actor = human ? 'Researcher' : 'Agent', client = 'desktop') {
    const read = () => {
      const row = db.prepare('SELECT data FROM projects WHERE id=?').get(key)
      if (!row) throw Error('Project not found')
      return JSON.parse(row.data)
    }
    function edit(fn) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const p = read(),
          result = fn(p)
        if (result?.then) throw Error('Async transaction')
        p.updated = now()
        db.prepare('UPDATE projects SET data=? WHERE id=?').run(JSON.stringify(p), key)
        db.exec('COMMIT')
        return result
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    }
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
          'file.preview',
        ].includes(action)
      try {
        if (!human) {
          const policy = { ...defaults, ...read().settings.permissions }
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
        return result ?? { ok: true }
      } catch (e) {
        if (record) audit('error')
        throw e
      }
    }
    const ctx = { home, human, actor, client, read, edit, event, dispatch, list }
    return ctx
  }
  async function perform(ctx, action, a) {
    const { read, edit } = ctx
    if (action === 'list') return list()
    if (action === 'preferences') {
      if (a.view)
        db.prepare('INSERT OR REPLACE INTO preferences VALUES(1,?)').run(
          JSON.stringify(pick(a, ['view', 'current', 'dark', 'run'])),
        )
      return JSON.parse(db.prepare('SELECT data FROM preferences WHERE id=1').get()?.data || '{}')
    }
    if (action === 'create') return insert(a.example ? example(id()) : project(a.name, a.objective))
    if (action === 'get') return read()
    if (action === 'activity')
      return db
        .prepare('SELECT data FROM audit WHERE project=? ORDER BY rowid DESC LIMIT 500')
        .all(read().id)
        .map((r) => JSON.parse(r.data))
    if (action === 'project.update')
      return edit((p) => {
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
                'hardware',
              ],
        )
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
        return t
      })
    if (action === 'metric')
      return edit((p) => {
        if (!Number.isInteger(a.precision ?? 3) || (a.precision ?? 3) < 0 || (a.precision ?? 3) > 10)
          throw Error('Precision must be an integer from 0 to 10')
        const item = pick(a, [
          'key',
          'name',
          'split',
          'unit',
          'precision',
          'direction',
          'aggregation',
          'description',
          'formula',
          'group',
        ])
        if (!/^[a-zA-Z_]\w*$/.test(item.key) || Object.hasOwn(Object.prototype, item.key))
          throw Error('Choose a metric key such as val_accuracy')
        const prior = p.metrics.find((m) => m.key === item.key)
        item.version = (prior?.version || 0) + 1
        item.source = ctx.actor
        if (item.formula) {
          if (
            p.runs.some((r) => r.points.some((pt) => Object.hasOwn(pt.values, item.key))) &&
            !prior?.formula
          )
            throw Error('Choose a new key to preserve raw measurements')
          if (item.formula.match(/[a-zA-Z_]\w*/g)?.includes(item.key)) throw Error('Recursive formula')
          calculate(item.formula, {})
          for (let r of p.runs)
            for (let pt of r.points) pt.values[item.key] = calculate(item.formula, pt.values)
        }
        if (prior?.formula && !item.formula) throw Error('A calculated metric needs a formula')
        if (prior) (p.metricHistory ??= []).push(prior)
        p.metrics = [...p.metrics.filter((m) => m.key !== item.key), { ...metric(p, item.key), ...item }]
        return item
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
        if (!ctx.human && prior?.author === 'Researcher') throw Error('Human corrections are protected')
        const evidence = (a.evidence ?? prior?.evidence ?? []).map((e) => {
          let r = p.runs.find((r) => r.id === e.run_id)
          if (!r) throw Error('Evidence run not found')
          if (!e.metric) return { run_id: r.id }
          const value =
            e.epoch != null
              ? r.points.find((pt) => pt.epoch === e.epoch && Number.isFinite(pt.values[e.metric]))?.values[
                  e.metric
                ]
              : score(r, { ...metric(p, e.metric), aggregation: e.selection || 'best' })
          if (!Number.isFinite(value)) throw Error('Evidence not found for ' + e.metric)
          return { ...pick(e, ['run_id', 'metric', 'epoch', 'selection']), value }
        })
        const entry = {
          ...pick(a, ['method', 'verdict', 'supersedes', 'kind', 'reproduce_from', 'baseline_run_id']),
          subject: a.subject || a.run_id || prior?.subject || p.id,
          id: id(),
          created: now(),
          author: ctx.actor,
          text: a.text || a.brief,
          next: a.next || a.next_step,
          evidence,
        }
        if (typeof entry.text !== 'string' || !entry.text.trim()) throw Error('Write a note first')
        p.notes.push(entry)
        if (
          (ctx.human && (a.featured || (prior && (p.featured === prior.id || p.brief === prior.text)))) ||
          !p.brief
        ) {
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
        ])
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
      const rows = rowsFor(p, query)
      if (action === 'plot') return rows
      if (query.kind && !['bar', 'line', 'scatter'].includes(query.kind)) throw Error('Unknown plot type')
      query.runs ??= p.runs.map((r) => r.id)
      const plot = {
        ...query,
        id: id(),
        created: now(),
        author: ctx.actor,
        ...(a.freeze ? { frozen: rows, definitions: p.metrics } : {}),
      }
      return edit((q) => {
        q.plots.push(plot)
        return plot
      })
    }
    if (action === 'compare') {
      const p = read()
      return compare(p, a.runs || p.runs.map((r) => r.id), a.baseline, a.metric, a.window)
    }
    if (action === 'context' || action === 'search') {
      let p = read(),
        q = (a.query || '').toLowerCase()
      const attempts = p.runs
        .filter((r) =>
          JSON.stringify([
            r.id,
            r.name,
            r.brief,
            r.experiment,
            r.error,
            r.tags,
            r.config,
            r.dataset,
            p.notes.filter((n) => n.subject === r.id),
          ])
            .toLowerCase()
            .includes(q),
        )
        .map((r) => {
          const differences = ['revision', 'dataset', 'seed', 'evaluation', 'config'].filter(
            (k) => a[k] != null && JSON.stringify(a[k]) !== JSON.stringify(r[k]),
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
        attempts,
        notes: p.notes.filter((n) => !p.notes.some((o) => o.supersedes === n.id)),
        history: p.notes.filter((n) => p.notes.some((o) => o.supersedes === n.id)),
        jobs: p.jobs.map((j) => pick(j, ['name', 'status', 'run'])),
        budgets: pick(p.settings, ['diskBudget', 'gpuBudget', 'maxSeconds']),
      }
    }
    if (action === 'file.preview') {
      const file = read()
        .runs.flatMap(files)
        .find((f) => f.id === a.id)
      if (!file || file.status !== 'local' || file.demo || !file.path || !fs.lstatSync(file.path).isFile())
        throw Error('File unavailable')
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
        if (ext === '.safetensors') {
          const n = Number(data.readBigUInt64LE())
          if (n > data.length - 8) throw Error('Header too large')
          return { text: JSON.stringify(JSON.parse(data.subarray(8, 8 + n)), null, 2) }
        }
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
    if (/^(queue|run)\./.test(action)) {
      const result = await (await import('./execution.mjs')).handle(ctx, action, a)
      if (action === 'run.metric' && read().metrics.some((m) => m.formula))
        edit((p) => {
          const r = p.runs.find((r) => r.id === result.id)
          for (const pt of r.points)
            for (const m of p.metrics) if (m.formula) pt.values[m.key] = calculate(m.formula, pt.values)
        })
      return result
    }
    throw Error('Unknown action ' + action)
  }
  return { context, list, close: () => db.close() }
}
