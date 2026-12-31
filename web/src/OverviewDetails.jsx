import React from 'react'
import { ArrowUpRight, Activity } from 'lucide-react'
import { useApp, Modal, Table, Btn } from './ui.jsx'
import { duration, evidenceCheckpoint, finite, format, metric } from '../../core/analytics.mjs'

export function EvidenceLinks({ evidence = [] }) {
  const { p, go, openCP } = useApp()
  const links = new Map()
  for (const e of evidence) {
    const r = p.runs.find((run) => run.id === e.run_id)
    if (!r) continue
    const c = evidenceCheckpoint(p, r, e)
    const id = c?.id || r.id
    if (links.has(id)) continue
    const key = c?.epoch != null ? r.id + ' · E' + c.epoch : id
    const definition = e.metric && metric(p, e.metric)
    const title =
      definition && finite(e.value)
        ? definition.name + ' · ' + format(e.value, { ...definition, unit: e.unit ?? definition.unit })
        : id
    links.set(
      id,
      <button
        className="ref"
        title={title}
        key={id}
        onClick={() => (c ? openCP(r.id, c.id, e.metric) : go('Run', r.id))}
      >
        {key}
        <ArrowUpRight size={12} />
      </button>,
    )
  }
  return links.size ? <div className="row wrap evidenceLinks">{[...links.values()]}</div> : null
}

export function UsageDetails() {
  const { p, go, close } = useApp()
  const rows = p.runs.toSorted((a, b) => (b.gpuHours ?? -1) - (a.gpuHours ?? -1))
  const known = rows.filter((r) => finite(r.gpuHours))
  return (
    <Modal title="GPU time by run" wide close={close}>
      <div className="row wrap spread">
        <p>
          {known.length ? duration(3600 * known.reduce((n, r) => n + r.gpuHours, 0)) : 'Time unavailable'} ·{' '}
          {known.length} of {rows.length} runs with usage data
        </p>
        <Btn icon={Activity} onClick={() => go('Queue')}>
          System activity
        </Btn>
      </div>
      <Table
        headers={['Run', 'Location', 'Hardware', 'Elapsed', 'GPU time', 'Source']}
        rows={rows.map((r) => [
          <button className="link" onClick={() => go('Run', { id: r.id, tab: 'System' })}>
            {r.id}
          </button>,
          r.location,
          typeof r.hardware === 'string' ? r.hardware : r.hardware?.name,
          duration(r.duration),
          finite(r.gpuHours) ? duration(r.gpuHours * 3600) : '—',
          !finite(r.gpuHours)
            ? 'Unavailable'
            : r.gpuHoursMethod || (p.example ? 'Simulated' : 'Reported by run'),
        ])}
      />
      <small>
        Totals exclude missing measurements. Open a run to inspect its recorded system data.
      </small>
    </Modal>
  )
}
