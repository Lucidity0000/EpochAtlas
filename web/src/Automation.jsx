import React, { useEffect, useState } from 'react'
import {
  Activity,
  ArrowUpRight,
  Bot,
  Cpu,
  Filter,
  HardDrive,
  History,
  MemoryStick,
  Monitor,
  NotebookText,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Terminal,
} from 'lucide-react'
import {
  useApp,
  Btn,
  Card,
  CheckBox,
  CopyButton,
  Empty,
  Json,
  Modal,
  RunLink,
  Select,
  Status,
  Table,
  Tabs,
  Title,
  ago,
  date,
  label,
} from './ui.jsx'
import { bytes, duration, pct, finite } from '../../core/analytics.mjs'
import './automation.css'

const active = ['queued', 'paused', 'running', 'starting']
const gb = (amount) => (finite(amount) ? amount / 1e9 : '')
const hours = (amount) => (finite(amount) ? amount + ' h' : '—')

function Machine() {
  const { call } = useApp(),
    [stats, set] = useState({}),
    [error, failed] = useState('')
  useEffect(() => {
    let current = true,
      timer
    async function sample() {
      try {
        const result = await call('run.system')
        if (current) {
          set(result)
          failed('')
        }
      } catch (e) {
        if (current) failed(e.message)
      } finally {
        if (current) timer = setTimeout(sample, 4000)
      }
    }
    sample()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [])
  const gpu = stats.gpus?.[0]
  const cards = [
    [Cpu, 'blue', 'Processor', pct(stats.cpu, 0), stats.host || 'Sampling host', stats.cpu],
    [MemoryStick, 'purple', 'Memory', pct(stats.ram, 0), bytes(stats.freeRam) + ' free', stats.ram],
    [
      Monitor,
      'teal',
      'GPU utilization',
      pct(gpu?.utilization, 0),
      gpu?.name || 'No GPU data',
      gpu?.utilization,
    ],
    [
      HardDrive,
      'amber',
      'Output disk',
      bytes(stats.freeBytes),
      bytes(stats.totalBytes) + ' total',
      (100 * stats.freeBytes) / stats.totalBytes,
    ],
  ]
  return (
    <>
      {error && <div className="warn">{error}</div>}
      <div className="stats">
        {cards.map(([Icon, color, title, value, detail, percent]) => (
          <section className="card kpi" key={title}>
            <div className="row">
              <span className={'glyph ' + color}>
                <Icon size={17} />
              </span>
              <span className="kpiTitle">{title}</span>
            </div>
            <div className="num">{value}</div>
            <div className="tiny muted">{detail}</div>
            <div className="machineBar">
              <i style={{ width: finite(percent) ? Math.max(0, Math.min(100, percent)) + '%' : '0' }} />
            </div>
          </section>
        ))}
      </div>
      {!!stats.gpus?.length && (
        <Card
          className="flush"
          title="GPU activity"
          actions={<span className="small muted">Local NVIDIA devices · {date(stats.time)}</span>}
        >
          <Table
            headers={['Device', 'Utilization', 'VRAM used', 'Capacity', 'Driver', 'Consumers']}
            rows={stats.gpus.map((g) => [
              <span title={g.uuid}>{g.name}</span>,
              pct(g.utilization, 0),
              bytes(g.used * 1048576),
              bytes(g.total * 1048576),
              g.driver,
              stats.processes
                .filter((x) => x.uuid === g.uuid)
                .map((x) => x.name + ' (PID ' + x.pid + ')')
                .join(', ') || '—',
            ])}
          />
        </Card>
      )}
    </>
  )
}

function Review({ id, close }) {
  const { p, act } = useApp(),
    [error, failed] = useState(''),
    [busy, set] = useState(false)
  const j = p.jobs.find((row) => row.id === id)
  if (!j) return null
  const canLaunch = ['queued', 'paused'].includes(j.status)
  async function start() {
    set(true)
    try {
      await act('queue.start', { id }, 'Started ' + j.name)
      close()
    } catch (e) {
      failed(e.message)
      set(false)
    }
  }
  return (
    <Modal title={canLaunch ? 'Review launch' : 'Job details'} close={close} wide>
      <div className="row wrap">
        <Status value={j.status} />
        <b>{j.name}</b>
        {j.run && <RunLink id={j.run} />}
        <div className="grow" />
        <span className="muted small">{date(j.created)}</span>
      </div>
      {j.brief && <p>{j.brief}</p>}
      {j.command && (
        <>
          <h3>Approved command</h3>
          <Json data={j.command} />
        </>
      )}
      <div className="twoCol">
        <div>
          <h3>Working folder</h3>
          <p className="small">{j.cwd || '—'}</p>
        </div>
        <div>
          <h3>Output folder</h3>
          <p className="small">{j.output || '—'}</p>
        </div>
      </div>
      {j.manifest && (
        <details>
          <summary>
            Snapshot · {j.manifest.files?.length || 0} files · {bytes(j.manifest.bytes)} ·{' '}
            {j.inputs?.length || 0} inputs
          </summary>
          <Json
            data={{
              revision: j.revision,
              changes: j.manifest.changes,
              source: j.manifest.files,
              inputs: j.inputs,
              config: j.config,
              seed: j.seed,
              checkpoint: j.checkpoint,
            }}
          />
        </details>
      )}
      {!!j.manifest?.excludedCount && (
        <details className="warn">
          <summary>{j.manifest.excludedCount} excluded entries · check the recorded source</summary>
          <Json data={j.manifest.excluded} />
        </details>
      )}
      {j.manifest?.truncated && (
        <div className="warn">
          The source folder exceeded the capture limit. Review the file list before launch.
        </div>
      )}
      {(error || j.error) && <div className="warn">{error || j.error}</div>}
      {canLaunch && (
        <>
          <p>
            Runs a copy of the captured source with your account permissions. Input files and disk capacity
            will be checked again. The command can write outside its output folder.
          </p>
          <div className="row end">
            <Btn onClick={close}>Back</Btn>
            <Btn tone="primary" icon={Play} disabled={busy} onClick={start}>
              {busy ? 'Checking inputs…' : 'Start command'}
            </Btn>
          </div>
        </>
      )}
    </Modal>
  )
}

function Jobs({ drafts = false }) {
  const { p, show, form, act } = useApp(),
    [review, set] = useState(null),
    [filter, select] = useState('all')
  const list = p.jobs.filter((j) =>
    drafts
      ? j.status === 'draft'
      : filter === 'all' || (filter === 'active' && active.includes(j.status)) || j.status === filter,
  )
  const cancel = (j) =>
    form(
      'Cancel ' + j.name,
      [],
      () => act('queue.cancel', { id: j.id }, 'Cancellation requested'),
      'Cancel job',
      <p>
        Stop this attempt and retain its measurements, files and history. A running process may take time to
        stop.
      </p>,
    )
  const controls = (j) => (
    <div className="row">
      {j.status === 'draft' && (
        <>
          <Btn className="small" onClick={() => show({ type: 'newrun', draft: j })}>
            Review draft
          </Btn>
          <Btn
            className="small"
            onClick={() =>
              form(
                'Reject proposal',
                [['reason', 'Reason', 'text']],
                (d) => act('queue.reject', { ...d, id: j.id }),
                'Reject',
              )
            }
          >
            Reject
          </Btn>
        </>
      )}
      {['queued', 'paused'].includes(j.status) && (
        <Btn className="small" icon={Play} tone="primary" onClick={() => set(j.id)}>
          Review & start
        </Btn>
      )}
      {active.includes(j.status) && (
        <Btn className="small" onClick={() => cancel(j)} icon={Square}>
          Cancel
        </Btn>
      )}
      {!active.includes(j.status) && j.status !== 'draft' && (
        <button className="link" onClick={() => set(j.id)}>
          Details
        </button>
      )}
    </div>
  )
  return (
    <Card
      className="flush"
      title={drafts ? 'Proposals to review' : 'Jobs'}
      actions={
        !drafts && (
          <Select
            aria-label="Filter job status"
            value={filter}
            onChange={(e) => select(e.target.value)}
            options={[
              ['all', 'All jobs'],
              ['active', 'Active jobs'],
              'draft',
              'queued',
              'paused',
              'running',
              'completed',
              'failed',
              'canceled',
              'rejected',
            ]}
          />
        )
      }
    >
      <Table
        headers={['Experiment', 'Run', 'State', 'GPU estimate', 'Output estimate', 'Actions']}
        rows={list.map((j) => [
          <div className="jobName">
            <button className="runName" onClick={() => set(j.id)}>
              {j.name}
            </button>
            <p className="muted small">
              {j.actor} · {ago(j.created)}
            </p>
          </div>,
          j.run ? <RunLink id={j.run} /> : null,
          <Status value={j.status} />,
          hours(j.gpuHours),
          bytes(j.bytes),
          controls(j),
        ])}
        empty={
          drafts
            ? 'No proposals awaiting review.'
            : p.jobs.length
              ? 'No jobs match this filter.'
              : 'Queue a trusted command to freeze its source and review the inputs before launch.'
        }
      />
      {review && <Review id={review} close={() => set(null)} />}
    </Card>
  )
}

export function Queue() {
  const { p, show, go, act } = useApp()
  const current = p.runs.filter((r) => r.status === 'running')
  const slots = p.settings.concurrency ?? 1
  return (
    <>
      <Title
        name="Queue"
        subtitle={
          p.jobs.filter((j) => j.status === 'running').length +
          ' of ' +
          slots +
          ' local slots in use · ' +
          p.jobs.filter((j) => j.status === 'queued').length +
          ' waiting'
        }
      >
        <Btn
          icon={RefreshCw}
          onClick={() => act('run.reconcile', {}, 'Checked known processes and heartbeat times')}
        >
          Check jobs
        </Btn>
        <Btn icon={SlidersHorizontal} onClick={() => go('Settings')}>
          Budgets
        </Btn>
        <Btn tone="primary" icon={Plus} onClick={() => show({ type: 'newrun' })}>
          New run
        </Btn>
      </Title>
      <Machine />
      <Jobs />
      {!!current.length && (
        <Card
          className="flush"
          title="Live attempts"
          actions={<span className="small muted">Includes remote registrations</span>}
        >
          <Table
            headers={['Run', 'Host', 'Process or job', 'Heartbeat', 'Last checkpoint', 'GPU time']}
            rows={current.map((r) => [
              <RunLink id={r.id} />,
              r.host,
              r.remoteId || r.pid,
              ago(r.heartbeat),
              r.lastCheckpoint,
              hours(r.gpuHours),
            ])}
          />
        </Card>
      )}
      <Reservations />
    </>
  )
}

function Reservations() {
  const { p, form, call, act } = useApp()
  const entries = (p.reservations || []).filter((l) => !l.released)
  const preview = () =>
    form(
      'Plan a reservation',
      [
        ['experiment', 'Experiment', 'input', '', '', true],
        ['config', 'Configuration', 'json', {}],
        ['seed', 'Seed', 'number'],
        ['output', 'Planned output path', 'input', '', 'New folder on the target drive'],
        ['gpuHours', 'Estimated GPU hours', 'number'],
        ['gb', 'Estimated storage (GB)', 'number'],
        ['repeatReason', 'Reason for an intentional repeat', 'input'],
      ],
      async (d) => {
        const request = { ...d, bytes: (d.gb || 0) * 1e9 }
        const result = await call('queue.preview', request)
        if (result.conflicts.length)
          throw Error(
            result.conflicts.join(' · ') + (result.shortfall ? ' · Short by ' + bytes(result.shortfall) : ''),
          )
        form(
          'Confirm reservation',
          [],
          () => act('queue.reserve', request, 'Reservation recorded'),
          'Reserve',
          <div className="stack">
            <p>
              {d.experiment} · {bytes(request.bytes)} · {hours(d.gpuHours)} GPU
            </p>
            <p>
              Volume {result.volume} has {bytes(result.available)} available. The active reservations request{' '}
              {bytes(result.reservedBytes)}.
            </p>
            <p className="small muted">Release this planning reservation before queueing the approved job.</p>
          </div>,
        )
      },
      'Preview capacity',
    )
  return (
    <Card
      title="Reservations"
      className="flush"
      actions={
        <Btn icon={Plus} onClick={preview}>
          Plan reservation
        </Btn>
      }
    >
      <Table
        headers={['Experiment', 'Owner', 'Volume', 'Storage', 'GPU time', 'Heartbeat', '']}
        rows={entries.map((l) => [
          l.experiment,
          l.actor,
          l.volume,
          bytes(l.bytes),
          hours(l.gpuHours),
          ago(l.heartbeat),
          l.run ? (
            <RunLink id={l.run} />
          ) : (
            <button
              className="link"
              onClick={() => act('queue.release', { id: l.id }, 'Reservation released')}
            >
              Release
            </button>
          ),
        ])}
        empty="No compute or storage is reserved."
      />
    </Card>
  )
}

function Permissions() {
  const { p, act } = useApp()
  const defaults = { read: true, annotate: false, launch: false, transfer: false, ...p.settings.permissions }
  const [current, set] = useState(defaults)
  return (
    <Card
      title={
        <>
          <ShieldCheck size={17} />
          Agent permissions
        </>
      }
    >
      <div className="stack">
        <p className="small muted">
          Grants apply to this project. Local commands always require human approval.
        </p>
        {[
          ['read', 'Read records and preview plans'],
          ['annotate', 'Record runs, observations and proposals'],
          ['launch', 'Request a launch for review'],
          ['transfer', 'Back up a reviewed selection via CLI'],
        ].map(([id, title]) => (
          <CheckBox key={id} checked={!!current[id]} change={() => set({ ...current, [id]: !current[id] })}>
            {title}
          </CheckBox>
        ))}
        <p className="small muted">
          External sharing, protection changes and removal remain under human control.
        </p>
        <div className="row end">
          <Btn
            onClick={() => set({ ...defaults, read: false, annotate: false, launch: false, transfer: false })}
          >
            Clear grants
          </Btn>
          <Btn
            tone="primary"
            onClick={() =>
              act('project.update', { settings: { permissions: current } }, 'Agent permissions saved')
            }
          >
            Save permissions
          </Btn>
        </div>
      </div>
    </Card>
  )
}

function Handoff() {
  const { p, call, go, show } = useApp(),
    [handoff, set] = useState()
  useEffect(() => {
    let valid = true
    call('context').then((v) => valid && set(v))
    return () => {
      valid = false
    }
  }, [p.updated])
  const pending = p.runs.filter((r) => r.pendingBrief)
  const wins = handoff?.ranking || []
  return (
    <Card
      title={
        <>
          <NotebookText size={17} />
          Project handoff
        </>
      }
      actions={handoff && <CopyButton text={JSON.stringify(handoff, null, 2)} />}
    >
      <div className="stack">
        <p>{handoff?.brief || p.objective || 'Add a project brief in the research journal.'}</p>
        <div className="row wrap">
          {wins[0] && (
            <>
              Leading result <RunLink id={wins[0].id} />
            </>
          )}
          {p.baseline && (
            <>
              Baseline <RunLink id={p.baseline} />
            </>
          )}
        </div>
        <div className="next">
          <h3>Next experiment</h3>
          <p>{handoff?.next || 'No next step recorded yet.'}</p>
        </div>
        {!!pending.length && (
          <div className="row wrap">
            <span>Brief needed</span>
            {pending.map((r) => (
              <RunLink key={r.id} id={r.id} />
            ))}
          </div>
        )}
        <div className="row wrap">
          <button
            className="link"
            onClick={() => show({ type: 'json', title: 'Full handoff', data: handoff })}
          >
            Inspect context <ArrowUpRight size={14} />
          </button>
          <button className="link" onClick={() => go('Research journal')}>
            Evidence & history <ArrowUpRight size={14} />
          </button>
        </div>
      </div>
    </Card>
  )
}

export function Agents() {
  const { p, show, go } = useApp()
  return (
    <>
      <Title name="Agents" subtitle="Shared research context, proposals and project permissions">
        <Btn icon={History} onClick={() => show({ type: 'activity' })}>
          View activity
        </Btn>
        <Btn icon={Bot} onClick={() => go('Queue')} tone="primary">
          Open queue
        </Btn>
      </Title>
      <div className="twoCol">
        <Handoff />
        <Permissions />
      </div>
      <Jobs drafts />
      <Reservations />
      <Card
        title={
          <>
            <Terminal size={17} />
            Local integrations
          </>
        }
      >
        <div className="stack">
          <p className="muted small">
            Run these commands from the manager folder. The local CLI and MCP server use the same catalog as
            this workspace.
          </p>
          {[
            ['Read the current brief', 'mlm context --project ' + p.id + ' --format markdown'],
            ['Start the project MCP server', 'mlm mcp --project ' + p.id],
            ['Install the Codex and Claude Code skill', 'mlm skill install --human --tool both'],
          ].map(([title, cmd]) => (
            <div key={title} className="autoCommand row">
              <div className="grow">
                <h3>{title}</h3>
                <code>{cmd}</code>
              </div>
              <CopyButton text={cmd} />
            </div>
          ))}
        </div>
      </Card>
    </>
  )
}

export function ActivityView() {
  const { p, call, close } = useApp()
  const [log, set] = useState([]),
    [tab, choose] = useState('Alerts')
  const alerts = [
    ...(p.alerts || []),
    ...p.transfers
      .filter((t) => t.status === 'failed')
      .map((t) => ({ id: t.id, type: 'Transfer failed', time: t.updated || t.created, message: t.error })),
  ].sort((a, b) => String(b.time).localeCompare(String(a.time)))
  useEffect(() => {
    let live = true
    call('activity').then((rows) => live && set(rows))
    return () => {
      live = false
    }
  }, [p.updated])
  return (
    <Modal title="Activity and alerts" close={close} wide>
      <Tabs values={['Alerts', 'Audit trail']} value={tab} set={choose} />
      {tab === 'Alerts' && (
        <>
          {!alerts.length && !p.runs.some((r) => r.status === 'failed') && (
            <Empty>There are no alerts.</Empty>
          )}
          {alerts.slice(0, 100).map((item) => (
            <div className="alertRow" key={item.id}>
              <div className="row wrap">
                <b>{label(item.type)}</b>
                {item.run && <RunLink id={item.run} />}
                <div className="grow" />
                <span className="muted small">{date(item.time)}</span>
              </div>
              <p>{item.message}</p>
              {item.metrics && (
                <details>
                  <summary>Nearby metrics, logs and system activity</summary>
                  <Json
                    data={{
                      metrics: item.metrics,
                      logs: item.logs,
                      telemetry: item.telemetry,
                      batch: item.batch || 'Batch attribution unavailable',
                    }}
                  />
                </details>
              )}
            </div>
          ))}
          {p.runs
            .filter(
              (r) => r.status === 'failed' && !alerts.some((a) => a.run === r.id && a.type === 'failed'),
            )
            .map((r) => (
              <div key={r.id} className="alertRow">
                <div className="row">
                  <Status value="failed" />
                  <RunLink id={r.id} />
                  <span>{date(r.ended)}</span>
                </div>
                <p>{r.error || r.brief || 'Failure details unavailable.'}</p>
              </div>
            ))}
        </>
      )}
      {tab === 'Audit trail' && (
        <Table
          headers={['Time', 'Actor', 'Client', 'Action', 'Target', 'Outcome', 'Fields']}
          rows={log.map((e) => [
            date(e.created),
            e.actor,
            e.client,
            e.action,
            e.target,
            e.outcome || e.status,
            <span className="small muted">{e.fields?.join(', ')}</span>,
          ])}
          empty="Activity is recorded as you use the project."
        />
      )}
    </Modal>
  )
}

export function BudgetSettings() {
  const { p, act, form } = useApp(),
    s = p.settings
  const edit = () =>
    form(
      'Execution budgets and alerts',
      [
        ['concurrency', 'Concurrent local commands', 'number', s.concurrency ?? 1],
        ['gpuBudget', 'Reservation budget (GPU hours)', 'number', s.gpuBudget],
        ['diskGB', 'Reservation budget per drive (GB)', 'number', gb(s.diskBudget)],
        ['maxSeconds', 'Maximum runtime per job (seconds)', 'number', s.maxSeconds],
        ['lossLimit', 'Loss alert threshold', 'number', s.lossLimit],
        ['targets', 'Metric targets by key', 'json', s.targets ?? {}],
        ['lowGB', 'Low disk threshold (GB)', 'number', gb(s.lowDiskBytes ?? 1e9)],
        ['cooldown', 'Repeat alert cooldown (seconds)', 'number', s.cooldown ?? 60],
        ['stallSeconds', 'Stalled heartbeat threshold (seconds)', 'number', s.stallSeconds ?? 300],
        ['notifications', 'Show desktop notifications', 'check', !!s.notifications],
        ['stopOnLoss', 'Stop managed commands on a loss alert', 'check', s.stopOnLoss === true],
      ],
      (d) => {
        if (!Number.isInteger(d.concurrency) || d.concurrency < 1)
          throw Error('Enter a positive whole number of slots')
        if (['gpuBudget', 'diskGB', 'maxSeconds', 'lowGB', 'cooldown', 'stallSeconds'].some((k) => d[k] < 0))
          throw Error('Budgets must be nonnegative')
        if (
          !d.targets ||
          Array.isArray(d.targets) ||
          typeof d.targets !== 'object' ||
          Object.values(d.targets).some((v) => !finite(v))
        )
          throw Error('Metric targets need numeric values')
        const { diskGB, lowGB, ...changes } = d
        const settings = Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v ?? null]))
        settings.diskBudget = finite(diskGB) ? diskGB * 1e9 : null
        settings.lowDiskBytes = finite(lowGB) ? lowGB * 1e9 : null
        return act('project.update', { settings }, 'Budget settings saved')
      },
      'Save settings',
      <p className="muted small">
        Leave optional limits blank to disable them. Commands stop when the configured time budget expires.
        Loss-based stopping requires explicit opt-in.
      </p>,
    )
  return (
    <>
      <Card
        title="Execution budgets and alerts"
        actions={
          <Btn icon={SlidersHorizontal} onClick={edit}>
            Configure
          </Btn>
        }
      >
        <div className="row wrap">
          <span className="tag">{s.concurrency ?? 1} local slots</span>
          <span className="tag">GPU · {hours(s.gpuBudget)}</span>
          <span className="tag">Disk · {bytes(s.diskBudget)}</span>
          <span className="tag">Time · {duration(s.maxSeconds)}</span>
        </div>
        <p className="muted small" style={{ marginTop: 12 }}>
          Desktop notifications {s.notifications ? 'enabled' : 'disabled'} · Automatic stop on loss{' '}
          {s.stopOnLoss ? 'enabled' : 'disabled'}
        </p>
      </Card>
      <WSLMaintenance />
    </>
  )
}

