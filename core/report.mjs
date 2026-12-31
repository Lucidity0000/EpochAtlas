// Standalone reports use native disclosure controls and CSS series filtering.
// They contain no executable scripts, externally loaded fonts or remote assets.
import { compare, metric, finite } from './analytics.mjs'
const escape = (s) => String(s ?? '—').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';')
const protectedName =
  /password|passwd|secret|token|key|private|sample|prompt|cookie|auth|credential|signature|dataset_path|file|directory|account|user|email|endpoint|url|path|command|transcript|input|output|[_.-]id$/i
const secret =
  /\b(?:hf_|gh[pousr]_|github_pat_|sk-|ya29\.|AKIA)[\w.-]{8,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+|\b(?:Bearer|Basic)\s+[\w./=+-]+/gi
const assignment =
  /((?:password|passwd|token|api[_-]?key|key[_-]?id|secret|authorization|credential|cookie|private[_-]?key|prompt|private[_-]?sample)["']?\s*(?:[:=]\s*|\s+))("[^"]*"|'[^']*'|[^\s,;&]+)/gi
export const clean = (s) =>
  String(s ?? '')
    .replace(secret, '[redacted]')
    .replace(assignment, '$1[redacted]')
    .replace(/(?:https?|file|ftp):\/\/[^\s]+/gi, '[URL removed]')
const driveURL =
  /^https:\/\/drive\.google\.com\/(?:file\/d\/[a-z0-9_-]{8,}(?:\/view)?|open\?id=[a-z0-9_-]{8,})$/i
export function candidateSettings(runs) {
  const keys = new Set()
  for (const r of runs)
    for (const settings of [r.config, r.observed])
      for (const [key, value] of Object.entries(settings || {})) {
        if (
          /^[a-z0-9_.-]+$/i.test(key) &&
          !protectedName.test(key) &&
          ['number', 'boolean', 'string'].includes(typeof value) &&
          (typeof value !== 'string' || (/^[\w .+-]{1,70}$/.test(value) && value === clean(value)))
        )
          keys.add(key)
      }
  return [...keys].sort()
}
function field(settings, key) {
  const value = settings?.[key]
  return candidateSettings([{ config: { [key]: value } }]).length ? value : undefined
}
export function reportChoices(p, q, rows) {
  if (q.frozen) return { runs: [], notes: [], settings: [], links: [] }
  const runs = p.runs.filter((r) => q.runs.includes(r.id))
  const checkpoints = new Set(rows.map((d) => d.checkpoint).filter(Boolean))
  const superseded = new Set(p.notes.map((n) => n.supersedes))
  const notes = p.notes.filter(
    (n) =>
      !n.private &&
      !superseded.has(n.id) &&
      (q.runs.includes(n.subject) ||
        checkpoints.has(n.subject) ||
        n.evidence?.some((e) => q.runs.includes(e.run_id))),
  )
  const links = []
  for (const run of runs)
    for (const cp of run.checkpoints)
      if (checkpoints.has(cp.id)) {
        for (const f of cp.files) {
          if (!f.verified || f.demo || !f.remoteId) continue
          const archive = p.archives?.find((a) => a.id === f.archive && a.verified)
          if (!archive || (archive.drive?.type !== 'google' && archive.drive?.provider !== 'google')) continue
          const url = 'https://drive.google.com/file/d/' + f.remoteId + '/view'
          if (driveURL.test(url)) links.push({ id: f.id, checkpoint: cp.id, url })
        }
      }
  const privateBrief = p.notes.some((n) => n.private && (n.id === p.featured || n.text === p.brief))
  return { runs, notes, settings: candidateSettings(runs), links, brief: privateBrief ? undefined : p.brief }
}
function table(headers, rows) {
  return (
    '<div class="scroll"><table><thead><tr>' +
    headers.map((h) => '<th scope="col">' + escape(h) + '</th>').join('') +
    '</tr></thead><tbody>' +
    rows.map((cells) => '<tr>' + cells.map((v) => '<td>' + escape(v) + '</td>').join('') + '</tr>').join('') +
    '</tbody></table></div>'
  )
}
// A report may choose a different baseline after a figure is frozen. Save
// which runs shared each protocol field without copying its private value.
export function freezeComparisonRuns(p, q) {
  const classes = new Map()
  const fields = ['dataset', 'split', 'preprocessing', 'evaluation', 'hardware', 'precision', 'protocol']
  return p.runs
    .filter((r) => q.runs.includes(r.id))
    .map((r) => {
      const run = {
        id: r.id,
        status: r.status,
        metricVersions: Object.fromEntries(q.metrics.map((key) => [key, r.metricVersions?.[key] ?? 1])),
        mixedMetrics: q.metrics.filter((key) => r.mixedMetrics?.includes(key)),
      }
      if (p.metrics.some((m) => m.group && m.group === r.experiment && q.metrics.includes(m.key)))
        run.experiment = r.experiment
      for (const field of fields) {
        if (!r[field]) continue
        const key = JSON.stringify([field, r[field]])
        if (!classes.has(key)) classes.set(key, classes.size + 1)
        run[field] = classes.get(key)
      }
      return run
    })
}

function comparisonRows(p, q, rows, baseline) {
  const records = []
  const runs = q.frozen ? q.frozenRuns : p.runs
  const ids = q.runs.filter((id) => runs.some((r) => r.id === id))
  const definitions = q.definitions || p.metrics
  for (const key of q.metrics) {
    const m = metric({ metrics: definitions }, key)
    const reduced = {
      ...p,
      metrics: definitions,
      runs: runs
        .filter((r) => ids.includes(r.id))
        .map((r) => ({
          ...r,
          points: rows
            .filter((d) => d.run === r.id && d.metric === key && finite(d.value))
            .map((d) => ({ values: { [key]: d.value }, protocolMismatches: d.protocolMismatches })),
        })),
    }
    for (const row of compare(reduced, ids, baseline, key)) {
      records.push([
        row.id,
        m.name,
        m.unit || '—',
        row.value,
        row.id === baseline ? 'Reference' : row.comparable ? row.change : '—',
        row.warnings.join(', ') || 'Comparable',
      ])
    }
  }
  return records
}
function selectedLinks(approved) {
  return (approved || [])
    .filter((link) => driveURL.test(link.url))
    .map(
      ({ url, checkpoint }) =>
        '<li><a target="_blank" rel="noopener noreferrer" href="' +
        escape(url) +
        '">' +
        escape(checkpoint) +
        ' · ' +
        escape(url) +
        '</a></li>',
    )
    .join('')
}
const css = `
:root{font:15px/1.6 system-ui,sans-serif;color:#213048}
body{max-width:1000px;margin:30px auto;padding:0 22px;overflow-wrap:anywhere}
h1,h2{letter-spacing:-.02em;line-height:1.25}h2{font-size:20px;margin:30px 0 12px}
h1{margin-bottom:4px}small{color:#566982}figure{margin:16px 0;border:1px solid #dce4ef;border-radius:12px;padding:8px}figure>svg{display:block;width:100%;height:auto}
label{display:inline-flex;gap:7px;align-items:center;margin:4px 16px 4px 0}input{accent-color:#2767da}
table{border-collapse:collapse;text-align:left;width:100%;font-size:13px;font-variant-numeric:tabular-nums}
table td,table th{padding:8px 12px;border-bottom:1px solid #e8edf5;vertical-align:top}table th{background:#f1f5fa;color:#526680}
tr:hover{background:#eef5ff}pre{white-space:pre-wrap;word-break:break-word;background:#f4f7fc;border-radius:8px;padding:16px}
.scroll{overflow:auto}summary{cursor:pointer;font-weight:600;color:#2456a0;margin:16px 0}
a{color:#235bbc}details{margin:20px 0}blockquote{margin:12px 0;padding:0 16px;border-left:3px solid #4676dd}
@media print{body{margin:0}figure,tr,blockquote{break-inside:avoid}.scroll{overflow:visible}}
`
// svg is serialized only from the application's own fixed SVG tree. Never
// inject SVG supplied by an imported project, note, filename or client.
export function reportHTML({ p, q, rows, svg, timestamp }, options = {}) {
  const choices = reportChoices(p, q, rows)
  const sections = []
  const heading = (s) => '<h2>' + escape(s) + '</h2>'
  const title = clean(options.title || q.name || 'Experiment report')
  const toggles = q.runs
    .map((id, i) => '<label><input type="checkbox" id="series' + i + '" checked> ' + escape(id) + '</label>')
    .join(' ')
  const style = q.runs
    .map((id, i) => 'body:has(#series' + i + ':not(:checked)) [data-series="' + i + '"]{display:none}')
    .join('')
  const definitions = q.definitions || p.metrics
  sections.push(
    '<h1>' +
      escape(title) +
      '</h1><small>Frozen ' +
      escape(timestamp) +
      '</small><p>' +
      toggles +
      '</p><figure>' +
      svg +
      '</figure>',
  )
  const summary = q.metrics.map((key) => {
    const m = metric({ metrics: definitions }, key)
    return [
      m.name,
      m.key,
      m.version ?? '—',
      m.unit || '—',
      m.direction === 'min' ? 'Lower' : 'Higher',
      m.aggregation || 'best',
    ]
  })
  sections.push(
    heading('Measurements') +
      table(['Metric', 'Key', 'Version', 'Source unit', 'Preferred', 'Aggregation'], summary),
  )
  if (q.smooth && q.kind === 'line')
    sections.push(
      '<p>Trailing mean of ' +
        escape(q.window || 3) +
        ' points. Checkpoint markers retain their raw values.</p>',
    )
  if (q.band && q.band !== 'none')
    sections.push(
      '<p>Matched independent seeds at identical coordinates · ' +
        (q.band === 'ci'
          ? '95% Student t confidence interval for the mean'
          : 'Mean ± one sample standard deviation') +
        '</p>',
    )
  if (options.notes)
    sections.push(heading('Approved notes') + '<pre>' + escape(clean(options.notes)) + '</pre>')
  const settings = []
  for (const key of choices.settings.filter((k) => options.settings?.includes(k)))
    for (const r of choices.runs) {
      const declared = field(r.config, key),
        observed = field(r.observed, key)
      if (declared !== undefined || observed !== undefined) settings.push([r.id, key, declared, observed])
    }
  if (settings.length)
    sections.push(heading('Configuration') + table(['Run', 'Parameter', 'Declared', 'Observed'], settings))
  if (options.compare && q.runs.includes(options.baseline)) {
    sections.push(
      heading('Comparison with ' + options.baseline) +
        (q.frozen && !q.frozenRuns
          ? '<p>Comparison unavailable. This frozen figure has no saved protocol evidence.</p>'
          : '<p>Aggregated over the source observations in this selection.</p>' +
            table(
              ['Run', 'Metric', 'Unit', 'Score', 'Change', 'Status'],
              comparisonRows(p, q, rows, options.baseline),
            )),
    )
  }
  const refs = new Map()
  for (const d of rows) if (d.checkpoint) refs.set(d.checkpoint, [d.run, d.checkpoint, d.epoch, d.step])
  if (refs.size)
    sections.push(
      heading('Checkpoint references') + table(['Run', 'ID', 'Epoch', 'Step'], [...refs.values()]),
    )
  const notes = choices.notes.filter((n) => options.conclusions?.includes(n.id))
  if (notes.length)
    sections.push(
      heading('Conclusions') +
        notes
          .map((n) => {
            const citations = (n.evidence || []).filter((e) =>
              rows.some(
                (d) =>
                  d.run === e.run_id &&
                  (!e.metric || e.metric === d.metric) &&
                  (e.epoch == null || e.epoch === d.epoch) &&
                  (e.value == null || e.value === d.value),
              ),
            )
            return (
              '<blockquote><b>' +
              escape(clean(n.author)) +
              '</b> · ' +
              escape(n.created) +
              '<p>' +
              escape(clean(n.text)) +
              '</p>' +
              '<small>' +
              escape(
                citations
                  .map((e) =>
                    [e.run_id, e.metric, e.epoch != null ? 'epoch ' + e.epoch : '', e.value]
                      .filter((v) => v !== '' && v != null)
                      .join(' · '),
                  )
                  .join(' / ') || 'No matching evidence in this selection',
              ) +
              '</small></blockquote>'
            )
          })
          .join(''),
    )
  if (options.reproduce)
    sections.push(
      heading('Reproduction instructions') + '<pre>' + escape(clean(options.reproduce)) + '</pre>',
    )
  const links = selectedLinks(options.links)
  if (links)
    sections.push(
      heading('Approved Drive links') +
        '<p>Opening a link requires separate Drive access.</p><ul>' +
        links +
        '</ul>',
    )
  sections.push(
    '<details><summary>Inspect source observations</summary>' +
      table(
        [
          'Run',
          'Checkpoint',
          'Epoch',
          'Step',
          'X',
          'Metric',
          'Raw',
          'Unit',
          'Plotted',
          'Display unit',
          'Seeds',
          'Mean',
          'Lower',
          'Upper',
        ],
        rows.map((r) => [
          r.run,
          r.checkpoint || '—',
          r.epoch,
          r.step,
          r.x,
          r.metric,
          r.value,
          r.unit,
          r.plotted === undefined ? r.value : r.plotted,
          r.displayUnit ?? r.unit,
          r.n,
          r.mean,
          r.lower,
          r.upper,
        ]),
      ) +
      '</details>',
  )
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;; base-uri &apos;none&apos;; form-action &apos;none&apos;"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' +
    escape(title) +
    '</title><style>' +
    css +
    style +
    '</style></head><body>' +
    sections.join('') +
    '</body></html>'
  )
}
