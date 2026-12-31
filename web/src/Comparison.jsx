import React, { useState } from 'react'
import { ChartSpline, CloudUpload, Download, X } from 'lucide-react'
import {
  best,
  bytes,
  compareCheckpoints,
  csv,
  duration,
  finite,
  format,
  latest,
  metric,
  totals,
} from '../../core/analytics.mjs'
import {
  useApp,
  Btn,
  Card,
  IconBtn,
  Table,
  Empty,
  download,
  Modal,
  Select,
  Status,
  label,
  RunLink,
} from './ui.jsx'

export function Differences({ entries }) {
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
    ...new Set(entries.flatMap(({ r }) => Object.keys(r.config || {}).map((k) => 'config.' + k))),
  ]
  return (
    <Card title="Configuration, source and resource differences" className="flush">
      <Table
        headers={['Field', ...entries.map(({ r, c }) => (c ? c.id : <RunLink id={r.id} />))]}
        rows={fields.map((k) => {
          const values = entries.map(({ r, c }) =>
            k.startsWith('config.')
              ? r.config?.[k.slice(7)]
              : k === 'disk'
                ? bytes(totals([c ? { files: [], checkpoints: [c] } : r]))
                : k === 'duration'
                  ? duration(r.duration)
                  : r[k],
          )
          const changed = new Set(values.map((v) => JSON.stringify(v))).size > 1
          return [
            { gpuHours: 'GPU hours', vram: 'VRAM (GiB)', disk: 'Local disk' }[k] || label(k),
            ...values.map((v) => (
              <span className={changed ? 'ref' : ''}>
                {v == null ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v)}
              </span>
            )),
          ]
        })}
      />
    </Card>
  )
}
export function CheckpointComparison() {
  const { p, close, modal, plot, backup, openCP } = useApp()
  const [key, set] = useState(modal.metric || p.metric)
  const m = metric(p, key)
  const all = p.runs.flatMap((r) => r.checkpoints.map((c) => ({ r, c })))
  const [selection, select] = useState(() => {
    const requested = modal.checkpoints || []
    const fromRun = (r) => best(r, m) || latest(r)
    if (requested.length > 1) return requested
    if (!requested.length) {
      const eligible = p.runs.filter((r) => !modal.runs || modal.runs.includes(r.id))
      return eligible.map((r) => fromRun(r)?.id).filter(Boolean)
    }
    const owner = all.find(({ c }) => c.id === requested[0])?.r
    const base = p.runs.find((r) => r.id === p.baseline)
    const candidates = [
      base && fromRun(base),
      owner && best(owner, m),
      owner && latest(owner),
      ...(owner?.checkpoints || []),
    ]
    const reference = candidates.find((c) => c && c.id !== requested[0])
    return reference ? [reference.id, ...requested] : requested
  })
  const byID = new Map(all.map((entry) => [entry.c.id, entry]))
  const ids = selection.filter((id) => byID.has(id))
  const entries = ids.map((id) => byID.get(id))
  const runs = [...new Set(entries.map(({ r }) => r.id))]
  const [choice, choose] = useState(entries.find(({ r }) => r.id === p.baseline)?.c.id)
  const baseline = ids.includes(choice) ? choice : ids[0]
  const rows = ids.length ? compareCheckpoints(p, ids, baseline, key) : []
  const available = all.filter(({ c }) => !ids.includes(c.id))
  return (
    <Modal title="Compare checkpoints" close={close} wide>
      <div className="row wrap">
        <label>
          Baseline checkpoint
          <Select
            aria-label="Baseline checkpoint"
            value={baseline || ''}
            onChange={(e) => choose(e.target.value)}
            options={ids.map((id) => [id, id])}
          />
        </label>
        <label>
          Metric
          <Select
            aria-label="Checkpoint comparison metric"
            value={key}
            options={p.metrics.map((m) => [m.key, m.name])}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        {available.length > 0 && (
          <label>
            Add checkpoint
            <Select
              aria-label="Add checkpoint"
              value=""
              placeholder="Choose a checkpoint"
              options={available.map(({ r, c }) => [c.id, r.id + ' · ' + c.id])}
              onChange={(e) => {
                if (e.target.value) select([...ids, e.target.value])
              }}
            />
          </label>
        )}
      </div>
      {rows.length ? (
        <>
          <p className="muted small">
            Only exact observations count. Repeated measurements use the metric’s {m.aggregation || 'best'}{' '}
            aggregation.
          </p>
          <Table
            headers={['Checkpoint', m.name, 'Absolute change', 'Relative change', 'Eligibility', '']}
            rows={rows.map((row) => [
              <button className="link" onClick={() => openCP(row.run, row.id)}>
                {row.id}
              </button>,
              <span>
                {finite(row.value) ? format(row.value, m) : label(row.state)}
                {row.observations > 1 && ' · n=' + row.observations}
              </span>,
              row.id === baseline ? 'Baseline' : row.change,
              row.id === baseline || !finite(row.relative)
                ? '—'
                : (row.relative > 0 ? '+' : '') + row.relative.toFixed(2) + '%',
              row.comparable ? (
                <Status value="Comparable" />
              ) : (
                <div className="description">{row.warnings.join(' · ')}</div>
              ),
              <IconBtn
                icon={X}
                title={'Remove ' + row.id + ' from comparison'}
                disabled={ids.length === 1}
                onClick={() => select(ids.filter((id) => id !== row.id))}
              />,
            ])}
          />
          <div className="row end wrap">
            <Btn icon={Download} onClick={() => download('checkpoint-comparison.csv', csv(rows), 'text/csv')}>
              CSV
            </Btn>
            <Btn
              icon={ChartSpline}
              onClick={() => plot({ runs, metrics: [key], checkpoints: ids, kind: 'bar' })}
            >
              Quick Plot
            </Btn>
            <Btn icon={CloudUpload} onClick={() => backup(ids, runs)}>
              Backup preview
            </Btn>
          </div>
          <Differences entries={entries} />
          <small>
            Time and GPU usage belong to each run. Local disk covers only the selected checkpoint.
          </small>
        </>
      ) : (
        <Empty>Choose checkpoints to compare.</Empty>
      )}
    </Modal>
  )
}
