import React, { useState } from 'react'
import { Btn, Card, Select, Table, useApp } from './ui.jsx'
import { bytes } from '../../core/analytics.mjs'

export function Artifact({ preview }) {
  return <Inspector key={preview.fileId} initial={preview} />
}
function Inspector({ initial }) {
  const { call } = useApp()
  const [data, set] = useState(initial),
    [busy, working] = useState(false),
    [error, fail] = useState('')
  const [history, back] = useState([]),
    [search, filter] = useState('')
  async function load(args, previous = history) {
    if (busy) return
    working(true)
    fail('')
    try {
      const response = await call('file.preview', { id: initial.fileId, ...args })
      set(response)
      back(previous)
    } catch (e) {
      fail(e.message)
    } finally {
      working(false)
    }
  }
  const jump = (offset) => load({ tensor: data.tensor, search: data.search, offset })
  const tensor = data.kind === 'tensor'
  return (
    <Card className="stack" title={data.name}>
      {error && (
        <div role="alert" className="warn">
          {error}
        </div>
      )}
      {tensor ? (
        <>
          <div className="row wrap">
            <label className="grow">
              Tensor
              <Select
                value={data.tensor}
                options={data.options.map((k) => [k, k])}
                onChange={(e) => load({ tensor: e.target.value, search: data.search })}
              />
            </label>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault()
                load({ search })
              }}
            >
              <label>
                Filter {data.tensorCount} tensors
                <input value={search} placeholder="Part of a name" onChange={(e) => filter(e.target.value)} />
              </label>
              <Btn type="submit" disabled={busy}>
                Find
              </Btn>
            </form>
          </div>
          {data.matches > 250 && (
            <small>Showing the first 250 matching names. Narrow the filter to see more.</small>
          )}
          <div className="row wrap">
            <span className="tag">{data.dtype}</span>
            <b>Shape [{data.shape.join(', ')}]</b>
            <span>{data.total.toLocaleString()} elements</span>
            <span>{bytes(data.bytes)}</span>
          </div>
          {data.supported ? (
            <>
              <Table
                headers={['Flat index', 'Coordinates', 'Value']}
                rows={data.samples.map((s) => [
                  s.index,
                  '[' + s.coordinates.join(', ') + ']',
                  String(s.value),
                ])}
              />
              <div className="row wrap spread">
                <Btn
                  disabled={busy || !data.offset}
                  onClick={() => jump(Math.max(0, data.offset - data.limit))}
                >
                  Previous
                </Btn>
                <form
                  className="row"
                  key={data.tensor + ':' + data.offset}
                  onSubmit={(e) => {
                    e.preventDefault()
                    jump(Number(new FormData(e.currentTarget).get('offset')))
                  }}
                >
                  <span className="small">Offset</span>
                  <input
                    type="number"
                    aria-label="Tensor offset"
                    style={{ maxWidth: 140 }}
                    name="offset"
                    defaultValue={data.offset}
                    min={0}
                    max={Math.max(0, data.total - 1)}
                    required
                  />
                  <Btn type="submit" disabled={busy}>
                    Go
                  </Btn>
                </form>
                <Btn
                  disabled={busy || data.offset + data.limit >= data.total}
                  onClick={() => jump(data.offset + data.limit)}
                >
                  Next
                </Btn>
              </div>
            </>
          ) : (
            <small>Metadata only. This data type has no supported scalar decoder.</small>
          )}
        </>
      ) : (
        <>
          {data.clipped && <small>Preview limited to 96 columns and 2,048 characters per cell.</small>}
          <Table headers={data.headers} rows={data.rows} />
          <div className="row spread">
            <Btn
              disabled={busy || !history.length}
              onClick={() => load({ offset: history.at(-1) }, history.slice(0, -1))}
            >
              Previous
            </Btn>
            <span className="muted small">
              Page {history.length + 1} · {data.rows.length} rows
            </span>
            <Btn
              disabled={busy || data.next == null}
              onClick={() => load({ offset: data.next }, [...history, data.offset])}
            >
              Next
            </Btn>
          </div>
        </>
      )}
    </Card>
  )
}
