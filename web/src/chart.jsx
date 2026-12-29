import React, { useEffect, useState, useRef, useId } from 'react'
import { Advanced } from './Advanced.jsx'
import { Maximize2, Download, Pin, CloudUpload, Save, Check, Copy } from 'lucide-react'
import {
  useApp,
  Tabs,
  Btn,
  Card,
  Empty,
  Select,
  IconBtn,
  CheckBox,
  Title,
  Table,
  toggle,
  download,
  label,
  RunLink,
  Modal,
} from './ui.jsx'
import { rowsFor, metric, format, finite, best, latest, csv } from '../../core/analytics.mjs'
export const colors = ['#8562db', '#159d92', '#3374f4', '#ee8a3b', '#d3497c', '#307fac']
const color = (p, id, custom) =>
  custom?.[id] || colors[p.runs.findIndex((r) => r.id === id) % colors.length] || colors[0]
export const basePlot = (p) => ({
  runs: p.runs.filter((r) => r.status === 'completed').map((r) => r.id),
  metrics: [p.metric],
  x: p.runs.some((r) => r.points.some((pt) => pt.epoch != null))
    ? 'epoch'
    : p.runs.some((r) => r.points.some((pt) => pt.step != null))
      ? 'step'
      : 'time',
  kind: 'line',
})
const tick = (n) => (Math.abs(n) >= 10000 ? (n / 1000).toFixed(1) + 'k' : +n.toPrecision(4))
function downsample(set, width) {
  if (set.length < width * 2) return set
  let out = []
  const size = Math.ceil(set.length / width)
  for (let j = 0; j < set.length; j += size) {
    let slice = set.slice(j, j + size)
    let sorted = slice.filter((d) => finite(d.value)).sort((a, b) => a.value - b.value)
    out.push(
      ...slice.filter((d) => d === sorted[0] || d === sorted.at(-1) || d.checkpoint || d.value == null),
    )
  }
  return out
}
export function Chart({ p, rows, m, query, compact = false, onPoint }) {
  const ref = useRef(),
    [w, width] = useState(620),
    [hover, focus] = useState(),
    uid = useId().replaceAll(':', '')
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => width(Math.max(260, e.contentRect.width)))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  const { kind = 'line', log, low, high, x = 'epoch', smooth } = query
  const isBar = kind === 'bar',
    isScatter = kind === 'scatter',
    isDate = x === 'time'
  const scale = (n) => (log ? Math.log10(n) : n)
  const valid = (d) => finite(d.value) && (isBar || finite(d.x)) && (!log || d.value > 0)
  const raw = rows.filter((d) => d.metric === m.key)
  const ids = [...new Set(raw.map((d) => d.run))]
  const series = ids.map((id) => {
    let data = raw.filter((d) => d.run === id).sort((a, b) => a.x - b.x)
    if (isBar && !query.checkpoints)
      data = [
        data.filter(valid).sort((a, b) => (m.direction === 'min' ? 1 : -1) * (a.value - b.value))[0],
      ].filter(Boolean)
    if (smooth && !isBar)
      data = data.map((d, i) => {
        const group = data.slice(Math.max(i - 2, 0), i + 1).filter(valid)
        return valid(d) && !d.checkpoint
          ? { ...d, raw: d.value, value: group.reduce((n, g) => n + g.value, 0) / group.length }
          : d
      })
    return downsample(data, w)
  })
  const all = series.flat().filter(valid)
  const warning = log && raw.some((d) => finite(d.value) && d.value <= 0)
  if (!all.length)
    return (
      <div ref={ref}>
        <Empty>
          {warning
            ? 'Log scale excludes nonpositive values.'
            : 'No matching values. Check the selected axis and measurements.'}
        </Empty>
      </div>
    )
  const ys = all.map((d) => scale(d.value)),
    xs = all.map((d) => d.x)
  const min = Math.min(...ys),
    max = Math.max(...ys)
  const interval = Math.max(0.000001, (max - min || Math.abs(max) * 0.1 || 1) / 4),
    factor = 10 ** Math.floor(Math.log10(interval))
  let step = [1, 2, 2.5, 5, 10].find((n) => n * factor >= interval) * factor
  let y0 = low !== '' && finite(+low) && (!log || +low > 0) ? scale(+low) : Math.floor(min / step) * step
  let y1 = high !== '' && finite(+high) && (!log || +high > 0) ? scale(+high) : Math.ceil(max / step) * step
  if (isBar && !log) y0 = Math.min(0, y0)
  if (y1 <= y0) {
    y0 = min - step
    y1 = max + step
  }
  if (y0 === min && !isBar) y0 -= step
  if (y1 === max) y1 += step
  const count = Math.max(2, Math.min(6, Math.round((y1 - y0) / step)))
  const x0 = Math.min(...xs),
    x1 = Math.max(...xs)
  const l = isDate ? 67 : 50,
    r = w - (isDate ? 45 : 24),
    t = 33,
    b = compact ? 207 : 245,
    H = b + 46
  const X = (d) =>
    isBar
      ? l + ((all.indexOf(d) + 0.5) * (r - l)) / all.length
      : l + (r - l) * (x1 === x0 ? 0.5 : (d.x - x0) / (x1 - x0))
  const Y = (y) => b - ((b - t) * (scale(y) - y0)) / (y1 - y0)
  const yTicks = Array.from({ length: count + 1 }, (_, i) => y0 + (i * (y1 - y0)) / count)
  const countX = x0 === x1 ? 0 : w > 620 && !isDate ? 10 : 5
  const xTicks = Array.from({ length: countX + 1 }, (_, i) => x0 + (i * (x1 - x0)) / (countX || 1))
  const bestPoint = [...all].sort((a, b) => (m.direction === 'min' ? 1 : -1) * (a.value - b.value))[0]
  const xLabel = (n) => (isDate ? new Date(n).toLocaleTimeString() : tick(n))
  const val = (n) => tick(n) + (m.unit === '%' ? '%' : '')
  const pathFor = (group) =>
    group.map((d, i) => (!i ? 'M' + X(d) + ',' + Y(d.value) : 'L' + X(d) + ',' + Y(d.value))).join(' ')
  const marked = hover || bestPoint
  return (
    <div className="chart" ref={ref}>
      {warning && <small className="warn">Nonpositive values omitted from logarithmic scale.</small>}
      <svg
        role="img"
        aria-label={m.name + ' by ' + x}
        xmlns="http://www.w3.org/2000/svg"
        viewBox={'0 0 ' + w + ' ' + H}
        style={{ display: 'block', width: '100%' }}
        fontFamily="Inter, sans-serif"
        fontSize="11"
        fill="#748197"
      >
        <title>
          {m.name} by {x}
        </title>
        <defs>
          <clipPath id={uid + 'clip'}>
            <rect x={l - 7} width={r - l + 14} y={t - 6} height={b - t + 12} />
          </clipPath>
          {ids.map((id, i) => (
            <linearGradient key={id} id={uid + i} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={color(p, id, query.colors)} stopOpacity=".13" />
              <stop offset="100%" stopColor={color(p, id, query.colors)} stopOpacity="0" />
            </linearGradient>
          ))}
        </defs>
        {yTicks.map((v, i) => {
          let y = b - ((b - t) * i) / count
          return (
            <g key={i}>
              <line
                x1={l}
                x2={r}
                y1={y}
                y2={y}
                stroke="#a1aec1"
                opacity=".35"
                strokeDasharray={i ? '4 4' : undefined}
              />
              <text x={l - 10} y={y + 4} textAnchor="end">
                {val(log ? 10 ** v : v)}
              </text>
            </g>
          )
        })}
        {isBar
          ? all.map((d, i) => (
              <text key={i} textAnchor="middle" x={X(d)} y={b + 20}>
                {d.checkpoint || d.run}
              </text>
            ))
          : xTicks.map((v, i) => (
              <text key={i} x={X({ x: v })} textAnchor="middle" y={b + 19}>
                {xLabel(v)}
              </text>
            ))}
        <text x={(l + r) / 2} y={H - 4} textAnchor="middle" fontWeight="500">
          {isBar ? 'Selection' : x === 'elapsed' ? 'Elapsed (s)' : label(x)}
        </text>
        <g clipPath={'url(#' + uid + 'clip)'}>
          {series.map((set, i) => {
            const id = ids[i],
              c = color(p, id, query.colors)
            const groups = [[]]
            for (const d of set) {
              if (valid(d)) groups.at(-1).push(d)
              else groups.push([])
            }
            return (
              <g key={id} data-series={query.runs.indexOf(id)}>
                {groups
                  .filter((g) => g.length)
                  .map((g, gi) => (
                    <g key={gi}>
                      {!isBar && !isScatter && (
                        <>
                          <path
                            d={pathFor(g) + 'L' + X(g.at(-1)) + ',' + b + ' L' + X(g[0]) + ',' + b + ' Z'}
                            fill={'url(#' + uid + i + ')'}
                          />
                          <path
                            d={pathFor(g)}
                            stroke={c}
                            strokeWidth="2.5"
                            fill="none"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </>
                      )}
                      {g.map((d, j) => {
                        const props = {
                          onMouseEnter: () => focus(d),
                          onMouseLeave: () => focus(null),
                          onClick: () => onPoint?.(d),
                          style: { cursor: 'pointer' },
                        }
                        const bw = Math.min(74, ((r - l) / all.length) * 0.6)
                        const show = isScatter || d.checkpoint || g.length === 1 || j === g.length - 1
                        return isBar ? (
                          <rect
                            key={j}
                            x={X(d) - bw / 2}
                            width={bw}
                            y={Y(d.value)}
                            height={Math.max(2, b - Y(d.value))}
                            rx={4}
                            fill={c}
                            {...props}
                          />
                        ) : (
                          <g key={j} {...props}>
                            {show && (
                              <circle
                                cx={X(d)}
                                cy={Y(d.value)}
                                r={4}
                                fill={c}
                                stroke="white"
                                strokeWidth="1.7"
                              />
                            )}
                            <circle cx={X(d)} cy={Y(d.value)} r="8" fill="transparent">
                              <title>
                                {id} · {xLabel(d.x)} · {format(d.raw ?? d.value, m)}
                              </title>
                            </circle>
                          </g>
                        )
                      })}
                    </g>
                  ))}
              </g>
            )
          })}
        </g>
        {!isBar && marked && Y(marked.value) >= t && Y(marked.value) <= b && (
          <g data-series={query.runs.indexOf(marked.run)} pointerEvents="none">
            <line
              x1={X(marked)}
              x2={X(marked)}
              y1={Y(marked.value)}
              y2={b}
              stroke={color(p, marked.run, query.colors)}
              opacity=".6"
              strokeDasharray="4 4"
            />
            <circle
              cx={X(marked)}
              cy={Y(marked.value)}
              r="6"
              fill={color(p, marked.run, query.colors)}
              stroke="white"
              strokeWidth={2}
            />
            {!hover && (
              <g
                transform={
                  'translate(' +
                  Math.max(33, Math.min(w - 34, X(marked))) +
                  ',' +
                  (Y(marked.value) - 19) +
                  ')'
                }
              >
                <rect
                  x="-30"
                  y="-13"
                  width="60"
                  height="22"
                  rx="6"
                  fill={color(p, marked.run, query.colors)}
                />
                <text textAnchor="middle" y="2" fill="#fff" fontWeight="650">
                  {format(marked.value, m)}
                </text>
              </g>
            )}
          </g>
        )}
      </svg>
      {hover && (
        <div
          className="tooltip"
          style={{
            left: Math.min(w - 182, Math.max(0, X(hover) - 70)),
            top: Math.max(0, Y(hover.value) - 76),
          }}
        >
          {hover.run} · {label(x)} {xLabel(hover.x)}
          <br />
          <b>{format(hover.raw ?? hover.value, m)}</b>
          {hover.checkpoint ? ' · Checkpoint' : ''}
        </div>
      )}
    </div>
  )
}
export function Legend({ p, ids, selected, set, custom }) {
  return (
    <div className="legend row wrap">
      {ids.map((id) => (
        <button
          key={id}
          aria-pressed={selected.includes(id)}
          onClick={() => set(toggle(selected, id))}
          style={{ opacity: selected.includes(id) ? 1 : 0.45 }}
        >
          <span style={{ background: color(p, id, custom) }} />
          {id}
        </button>
      ))}
    </div>
  )
}
export function OverviewPlot() {
  const { p, plot, openCP } = useApp(),
    [selected, set] = useState(null),
    [key, setKey] = useState('')
  const q = basePlot(p),
    ids = q.runs
  q.runs = selected ?? ids
  q.metrics = [key || p.metric]
  return (
    <Card
      title="Training curves"
      className="overviewChart"
      actions={
        <>
          <Select
            aria-label="Chart metric"
            value={q.metrics[0]}
            onChange={(e) => setKey(e.target.value)}
            options={p.metrics.map((m) => [m.key, m.name])}
          />
          <IconBtn title="Open Quick Plot" icon={Maximize2} onClick={() => plot(q)} />
        </>
      }
    >
      <Legend p={p} ids={ids} selected={q.runs} set={set} />
      <Chart
        key={JSON.stringify(q)}
        p={p}
        m={metric(p, q.metrics[0])}
        rows={rowsFor(p, q)}
        query={q}
        compact
        onPoint={(d) => (d.checkpoint ? openCP(d.run, d.checkpoint) : plot(q))}
      />
    </Card>
  )
}
function combineSVG(ref, p, q) {
  const charts = [...ref.querySelectorAll('.chart svg')],
    ns = 'http://www.w3.org/2000/svg'
  if (!charts.length) throw Error('No data to export')
  const root = document.createElementNS(ns, 'svg')
  const attr = (el, k, v) => el.setAttribute(k, String(v))
  const width = Math.max(...charts.map((el) => el.viewBox.baseVal.width)) + 40
  const text = (value, y) => {
    const node = document.createElementNS(ns, 'text')
    node.textContent = value
    attr(node, 'x', 20)
    attr(node, 'y', y)
    attr(node, 'font-size', 14)
    attr(node, 'font-family', 'sans-serif')
    attr(node, 'fill', '#213048')
    root.append(node)
  }
  const rect = document.createElementNS(ns, 'rect')
  attr(rect, 'fill', 'white')
  attr(rect, 'width', '100%')
  attr(rect, 'height', '100%')
  root.append(rect)
  text(q.name || 'Quick Plot', 26)
  let offset = 46,
    left = 20
  for (const id of q.runs) {
    const size = 34 + id.length * 8
    if (left + size > width - 12 && left > 20) {
      left = 20
      offset += 22
    }
    const mark = document.createElementNS(ns, 'circle')
    attr(mark, 'cx', left + 5)
    attr(mark, 'cy', offset - 4)
    attr(mark, 'r', 5)
    attr(mark, 'fill', color(p, id, q.colors))
    root.append(mark)
    text(id, offset)
    attr(root.lastChild, 'x', left + 16)
    left += size
  }
  offset += 17
  for (let chart of charts) {
    const clone = chart.cloneNode(true),
      { width: w, height: h } = chart.viewBox.baseVal
    text(chart.querySelector('title').textContent, offset + 15)
    attr(clone, 'x', 20)
    attr(clone, 'y', offset + 24)
    attr(clone, 'width', w)
    attr(clone, 'height', h)
    root.append(clone)
    offset += h + 52
  }
  attr(root, 'width', width)
  attr(root, 'height', offset)
  attr(root, 'viewBox', '0 0 ' + width + ' ' + offset)
  return new XMLSerializer().serializeToString(root)
}
async function exportImage(svg, type) {
  if (type === 'SVG') return download('plot.svg', svg, 'image/svg+xml')
  const img = new Image()
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = img.width * 2
  canvas.height = img.height * 2
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
  if (type === 'PDF') {
    const { jsPDF } = await import('jspdf')
    const pdf = new jsPDF({
      orientation: img.width > img.height ? 'landscape' : 'portrait',
      unit: 'pt',
      format: [img.width, img.height],
    })
    pdf.addImage(canvas.toDataURL(), 'PNG', 0, 0, img.width, img.height)
    pdf.save('plot.pdf')
    return
  }
  const blob = await new Promise((resolve) => canvas.toBlob(resolve))
  if (type === 'Copy') return navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
  download('plot.png', blob, 'image/png')
}
const safeHTML = (s) => String(s).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';')
function reportHTML(p, rows, svg, q, notes) {
  const toggles = q.runs
    .map(
      (id, i) => '<label><input type="checkbox" id="series' + i + '" checked> ' + safeHTML(id) + '</label>',
    )
    .join(' ')
  const style = q.runs
    .map((id, i) => 'body:has(#series' + i + ':not(:checked)) [data-series="' + i + '"]{display:none}')
    .join('')
  const body = rows
    .map(
      (r) =>
        '<tr><td>' +
        [r.run, r.checkpoint, r.x, r.metric, r.value, r.unit]
          .map((s) => safeHTML(s ?? '—'))
          .join('</td><td>') +
        '</td></tr>',
    )
    .join('')
  return (
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;"><title>Experiment report</title><style>body{font:16px system-ui;color:#213048;max-width:960px;margin:30px auto;padding:20px}svg{max-width:100%}td,th{padding:8px;text-align:left}tr:hover{background:#eef4ff}pre{white-space:pre-wrap}' +
    style +
    '</style><h1>' +
    safeHTML(q.name || 'Experiment report') +
    '</h1><p>Frozen ' +
    new Date().toISOString() +
    '</p>' +
    toggles +
    svg +
    '<pre>' +
    safeHTML(notes) +
    '</pre><details><summary>Inspect source observations</summary><table><tr><th>Run</th><th>Checkpoint</th><th>Axis</th><th>Metric</th><th>Raw</th><th>Unit</th></tr>' +
    body +
    '</table></details></html>'
  )
}
export function QuickPlot() {
  const { p, param, go, openCP, backup, form, act, message } = useApp(),
    [query, set] = useState(param || basePlot(p)),
    [report, preview] = useState(null),
    [notes, edit] = useState(''),
    ref = useRef(),
    [limit, more] = useState(80)
  const [tab, mode] = useState('Training charts')
  const q = query,
    update = (change) => set({ ...query, ...change }),
    runs = p.runs.filter((r) => q.runs.includes(r.id)),
    m = metric(p, q.metrics[0])
  const cps = runs.flatMap((r) => r.checkpoints)
  const rows = q.frozen || rowsFor(p, q),
    fields = q.definitions || p.metrics
  const choose = (fn) =>
    update({
      checkpoints: runs
        .flatMap(fn)
        .filter(Boolean)
        .map((c) => c.id),
    })
  const save = (pinned = false) =>
    form(
      'Save plot',
      [
        ['name', 'Plot name', 'input', q.name || m.name + ' by ' + q.x, '', true],
        ['freeze', 'Freeze source values and definitions', 'check', !!q.frozen],
        ['pinned', 'Pin to overview', 'check', pinned],
      ],
      async (d) => act('plot.save', { ...q, ...d }, 'Plot saved'),
    )
  const point = (d) =>
    d.checkpoint
      ? openCP(d.run, d.checkpoint)
      : form(
          'Annotate observation',
          [['text', 'Note', 'text']],
          async (a) =>
            act('note', {
              ...a,
              subject: d.run,
              evidence: [{ run_id: d.run, metric: d.metric, epoch: d.epoch }],
            }),
          'Save note',
          <div>
            {d.run} · {d.metric} · {d.value} {d.unit} · {q.x} {d.x}
          </div>,
        )
  return (
    <>
      <Title
        name="Quick Plot"
        subtitle={
          q.frozen
            ? 'Frozen figure · ' + new Date(q.created).toLocaleString()
            : 'Select runs, metrics and exact checkpoint observations.'
        }
      >
        {tab === 'Training charts' && (
          <>
            <Btn icon={Save} onClick={() => save()}>
              Save preset
            </Btn>
            <Btn icon={Pin} onClick={() => save(true)}>
              Pin
            </Btn>
            <Btn
              tone="primary"
              icon={CloudUpload}
              disabled={!q.runs.length || !rows.length}
              onClick={() => backup(q.checkpoints, q.runs)}
            >
              Backup preview
            </Btn>
          </>
        )}
      </Title>
      <Tabs values={['Training charts', 'Advanced charts']} value={tab} set={mode} />
      {tab === 'Advanced charts' ? (
        <div className="stack">
          <Advanced p={p} runs={runs} />
        </div>
      ) : (
        <>
          {p.plots.length > 0 && (
            <div className="row wrap">
              Saved figures{' '}
              {p.plots.map((pl) => (
                <Btn key={pl.id} onClick={() => set(pl)}>
                  {pl.name}
                  {pl.frozen ? ' · Frozen' : ''}
                </Btn>
              ))}
            </div>
          )}
          <div className="plotLayout">
            <Card className="stack">
              {q.frozen ? (
                <>
                  <h2>{q.name}</h2>
                  <Btn onClick={() => set({ ...q, frozen: null, definitions: null })}>Open live version</Btn>
                </>
              ) : (
                <>
                  <h3>Runs</h3>
                  {p.runs.map((r) => (
                    <div key={r.id} className="row">
                      <input
                        type="color"
                        aria-label={'Color for ' + r.id}
                        value={color(p, r.id, q.colors)}
                        onChange={(e) => update({ colors: { ...q.colors, [r.id]: e.target.value } })}
                      />
                      <CheckBox
                        checked={q.runs.includes(r.id)}
                        change={() => update({ runs: toggle(q.runs, r.id), checkpoints: undefined })}
                      >
                        {r.id}
                      </CheckBox>
                    </div>
                  ))}
                  <div className="row wrap">
                    {p.baseline && (
                      <Btn
                        className="small"
                        onClick={() => update({ runs: [p.baseline], checkpoints: undefined })}
                      >
                        Baseline
                      </Btn>
                    )}
                    <Btn
                      className="small"
                      onClick={() => update({ runs: p.runs.map((r) => r.id), checkpoints: undefined })}
                    >
                      All runs
                    </Btn>
                  </div>
                  <h3>Metrics</h3>
                  {fields.map((f) => (
                    <CheckBox
                      key={f.key}
                      checked={q.metrics.includes(f.key)}
                      change={() => update({ metrics: toggle(q.metrics, f.key) })}
                    >
                      {f.name}
                    </CheckBox>
                  ))}
                  <h3>Checkpoints</h3>
                  <div className="row wrap">
                    {[
                      ['Best', (r) => best(r, m)],
                      ['Latest', latest],
                      ['Starred', (r) => r.checkpoints.filter((c) => c.starred)],
                      ['All', (r) => r.checkpoints],
                    ].map(([name, fn]) => (
                      <Btn key={name} className="small" onClick={() => choose(fn)}>
                        {name}
                      </Btn>
                    ))}
                  </div>
                  <CheckBox
                    checked={!q.checkpoints}
                    change={() => update({ checkpoints: q.checkpoints ? undefined : [] })}
                  >
                    Full series
                  </CheckBox>
                  {runs.flatMap((r) =>
                    r.checkpoints.map((c) => (
                      <CheckBox
                        key={c.id}
                        checked={q.checkpoints?.includes(c.id) ?? false}
                        change={() => update({ checkpoints: toggle(q.checkpoints || [], c.id) })}
                      >
                        {r.id} ·{' '}
                        {c.epoch != null ? 'Epoch ' + c.epoch : c.step != null ? 'Step ' + c.step : c.id}
                        {best(r, m)?.id === c.id ? ' · Best' : ''}
                        {latest(r)?.id === c.id ? ' · Latest' : ''}
                      </CheckBox>
                    )),
                  )}
                </>
              )}
            </Card>
            <div className="stack">
              <Card className="stack">
                {!q.frozen && (
                  <div className="row wrap">
                    <label>
                      Chart
                      <Select
                        options={['line', 'bar', 'scatter']}
                        value={q.kind}
                        onChange={(e) => update({ kind: e.target.value })}
                      />
                    </label>
                    <label>
                      Horizontal axis
                      <Select
                        options={['epoch', 'step', 'elapsed', 'time', ...fields.map((f) => [f.key, f.name])]}
                        value={q.x}
                        onChange={(e) => update({ x: e.target.value })}
                      />
                    </label>
                    {['low', 'high'].map((k) => (
                      <label key={k}>
                        {k === 'low' ? 'Y min' : 'Y max'}
                        <input
                          type="number"
                          style={{ width: 84 }}
                          value={q[k] ?? ''}
                          placeholder="Auto"
                          onChange={(e) => update({ [k]: e.target.value })}
                        />
                      </label>
                    ))}
                    <CheckBox checked={!!q.log} change={() => update({ log: !q.log })}>
                      Log Y
                    </CheckBox>
                    <CheckBox checked={!!q.smooth} change={() => update({ smooth: !q.smooth })}>
                      3-point mean
                    </CheckBox>
                  </div>
                )}
                <div className="row wrap">
                  {['PNG', 'SVG', 'PDF', 'CSV', 'Copy', 'HTML report'].map((type) => (
                    <Btn
                      key={type}
                      className="small"
                      disabled={!rows.length}
                      icon={type === 'Copy' ? Copy : Download}
                      onClick={async () => {
                        if (type === 'CSV') return download('plot.csv', csv(rows), 'text/csv')
                        const svg = combineSVG(ref.current, p, q)
                        if (type === 'HTML report') return preview(svg)
                        await exportImage(svg, type)
                        message(type === 'Copy' ? 'Copied plot' : 'Figure exported')
                      }}
                    >
                      {type}
                    </Btn>
                  ))}
                </div>
              </Card>
              <div ref={ref} className="stack">
                {q.metrics.map((key) => {
                  let f = fields.find((m) => m.key === key) || metric(p, key)
                  return (
                    <Card key={key} title={f.name + (f.unit ? ' (' + f.unit + ')' : '')}>
                      <Legend
                        ids={q.runs}
                        selected={q.runs}
                        p={p}
                        custom={q.colors}
                        set={(runs) => !q.frozen && update({ runs })}
                      />
                      <Chart
                        key={JSON.stringify(q).slice(0, 500)}
                        p={p}
                        rows={rows}
                        m={f}
                        query={q}
                        onPoint={point}
                      />
                    </Card>
                  )
                })}
              </div>
              <Card title={'Source data · ' + rows.length} className="flush">
                <Table
                  headers={['Run', 'Checkpoint', 'Epoch', 'Step', 'Metric', 'Raw value', 'Unit']}
                  rows={rows.slice(0, limit).map((d) => [
                    <RunLink id={d.run} />,
                    d.checkpoint ? (
                      <button className="link" onClick={() => openCP(d.run, d.checkpoint)}>
                        {d.checkpoint}
                      </button>
                    ) : (
                      '—'
                    ),
                    d.epoch,
                    d.step,
                    d.metric,
                    d.value,
                    d.unit,
                  ])}
                />
                {rows.length > limit && <Btn onClick={() => more(limit + 80)}>Load more</Btn>}
              </Card>
            </div>
          </div>
        </>
      )}
      {report && (
        <Modal title="Review offline report" wide close={() => preview(null)}>
          <p>
            Only the figure, plotted observations and the text below will leave the application. Check for
            sensitive content before saving.
          </p>
          <div className="row wrap">
            <Btn onClick={() => edit(notes + '\n' + p.brief)}>Include project brief</Btn>
            <Btn
              onClick={() =>
                edit(
                  notes +
                    '\n' +
                    runs
                      .map(
                        (r) =>
                          r.id +
                          ' · ' +
                          JSON.stringify(
                            Object.fromEntries(
                              Object.entries(r.config || {}).filter(
                                ([key, v]) =>
                                  /^[a-z0-9_]+$/i.test(key) &&
                                  !/secret|token|key|pass|prompt|sample|private|auth|id|cookie/i.test(key) &&
                                  ['number', 'boolean'].includes(typeof v),
                              ),
                            ),
                          ),
                      )
                      .join('\n'),
                )
              }
            >
              Include numeric settings
            </Btn>
          </div>
          <textarea
            rows={4}
            placeholder="Approved findings, configuration, reproduction steps…"
            value={notes}
            onChange={(e) => edit(e.target.value)}
          />
          <iframe
            title="Report preview"
            sandbox=""
            style={{ height: 340, background: '#fff', border: 0 }}
            srcDoc={reportHTML(p, rows, report, q, notes)}
          />
          <Btn
            tone="primary"
            onClick={() => {
              download('report.html', reportHTML(p, rows, report, q, notes), 'text/html')
              preview(null)
            }}
          >
            Save offline HTML
          </Btn>
        </Modal>
      )}
    </>
  )
}
