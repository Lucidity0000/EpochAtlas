import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  ChartSpline,
  Cloud,
  Columns2,
  ExternalLink,
  GitBranch,
  HardDrive,
  Layers,
  List,
  Maximize,
  Minus,
  Network,
  Plus,
  Star,
  Trophy,
} from 'lucide-react'
import { Btn, Card, Empty, IconBtn, Select, Status, Table, Title, label, useApp } from './ui.jsx'
import { best, compare, exact, files, format, latest, metric, rank, score } from '../../core/analytics.mjs'
import './lineage.css'

const W = 216,
  H = 130,
  GAP = 116,
  PAD = 40
function relation(run) {
  const kind = run.relation?.toLowerCase() || ''
  if (kind.includes('continu') || kind.includes('resume')) return 'Continue'
  if (kind.includes('init') || kind.includes('weight')) return 'Weights'
  if (kind.includes('eval')) return 'Evaluation'
  if (kind.includes('shared') || kind.includes('dependency')) return 'Shared'
  if (kind.includes('recipe') || kind.includes('clone')) return 'Recipe'
  if (kind.includes('code')) return 'Code'
  return label(kind || 'parent')
}
function storage(items) {
  if (!items.length) return 'No files'
  const states = new Set(items.map((f) => f.status))
  if (states.has('missing')) return 'Missing files'
  if (states.has('offline')) return 'Offline'
  if (states.has('denied')) return 'Access denied'
  if (states.size === 1 && states.has('drive')) return 'Drive only'
  if (states.has('drive')) return 'Local + Drive'
  if (items.every((f) => f.verified && f.remoteId)) return 'Backed up'
  if (items.some((f) => f.verified && f.remoteId)) return 'Partial backup'
  return states.has('local') ? 'Local' : 'Unavailable'
}

// Only explicit parent links affect tree layout. Draw shared dependencies as
// dashed cross-links, and break malformed cycles without losing their evidence.
function layout(runs) {
  const nodes = new Map(runs.map((r) => [r.id, { r, children: [] }]))
  const owner = new Map(runs.flatMap((r) => r.checkpoints.map((c) => [c.id, r.id])))
  const edges = [],
    issues = []
  for (const node of nodes.values()) {
    const { r } = node
    const parent = nodes.get(r.parent || owner.get(r.parentCheckpoint))
    if (parent && relation(r) !== 'Shared') {
      let ancestor = parent
      while (ancestor && ancestor !== node) ancestor = ancestor.parent
      if (ancestor === node) issues.push('Circular parent link at ' + r.id)
      else {
        node.parent = parent
        parent.children.push(node)
        edges.push({ from: parent, to: node, kind: relation(r), cp: r.parentCheckpoint })
      }
    } else if (r.parent && !parent) issues.push('Unknown parent ' + r.parent + ' for ' + r.id)
    const dependencies = new Set([
      ...(r.dependencies || []),
      ...r.checkpoints.flatMap((c) => c.dependencies || []),
    ])
    const linked = new Set()
    if (parent && relation(r) === 'Shared') linked.add(parent.r.id)
    for (const id of dependencies) {
      const from = owner.get(id)
      if (from && from !== r.id && from !== node.parent?.r.id) linked.add(from)
    }
    for (const id of linked) edges.push({ from: nodes.get(id), to: node, kind: 'Shared' })
  }
  let row = 0,
    width = 0
  const roots = [...nodes.values()].filter((n) => !n.parent)
  const stack = roots.toReversed().map((n) => ({ n, level: 0 }))
  while (stack.length) {
    const { n, level, returning } = stack.pop()
    if (!returning && n.children.length) {
      stack.push({ n, level, returning: true })
      for (const child of n.children.toReversed()) stack.push({ n: child, level: level + 1 })
      continue
    }
    n.x = PAD + level * (W + GAP)
    n.y = n.children.length ? (n.children[0].y + n.children.at(-1).y) / 2 : PAD + row++ * (H + 42)
    width = Math.max(width, n.x + W + PAD)
  }
  return {
    nodes: [...nodes.values()],
    edges,
    issues,
    width,
    height: PAD * 2 + Math.max(1, row) * (H + 42) - 42,
  }
}
function delta(p, r, parent, m) {
  if (!parent) return ''
  const result = compare(p, [r.id], parent.id, m.key)[0]
  if (!result.comparable) return 'Not ranked'
  if (result.delta == null) return '—'
  return (
    (result.delta > 0 ? '+' : '') +
    result.delta.toFixed(m.precision) +
    (m.unit === '%' ? ' pp' : m.unit ? ' ' + m.unit : '')
  )
}

