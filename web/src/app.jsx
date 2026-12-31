import React, { useState, useEffect, useRef } from 'react'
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
  ArrowUpRight,
  FolderSearch,
  Plus,
  Activity,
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
  best,
  latest,
  metric,
  rank,
  format,
  duration,
  totals,
  bytes,
  score,
  finite,
} from '../../core/analytics.mjs'
import { OverviewPlot, QuickPlot, basePlot } from './chart.jsx'
import { Runs, RunDetail, Compare, Checkpoints, CheckpointView, RunForm } from './runs.jsx'
import { Library } from './Library.jsx'
import { Journal, SettingsPage, NoteForm } from './workspace.jsx'
import { Agents, Queue, ActivityView } from './Automation.jsx'
import { Lineage } from './Lineage.jsx'
import { Scan } from './Scan.jsx'
import { ManagerImport } from './ManagerImport.jsx'
import { Backups, Storage } from './Backups.jsx'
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
    [p, update] = useState(),
    [view, setView] = useState(prefs.view || (location.legacy ? 'Projects' : 'Overview')),
    [param, setParam] = useState(prefs.run),
    [modal, show] = useState(),
    [alert, toast] = useState(''),
    [dark, mode] = useState(!!prefs.dark),
    [collapsed, collapse] = useState(false)
  const timeout = useRef(),
    lastRevision = useRef(),
    sequence = useRef(0),
    currentRef = useRef(current)
  function message(text) {
    toast(text)
    clearTimeout(timeout.current)
    timeout.current = setTimeout(() => toast(''), 4500)
  }
  const call = (action, args) => api(current, action, args)
  async function refresh() {
    if (currentRef.current !== current) return
    const request = ++sequence.current,
      items = await call('list')
    if (currentRef.current !== current || request !== sequence.current) return
    all(items)
    const revision = items.find((t) => t.id === current)?.revision
    if (revision && lastRevision.current === current + '@' + revision) return
    const data = await call('get')
    if (currentRef.current !== current || request !== sequence.current) return
    lastRevision.current = current + '@' + revision
    const discovered = new Set(data.runs.flatMap((r) => r.points.flatMap((pt) => Object.keys(pt.values))))
    for (const key of discovered)
      if (!data.metrics.some((m) => m.key === key))
        data.metrics.push({ ...metric(data, key), name: label(key), source: 'observed' })
    update(data)
  }
  async function act(action, args, text) {
    const result = await call(action, args)
    await refresh()
    if (text) message(text)
    return result
  }
  const go = (v, arg) => {
    show(null)
    setView(v)
    setParam(arg)
    window.scrollTo(0, 0)
  }
  const select = (id, v = 'Overview', arg) => {
    currentRef.current = id
    setProject(id)
    go(v, arg)
  }
  useEffect(() => {
    refresh().catch(async (e) => {
      const list = await call('list')
      if (list.length && !list.some((t) => t.id === current)) select(list[0].id)
      else message(e.message)
    })
    let interval = setInterval(() => {
      if (!document.hidden) refresh().catch((e) => message(e.message))
    }, 4000)
    return () => clearInterval(interval)
  }, [current])
  useEffect(() => {
    const reject = (e) => {
      e.preventDefault()
      message(e.reason?.message || String(e.reason))
    }
    const key = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault()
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
    call('preferences', { view, current, dark, run: view === 'Run' ? param : undefined }).catch(() => {})
  }, [view, current, dark, param])
  if (!p || p.id !== current) return <div className="empty">{alert || 'Opening local catalog…'}</div>
  const Page = pages[view] || Overview
  const close = () => show(null)
  const form = (title, fields, save, submit, children) =>
    show({ type: 'form', title, fields, save, submit, children })
  const openCP = (run, id) => show({ type: 'checkpoint', run, id })
  const plot = (q = {}) => go('Quick Plot', { ...basePlot(p), ...q })
  const backup = (checkpoints, runs) => go('Drive backups', { checkpoints, runs })
  const ctx = {
    p,
    location,
    projects,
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
    Queue: p.jobs.filter((j) => ['running', 'queued'].includes(j.status)).length,
  }
  return (
    <AppContext.Provider value={ctx}>
      <div className={'shell ' + (collapsed ? 'collapsed' : '')}>
        <aside>
          <button className="brand" onClick={() => go('Projects')} title="All projects">
            <img src="/icon.svg" width="38" alt="" />
            <span>EpochAtlas</span>
          </button>
          <button className="switcher" onClick={() => show({ type: 'projects' })} title="Switch project">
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
                <b>{view === 'Run' ? param : view}</b>
              </>
            )}
            <div className="grow" />
            <button className="search" onClick={() => show({ type: 'search' })}>
              <Search size={16} />
              <span>Search projects...</span>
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
            <ViewBoundary key={p.id + view + JSON.stringify(param)} go={go}>
              <Page />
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
      {modal?.type === 'note' && <NoteForm />}
      {modal?.type === 'checkpoint' && <CheckpointView />}
      {modal?.type === 'newrun' && <RunForm />}
      {modal?.type === 'scan' && <Scan />}
      {modal?.type === 'activity' && <ActivityView />}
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
  const { projects, select } = useApp()
  return projects.map((p) => (
    <button key={p.id} className="projectItem row" onClick={() => select(p.id)}>
      <FolderOpen size={20} />
      <b>{p.name}</b>
      {p.example && <span className="tag">Example</span>}
      <div className="grow" />
      {p.count} runs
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
          headers={['Project', 'Runs', 'Running', 'Locations', 'Storage', 'Warnings', 'Last activity']}
          rows={projects
            .toSorted((a, b) => Number(!!b.starred) - Number(!!a.starred))
            .map((item) => [
              <button className="link" onClick={() => select(item.id)}>
                {item.starred ? '★ ' : ''}
                {item.name}
                {item.example ? ' · Example' : ''}
              </button>,
              item.count,
              item.running,
              item.locations.join(', '),
              bytes(item.bytes),
              item.warnings,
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
function SearchView() {
  const { projects, close, select } = useApp(),
    [q, set] = useState(''),
    [items, results] = useState([])
  useEffect(() => {
    let live = true
    Promise.all(projects.map(async (p) => await api(p.id, 'search', { query: q }))).then(
      (data) => live && results(data),
    )
    return () => {
      live = false
    }
  }, [q, projects])
  return (
    <Modal title="Search projects and evidence" close={close}>
      <input
        autoFocus
        value={q}
        onChange={(e) => set(e.target.value)}
        placeholder="Find runs, projects, briefs, or settings…"
      />
      {items.map((p) => (
        <div key={p.id}>
          <button onClick={() => select(p.id)}>
            <b>{p.name}</b>
          </button>
          {p.attempts.slice(0, 40).map((r) => (
            <button key={r.id} className="projectItem" onClick={() => select(p.id, 'Run', r.id)}>
              <b>{r.id}</b> {r.name} · {r.brief}
            </button>
          ))}
          {q &&
            p.notes
              .filter((n) => n.text.toLowerCase().includes(q.toLowerCase()))
              .map((n) => (
                <button key={n.id} className="projectItem" onClick={() => select(p.id, 'Research journal')}>
                  {n.text}
                </button>
              ))}
        </div>
      ))}
    </Modal>
  )
}
function Overview() {
  const ctx = useApp(),
    { p, go, show, act, form, select, call, plot } = ctx,
    m = metric(p)
  const ranked = rank(p),
    win = ranked[0],
    winner = p.runs.find((r) => r.id === win?.id)
  const gpu = p.runs.map((r) => r.gpuHours).filter(finite),
    fail = p.runs.filter((r) => r.status === 'failed').length,
    complete = p.runs.filter((r) => r.status === 'completed').length
  const brief = p.notes.find((n) => n.id === p.featured) || p.notes.find((n) => n.text === p.brief)
  const locations = [...new Set(p.runs.map((r) => r.location).filter(Boolean))]
  const [plan, setPlan] = useState()
  useEffect(() => {
    call('storage.plan', {})
      .then(setPlan)
      .catch(() => {})
  }, [p.updated])
  return (
    <>
      <Title
        name={
          <>
            {p.name}
            <button
              className={'star ' + (p.starred ? 'on' : '')}
              title="Star project"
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
              onClick={() => go('Compare')}
            >
              {win && (
                <>
                  <b className="blueText">{win.id}</b>
                  <span>vs. {p.baseline}</span>
                  {finite(win.delta) && (
                    <strong className="positive">
                      {win.delta >= 0 ? '↑ ' : '↓ '}
                      {Math.abs(+win.delta.toFixed(m.precision))}
                      {m.unit === '%' ? ' pp' : ''}
                    </strong>
                  )}
                </>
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
              onClick={() => go('Queue')}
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
              <div className="row wrap">
                {[...new Set(brief?.evidence?.map((e) => e.run_id))].map((id) => (
                  <RunLink key={id} id={id}>
                    <span className="ref">
                      {id} <ArrowUpRight size={12} />
                    </span>
                  </RunLink>
                ))}
              </div>
              <div className="next">
                <h3>
                  <Lightbulb size={16} /> Next experiment
                </h3>
                <p>{p.next || 'No experiment proposed yet.'}</p>
              </div>
              <button className="link row" onClick={() => go('Research journal')}>
                Open journal <ArrowRight size={14} />
              </button>
            </Card>
          </div>
          <Card
            className="flush"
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
                .map((r) => [
                  <RunLink id={r.id} />,
                  <button className="runName" onClick={() => go('Run', r.id)} title={r.brief}>
                    {r.name || r.experiment}
                    {r.starred && <Star size={13} fill="#f7b43b" stroke="#e9a128" />}
                  </button>,
                  <span className={winner === r ? 'best' : ''}>
                    {format(score(r, m), m)}
                    {winner === r && <Trophy size={14} />}
                  </span>,
                  duration(r.duration),
                  <span className="row location">
                    <Monitor size={14} />
                    {r.location || '—'}
                  </span>,
                  <Status value={r.status} />,
                ])}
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
