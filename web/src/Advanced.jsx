import React, { useRef, useState } from 'react'
import { exportImage } from './exportImage.mjs'
import { Download, Copy } from 'lucide-react'
import { Btn, Card, CheckBox, Empty, RunLink, Select, Table, download, useApp, opts, toggle } from './ui.jsx'
import { csv, finite, format } from '../../core/analytics.mjs'
import { axes, eligible, frontier, scale } from '../../core/advanced.mjs'
import './advanced.css'

const colors = ['#8562db', '#159d92', '#3374f4', '#ee8a3b', '#d3497c', '#307fac', '#ba539e']
const signature = (a) => a.name + (a.unit ? ' (' + a.unit + ')' : '')
const short = (s, n = 23) => (String(s).length > n ? String(s).slice(0, n - 1) + '…' : String(s))
const valueOf = (v, a) => (a.kind === 'factor' ? String(v ?? '—') : format(v, a))
const raw = (r, a) => r.values[a.id]
const hint = (r, dims) => r.run.id + ' · ' + dims.map((a) => a.name + ' ' + valueOf(raw(r, a), a)).join(' · ')
const options = (axes) => axes.map((a) => [a.id, signature(a)])
const selected = (axes, id) => axes.find((a) => a.id === id)
const compact = (n) => +n.toPrecision(4)
function figure(ref, legend) {
  const node = ref.current.querySelector('svg')
  if (!node) throw Error('No figure to export')
  const svg = node.cloneNode(true)
  const style = getComputedStyle(node)
  for (const element of [svg, ...svg.querySelectorAll('*')]) {
    for (const attr of [...element.attributes])
      if (attr.value.includes('var('))
        element.setAttribute(
          attr.name,
          attr.value.replace(/var\((--[\w-]+)\)/g, (_, key) => style.getPropertyValue(key).trim()),
        )
  }
  const { width, height } = node.viewBox.baseVal
  const columns = Math.max(1, Math.floor(width / 180))
  const h = height + Math.ceil(legend.length / columns) * 24
  const add = (name, attrs) => {
    const element = document.createElementNS(svg.namespaceURI, name)
    for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value)
    svg.append(element)
    return element
  }
  add('rect', { x: 0, y: height, width, height: h - height, fill: style.getPropertyValue('--card') })
  legend.forEach((r, i) => {
    const x = 18 + (i % columns) * 180,
      y = height + 10 + Math.floor(i / columns) * 24
    add('circle', { cx: x, cy: y, r: 4, fill: r.color })
    add('text', { x: x + 11, y: y + 4, fill: style.getPropertyValue('--ink') }).textContent = short(
      r.run.id,
      21,
    )
  })
  svg.setAttribute('width', width)
  svg.setAttribute('height', h)
  svg.setAttribute('viewBox', '0 0 ' + width + ' ' + h)
  return new XMLSerializer().serializeToString(svg)
}
function Canvas({ title, w = 840, h = 360, children }) {
  return (
    <svg
      role="img"
      aria-label={title}
      xmlns="http://www.w3.org/2000/svg"
      viewBox={'0 0 ' + w + ' ' + h}
      width="100%"
      height="auto"
      fontSize={13}
      fontFamily="Inter, sans-serif"
      fill="var(--text)"
      style={{ minWidth: Math.min(w, 540) }}
    >
      <title>{title}</title>
      <rect width={w} height={h} fill="var(--card)" />
      {children}
    </svg>
  )
}