function Connector({ edge, selected }) {
  const { from, to, kind, cp } = edge
  const active = selected === from.r.id || selected === to.r.id
  const shared = kind === 'Shared'
  const x1 = from.x + W,
    x2 = to.x,
    y1 = from.y + H / 2,
    y2 = to.y + H / 2
  let d =
    'M ' +
    x1 +
    ' ' +
    y1 +
    ' C ' +
    (x1 + 68) +
    ' ' +
    y1 +
    ' ' +
    (x2 - 68) +
    ' ' +
    y2 +
    ' ' +
    (x2 - 7) +
    ' ' +
    y2
  let tx = x2 - GAP / 2,
    ty = y2 - 9
  if (shared) {
    if (from.x === to.x) {
      d =
        'M ' +
        from.x +
        ' ' +
        y1 +
        ' C ' +
        (from.x - 37) +
        ' ' +
        y1 +
        ' ' +
        (to.x - 37) +
        ' ' +
        y2 +
        ' ' +
        (to.x - 7) +
        ' ' +
        y2
      tx = from.x + 4
      ty = (y1 + y2) / 2
    } else {
      const source = from.x + W / 2,
        dest = to.x + W / 2
      d = 'M ' + source + ' ' + from.y + ' V 18 H ' + dest + ' V ' + (to.y - 7)
      tx = (dest + source) / 2
      ty = 18
    }
  }
  const ink = shared ? '#9771dc' : active ? 'var(--brand)' : 'var(--muted)'
  return (
    <g>
      <title>{from.r.id + ' → ' + to.r.id + ' · ' + kind + (cp ? ' · ' + cp : '')}</title>
      <path
        d={d}
        stroke={ink}
        fill="none"
        strokeWidth={active ? 2 : 1.5}
        strokeDasharray={shared ? '5 5' : undefined}
        markerEnd={'url(#lineage-' + (shared ? 'share' : active ? 'active' : 'idle') + ')'}
      />
      <text
        x={tx}
        y={ty}
        textAnchor="middle"
        fontSize={12}
        fontWeight={560}
        stroke="var(--soft)"
        strokeWidth={7}
        strokeLinejoin="round"
        paintOrder="stroke"
        fill={ink}
      >
        {kind.length > 14 ? kind.slice(0, 13) + '…' : kind}
      </text>
    </g>
  )
}

