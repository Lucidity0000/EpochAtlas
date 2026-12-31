import { tensorBoardExport } from '../../core/interchange.mjs'
import { metricFrontier } from '../../core/advanced.mjs'
import { Artifact } from './Artifact.jsx'
import { Differences } from './Comparison.jsx'
import React, { useState, useRef, useEffect, useMemo } from 'react'
import {
  Star,
  Plus,
  FolderSearch,
  GitCompare,
  ChartSpline,
  ChevronRight,
  ChevronDown,
  Save,
  SlidersHorizontal,
  GitBranch,
  CloudUpload,
  Pin,
  Pencil,
  Repeat2,
  Download,
} from 'lucide-react'
import {
  useApp,
  Btn,
  Card,
  CheckBox,
  Empty,
  Form,
  IconBtn,
  Json,
  Modal,
  RunLink,
  Select,
  Status,
  Table,
  Tabs,
  Title,
  date,
  download,
  label,
  opts,
  toggle,
} from './ui.jsx'
import { Chart, curveMetric } from './chart.jsx'
import {
  best,
  bytes,
  compare,
  csv,
  forecast,
  duration,
  exact,
  files,
  finite,
  format,
  latest,
  metric,
  predictions,
  rowsFor,
  score,
  matchedSeeds,
  totals,
  trials,
} from '../../core/analytics.mjs'
const star = (r, act, c) => (
  <button
    title={(c || r).starred ? 'Unstar' : 'Star'}
    className={'star ' + ((c || r).starred ? 'on' : '')}
    onClick={() => act('correct', { run: r.id, checkpoint: c?.id, starred: !(c || r).starred })}
  >
    <Star size={15} fill={(c || r).starred ? 'currentColor' : 'none'} />
  </button>
)
const filters = ['status', 'experiment', 'dataset', 'source', 'environment', 'author', 'location']
export function Runs() {
  const { p, go, plot, show, act, form, openCP, param } = useApp()
  const [view, set] = useState({
      q: '',
      status: param?.status,
      warnings: param?.warnings,
      sort: 'created',
      asc: false,
      group: '',
      columns: ['metric', 'status', 'location', 'duration'],
      metric: p.metric,
    }),
    [selected, select] = useState([]),
    [expanded, expand] = useState([]),
    [panel, tune] = useState(!!param?.status),
    [requestedPage, turn] = useState(0)
  const update = (d) => {
      turn(0)
      set({ ...view, ...d })
    },
    m = metric(p, view.metric)
  const columns = ['metric', ...filters, 'duration', 'gpuHours', 'vram', 'created', 'seed', 'tags']
  // A metric sort can compare the same long series hundreds of times. Cache
  // only the resulting numbers, and only for this snapshot and metric.
  const runScore = useMemo(() => {
    const scores = new Map()
    return (r) => {
      if (!scores.has(r)) scores.set(r, score(r, m))
      return scores.get(r)
    }
  }, [p, m])
  const runs = useMemo(() => {
    const search = view.q.toLowerCase()
    const notes = search && Map.groupBy(p.notes, (n) => n.subject)
    const value = (r, k) => (k === 'metric' ? runScore(r) : k === 'name' ? r.name || r.experiment : r[k])
    return p.runs
      .filter((r) => {
        if (view.star && !r.starred) return false
        if (view.warnings && !['failed', 'interrupted'].includes(r.status)) return false
        if (filters.some((k) => view[k] && r[k] !== view[k])) return false
        if (view.threshold) {
          const n = runScore(r)
          if (!finite(n) || (m.direction === 'min' ? n > +view.threshold : n < +view.threshold)) return false
        }
        return (
          !search ||
          JSON.stringify([
            r.name,
            r.brief,
            r.id,
            r.tags,
            r.experiment,
            r.config,
            notes.get(r.id) || [],
            r.checkpoints.map((c) => c.brief),
          ])
            .toLowerCase()
            .includes(search)
        )
      })
      .sort((a, b) => {
        const x = value(a, view.sort),
          y = value(b, view.sort)
        if (x == null || y == null) return Number(x == null) - Number(y == null)
        const order =
          finite(x) && finite(y) ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })
        return view.asc ? order : -order
      })
  }, [p, view, runScore, m])
  const page = Math.min(requestedPage, Math.max(0, Math.ceil(runs.length / 40) - 1))
  const matches = new Set(runs.map((r) => r.id))
  const chosen = new Set(selected)
  const allSelected = matches.size > 0 && runs.every((r) => chosen.has(r.id))
  const save = () =>
    form('Save table view', [['name', 'Name', 'input', '', '', true]], (d) =>
      act('project.update', { views: [...(p.views || []), { ...view, ...d }] }),
    )
  function reorder(k, off) {
    let a = [...view.columns],
      n = a.indexOf(k)
    if (n + off < 0 || n + off >= a.length) return
    a.splice(n, 1)
    a.splice(n + off, 0, k)
    update({ columns: a })
  }
  const describe = (name) => {
    const prior = p.experiments?.find((e) => e.name === name)
    form(
      'Experiment · ' + name,
      [
        ['brief', 'Description', 'text', prior?.brief],
        ['hypothesis', 'Hypothesis', 'text', prior?.hypothesis],
        ['tags', 'Tags', 'tags', prior?.tags?.join(', ')],
      ],
      (d) => act('experiment', { ...d, name }, 'Experiment updated'),
    )
  }
  const groups = Object.groupBy(runs.slice(page * 40, page * 40 + 40), (r) =>
    view.group ? r[view.group] || 'Unassigned' : 'all',
  )
  return (
    <>
      <Title name="Runs" subtitle={runs.length + ' attempts · ' + selected.length + ' selected'}>
        <Btn icon={FolderSearch} onClick={() => show({ type: 'scan' })}>
          Scan folders
        </Btn>
        <Btn icon={Plus} tone="primary" onClick={() => show({ type: 'newrun' })}>
          New run
        </Btn>
      </Title>
      <Card className="stack">
        <div className="row wrap">
          <div className="grow">
            <input
              style={{ minWidth: 180 }}
              placeholder="Search runs, descriptions and tags…"
              value={view.q}
              onChange={(e) => update({ q: e.target.value })}
            />
          </div>
          <Select
            aria-label="Group by"
            options={['experiment', 'dataset', 'status', 'location']}
            placeholder="No grouping"
            value={view.group}
            onChange={(e) => update({ group: e.target.value })}
          />
          <Btn icon={SlidersHorizontal} onClick={() => tune(!panel)}>
            Filters & columns
          </Btn>
          {view.warnings && <Btn onClick={() => update({ warnings: false })}>Failed or interrupted ×</Btn>}
          <Btn icon={Save} onClick={save}>
            Save view
          </Btn>
        </div>
        {p.views?.length > 0 && (
          <div className="row wrap">
            {p.views.map((v, i) => (
              <Btn
                key={i}
                onClick={() => {
                  set(v)
                  turn(0)
                }}
              >
                {v.name}
              </Btn>
            ))}
          </div>
        )}
        {panel && (
          <>
            <div className="row wrap">
              {filters.map((k) => (
                <label key={k}>
                  {label(k)}
                  <Select
                    placeholder="Any"
                    options={[...new Set(p.runs.map((r) => r[k]).filter(Boolean))]}
                    value={view[k] || ''}
                    onChange={(e) => update({ [k]: e.target.value })}
                  />
                </label>
              ))}
              <label>
                Measure
                <Select
                  options={p.metrics.map((m) => [m.key, m.name])}
                  value={view.metric}
                  onChange={(e) => update({ metric: e.target.value })}
                />
              </label>
              <label>
                Threshold
                <input
                  type="number"
                  value={view.threshold || ''}
                  onChange={(e) => update({ threshold: e.target.value })}
                />
              </label>
              <CheckBox checked={!!view.star} change={() => update({ star: !view.star })}>
                Starred
              </CheckBox>
            </div>
            <div className="row wrap">
              {columns.map((k) => (
                <CheckBox
                  key={k}
                  checked={view.columns.includes(k)}
                  change={() => update({ columns: toggle(view.columns, k) })}
                >
                  {label(k)}
                </CheckBox>
              ))}
            </div>
            <div className="row wrap">
              {view.columns.map((k) => (
                <span className="tag" key={k}>
                  {label(k)}{' '}
                  <button title="Move left" onClick={() => reorder(k, -1)}>
                    ←
                  </button>{' '}
                  <button title="Move right" onClick={() => reorder(k, 1)}>
                    →
                  </button>
                </span>
              ))}
            </div>
          </>
        )}
        <div className="row wrap">
          <CheckBox
            checked={allSelected}
            disabled={!matches.size}
            change={() =>
              select(
                allSelected
                  ? selected.filter((id) => !matches.has(id))
                  : [...new Set([...selected, ...matches])],
              )
            }
          >
            Select all
          </CheckBox>
          {!!selected.length && (
            <button className="link" onClick={() => select([])}>
              Clear selection
            </button>
          )}
          <div className="grow" />
          <Btn icon={GitCompare} disabled={!selected.length} onClick={() => go('Compare', selected)}>
            Compare
          </Btn>
          <Btn icon={ChartSpline} disabled={!selected.length} onClick={() => plot({ runs: selected })}>
            Quick Plot
          </Btn>
        </div>
      </Card>
      {!runs.length && <Empty>No matching runs.</Empty>}
      {Object.entries(groups).map(([key, group]) => {
        const name = (k) => (k === 'metric' ? m.name : label(k))
        const sort = (k) => (
          <button onClick={() => update({ sort: k, asc: view.sort !== k || !view.asc })}>
            {name(k)} {view.sort === k ? (view.asc ? '↑' : '↓') : ''}
          </button>
        )
        return (
          <Card
            key={key}
            className="flush"
            title={
              view.group ? (
                <button onClick={() => expand(toggle(expanded, key))}>
                  {expanded.includes(key) ? '▸' : '▾'} {key} · {group.length}
                </button>
              ) : null
            }
            actions={
              view.group === 'experiment' && (
                <>
                  <span className="muted small">{p.experiments?.find((e) => e.name === key)?.brief}</span>
                  <IconBtn title="Edit experiment" icon={Pencil} onClick={() => describe(key)} />
                </>
              )
            }
          >
            {!expanded.includes(key) && (
              <Table
                headers={['', sort('id'), sort('name'), ...view.columns.map(sort)]}
                rows={group.flatMap((r) => [
                  [
                    <div className="row">
                      <CheckBox
                        aria-label={'Select ' + r.id}
                        checked={chosen.has(r.id)}
                        change={() => select(toggle(selected, r.id))}
                      />
                      <button title="Expand checkpoints" onClick={() => expand(toggle(expanded, r.id))}>
                        {expanded.includes(r.id) ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                      </button>
                    </div>,
                    <>
                      <RunLink id={r.id} />
                      {star(r, act)}
                    </>,
                    <div className="description">
                      <button className="runName" onClick={() => go('Run', r.id)}>
                        {r.name || r.experiment}
                      </button>
                      <p className="small muted">{r.brief || 'Brief pending'}</p>
                    </div>,
                    ...view.columns.map((k) =>
                      k === 'metric' ? (
                        format(runScore(r), m)
                      ) : k === 'status' ? (
                        <Status value={r.status} />
                      ) : k === 'duration' ? (
                        duration(r.duration)
                      ) : k === 'created' ? (
                        date(r.created)
                      ) : (
                        String(r[k] ?? '—')
                      ),
                    ),
                  ],
                  ...(expanded.includes(r.id)
                    ? r.checkpoints.map((c) => [
                        '↳',
                        <button className="link" onClick={() => openCP(r.id, c.id)}>
                          {c.id}
                        </button>,
                        c.brief || 'Epoch ' + (c.epoch ?? '—'),
                        ...view.columns.map((k) =>
                          k === 'metric'
                            ? format(exact(r, c, m), m)
                            : k === 'status'
                              ? c.complete
                                ? 'Complete'
                                : 'Check required'
                              : null,
                        ),
                      ])
                    : []),
                ])}
              />
            )}
          </Card>
        )
      })}
      {runs.length > 40 && (
        <div className="row">
          <Btn disabled={!page} onClick={() => turn(page - 1)}>
            Previous
          </Btn>
          {page + 1}
          <Btn disabled={(page + 1) * 40 >= runs.length} onClick={() => turn(page + 1)}>
            Next
          </Btn>
        </div>
      )}
    </>
  )
}
function capabilities(r, c, record) {
  const failed = (record?.findings || []).filter(
    (item) => !['Verified', 'Example only'].includes(item.status),
  )
  const invalid = failed.filter((f) => !['No previous hash'].includes(f.status))
  const problem = failed.map((f) => f.name + ' · ' + f.status).join(', ')
  const general = failed.filter((f) => !f.checkpoint)
  const missing =
    c?.files.some((f) => ['missing', 'offline', 'removed', 'denied'].includes(f.status)) ||
    c?.missing?.length ||
    c?.missingDependencies?.length ||
    invalid.some((f) => f.checkpoint)
  const state = (v) =>
    !c
      ? 'Unknown'
      : missing || c.complete === false || v === false
        ? 'Blocked'
        : c.files.some((f) => f.status === 'drive')
          ? 'Blocked'
          : failed.some((f) => f.checkpoint)
            ? 'Unknown'
            : v && c.complete
              ? 'Ready'
              : 'Unknown'
  const needs = [
    ['Source snapshot', r.manifest?.files?.length],
    ['Environment', r.environment],
    ['Dataset', r.dataset],
    ['Preprocessing', r.preprocessing],
    ['Seed', r.seed != null],
    ['Command', r.command],
    ['Initialization', r.initialization],
  ]
    .filter((k) => !k[1])
    .map((k) => k[0])
  return [
    [
      'Inference',
      state(c?.inference),
      problem || 'Verify weights, model definition, config, tokenizer and base dependencies.',
    ],
    [
      'Exact continuation',
      state(c?.resumable),
      problem || 'Confirm optimizer, scheduler, RNG and sampler state against the framework.',
    ],
    [
      'Retrain from scratch',
      invalid.some((f) => !f.checkpoint) ? 'Blocked' : needs.length || general.length ? 'Unknown' : 'Ready',
      general.length ? problem : needs.length ? 'Check ' + needs.join(', ') : 'Recipe present',
    ],
    [
      'Result reproduced',
      r.verification?.status || 'Unknown',
      r.verification?.description || 'Requires a separate measured rerun and a declared tolerance.',
    ],
  ]
}
function Checks({ r, c }) {
  const { act, show } = useApp()
  const [busy, set] = useState(false)
  const record = r.readiness?.find((t) => t.checkpoint === c?.id)
  return (
    <>
      <Table
        headers={['Capability', 'Evidence', 'Next check']}
        rows={capabilities(r, c, record).map(([t, status, s]) => [
          t,
          <button
            className="link"
            onClick={() =>
              show({
                type: 'json',
                title: t,
                data: {
                  status,
                  checkpoint: c?.id,
                  files: c?.files,
                  dependencies: c?.dependencies,
                  missing: c?.missing,
                  invocation: r.command,
                  initialization: r.initialization,
                  source: r.revision,
                  environment: r.environment,
                  referenceTests: r.checks,
                  integrity: record,
                },
              })
            }
          >
            <Status value={status} />
          </button>,
          <div style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{s}</div>,
        ])}
      />
      <div className="row wrap" style={{ padding: 16 }}>
        <Btn
          disabled={busy}
          onClick={async () => {
            set(true)
            try {
              const data = await act('readiness.check', { run: r.id, checkpoint: c?.id })
              show({ type: 'json', title: 'Local file integrity', data })
            } finally {
              set(false)
            }
          }}
        >
          {busy ? 'Checking…' : 'Check local files'}
        </Btn>
        <small>
          {record
            ? 'Last checked ' + date(record.created)
            : 'Recheck recorded file hashes, dependencies and snapshot inputs.'}
        </small>
      </div>
    </>
  )
}
function FileTable({ list, selected }) {
  const { call } = useApp(),
    match = useRef(),
    [preview, set] = useState(null)
  useEffect(() => {
    match.current?.focus({ preventScroll: true })
    match.current?.scrollIntoView({ block: 'center' })
  }, [selected])
  return (
    <>
      <Table
        headers={['File', 'Role', 'Size', 'State', 'Identity']}
        rows={list.map((f) => [
          <button
            className={'link description' + (selected === f.id ? ' hitFile' : '')}
            ref={selected === f.id ? match : undefined}
            style={{ display: 'block', textAlign: 'left', overflowWrap: 'anywhere' }}
            title={f.path}
            onClick={async () => set(await call('file.preview', { id: f.id }))}
          >
            {f.name}
          </button>,
          f.role,
          bytes(f.size),
          <Status value={f.status} />,
          <span title={f.sha256 || f.path}>{f.sha256?.slice(0, 14) || '—'}</span>,
        ])}
      />
      {preview && (
        <div className="stack">
          {preview.truncated && <p>Preview truncated</p>}
          {preview.kind ? (
            <Artifact key={preview.fileId} preview={preview} />
          ) : !preview.media ? (
            <Json data={preview.text} />
          ) : (
            React.createElement(preview.media.startsWith('image') ? 'img' : preview.media.split('/')[0], {
              controls: true,
              style: { maxWidth: '100%', maxHeight: 420 },
              src: 'data:' + preview.media + ';base64,' + preview.data,
            })
          )}
        </div>
      )}
    </>
  )
}
function CheckpointTable({ label, headers, records, render }) {
  const [requestedPage, jump] = useState(0)
  const size = 40
  const last = Math.max(0, Math.ceil(records.length / size) - 1)
  const page = Math.min(requestedPage, last)
  const first = page * size
  return (
    <>
      {last > 0 && (
        <div role="group" aria-label={label + ' pages'} className="row spread wrap plot-row-count">
          <div className="row">
            <Btn disabled={!page} onClick={() => jump(0)}>
              First
            </Btn>
            <Btn disabled={!page} onClick={() => jump(page - 1)}>
              Previous
            </Btn>
          </div>
          <small aria-live="polite">
            {first + 1}–{Math.min(first + size, records.length)} of {records.length}
          </small>
          <div className="row">
            <Btn disabled={page === last} onClick={() => jump(page + 1)}>
              Next
            </Btn>
            <Btn disabled={page === last} onClick={() => jump(last)}>
              Last
            </Btn>
          </div>
        </div>
      )}
      <Table headers={headers} rows={records.slice(first, first + size).map(render)} />
    </>
  )
}
export function Checkpoints({ run }) {
  const { p, act, openCP, plot, backup, show } = useApp(),
    [key, set] = useState(p.metric),
    [selected, select] = useState([]),
    m = metric(p, key)
  const groups = useMemo(
    () =>
      (run ? [run] : p.runs).flatMap((r) => {
        const top = best(r, m),
          last = latest(r)
        return r.checkpoints.map((c) => ({ r, c, top: c === top, last: c === last }))
      }),
    [run, p.runs, m],
  )
  const chosen = new Set(selected)
  const selectedRows = groups.filter(({ c }) => chosen.has(c.id))
  const ids = [...new Set(selectedRows.map(({ r }) => r.id))]
  const allSelected = groups.length > 0 && selectedRows.length === groups.length
  const actions = (
    <>
      <Select
        value={key}
        onChange={(e) => set(e.target.value)}
        options={p.metrics.map((m) => [m.key, m.name])}
      />
      <Btn
        icon={GitCompare}
        disabled={!selected.length}
        onClick={() => show({ type: 'compareCheckpoints', checkpoints: selected, metric: key })}
      >
        Compare
      </Btn>
      <Btn
        icon={ChartSpline}
        disabled={!selected.length}
        onClick={() => plot({ runs: ids, metrics: [key], checkpoints: selected })}
      >
        Quick Plot
      </Btn>
      <Btn
        tone="primary"
        icon={CloudUpload}
        disabled={!selected.length}
        onClick={() => backup(selected, ids)}
      >
        Backup preview
      </Btn>
    </>
  )
  return (
    <>
      {!run && (
        <Title
          name="Checkpoints"
          subtitle={groups.length + ' saved states · ' + selected.length + ' selected'}
        >
          {actions}
        </Title>
      )}
      <Card
        className="flush"
        title={
          run ? (
            'Checkpoints'
          ) : (
            <CheckBox
              checked={allSelected}
              disabled={!groups.length}
              change={() => select(allSelected ? [] : groups.map(({ c }) => c.id))}
            >
              Select all
            </CheckBox>
          )
        }
        actions={
          run ? (
            actions
          ) : (
            <div className="row wrap">
              {['Best', 'Latest', 'Starred'].map((v) => (
                <Btn
                  key={v}
                  onClick={() =>
                    select(
                      groups
                        .filter(({ top, last, c }) =>
                          v === 'Best' ? top : v === 'Latest' ? last : c.starred,
                        )
                        .map(({ c }) => c.id),
                    )
                  }
                >
                  {v}
                </Btn>
              ))}
            </div>
          )
        }
      >
        <CheckpointTable
          label="Checkpoints"
          headers={['', 'Run', 'Checkpoint', m.name, 'Size', 'Storage', 'Training state', 'Markers']}
          records={groups}
          render={({ r, c, top, last }) => [
            <CheckBox
              aria-label={'Select ' + c.id}
              checked={chosen.has(c.id)}
              change={() => select(toggle(selected, c.id))}
            />,
            <RunLink id={r.id} />,
            <>
              <button className="link" title={c.id} onClick={() => openCP(r.id, c.id, key)}>
                {c.epoch != null ? 'Epoch ' + c.epoch : c.step != null ? 'Step ' + c.step : c.id}
              </button>
              {star(r, act, c)}
            </>,
            format(exact(r, c, m), m),
            bytes(c.files.reduce((a, b) => a + b.size, 0)),
            [
              ...new Set(c.files.flatMap((f) => [label(f.status), ...(f.verified ? ['Verified copy'] : [])])),
            ].join(' · '),
            <Status
              value={
                c.complete === false
                  ? 'Incomplete'
                  : c.resumable
                    ? 'Resumable'
                    : c.resumable === false
                      ? 'Weights only'
                      : 'Unknown'
              }
            />,
            [top ? 'Best' : '', last ? 'Latest' : '', c.pinned ? 'Pinned' : ''].filter(Boolean).join(' · '),
          ]}
        />
      </Card>
      {selected.length > 0 && (
        <Card className="flush" title="Selected observations">
          <CheckpointTable
            label="Selected observations"
            headers={['Checkpoint', ...p.metrics.map((m) => m.name)]}
            records={selectedRows}
            render={({ c, r }) => [c.id, ...p.metrics.map((m) => format(exact(r, c, m), m))]}
          />
        </Card>
      )}
    </>
  )
}
export function CheckpointView() {
  const [near, allow] = useState(false)
  const { p, modal, show, close, go, plot, backup, act, form } = useApp(),
    r = p.runs.find((r) => r.id === modal.run),
    c = r?.checkpoints.find((c) => c.id === modal.id)
  if (!c)
    return (
      <Modal title="Checkpoint unavailable" close={close}>
        Open the live inventory to check the record.
      </Modal>
    )
  return (
    <Modal title={r.id + ' · ' + c.id} wide close={close}>
      <div className="row wrap">
        <span className="tag">
          Epoch {c.epoch ?? '—'} · Step {c.step ?? '—'}
        </span>
        {star(r, act, c)}
        <Btn onClick={() => go('Library', { tab: 'Evaluations', checkpoint: c.id })}>Evaluations</Btn>
        <Btn icon={Pin} onClick={() => act('correct', { run: r.id, checkpoint: c.id, pinned: !c.pinned })}>
          {c.pinned ? 'Unpin' : 'Pin'}
        </Btn>
        <Btn
          icon={Pencil}
          onClick={() =>
            form('Checkpoint note', [['brief', 'Description', 'text', c.brief]], (d) =>
              act('correct', { ...d, run: r.id, checkpoint: c.id }),
            )
          }
        >
          Edit note
        </Btn>
        <Btn onClick={() => go('Run', r.id)}>Inspect run</Btn>
        <Btn
          icon={GitCompare}
          onClick={() => show({ type: 'compareCheckpoints', checkpoints: [c.id], metric: modal.metric })}
        >
          Compare
        </Btn>
      </div>
      {c.brief && <p>{c.brief}</p>}
      <p className="muted small">
        {[...new Set(c.files.map((f) => f.volume || r.location).filter(Boolean))].join(' · ') ||
          r.location ||
          'Location unknown'}
      </p>
      <div className="row wrap">
        {p.metrics.map((m) => (
          <span className="tag" key={m.key}>
            {m.name} · {format(exact(r, c, m), m)}
          </span>
        ))}
      </div>
      {c.step != null && (
        <>
          <CheckBox checked={near} change={() => allow(!near)}>
            Inspect nearest observations for missing metrics
          </CheckBox>
          {near && (
            <Table
              headers={['Metric', 'Nearby value', 'Step offset · preview only']}
              rows={p.metrics
                .filter((m) => exact(r, c, m) == null)
                .map((m) => {
                  const pt = r.points
                    .filter((pt) => finite(pt.step) && finite(pt.values[m.key]))
                    .sort((a, b) => Math.abs(a.step - c.step) - Math.abs(b.step - c.step))[0]
                  return [
                    m.name,
                    format(pt?.values[m.key], m),
                    pt ? (pt.step >= c.step ? '+' : '') + (pt.step - c.step) : '—',
                  ]
                })}
              empty="Every tracked metric has an exact measurement."
            />
          )}
        </>
      )}
      <Checks r={r} c={c} />
      <FileTable list={c.files} />
      <p className="small">Dependencies · {c.dependencies?.join(', ') || 'None recorded'}</p>
      <details>
        <summary>Paths, evidence and history</summary>
        <Json data={c} />
      </details>
      <div className="row wrap end">
        <Btn
          icon={ChartSpline}
          onClick={() => plot({ runs: [r.id], checkpoints: [c.id], metrics: p.metrics.map((m) => m.key) })}
        >
          Quick Plot
        </Btn>
        <Btn icon={CloudUpload} onClick={() => backup([c.id], [r.id])}>
          Backup preview
        </Btn>
        <Btn
          icon={GitBranch}
          tone="primary"
          disabled={c.complete === false}
          onClick={() => show({ type: 'newrun', r, c })}
        >
          Branch here
        </Btn>
      </div>
    </Modal>
  )
}
export function RunDetail() {
  const { p, param, show, act, form, plot, backup, go, call } = useApp(),
    r = p.runs.find((r) => r.id === (param?.id || param)),
    [tab, set] = useState(param?.tab || 'Metrics'),
    [chosenKey, change] = useState(null)
  const key = useMemo(() => chosenKey ?? (r ? curveMetric(p, [r]) : p.metric), [chosenKey, p, r])
  const q = useMemo(
    () =>
      r && {
        runs: [r.id],
        metrics: [key],
        x: r.points.some((pt) => pt.epoch != null)
          ? 'epoch'
          : r.points.some((pt) => pt.step != null)
            ? 'step'
            : 'time',
      },
    [r, key],
  )
  const rows = useMemo(() => (r && tab === 'Metrics' ? rowsFor(p, q) : []), [r, tab, p, q])
  if (!r) return <Empty>Run unavailable</Empty>
  const parent = p.runs.find((x) => x.id === r.parent),
    remoteJob = p.remoteJobs?.find((j) => j.run === r.id),
    m = metric(p, key),
    growth = tab === 'System' ? forecast(r) : null
  const edit = () =>
    form(
      'Edit run',
      [
        ['name', 'Name', 'input', r.name],
        ['experiment', 'Experiment', 'input', r.experiment],
        ['brief', 'Brief', 'text', r.brief],
        ['tags', 'Tags', 'tags', r.tags?.join(', ')],
        ['parent', 'Parent', [['', 'None'], ...opts(p.runs.filter((x) => x !== r))], r.parent],
        [
          'relation',
          'Relationship',
          ['recipe', 'continue', 'initialize', 'evaluate', 'code', 'shared'],
          r.relation,
        ],
        ...[
          'dataset',
          'split',
          'preprocessing',
          'evaluation',
          'environment',
          'hardware',
          'precision',
          'protocol',
        ].map((k) => [k, label(k), 'input', r[k]]),
        ['seed', 'Seed', 'number', r.seed],
        ['initialization', 'Original initialization', 'input', r.initialization],
        ['revision', 'Source revision', 'input', r.revision],
        ['config', 'Intended settings', 'json', r.config],
        ['observed', 'Observed runtime settings', 'json', r.observed],
      ],
      (d) => act('correct', { run: r.id, ...d }, 'Correction recorded'),
    )
  return (
    <>
      <Title
        name={
          <>
            {r.id} · {r.name || r.experiment}
            {star(r, act)}
          </>
        }
        subtitle={r.brief || 'Brief pending'}
      >
        <Btn icon={Pencil} onClick={edit}>
          Edit
        </Btn>
        <Btn icon={GitBranch} onClick={() => show({ type: 'newrun', r })}>
          Clone recipe
        </Btn>
        <Btn icon={ChartSpline} tone="primary" onClick={() => plot(q)}>
          Quick Plot
        </Btn>
      </Title>
      <Card className="stack">
        <div className="row wrap">
          <Status value={r.status} />
          {parent && (
            <>
              Parent <RunLink id={parent.id} /> · {r.relation}
            </>
          )}
          <span className="tag">{r.source}</span>
          {r.author} · {date(r.created)} · {duration(r.duration)} · GPU {duration(r.gpuHours * 3600)} ·{' '}
          {bytes(totals([r]))}
          <div className="grow" />
          <Btn icon={CloudUpload} onClick={() => backup(undefined, [r.id])}>
            Backup preview
          </Btn>
        </div>
        <div className="muted small">
          {[r.environment, r.location, r.dataset, r.split, r.evaluation, ...(r.tags || [])]
            .filter(Boolean)
            .join(' · ')}
        </div>
        {r.error && <div className="warn">{r.error}</div>}
        {r.recorder && r.status === 'running' && (
          <div className="muted small">
            Recorder PID {r.recorder.pid} · Training PID {r.pid || 'unknown'} · Last heartbeat{' '}
            {date(r.heartbeat)}
            {r.cancelRequested && ' · Cancellation requested'}
          </div>
        )}
        {r.status === 'running' && (
          <div className="row wrap">
            <Btn
              onClick={() =>
                form(
                  'Record metric',
                  [
                    ['epoch', 'Epoch', 'number'],
                    ['step', 'Step', 'number'],
                    ['values', 'Metric values', 'json', { [p.metric]: 0 }],
                  ],
                  (d) => act('run.metric', { run: r.id, compact: true, ...d }),
                )
              }
            >
              Record observation
            </Btn>
            {remoteJob ? (
              <Btn onClick={() => go('Queue', { remoteJob: remoteJob.id })}>View scheduler job</Btn>
            ) : r.job ? (
              <Btn
                disabled={!!r.cancelRequested}
                onClick={() => act('run.cancel', { run: r.id, compact: true })}
              >
                Cancel command
              </Btn>
            ) : (
              <>
                <Btn onClick={() => act('run.finalize', { run: r.id, compact: true })}>Mark complete</Btn>
                <Btn onClick={() => act('run.interrupt', { run: r.id, compact: true })}>Mark interrupted</Btn>
              </>
            )}
          </div>
        )}
      </Card>
      <Tabs
        values={[
          'Metrics',
          'Checkpoints',
          'Reproducibility',
          'Configuration',
          'Files',
          'Console',
          'System',
          'Evaluation',
          'Notes',
        ]}
        value={tab}
        set={set}
      />
      {tab === 'Metrics' && (
        <>
          <Card
            title="Observations"
            actions={
              <Select
                aria-label="Observation metric"
                options={p.metrics.map((m) => [m.key, m.name])}
                value={key}
                onChange={(e) => change(e.target.value)}
              />
            }
          >
            <Chart
              p={p}
              m={m}
              query={q}
              rows={rows}
              onPoint={(d) => {
                const pt = r.points[d.index]
                if (!pt) return
                const nearby = (r.telemetry || []).filter(
                  (t) => Math.abs(Date.parse(t.time) - Date.parse(pt.time)) <= 60000,
                )
                const alert = p.alerts?.find((t) => t.run === r.id && t.time === pt.time)
                show({
                  type: 'json',
                  title: 'Observation evidence',
                  data: {
                    measurement: pt,
                    batch: pt.batch || 'No sample attribution recorded',
                    telemetryWithinOneMinute: nearby,
                    alert,
                    latestConsoleTail: r.logs?.slice(-2000),
                  },
                })
              }}
            />
          </Card>
          <Checkpoints run={r} />
        </>
      )}
      {tab === 'Checkpoints' && <Checkpoints run={r} />}
      {tab === 'Reproducibility' && (
        <>
          <Card
            title="Prerequisites · latest checkpoint"
            className="flush"
            actions={
              <Btn
                icon={Repeat2}
                disabled={p.runs.length < 2}
                onClick={() =>
                  form(
                    'Check a recorded rerun',
                    [
                      ['repeat', 'Independent attempt', opts(p.runs.filter((t) => t.id !== r.id))],
                      ['metric', 'Metric', p.metrics.map((m) => [m.key, m.name]), p.metric],
                      ['tolerance', 'Absolute tolerance', 'number', 0, '', true],
                    ],
                    async (d) => {
                      const outcome = await act('verify', { ...d, run: r.id })
                      show({ type: 'json', title: 'Verification · ' + outcome.status, data: outcome })
                    },
                    'Compare evidence',
                  )
                }
              >
                Check rerun
              </Btn>
            }
          >
            <Checks r={r} c={latest(r)} />
          </Card>
          <Card title="Change verification" className="flush">
            <Table
              headers={['Parameter', 'Intended', 'Observed', 'Attribution']}
              rows={trials(r, parent).map((t) => [
                t.key,
                JSON.stringify(t.declared),
                JSON.stringify(t.observed),
                <span>
                  <Status value={t.status} /> {t.confounders?.join(', ')}
                </span>,
              ])}
            />
          </Card>
          <Card title="Evidence and human corrections">
            <Json data={{ provenance: r.provenance, corrections: r.corrections, verifications: r.checks }} />
          </Card>
        </>
      )}
      {tab === 'Configuration' && (
        <>
          <div className="twoCol">
            <Card title="Declared">
              <Json data={r.config} />
            </Card>
            <Card title="Resolved">
              <Json data={r.observed} />
            </Card>
          </div>
          <Card title="Command and source snapshot">
            <Json data={{ command: r.command, revision: r.revision, root: r.root, manifest: r.manifest }} />
          </Card>
        </>
      )}
      {tab === 'Files' && (
        <Card title="Indexed files">
          <FileTable list={files(r)} selected={param?.file} />
        </Card>
      )}
      {tab === 'Console' && <Json data={r.logs || r.error || 'No console captured'} />}
      {tab === 'System' && (
        <>
          <Card title="Checkpoint growth estimate">
            {growth ? (
              <div className="stack">
                <p>
                  Based on {growth.samples} recent saves, averaging {bytes(growth.newBytes)} every{' '}
                  {duration(growth.cadence)}. Keeping all saves and allowing a temporary copy of the largest
                  one requires approximately {bytes(growth.peak)} free for the next save.
                </p>
                {finite(growth.free) ? (
                  <p className={growth.peak > growth.free ? 'warn' : ''}>
                    {bytes(growth.free)} free on this volume ·{' '}
                    {growth.peak > growth.free
                      ? 'Insufficient space for the next estimated save'
                      : 'Estimated headroom ' + duration(growth.remaining)}
                  </p>
                ) : (
                  <p>Free space unavailable for this volume.</p>
                )}
                <small>Assumes unchanged cadence and sizes, no pruning, and no competing writes.</small>
              </div>
            ) : (
              <p>Needs two complete, timestamped checkpoints on the same volume.</p>
            )}
          </Card>
          <Json
            data={{
              environment: r.environment,
              software: r.software,
              hardware: r.hardware,
              host: r.host,
              heartbeat: r.heartbeat,
              exit: r.exit,
              vram: r.vram,
              gpuHours: r.gpuHours,
              telemetry: r.telemetry,
            }}
          />
        </>
      )}
      {tab === 'Evaluation' && (
        <Card
          title="Evaluation records"
          actions={
            <Btn
              onClick={async () => {
                const data = await call('scan.export', { run: r.id })
                form(
                  'Review measurement export',
                  [
                    [
                      'format',
                      'Export format',
                      [
                        ['json', 'JSON · run.json'],
                        ['tensorboard', 'TensorBoard · scalar events'],
                      ],
                    ],
                  ],
                  ({ format }) => {
                    const at = Date.now()
                    if (format === 'tensorboard')
                      download(
                        'events.out.tfevents.' + Math.floor(at / 1000) + '.' + r.id,
                        tensorBoardExport(r, at),
                        'application/octet-stream',
                      )
                    else download('run.json', JSON.stringify(data, null, 2), 'application/json')
                  },
                  'Download',
                  <>
                    <p>
                      JSON includes run metadata, checkpoint names and measurements. TensorBoard includes
                      finite scalar measurements at the recorded step, integer epoch or row index. Both
                      exclude sample identifiers and logs.
                    </p>
                    <details>
                      <summary>Inspect source records</summary>
                      <Json data={data} />
                    </details>
                  </>,
                )
              }}
            >
              Export measurements
            </Btn>
          }
        >
          <Btn onClick={() => go('Library', { tab: 'Evaluations' })}>Checkpoint tests</Btn>
          <Json
            data={{
              dataset: r.dataset,
              split: r.split,
              protocol: r.evaluation,
              tests: p.evaluations?.filter(
                (e) => e.run === r.id || r.checkpoints.some((c) => e.checkpoint === c.id),
              ),
              observations: r.points,
            }}
          />
        </Card>
      )}
      {tab === 'Notes' && (
        <Card
          title="Run notes"
          actions={<Btn onClick={() => show({ type: 'note', subject: r.id })}>Add note</Btn>}
        >
          {p.notes
            .filter((n) => n.subject === r.id)
            .map((n) => (
              <p key={n.id}>
                {n.author} · {n.text}
              </p>
            ))}
          <p>{r.brief}</p>
        </Card>
      )}
    </>
  )
}
export function RunForm() {
  const {
    p,
    close,
    modal: { r, c, draft, config, dataset },
    act,
    go,
  } = useApp()
  const [mode, change] = useState(draft ? 'Approve' : config ? 'Propose' : 'Queue')
  const form = useRef()
  const [saved, remember] = useState({})
  function chooseMode(next) {
    if (next === mode || form.current.ariaBusy === 'true') return
    // Keep the fields that unmount when changing modes. Only mounted fields
    // are submitted, so a hidden batch of seeds can never start extra runs.
    const data = new FormData(form.current)
    if (command)
      remember({
        cwd: data.get('cwd'),
        command: data.get('command'),
        inputs: data.get('inputs'),
        seeds: data.get('seeds') ?? saved.seeds,
      })
    change(next)
  }
  const command = ['Queue', 'Launch', 'Approve'].includes(mode)
  const restore = c?.files.some((f) => f.status === 'drive')
  const fields = [
    ['experiment', 'Experiment', 'input', draft?.experiment || r?.experiment || '', '', true],
    ...(dataset ? [['revisionInfo', 'Required dataset file', 'fixed', dataset.file.path]] : []),
    ['brief', 'Purpose and planned changes', 'text', draft?.brief || ''],
    ...(c
      ? [
          [
            'relation',
            'Branch type',
            [
              ...(c.resumable ? [['continue', 'Continue training']] : []),
              ['initialize', 'Initialize from weights'],
              ['evaluate', 'Evaluate only'],
            ],
          ],
          ...(restore
            ? [
                ['restoreDestination', 'Restore to a new folder', 'input', '', 'Absolute path', true],
                ['confirm', 'Restore and verify archived dependencies', 'check'],
              ]
            : []),
        ]
      : []),
    ...(command
      ? [
          ['cwd', 'Working directory', 'path', saved.cwd ?? draft?.cwd ?? r?.root ?? '', null, true],
          [
            'command',
            'Command and arguments',
            'input',
            saved.command ?? draft?.command ?? r?.command ?? '',
            'python train.py --output {output}',
            true,
          ],
          [
            'inputs',
            'Required input paths',
            'tags',
            saved.inputs ?? draft?.inputs?.map((i) => i.path || i).join(', '),
            'Comma-separated',
          ],
          ...(mode === 'Queue'
            ? [
                [
                  'seeds',
                  'Matched seeds · optional, replaces single seed',
                  'tags',
                  saved.seeds || '',
                  '11, 22, 33',
                ],
              ]
            : []),
        ]
      : []),
    ['config', 'Declared configuration', 'json', draft?.config || config || r?.config || {}],
    ['seed', 'Seed', 'number', draft?.seed ?? r?.seed],
    ...['dataset', 'split', 'preprocessing', 'evaluation'].map((k) => [
      k,
      label(k),
      dataset && k === 'dataset' ? 'fixed' : 'input',
      draft?.[k] ||
        (dataset ? (k === 'dataset' ? dataset.name + '@' + dataset.version : dataset[k]) : r?.[k]),
    ]),
    ['initialization', 'Original initialization', 'input', draft?.initialization || r?.initialization],
    ['hypothesis', 'Hypothesis', 'input', draft?.hypothesis],
    ['successCriteria', 'Success criteria', 'input', draft?.successCriteria],
    ['gpuHours', 'Estimated GPU hours', 'number', draft?.gpuHours],
    ['gb', 'Estimated storage (GB)', 'number', draft?.bytes / 1e9 || ''],
    ['repeatReason', 'Reason for intentional replication', 'input', draft?.repeatReason],
  ]
  return (
    <Modal
      title={c ? 'Branch from ' + c.id : r ? 'Clone ' + r.id : draft ? 'Review draft' : 'New run'}
      close={close}
    >
      {!draft && <Tabs values={['Queue', 'Launch', 'Register', 'Propose']} value={mode} set={chooseMode} />}
      <p className="muted small">
        {
          {
            Queue:
              'Capture the source folder and inputs. Each seed gets its own run and output. Use {seed} or MLM_SEED in the command. Start separately from Queue.',
            Launch:
              'Launch your trusted command now in the selected folder. Use {output} for a fresh output path. Commands can change local files.',
            Register: 'Track an existing process using the SDK. No command will run.',
            Propose: 'Save a plan for review before execution.',
            Approve: 'Check the command, working folder and inputs before approving this snapshot.',
          }[mode]
        }
      </p>
      <Form
        ref={form}
        fields={fields}
        submit={mode === 'Launch' ? 'Launch command' : mode === 'Queue' ? 'Add to queue' : mode}
        save={async (data) => {
          const d = {
            ...data,
            inputs: [
              ...(data.inputs || []),
              ...(dataset ? [{ path: dataset.file.path, sha256: dataset.file.sha256 }] : []),
            ],
            bytes: (data.gb || 0) * 1e9,
            parent: r?.id || draft?.parent,
            parentCheckpoint: c?.id || draft?.parentCheckpoint,
            relation: data.relation || draft?.relation || (r ? 'recipe' : undefined),
            baseline: p.baseline,
            id: draft?.id,
          }
          if (data.seeds?.length) {
            const seeds = data.seeds.map(Number)
            if (
              seeds.some((n) => !Number.isSafeInteger(n)) ||
              new Set(seeds).size !== seeds.length ||
              seeds.length > 100
            )
              throw Error('Enter up to 100 distinct integer seeds')
            const added = []
            for (const seed of seeds) {
              try {
                const job = await act('queue.enqueue', {
                  ...d,
                  seed,
                  config: { ...d.config, ...(Object.hasOwn(d.config, 'seed') ? { seed } : {}) },
                })
                added.push(job.run)
              } catch (e) {
                throw Error(e.message + (added.length ? ' · Already queued ' + added.join(', ') : ''))
              }
            }
            go('Queue')
            return
          }
          const item = await act(
            {
              Queue: 'queue.enqueue',
              Launch: 'run.launch',
              Register: 'run.register',
              Approve: 'queue.approve',
              Propose: 'queue.propose',
            }[mode],
            d,
          )
          if (['Register', 'Launch'].includes(mode)) go('Run', item.id)
          else go('Queue')
        }}
      />
    </Modal>
  )
}
export function Compare() {
  const { p, param, plot, act, show, form } = useApp(),
    [base, baseline] = useState(param?.baseline || p.baseline || p.runs[0]?.id),
    [ids, select] = useState(Array.isArray(param) ? param : param?.runs || p.runs.map((r) => r.id)),
    [key, set] = useState(param?.key || p.metric),
    [window, limit] = useState(''),
    [threshold, target] = useState(''),
    [tab, change] = useState(param?.predictions ? 'Predictions' : 'Results'),
    [constraint, constrain] = useState(''),
    [ceiling, cap] = useState('')
  const m = metric(p, key)
  const runs = ids.map((id) => p.runs.find((r) => r.id === id)).filter(Boolean)
  const result = compare(
    p,
    runs.map((r) => r.id),
    base,
    key,
    +window,
  )
  const allowed = (id) => {
    if (!constraint || ceiling === '') return true
    const r = runs.find((r) => r.id === id)
    const measured = constraint === 'disk' ? (totals([r]) ?? NaN) / 1e9 : r[constraint]
    return finite(measured) && measured <= Number(ceiling)
  }
  const withinLimits = (x) =>
    allowed(x.id) &&
    (!threshold ||
      (finite(x.value) && (m.direction === 'min' ? x.value <= +threshold : x.value >= +threshold)))
  const top = result
    .filter((x) => x.comparable && withinLimits(x))
    .sort((a, b) => (a.value - b.value) * (m.direction === 'min' ? 1 : -1) || a.id.localeCompare(b.id))[0]
  const groups = tab === 'Repeated seeds' ? matchedSeeds(runs, m) : []
  return (
    <>
      <Title name="Compare runs" subtitle="Incompatible or unknown protocols are excluded from the ranking.">
        <Btn
          icon={GitCompare}
          disabled={!runs.some((r) => r.checkpoints.length)}
          onClick={() => show({ type: 'compareCheckpoints', runs: ids, metric: key })}
        >
          Compare checkpoints
        </Btn>
        <Btn icon={ChartSpline} tone="primary" onClick={() => plot({ runs: ids, metrics: [key] })}>
          Quick Plot
        </Btn>
      </Title>
      <Card className="stack">
        <div className="row wrap">
          <label>
            Baseline
            <Select options={opts(p.runs)} value={base} onChange={(e) => baseline(e.target.value)} />
          </label>
          <label>
            Metric
            <Select
              options={p.metrics.map((m) => [m.key, m.name])}
              value={key}
              onChange={(e) => set(e.target.value)}
            />
          </label>
          <label>
            Last N observations
            <input
              style={{ width: 134 }}
              type="number"
              min="1"
              placeholder="All"
              value={window}
              onChange={(e) => limit(e.target.value)}
            />
          </label>
          <label>
            Threshold
            <input
              type="number"
              style={{ width: 90 }}
              placeholder="Any"
              value={threshold}
              onChange={(e) => target(e.target.value)}
            />
          </label>
          <Btn
            onClick={() => act('project.update', { baseline: base, metric: key }, 'Project defaults saved')}
          >
            Set defaults
          </Btn>
        </div>
        <div className="row wrap">
          <Select
            aria-label="Saved rankings"
            value=""
            placeholder="Saved rankings"
            options={(p.comparisons || []).map((c) => [c.id, c.name])}
            onChange={(e) => {
              const c = p.comparisons?.find((t) => t.id === e.target.value)
              if (c) {
                baseline(c.baseline)
                set(c.key)
                limit(c.window)
                target(c.threshold)
                select(c.runs)
                constrain(c.constraint || '')
                cap(c.limit ?? '')
              }
            }}
          />
          <Select
            value={constraint}
            placeholder="No resource limit"
            options={[
              ['vram', 'VRAM (GiB)'],
              ['gpuHours', 'GPU hours'],
              ['duration', 'Duration (s)'],
              ['disk', 'Local disk (GB)'],
            ]}
            onChange={(e) => constrain(e.target.value)}
          />
          {constraint && (
            <input
              type="number"
              min="0"
              style={{ width: 135 }}
              aria-label="Maximum resource use"
              placeholder="Maximum"
              value={ceiling}
              onChange={(e) => cap(e.target.value)}
            />
          )}
          <Btn
            icon={Save}
            onClick={() =>
              form('Save ranking', [['name', 'Name', 'input', '', '', true]], (d) =>
                act(
                  'comparison.save',
                  { ...d, baseline: base, key, window, threshold, runs: ids, constraint, limit: ceiling },
                  'Ranking saved',
                ),
              )
            }
          >
            Save ranking
          </Btn>
          <small>
            Rank by {m.name} · {m.direction === 'max' ? 'highest' : 'lowest'} first · ties by run ID
          </small>
        </div>
        <div className="row wrap">
          {p.runs.map((r) => (
            <CheckBox key={r.id} checked={ids.includes(r.id)} change={() => select(toggle(ids, r.id))}>
              {r.id}
            </CheckBox>
          ))}
        </div>
      </Card>
      <Tabs values={['Results', 'Repeated seeds', 'Predictions', 'Trade-offs']} value={tab} set={change} />
      {tab === 'Results' && (
        <>
          <Card
            title={
              top ? 'Best comparable · ' + top.id + ' · ' + format(top.value, m) : 'No comparable result'
            }
            className="flush"
            actions={
              <Btn icon={Download} onClick={() => download('comparison.csv', csv(result), 'text/csv')}>
                CSV
              </Btn>
            }
          >
            <Table
              headers={['Run', m.name, 'Absolute change', 'Relative change', 'Eligibility']}
              rows={result.map((x) => [
                <RunLink id={x.id} />,
                <button
                  className="link"
                  onClick={() => plot({ runs: [...new Set([x.id, base])], metrics: [key] })}
                >
                  {format(x.value, m)}
                </button>,
                x.id === base ? 'Baseline' : x.change,
                x.id === base
                  ? '—'
                  : finite(x.relative)
                    ? (x.relative > 0 ? '+' : '') + x.relative.toFixed(2) + '%'
                    : '—',
                x.comparable ? (
                  <Status value="Comparable" />
                ) : (
                  <div className="description" style={{ color: '#ca7515' }}>
                    {x.warnings.join(' · ')}
                  </div>
                ),
              ])}
            />
          </Card>
          <Differences entries={runs.map((r) => ({ r }))} />
        </>
      )}
      {tab === 'Repeated seeds' && (
        <Card title="Matched configuration groups" className="flush">
          <Table
            headers={[
              'Runs',
              'Seed and result',
              'Valid / failed',
              'Mean',
              'Sample SD',
              '95% CI · Student t',
              'Checks',
              '',
            ]}
            rows={groups.map(({ group: repeats, included, summary: s, warnings }) => {
              return [
                <div className="row">
                  {repeats.map((r) => (
                    <RunLink key={r.id} id={r.id} />
                  ))}
                </div>,
                repeats
                  .map(
                    (r) =>
                      (r.seed ?? 'Missing') +
                      ' · ' +
                      format(score(r, m), m) +
                      (included.includes(r) ? '' : ' (excluded)'),
                  )
                  .join(', '),
                s.n + ' / ' + repeats.filter((r) => r.status === 'failed').length,
                format(s.mean, m),
                format(s.sd, m),
                s.ci != null ? '± ' + format(s.ci, m) : '—',
                warnings.join(' · ') || '—',
                <Btn
                  disabled={!s.n}
                  onClick={() => show({ type: 'note', group: { ids: repeats.map((r) => r.id), key } })}
                >
                  Link evidence
                </Btn>,
              ]
            })}
          />
        </Card>
      )}
      {tab === 'Predictions' && <PredictionDiff />}
      {tab === 'Trade-offs' && (
        <Tradeoffs
          runs={runs.filter((r, i) => withinLimits(result[i]))}
          m={m}
          baseline={base}
          window={+window}
        />
      )}
    </>
  )
}
function Tradeoffs({ runs, m, baseline, window }) {
  const { p } = useApp(),
    [second, set] = useState(''),
    options = p.metrics.filter((x) => x.key !== m.key),
    n = options.find((x) => x.key === second) || options[0]
  if (!n) return <Empty>Add a second metric to compare trade-offs.</Empty>
  const stats = metricFrontier(p, runs, baseline, m, n, window)
  return (
    <Card
      title="Pareto frontier"
      actions={
        <Select
          options={options.map((m) => [m.key, m.name])}
          value={n.key}
          onChange={(e) => set(e.target.value)}
        />
      }
    >
      <p className="muted small">
        A frontier run has no competitor that improves one objective without worsening the other. Ties are
        kept.
      </p>
      <Table
        headers={['Run', m.name + ' · ' + m.direction, n.name + ' · ' + n.direction, 'Position']}
        rows={stats.map((a) => [
          a.id,
          format(a.x, m),
          format(a.y, n),
          a.issues.length ? 'Excluded · ' + a.issues.join(' · ') : a.dominated ? 'Dominated' : 'Frontier',
        ])}
      />
    </Card>
  )
}
function PredictionDiff() {
  const { p, act, param } = useApp(),
    [a, setA] = useState(param?.predictions?.[0] || []),
    [b, setB] = useState(param?.predictions?.[1] || []),
    [chosen, choose] = useState([]),
    [state, filter] = useState(param?.predictions ? '' : 'Newly incorrect'),
    [cat, category] = useState(''),
    [page, turn] = useState(0)
  const load = async (e, set) => {
    const file = e.target.files[0]
    if (!file) return
    if (file.size > 50e6) throw Error('Choose a prediction file under 50 MB')
    const t = await file.text(),
      rows = t.trim().startsWith('[')
        ? JSON.parse(t)
        : t
            .trim()
            .split(/\r?\n/)
            .map((l) => JSON.parse(l))
    predictions(rows, [])
    set(rows)
    choose([])
    turn(0)
  }
  const results = predictions(a, b),
    counts = Object.groupBy(results, (x) => x.status)
  const regressions = counts['Newly incorrect'] || [],
    better = counts['Newly correct'] || [],
    matched = results.length - (counts.Unmatched || []).length
  const identity = (row) => JSON.stringify([row.version, row.id])
  const selected = regressions.filter((r) => chosen.includes(identity(r)))
  const shown = results.filter(
    (r) => (!state || r.status === state) && (!cat || String(r.slice || r.expected).includes(cat)),
  )
  return (
    <Card className="stack" title="Compare prediction files">
      <p>
        Choose JSON arrays or JSONL with id, version, expected, prediction and optional slice. Sample content
        stays in this view.
      </p>
      <div className="twoCol">
        <label>
          Baseline
          <input type="file" onChange={(e) => load(e, setA)} />
        </label>
        <label>
          Candidate
          <input type="file" onChange={(e) => load(e, setB)} />
        </label>
      </div>
      {matched > 0 && (
        <h3>
          {matched} matched · {(((better.length - regressions.length) * 100) / matched).toFixed(2)} percentage
          points
        </h3>
      )}
      <div className="row wrap">
        <Select
          placeholder="All cases"
          options={Object.entries(counts).map(([k, v]) => [k, k + ' (' + v.length + ')'])}
          value={state}
          onChange={(e) => {
            filter(e.target.value)
            turn(0)
          }}
        />
        <div className="grow">
          <input
            placeholder="Class or slice"
            value={cat}
            onChange={(e) => {
              category(e.target.value)
              turn(0)
            }}
          />
        </div>
        <Btn
          disabled={!regressions.length}
          onClick={() =>
            act(
              'project.update',
              {
                testSets: [
                  ...(p.testSets || []),
                  {
                    created: new Date().toISOString(),
                    samples: (chosen.length ? selected : regressions).map(({ id, version }) => ({
                      id,
                      version,
                    })),
                  },
                ],
              },
              'Pinned regression IDs in this project',
            )
          }
        >
          {chosen.length ? 'Pin selected · ' + chosen.length : 'Pin regressions'}
        </Btn>
      </div>
      <Table
        headers={['Select', 'ID', 'Version', 'Expected', 'Before', 'After', 'Result']}
        rows={shown.slice(page * 50, page * 50 + 50).map((r) => [
          r.status === 'Newly incorrect' ? (
            <CheckBox
              checked={chosen.includes(identity(r))}
              change={() => choose(toggle(chosen, identity(r)))}
            >
              Pin
            </CheckBox>
          ) : null,
          ...[r.id, r.version, r.expected, r.before, r.after, r.status].map((x) => String(x ?? '—')),
        ])}
      />
      <div className="row">
        <Btn disabled={!page} onClick={() => turn(page - 1)}>
          Previous
        </Btn>
        {page + 1}
        <Btn disabled={shown.length <= (page + 1) * 50} onClick={() => turn(page + 1)}>
          Next
        </Btn>
      </div>
      <details>
        <summary>Saved test sets · {p.testSets?.length || 0}</summary>
        <Json data={p.testSets} />
      </details>
    </Card>
  )
}