function WSLMaintenance() {
  const { p, act, form } = useApp(),
    [status, set] = useState(),
    [busy, pending] = useState(false),
    [guide, show] = useState()
  const inspect = async () => {
    pending(true)
    show(null)
    try {
      set(await act('wsl.status'))
    } finally {
      pending(false)
    }
  }
  const review = (d) =>
    form(
      'Review WSL maintenance',
      [
        [
          'confirm',
          'I have saved my work, backed up the distribution and verified that all WSL sessions have stopped.',
          'check',
        ],
      ],
      async (args) => {
        const record = await act('wsl.review', { id: d.id, confirm: args.confirm })
        show(record)
      },
      'Record measurements and show guide',
      <>
        <p>
          Compacting {d.name} requires Windows administrator privileges and an offline virtual disk. An
          interrupted operation can damage the disk.
        </p>
        <p className="warn">
          Shutting down WSL interrupts all distributions, including{' '}
          {status.distributions.map((t) => t.name).join(', ')}. The manager never requests shutdown or
          modifies a virtual disk.
        </p>
        <p>Verify the selected image before proceeding.</p>
        <code>{d.image}</code>
      </>,
    )
  const measure = async (r) => {
    await act('wsl.measure', { id: r.before.id, record: r.id }, 'Recorded host and virtual disk changes')
    await inspect()
  }
  return (
    <Card
      title="WSL 2 maintenance"
      actions={
        <Btn icon={RefreshCw} disabled={busy} onClick={inspect}>
          {busy ? 'Checking…' : status ? 'Refresh status' : 'Inspect WSL'}
        </Btn>
      }
    >
      <div className="stack">
        <p className="small muted">
          Review Windows disk space separately from free space inside Linux. Inspection reads registered
          distributions and checks free space in running guests. Compaction is manual.
        </p>
        {status?.distributions.length > 0 && (
          <>
            <Table
              headers={[
                'Distribution',
                'State',
                'Linux free',
                'Image length',
                'Windows free',
                'Recovery ceiling',
                '',
              ]}
              rows={status.distributions.map((d) => [
                d.name,
                <Status value={d.running ? 'running' : 'stopped'} />,
                <span title={d.guest?.measured}>
                  {bytes(d.guest?.free)}
                  {d.previous ? ' · last seen' : ''}
                </span>,
                <span title={d.image}>{bytes(d.imageBytes)}</span>,
                bytes(d.host?.free),
                bytes(d.upperBound),
                <Btn disabled={!d.eligible} onClick={() => review(d)}>
                  Review
                </Btn>,
              ])}
            />
            <p className="small muted">
              The upper bound assumes all guest free space can be returned to Windows. Sparse files and
              untrimmed blocks can reduce that value to zero. Image length is separate from allocated storage.
            </p>
            {status.distributions
              .filter((d) => d.error)
              .map((d) => (
                <p key={d.id} className="warn">
                  {d.name} · {d.error}
                </p>
              ))}
          </>
        )}
        {!!status?.blocks.length && (
          <div className="warn">
            {status.blocks.join(' ')} {status.protectedWork.join(' · ')}
          </div>
        )}
        {guide && !status?.blocks.length && (
          <div className="next">
            <h3>Manual steps for {guide.before.name}</h3>
            <ol>
              <li>
                Keep all distributions closed. Confirm that no job, container runtime or editor has reopened
                WSL.
              </li>
              <li>
                In an elevated Windows terminal, open DiskPart. Select the detached virtual disk by the
                verified file path below. Use <code>detail vdisk</code> to confirm its identity and that it is
                detached. Stop if uncertain.
              </li>
              <li>
                For an eligible dynamically expanding disk, run <code>compact vdisk</code> in DiskPart. Wait
                for completion, then exit DiskPart.
              </li>
              <li>
                Use “Measure again” below before starting any distribution. Windows free space can change for
                unrelated reasons.
              </li>
            </ol>
            <Json data={guide.before.image} />
          </div>
        )}
        {!!p.wslMaintenance?.length && (
          <Table
            headers={['Last reviews', 'Distribution', 'Image reduction', 'Host free change', '']}
            rows={p.wslMaintenance.slice(0, 12).map((r) => [
              date(r.started),
              r.before.name,
              bytes(r.imageReduction),
              bytes(r.hostFreeChange),
              r.ended ? (
                date(r.ended)
              ) : (
                <Btn className="small" onClick={() => measure(r)}>
                  Measure again
                </Btn>
              ),
            ])}
          />
        )}
      </div>
    </Card>
  )
}