function Heatmap({ rows, x, y, outcome }) {
  if (!x || !y) return <Empty>Record at least two resolved runtime parameters to build a heatmap.</Empty>
  const domain = (axis) =>
    [...new Set(rows.map((r) => axis.value(r.run)))]
      .filter((v) => axis.values.includes(v))
      .sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }))
  const xs = domain(x),
    ys = domain(y)
  if (xs.length * ys.length > 1000)
    return <Empty>Select fewer runs or parameters with fewer distinct values.</Empty>
  if (!xs.length || !ys.length) return <Empty>No resolved parameter pairs for this selection.</Empty>
  const cells = []
  ys.forEach((yv, i) =>
    xs.forEach((xv, j) => {
      const members = rows.filter((r) => x.value(r.run) === xv && y.value(r.run) === yv)
      const mean = members.length
        ? members.reduce((s, r) => s + raw(r, outcome), 0) / members.length
        : undefined
      cells.push({ members, i, j, xv, yv, mean })
    }),
  )
  const { normalize } = scale(
    cells.map((c) => c.mean),
    outcome.direction,
  )
  const cw = Math.max(115, Math.min(212, 650 / xs.length)),
    ch = 85
  const w = Math.max(650, cw * xs.length + 190),
    h = ch * ys.length + 135
  const left = (w - cw * xs.length) / 2 + 45
  return (
    <Canvas title={'Mean ' + signature(outcome) + ' by ' + x.name + ' and ' + y.name} w={w} h={h}>
      <text x={w / 2} y={21} textAnchor="middle" fontWeight={600}>
        Mean {short(signature(outcome), 50)}
      </text>
      <text textAnchor="middle" x={left + (cw * xs.length) / 2} y={h - 13} fontWeight={600}>
        {short(x.name, 55)}
      </text>
      <text
        transform={'translate(15 ' + (57 + (ch * ys.length) / 2) + ') rotate(-90)'}
        textAnchor="middle"
        fontWeight={600}
      >
        {short(y.name, 20)}
      </text>
      {xs.map((v, i) => (
        <text key={i} x={left + (i + 0.5) * cw} y={h - 43} textAnchor="middle">
          {short(v, 14)}
        </text>
      ))}
      {ys.map((v, i) => (
        <text key={i} x={left - 10} y={57 + (i + 0.5) * ch} textAnchor="end">
          {short(v, 12)}
        </text>
      ))}
      {cells.map(({ members, i, j, xv, yv, mean }) => {
        const intensity = normalize(mean)
        const color = intensity >= 0.6 ? 'white' : 'var(--ink)'
        return (
          <g key={i + '-' + j} transform={'translate(' + (left + j * cw) + ' ' + (52 + i * ch) + ')'}>
            <title>
              {x.name +
                ' ' +
                xv +
                ', ' +
                y.name +
                ' ' +
                yv +
                ' · ' +
                (members.map((r) => hint(r, [outcome])).join(', ') || 'No measurement')}
            </title>
            <rect
              width={cw - 5}
              height={ch - 5}
              rx={8}
              fill={members.length ? '#225ddd' : 'var(--soft)'}
              opacity={members.length ? 0.13 + 0.87 * intensity : 1}
            />
            <text
              x={(cw - 5) / 2}
              y={members.length ? 34 : 46}
              textAnchor="middle"
              fill={color}
              fontWeight={600}
              fontSize={members.length ? 18 : 13}
            >
              {members.length ? format(mean, outcome) : 'No value'}
            </text>
            {members.length > 0 && (
              <text x={(cw - 5) / 2} y={57} textAnchor="middle" fontSize={12} fill={color}>
                {members.length === 1 ? short(members[0].run.id, 15) : members.length + ' runs'}
              </text>
            )}
          </g>
        )
      })}
    </Canvas>
  )
}
function Profiles({ rows, dims, radar }) {
  if (dims.length < (radar ? 3 : 2)) return <Empty>Select at least {radar ? 'three' : 'two'} axes.</Empty>
  const scales = dims.map((a) =>
    scale(
      rows.map((r) => raw(r, a)),
      a.direction,
    ),
  )
  const n = dims.length,
    w = radar ? 820 : Math.max(780, 175 * n),
    h = radar ? 400 : 335
  function pos(i, t) {
    if (radar) {
      const angle = (2 * Math.PI * i) / n
      return [w / 2 + 145 * t * Math.sin(angle), h / 2 - 145 * t * Math.cos(angle)]
    }
    return [95 + (i * (w - 190)) / (n - 1), h - 49 - (h - 109) * t]
  }
  function path(values) {
    return values.map((v, i) => pos(i, v).join(',')).join(' ')
  }
  return (
    <Canvas title={radar ? 'Normalized run profiles' : 'Parallel coordinates'} w={w} h={h}>
      {[0.25, 0.5, 0.75, 1].map((v) =>
        radar ? (
          <polygon
            key={v}
            points={path(dims.map(() => v))}
            fill="none"
            stroke="var(--border)"
            strokeWidth={1.4}
          />
        ) : (
          <line
            key={v}
            x1={95}
            x2={w - 95}
            y1={pos(0, v)[1]}
            y2={pos(0, v)[1]}
            stroke="var(--border)"
            strokeDasharray="4 5"
          />
        ),
      )}
      {dims.map((a, i) => {
        let [x, y] = pos(i, 1),
          [bx, by] = pos(i, 0)
        const title =
          short(a.name, radar ? 23 : 18) +
          (a.unit ? ' (' + a.unit + ')' : '') +
          (a.direction === 'min' ? ' ↓' : a.direction === 'max' ? ' ↑' : '')
        const lo = scales[i].lo,
          hi = scales[i].hi
        const [tx, ty] = pos(i, 1.16)
        return (
          <g key={a.id}>
            <line x1={x} y1={y} x2={bx} y2={by} stroke="var(--muted)" strokeWidth={1.1} opacity={0.7} />
            {radar ? (
              <text
                x={tx}
                y={ty + 3}
                fontWeight={600}
                textAnchor={Math.abs(tx - w / 2) < 1 ? 'middle' : tx > w / 2 ? 'start' : 'end'}
              >
                {title}
              </text>
            ) : (
              <>
                <text x={x} y={20} fontWeight={600} textAnchor="middle">
                  {title}
                </text>
                <text x={x} y={43} textAnchor="middle">
                  {compact(a.direction === 'min' ? lo : hi)}
                </text>
                <text x={x} y={h - 20} textAnchor="middle">
                  {compact(a.direction === 'min' ? hi : lo)}
                </text>
              </>
            )}
          </g>
        )
      })}
      {rows.map((r) => {
        const values = dims.map((a, i) => scales[i].normalize(raw(r, a)))
        const Shape = radar ? 'polygon' : 'polyline'
        return (
          <g key={r.run.id}>
            <title>{hint(r, dims)}</title>
            <Shape
              points={path(values)}
              stroke={r.color}
              strokeWidth={2.5}
              fill={radar ? r.color : 'none'}
              fillOpacity={0.09}
              strokeLinejoin="round"
            />
            {values.map((v, i) => {
              const [x, y] = pos(i, v)
              return (
                <circle key={i} cx={x} cy={y} r={4.7} stroke="var(--card)" strokeWidth={1.7} fill={r.color}>
                  <title>{hint(r, [dims[i]])}</title>
                </circle>
              )
            })}
          </g>
        )
      })}
    </Canvas>
  )
}
function Pareto({ rows, x, y }) {
  const map = (axis, start, end) => {
    const { lo, hi } = scale(rows.map((r) => raw(r, axis)))
    const pad = (hi - lo || Math.abs(lo) || 1) * 0.12
    const value = (t) => lo - pad + t * (hi - lo + pad * 2)
    const pos = (v) => start + ((end - start) * (v - lo + pad)) / (hi - lo + 2 * pad)
    return { value, pos }
  }
  const X = map(x, 106, 776),
    Y = map(y, 290, 30)
  const frontier = rows.filter((r) => !r.dominated).sort((a, b) => raw(a, x) - raw(b, x))
  return (
    <Canvas title={'Pareto frontier · ' + signature(y) + ' vs ' + signature(x)}>
      {[0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => {
        const xv = X.value(t),
          yv = Y.value(t)
        return (
          <g key={t}>
            <line
              x1={106}
              x2={776}
              y1={Y.pos(yv)}
              y2={Y.pos(yv)}
              stroke="var(--border)"
              strokeDasharray="4 4"
            />
            <text x={94} y={Y.pos(yv) + 4} textAnchor="end">
              {compact(yv)}
            </text>
            <text x={X.pos(xv)} y={315} textAnchor="middle">
              {compact(xv)}
            </text>
          </g>
        )
      })}
      <text x={435} y={351} textAnchor="middle" fontWeight={600}>
        {short(signature(x), 64)} {x.direction === 'min' ? '↓' : '↑'}
      </text>
      <text transform="translate(19 160) rotate(-90)" textAnchor="middle" fontWeight={600}>
        {short(signature(y), 32)} {y.direction === 'min' ? '↓' : '↑'}
      </text>
      <polyline
        points={frontier.map((r) => [X.pos(raw(r, x)), Y.pos(raw(r, y))].join(',')).join(' ')}
        stroke="var(--brand)"
        strokeWidth={1.8}
        strokeDasharray="5 6"
        fill="none"
      />
      {rows.map((r) => {
        const xx = X.pos(raw(r, x)),
          yy = Y.pos(raw(r, y))
        return (
          <g key={r.run.id}>
            <title>{hint(r, [x, y]) + ' · ' + (r.dominated ? 'Dominated' : 'On frontier')}</title>
            {!r.dominated && <circle cx={xx} cy={yy} r={10} stroke={r.color} strokeWidth={1.7} fill="none" />}
            <circle cx={xx} cy={yy} r={6.5} fill={r.color} stroke="var(--card)" strokeWidth={1.8} />
            {rows.length <= 12 && (
              <text x={xx} y={yy - 16} textAnchor="middle" fontWeight={600}>
                {short(r.run.id, 12)}
              </text>
            )}
          </g>
        )
      })}
    </Canvas>
  )
}

