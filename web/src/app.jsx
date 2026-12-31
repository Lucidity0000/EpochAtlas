import React, { useState, useEffect, useEffectEvent, useMemo, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import {
  LayoutDashboard,
  FlaskConical,
  ListTodo,
  Layers,
  LibraryBig,
  HardDrive,
  Cloud,
  Settings,
  PanelLeft,
  Search,
  ChevronRight,
  ChevronsUpDown,
  Bell,
  Moon,
  Sun,
  ArrowRight,
  FolderSearch,
  Plus,
  Star,
  Bot,
  ChartSpline,
  FolderOpen,
  NotebookText,
  Pencil,
  Trophy,
  Cpu,
  ScanLine,
  Pin,
  Monitor,
  Network,
  Folder,
  GitCompareArrows,
  Box,
  Lightbulb,
} from 'lucide-react'
import {
  AppContext,
  useApp,
  api,
  Btn,
  IconBtn,
  Card,
  Empty,
  Form,
  Modal,
  Status,
  Table,
  Title,
  RunLink,
  Json,
  ago,
  label,
} from './ui.jsx'
import {
  resultCheckpoint,
  projectBrief,
  metric,
  rank,
  format,
  duration,
  totals,
  bytes,
  score,
  finite,
} from '../../core/analytics.mjs'
import { OverviewPlot, QuickPlot, basePlot, colors } from './chart.jsx'
import { EvidenceLinks, UsageDetails } from './OverviewDetails.jsx'
import { Runs, RunDetail, Compare, Checkpoints, CheckpointView, RunForm } from './runs.jsx'
import { Library } from './Library.jsx'
import { Journal, SettingsPage, NoteForm } from './workspace.jsx'
import { Agents, Queue, ActivityView } from './Automation.jsx'
import { Lineage } from './Lineage.jsx'
import { Scan } from './Scan.jsx'
import { SearchView } from './Search.jsx'
import { CheckpointComparison } from './Comparison.jsx'
import { ManagerImport } from './ManagerImport.jsx'
import { Backups, Storage, ArchiveEstimate } from './Backups.jsx'
import { previewProject, restoreProject } from './project.mjs'
import './style.css'
const nav = [
  ['Workspace', ['Overview', LayoutDashboard], ['Research journal', NotebookText]],
  [
    'Experiments',
    ['Runs', FlaskConical],
    ['Compare', GitCompareArrows],
    ['Quick Plot', ChartSpline],
    ['Lineage', Network],
    ['Queue', ListTodo],
  ],
  [
    'Resources',
    ['Checkpoints', Layers],
    ['Library', LibraryBig],
    ['Disk map', HardDrive],
    ['Drive backups', Cloud],
  ],
  ['Tools', ['Agents', Bot], ['Settings', Settings]],
]
const pages = {
  Projects: Home,
  Overview,
  Run: RunDetail,
  Runs,
  Library,
  Compare,
  'Quick Plot': QuickPlot,
  Lineage,
  Checkpoints,
  'Research journal': Journal,
  Agents,
  Settings: SettingsPage,
  Queue,
  'Disk map': Storage,
  'Drive backups': Backups,
}
// Keep the interval and its cleanup independent of the render that started
// them. That render can still hold the previous view's entire history.
function watchCatalog(poll) {
  const interval = setInterval(poll, 4000)
  document.addEventListener('visibilitychange', poll)
  return () => {
    clearInterval(interval)
    document.removeEventListener('visibilitychange', poll)
  }
}
class ViewBoundary extends React.Component {
  static getDerivedStateFromError(error) {
    return { error }
  }
  render() {
    if (this.state?.error)
      return (
        <Card title="This view could not be displayed">
          <div className="stack">
            <p>{this.state.error.message}</p>
            <Btn onClick={() => this.props.go('Projects')}>Return to projects</Btn>
          </div>
        </Card>
      )
    return this.props.children
  }
}
function App({ prefs, location }) {
  const [projects, all] = useState([]),
    [current, setProject] = useState(prefs.current || 'transformer'),
    [snapshot, update] = useState(),
    [view, setView] = useState(prefs.view || (location.legacy ? 'Projects' : 'Overview')),
    [param, setParam] = useState(prefs.run),
    [visit, setVisit] = useState(0),
    [modal, show] = useState(),
    [alert, toast] = useState(''),
    [dark, mode] = useState(!!prefs.dark),
    [collapsed, collapse] = useState(false)
  const timeout = useRef(),
    recent = useRef(new Map(Object.entries(prefs.recent || {}))),
    loaded = useRef(),
    catalog = useRef(),
    displayedMinute = useRef(),
    refreshing = useRef(),
    currentRef = useRef(current)
  const p = snapshot?.project
  const detailRun = view === 'Run' ? param?.id || param : null
  const metadataOnly = view === 'Projects' || view === 'Queue'
  // Evidence pickers and comparisons can reference any run in the project.
  const crossRun =
    modal?.type === 'note' ||
    modal?.type === 'compareCheckpoints' ||
    (modal?.type === 'checkpoint' && modal.run !== detailRun)
  const onlyRun = !crossRun && typeof detailRun === 'string' && detailRun ? detailRun : null
  const selection = useRef()
  selection.current = { detailRun, metadataOnly, onlyRun }
  function message(text) {
    toast(text)
    clearTimeout(timeout.current)
    timeout.current = setTimeout(() => toast(''), 4500)
  }
  // Long-lived system samplers must not retain the project from their first render.
  const call = useMemo(() => api.bind(null, current), [current])
  async function loadProject(request) {
    const listing = await call(
      'list',
      { volumes: true, ifVersion: catalog.current?.version ?? null },
      request.signal,
    )
    if (currentRef.current !== current || request !== refreshing.current) return
    if (listing.items) catalog.current = listing
    const { items } = catalog.current
    // Keep heartbeat ages current even when the catalog is idle.
    const minute = Math.floor(Date.now() / 60000)
    const tick = displayedMinute.current !== minute
    displayedMinute.current = minute
    if (tick || listing.items) all(tick ? items.slice() : items)
    const revision = items.find((t) => t.id === current)?.revision
    const prior = loaded.current
    const { detailRun, metadataOnly, onlyRun } = selection.current
    if (
      prior &&
      prior.project.id === current &&
      prior.revision === revision &&
      prior.metadataOnly === metadataOnly &&
      prior.onlyRun === onlyRun &&
      prior.detailRun === detailRun
    )
      return
    const knownBlocks = !metadataOnly && prior?.project.id === current ? [...prior.cache.keys()] : []
    const response = await call(
      'get',
      { knownBlocks, deferFigures: true, deferSources: true, detailRun, metadataOnly, onlyRun },
      request.signal,
    )
    if (currentRef.current !== current || request !== refreshing.current) return
    const snapshot = restoreProject(response, prior)
    snapshot.detailRun = detailRun
    const { project: data, discovered } = snapshot
    for (const key of discovered)
      if (!data.metrics.some((m) => m.key === key))
        data.metrics.push({ ...metric(data, key), name: label(key), source: 'observed' })
    loaded.current = snapshot
    update(snapshot)
  }
  async function refresh() {
    if (currentRef.current !== current) return
    // Stop downloading a superseded read. Writes never share this signal.
    refreshing.current?.abort()
    const request = new AbortController()
    refreshing.current = request
    try {
      await loadProject(request)
    } catch (e) {
      if (!request.signal.aborted) throw e
    } finally {
      if (refreshing.current === request) refreshing.current = null
    }
  }
  async function act(action, args, text) {
    const result = await call(
      action,
      ['correct', 'plot.save'].includes(action) ? { ...args, compact: true } : args,
    )
    // A committed action must not look like a failed save if the following
    // read fails. Let the regular poll retry the read, never the write.
    try {
      await refresh()
      if (text) message(text)
    } catch {
      message('Action completed. Retrying the catalog refresh…')
    }
    return result
  }
  const go = (v, arg) => {
    show(null)
    setVisit((n) => n + 1)
    setView(v)
    setParam(arg)
    window.scrollTo(0, 0)
  }
  const select = (id, v, arg) => {
    if (currentRef.current !== id) {
      loaded.current = null
      update(null)
    }
    currentRef.current = id
    setProject(id)
    const prior = recent.current.get(id)
    go(v || prior?.view || 'Overview', v ? arg : prior?.run)
  }
  const poll = useEffectEvent(() => {
    // Don't supersede a large project load on every polling tick.
    if (!document.hidden && !refreshing.current) refresh().catch((e) => message(e.message))
  })
  useEffect(() => {
    update(previewProject(loaded.current, selection.current))
    refresh().catch(async (e) => {
      const list = await call('list')
      if (currentRef.current !== current) return
      if (list.length && !list.some((t) => t.id === current)) select(list[0].id)
      else message(e.message)
    })
    return watchCatalog(poll)
  }, [current, detailRun, metadataOnly, onlyRun])
  useEffect(() => {
    const reject = (e) => {
      e.preventDefault()
      message(e.reason?.message || String(e.reason))
    }
    const key = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault()
        if (document.querySelector('dialog[open]')) return
        show({ type: 'search' })
      }
    }
    window.addEventListener('keydown', key)
    window.addEventListener('unhandledrejection', reject)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('unhandledrejection', reject)
    }
  }, [])
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    const run = view === 'Run' ? param?.id || param : undefined
    if (view !== 'Projects') recent.current.set(current, { view, run })
    call('preferences', { view, current, dark, run }).catch(() => {})
  }, [view, current, dark, param])
  if (!p || p.id !== current) return <div className="empty">{alert || 'Opening local catalog…'}</div>
  const opening =
    (snapshot.metadataOnly && !metadataOnly) ||
    (snapshot.onlyRun && !metadataOnly && snapshot.onlyRun !== detailRun) ||
    (detailRun &&
      p.runs.some((r) => r.id === detailRun && (r.diagnosticsDeferred || r.manifest?.filesDeferred)))
  const loadingEvidence = crossRun && snapshot.onlyRun
  const Page = pages[view] || Overview
  const close = () => show(null)
  const form = (title, fields, save, submit, children) =>
    show({ type: 'form', title, fields, save, submit, children })
  const openCP = (run, id, metric) => show({ type: 'checkpoint', run, id, metric })
  const plot = (q = {}) => go('Quick Plot', { ...basePlot(p), ...q })
  const backup = (checkpoints, runs) =>
    view === 'Quick Plot' || ['checkpoint', 'compareCheckpoints'].includes(modal?.type)
      ? show({ type: 'archiveEstimate', checkpoints, runs })
      : go('Drive backups', { checkpoints, runs })
  const ctx = {
    p,
    location,
    projects,
    recent: recent.current,
    current,
    select,
    view,
    param,
    go,
    show,
    close,
    modal,
    form,
    call,
    act,
    refresh,
    message,
    plot,
    openCP,
    backup,
  }
  const counts = {
    Runs: p.runs.length,
    Queue: p.jobs.filter((j) => ['queued', 'starting', 'running'].includes(j.status)).length,
  }
  return (
    <AppContext.Provider value={ctx}>
      <div className={'shell ' + (collapsed ? 'collapsed' : '')}>
        <aside>
          <button className="brand" onClick={() => go('Projects')} title="All projects">
            <img src="/icon.svg" width="38" alt="" />
            <span>EpochAtlas</span>
          </button>
          <button
            className="switcher"
            onClick={() => show({ type: 'projects' })}
            title="Switch project"
            aria-label={'Switch project · ' + p.name}
          >
            <Folder size={17} />
            <b>{p.name}</b>
            <ChevronsUpDown size={15} />
          </button>
          <nav>
            {nav.map(([heading, ...items]) => (
              <div key={heading}>
                <small>{heading}</small>
                {items.map(([name, Icon]) => (
                  <button
                    key={name}
                    title={name}
                    onClick={() => go(name)}
                    aria-current={view === name || (view === 'Run' && name === 'Runs') ? 'page' : undefined}
                    className={view === name || (view === 'Run' && name === 'Runs') ? 'active' : ''}
                  >
                    <Icon size={18} />
                    <span>{name}</span>
                    {!!counts[name] && <em>{counts[name]}</em>}
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <button
            className="localCatalog"
            onClick={() => show({ type: 'activity' })}
            title="Local catalog activity"
          >
            <span className="dot" /> <span>Local catalog</span>
            <HardDrive size={16} />
          </button>
        </aside>
        <main>
          <header>
            <IconBtn title="Toggle sidebar" icon={PanelLeft} onClick={() => collapse(!collapsed)} />
            <span className="sep" />
            <button className="crumb" onClick={() => go('Projects')}>
              Projects
            </button>
            {view !== 'Projects' && (
              <>
                <ChevronRight size={14} />
                <button onClick={() => go('Overview')} className="crumb">
                  {p.name}
                </button>
                <ChevronRight size={14} />
                <b>{view === 'Run' ? param?.id || param : view}</b>
              </>
            )}
            <div className="grow" />
            <button
              className="search"
              aria-label="Search projects and evidence"
              aria-keyshortcuts="Control+k Meta+k"
              onClick={() => show({ type: 'search' })}
            >
              <Search size={16} />
              <span>Search catalog…</span>
              <kbd>Ctrl K</kbd>
            </button>
            <IconBtn
              title={dark ? 'Light theme' : 'Dark theme'}
              icon={dark ? Sun : Moon}
              onClick={() => mode(!dark)}
            />
            <span
              className={
                'alerts ' + (p.alerts?.length || p.runs.some((r) => r.status === 'failed') ? 'lit' : '')
              }
            >
              <IconBtn title="Activity and alerts" icon={Bell} onClick={() => show({ type: 'activity' })} />
            </span>
          </header>
          <div className="content stack">
            <ViewBoundary key={p.id + view + visit} go={go}>
              {opening ? <Empty>{alert || 'Opening measurements…'}</Empty> : <Page />}
            </ViewBoundary>
          </div>
        </main>
      </div>
      {modal?.type === 'form' && (
        <Modal title={modal.title} close={close}>
          <Form
            fields={modal.fields}
            submit={modal.submit}
            save={async (data) => {
              await modal.save(data)
              show((m) => (m === modal ? null : m))
            }}
          >
            {modal.children}
          </Form>
        </Modal>
      )}
      {modal?.type === 'projects' && (
        <Modal title="Open project" close={close}>
          <ProjectList />
          <Btn icon={Plus} onClick={() => newProject(ctx)}>
            New project
          </Btn>
        </Modal>
      )}
      {modal?.type === 'search' && <SearchView />}
      {modal?.type === 'managerImport' && <ManagerImport />}
      {loadingEvidence && (
        <Modal title="Opening evidence" close={close}>
          <Empty>{alert || 'Opening measurements…'}</Empty>
        </Modal>
      )}
      {!loadingEvidence && modal?.type === 'note' && <NoteForm />}
      {!opening && !loadingEvidence && modal?.type === 'checkpoint' && <CheckpointView />}
      {!loadingEvidence && modal?.type === 'compareCheckpoints' && <CheckpointComparison />}
      {modal?.type === 'archiveEstimate' && <ArchiveEstimate />}
      {modal?.type === 'newrun' && <RunForm />}
      {modal?.type === 'scan' && <Scan />}
      {modal?.type === 'activity' && <ActivityView />}
      {modal?.type === 'usage' && <UsageDetails />}
      {modal?.type === 'json' && (
        <Modal title={modal.title} close={close} wide>
          <Json data={modal.data} />
        </Modal>
      )}
      {alert && (
        <div
          role="status"
          popover="manual"
          ref={(el) => {
            if (el && !el.matches(':popover-open')) el.showPopover()
          }}
          className="toast"
          onClick={() => toast('')}
        >
          {alert}
        </div>
      )}
    </AppContext.Provider>
  )
}
function newProject(ctx, scan = false) {
  ctx.form(
    'New project',
    [
      ['name', 'Project name', 'input', '', 'e.g. Text classifier', true],
      ['objective', 'Objective', 'text'],
    ],
    async (d) => {
      const data = await ctx.call('create', d)
      ctx.select(data.id)
      if (scan) ctx.show({ type: 'scan' })
    },
    scan ? 'Create and scan' : 'Create project',
  )
}
function ProjectList() {
  const { projects, select, recent } = useApp()
  return projects.map((p) => (
    <button key={p.id} className="projectItem row" onClick={() => select(p.id)}>
      <FolderOpen size={20} />
      <b>{p.name}</b>
      {p.example && <span className="tag">Example</span>}
      <div className="grow" />
      <small>{recent.get(p.id)?.run || recent.get(p.id)?.view || p.count + ' runs'}</small>
      <ChevronRight size={16} />
    </button>
  ))
}
function Home() {
  const ctx = useApp(),
    { projects, call, select, show } = ctx
  return (
    <>
      <Title name="Projects" subtitle="Local catalog across this workstation">
        <Btn icon={FolderOpen} onClick={() => show({ type: 'projects' })}>
          Open project
        </Btn>
        <Btn icon={ScanLine} onClick={() => newProject(ctx, true)}>
          Scan existing folders
        </Btn>
        <Btn icon={Plus} tone="primary" onClick={() => newProject(ctx)}>
          New project
        </Btn>
      </Title>
      {ctx.location.legacy && (
        <Card title="ML Experiment Manager catalog found">
          <p>
            EpochAtlas opened a separate catalog. Preview the earlier projects to bring their runs and results
            here.
          </p>
          <Btn icon={FolderOpen} onClick={() => show({ type: 'managerImport' })}>
            Review earlier catalog
          </Btn>
        </Card>
      )}
      <Card title="Starred and recent" className="flush">
        <Table
          headers={[
            'Project',
            'Runs',
            'Running',
            'Local storage by location',
            'Total',
            'Warnings',
            'Last activity',
          ]}
          rows={projects
            .toSorted((a, b) => Number(!!b.starred) - Number(!!a.starred))
            .map((item) => [
              <button className="link" onClick={() => select(item.id)}>
                {item.starred ? '★ ' : ''}
                {item.name}
                {item.example ? ' · Example' : ''}
              </button>,
              <button className="link" onClick={() => select(item.id, 'Runs')}>
                {item.count}
              </button>,
              item.running ? (
                <button className="link" onClick={() => select(item.id, 'Runs', { status: 'running' })}>
                  {item.running}
                </button>
              ) : (
                0
              ),
              item.volumes?.length
                ? item.volumes.map((v) => (
                    <div key={v.name}>
                      {v.name} · {bytes(v.bytes)}
                    </div>
                  ))
                : item.locations.join(', ') || '—',
              <button className="link" onClick={() => select(item.id, 'Disk map')}>
                {bytes(item.bytes)}
              </button>,
              item.warnings ? (
                <button
                  className="link"
                  title="Failed and interrupted runs"
                  onClick={() => select(item.id, 'Runs', { warnings: true })}
                >
                  {item.warnings}
                </button>
              ) : (
                0
              ),
              ago(item.updated),
            ])}
        />
      </Card>
      <div className="row wrap">
        {!ctx.location.legacy && (
          <Btn icon={FolderOpen} onClick={() => show({ type: 'managerImport' })}>
            Import earlier catalog
          </Btn>
        )}
        <Btn icon={Box} onClick={async () => select((await call('create', { example: true })).id)}>
          Import example project
        </Btn>
      </div>
    </>
  )
}
const protectedWork = (item) => ['queued', 'running', 'starting', 'paused'].includes(item.status)
function Overview() {
  const ctx = useApp(),
    { p, go, show, act, select, call, plot, openCP } = ctx,
    m = metric(p)
  const ranked = rank(p),
    win = ranked[0],
    winner = p.runs.find((r) => r.id === win?.id),
    winningCP = winner && resultCheckpoint(winner, m, win.value)
  const gpu = p.runs.map((r) => r.gpuHours).filter(finite),
    fail = p.runs.filter((r) => r.status === 'failed').length,
    complete = p.runs.filter((r) => r.status === 'completed').length
  const brief = projectBrief(p)
  const locations = [...new Set(p.runs.map((r) => r.location).filter(Boolean))]
  const [plan, setPlan] = useState()
  useEffect(() => {
    // Cleanup protects active projects and requires a verified archive.
    // Avoid planning every checkpoint on each heartbeat during training.
    if (!p.drive || p.jobs.some(protectedWork) || p.runs.some(protectedWork)) {
      setPlan({ reclaimable: 0 })
      return
    }
    let active = true
    call('storage.plan', {})
      .then((data) => {
        if (active) setPlan({ reclaimable: data.reclaimable })
      })
      .catch(() => {
        if (active) setPlan(null)
      })
    return () => {
      active = false
    }
  }, [p])
  return (
    <>
      <Title
        name={
          <>
            {p.name}
            <button
              className={'star ' + (p.starred ? 'on' : '')}
              title={p.starred ? 'Unstar project' : 'Star project'}
              aria-pressed={!!p.starred}
              onClick={() => act('project.update', { starred: !p.starred })}
            >
              <Star size={19} fill={p.starred ? 'currentColor' : 'none'} />
            </button>
            {p.example && (
              <span className="exampleTag" title="Simulated runs, checkpoints and storage">
                Example
              </span>
            )}
          </>
        }
        subtitle={p.objective || 'Project overview'}
      >
        <Btn icon={FolderSearch} onClick={() => (p.example ? newProject(ctx, true) : show({ type: 'scan' }))}>
          Scan folders
        </Btn>
        <Btn icon={Plus} tone="primary" onClick={() => show({ type: 'newrun' })}>
          New run
        </Btn>
      </Title>
      {!p.runs.length ? (
        <Card title="Start recording experiments">
          <div className="stack">
            <p>Scan an existing training folder, launch a command, or try the example project.</p>
            <Json data={'mlm run --human --project ' + p.id + ' --experiment first-run -- python train.py'} />
            <Btn icon={Box} onClick={async () => select((await call('create', { example: true })).id)}>
              Import example
            </Btn>
          </div>
        </Card>
      ) : (
        <>
          <div className="stats">
            <Kpi
              icon={Trophy}
              tone="blue"
              title={'Best ' + (m.name === 'Validation accuracy' ? 'val. accuracy' : m.name.toLowerCase())}
              value={format(win?.value, m)}
              onClick={() =>
                go(
                  'Compare',
                  win && p.baseline && win.id !== p.baseline
                    ? { runs: [p.baseline, win.id], baseline: p.baseline, key: m.key }
                    : undefined,
                )
              }
            >
              {win ? (
                <>
                  <b className="blueText">
                    {win.id}
                    {winningCP?.epoch != null ? ' · E' + winningCP.epoch : ''}
                  </b>
                  <span>{win.id === p.baseline ? 'Baseline' : 'vs. ' + p.baseline}</span>
                  {win.id !== p.baseline && finite(win.delta) && (
                    <strong className="positive">
                      {win.delta === 0 ? '= ' : win.delta > 0 ? '↑ ' : '↓ '}
                      {Math.abs(+win.delta.toFixed(m.precision))}
                      {m.unit === '%' ? ' pp' : ''}
                    </strong>
                  )}
                </>
              ) : p.baseline ? (
                'No comparable result'
              ) : (
                'Choose baseline'
              )}
            </Kpi>
            <Kpi
              icon={FlaskConical}
              tone="purple"
              title="Total runs"
              value={p.runs.length}
              onClick={() => go('Runs')}
            >
              <i className="dot" />
              {complete} completed <i className="dot red" />
              {fail} failed
            </Kpi>
            <Kpi
              icon={Cpu}
              tone="teal"
              title="GPU time"
              value={gpu.length ? duration(gpu.reduce((a, b) => a + b, 0) * 3600) : '—'}
              onClick={() => show({ type: 'usage' })}
            >
              {gpu.length ? 'Across ' + gpu.length + ' runs' : 'Usage unavailable'}
            </Kpi>
            <Kpi
              icon={HardDrive}
              tone="amber"
              title="Storage used"
              value={bytes(totals(p.runs))}
              onClick={() => go('Disk map')}
            >
              {plan ? bytes(plan.reclaimable) + ' reclaimable' : locations.join(' · ') || 'Local files'}
            </Kpi>
          </div>
          <div className="feature">
            <OverviewPlot />
            <Card
              className="brief"
              title={
                <>
                  <NotebookText size={18} /> Research brief
                </>
              }
              actions={
                <IconBtn
                  icon={Pencil}
                  title="Edit brief"
                  onClick={() => show({ type: 'note', prior: brief, featured: true })}
                />
              }
            >
              <div className="meta row">
                <span className="author">
                  <Bot size={14} />
                  {brief?.author || 'Researcher'}
                </span>
                <span>·</span>
                {ago(brief?.created || p.updated)}
              </div>
              <p>{p.brief || 'Add a brief to record your latest finding.'}</p>
              <EvidenceLinks evidence={brief?.evidence} />
              <div className="next">
                <h3>
                  <Lightbulb size={16} /> Next experiment
                </h3>
                <p>{p.next || 'No experiment proposed yet.'}</p>
              </div>
              <button className="link row" onClick={() => go('Research journal', { note: brief?.id })}>
                Open journal <ArrowRight size={14} />
              </button>
            </Card>
          </div>
          <Card
            className="flush recentTable"
            title="Recent runs"
            actions={
              <button className="link row" onClick={() => go('Runs')}>
                View all runs <ArrowRight size={14} />
              </button>
            }
          >
            <Table
              headers={[
                'Run',
                'Experiment',
                m.name === 'Validation accuracy' ? 'Best val. accuracy' : m.name,
                'Duration',
                'Location',
                'Status',
              ]}
              rows={p.runs
                .toSorted((a, b) => String(b.created).localeCompare(a.created))
                .slice(0, 6)
                .map((r) => {
                  const value = score(r, m),
                    cp = resultCheckpoint(r, m, value)
                  return [
                    <RunLink id={r.id}>
                      <span className="row">
                        <i
                          className="seriesDot"
                          style={{ background: colors[p.runs.indexOf(r) % colors.length] }}
                        />
                        {r.id}
                      </span>
                    </RunLink>,
                    <button className="runName" onClick={() => go('Run', r.id)} title={r.brief}>
                      <span className="row">
                        {r.name || r.experiment}
                        {r.starred && <Star size={13} fill="#f7b43b" stroke="#e9a128" />}
                      </span>
                      {r.brief && <small>{r.brief}</small>}
                    </button>,
                    <button
                      className={'row resultLink ' + (winner === r ? 'best' : '')}
                      onClick={() => (cp ? openCP(r.id, cp.id, m.key) : go('Run', r.id))}
                      title={cp ? 'Open ' + cp.id : 'Open run metrics'}
                    >
                      <span>{format(value, m)}</span>
                      {cp?.epoch != null && <small>E{cp.epoch}</small>}
                      {winner === r && <Trophy size={14} />}
                    </button>,
                    duration(r.duration),
                    <span className="row location">
                      <Monitor size={14} />
                      {r.location || '—'}
                    </span>,
                    <Status value={r.status} />,
                  ]
                })}
            />
          </Card>
        </>
      )}
      {p.plots
        .filter((pl) => pl.pinned)
        .map((pl) => (
          <Btn icon={Pin} key={pl.id} onClick={() => plot(pl)}>
            {pl.name}
          </Btn>
        ))}
      {p.runs.some((r) => r.pendingBrief || ['interrupted', 'running', 'queued'].includes(r.status)) && (
        <Card title="Unfinished work" className="flush">
          <Table
            headers={['Run', 'State', 'Next action']}
            rows={p.runs
              .filter((r) => r.pendingBrief || ['interrupted', 'running', 'queued'].includes(r.status))
              .map((r) => [
                <RunLink id={r.id} />,
                <Status value={r.status} />,
                r.pendingBrief ? (
                  <button className="link" onClick={() => show({ type: 'note', subject: r.id })}>
                    Add brief
                  </button>
                ) : (
                  <button className="link" onClick={() => go('Queue')}>
                    Review job
                  </button>
                ),
              ])}
          />
        </Card>
      )}
      <div className="row spread muted small">
        <span>
          {p.example ? 'Example project · Simulated files and measurements' : 'Local project · ' + p.id}
        </span>
        <button className="link" onClick={() => show({ type: 'activity' })}>
          Recent changes and alerts
        </button>
      </div>
    </>
  )
}
function Kpi({ icon: Icon, tone, title, value, children, onClick }) {
  return (
    <button className="card kpi" onClick={onClick}>
      <div className="row">
        <span className={'glyph ' + tone}>
          <Icon size={18} />
        </span>
        <span className="kpiTitle">{title}</span>
      </div>
      <div className="num">{value}</div>
      <div className="muted row tiny">{children}</div>
    </button>
  )
}
const root = createRoot(document.getElementById('app'))
Promise.all([api(null, 'preferences'), api(null, 'catalog.location')])
  .then(([prefs, location]) => root.render(<App prefs={prefs} location={location} />))
  .catch((e) => root.render(<Empty>{e.message}</Empty>))
