import React, { useState } from 'react'
import { Plus, ClipboardCheck } from 'lucide-react'
import { useApp, Btn, Card, RunLink, Status, Table, Tabs, Title, Select, Json } from './ui.jsx'
import { canonical, format, bytes } from '../../core/analytics.mjs'

const initial = [
  { id: 'a', prompt: 1, expected: 3 },
  { id: 'b', prompt: -1, expected: -1 },
]
const evaluator = 'python evaluate.py --checkpoint {checkpoint} --prompts {prompts} --output {output}'
export function Library() {
  const { p, form, go, openCP, act, param, call, show } = useApp()
  const [tab, change] = useState(param?.tab || 'Models')
  const models = p.runs.flatMap((r) => r.checkpoints.map((c) => ({ c, r })))
  const [filter, set] = useState(''),
    [base, select] = useState('')
  const evaluations = p.evaluations || []
  const cpLink = (id) => {
    const m = models.find(({ c }) => c.id === id)
    return m ? (
      <button key={id} className="link" onClick={() => openCP(m.r.id, id)}>
        {id}
      </button>
    ) : (
      id
    )
  }
  async function prepare(checkpoint, prior) {
    const r = p.runs.find((r) => r.id === prior?.run)
    const prompts = prior ? await call('evaluation.inputs', { id: prior.id }) : initial
    const original = p.jobs.find((j) => j.id === prior?.job)
    const command = original?.command?.replaceAll(original.inputs[0]?.path, '{prompts}') || evaluator
    const eligible = models.filter(
      ({ c }) =>
        !c.files.some((f) => f.demo) &&
        c.complete !== false &&
        c.files.some((f) => f.role === 'weights' && f.status === 'local'),
    )
    if (!eligible.length) throw Error('Import or restore a local checkpoint with complete weights first.')
    if (checkpoint && !eligible.some((t) => t.c.id === checkpoint))
      throw Error('Restore this checkpoint locally before evaluating it.')
    form(
      'Queue a checkpoint evaluation',
      [
        ['checkpoint', 'Local weights', eligible.map(({ c, r }) => [c.id, r.id + ' · ' + c.id]), checkpoint],
        ['name', 'Evaluation name', 'input', prior?.name || 'Prompt test', '', true],
        ['dataset', 'Dataset and revision', 'input', r?.dataset, 'linear-v1', true],
        ['split', 'Split', 'input', r?.split || 'test', '', true],
        ['preprocessing', 'Preprocessing version', 'input', r?.preprocessing || 'none', '', true],
        [
          'procedure',
          'Scoring procedure and version',
          'input',
          prior?.procedure || 'exact-match-v1',
          '',
          true,
        ],
        ['prompts', 'Private prompts and expected answers', 'json', prompts],
        ['judge', 'Optional judge settings recorded with this run', 'json', prior?.judge || {}],
        ['cwd', 'Trusted evaluator folder', 'path', original?.cwd, '', true],
        ['command', 'Command', 'input', command, '', true],
        ['seed', 'Seed', 'number', r?.seed],
        ['gpuHours', 'GPU budget in hours', 'number', 0],
        ['gb', 'Expected output in GB', 'number', 0],
        ['repeatReason', 'Reason for replication', 'input'],
        ['confirm', 'I reviewed the command, inputs and evaluator access to private prompts', 'check'],
      ],
      async (data) => {
        await act('evaluation.enqueue', { ...data, bytes: data.gb * 1e9 }, 'Evaluation queued')
        go('Queue')
      },
      'Capture and queue',
      <p className="muted small">
        The evaluator receives IDs and prompts. Write one id and prediction per line in predictions.jsonl in
        the output folder. The example command works with the bundled SDK’s linear model. Start the job
        separately in Queue.
      </p>,
    )
  }
  const dataset = () =>
    form(
      'Register a dataset revision',
      [
        ['name', 'Dataset', 'input', '', '', true],
        ['version', 'Revision', 'input', '', '', true],
        ['split', 'Split', 'input'],
        ['preprocessing', 'Preprocessing', 'input'],
        ['path', 'Data or manifest file', 'file', '', '', true],
      ],
      (data) => act('dataset.add', data, 'Dataset fingerprint saved'),
      'Hash and save',
    )
  const environments = Object.groupBy(p.runs, (r) =>
    canonical([r.environment, r.hardware, r.precision, r.revision, r.host]),
  )
  return (
    <>
      <Title name="Library" subtitle="Model dependencies, dataset revisions and independent evaluations">
        {tab === 'Datasets' ? (
          <Btn icon={Plus} tone="primary" onClick={dataset}>
            Register revision
          </Btn>
        ) : (
          tab !== 'Environments' && (
            <Btn icon={ClipboardCheck} tone="primary" onClick={() => prepare(param?.checkpoint)}>
              Evaluate weights
            </Btn>
          )
        )}
      </Title>
      <Tabs values={['Models', 'Evaluations', 'Datasets', 'Environments']} value={tab} set={change} />
      {tab === 'Models' && (
        <Card
          title="Model inventory"
          className="flush"
          actions={
            <input
              style={{ width: 220 }}
              aria-label="Filter models"
              placeholder="Find a run or checkpoint"
              value={filter}
              onChange={(e) => set(e.target.value)}
            />
          }
        >
          <Table
            headers={['Checkpoint', 'Run', 'Weights', 'Depends on', 'Adapters and consumers', 'Tests', '']}
            rows={models
              .filter(({ c, r }) =>
                [r.id, r.name, c.id, c.family, r.experiment]
                  .join(' ')
                  .toLowerCase()
                  .includes(filter.toLowerCase()),
              )
              .map(({ c, r }) => {
                const tests = evaluations.filter((e) => e.checkpoint === c.id)
                return [
                  cpLink(c.id),
                  <RunLink id={r.id} />,
                  c.files
                    .filter((f) => f.role === 'weights')
                    .map((f) => f.name)
                    .join(', ') || 'Unknown',
                  <div className="stack">{c.dependencies?.map(cpLink)}</div>,
                  <div className="stack">
                    {models.filter((m) => m.c.dependencies?.includes(c.id)).map((m) => cpLink(m.c.id))}
                    {p.runs
                      .filter((t) => t.parentCheckpoint === c.id)
                      .map((t) => (
                        <RunLink key={t.id} id={t.id} />
                      ))}
                  </div>,
                  <button className="link" onClick={() => change('Evaluations')}>
                    {tests.length}
                  </button>,
                  <Btn
                    className="small"
                    disabled={
                      !c.files.some((f) => f.role === 'weights' && !f.demo && f.status === 'local') ||
                      c.complete === false
                    }
                    onClick={() => prepare(c.id)}
                  >
                    Evaluate
                  </Btn>,
                ]
              })}
          />
        </Card>
      )}
      {tab === 'Evaluations' && (
        <Card
          title="Checkpoint tests"
          className="flush"
          actions={
            <Select
              placeholder="Comparison baseline"
              options={evaluations.filter((e) => e.result).map((e) => [e.id, e.run + ' · ' + e.name])}
              value={base}
              onChange={(e) => select(e.target.value)}
            />
          }
        >
          <Table
            headers={['Run', 'Checkpoint', 'Protocol', 'Samples', 'Exact match', 'Status', '']}
            empty="No tests yet. Choose Evaluate weights to run a trusted evaluator on a local checkpoint."
            rows={evaluations.map((e) => {
              const job = p.jobs.find((j) => j.id === e.job)
              return [
                <RunLink id={e.run} />,
                cpLink(e.checkpoint),
                <button className="link" onClick={() => show({ type: 'json', title: e.name, data: e })}>
                  {e.name} · {e.version.slice(0, 8)}
                </button>,
                e.count,
                e.result ? format(e.result.score, { precision: 2, unit: '%' }) : '—',
                <Status value={job?.status || 'unknown'} />,
                <div className="row wrap">
                  {!e.result && job?.status === 'completed' && (
                    <Btn onClick={() => act('evaluation.collect', { id: e.id }, 'Scored and saved')}>
                      Collect results
                    </Btn>
                  )}
                  {!e.result && job?.status === 'queued' && <Btn onClick={() => go('Queue')}>Open queue</Btn>}
                  <Btn onClick={() => prepare(undefined, e)}>Reuse protocol</Btn>
                  {e.result && (
                    <Btn
                      onClick={async () => {
                        const selected = base || e.id
                        const [a, b] = await Promise.all(
                          [selected, e.id].map((id) => call('evaluation.results', { id })),
                        )
                        go('Compare', {
                          predictions: [a, b],
                          runs: [...new Set([evaluations.find((x) => x.id === selected).run, e.run])],
                          key: 'prompt_exact_match',
                          baseline: evaluations.find((x) => x.id === selected).run,
                        })
                      }}
                    >
                      {base && base !== e.id ? 'Compare' : 'Inspect'}
                    </Btn>
                  )}
                </div>,
              ]
            })}
          />
        </Card>
      )}
      {tab === 'Datasets' && (
        <>
          <Card title="Registered data" className="flush">
            <Table
              headers={['Dataset', 'Revision', 'Split', 'Preprocessing', 'File', 'SHA-256', '']}
              rows={(p.datasets || []).map((d) => [
                d.name,
                d.version,
                d.split,
                d.preprocessing,
                <span title={d.file.path}>
                  {d.file.name} · {bytes(d.file.size)}
                </span>,
                <button className="link" onClick={() => show({ type: 'json', title: d.name, data: d })}>
                  {d.file.sha256.slice(0, 12)}
                </button>,
                <div className="row">
                  <Btn onClick={() => act('dataset.check', { id: d.id }, 'File matches this revision')}>
                    Verify
                  </Btn>
                  <Btn onClick={() => show({ type: 'newrun', dataset: d })}>New run</Btn>
                </div>,
              ])}
            />
          </Card>
          <Card title="Recorded references" className="flush">
            <Table
              headers={['Dataset', 'Split', 'Preprocessing', 'Scorer', 'Run']}
              rows={p.runs.map((r) => [
                r.dataset || 'Unknown',
                r.split,
                r.preprocessing,
                r.evaluation,
                <RunLink id={r.id} />,
              ])}
            />
          </Card>
        </>
      )}
      {tab === 'Environments' && (
        <Card title="Recorded environments" className="flush">
          <Table
            headers={['Host', 'Environment', 'Device', 'Precision', 'Source revision', 'Runs']}
            rows={Object.values(environments).map((group) => {
              const r = group[0]
              return [
                r.host || r.location || 'Unknown',
                typeof r.environment === 'object' ? (
                  <Json data={r.environment} />
                ) : (
                  r.environment || 'Unknown'
                ),
                typeof r.hardware === 'object' ? <Json data={r.hardware} /> : r.hardware,
                r.precision,
                r.revision,
                <div className="row wrap">
                  {group.map((t) => (
                    <RunLink key={t.id} id={t.id} />
                  ))}
                </div>,
              ]
            })}
          />
        </Card>
      )}
    </>
  )
}