export function Advanced({ p, runs }) {
  const { message } = useApp()
  const { outcomes, factors } = axes(p, runs)
  const [kind, setKind] = useState('Heatmap')
  const [params, change] = useState({})
  const [limit, more] = useState(60)
  const ref = useRef()
  if (!runs.length || !outcomes.length)
    return (
      <Card>
        <Empty>Select runs with recorded measurements to use the gallery.</Empty>
      </Card>
    )
  const heat = kind === 'Heatmap',
    radar = kind === 'Radar',
    pareto = kind === 'Pareto frontier',
    profile = !heat && !pareto
  const q = params[kind] || {}
  const update = (d) => change({ ...params, [kind]: { ...q, ...d } })
  const anchor =
    runs.find((r) => r.id === (q.base || p.baseline)) || runs.find((r) => r.status === 'completed') || runs[0]
  const outcome = selected(outcomes, q.outcome) || selected(outcomes, 'metric:' + p.metric) || outcomes[0]
  const xOptions = heat ? factors : outcomes.filter((a) => a !== outcome)
  const x = selected(xOptions, q.x) || (!heat && selected(xOptions, 'resource:gpuHours')) || xOptions[0]
  const yOptions = factors.filter((a) => a !== x)
  const y = heat ? selected(yOptions, q.y) || yOptions[0] : outcome
  const profileOptions = radar ? outcomes : [...outcomes, ...factors.filter((f) => f.numeric)]
  const coverage = (a) => runs.filter((r) => r.status === 'completed' && finite(a.value(r))).length
  const preferred = profileOptions.toSorted((a, b) => coverage(b) - coverage(a))
  const active =
    q.active ??
    preferred
      .slice(
        0,
        Math.min(6, Math.max(3, preferred.filter((a) => coverage(a) === coverage(preferred[0])).length)),
      )
      .map((a) => a.id)
  const dims = profile
    ? profileOptions.filter((a) => active.includes(a.id))
    : pareto
      ? [x, y].filter(Boolean)
      : [outcome]
  const rawRows = eligible(p, runs, dims, anchor).map((r, i) => ({ ...r, color: colors[i % colors.length] }))
  const constraints = Object.fromEntries(dims.map((a) => [a.id, q[a.id] ? Number(q[a.id]) : null]))
  const weight = q.weight ?? 50
  const rows = pareto && x ? frontier(rawRows, x, y, constraints, weight / 100) : rawRows
  const plotted = rows.filter((r) => !r.issues.length)
  const shown = !pareto && q.showRaw ? rows.filter((r) => dims.every((a) => finite(raw(r, a)))) : plotted
  const displayable =
    shown.length &&
    (profile
      ? dims.length >= (radar ? 3 : 2)
      : heat
        ? x && y && x.values.length * y.values.length <= 1000
        : x)
  const tableAxes = heat ? [x, y, outcome].filter(Boolean) : dims
  const csvRows = rows.flatMap((r) =>
    tableAxes.map((a) => ({
      run: r.run.id,
      axis: a.id,
      value: a.value(r.run),
      unit: a.unit,
      eligibility: r.issues.join(', ') || 'Comparable',
      ...(pareto ? { frontier: r.dominated == null ? '' : !r.dominated, weighted: r.weighted } : {}),
    })),
  )
  const picker = (name, vals, axis, onChange) => (
    <label>
      {name}
      <Select options={options(vals)} value={axis?.id ?? ''} onChange={(e) => onChange(e.target.value)} />
    </label>
  )
  return (
    <>
      <Card className="stack advanced">
        <div className="row wrap">
          <label>
            Diagram
            <Select
              value={kind}
              onChange={(e) => setKind(e.target.value)}
              options={['Heatmap', 'Radar', 'Parallel coordinates', 'Pareto frontier']}
            />
          </label>
          <label>
            Reference run
            <Select
              options={opts(runs)}
              value={anchor.id}
              onChange={(e) => update({ base: e.target.value })}
            />
          </label>
          {!profile &&
            picker(heat ? 'Outcome' : 'Y objective', outcomes, outcome, (value) =>
              update({ outcome: value }),
            )}
          {!profile &&
            x &&
            picker(heat ? 'Columns' : 'X objective', xOptions, x, (value) => update({ x: value }))}
          {heat && y && picker('Rows', yOptions, y, (value) => update({ y: value }))}
        </div>
        {profile && (
          <div className="row wrap">
            {profileOptions.map((a) => (
              <CheckBox
                key={a.id}
                checked={active.includes(a.id)}
                change={() => update({ active: toggle(active, a.id) })}
              >
                {signature(a)}
              </CheckBox>
            ))}
          </div>
        )}
        {pareto && x && (
          <div className="row wrap">
            {dims.map((a) => (
              <label key={a.id}>
                {a.direction === 'min' ? 'Maximum ' : 'Minimum '}
                {signature(a)}
                <input
                  type="number"
                  step="any"
                  placeholder="No limit"
                  value={q[a.id] ?? ''}
                  onChange={(e) => update({ [a.id]: e.target.value })}
                />
              </label>
            ))}
            <label>
              X weight · {weight}%
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={weight}
                onChange={(e) => update({ weight: +e.target.value })}
              />
            </label>
          </div>
        )}
        <div className="row wrap">
          <div className="grow muted small">
            {plotted.length} of {runs.length} runs comparable with {anchor.id}
          </div>
          {!pareto && plotted.length < rows.length && (
            <CheckBox checked={!!q.showRaw} change={(e) => update({ showRaw: e.target.checked })}>
              Include unranked measurements
            </CheckBox>
          )}
          <Btn
            className="small"
            icon={Download}
            onClick={() => download('observations.csv', csv(csvRows), 'text/csv')}
          >
            CSV
          </Btn>
          {['SVG', 'PNG', 'PDF', 'Copy'].map((type) => (
            <Btn
              key={type}
              className="small"
              icon={type === 'Copy' ? Copy : Download}
              disabled={!displayable}
              onClick={async () => {
                await exportImage(figure(ref, heat ? [] : shown), type, 'figure')
                message(type === 'Copy' ? 'Copied plot' : 'Figure exported')
              }}
            >
              {type}
            </Btn>
          ))}
        </div>
        {shown.length > plotted.length && (
          <p className="warn">
            These measurements include runs with incompatible or incomplete evidence. Review the status of
            each run below.
          </p>
        )}
        {!heat && (
          <div className="row wrap small">
            {shown.map((r) => (
              <span key={r.run.id} className="row">
                <i className="dot" style={{ background: r.color }} />
                {r.run.id}
              </span>
            ))}
          </div>
        )}
        <div ref={ref} className="advanced-canvas">
          {!shown.length ? (
            <Empty>No comparable runs for these measurements. Review the table below for details.</Empty>
          ) : heat ? (
            <Heatmap rows={shown} x={x} y={y} outcome={outcome} />
          ) : pareto ? (
            x ? (
              <Pareto rows={shown} x={x} y={y} />
            ) : (
              <Empty>Select runs with at least two recorded outcomes.</Empty>
            )
          ) : (
            <Profiles rows={shown} dims={dims} radar={radar} />
          )}
        </div>
        <p className="small muted">
          {heat
            ? 'Cells show mean run scores for observed settings. Deeper blue marks a better result.'
            : pareto
              ? 'Rings mark the frontier. A run is dominated when another is at least as good on both axes and better on one. Ties remain. The weighted score combines normalized values separately.'
              : 'Each axis uses its measured range. Better values are ' +
                (radar ? 'farther from the center.' : 'higher. Parameter axes increase upwards.') +
                ' Constant axes use the midpoint.'}
        </p>
        <div className="small muted">
          {dims
            .map(
              (a) =>
                signature(a) +
                ' · ' +
                (a.kind === 'metric'
                  ? a.aggregation || 'best'
                  : a.kind === 'factor'
                    ? 'observed'
                    : 'recorded'),
            )
            .join('   /   ')}
        </div>
      </Card>
      <Card title="Source values" className="flush">
        <Table
          headers={['Run', ...tableAxes.map(signature), ...(pareto ? ['Weighted score'] : []), 'Status']}
          rows={rows
            .slice(0, limit)
            .map((r) => [
              <RunLink id={r.run.id} />,
              ...tableAxes.map((a) => (
                <span title={String(a.value(r.run) ?? '')}>{valueOf(a.value(r.run), a)}</span>
              )),
              ...(pareto ? [finite(r.weighted) ? r.weighted.toFixed(3) : '—'] : []),
              r.issues.join(', ') ||
                (pareto && x ? (r.dominated ? 'Dominated' : 'On frontier') : 'Comparable'),
            ])}
        />
        {limit < rows.length && <Btn onClick={() => more(limit + 60)}>Load more</Btn>}
      </Card>
    </>
  )
}
