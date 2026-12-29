import React, { useState } from 'react'
import { Plus, Lightbulb, Pencil, Save, ArrowUpRight, History } from 'lucide-react'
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
import { metric, format, score, calculate } from '../../core/analytics.mjs'
import { Roots } from './Scan.jsx'
import { BudgetSettings } from './Automation.jsx'
export function NoteForm() {
  const {
    p,
    modal: { prior, featured, subject },
    close,
    act,
  } = useApp()
  const [run, select] = useState(subject || prior?.subject || p.id),
    [evidence, set] = useState(prior?.evidence || [])
  const fields = [
    [
      'kind',
      'Entry type',
      ['finding', 'question', 'hypothesis', 'decision', 'failure', 'experiment', 'annotation', 'conclusion'],
      prior?.kind,
    ],
    ['text', 'Note', 'text', prior?.text || '', 'What did you learn?', true],
    [
      'verdict',
      'Verdict',
      [['', 'No verdict'], 'supported', 'contradicted', 'inconclusive', 'abandoned'],
      prior?.verdict,
    ],
    ['next', 'Next experiment', 'text', prior?.next || ''],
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
          Link measurement
        </Btn>
      </div>
      {evidence.map((e, i) => {
        const change = (d) => set(evidence.map((t, j) => (j === i ? { ...e, ...d } : t)))
        return (
          <div key={i} className="row wrap">
            <Select
              value={e.run_id}
              options={opts(p.runs)}
              onChange={(ev) => change({ run_id: ev.target.value })}
            />
            <Select
              value={e.metric}
              options={p.metrics.map((m) => [m.key, m.name])}
              placeholder="Run only"
              onChange={(ev) => change({ metric: ev.target.value })}
            />
            <input
              style={{ width: 128 }}
              placeholder="Best or epoch #"
              type="number"
              value={e.epoch ?? ''}
              onChange={(ev) => change({ epoch: ev.target.value === '' ? undefined : +ev.target.value })}
            />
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
                  .map((r) => r.id + ' · ' + (r.status === 'completed' ? format(score(r, m), m) : r.status))
                  .join(', ')}
              </button>
            ) : (
              <Btn
                className="small"
                icon={Plus}
                onClick={() =>
                  show({
                    type: 'newrun',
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
  const { p, show, plot, go } = useApp(),
    [q, search] = useState(''),
    [tab, set] = useState('Journal')
  const notes = p.notes
    .filter(
      (n) =>
        JSON.stringify(n).toLowerCase().includes(q.toLowerCase()) &&
        (tab !== 'Questions' ||
          n.kind === 'question' ||
          p.notes.some((t) => t.kind === 'question' && t.id === n.subject)),
    )
    .toReversed()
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
              f.frozen ? 'Frozen' : 'Live',
              f.metrics.join(', '),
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
              title={label(n.kind || 'Finding')}
              actions={
                <>
                  <span className="muted small">
                    {n.author} · {date(n.created)}
                  </span>
                  <Btn
                    icon={Pencil}
                    className="small"
                    onClick={() =>
                      show({ type: 'note', prior: n, featured: p.featured === n.id || n.text === p.brief })
                    }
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
                  {n.verdict && <Status value={n.verdict} />}
                  {p.notes.some((t) => t.supersedes === n.id) && <span className="tag">Superseded</span>}
                  {n.supersedes && <span className="tag">Revision</span>}
                </div>
                <p style={{ whiteSpace: 'pre-wrap' }}>{n.text}</p>
                {n.method && <p>{n.method}</p>}
                <div className="row wrap">
                  {n.evidence?.map((e, i) => (
                    <button className="ref" key={i} onClick={() => go('Run', e.run_id)}>
                      {e.run_id}
                      {e.epoch != null ? ' · Epoch ' + e.epoch : ''}
                      {e.metric
                        ? ' · ' + metric(p, e.metric).name + ' ' + format(e.value, metric(p, e.metric))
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
  const { p, act, form, show } = useApp()
  function editMetric(current = {}) {
    const fields = [
      ['key', 'Stable key', 'input', current.key, 'val_accuracy', true],
      ['name', 'Display name', 'input', current.name, '', true],
      ['description', 'Description', 'text', current.description],
      ['unit', 'Unit', 'input', current.unit],
      ['precision', 'Decimal places', 'number', current.precision ?? 2],
      ['split', 'Split', 'input', current.split],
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
      ['formula', 'Optional formula · + − * / ( )', 'input', current.formula, 'val_accuracy - 10 * val_loss'],
    ]
    form(current.key ? 'Edit metric' : 'Create metric', fields, async (d) => {
      if (d.precision < 0 || d.precision > 10 || !Number.isInteger(d.precision))
        throw Error('Precision must be an integer from 0 to 10')
      if (d.formula) {
        const example = p.runs.flatMap((r) => r.points).find((pt) => calculate(d.formula, pt.values) != null)
        if (!example && p.runs.length)
          throw Error('No observations can evaluate this formula. Check the keys.')
      }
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
    </>
  )
}
