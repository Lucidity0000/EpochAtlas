import React, { useState, useRef, useEffect } from 'react'
import { Plus, Lightbulb, Pencil, ArrowUpRight, History } from 'lucide-react'
import {
  useApp,
  Btn,
  Card,
  Empty,
  Form,
  Modal,
  RunLink,
  Select,
  Status,
  Table,
  Tabs,
  Title,
  date,
  label,
  opts,
} from './ui.jsx'
import {
  metric,
  format,
  score,
  calculate,
  files,
  trials,
  observationEvidence,
  projectBrief,
  evidenceCheckpoint,
} from '../../core/analytics.mjs'
import { EvidenceFigures } from './FigureLoad.jsx'
import { Roots } from './Scan.jsx'
import { BudgetSettings } from './Automation.jsx'
export function NoteForm() {
  const {
    p,
    modal: { prior, featured, subject, group },
    close,
    act,
  } = useApp()
  const [run, select] = useState(subject || prior?.subject || p.id),
    [evidence, set] = useState(
      prior?.evidence || (group ? [{ run_id: group.ids[0], kind: 'seeds', ...group }] : []),
    )
  const fields = [
    [
      'kind',
      'Entry type',
      ['finding', 'question', 'hypothesis', 'decision', 'failure', 'experiment', 'annotation', 'conclusion'],
      prior?.kind || (group ? 'conclusion' : undefined),
    ],
    ['text', 'Note', 'text', prior?.text || '', 'What did you learn?', true],
    [
      'verdict',
      'Verdict',
      [['', 'No verdict'], 'supported', 'contradicted', 'inconclusive', 'abandoned'],
      prior?.verdict,
    ],
    ['next', 'Next experiment', 'text', prior?.next || ''],
    [
      'private',
      'Keep this revision out of agent handoffs, shared reports and metadata sync',
      'check',
      prior?.private,
    ],
    ['featured', 'Show as project brief', 'check', !!featured || (!!prior && prior?.id === p.featured)],
  ]
  const add = () =>
    set([
      ...evidence,
      { run_id: p.runs.find((r) => r.id === run)?.id || p.runs[0].id, metric: p.metric, selection: 'best' },
    ])
  return (
    <Modal title={prior ? 'Revise entry' : 'New journal entry'} close={close} wide>
      <label>
        Subject
        <Select
          value={run}
          onChange={(e) => select(e.target.value)}
          options={[
            [p.id, 'Project'],
            ...opts(p.runs),
            ...p.notes.filter((n) => n.kind === 'question').map((n) => [n.id, n.text.slice(0, 60)]),
          ]}
        />
      </label>
      <div className="row spread">
        <b>Evidence</b>
        <Btn icon={Plus} disabled={!p.runs.length} onClick={add}>
          Link evidence
        </Btn>
      </div>
      {evidence.map((e, i) => {
        const r = p.runs.find((r) => r.id === e.run_id)
        const options = {
          checkpoint: r?.checkpoints.map((c) => [c.id, c.id]) || [],
          file: r ? files(r).map((f) => [f.id, f.name]) : [],
          evaluation: (p.evaluations || [])
            .filter((t) => t.run === r?.id && t.result)
            .map((t) => [t.id, t.name]),
        }
        const matches =
          e.epoch == null
            ? []
            : r?.points.flatMap((pt, index) =>
                !pt.stale && pt.epoch === e.epoch && Number.isFinite(pt.values[e.metric])
                  ? [{ pt, index }]
                  : [],
              ) || []
        const basic = { run_id: e.run_id, metric: e.metric, selection: e.selection, epoch: e.epoch }
        const replace = (d) => set(evidence.map((t, j) => (i === j ? d : t)))
        const change = (d) => set(evidence.map((t, j) => (j === i ? { ...e, ...d } : t)))
        return (
          <div key={i} className="row wrap">
            {e.kind === 'seeds' ? (
              <span>
                {e.ids?.join(', ')} · {e.key} · matched seeds
              </span>
            ) : (
              <>
                <Select
                  value={e.run_id}
                  options={opts(p.runs)}
                  onChange={(ev) => replace({ run_id: ev.target.value, metric: p.metric })}
                />
                <Select
                  value={e.kind || 'metric'}
                  options={['metric', 'config', 'log', 'file', 'checkpoint', 'figure', 'evaluation']}
                  onChange={(ev) =>
                    replace({
                      run_id: e.run_id,
                      kind: ev.target.value,
                      metric: ev.target.value === 'metric' ? p.metric : undefined,
                    })
                  }
                />
                {(!e.kind || e.kind === 'metric') && (
                  <>
                    <Select
                      value={e.metric || ''}
                      options={p.metrics.map((m) => [m.key, m.name])}
                      placeholder="Run only"
                      onChange={(ev) => replace({ run_id: e.run_id, metric: ev.target.value })}
                    />
                    <Select
                      value={e.selection || 'best'}
                      options={['best', 'last', 'mean', 'p95', 'min', 'max']}
                      onChange={(ev) => replace({ ...basic, selection: ev.target.value })}
                    />
                    <input
                      style={{ width: 128 }}
                      placeholder="Epoch #"
                      type="number"
                      value={e.epoch ?? ''}
                      onChange={(ev) =>
                        replace({ ...basic, epoch: ev.target.value === '' ? undefined : +ev.target.value })
                      }
                    />
                    {matches.length > 1 && (
                      <Select
                        aria-label="Observation"
                        placeholder="Observation"
                        value={
                          e.observation
                            ? (matches.find(({ pt }) => pt.id === e.observation)?.index ?? '')
                            : (e.observationIndex ?? '')
                        }
                        options={matches.map(({ pt, index }) => [
                          index,
                          '#' +
                            (index + 1) +
                            ' · ' +
                            (pt.step ?? pt.time ?? 'Epoch ' + pt.epoch) +
                            ' · ' +
                            pt.values[e.metric],
                        ])}
                        onChange={(ev) =>
                          replace(
                            ev.target.value === ''
                              ? basic
                              : {
                                  ...basic,
                                  ...observationEvidence(r, metric(p, e.metric), +ev.target.value),
                                },
                          )
                        }
                      />
                    )}
                  </>
                )}
                {e.kind === 'config' && (
                  <>
                    <Select
                      value={e.source || 'config'}
                      options={[
                        ['config', 'Declared'],
                        ['observed', 'Resolved'],
                      ]}
                      onChange={(ev) => change({ source: ev.target.value, field: '' })}
                    />
                    <Select
                      placeholder="Parameter"
                      options={Object.keys(r?.[e.source || 'config'] || {})}
                      value={e.field || ''}
                      onChange={(ev) => change({ field: ev.target.value })}
                    />
                  </>
                )}
                {e.kind === 'log' && (
                  <textarea
                    maxLength={2048}
                    value={e.excerpt || ''}
                    placeholder="Exact excerpt from Console"
                    onChange={(ev) => change({ excerpt: ev.target.value })}
                  />
                )}
                {e.kind === 'figure' && (
                  <EvidenceFigures
                    key={JSON.stringify([e.run_id, p.plots.length])}
                    run={e.run_id}
                    value={e.id || ''}
                    onChange={(ev) => change({ id: ev.target.value })}
                  />
                )}
                {options[e.kind] && (
                  <Select
                    placeholder={'Choose ' + e.kind}
                    value={e.id || ''}
                    options={options[e.kind]}
                    onChange={(ev) => change({ id: ev.target.value })}
                  />
                )}
              </>
            )}
            <button className="link" onClick={() => set(evidence.filter((_, j) => i !== j))}>
              Remove
            </button>
          </div>
        )
      })}
      <Form
        fields={fields}
        submit={prior ? 'Save revision' : 'Save note'}
        save={async (d) => {
          await act('note', { ...d, subject: run, evidence, supersedes: prior?.id })
          close()
        }}
      />
    </Modal>
  )
}
function Matrix() {
  const { p, show, go } = useApp(),
    params = [...new Set(p.runs.flatMap((r) => Object.keys(r.config || {})))]
  const [x, setX] = useState(params[0]),
    [y, setY] = useState(params[1]),
    m = metric(p)
  if (params.length < 2)
    return <Empty>Record at least two configuration parameters to compare combinations.</Empty>
  const values = (k) => [
    ...new Set(
      p.runs.map((r) => r.config?.[k]).filter((v) => ['number', 'boolean', 'string'].includes(typeof v)),
    ),
  ]
  return (
    <Card
      title="Combination matrix"
      actions={
        <>
          <Select options={params} value={x} onChange={(e) => setX(e.target.value)} />×
          <Select value={y} options={params} onChange={(e) => setY(e.target.value)} />
        </>
      }
    >
      <p className="muted">
        Select a measured cell to compare its runs. Select a gap to propose a variation.
      </p>
      <Table
        headers={[y + ' / ' + x, ...values(x).map(String)]}
        rows={values(y).map((b) => [
          String(b),
          ...values(x).map((a) => {
            const runs = p.runs.filter((r) => r.config?.[x] === a && r.config?.[y] === b)
            const queued = p.jobs.filter(
              (j) =>
                ['draft', 'approved', 'queued'].includes(j.status) &&
                j.config?.[x] === a &&
                j.config?.[y] === b &&
                !runs.some((r) => r.id === j.run),
            )
            if (!runs.length && queued.length)
              return (
                <button className="link" onClick={() => go('Queue')}>
                  {queued.map((t) => t.status).join(', ')}
                </button>
              )
            return runs.length ? (
              <button
                className="link"
                onClick={() =>
                  go(
                    'Compare',
                    runs.map((r) => r.id),
                  )
                }
              >
                {runs
                  .map((r) => {
                    const checks = trials(
                      r,
                      p.runs.find((t) => t.id === r.parent),
                    ).filter((t) => [x, y].includes(t.key))
                    const condition = ['untested', 'unverified', 'confounded'].find((status) =>
                      checks.some((t) => t.status === status),
                    )
                    return (
                      r.id +
                      ' · ' +
                      (r.status === 'completed'
                        ? [format(score(r, m), m), condition].filter(Boolean).join(' · ')
                        : r.status)
                    )
                  })
                  .join(', ')}
              </button>
            ) : (
              <Btn
                className="small"
                icon={Plus}
                onClick={() =>
                  show({
                    type: 'newrun',
                    r: p.runs.find((r) => r.id === p.baseline),
                    config: { ...p.runs.find((r) => r.id === p.baseline)?.config, [x]: a, [y]: b },
                  })
                }
              >
                Untested
              </Btn>
            )
          }),
        ])}
      />
    </Card>
  )
}
export function Journal() {
  const { p, show, plot, go, param } = useApp(),
    match = useRef(),
    [q, search] = useState(''),
    [tab, set] = useState('Journal')
  useEffect(() => {
    if (!match.current) return
    match.current.focus({ preventScroll: true })
    match.current.scrollIntoView({ block: 'center' })
  }, [param?.note])
  const notes = p.notes
    .filter(
      (n) =>
        JSON.stringify(n).toLowerCase().includes(q.toLowerCase()) &&
        (tab !== 'Questions' ||
          n.kind === 'question' ||
          p.notes.some((t) => t.kind === 'question' && t.id === n.subject)),
    )
    .toReversed()
  const brief = projectBrief(p)
  return (
    <>
      <Title
        name="Research journal"
        subtitle="Trace conclusions back to measurements and keep earlier revisions."
      >
        <Btn tone="primary" icon={Plus} onClick={() => show({ type: 'note' })}>
          New entry
        </Btn>
      </Title>
      <Tabs values={['Journal', 'Questions', 'Matrix', 'Figures', 'Run history']} value={tab} set={set} />
      {tab === 'Matrix' ? (
        <Matrix />
      ) : tab === 'Figures' ? (
        <Card title="Saved plots">
          <Table
            headers={['Plot', 'Created', 'Data', 'Series']}
            rows={p.plots.map((f) => [
              <button className="link" onClick={() => plot(f)}>
                {f.name}
              </button>,
              date(f.created),
              f.frozenDeferred || f.frozen ? 'Frozen' : 'Live',
              f.gallery?.kind || f.metrics.join(', '),
            ])}
          />
        </Card>
      ) : tab === 'Run history' ? (
        <Card title="Recorded attempts" className="flush">
          <Table
            headers={['Started', 'Run', 'Command', 'Outcome']}
            rows={p.runs
              .toSorted((a, b) => String(b.created).localeCompare(a.created))
              .map((r) => [
                date(r.created),
                <RunLink id={r.id} />,
                <code>{r.command || '—'}</code>,
                <Status value={r.status} />,
              ])}
          />
        </Card>
      ) : (
        <>
          <input value={q} placeholder="Search notes or evidence…" onChange={(e) => search(e.target.value)} />
          {!notes.length && <Empty>No matching journal entries.</Empty>}
          {notes.map((n) => (
            <Card
              key={n.id}
              {...(n.id === param?.note ? { ref: match, tabIndex: -1, className: 'hitTarget' } : {})}
              title={label(n.kind || 'Finding')}
              actions={
                <>
                  <span className="muted small">
                    {n.author} · {date(n.created)}
                  </span>
                  <Btn
                    icon={Pencil}
                    className="small"
                    onClick={() => show({ type: 'note', prior: n, featured: brief === n })}
                  >
                    Revise
                  </Btn>
                </>
              }
            >
              <div className="stack">
                <div className="row wrap">
                  {n.subject !== p.id &&
                    (p.runs.some((r) => r.id === n.subject) ? (
                      <RunLink id={n.subject} />
                    ) : (
                      <span className="tag">
                        {p.notes.find((q) => q.id === n.subject)?.text || n.subject}
                      </span>
                    ))}
                  {n.private && <span className="tag">Private</span>}
                  {n.verdict && <Status value={n.verdict} />}
                  {p.notes.some((t) => t.supersedes === n.id) && <span className="tag">Superseded</span>}
                  {n.supersedes && <span className="tag">Revision</span>}
                </div>
                <p style={{ whiteSpace: 'pre-wrap' }}>{n.text}</p>
                {n.method && <p>{n.method}</p>}
                <div className="row wrap">
                  {n.evidence?.map((e, i) => (
                    <button
                      className="ref"
                      key={i}
                      onClick={() => {
                        if (e.kind === 'figure') {
                          const q = p.plots.find((t) => t.id === e.id)
                          if (q) return plot(q)
                        }
                        if (e.kind === 'checkpoint')
                          return show({ type: 'checkpoint', run: e.run_id, id: e.id })
                        if (e.kind) return show({ type: 'json', title: label(e.kind) + ' evidence', data: e })
                        const run = p.runs.find((r) => r.id === e.run_id)
                        const cp = run && evidenceCheckpoint(p, run, e)
                        if (cp) return show({ type: 'checkpoint', run: run.id, id: cp.id, metric: e.metric })
                        if (e.metric)
                          return show({ type: 'json', title: 'Recorded metric evidence', data: e })
                        go('Run', e.run_id)
                      }}
                    >
                      {e.kind === 'seeds' && e.ids
                        ? e.ids.join(', ') + ' · mean ' + format(e.summary?.mean, metric(p, e.key)) + ' · '
                        : e.kind
                          ? [label(e.kind), e.field || e.name || e.id].filter(Boolean).join(' · ') + ' · '
                          : ''}
                      {e.run_id}
                      {e.epoch != null ? ' · Epoch ' + e.epoch : ''}
                      {e.metric
                        ? ' · ' +
                          metric(p, e.metric).name +
                          ' ' +
                          format(e.value, {
                            ...metric(p, e.metric),
                            unit: e.unit ?? metric(p, e.metric).unit,
                          })
                        : ''}
                      <ArrowUpRight size={12} />
                    </button>
                  ))}
                </div>
                {n.next && (
                  <div className="next">
                    <h3>
                      <Lightbulb size={15} /> Next experiment
                    </h3>
                    {n.next}
                  </div>
                )}
                {n.kind === 'question' && (
                  <Btn onClick={() => show({ type: 'note', subject: n.id })}>Add conclusion</Btn>
                )}
              </div>
            </Card>
          ))}
        </>
      )}
    </>
  )
}
export function SettingsPage() {
  const { p, act, form, show, location } = useApp()
  function editMetric(current = {}) {
    function preview(data, node) {
      const output = node.querySelector('output')
      try {
        const expr = data.get('formula')
        if (!expr) {
          output.textContent = ''
          return
        }
        const run = p.runs.find(
          (r) => (!data.get('group') || r.experiment === data.get('group')) && r.points.length,
        )
        if (!run) {
          output.textContent = 'No observations in this group'
          return
        }
        const samples = run.points.slice(0, 3).map((pt) => {
          const values =
            data.get('missing') === 'zero'
              ? Object.fromEntries(p.metrics.map((m) => [m.key, pt.values[m.key] ?? 0]))
              : pt.values
          return calculate(expr, values) ?? 'missing'
        })
        output.textContent = run.id + ' · first values ' + samples.join(', ')
      } catch (e) {
        output.textContent = e.message
      }
    }
    const fields = [
      [
        'key',
        'Stable key',
        current.key && current.source !== 'observed' ? 'fixed' : 'input',
        current.key,
        'val_accuracy',
        true,
      ],
      ['name', 'Display name', 'input', current.name, '', true],
      ['description', 'Description', 'text', current.description],
      ['unit', 'Unit', 'input', current.unit],
      ['precision', 'Decimal places', 'number', current.precision ?? 2],
      ['split', 'Split', 'input', current.split],
      ['numericType', 'Numeric type', ['float', 'integer'], current.numericType],
      [
        'group',
        'Experiment group',
        [['', 'All experiments'], ...new Set(p.runs.map((r) => r.experiment).filter(Boolean))],
        current.group,
        '',
        false,
        preview,
      ],
      [
        'missing',
        'Missing inputs',
        [
          ['propagate', 'Leave result missing'],
          ['zero', 'Substitute zero'],
        ],
        current.missing,
        '',
        false,
        preview,
      ],
      [
        'direction',
        'Preferred direction',
        [
          ['max', 'Higher'],
          ['min', 'Lower'],
        ],
        current.direction,
      ],
      ['aggregation', 'Aggregation', ['best', 'min', 'max', 'mean', 'last', 'p95'], current.aggregation],
      [
        'formula',
        'Optional formula · + − * / ( )',
        'input',
        current.formula,
        'val_accuracy - 10 * val_loss',
        false,
        preview,
      ],
    ]
    form(current.key ? 'Edit metric' : 'Create metric', fields, async (d) => {
      if (d.precision < 0 || d.precision > 10 || !Number.isInteger(d.precision))
        throw Error('Precision must be an integer from 0 to 10')
      await act('metric', d, 'Metric saved')
    })
  }
  return (
    <>
      <Title name="Settings" subtitle={p.name + ' · ' + p.id} />
      <Card
        title="Project"
        actions={
          <Btn
            icon={Pencil}
            onClick={() =>
              form(
                'Project details',
                [
                  ['name', 'Name', 'input', p.name, '', true],
                  ['objective', 'Objective', 'text', p.objective],
                  ['starred', 'Starred', 'check', !!p.starred],
                ],
                (d) => act('project.update', d),
              )
            }
          >
            Edit project
          </Btn>
        }
      >
        <div className="twoCol">
          <label>
            Preferred metric
            <Select
              value={p.metric}
              options={p.metrics.map((m) => [m.key, m.name])}
              onChange={(e) => act('project.update', { metric: e.target.value })}
            />
          </label>
          <label>
            Current baseline
            <Select
              placeholder="Choose a run"
              value={p.baseline || ''}
              options={opts(p.runs)}
              onChange={(e) => act('project.update', { baseline: e.target.value })}
            />
          </label>
        </div>
      </Card>
      <Card
        className="flush"
        title="Metric definitions"
        actions={
          <>
            <Btn
              icon={History}
              onClick={() =>
                show({ type: 'json', title: 'Previous definitions', data: p.metricHistory || [] })
              }
            >
              History
            </Btn>
            <Btn icon={Plus} onClick={() => editMetric()}>
              New metric
            </Btn>
          </>
        }
      >
        <Table
          headers={['Name', 'Key', 'Unit', 'Direction', 'Aggregation', 'Source', '']}
          rows={p.metrics.map((m) => [
            m.name,
            <code>{m.key}</code>,
            m.unit,
            m.direction,
            m.aggregation,
            m.source,
            <Btn className="small" onClick={() => editMetric(m)}>
              Edit
            </Btn>,
          ])}
        />
      </Card>
      <Roots />
      <BudgetSettings />
      <Card title="Catalog maintenance">
        <p style={{ overflowWrap: 'anywhere' }}>{location.filename}</p>
        <p className="muted">
          Check all projects or save a verified SQLite copy in the local backups folder. Model files and
          private evaluation inputs are stored separately.
        </p>
        <div className="row wrap">
          {[
            ['catalog.check', 'Check integrity'],
            ['catalog.backup', 'Back up catalog'],
          ].map(([action, title]) => (
            <Btn key={action} onClick={async () => show({ type: 'json', title, data: await act(action) })}>
              {title}
            </Btn>
          ))}
          <Btn onClick={() => show({ type: 'managerImport' })}>Import earlier catalog</Btn>
        </div>
      </Card>
    </>
  )
}
