import React, { useEffect, useRef, useState } from 'react'
import {
  Search,
  Folder,
  FlaskConical,
  Layers,
  File,
  NotebookText,
  ChartSpline,
  Activity,
  CornerDownLeft,
} from 'lucide-react'
import { Modal, useApp, Empty } from './ui.jsx'
import './search.css'

const icons = {
  Project: Folder,
  Run: FlaskConical,
  Checkpoint: Layers,
  File,
  Journal: NotebookText,
  Plot: ChartSpline,
  Metric: Activity,
}
const empty = { items: [], counts: {}, total: 0 }

export function SearchView() {
  const { p, projects, close, select, show, call } = useApp()
  const [query, type] = useState(''),
    [kind, filter] = useState(''),
    [result, set] = useState(empty)
  const [active, highlight] = useState(0),
    [error, fail] = useState(''),
    [pending, wait] = useState(false)
  const input = useRef(),
    selected = useRef()
  const q = query.trim()
  const revisions = projects.map((p) => p.id + '@' + p.revision).join(',')
  useEffect(() => {
    input.current.focus()
  }, [])
  useEffect(() => {
    if (!q) return
    let live = true
    const timer = setTimeout(async () => {
      try {
        const data = await call('catalog.search', { query: q, kind })
        if (live) {
          set(data)
          fail('')
        }
      } catch (e) {
        if (live) fail(e.message)
      } finally {
        if (live) wait(false)
      }
    }, 140)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [q, kind, revisions])
  const recent = projects
    .slice(0, 5)
    .map((t) => ({ kind: 'Project', title: t.name, id: t.id, project: t.id, detail: t.count + ' runs' }))
  for (const r of p.runs.toSorted((a, b) => String(b.created).localeCompare(a.created)).slice(0, 3))
    recent.push({
      kind: 'Run',
      id: r.id,
      run: r.id,
      title: r.name || r.experiment,
      project: p.id,
      projectName: p.name,
      detail: r.status,
    })
  const items = q ? result.items : recent
  const index = Math.max(0, Math.min(active, items.length - 1))
  useEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest' })
  }, [index, q, kind, result])
  function open(hit) {
    if (!hit || pending) return
    const { project, id, run } = hit
    if (hit.kind === 'Run') return select(project, 'Run', run)
    if (hit.kind === 'Checkpoint') {
      select(project, 'Run', run)
      return show({ type: 'checkpoint', run, id })
    }
    if (hit.kind === 'File') return select(project, 'Run', { id: run, tab: 'Files', file: id })
    if (hit.kind === 'Journal') return select(project, 'Research journal', { note: id })
    if (hit.kind === 'Plot') return select(project, 'Quick Plot', { plotId: id })
    if (hit.kind === 'Metric') return select(project, 'Quick Plot', { metricKey: id })
    select(project, 'Overview')
  }
  function change(value, scope) {
    if (value.trim() !== q || scope !== kind) {
      highlight(0)
      fail('')
      set({ ...empty, counts: value.trim() === q ? result.counts : {} })
      wait(!!value.trim())
    }
    type(value)
    filter(scope)
    input.current.focus()
  }
  function navigate(e) {
    if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      close()
      return
    }
    if (e.nativeEvent.isComposing || pending || !items.length) return
    if (e.key === 'Enter') {
      e.preventDefault()
      open(items[index])
    }
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault()
      highlight((index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length)
    }
  }
  return (
    <Modal title="Search projects and evidence" close={close} className="searchDialog">
      <div className="row searchInput">
        <Search size={18} />
        <input
          ref={input}
          type="search"
          role="combobox"
          value={query}
          maxLength={256}
          autoComplete="off"
          aria-label="Search catalog"
          aria-expanded={true}
          aria-controls="catalogHits"
          aria-activedescendant={items.length ? 'hit-' + index : undefined}
          onKeyDown={navigate}
          onChange={(e) => change(e.target.value, e.target.value.trim() ? kind : '')}
          placeholder="Run ID, checkpoint, file, brief, metric or setting…"
        />
      </div>
      {q ? (
        <div className="row wrap scopes" aria-label="Filter results">
          {['', ...Object.keys(icons)]
            .filter((k) => !k || result.counts[k] || k === kind)
            .map((k) => (
              <button key={k} aria-pressed={k === kind} onClick={() => change(query, k)}>
                {k || 'All'}{' '}
                {k ? result.counts[k] || 0 : Object.values(result.counts).reduce((a, b) => a + b, 0)}
              </button>
            ))}
        </div>
      ) : (
        <b className="small">Recent projects and runs</b>
      )}
      <div
        className="catalogHits"
        role="listbox"
        aria-label="Search results"
        id="catalogHits"
        aria-busy={pending}
      >
        {items.map((hit, i) => {
          const Icon = icons[hit.kind]
          const label = hit.kind === 'Run' ? hit.id : hit.kind === 'Journal' ? hit.subject : undefined
          return (
            <button
              key={i}
              type="button"
              role="option"
              id={'hit-' + i}
              className="row"
              ref={i === index ? selected : undefined}
              aria-selected={i === index}
              tabIndex={-1}
              onClick={() => open(hit)}
            >
              <span className="glyph">
                <Icon size={17} />
              </span>
              <div className="grow">
                <div className="hitTitle">
                  {label && label !== hit.title && (
                    <>
                      <b>{label}</b> ·{' '}
                    </>
                  )}
                  {hit.title}
                </div>
                <div className="hitMeta muted small">
                  {[hit.projectName, hit.detail].filter(Boolean).join(' · ')}
                </div>
              </div>
              <small>{hit.kind}</small>
              {i === index && <CornerDownLeft size={14} />}
            </button>
          )
        })}
      </div>
      <div role="status" aria-live="polite" className="muted small">
        {error ||
          (pending ? (
            'Searching…'
          ) : !items.length ? (
            <Empty>No matches. Try another name or ID.</Empty>
          ) : (
            <div className="row spread wrap">
              <span>
                {q && result.total > items.length
                  ? 'Top ' + items.length + ' of ' + result.total + ' matches'
                  : '↑ ↓ Navigate · Enter to open'}
              </span>
              <span>Esc to close</span>
            </div>
          ))}
      </div>
    </Modal>
  )
}
