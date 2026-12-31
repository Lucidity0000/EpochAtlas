import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ChevronRight,
  Check,
  FolderSearch,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import {
  Btn,
  Card,
  CheckBox,
  Empty,
  IconBtn,
  Modal,
  PathField,
  Select,
  Status,
  ago,
  toggle,
  useApp,
} from './ui.jsx'
import { bytes } from '../../core/analytics.mjs'
import './scan.css'

export function Roots() {
  const { p, act, show, message } = useApp()
  const [busy, setBusy] = useState(false)
  async function refresh() {
    setBusy(true)
    try {
      const result = await act('scan.reconcile')
      message(result.checked + ' files checked · ' + result.changed + ' status changes')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card
      title="Scan roots"
      actions={
        <div className="row wrap">
          {!!p.roots.length && (
            <Btn icon={RefreshCw} disabled={busy} onClick={refresh}>
              Refresh status
            </Btn>
          )}
          <Btn icon={Plus} onClick={() => show({ type: 'scan' })}>
            Add folder
          </Btn>
        </div>
      }
    >
      <p className="muted small">Watching updates imported runs every minute. New runs need your review.</p>
      {p.roots.length ? (
        p.roots.map((root) => (
          <div className="scan-item row wrap" key={root.path}>
            <div className="grow scan-path">
              <b>{root.path}</b>
              <div className="muted small">
                Last scan {ago(root.lastScan)} · Depth {root.depth}
                {root.exclusions?.length > 0 ? ' · Excluded ' + root.exclusions.join(', ') : ''}
              </div>
            </div>
            <Status value={root.status} />
            <CheckBox
              checked={!!root.watch}
              change={(e) => act('scan.watch', { root: root.path, watch: e.target.checked })}
            >
              Watch
            </CheckBox>
            <Btn icon={FolderSearch} onClick={() => show({ type: 'scan', root })}>
              Rescan
            </Btn>
          </div>
        ))
      ) : (
        <Empty>No folders indexed yet</Empty>
      )}
    </Card>
  )
}

function ColumnRules({ columns, setColumns, parsers, setParsers }) {
  function update(list, set, index, field, value) {
    set(list.map((r, i) => (index === i ? { ...r, [field]: value } : r)))
  }
  return (
    <details className="scan-details">
      <summary>Column mapping and custom files</summary>
      <div className="stack">
        <p className="muted small">
          Numeric columns are imported by name. Assign another name or map a column to epoch, step or time.
        </p>
        {columns.map((r, i) => (
          <div className="row" key={i}>
            <input
              value={r.name}
              aria-label="Source column"
              required
              placeholder="Source column"
              onChange={(e) => update(columns, setColumns, i, 'name', e.target.value)}
            />
            <ChevronRight size={18} />
            <input
              value={r.key}
              aria-label="Metric key"
              required
              placeholder="Metric key"
              onChange={(e) => update(columns, setColumns, i, 'key', e.target.value)}
            />
            <IconBtn
              title="Remove mapping"
              icon={X}
              onClick={() => setColumns(columns.filter((_, j) => i !== j))}
            />
          </div>
        ))}
        {parsers.map((r, i) => (
          <div className="row" key={i}>
            <input
              value={r.name}
              aria-label="Custom filename"
              required
              placeholder="Filename, e.g. results.table"
              onChange={(e) => update(parsers, setParsers, i, 'name', e.target.value)}
            />
            <Select
              aria-label="Parser"
              value={r.format}
              options={['csv', 'tsv', 'json', 'jsonl', 'yaml', 'log'].map((v) => [v, v.toUpperCase()])}
              onChange={(e) => update(parsers, setParsers, i, 'format', e.target.value)}
            />
            <IconBtn
              title="Remove parser"
              icon={X}
              onClick={() => setParsers(parsers.filter((_, j) => i !== j))}
            />
          </div>
        ))}
        <div className="row wrap">
          <Btn icon={Plus} onClick={() => setColumns([...columns, { name: '', key: '' }])}>
            Map column
          </Btn>
          <Btn icon={Plus} onClick={() => setParsers([...parsers, { name: '', format: 'csv' }])}>
            Set file format
          </Btn>
        </div>
      </div>
    </details>
  )
}

function ReviewRun({ run, selected, choose, edit, change, candidates }) {
  const { p } = useApp()
  const others = candidates.filter((id) => id !== run.id)
  const parents = [
    ...new Set([...p.runs.map((r) => r.id), ...others, run.parent].filter((id) => id && id !== run.id)),
  ]
  return (
    <div className="scan-item">
      <div className="row wrap">
        <CheckBox checked={selected} change={choose}>
          <b>{run.name}</b>
        </CheckBox>
        {run.existing && <span className="tag">Update</span>}
        <div className="grow" />
        <span className="muted small">{run.source}</span>
        <Status value={run.status} />
      </div>
      <div className="small muted scan-path">{run.root}</div>
      <div className="small">
        {run.checkpoints} checkpoints · {run.points} observations · {run.files} files · {bytes(run.bytes)}
      </div>
      {run.ambiguities.map((m, i) => (
        <div key={i} className="small scan-path scan-notice">
          {m}
        </div>
      ))}
      {!!run.formulaConflicts?.length && (
        <div className="small scan-path warn">
          Raw columns conflict with calculated metrics ({run.formulaConflicts.join(', ')}). Go back to Column
          mapping and assign new keys, or deselect this run.
        </div>
      )}
      {selected && (
        <details className="scan-details">
          <summary>Review associations</summary>
          <div className="stack">
            <div className="twoCol">
              <label>
                Run name
                <input value={edit.name ?? run.name} onChange={(e) => change('name', e.target.value)} />
              </label>
              <label>
                Parent
                <Select
                  value={edit.parent ?? run.parent ?? ''}
                  options={[['', 'No parent'], ...parents.map((id) => [id, id])]}
                  onChange={(e) => change('parent', e.target.value)}
                />
              </label>
            </div>
            <label>
              Brief
              <input
                value={edit.brief ?? run.brief ?? ''}
                onChange={(e) => change('brief', e.target.value)}
              />
            </label>
            {!run.existing && others.length > 0 && !edit.split?.length && (
              <label>
                Merge with
                <Select
                  value={edit.mergeInto || ''}
                  options={[['', 'Keep separate'], ...others.map((id) => [id, id])]}
                  onChange={(e) => change('mergeInto', e.target.value)}
                />
              </label>
            )}
            {!run.existing && !!run.checkpointInfo?.length && !edit.mergeInto && (
              <div>
                <b>Split into a separate run</b>
                <div className="row wrap">
                  {run.checkpointInfo.map((cp) => (
                    <CheckBox
                      key={cp.id}
                      checked={edit.split?.includes(cp.id) ?? false}
                      change={() => change('split', toggle(edit.split ?? [], cp.id))}
                    >
                      {cp.name || cp.id}
                      {cp.epoch != null ? ' · Epoch ' + cp.epoch : ''}
                      {cp.step != null ? ' · Step ' + cp.step : ''}
                      {cp.complete ? '' : ' · Incomplete'}
                    </CheckBox>
                  ))}
                </div>
              </div>
            )}
          </div>
        </details>
      )}
    </div>
  )
}

export function Scan() {
  const { p, modal, call, act, close, go } = useApp()
  const initial = modal.root ?? {}
  const [opts, options] = useState({
    root: initial.path,
    depth: initial.depth ?? 8,
    exclusions: initial.exclusions?.join(', '),
  })
  const [columns, setColumns] = useState(
    Object.entries(initial.mapping ?? {}).map(([name, key]) => ({ name, key })),
  )
  const [parsers, setParsers] = useState(initial.rules ?? [])
  const [watch, toggleWatch] = useState(!!initial.watch)
  const [formats, describe] = useState([])
  const [scan, setScan] = useState()
  const [pending, remember] = useState([])
  const [page, jump] = useState(0)
  const [filter, search] = useState('')
  const [selected, choose] = useState([])
  const [edits, setEdits] = useState({})
  const [busy, working] = useState(false)
  const [error, fail] = useState('')
  const active = useRef()
  useEffect(() => {
    call('scan.pending')
      .then(remember)
      .catch((e) => fail(e.message))
    call('scan.formats')
      .then(describe)
      .catch((e) => fail(e.message))
  }, [])
  useEffect(() => {
    if (!scan?.id || scan.state !== 'scanning') return
    let live = true,
      timer
    async function poll() {
      try {
        const current = await call('scan.status', { id: scan.id })
        if (!live) return
        setScan(current)
        if (current.state === 'ready') choose(current.runs.map((r) => r.id))
        if (current.state === 'scanning') timer = setTimeout(poll, 350)
      } catch (e) {
        if (live) fail(e.message)
      }
    }
    poll()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [scan?.id, scan?.state])
  async function resume(record) {
    fail('')
    active.current = record.id
    remember(pending.filter((item) => item.id !== record.id))
    options({ ...record.opts, root: record.root, exclusions: record.opts.exclusions?.join(', ') })
    toggleWatch(!!record.opts.watch)
    setParsers(record.opts.rules || [])
    setColumns(Object.entries(record.opts.mapping || {}).map(([name, key]) => ({ name, key })))
    setScan({ id: record.id, state: 'scanning' })
  }
  async function submit(e) {
    search('')
    jump(0)
    e.preventDefault()
    fail('')
    working(true)
    const input = Object.fromEntries(new FormData(e.target))
    options(input)
    try {
      const data = await call('scan.start', {
        ...input,
        watch,
        mapping: Object.fromEntries(columns.map((r) => [r.name, r.key])),
        rules: parsers,
      })
      active.current = data.id
      setScan({ ...data, state: 'scanning' })
    } catch (e) {
      fail(e.message)
    } finally {
      working(false)
    }
  }
  async function control(command) {
    fail('')
    try {
      const state = await call('scan.control', { id: active.current, command })
      if (command === 'cancel') {
        setScan(null)
        choose([])
        setEdits({})
        active.current = null
      } else setScan(state)
    } catch (e) {
      fail(e.message)
    }
  }
  async function save() {
    fail('')
    working(true)
    try {
      const changes = Object.fromEntries(Object.entries(edits).filter(([key]) => selected.includes(key)))
      await act(
        'scan.import',
        { id: scan.id, runs: selected, watch, edits: changes },
        'Folder indexed in ' + p.name,
      )
      active.current = null
      go('Runs')
    } catch (e) {
      fail(e.message)
    } finally {
      working(false)
    }
  }
  function dismiss() {
    if (busy) return
    if (active.current) call('scan.control', { id: active.current, command: 'cancel' }).catch(() => {})
    close()
  }
  const ready = scan?.state === 'ready'
  const visible = ready
    ? scan.runs.filter((r) =>
        [r.name, r.root, r.id, r.experiment, r.source].join(' ').toLowerCase().includes(filter.toLowerCase()),
      )
    : []
  const selectedIds = new Set(selected)
  const blocked = ready && scan.runs.some((r) => selectedIds.has(r.id) && r.formulaConflicts?.length)
  const running = scan?.state === 'scanning' || scan?.state === 'paused'
  const catalogEstimate = ready
    ? scan.runs.filter((r) => selectedIds.has(r.id)).reduce((v, r) => v + r.catalogBytes, 0)
    : 0
  const bytesSelected = ready
    ? scan.runs.filter((r) => selectedIds.has(r.id)).reduce((v, r) => v + r.bytes, 0)
    : 0
  return (
    <Modal title={ready ? 'Review import' : 'Scan existing folders'} close={dismiss} wide>
      {!scan ? (
        <form className="stack" onSubmit={submit}>
          <p className="muted">
            Index training files in place for <b>{p.name}</b>. You can review the results before adding them.
          </p>
          {!!pending.length && (
            <details className="scan-details">
              <summary>Resume an interrupted scan ({pending.length})</summary>
              {pending.map((record) => (
                <div className="row wrap scan-item" key={record.id}>
                  <span className="grow scan-path">
                    {record.root} · {ago(record.saved)}
                  </span>
                  <Btn onClick={() => resume(record)}>Resume</Btn>
                  <Btn
                    onClick={async () => {
                      await call('scan.discard', { id: record.id })
                      remember(pending.filter((r) => r.id !== record.id))
                    }}
                  >
                    Forget preview
                  </Btn>
                </div>
              ))}
            </details>
          )}
          <PathField initial={opts.root} label="Training folder" />
          <div className="scan-options">
            <label>
              Maximum depth
              <input type="number" name="depth" min="0" max="128" required defaultValue={opts.depth} />
            </label>
            <label>
              Exclude names or patterns
              <input
                name="exclusions"
                placeholder="e.g. scratch, *.tmp, private/**"
                defaultValue={opts.exclusions}
              />
            </label>
          </div>
          <CheckBox checked={watch} change={(e) => toggleWatch(e.target.checked)}>
            Watch imported runs for changes
          </CheckBox>
          <ColumnRules {...{ columns, setColumns, parsers, setParsers }} />
          <details className="scan-details">
            <summary>Supported formats</summary>
            {formats.map((f) => (
              <div className="scan-item small" key={f.name}>
                <b>{f.name}</b>
                <p className="muted">{f.reads}</p>
              </div>
            ))}
            <p className="muted small">
              Large CSV, JSON, JSONL, TensorBoard and MLflow logs are read incrementally. The scanner skips
              links and temporary files.
            </p>
          </details>
          <div className="row end">
            <Btn type="submit" disabled={busy} tone="primary" icon={Search}>
              Preview scan
            </Btn>
          </div>
        </form>
      ) : (
        <>
          <div className="muted small scan-path">{scan.root || opts.root}</div>
          {running && (
            <>
              <div className="row spread">
                <b>{scan.state === 'paused' ? 'Paused' : scan.phase || 'Scanning…'}</b>
                <span className="muted small">
                  {scan.visited || 0} entries · {bytes(scan.hashed || 0)} of {bytes(scan.bytes || 0)}
                </span>
              </div>
              <progress
                className="scan-progress"
                aria-label="Files checked"
                max={scan.bytes || 1}
                value={scan.bytes ? Math.min(scan.hashed, scan.bytes) : undefined}
              />
              <span className="small muted">
                {scan.processed || 0} of {scan.totalFiles ?? '—'} files ·{' '}
                {(scan.observations || 0).toLocaleString()} observations
              </span>
              <span className="muted small scan-path" aria-live="polite">
                {scan.current}
              </span>
            </>
          )}
          {scan.error && <p className="warn">{scan.error}</p>}
          {ready && (
            <>
              <div className="row spread wrap">
                <b>
                  {selected.length} of {scan.runs.length} runs selected
                </b>
                <button
                  className="link"
                  onClick={() =>
                    choose(selected.length === scan.runs.length ? [] : scan.runs.map((r) => r.id))
                  }
                >
                  {selected.length === scan.runs.length ? 'Clear selection' : 'Select all'}
                </button>
              </div>
              <p className="muted small">
                {bytes(bytesSelected)} referenced · About {bytes(catalogEstimate)} of catalog data · No model
                copies or uploads.
              </p>
              {blocked && (
                <p className="warn" role="alert">
                  Resolve calculated metric conflicts or deselect the affected runs to import.
                </p>
              )}
              {scan.runs.length > 25 && (
                <div className="row wrap">
                  <input
                    className="grow"
                    aria-label="Find detected runs"
                    value={filter}
                    onChange={(e) => {
                      jump(0)
                      search(e.target.value)
                    }}
                    placeholder="Search detected runs…"
                  />
                  <Btn disabled={!page} onClick={() => jump(page - 1)}>
                    Previous
                  </Btn>
                  <small>
                    {page + 1} / {Math.max(1, Math.ceil(visible.length / 25))}
                  </small>
                  <Btn disabled={(page + 1) * 25 >= visible.length} onClick={() => jump(page + 1)}>
                    Next
                  </Btn>
                </div>
              )}
              {!scan.runs.length ? (
                <Empty>No runs detected. Check the depth and excluded paths.</Empty>
              ) : (
                <div className="scan-list">
                  {visible.slice(page * 25, page * 25 + 25).map((run) => (
                    <ReviewRun
                      key={run.id}
                      run={run}
                      selected={selectedIds.has(run.id)}
                      choose={() => choose(toggle(selected, run.id))}
                      candidates={selected}
                      edit={edits[run.id] ?? {}}
                      change={(key, value) =>
                        setEdits({ ...edits, [run.id]: { ...edits[run.id], [key]: value } })
                      }
                    />
                  ))}
                </div>
              )}
              {!!scan.duplicates.length && (
                <details className="scan-details">
                  <summary>{scan.duplicates.length} duplicate content groups</summary>
                  {scan.duplicates.map((g) => (
                    <div key={g.sha256} className="scan-item">
                      <b>{bytes(g.size)} each</b>
                      {g.paths.map((f) => (
                        <div className="muted small scan-path" key={f}>
                          {f}
                        </div>
                      ))}
                    </div>
                  ))}
                </details>
              )}
              {!!scan.warnings.length && (
                <details className="scan-details">
                  <summary>{scan.warnings.length} scan warnings</summary>
                  {scan.warnings.map((w, i) => (
                    <p className="small scan-path" key={i}>
                      {w}
                    </p>
                  ))}
                </details>
              )}
            </>
          )}
          <div className="row spread wrap">
            <Btn icon={running ? X : ArrowLeft} disabled={busy} onClick={() => control('cancel')}>
              {running ? 'Cancel scan' : 'Back'}
            </Btn>
            {running && (
              <Btn
                icon={scan.state === 'paused' ? Play : Pause}
                onClick={() => control(scan.state === 'paused' ? 'resume' : 'pause')}
              >
                {scan.state === 'paused' ? 'Resume' : 'Pause'}
              </Btn>
            )}
            {ready && (
              <Btn icon={Check} disabled={busy || !selected.length || blocked} tone="primary" onClick={save}>
                {busy ? 'Checking files…' : 'Import selected runs'}
              </Btn>
            )}
          </div>
        </>
      )}
      {error && (
        <div className="warn" role="alert">
          {error}
        </div>
      )}
    </Modal>
  )
}