function Graph({ graph, selected, setSelected, m }) {
  const { p, go } = useApp()
  const frame = useRef(),
    pan = useRef()
  const [width, setWidth] = useState(900)
  const [zoom, setZoom] = useState(null)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(frame.current)
    return () => observer.disconnect()
  }, [])
  const scale = zoom ?? Math.max(0.7, Math.min(1, width / graph.width))
  function startPan(e) {
    if (e.target.closest('button') || e.pointerType === 'touch' || e.button !== 0) return
    const el = frame.current
    pan.current = { x: e.clientX + el.scrollLeft, y: e.clientY + el.scrollTop }
    el.setPointerCapture(e.pointerId)
  }
  function movePan(e) {
    if (!pan.current) return
    frame.current.scrollLeft = pan.current.x - e.clientX
    frame.current.scrollTop = pan.current.y - e.clientY
  }
  return (
    <Card
      className="flush"
      title={
        <>
          <Network size={18} />
          {m.name}
        </>
      }
      actions={
        <div className="row">
          <IconBtn icon={Minus} title="Zoom out" onClick={() => setZoom(Math.max(0.3, scale - 0.15))} />
          <button className="small" title="Actual size" onClick={() => setZoom(1)}>
            {Math.round(scale * 100)}%
          </button>
          <IconBtn icon={Plus} title="Zoom in" onClick={() => setZoom(Math.min(2, scale + 0.15))} />
          <IconBtn
            icon={Maximize}
            title="Fit graph"
            onClick={() => {
              setZoom(null)
              frame.current.scrollTo(0, 0)
            }}
          />
        </div>
      }
    >
      <div
        className="lineage-frame"
        ref={frame}
        onPointerDown={startPan}
        onPointerMove={movePan}
        onLostPointerCapture={() => {
          pan.current = null
        }}
      >
        <div
          style={{
            width: graph.width * scale,
            height: graph.height * scale,
            margin: 'auto',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              position: 'relative',
              width: graph.width,
              height: graph.height,
              transform: 'scale(' + scale + ')',
              transformOrigin: 'top left',
            }}
          >
            <svg
              width={graph.width}
              height={graph.height}
              viewBox={'0 0 ' + graph.width + ' ' + graph.height}
              aria-hidden="true"
            >
              <defs>
                {[
                  ['share', '#9771dc'],
                  ['active', 'var(--brand)'],
                  ['idle', 'var(--muted)'],
                ].map(([name, fill]) => (
                  <marker
                    key={name}
                    id={'lineage-' + name}
                    markerWidth="7"
                    markerHeight="8"
                    refX=".5"
                    refY="4"
                    orient="auto"
                    markerUnits="userSpaceOnUse"
                  >
                    <path d="M0,0 L7,4 L0,8 Z" fill={fill} />
                  </marker>
                ))}
              </defs>
              {graph.edges.map((edge, i) => (
                <Connector key={i} edge={edge} selected={selected.id} />
              ))}
            </svg>
            {graph.nodes.map(({ r, parent, x, y }) => {
              const value = score(r, m),
                change = delta(p, r, parent?.r, m)
              const state = storage(files(r))
              const Icon = state === 'Drive only' ? Cloud : HardDrive
              return (
                <button
                  className="lineage-node"
                  aria-pressed={selected.id === r.id}
                  key={r.id}
                  style={{ left: x, top: y, width: W, height: H }}
                  onClick={() => setSelected(r.id)}
                  onDoubleClick={() => go('Run', r.id)}
                  title={[r.id, r.name, r.brief, change && change + ' vs. ' + parent?.r.id]
                    .filter(Boolean)
                    .join(' · ')}
                >
                  <span className="row spread">
                    <b className="lineage-truncate">{r.id}</b>
                    <Status value={r.status} />
                  </span>
                  <b className="lineage-truncate">{r.name || r.experiment}</b>
                  <span className="row spread">
                    <strong>{format(value, m)}</strong>
                    <span className="small muted">{change}</span>
                  </span>
                  <span className="row small muted">
                    <Icon size={14} />
                    {state}
                    {p.baseline === r.id && <span className="lineage-base">Baseline</span>}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      </div>
      <div className="lineage-key row wrap small muted">
        <span className="row">
          <i />
          Parent
        </span>
        <span className="row">
          <i />
          Shared dependency
        </span>
        <div className="grow" />
        Changes reflect comparable results against each parent.
      </div>
    </Card>
  )
}

function Selection({ run, graph, m, setSelected }) {
  const { go, plot, openCP } = useApp()
  const parent = graph.edges.find((e) => e.to.r === run && e.kind !== 'Shared')?.from.r
  const children = graph.edges.filter((e) => e.from.r === run && e.kind !== 'Shared')
  const linked = graph.edges.filter((e) => (e.from.r === run || e.to.r === run) && e.kind === 'Shared')
  const top = best(run, m),
    last = latest(run)
  const jump = (id) => (
    <button key={id} className="link" onClick={() => setSelected(id)}>
      {id}
    </button>
  )
  const cpParent = parent?.checkpoints.find((c) => c.id === run.parentCheckpoint)
  return (
    <Card
      title={
        <>
          {run.id} · {run.name || run.experiment}
        </>
      }
      actions={
        <div className="row wrap">
          {parent && (
            <Btn
              icon={Columns2}
              onClick={() => go('Compare', { runs: [parent.id, run.id], baseline: parent.id })}
            >
              Compare
            </Btn>
          )}
          <Btn icon={ChartSpline} onClick={() => plot({ runs: [run.id], metrics: [m.key] })}>
            Quick Plot
          </Btn>
          <Btn icon={ExternalLink} onClick={() => go('Run', run.id)}>
            Open run
          </Btn>
        </div>
      }
    >
      <div className="stack">
        {run.brief && <p>{run.brief}</p>}
        <div className="row wrap small muted">
          {parent ? (
            <>
              <GitBranch size={16} />
              {relation(run)} from {jump(parent.id)}
              {cpParent && (
                <button className="link" onClick={() => openCP(parent.id, cpParent.id)}>
                  {cpParent.id}
                </button>
              )}
            </>
          ) : (
            <span>{run.parent ? 'Parent unavailable' : 'No recorded parent'}</span>
          )}
          {!!children.length && (
            <>
              <ArrowRight size={15} />
              Children {children.map((e) => jump(e.to.r.id))}
            </>
          )}
          {!!linked.length && (
            <> · Shared dependencies {linked.map((e) => jump(e.to.r === run ? e.from.r.id : e.to.r.id))}</>
          )}
        </div>
        {!!run.checkpoints.length && (
          <>
            <h3>
              <Layers size={16} />
              Checkpoints
            </h3>
            <div className="lineage-checkpoints">
              {run.checkpoints.map((c) => (
                <button
                  key={c.id}
                  className="lineage-checkpoint"
                  onClick={() => openCP(run.id, c.id)}
                  title={c.id}
                >
                  <span className="row spread">
                    <b className="lineage-truncate">
                      {c.epoch != null ? 'Epoch ' + c.epoch : c.step != null ? 'Step ' + c.step : c.id}
                    </b>
                    {c.starred && <Star size={14} color="#e8ab30" fill="#e8ab30" />}
                  </span>
                  <span className="row">
                    <b>{format(exact(run, c, m.key), m)}</b>
                    {c === top && (
                      <span className="small best">
                        <Trophy size={13} /> Best
                      </span>
                    )}
                    {c === last && <span className="small blueText">Latest</span>}
                  </span>
                  <span className="small muted">
                    {c.complete === false ? 'Incomplete · ' : ''}
                    {storage(c.files)}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </Card>
  )
}

export function Lineage() {
  const { p, param } = useApp()
  const [id, setSelected] = useState(param?.run || rank(p)[0]?.id || p.baseline)
  const [key, setKey] = useState(p.metric)
  const [list, toggleList] = useState(false)
  const graph = useMemo(() => layout(p.runs), [p.runs])
  const selected = p.runs.find((r) => r.id === id) || p.runs[0]
  const m = metric(p, key)
  return (
    <>
      <Title name="Lineage" subtitle="Explore run ancestry, checkpoint branches and shared dependencies.">
        <Select
          aria-label="Comparison metric"
          options={p.metrics.map((m) => [m.key, m.name])}
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <Btn icon={list ? Network : List} onClick={() => toggleList(!list)}>
          {list ? 'Graph view' : 'List view'}
        </Btn>
      </Title>
      {!selected ? (
        <Card>
          <Empty>Import or record a run to see its lineage.</Empty>
        </Card>
      ) : (
        <>
          {!!graph.issues.length && <div className="warn">{graph.issues.join(' · ')}</div>}
          {list ? (
            <Card className="flush" title="Runs and relationships">
              <Table
                headers={['Run', 'Parent', 'Relationship', m.name, 'Change', 'Storage', 'State']}
                rows={graph.nodes.map(({ r, parent }) => [
                  <button className="link" aria-pressed={r === selected} onClick={() => setSelected(r.id)}>
                    {r.id} · {r.name || r.experiment}
                  </button>,
                  parent?.r.id || r.parent || '—',
                  parent ? relation(r) : '—',
                  format(score(r, m), m),
                  delta(p, r, parent?.r, m) || '—',
                  storage(files(r)),
                  <Status value={r.status} />,
                ])}
              />
            </Card>
          ) : (
            <Graph {...{ graph, selected, setSelected, m }} />
          )}
          <Selection run={selected} {...{ graph, m, setSelected }} />
        </>
      )}
    </>
  )
}
