import React, { useEffect, useState } from 'react'
import { api, Btn, Select, useApp } from './ui.jsx'

// A frozen figure belongs to its open view, never to the polling cache.
// A failed read must not substitute current observations for frozen evidence.
export function FigureLoad({ id, run, loaded }) {
  const { current } = useApp()
  const [error, fail] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      try {
        const result =
          id != null
            ? await api(current, 'plot.get', { id }, signal)
            : await api(current, 'plot.evidence', { run }, signal)
        if (signal.aborted) return
        if (id != null ? result?.id !== id || !Array.isArray(result.frozen) : !Array.isArray(result))
          throw Error('Incomplete saved figure data')
        loaded(result)
      } catch (e) {
        if (!signal.aborted) fail(e.message || 'Could not read saved figures')
      }
    }
    load()
    return () => controller.abort()
  }, [current, id, run, loaded, attempt])
  return error ? (
    <div className="row wrap">
      <span role="alert" className="warn">
        {error}
      </span>
      <Btn
        onClick={() => {
          fail('')
          retry((n) => n + 1)
        }}
      >
        Retry
      </Btn>
    </div>
  ) : (
    <span role="status" className="muted">
      {id != null ? 'Opening frozen figure…' : 'Finding figures…'}
    </span>
  )
}

export function EvidenceFigures({ run, value, onChange }) {
  const { p } = useApp()
  const [ids, set] = useState(null)
  if (!ids) return <FigureLoad run={run} loaded={set} />
  const hits = new Set(ids)
  const options = p.plots.filter((q) => hits.has(q.id)).map((q) => [q.id, q.name])
  return (
    <Select
      aria-label="Figure evidence"
      placeholder={options.length ? 'Choose figure' : 'No frozen figures for this run'}
      disabled={!options.length}
      options={options}
      value={value}
      onChange={onChange}
    />
  )
}
