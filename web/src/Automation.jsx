import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  Bot,
  Cpu,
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
      sampling = false,
      timer
    async function sample() {
      clearTimeout(timer)
      if (!current || document.hidden || sampling) return
      sampling = true
      try {
        const result = await call('run.system')
        if (current) {
          set(result)
          failed('')
        }
      } catch (e) {
        if (current) failed(e.message)
      } finally {
        sampling = false
        if (current && !document.hidden) timer = setTimeout(sample, 4000)
      }
    }
    document.addEventListener('visibilitychange', sample)
    sample()
    return () => {
      current = false
      document.removeEventListener('visibilitychange', sample)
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

const fileCount = (manifest) => manifest?.fileCount ?? manifest?.files?.length ?? 0

// A batch can contain thousands of files per job. Only read and format
// the list for an expanded disclosure, using its exact captured digest.
function SourceDetails({ manifest, title, children }) {
  const { call } = useApp()
  const [expanded, expand] = useState(false)
  const [result, set] = useState()
  const { filesDeferred: digest, fileCount: expected, ...source } = manifest
  useEffect(() => {
    if (!expanded || !digest) return
    const controller = new AbortController()
    call('queue.sourceFiles', { digest }, controller.signal).then(
      (files) => {
        if (!controller.signal.aborted)
          set(
            Array.isArray(files) && files.length === expected
              ? { digest, files }
              : { digest, error: 'Incomplete captured file list.' },
          )
      },
      (error) => {
        if (!controller.signal.aborted) set({ digest, error: error.message })
      },
    )
    return () => controller.abort()
  }, [call, expanded, digest, expected])
  return (
    <details
      onToggle={(event) => {
        expand(event.currentTarget.open)
        if (!event.currentTarget.open) set(undefined)
      }}
    >
      <summary>{title}</summary>
      {expanded &&
        (!digest ? (
          children(manifest)
        ) : result?.digest !== digest ? (
          <Empty>Opening captured files…</Empty>
        ) : result.error ? (
          <div className="warn">{result.error} Close and reopen to retry.</div>
        ) : (
          children({ ...source, files: result.files })
        ))}
    </details>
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
        <SourceDetails
          manifest={j.manifest}
          title={`Snapshot · ${fileCount(j.manifest)} files · ${bytes(j.manifest.bytes)} · ${j.inputs?.length || 0} inputs`}
        >
          {(source) => (
            <Json
              data={{
                revision: j.revision,
                changes: source.changes,
                source: source.files,
                inputs: j.inputs,
                config: j.config,
                seed: j.seed,
                checkpoint: j.checkpoint,
              }}
            />
          )}
        </SourceDetails>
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
      {!!fileCount(j.manifest) && j.approvalHash && !active.includes(j.status) && (
        <Btn className="small" onClick={() => repeatDialog({ p, act, form }, j)}>
          Rerun
        </Btn>
      )}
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
          p.jobs.filter((j) => ['starting', 'running'].includes(j.status)).length +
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
      <BatchControls />
      <Jobs />
      <ExecutionTools />
      <RemoteCompute />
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
      {current.some((r) => r.capacity) && (
        <Card className="flush" title="Checkpoint forecast">
          <Table
            headers={[
              'Run',
              'Expected save',
              'With temporary copy',
              'Interval',
              'Saves remaining',
              'Estimated time',
            ]}
            rows={current
              .filter((r) => r.capacity)
              .map((r) => [
                <RunLink id={r.id} />,
                bytes(r.capacity.projected),
                bytes(r.capacity.nextBytes),
                duration(r.capacity.interval),
                r.capacity.saves,
                duration(r.capacity.secondsRemaining),
              ])}
          />
          <p className="small muted forecastNote">
            Assumes every checkpoint is kept and one temporary copy is needed. Uses the largest size and mean
            interval of up to six recent saves.
          </p>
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
      <Suggestions />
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
      .filter((t) => t.status === 'failed' && !p.alerts?.some((e) => e.transfer === t.id))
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
        [
          'enforceGpuBudget',
          'Stop once a monitored NVIDIA process reaches its per-job GPU estimate',
          'check',
          !!s.enforceGpuBudget,
        ],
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
      <Webhooks />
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
          {status.distributions.map((t) => t.name).join(', ')}. Shutdown and compaction each require a
          separate confirmation.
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
          distributions and checks free space in running guests. Automatic compaction needs an elevated
          Windows process and the Hyper-V PowerShell module.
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
        {status?.verified && status?.distributions.some((d) => d.running) && (
          <div>
            <Btn
              disabled={!!status?.protectedWork.length}
              tone="danger"
              onClick={() =>
                form(
                  'Review WSL shutdown',
                  [
                    ['confirm', 'I saved all work and verified that no external jobs are running.', 'check'],
                    ['phrase', 'Type SHUT DOWN WSL to stop every distribution', 'input', '', null, true],
                  ],
                  async (a) => {
                    await act('wsl.shutdown', { ...a, fingerprint: status.fingerprint })
                    await inspect()
                  },
                  'Shut down WSL',
                  <div className="warn">
                    Stops every WSL guest and interrupts processes, editor sessions and containers. Active
                    distributions include{' '}
                    {status.distributions
                      .filter((d) => d.running)
                      .map((d) => d.name)
                      .join(', ')}
                    .
                  </div>,
                )
              }
            >
              Review shutdown
            </Btn>
          </div>
        )}
        {guide && !status?.blocks.length && (
          <div>
            <Btn
              onClick={() =>
                form(
                  'Confirm offline compaction',
                  [
                    [
                      'confirm',
                      'I verified my backup and confirmed that no application is using this disk.',
                      'check',
                    ],
                    ['phrase', 'Type COMPACT ' + guide.before.name, 'input', '', null, true],
                  ],
                  async (a) => {
                    await act('wsl.compact', {
                      ...a,
                      id: guide.before.id,
                      record: guide.id,
                      fingerprint: status.fingerprint,
                    })
                    await inspect()
                  },
                  'Compact offline disk',
                  <div className="warn">
                    This modifies {guide.before.image}. Compaction can take a long time. Keep the manager open
                    and do not start WSL. This action requires administrator privileges.
                  </div>,
                )
              }
            >
              Review automatic compaction
            </Btn>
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

function repeatDialog({ p, act, form }, j) {
  const environments = (p.preparedEnvironments || []).filter((e) => e.status === 'ready')
  form(
    'Rerun captured source',
    [
      [
        'environment',
        'Python environment',
        [['', 'Original interpreter'], ...environments.map((e) => [e.id, e.bin])],
      ],
      ['metric', 'Verification metric', p.metrics.map((m) => [m.key, m.name]), p.metric],
      ['tolerance', 'Absolute tolerance', 'number', 0, null, true],
      ['seed', 'Seed', 'number', j.seed],
      ['repeatReason', 'Reason for this repeat', 'input', 'Reproducibility check'],
      ['confirm', 'I reviewed the original command and input references.', 'check'],
    ],
    (d) => act('queue.repeat', { ...d, run: j.run }, 'Rerun queued with original source'),
    'Queue rerun',
    <div className="stack">
      <p>Run a verified copy of {j.run} in a fresh directory. The original measurements remain unchanged.</p>
      <Json data={j.command} />
      <SourceDetails manifest={j.manifest} title="Files and configuration">
        {(source) => <Json data={{ files: source.files, inputs: j.inputs, config: j.config }} />}
      </SourceDetails>
    </div>,
  )
}

function BatchControls() {
  const { p, act, form } = useApp()
  const waiting = p.jobs
    .filter((j) => j.status === 'queued' && !j.direct && j.approvalHash && !j.batchId)
    .reverse()
  const pending = p.jobs.filter((j) => ['queued', 'starting'].includes(j.status) && j.batchId)
  if (!waiting.length && !pending.length) return null
  const review = () =>
    form(
      'Review the next batch',
      [['confirm', 'I reviewed all selected commands, files, inputs and exclusions.', 'check']],
      (d) =>
        act(
          'queue.batch',
          { ...d, jobs: waiting.map((j) => j.id) },
          'Approved automatic starts for this batch',
        ),
      'Approve batch',
      <div className="stack">
        <p>
          Start these {waiting.length} captured jobs in order as local slots become free, including after a
          restart. New jobs need separate approval.
        </p>
        {waiting.map((j) => (
          <div key={j.id}>
            <b>{j.name}</b>
            <Json data={j.command} />
            <SourceDetails
              manifest={j.manifest}
              title={`Launch details · ${j.manifest.excludedCount || 0} excluded`}
            >
              {(source) => (
                <Json data={{ source, configuration: j.config, inputs: j.inputs, output: j.output }} />
              )}
            </SourceDetails>
          </div>
        ))}
      </div>,
    )
  return (
    <Card className="row wrap">
      <div className="grow">
        <h2>Batch scheduling</h2>
        <p className="muted small">
          {pending.length} approved for automatic starts · {waiting.length} awaiting review
        </p>
      </div>
      {!!pending.length && (
        <Btn onClick={() => act('queue.pause', {}, 'Automatic starts paused. Running jobs continue.')}>
          Pause starts
        </Btn>
      )}
      {!!waiting.length && (
        <Btn onClick={review} tone="primary">
          Review batch
        </Btn>
      )}
    </Card>
  )
}

function ExecutionTools() {
  const { p, act, form, call, show } = useApp()
  const sources = p.jobs.filter(
    (j) =>
      j.approved && j.approvalHash && fileCount(j.manifest) && !j.argv.some((v) => v.includes('[redacted]')),
  )
  const saveTemplate = () =>
    form(
      'Register captured command',
      [
        ['id', 'Source job', sources.map((j) => [j.id, j.name + ' · ' + j.run])],
        ['name', 'Template name', 'input', '', '', true],
        ['confirm', 'I reviewed the captured commands and input references.', 'check'],
      ],
      (a) => act('queue.template.save', a, 'Template registered'),
      'Register',
      <details>
        <summary>View captured commands and input references</summary>
        <Json data={sources.map((j) => ({ run: j.run, command: j.command, inputs: j.inputs }))} />
      </details>,
    )
  const enqueueTemplate = (t) => {
    const j = p.jobs.find((j) => j.id === t.job)
    if (!j) return
    form(
      'Queue ' + t.name,
      [
        ['config', 'Runtime configuration', 'json', j.config],
        ['seed', 'Seed', 'number', j.seed],
        ['repeatReason', 'Reason for replication', 'input'],
        ['confirm', 'Use the registered command and recheck its inputs.', 'check'],
      ],
      (a) => act('queue.template.enqueue', { ...a, id: t.id }, 'Template queued'),
      'Queue captured command',
      <Json data={j.command} />,
    )
  }
  const prepare = () =>
    form(
      'Prepare an offline Python environment',
      [
        ['python', 'Trusted Python executable', 'input', '', 'python3 or an absolute path'],
        ['requirements', 'Absolute path to hash-locked requirements', 'input', '', '', true],
        ['wheelhouse', 'Folder of trusted Python wheels', 'path', '', '', true],
        ['confirm', 'I trust the selected interpreter, requirements and wheel files.', 'check'],
      ],
      async (d) => {
        const result = await act('queue.environment', d)
        show({
          type: 'json',
          title: result.status === 'ready' ? 'Environment ready' : 'Preparation failed',
          data: result,
        })
      },
      'Prepare environment',
      <p>
        Creates a new virtual environment. Only exact version pins with SHA-256 hashes and local wheels are
        allowed. Package index access is disabled.
      </p>,
    )
  const compare = () =>
    form(
      'Compare reference output',
      [
        ['script', 'Absolute path to trusted Python script', 'input', '', '', true],
        ['input', 'Absolute path to a JSON input', 'input', '', '', true],
        ['first', 'First local interpreter', 'input', '', 'Default Python'],
        ['second', 'Second interpreter', 'input', '', 'Python executable'],
        ['distribution', 'Second WSL distribution (optional)', 'input', '', 'Ubuntu'],
        ['tolerance', 'Absolute tolerance', 'number', 0, null, true],
      ],
      async (d) => {
        const plan = await call('run.reference.preview', d)
        form(
          'Review reference execution',
          [['confirm', 'I reviewed this script, input and both interpreters.', 'check']],
          async (a) => {
            const result = await act('run.reference.execute', { ...d, ...a, fingerprint: plan.fingerprint })
            show({ type: 'json', title: 'Reference result · ' + result.status, data: result })
          },
          'Run both commands',
          <div className="stack">
            <p className="warn">
              This executes the trusted script twice with your user permissions. It can read or modify files
              and start WSL.
            </p>
            <Json data={plan} />
          </div>,
        )
      },
      'Preview commands',
      <p>
        Each interpreter reads the same JSON from standard input. The script must print a single JSON value.
        The catalog stores hashes and error magnitudes.
      </p>,
    )
  return (
    <Card
      title="Reproducibility"
      actions={
        <>
          <Btn onClick={prepare}>Prepare environment</Btn>
          <Btn onClick={compare}>Reference check</Btn>
        </>
      }
    >
      <p className="muted small">
        Compare outputs and runtime versions on this computer or in WSL. Use Rerun on a completed job to
        verify a training result.
      </p>
      {!!sources.length && (
        <div className="row wrap forecastNote">
          <Btn onClick={saveTemplate}>Register template</Btn>
          {p.templates?.map((t) => (
            <Btn key={t.id} onClick={() => enqueueTemplate(t)}>
              Queue {t.name}
            </Btn>
          ))}
        </div>
      )}
      {!!p.references?.length && (
        <Table
          headers={['Time', 'Compared', 'Maximum error', 'Tolerance', 'Result']}
          rows={p.references.map((r) => [
            date(r.created),
            r.compared,
            r.maximum,
            r.tolerance,
            <button
              className="link"
              onClick={() => show({ type: 'json', title: 'Environment comparison', data: r })}
            >
              {r.status}
            </button>,
          ])}
        />
      )}
      {!!p.preparedEnvironments?.length && (
        <details>
          <summary>Prepared interpreters</summary>
          <Json data={p.preparedEnvironments} />
        </details>
      )}
    </Card>
  )
}
function RemoteCompute() {
  const { p, param, form, act, call, show } = useApp()
  const match = useRef()
  useEffect(() => {
    match.current?.focus({ preventScroll: true })
    match.current?.scrollIntoView({ block: 'center' })
  }, [param?.remoteJob])
  const s = p.scheduler
  const connect = () =>
    form(
      'Connect a scheduler',
      [
        [
          'type',
          'Adapter',
          [
            ['gateway', 'JSON job gateway'],
            ['slurm', 'Slurm REST'],
          ],
          s?.type,
        ],
        ['url', 'Trusted HTTPS API base', 'input', '', 'https://cluster.example/slurm/v0.0.42', true],
        ['user', 'Slurm user', 'input'],
        ['token', 'Access token', 'password'],
        ['interval', 'Poll interval in seconds', 'number', 30],
        ['confirm', 'I approve this host for scheduler requests and recurring status checks.', 'check'],
      ],
      (d) => act('queue.remote.configure', d, 'Scheduler configured'),
      'Connect',
      <p>
        Use a project-scoped credential. The desktop stores it using the OS keyring when available. Otherwise
        the connection lasts for this session.
      </p>,
    )
  const attach = (item) =>
    form(
      'Link an existing remote job',
      [
        ['experiment', 'Experiment', 'input', item?.name],
        ['remoteId', 'Remote job ID', 'input', '', '', true],
        ['confirm', 'Poll this job and import its observations.', 'check'],
      ],
      (d) => act('queue.remote.attach', { ...d, submission: item?.id }, 'Remote job linked'),
      'Link job',
      <p>Requests will go to {s.host}.</p>,
    )
  const submit = () =>
    form(
      'Plan remote submission',
      [
        ['experiment', 'Experiment', 'input', '', '', true],
        [
          'spec',
          'Scheduler request',
          'json',
          s?.type === 'slurm'
            ? {
                job: { name: '', current_working_directory: '', environment: ['PATH=/usr/bin:/bin'] },
                script: '#!/bin/sh\n',
              }
            : {},
        ],
      ],
      async (d) => {
        const plan = await call('queue.remote.preview', d)
        form(
          'Review external submission',
          [['confirm', 'I approve this exact request and the remote compute cost.', 'check']],
          (a) =>
            act(
              'queue.remote.submit',
              { ...d, ...a, fingerprint: plan.fingerprint },
              'Remote request accepted',
            ),
          'Submit job',
          <div className="stack">
            <p className="warn">
              This sends the request to {plan.destination}. The scheduler may start work immediately. Source
              files and model weights stay local unless your command accesses them.
            </p>
            <Json data={plan.body} />
          </div>,
        )
      },
      'Preview request',
    )
  const jobs = p.remoteJobs || []
  const byRun = Map.groupBy(jobs, (j) => j.run)
  return (
    <Card
      title="Remote compute"
      actions={
        <>
          {s && (
            <>
              <Btn onClick={() => act('queue.remote.disconnect', {}, 'Disconnected. Remote jobs continue.')}>
                Disconnect
              </Btn>
              <Btn onClick={() => attach()}>Link job</Btn>
              <Btn onClick={submit}>Submit job</Btn>
            </>
          )}
          <Btn onClick={connect}>{s ? 'Reconnect' : 'Connect scheduler'}</Btn>
        </>
      }
    >
      <div className="stack">
        <p className="muted small">
          {s
            ? s.host +
              ' · ' +
              s.type +
              ' · polls every ' +
              s.interval +
              ' seconds · ' +
              (s.sealed ? 'OS keyring' : 'Session credentials')
            : 'Use a Slurm REST endpoint or a JSON job gateway. Connections and submissions require separate approval.'}
        </p>
        {(p.submissions || [])
          .filter((row) => ['submitting', 'unconfirmed'].includes(row.status))
          .map((row) => (
            <div className="warn" key={row.id}>
              <p>
                {row.name} · {row.error || 'Request awaiting confirmation'}. Check whether the scheduler
                accepted this submission before retrying.
              </p>
              {s && row.host === s.host && (!row.namespace || row.namespace === s.namespace) ? (
                <Btn onClick={() => attach(row)}>Reconcile job ID</Btn>
              ) : (
                <p>Reconnect the original scheduler at {row.host} to link this job.</p>
              )}
              {row.status === 'unconfirmed' && (
                <Btn
                  onClick={() =>
                    form(
                      'Resolve submission',
                      [['confirm', 'I verified the scheduler did not create this job.', 'check']],
                      (d) => act('queue.remote.dismiss', { id: row.id, ...d }),
                      'Mark absent',
                    )
                  }
                >
                  Mark absent
                </Btn>
              )}
            </div>
          ))}
        {byRun.size < jobs.length && (
          <p className="warn" role="alert">
            Jobs marked “Shared run” may have mixed results from different schedulers. EpochAtlas has stopped
            importing results for these jobs. Check the original results on each scheduler and link the jobs
            again in a new project.
          </p>
        )}
        {!!jobs.length && (
          <Table
            headers={['Run', 'Remote ID', 'Host', 'State', 'Last poll', 'Actions']}
            rows={jobs.map((j) => {
              const linked = s && s.namespace === j.namespace
              const active = !['completed', 'failed', 'canceled', 'interrupted'].includes(j.status)
              const shared = byRun.get(j.run).length > 1
              const r = shared ? undefined : p.runs.find((r) => r.id === j.run)
              return [
                <RunLink id={j.run} />,
                j.remoteId,
                r?.executionHost || j.host,
                <Status value={shared ? 'Shared run' : j.error ? 'offline' : j.status} />,
                ago(j.lastPoll),
                <div className="row">
                  <button
                    className="link"
                    ref={param?.remoteJob === j.id ? match : undefined}
                    onClick={() =>
                      show({
                        type: 'json',
                        title: 'Scheduler details',
                        data: {
                          ...j,
                          submission: r?.submission,
                          results: r?.remoteResults,
                          transfer: r?.transferStatus,
                        },
                      })
                    }
                  >
                    Details
                  </button>
                  {active && linked && (
                    <>
                      {!shared && (
                        <Btn className="small" onClick={() => act('queue.remote.poll', { id: j.id })}>
                          Poll
                        </Btn>
                      )}
                      <button
                        className="link"
                        onClick={() =>
                          form(
                            'Request remote cancellation',
                            [],
                            () => act('queue.remote.cancel', { id: j.id, confirm: true }),
                            'Request cancellation',
                            <p>
                              Ask {j.host} to stop job {j.remoteId}.{' '}
                              {shared
                                ? 'Check the outcome directly on the scheduler. Imports have stopped for this shared run.'
                                : 'The recorded result will follow scheduler status.'}
                            </p>,
                          )
                        }
                      >
                        Cancel
                      </button>
                    </>
                  )}
                </div>,
              ]
            })}
          />
        )}
      </div>
    </Card>
  )
}

function Webhooks() {
  const { p, act, form } = useApp()
  const enable = () =>
    form(
      'Review webhook delivery',
      [
        ['url', 'Trusted HTTPS endpoint', 'password', '', 'https://…', true],
        ['token', 'Optional bearer token', 'password'],
        ['confirm', 'I approve sending future alert metadata to this endpoint.', 'check'],
      ],
      (d) => act('queue.webhook.configure', d, 'Webhook enabled'),
      'Enable delivery',
      <div className="stack">
        <p>
          Each new alert sends these four fields. Logs, sample identifiers, metric values and filenames stay
          local. The endpoint and token use the OS keyring when available.
        </p>
        <Json data={{ event: 'example-id', kind: 'completed', time: 'ISO timestamp', run: 'R006' }} />
      </div>,
    )
  return (
    <Card
      title="Webhook notifications"
      actions={
        <>
          {p.webhook && (
            <Btn onClick={() => act('queue.webhook.disconnect', {}, 'Webhook disabled')}>Disable</Btn>
          )}
          <Btn onClick={enable}>{p.webhook ? 'Replace endpoint' : 'Review webhook'}</Btn>
        </>
      }
    >
      <p className="muted small">
        {p.webhook
          ? p.webhook.host +
            ' · ' +
            (p.webhook.sealed ? 'OS keyring' : 'Session only') +
            ' · ' +
            (p.delivery?.last ? 'Last delivery ' + date(p.delivery.last) : 'Awaiting alerts')
          : 'Disabled. No alert data leaves this computer.'}
      </p>
      {p.delivery?.error && (
        <div className="warn">
          {p.delivery.error} <Btn onClick={() => act('queue.webhook.retry')}>Retry</Btn>
        </div>
      )}
    </Card>
  )
}

function Suggestions() {
  const { p, form, act, go, plot } = useApp()
  if (!p.suggestions?.length) return null
  return (
    <Card title="Research suggestions">
      <div className="stack">
        {p.suggestions.map((item) => (
          <div key={item.id} className="autoCommand stack">
            <div className="row wrap">
              <b>{label(item.kind)}</b>
              <Status value={item.status} />
              <span className="muted small">
                {item.actor} · {ago(item.created)}
              </span>
            </div>
            <p>{item.text}</p>
            <div className="row wrap">
              {item.evidence.map((e, i) => (
                <RunLink key={i} id={e.run_id}>
                  {e.run_id} · {e.metric} {e.value}
                  {e.unit}
                </RunLink>
              ))}
            </div>
            {item.definition && <Json data={item.definition} />}
            <div className="row wrap">
              {item.kind === 'report' && (
                <Btn
                  onClick={() =>
                    plot({
                      runs: [...new Set(item.evidence.map((e) => e.run_id))],
                      metrics: [...new Set(item.evidence.map((e) => e.metric).filter(Boolean))],
                      reportDraft: item.text,
                    })
                  }
                >
                  Prepare report
                </Btn>
              )}
              {item.kind === 'board' && (
                <Btn onClick={() => go('Compare', [...new Set(item.evidence.map((e) => e.run_id))])}>
                  View board
                </Btn>
              )}
              {item.status === 'draft' && (
                <>
                  <Btn onClick={() => act('run.suggestion.review', { id: item.id, accept: false })}>
                    Reject
                  </Btn>
                  <Btn
                    tone="primary"
                    onClick={() =>
                      form(
                        'Accept ' + item.kind,
                        [],
                        () => act('run.suggestion.review', { id: item.id, accept: true }),
                        'Accept',
                        <p>
                          Save this proposal and its recorded evidence in the project. Commands remain drafts.
                        </p>,
                      )
                    }
                  >
                    Review
                  </Btn>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
    </Card>
  )
}
