import { candidateSettings, clean } from './report.mjs'

const normalize = (v) =>
  String(v ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
const join = (values) => values.filter((v) => v != null && v !== '').join(' · ')
const excerpt = (source, terms) => {
  const text = String(source || '').replace(/\s+/g, ' ')
  if (text.length <= 155) return text
  const start = Math.max(0, normalize(text).indexOf(terms[0]) - 48)
  return (start ? '…' : '') + text.slice(start, start + 150) + (start + 150 < text.length ? '…' : '')
}

function settings(run) {
  const keys = candidateSettings([run])
  const rows = []
  for (const field of [run.config, run.observed]) {
    for (const key of keys) {
      const v = field?.[key]
      if (
        typeof v === 'number' ||
        typeof v === 'boolean' ||
        (typeof v === 'string' && /^[\w .+-]{1,70}$/.test(v) && clean(v) === v)
      )
        rows.push(key + '=' + v)
    }
  }
  return [...new Set(rows)]
}

// Only descriptive metadata is searchable. Never open training files, read
// a run's point stream or expand a frozen plot just to find its owner.
export function findRecords(projects, { query, kind, limit = 60 } = {}, superseded) {
  const q = normalize(query)
  if (!q) return { total: 0, counts: {}, items: [] }
  if (q.length > 256) throw Error('Use a search of up to 256 characters')
  const terms = [...new Set(q.split(' '))]
  const max = Math.max(1, Math.min(100, Math.round(Number(limit) || 60)))
  let total = 0
  const counts = {},
    items = []
  const order = (a, b) => b.score - a.score
  for (const p of projects) {
    function add(type, id, title, detail, extra = [], target = {}) {
      const name = normalize(title),
        key = normalize(id)
      const text = join([title, id, detail, ...extra])
      const searchable = normalize(text)
      if (!terms.every((term) => searchable.includes(term))) return
      counts[type] = (counts[type] || 0) + 1
      if (kind && type !== kind) return
      total++
      const score =
        key === q || name === q
          ? 5
          : key.startsWith(q) || name.startsWith(q)
            ? 4
            : name.includes(q)
              ? 3
              : searchable.includes(q)
                ? 2
                : 1
      if (items.length === max && items.at(-1).score >= score) return
      const snippet = extra.find((v) => terms.some((t) => normalize(v).includes(t)))
      const more = snippet && !normalize([title, detail].join(' ')).includes(terms[0]) ? snippet : detail
      items.push({
        project: p.id,
        projectName: p.name,
        kind: type,
        id,
        title: excerpt(title, terms),
        detail: excerpt(more, terms),
        score,
        ...target,
      })
      items.sort(order)
      if (items.length > max) items.pop()
    }
    add('Project', p.id, p.name, p.objective)
    for (const r of p.runs) {
      add(
        'Run',
        r.id,
        r.name || r.experiment || r.id,
        r.brief || r.error || r.status,
        [
          r.experiment,
          r.dataset,
          r.revision,
          r.source,
          r.author,
          r.status,
          r.location,
          r.error,
          r.environment,
          r.hypothesis,
          r.seed != null ? 'seed=' + r.seed : '',
          ...(r.tags || []),
          ...settings(r),
        ],
        { run: r.id },
      )
      const file = (f, checkpoint) =>
        add(
          'File',
          f.id,
          f.name || f.id,
          join([checkpoint || r.id, f.role, f.status, f.volume]),
          [r.id, checkpoint, f.sha256],
          { run: r.id, checkpoint },
        )
      for (const c of r.checkpoints) {
        const where = join([
          r.id,
          c.epoch != null ? 'Epoch ' + c.epoch : '',
          c.step != null ? 'Step ' + c.step : '',
        ])
        add('Checkpoint', c.id, c.id, join([where, c.brief, c.complete === false ? 'Incomplete' : '']), [], {
          run: r.id,
        })
        for (const f of c.files) file(f, c.id)
      }
      for (const f of r.files) file(f)
    }
    const revised = superseded ?? new Set(p.notes.map((n) => n.supersedes))
    for (const n of p.notes.toReversed()) {
      add(
        'Journal',
        n.id,
        n.text,
        join([
          n.subject,
          n.author,
          n.kind,
          revised.has(n.id) ? 'Superseded' : '',
          n.private ? 'Private' : '',
        ]),
        [
          n.next,
          n.method,
          n.verdict,
          ...(n.evidence || []).flatMap((e) => [e.run_id, e.metric, e.checkpoint]),
        ],
        { subject: n.subject },
      )
    }
    for (const q of p.plots)
      add(
        'Plot',
        q.id,
        q.name || 'Untitled figure',
        join([
          Object.hasOwn(q, 'frozen') ? 'Frozen' : 'Live',
          q.gallery?.kind,
          ...(q.metrics || []),
          ...(q.runs || []),
        ]),
      )
    for (const m of p.metrics) add('Metric', m.key, m.name || m.key, join([m.key, m.unit, m.description]))
  }
  return { total, counts, items: items.map(({ score, ...item }) => item) }
}
