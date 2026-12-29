import React, { useState } from 'react'
import {
  Star,
  Search,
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
  Check,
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
import { Chart } from './chart.jsx'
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
  statistics,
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
  const { p, go, plot, show, act, form, openCP } = useApp()
  const [view, set] = useState({
      q: '',
      sort: 'created',
      asc: false,
      group: '',
      columns: ['metric', 'status', 'location', 'duration'],
      metric: p.metric,
    }),
    [selected, select] = useState([]),
    [expanded, expand] = useState([]),
    [panel, tune] = useState(false),
    [page, turn] = useState(0)
  const update = (d) => {
      turn(0)
      set({ ...view, ...d })
    },
    m = metric(p, view.metric)
  const value = (r, k) => (k === 'metric' ? score(r, m) : r[k])
  const columns = ['metric', ...filters, 'duration', 'gpuHours', 'vram', 'created', 'seed', 'tags']
  const runs = p.runs
    .filter(
      (r) =>
        (!view.star || r.starred) &&
        filters.every((k) => !view[k] || r[k] === view[k]) &&
        (!view.threshold ||
          (finite(score(r, m)) &&
            (m.direction === 'min' ? score(r, m) <= +view.threshold : score(r, m) >= +view.threshold))) &&
        JSON.stringify([
          r.name,
          r.brief,
          r.id,
          r.tags,
          r.experiment,
          r.config,
          p.notes.filter((n) => n.subject === r.id),
          r.checkpoints.map((c) => c.brief),
        ])
          .toLowerCase()
          .includes(view.q.toLowerCase()),
    )
    .sort(
      (a, b) =>
        (view.asc ? 1 : -1) *
        String(value(a, view.sort) ?? '').localeCompare(String(value(b, view.sort) ?? ''), undefined, {
          numeric: true,
        }),
    )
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
            checked={runs.length > 0 && runs.every((r) => selected.includes(r.id))}
            change={() => select(selected.length ? [] : runs.map((r) => r.id))}
          >
            Select all
          </CheckBox>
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
          <button onClick={() => update({ sort: k, asc: !view.asc })}>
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
                        checked={selected.includes(r.id)}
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
                        format(score(r, m), m)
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
                            ? format(exact(r, c, m.key), m)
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
function capabilities(r, c) {
  const missing =
    c?.files.some((f) => ['missing', 'offline', 'removed', 'denied'].includes(f.status)) ||
    c?.missing?.length ||
    c?.missingDependencies?.length
  const state = (v) =>
    !c
      ? 'Unknown'
      : missing || c.complete === false || v === false
        ? 'Blocked'
        : c.files.some((f) => f.status === 'drive')
          ? 'Restore required'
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
      'Verify weights, model definition, config, tokenizer and base dependencies.',
    ],
    [
      'Exact continuation',
      state(c?.resumable),
      'Confirm optimizer, scheduler, RNG and sampler state against the framework.',
    ],
    [
      'Retrain from scratch',
      needs.length ? 'Unknown' : 'Ready',
      needs.length ? 'Check ' + needs.join(', ') : 'Recipe present',
    ],
    [
      'Result reproduced',
      r.verification?.status || 'Unknown',
      r.verification?.description || 'Requires a separate measured rerun and a declared tolerance.',
    ],
  ]
}
function Checks({ r, c }) {
  return (
    <Table
      headers={['Capability', 'Evidence', 'Next check']}
      rows={capabilities(r, c).map(([t, status, s]) => [
        t,
        <Status value={status} />,
        <div style={{ whiteSpace: 'normal' }}>{s}</div>,
      ])}
    />
  )
}
function FileTable({ list }) {
  const { call } = useApp(),
    [preview, set] = useState(null)
  return (
    <>
      <Table
        headers={['File', 'Role', 'Size', 'State', 'Identity']}
        rows={list.map((f) => [
          <button
            className="link description"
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
          {!preview.media ? (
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
export function Checkpoints({ run }) {
  const { p, act, openCP, plot, backup } = useApp(),
    [key, set] = useState(p.metric),
    [selected, select] = useState([]),
    m = metric(p, key)
  const groups = (run ? [run] : p.runs).flatMap((r) => r.checkpoints.map((c) => ({ r, c })))
  const ids = [...new Set(groups.filter(({ c }) => selected.includes(c.id)).map(({ r }) => r.id))]
  const actions = (
    <>
      <Select
        value={key}
        onChange={(e) => set(e.target.value)}
        options={p.metrics.map((m) => [m.key, m.name])}
      />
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
              checked={!!selected.length && selected.length === groups.length}
              change={() => select(selected.length ? [] : groups.map(({ c }) => c.id))}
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
                        .filter(({ r, c }) =>
                          v === 'Best' ? best(r, m) === c : v === 'Latest' ? latest(r) === c : c.starred,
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
        <Table
          headers={['', 'Run', 'Checkpoint', m.name, 'Size', 'Storage', 'Training state', 'Markers']}
          rows={groups.map(({ r, c }) => [
            <CheckBox checked={selected.includes(c.id)} change={() => select(toggle(selected, c.id))} />,
            <RunLink id={r.id} />,
            <>
              <button className="link" title={c.id} onClick={() => openCP(r.id, c.id)}>
                {c.epoch != null ? 'Epoch ' + c.epoch : c.step != null ? 'Step ' + c.step : c.id}
              </button>
              {star(r, act, c)}
            </>,
            format(exact(r, c, key), m),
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
            [best(r, m) === c ? 'Best' : '', latest(r) === c ? 'Latest' : '', c.pinned ? 'Pinned' : '']
              .filter(Boolean)
              .join(' · '),
          ])}
        />
      </Card>
      {selected.length > 0 && (
        <Card className="flush" title="Selected observations">
          <Table
            headers={['Checkpoint', ...p.metrics.map((m) => m.name)]}
            rows={groups
              .filter(({ c }) => selected.includes(c.id))
              .map(({ c, r }) => [c.id, ...p.metrics.map((m) => format(exact(r, c, m.key), m))])}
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
    c = r.checkpoints.find((c) => c.id === modal.id)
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
        <Btn onClick={() => go('Compare', [...new Set([r.id, p.baseline].filter(Boolean))])}>Compare</Btn>
      </div>
      {c.brief && <p>{c.brief}</p>}
      <div className="row wrap">
        {p.metrics.map((m) => (
          <span className="tag" key={m.key}>
            {m.name} · {format(exact(r, c, m.key), m)}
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
                .filter((m) => exact(r, c, m.key) == null)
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
  const { p, param, show, act, form, plot, backup, go } = useApp(),
    r = p.runs.find((r) => r.id === param),
    [tab, set] = useState('Metrics'),
    [key, change] = useState(p.metric)
  if (!r) return <Empty>Run unavailable</Empty>
  const parent = p.runs.find((x) => x.id === r.parent),
    m = metric(p, key),
    growth = forecast(r)
  const q = { runs: [r.id], metrics: [key], x: r.points.some((pt) => pt.epoch != null) ? 'epoch' : 'step' }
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
                  (d) => act('run.metric', { run: r.id, ...d }),
                )
              }
            >
              Record observation
            </Btn>
            {!r.job && <Btn onClick={() => act('run.finalize', { run: r.id })}>Mark complete</Btn>}
            <Btn onClick={() => act(r.job ? 'run.cancel' : 'run.interrupt', { run: r.id })}>
              {r.job ? 'Cancel command' : 'Mark interrupted'}
            </Btn>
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
              rows={rowsFor(p, q)}
              onPoint={(d) => show({ type: 'json', title: 'Observation evidence', data: r.points[d.index] })}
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
                <Status value={t.status} />,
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
          <FileTable list={files(r)} />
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
            <Btn onClick={() => download('observations.json', JSON.stringify(r.points, null, 2))}>
              Export JSON
            </Btn>
          }
        >
          <Json
            data={{ dataset: r.dataset, split: r.split, protocol: r.evaluation, observations: r.points }}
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
    modal: { r, c, draft, config },
    act,
    go,
  } = useApp()
  const [mode, change] = useState(draft ? 'Approve' : config ? 'Propose' : 'Queue')
  const command = ['Queue', 'Launch', 'Approve'].includes(mode)
  const restore = c?.files.some((f) => f.status === 'drive')
  const fields = [
    ['experiment', 'Experiment', 'input', draft?.experiment || r?.experiment || '', '', true],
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
          ['cwd', 'Working directory', 'path', draft?.cwd || r?.root || '', null, true],
          [
            'command',
            'Command and arguments',
            'input',
            draft?.command || r?.command || '',
            'python train.py --output {output}',
            true,
          ],
          ['inputs', 'Required input paths', 'tags', draft?.inputs?.join(', '), 'Comma-separated'],
        ]
      : []),
    ['config', 'Declared configuration', 'json', draft?.config || config || r?.config || {}],
    ['seed', 'Seed', 'number', draft?.seed ?? r?.seed],
    ...['dataset', 'split', 'preprocessing', 'evaluation'].map((k) => [
      k,
      label(k),
      'input',
      draft?.[k] || r?.[k],
    ]),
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
      {!draft && <Tabs values={['Queue', 'Launch', 'Register', 'Propose']} value={mode} set={change} />}
      <p className="muted small">
        {
          {
            Queue: 'Freeze the selected source folder and inputs. Start separately from Queue.',
            Launch:
              'Launch your trusted command now in the selected folder. Use {output} for a fresh output path. Commands can change local files.',
            Register: 'Track an existing process using the SDK. No command will run.',
            Propose: 'Save a plan for review before execution.',
            Approve: 'Check the command, working folder and inputs before approving this snapshot.',
          }[mode]
        }
      </p>
      <Form
        key={mode}
        fields={fields}
        submit={mode === 'Launch' ? 'Launch command' : mode === 'Queue' ? 'Add to queue' : mode}
        save={async (data) => {
          const d = {
            ...data,
            bytes: (data.gb || 0) * 1e9,
            parent: r?.id || draft?.parent,
            parentCheckpoint: c?.id || draft?.parentCheckpoint,
            relation: data.relation || draft?.relation || (r ? 'recipe' : undefined),
            baseline: p.baseline,
            id: draft?.id,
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
  const { p, param, plot, act, show } = useApp(),
    [base, baseline] = useState(param?.baseline || p.baseline || p.runs[0]?.id),
    [ids, select] = useState(Array.isArray(param) ? param : param?.runs || p.runs.map((r) => r.id)),
    [key, set] = useState(p.metric),
    [window, limit] = useState(''),
    [threshold, target] = useState(''),
    [tab, change] = useState('Results')
  const m = metric(p, key)
  const runs = ids.map((id) => p.runs.find((r) => r.id === id)).filter(Boolean)
  const result = compare(
    p,
    runs.map((r) => r.id),
    base,
    key,
    +window,
  )
  const top = result
    .filter(
      (x) =>
        x.comparable &&
        (!threshold || (m.direction === 'min' ? x.value <= +threshold : x.value >= +threshold)),
    )
    .sort((a, b) => (a.value - b.value) * (m.direction === 'min' ? 1 : -1))[0]
  const fields = [
    'dataset',
    'split',
    'preprocessing',
    'evaluation',
    'environment',
    'hardware',
    'precision',
    'protocol',
    'revision',
    'seed',
    'host',
    'status',
    'duration',
    'gpuHours',
    'vram',
    'disk',
    ...new Set(runs.flatMap((r) => Object.keys(r.config || {}).map((k) => 'config.' + k))),
  ]
  const groups = Object.entries(
    Object.groupBy(runs, (r) =>
      JSON.stringify([
        r.dataset,
        r.split,
        r.preprocessing,
        r.evaluation,
        r.revision,
        Object.entries(r.config || {})
          .filter(([k]) => k !== 'seed')
          .sort(),
      ]),
    ),
  )
  return (
    <>
      <Title name="Compare runs" subtitle="Incompatible or unknown protocols are excluded from the ranking.">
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
          <Card title="Configuration, source and resource differences" className="flush">
            <Table
              headers={['Field', ...runs.map((r) => <RunLink id={r.id} />)]}
              rows={fields.map((k) => {
                const values = runs.map((r) =>
                  k.startsWith('config.')
                    ? r.config?.[k.slice(7)]
                    : k === 'disk'
                      ? bytes(totals([r]))
                      : k === 'duration'
                        ? duration(r.duration)
                        : r[k],
                )
                const changed = new Set(values.map((v) => JSON.stringify(v))).size > 1
                return [
                  label(k),
                  ...values.map((v) => (
                    <span className={changed ? 'ref' : ''}>
                      {v == null ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v)}
                    </span>
                  )),
                ]
              })}
            />
          </Card>
        </>
      )}
      {tab === 'Repeated seeds' && (
        <Card title="Matched configuration groups" className="flush">
          <Table
            headers={['Runs', 'Seeds', 'Valid / failed', 'Mean', 'Sample SD', 'Approx. 95% CI (normal)']}
            rows={groups.map(([, repeats]) => {
              const s = statistics(
                repeats.filter((r) => r.status === 'completed'),
                m,
              )
              return [
                <div className="row">
                  {repeats.map((r) => (
                    <RunLink key={r.id} id={r.id} />
                  ))}
                </div>,
                repeats.map((r) => r.seed ?? 'Missing').join(', '),
                s.n + ' / ' + repeats.filter((r) => r.status === 'failed').length,
                format(s.mean, m),
                format(s.sd, m),
                s.ci != null ? '± ' + format(s.ci, m) : '—',
              ]
            })}
          />
        </Card>
      )}
      {tab === 'Predictions' && <PredictionDiff />}
      {tab === 'Trade-offs' && <Tradeoffs runs={runs.filter((r, i) => result[i].comparable)} m={m} />}
    </>
  )
}
function Tradeoffs({ runs, m }) {
  const { p } = useApp(),
    [second, set] = useState(p.metrics.find((x) => x.key !== m.key)?.key || m.key),
    n = metric(p, second)
  const stats = runs
    .map((r) => ({ id: r.id, x: score(r, m), y: score(r, n) }))
    .filter((o) => finite(o.x) && finite(o.y))
  const prefer = (x, y, m) => (m.direction === 'min' ? y - x : x - y)
  return (
    <Card
      title="Pareto frontier"
      actions={
        <Select
          options={p.metrics.map((m) => [m.key, m.name])}
          value={second}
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
          stats.some(
            (b) => prefer(b.x, a.x, m) >= 0 && prefer(b.y, a.y, n) >= 0 && (b.x !== a.x || b.y !== a.y),
          )
            ? 'Dominated'
            : 'Frontier',
        ])}
      />
    </Card>
  )
}
function PredictionDiff() {
  const { p, act } = useApp(),
    [a, setA] = useState([]),
    [b, setB] = useState([]),
    [state, filter] = useState('Newly incorrect'),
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
    turn(0)
  }
  const results = predictions(a, b),
    counts = Object.groupBy(results, (x) => x.status)
  const regressions = counts['Newly incorrect'] || [],
    better = counts['Newly correct'] || [],
    matched = results.length - (counts.Unmatched || []).length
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
                    samples: regressions.map(({ id, version }) => ({ id, version })),
                  },
                ],
              },
              'Pinned regression IDs in this project',
            )
          }
        >
          Pin regressions
        </Btn>
      </div>
      <Table
        headers={['ID', 'Version', 'Expected', 'Before', 'After', 'Result']}
        rows={shown
          .slice(page * 50, page * 50 + 50)
          .map((r) =>
            [r.id, r.version, r.expected, r.before, r.after, r.status].map((x) => String(x ?? '—')),
          )}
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
