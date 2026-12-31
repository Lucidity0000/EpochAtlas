import React, { useEffect, useState, useRef, useId, useMemo } from 'react'
import { FigureLoad } from './FigureLoad.jsx'
import { Report } from './Report.jsx'
import {
  axisTicks,
  plotRows,
  downsample,
  bound,
  displayDefinition,
  conversions,
} from '../../core/plotData.mjs'
import './chart.css'
import { exportImage } from './exportImage.mjs'
import { Advanced } from './Advanced.jsx'
import { ArrowRight, Download, Pin, CloudUpload, Save, Copy, GitCompare } from 'lucide-react'
import {
  useApp,
  Tabs,
  Btn,
  Card,
  Empty,
  Select,
  CheckBox,
  Title,
  Table,
  toggle,
  download,
  label,
  RunLink,
} from './ui.jsx'
import {
  observationEvidence,
  rowsFor,
  metric,
  format,
  finite,
  best,
  latest,
  csv,
} from '../../core/analytics.mjs'
export const colors = ['#8562db', '#159d92', '#3374f4', '#ee8a3b', '#d3497c', '#307fac']
const color = (p, id, custom) =>
  (/^#[0-9a-f]{6}$/i.test(custom?.[id]) ? custom[id] : null) ||
  colors[p.runs.findIndex((r) => r.id === id) % colors.length] ||
  colors[0]
// A new project can receive only loss or a custom tracker key. Pick a
// visible curve without changing the metric used to rank completed runs.
export function curveMetric(p, runs) {
  const preferred = metric(p)
  let fallback
  for (const r of runs) {
    const eligible = !preferred.group || preferred.group === r.experiment
    for (const pt of r.points) {
      if (pt.stale) continue
      if (eligible && finite(pt.values[p.metric])) return p.metric
      if (!fallback)
        fallback = Object.keys(pt.values).find((key) => {
          const { group } = metric(p, key)
          return finite(pt.values[key]) && (!group || group === r.experiment)
        })
    }
  }
  return fallback || p.metric
}
export function basePlot(p) {
  const runs = p.runs.filter((r) => r.points && (r.status === 'completed' || r.status === 'running'))
  return {
    runs: runs.map((r) => r.id),
    metrics: [curveMetric(p, runs)],
    x: runs.some((r) => r.points.some((pt) => pt.epoch != null))
      ? 'epoch'
      : runs.some((r) => r.points.some((pt) => pt.step != null))
        ? 'step'
        : 'time',
    kind: 'line',
  }
}
const tick = (n) => (Math.abs(n) >= 10000 ? (n / 1000).toFixed(1) + 'k' : +n.toPrecision(4))
const chartPoint = (row) => {
  if (!Object.hasOwn(row, 'plotted')) return row
  return { ...row, value: row.plotted, raw: row.value }
}
const xName = (q, p) => {
  const item = (q.definitions || p.metrics).find((m) => m.key === q.x)
  if (item) return item.name + (item.unit ? ' (' + item.unit + ')' : '')
  return q.x === 'elapsed' ? 'Elapsed (s)' : q.x === 'time' ? 'Wall time' : label(q.x || 'epoch')
}
function bandPoints(data, valid, scaleX, scaleY, log) {
  const groups = new Map()
  for (const row of data)
    if (row.cohort && valid(row) && finite(row.lower) && finite(row.upper) && (!log || row.lower > 0)) {
      if (!groups.has(row.cohort)) groups.set(row.cohort, new Map())
      groups.get(row.cohort).set(row.x, row)
    }
  return [...groups].map(([key, map]) => {
    const points = [...map.values()].sort((a, b) => a.x - b.x)
    const poly = (field) => points.map((d) => scaleX(d) + ',' + scaleY(d[field]))
    return (
      <g key={key} fill="#7695d3" stroke="#5679b6" strokeWidth="1.4" pointerEvents="none">
        <title>{points[0].n} matched seeds</title>
        {points.length === 1 ? (
          <line
            x1={scaleX(points[0])}
            x2={scaleX(points[0])}
            y1={scaleY(points[0].lower)}
            y2={scaleY(points[0].upper)}
            strokeWidth="5"
          />
        ) : (
          <polygon
            stroke="none"
            fillOpacity=".22"
            points={[...poly('upper'), ...poly('lower').reverse()].join(' ')}
          />
        )}
        <polyline fill="none" strokeDasharray="5 4" points={poly('mean').join(' ')} />
      </g>
    )
  })
}
// The observer lives as long as the chart. Keep its closures independent of
// the initial rows so changing runs or refreshing a live plot can release them.
function useChartWidth(ref) {
  const [w, width] = useState(620)
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => width(Math.max(260, Math.round(e.contentRect.width))))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [ref])
  return w
}
export function Chart({ p, rows, m, query, compact = false, onPoint, onRange }) {
  const ref = useRef(),
    w = useChartWidth(ref),
    uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const { kind = 'line', log, x = 'epoch' } = query
  const isBar = kind === 'bar',
    isScatter = kind === 'scatter',
    isDate = x === 'time'
  const logX = !!query.logX && !isDate && !isBar
  const scale = (n) => (log ? Math.log10(n) : n)
  const scaleX = (n) => (logX ? Math.log10(n) : n)
  const valid = (d) =>
    finite(d.value) && (isBar || (finite(d.x) && (!logX || d.x > 0))) && (!log || d.value > 0)
  const allData = useMemo(() => {
    const byRun = new Map()
    let warning = false
    for (const d of rows) {
      if (d.metric !== m.key) continue
      if ((log && finite(d.value) && d.value <= 0) || (logX && finite(d.x) && d.x <= 0)) warning = true
      if (!byRun.has(d.run)) byRun.set(d.run, [])
      byRun.get(d.run).push(d)
    }
    const ids = [...byRun.keys()]
    const series = ids.map((id) => {
      const data = byRun.get(id)
      if (data.every((d) => finite(d.x))) data.sort((a, b) => a.x - b.x)
      return (isBar ? data : downsample(data, w)).map(chartPoint)
    })
    return { warning, ids, series, all: series.flat().filter(valid) }
  }, [rows, m.key, w, kind, log, logX])
  const { warning, ids, series, all } = allData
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
  const axis = query.axisLimits?.[m.key] ?? query
  const low = bound(axis.low),
    high = bound(axis.high)
  let min = Infinity,
    max = -Infinity,
    x0 = Infinity,
    x1 = -Infinity,
    bestPoint = all[0]
  for (const d of all) {
    min = Math.min(min, scale(d.value))
    max = Math.max(max, scale(d.value))
    if (finite(d.lower) && finite(d.upper) && (!log || d.lower > 0)) {
      min = Math.min(min, scale(d.lower))
      max = Math.max(max, scale(d.upper))
    }
    if (!isBar) {
      x0 = Math.min(x0, scaleX(d.x))
      x1 = Math.max(x1, scaleX(d.x))
    }
    if (m.direction === 'min' ? d.value < bestPoint.value : d.value > bestPoint.value) bestPoint = d
  }
  const interval = Math.max(1e-12, (max - min || Math.abs(max) * 0.1 || 1) / 4)
  const factor = 10 ** Math.floor(Math.log10(interval))
  const step = ([1, 2, 2.5, 5, 10].find((n) => n * factor >= interval) || 10) * factor
  const limitWarning = (low != null && high != null && low >= high) || (log && (low <= 0 || high <= 0))
  let y0 = !limitWarning && low != null ? scale(low) : Math.floor(min / step) * step
  let y1 = !limitWarning && high != null ? scale(high) : Math.ceil(max / step) * step
  if (isBar && !log) {
    if (low == null) y0 = Math.min(0, y0)
    if (high == null) y1 = Math.max(0, y1)
  }
  if (y1 <= y0) {
    y0 = min - step
    y1 = max + step
  }
  if (y0 === min && !isBar && low == null) y0 -= step
  if (y1 === max && high == null) y1 += step
  const count = Math.max(2, Math.min(6, Math.round((y1 - y0) / step)))
  const l = isDate ? 67 : 58,
    r = w - (isDate ? 45 : 26),
    t = 33,
    b = compact ? 207 : 245,
    H = b + 46
  const barIndex = isBar ? new Map(all.map((d, i) => [d, i])) : null
  const X = (d) =>
    isBar
      ? l + ((barIndex.get(d) + 0.5) * (r - l)) / all.length
      : l + (r - l) * (x1 === x0 ? 0.5 : (scaleX(d.x) - x0) / (x1 - x0))
  const Y = (y) => b - ((b - t) * (scale(y) - y0)) / (y1 - y0)
  const yTicks = Array.from({ length: count + 1 }, (_, i) => y0 + (i * (y1 - y0)) / count)
  const countX = x0 === x1 || isBar ? 0 : Math.max(2, Math.min(10, Math.floor((r - l) / (isDate ? 115 : 65))))
  const xTicks = isBar
    ? []
    : isDate || logX
      ? Array.from({ length: countX + 1 }, (_, i) => x0 + (i * (x1 - x0)) / (countX || 1))
      : axisTicks(x0, x1, countX, ['epoch', 'step'].includes(x) && all.every((d) => Number.isInteger(d.x)))
  const xLabel = (n) =>
    isDate
      ? new Date(n).toLocaleString(undefined, {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      : tick(n)
  const val = (n) => tick(n) + (m.unit === '%' ? '%' : '')
  const pathFor = (group) => group.map((d, i) => (i ? 'L' : 'M') + X(d) + ',' + Y(d.value)).join(' ')
  const showBand = query.band && query.band !== 'none' && kind === 'line'
  const selectable = !!onRange && !isBar && x0 !== x1
  const bands = showBand ? bandPoints(all, valid, X, Y, log) : []
  const barGap = Math.max(1, Math.ceil((all.length * 108) / (r - l)))
  // Points are emitted in the same series and gap order as the valid rows in all.
  let pointIndex = 0
  return (
    <div className="chart plot-chart" ref={ref} data-selectable={selectable ? 'true' : undefined}>
      {warning && <div className="plot-warning">Nonpositive values omitted from logarithmic axes.</div>}
      {limitWarning && <div className="plot-warning">Invalid limits. Automatic bounds are shown.</div>}
      {showBand && (
        <div className="plot-band muted small">
          {bands.length
            ? query.band === 'ci'
              ? 'Matched seeds · Mean and 95% t interval'
              : 'Matched seeds · Mean ± one sample SD'
            : 'No band available. Select completed repeats with distinct seeds, matching resolved settings and protocol, and a common coordinate.'}
        </div>
      )}
      <ChartSurface
        {...{ p, m, query, rows, all, bestPoint, onPoint, onRange, selectable }}
        axes={{ w, H, t, b, l, r, X, Y, x, x0, x1, xLabel, logX, isBar }}
      >
        <title>
          {m.name}
          {m.unit ? ' (' + m.unit + ')' : ''} by {xName(query, p)}
          {log ? ' · Log Y' : ''}
          {logX ? ' · Log X' : ''}
          {bands.length ? ' · ' + (query.band === 'ci' ? '95% CI' : '± SD') : ''}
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
          const y = b - ((b - t) * i) / count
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
          ? all.map((d, i) =>
              i % barGap ? null : (
                <text key={i} textAnchor="middle" x={X(d)} y={b + 20}>
                  {String(d.checkpoint || d.run).slice(0, 15)}
                </text>
              ),
            )
          : xTicks.map((v, i) => (
              <text key={i} x={X({ x: logX ? 10 ** v : v })} textAnchor="middle" y={b + 19}>
                {xLabel(logX ? 10 ** v : v)}
              </text>
            ))}
        <text x={(l + r) / 2} y={H - 4} textAnchor="middle" fontWeight="500">
          {isBar ? 'Selection' : xName(query, p)}
        </text>
        <g clipPath={'url(#' + uid + 'clip)'}>
          {bands}
          {series.map((set, i) => {
            const id = ids[i],
              c = color(p, id, query.colors),
              groups = [[]]
            for (const d of set) {
              if (valid(d)) groups.at(-1).push(d)
              else if (groups.at(-1).length) groups.push([])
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
                        const index = pointIndex++
                        const bw = Math.min(74, ((r - l) / all.length) * 0.6)
                        const show = isScatter || d.checkpoint || g.length === 1 || j === g.length - 1
                        const baseline = log ? b : Math.max(t, Math.min(b, Y(0)))
                        const title =
                          id +
                          ' · ' +
                          (d.checkpoint || xLabel(d.x)) +
                          ' · ' +
                          (d.raw ?? d.value) +
                          ' ' +
                          (d.unit || '')
                        if (isBar)
                          return (
                            <rect
                              key={j}
                              x={X(d) - bw / 2}
                              width={bw}
                              y={Math.min(Y(d.value), baseline)}
                              height={Math.max(2, Math.abs(baseline - Y(d.value)))}
                              rx={4}
                              fill={c}
                              data-point={index}
                            >
                              <title>{title}</title>
                            </rect>
                          )
                        return (
                          <g key={j} data-point={index}>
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
                              <title>{title}</title>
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
      </ChartSurface>
    </div>
  )
}

// Keep pointer state here so moving across a curve or dragging a range
// reuses the axes, paths and points rendered by the parent.
function ChartSurface({ p, m, query, rows, all, bestPoint, onPoint, onRange, selectable, axes, children }) {
  const { w, H, t, b, l, r, X, Y, x, x0, x1, xLabel, logX, isBar } = axes
  const drag = useRef(),
    [selection, select] = useState(null),
    [active, focus] = useState()
  const hover = active && all[active.index] === active.point ? active.point : null
  const marked = hover || bestPoint
  const indexAt = (e) => e.target.closest('[data-point]')?.dataset.point
  function pointer(e) {
    const rect = e.currentTarget.getBoundingClientRect()
    return Math.max(l, Math.min(r, ((e.clientX - rect.left) * w) / rect.width))
  }
  function start(e) {
    if (!selectable || e.button !== 0) return
    drag.current = { x: pointer(e), id: e.pointerId, dragging: false }
  }
  function move(e) {
    const d = drag.current
    if (!d || d.id !== e.pointerId || !e.buttons) return
    const at = pointer(e)
    if (!d.dragging && Math.abs(at - d.x) < 5) return
    if (!d.dragging) e.currentTarget.setPointerCapture(e.pointerId)
    d.dragging = true
    focus(null)
    select([Math.min(at, d.x), Math.max(at, d.x)])
  }
  function finish(e) {
    const d = drag.current
    drag.current = null
    select(null)
    if (!d?.dragging || !selectable || e.type === 'pointercancel') return
    const convert = (v) => {
      const n = x0 + ((v - l) * (x1 - x0)) / (r - l)
      return logX ? 10 ** n : n
    }
    const a = convert(d.x),
      b = convert(pointer(e))
    let min = Infinity,
      max = -Infinity
    // Keep range selection exact, including points omitted from the SVG.
    for (const row of rows) {
      if (row.metric !== m.key || !finite(row.x) || row.x < Math.min(a, b) || row.x > Math.max(a, b)) continue
      min = Math.min(min, row.x)
      max = Math.max(max, row.x)
    }
    if (min <= max) onRange({ xLow: min, xHigh: max })
  }
  return (
    <>
      <svg
        role="img"
        aria-label={m.name + ' by ' + x}
        xmlns="http://www.w3.org/2000/svg"
        viewBox={'0 0 ' + w + ' ' + H}
        style={{ display: 'block', width: '100%' }}
        fontFamily="Inter, sans-serif"
        fontSize="11"
        fill="var(--muted)"
        onPointerOver={(e) => {
          if (drag.current?.dragging) return
          const index = indexAt(e)
          focus(index == null ? null : { index, point: all[index] })
        }}
        onClick={(e) => {
          const point = all[indexAt(e)]
          if (point && !drag.current?.dragging) onPoint?.(point)
        }}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
        onPointerLeave={() => {
          focus(null)
          if (!drag.current?.dragging) drag.current = null
        }}
      >
        {children}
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
                  Math.max(44, Math.min(w - 44, X(marked))) +
                  ',' +
                  (Y(marked.value) - 19) +
                  ')'
                }
              >
                <rect
                  x="-39"
                  y="-13"
                  width="78"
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
        {selection && (
          <rect
            x={selection[0]}
            y={t}
            width={selection[1] - selection[0]}
            height={b - t}
            fill="#2463e5"
            fillOpacity=".13"
            stroke="#2463e5"
            pointerEvents="none"
          />
        )}
      </svg>
      {hover && !selection && (
        <div
          className="tooltip"
          style={{
            left: Math.min(w - 185, Math.max(0, X(hover) - 70)),
            top: Math.max(0, Y(hover.value) - 76),
          }}
        >
          {hover.run} · {isBar ? hover.checkpoint || 'Best' : xName(query, p) + ' ' + xLabel(hover.x)}
          <br />
          <b>
            {hover.raw ?? hover.value} {hover.unit}
          </b>
          {hover.checkpoint ? ' · ' + hover.checkpoint : ''}
          {hover.raw != null && hover.raw !== hover.value && (
            <>
              <br />
              Plotted {format(hover.value, m)}
            </>
          )}
          {hover.n && (
            <>
              <br />
              {hover.n} seeds · {format(hover.lower, m)} to {format(hover.upper, m)}
            </>
          )}
        </div>
      )}
    </>
  )
}
export function Legend({ p, ids, selected, set, custom, groups, disabled }) {
  const running = new Set(p.runs.filter((r) => r.status === 'running').map((r) => r.id))
  return (
    <div className="legend row wrap">
      {ids.map((id) => (
        <button
          key={id}
          aria-pressed={selected.includes(id)}
          disabled={disabled}
          onClick={() => set(toggle(selected, id))}
          style={{ opacity: selected.includes(id) ? 1 : 0.45 }}
        >
          <span style={{ background: color(p, id, custom) }} />
          {groups?.get(id) ? groups.get(id) + ' · ' : ''}
          {id}
          {!disabled && running.has(id) && ' · running'}
        </button>
      ))}
    </div>
  )
}
export function OverviewPlot() {
  const { p, plot, openCP, go } = useApp(),
    [selected, set] = useState(null),
    [key, setKey] = useState('')
  const plotDefaults = useMemo(() => basePlot(p), [p])
  const ids = plotDefaults.runs
  const q = useMemo(
    () => ({ ...plotDefaults, runs: selected ?? ids, metrics: key ? [key] : plotDefaults.metrics }),
    [plotDefaults, selected, key],
  )
  const rows = useMemo(() => rowsFor(p, q), [p, q])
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
        </>
      }
    >
      <Legend p={p} ids={ids} selected={q.runs} set={set} />
      <Chart
        key={JSON.stringify(q)}
        p={p}
        m={metric(p, q.metrics[0])}
        rows={rows}
        query={q}
        compact
        onPoint={(d) => (d.checkpoint ? openCP(d.run, d.checkpoint, d.metric) : plot(q))}
      />
      <div className="row chartFooter">
        {p.baseline ? (
          <>
            Baseline <RunLink id={p.baseline} />
          </>
        ) : (
          <button className="link" onClick={() => go('Compare')}>
            Choose baseline
          </button>
        )}
        <div className="grow" />
        <button className="link row" title="Open Quick Plot" onClick={() => plot(q)}>
          Quick Plot <ArrowRight size={14} />
        </button>
      </div>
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
    clone.removeAttribute('style')
    attr(clone, 'fill', '#52657d')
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
function AxisControls({ q, update, fields }) {
  const axis = q.x || 'epoch',
    bar = q.kind === 'bar'
  const override = (m, prop, value) =>
    update({ axisLimits: { ...q.axisLimits, [m.key]: { ...q.axisLimits?.[m.key], [prop]: value } } })
  return (
    <>
      <div className="row wrap plot-controls">
        <label>
          Chart
          <Select
            options={['line', 'bar', 'scatter']}
            value={q.kind}
            onChange={(e) => update({ kind: e.target.value })}
          />
        </label>
        {!bar && (
          <label>
            Horizontal axis
            <Select
              options={['epoch', 'step', 'elapsed', 'time', ...fields.map((f) => [f.key, f.name])]}
              value={axis}
              onChange={(e) => update({ x: e.target.value, xLow: undefined, xHigh: undefined, logX: false })}
            />
          </label>
        )}
        <label>
          Group by
          <Select
            options={['run', 'experiment', 'dataset', 'location', 'source']}
            value={q.group || 'run'}
            onChange={(e) => update({ group: e.target.value })}
          />
        </label>
        {!bar && axis !== 'time' && (
          <CheckBox checked={!!q.logX} change={() => update({ logX: !q.logX })}>
            Log X
          </CheckBox>
        )}
        <CheckBox checked={!!q.log} change={() => update({ log: !q.log })}>
          Log Y
        </CheckBox>
        {q.kind === 'line' && (
          <>
            <CheckBox checked={!!q.smooth} change={() => update({ smooth: !q.smooth })}>
              Rolling mean
            </CheckBox>
            {q.smooth && (
              <label>
                Window
                <input
                  type="number"
                  style={{ width: 76 }}
                  min={2}
                  max={100}
                  value={q.window ?? 3}
                  onChange={(e) => update({ window: e.target.value })}
                />
              </label>
            )}
            <label>
              Uncertainty
              <Select
                value={q.band || 'none'}
                options={[
                  ['none', 'None'],
                  ['ci', '95% CI across seeds'],
                  ['sd', '±1 SD across seeds'],
                ]}
                onChange={(e) => update({ band: e.target.value })}
              />
            </label>
          </>
        )}
      </div>
      <details>
        <summary>Axis limits and display units</summary>
        {!bar && (
          <div className="row wrap plot-options">
            <b className="grow small">X {axis === 'time' ? '(UTC milliseconds)' : '· ' + label(axis)}</b>
            {['xLow', 'xHigh'].map((k) => (
              <label key={k}>
                {k === 'xLow' ? 'X min' : 'X max'}
                <input
                  type="number"
                  step="any"
                  style={{ width: 120 }}
                  value={q[k] ?? ''}
                  placeholder="Auto"
                  onChange={(e) => update({ [k]: e.target.value })}
                />
              </label>
            ))}
          </div>
        )}
        {fields
          .filter((m) => q.metrics.includes(m.key))
          .map((m) => (
            <div className="row wrap plot-options" key={m.key}>
              <b className="grow small">{m.name}</b>
              <label>
                Display unit
                <Select
                  value={q.unitOverrides?.[m.key] || ''}
                  options={[
                    ['', m.unit || 'Original'],
                    ...Object.entries(conversions)
                      .filter(([, def]) => def.source.includes(m.unit || ''))
                      .map(([key, def]) => [key, def.unit]),
                  ]}
                  onChange={(e) => update({ unitOverrides: { ...q.unitOverrides, [m.key]: e.target.value } })}
                />
              </label>
              {['low', 'high'].map((k) => (
                <label key={k}>
                  {k === 'low' ? 'Y min' : 'Y max'}
                  <input
                    type="number"
                    style={{ width: 120 }}
                    step="any"
                    value={q.axisLimits?.[m.key]?.[k] ?? q[k] ?? ''}
                    placeholder="Auto"
                    onChange={(e) => override(m, k, e.target.value)}
                  />
                </label>
              ))}
            </div>
          ))}
      </details>
      {bound(q.xLow) != null || bound(q.xHigh) != null ? (
        <div className="plot-range row wrap spread">
          <span>
            Range · {q.xLow || q.xLow === 0 ? q.xLow : 'Start'} to{' '}
            {q.xHigh || q.xHigh === 0 ? q.xHigh : 'End'}
          </span>
          <button className="link" onClick={() => update({ xLow: undefined, xHigh: undefined })}>
            Clear range
          </button>
        </div>
      ) : (
        !bar && <small>Drag across a chart to select a range for all panels and exports.</small>
      )}
    </>
  )
}
function SourceData({ rows, frozen, point }) {
  const [page, jump] = useState(0)
  const per = 80,
    last = Math.max(0, Math.ceil(rows.length / per) - 1)
  const start = Math.min(page, last) * per
  const hasBands = rows.some((d) => d.n)
  return (
    <Card title={'Source data · ' + rows.length} className="flush plot-rows">
      <Table
        headers={[
          'Run',
          'Checkpoint',
          'Epoch',
          'Step',
          'Metric',
          'Raw value',
          'Unit',
          'X',
          'X unit',
          'Plotted',
          'Display unit',
          ...(hasBands ? ['Seeds', 'Mean', 'Lower', 'Upper'] : []),
        ]}
        rows={rows.slice(start, start + per).map((d) => [
          frozen ? d.run : <RunLink id={d.run} />,
          d.checkpoint ? (
            <button className="link" onClick={() => point(d)}>
              {d.checkpoint}
            </button>
          ) : (
            '—'
          ),
          d.epoch,
          d.step,
          d.metric,
          <button className="link" onClick={() => point(d)}>
            {d.state === 'stale' ? 'Stale' : (d.value ?? 'Missing')}
          </button>,
          d.unit,
          d.x,
          d.axisUnit,
          Object.hasOwn(d, 'plotted') ? d.plotted : d.value,
          d.displayUnit ?? d.unit,
          ...(hasBands ? [d.n, d.mean, d.lower, d.upper] : []),
        ])}
      />
      {last > 0 && (
        <div className="row spread plot-row-count">
          <Btn disabled={!start} onClick={() => jump(Math.max(0, Math.min(last, page) - 1))}>
            Previous
          </Btn>
          <small>
            {start + 1}–{Math.min(rows.length, start + per)} of {rows.length}
          </small>
          <Btn disabled={page >= last} onClick={() => jump(page + 1)}>
            Next
          </Btn>
        </div>
      )}
    </Card>
  )
}

function SavedFigures({ openFigure }) {
  const { p } = useApp()
  if (!p.plots.length) return null
  return (
    <div className="row wrap">
      Saved figures{' '}
      {p.plots.map((pl) => (
        <Btn key={pl.id} onClick={() => openFigure(pl)}>
          {pl.name}
          {pl.frozenDeferred || pl.frozen ? ' · Frozen' : ''}
        </Btn>
      ))}
    </div>
  )
}

export function QuickPlot() {
  const { p, param } = useApp()
  const [query, set] = useState(() => {
    if (param?.plotId) return p.plots.find((q) => q.id === param.plotId) || basePlot(p)
    if (param?.metricKey) return { ...basePlot(p), metrics: [param.metricKey] }
    return param || basePlot(p)
  })
  if (query.frozenDeferred)
    return (
      <>
        <Title name="Quick Plot" subtitle={query.name} />
        <SavedFigures openFigure={set} />
        <Card>
          <FigureLoad key={query.id} id={query.id} loaded={set} />
        </Card>
      </>
    )
  return <PlotEditor query={query} set={set} />
}

function PlotEditor({ query, set }) {
  const { p, show, openCP, backup, form, act, message } = useApp(),
    [report, preview] = useState(null),
    ref = useRef()
  const [tab, mode] = useState(query.gallery ? 'Advanced charts' : 'Training charts')
  const [openCount, reopen] = useState(0)
  function openFigure(figure) {
    set(figure)
    mode(figure.gallery ? 'Advanced charts' : 'Training charts')
    reopen((n) => n + 1)
  }
  function chooseTab(tab) {
    if (tab === 'Training charts' && query.gallery) set({ ...basePlot(p), runs: query.runs })
    mode(tab)
  }

  const drafted = useRef(false)
  useEffect(() => {
    if (query.reportDraft && ref.current && !drafted.current && rows.length) {
      drafted.current = true
      preview({
        p,
        q: query,
        rows,
        svg: combineSVG(ref.current, p, query),
        timestamp: new Date().toISOString(),
      })
    }
  }, [query, p])
  const q = query,
    update = (change) => set({ ...query, ...change }),
    runs = p.runs.filter((r) => q.runs.includes(r.id)),
    m = metric(p, q.metrics[0])
  const rows = useMemo(() => (tab === 'Advanced charts' ? [] : q.frozen || plotRows(p, q)), [p, q, tab])
  const fields = q.definitions || p.metrics
  const markers = useMemo(
    () =>
      q.frozen || tab === 'Advanced charts'
        ? null
        : Object.fromEntries(runs.map((r) => [r.id, { best: best(r, m)?.id, latest: latest(r)?.id }])),
    [p, q, tab],
  )
  const groupNames = useMemo(() => {
    if (!q.group || q.group === 'run') return null
    const names = new Map()
    for (const row of rows) names.set(row.run, row.group)
    return names
  }, [rows, q.group])
  const legendIds = groupNames ? [...new Set([...groupNames.keys(), ...q.runs])] : q.runs
  const withinRange = bound(q.xLow) != null || bound(q.xHigh) != null
  const backupTargets = useMemo(() => {
    if (!withinRange) return q.checkpoints
    const ids = new Set()
    for (const row of rows) if (row.checkpoint) ids.add(row.checkpoint)
    return [...ids]
  }, [rows, withinRange, q.checkpoints])
  const openLive = () => {
    const { frozen, definitions, frozenRuns, ...live } = q
    openFigure(live)
  }
  const savedQuery = () => {
    const { frozen, definitions, frozenRuns, ...query } = q
    const colors = Object.fromEntries(q.runs.map((id) => [id, color(p, id, q.colors)]))
    return { ...query, colors, ...(frozen ? { copyFrom: q.id } : {}) }
  }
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
      async (d) => act('plot.save', { ...savedQuery(), ...d }, 'Plot saved'),
    )
  function point(d) {
    if (q.frozen)
      return show({
        type: 'json',
        title: 'Frozen observation',
        data: { recorded: q.created, observation: d, definition: fields.find((f) => f.key === d.metric) },
      })
    if (d.checkpoint) return openCP(d.run, d.checkpoint, d.metric)
    const value = d.raw ?? d.value
    if (!finite(value)) return show({ type: 'json', title: 'Observation · ' + label(d.state), data: d })
    const run = p.runs.find((r) => r.id === d.run)
    const evidence = observationEvidence(run, metric(p, d.metric), d.index)
    if (evidence.reviewed.value !== value) return message('The observation changed. Select the point again.')
    form(
      'Annotate observation',
      [['text', 'Note', 'text']],
      (data) => act('note', { ...data, subject: d.run, evidence: [evidence] }, 'Note saved'),
      'Save note',
      <div>
        {d.run} · {d.metric} · {value} {d.unit} · {q.x} {d.x}
      </div>,
    )
  }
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
              icon={GitCompare}
              disabled={
                !!q.frozen ||
                (backupTargets ? !backupTargets.length : !runs.some((r) => r.checkpoints.length))
              }
              onClick={() =>
                show({
                  type: 'compareCheckpoints',
                  checkpoints: backupTargets,
                  metric: q.metrics[0],
                  runs: q.runs,
                })
              }
            >
              Compare checkpoints
            </Btn>
            <Btn
              tone="primary"
              icon={CloudUpload}
              disabled={
                !q.runs.length || !rows.length || (withinRange && !backupTargets.length) || !!q.frozen
              }
              onClick={() => backup(backupTargets, q.runs)}
            >
              Backup preview
            </Btn>
          </>
        )}
      </Title>
      {!q.frozen && <Tabs values={['Training charts', 'Advanced charts']} value={tab} set={chooseTab} />}
      <SavedFigures openFigure={openFigure} />
      {tab === 'Advanced charts' ? (
        <div className="stack">
          {!q.frozen && (
            <Card>
              <div className="row wrap">
                <b>Runs</b>
                {p.runs.map((r) => (
                  <CheckBox
                    key={r.id}
                    checked={q.runs.includes(r.id)}
                    change={() => update({ runs: toggle(q.runs, r.id), checkpoints: undefined })}
                  >
                    {r.id}
                  </CheckBox>
                ))}
              </div>
            </Card>
          )}
          <Advanced key={openCount} p={p} runs={runs} plot={q} openLive={openLive} />
        </div>
      ) : (
        <>
          <div className="plotLayout">
            <Card className="stack">
              {q.frozen ? (
                <>
                  <h2>{q.name}</h2>
                  <Btn onClick={openLive}>Open live version</Btn>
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
                        {markers[r.id]?.best === c.id ? ' · Best' : ''}
                        {markers[r.id]?.latest === c.id ? ' · Latest' : ''}
                        {c.files.some((f) => ['offline', 'missing', 'drive'].includes(f.status))
                          ? ' · ' + [...new Set(c.files.map((f) => f.status))].join(', ')
                          : ''}
                      </CheckBox>
                    )),
                  )}
                </>
              )}
            </Card>
            <div className="stack">
              <Card className="stack">
                {!q.frozen && <AxisControls {...{ q, fields, update }} />}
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
                        if (type === 'HTML report')
                          return preview({
                            p,
                            q,
                            rows,
                            svg,
                            timestamp: q.frozen ? q.created : new Date().toISOString(),
                          })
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
                  let f = displayDefinition(fields.find((m) => m.key === key) || metric(p, key), q)
                  return (
                    <Card key={key} title={f.name + (f.unit ? ' (' + f.unit + ')' : '')}>
                      <Legend
                        ids={legendIds}
                        selected={q.runs}
                        groups={groupNames}
                        disabled={!!q.frozen}
                        p={p}
                        custom={q.colors}
                        set={(runs) => !q.frozen && update({ runs })}
                      />
                      <Chart
                        key={key}
                        onRange={q.frozen ? undefined : update}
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
              <SourceData rows={rows} frozen={!!q.frozen} point={point} />
            </div>
          </div>
        </>
      )}
      {report && <Report snapshot={report} close={() => preview(null)} />}
    </>
  )
}
