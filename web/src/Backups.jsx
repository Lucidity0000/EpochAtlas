import React, { useState, useEffect } from 'react'
import {
  Cloud,
  CloudUpload,
  Download,
  HardDrive,
  Database,
  FolderOpen,
  History,
  ShieldCheck,
  RotateCcw,
  Play,
  Pause,
  RotateCw,
  ArrowRight,
  CloudOff,
  SlidersHorizontal,
  Star,
  Archive,
  X,
} from 'lucide-react'
import {
  useApp,
  Btn,
  Card,
  Empty,
  Select,
  CheckBox,
  Title,
  Table,
  Json,
  RunLink,
  CopyButton,
  Modal,
  Form,
  Status,
  IconBtn,
  toggle,
  label,
  date,
  download,
} from './ui.jsx'
import { bytes, metric, best, latest, exact, format } from '../../core/analytics.mjs'
import './backups.css'

const titleOf = (c) => (c.epoch != null ? 'Epoch ' + c.epoch : c.step != null ? 'Step ' + c.step : c.id)
const modes = [
  ['weights', 'Report + weights'],
  ['full', 'Report + full training state'],
  ['report', 'Report only'],
  ['metadata', 'Metadata only'],
  ['custom', 'Custom files'],
]
function Summary({ items }) {
  return (
    <div className="baNumbers">
      {items.map(([label, value, hint]) => (
        <div key={label}>
          <div className="muted small">{label}</div>
          <b>{value}</b>
          {hint && <span className="muted small">{hint}</span>}
        </div>
      ))}
    </div>
  )
}
function Conditions({ plan }) {
  return (
    <>
      {!!plan.missing?.length && (
        <div className="warn">Missing or unavailable · {plan.missing.join(', ')}</div>
      )}
      {plan.warnings?.map((w, i) => (
        <div className="small muted" key={i}>
          {w}
        </div>
      ))}
    </>
  )
}
function Review({ plan }) {
  return (
    <>
      <Summary
        items={[
          ['New files', bytes(plan.bytes)],
          ['Already backed up', bytes(plan.existingBytes)],
          ['Report', bytes(plan.overhead)],
        ]}
      />
      <div className="row wrap">
        {plan.capabilities.map((x) => (
          <span className="tag" key={x}>
            {x}
          </span>
        ))}
      </div>
      <Conditions plan={plan} />
      <details className="baDetails" open={!!plan.files.length && plan.files.length <= 5}>
        <summary>Included files ({plan.files.length})</summary>
        <div className="baScroll">
          <Table
            headers={['File', 'Run', 'Content', 'Size', 'Transfer']}
            rows={plan.files.map((f) => [
              <div className="baWrap" title={f.path}>
                {f.name}
                <div className="small muted">{f.path}</div>
              </div>,
              f.run,
              label(f.role),
              bytes(f.size),
              f.existing ? 'Verified' : 'New',
            ])}
            empty="Only the report will transfer."
          />
        </div>
      </details>
      <details className="baDetails">
        <summary>Review report and notes</summary>
        <div className="baScroll">
          <Json data={plan.report} />
        </div>
      </details>
    </>
  )
}
function DesktopSignIn({ close, connected }) {
  const { p, act, call } = useApp()
  const [id, setId] = useState(''),
    [secret, setSecret] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const [destination, setDestination] = useState(
    p.drive?.provider === 'google' ? p.drive.destination : 'root',
  )
  async function importClient(event) {
    const file = event.target.files[0]
    event.target.value = ''
    if (!file) return
    try {
      if (file.size > 65536) throw Error()
      const { installed } = JSON.parse(await file.text())
      if (!installed?.client_id || !installed.client_secret) throw Error()
      setId(installed.client_id)
      setSecret(installed.client_secret)
      setError('')
    } catch {
      setError('Choose a desktop OAuth client JSON file downloaded from Google Cloud.')
    }
  }
  async function start(e) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const data = await act(
        'drive.oauth',
        { clientId: id, clientSecret: secret, destination },
        'Google Drive connected',
      )
      connected(data)
      close()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  const cancel = () => {
    if (busy) call('drive.oauth.cancel')
    close()
  }
  return (
    <Modal title="Sign in with Google Drive" close={cancel}>
      <p>
        Use a Google Desktop OAuth client with the Drive API enabled. Your browser will ask for access to
        app-created or selected files only.
      </p>
      <label className="btn baImport">
        Import desktop client JSON
        <input disabled={busy} type="file" accept="application/json,.json" onChange={importClient} />
      </label>
      <form onSubmit={start} className="stack">
        <label>
          Desktop client ID
          <input
            autoComplete="off"
            value={id}
            disabled={busy}
            onChange={(e) => setId(e.target.value)}
            required
          />
        </label>
        <label>
          Client secret
          <input
            autoComplete="new-password"
            type="password"
            value={secret}
            disabled={busy}
            onChange={(e) => setSecret(e.target.value)}
            required
          />
        </label>
        <label>
          Private Drive folder ID
          <input
            value={destination}
            disabled={busy}
            onChange={(e) => setDestination(e.target.value)}
            required
          />
        </label>
        <p className="muted small">
          Use root for My Drive. The system credential store protects the refresh token. Disconnect to forget
          it on this computer.
        </p>
        {error && (
          <div className="warn" role="alert">
            {error}
          </div>
        )}
        <div className="row end">
          <Btn onClick={cancel}>Cancel</Btn>
          <Btn type="submit" tone="primary" disabled={busy}>
            {busy ? 'Waiting for browser…' : 'Continue in browser'}
          </Btn>
        </div>
      </form>
    </Modal>
  )
}

function Connection({ account, setAccount }) {
  const [signIn, begin] = useState(false)
  const { p, form, act } = useApp()
  function connect(google) {
    form(
      google ? 'Connect Google Drive' : 'Use a local archive folder',
      google
        ? [
            [
              'destination',
              'Google Drive folder ID',
              'input',
              p.drive?.provider === 'google' ? p.drive.destination : 'root',
              null,
              true,
            ],
            ['token', 'OAuth access token', 'password', '', 'drive.file access', true],
          ]
        : [
            [
              'destination',
              'Archive folder',
              'path',
              p.drive?.provider === 'local' ? p.drive.destination : '',
              null,
              true,
            ],
          ],
      async (d) =>
        setAccount(
          await act(
            'drive.connect',
            { ...d, provider: google ? 'google' : 'local' },
            'Destination connected',
          ),
        ),
      'Connect',
      <div className="muted">
        {google
          ? 'Provide a short-lived Google OAuth token scoped to drive.file. Use root or a folder your OAuth app can access. Credentials stay in memory until disconnect or restart.'
          : 'Choose an existing directory on an independent drive. Verified backups use a private .mlm-archive directory inside it.'}
      </div>,
    )
  }
  const connected = account?.connected
  return (
    <Card>
      <div className="row wrap">
        <div className="baHeader grow">
          <span className="glyph blue">
            {p.drive?.provider === 'local' ? <HardDrive size={19} /> : <Cloud size={19} />}
          </span>
          <div>
            <h2>
              {connected
                ? account.account
                : p.drive
                  ? 'Reconnect destination'
                  : 'Choose a backup destination'}
            </h2>
            <div className="muted small baWrap">
              {connected
                ? [
                    account.destination,
                    account.available != null ? bytes(account.available) + ' available' : null,
                    account.used != null ? bytes(account.used) + ' used' : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : account?.error ||
                  'Preview storage costs offline. Files stay in place until you start a backup.'}
            </div>
          </div>
        </div>
        {p.drive && (
          <Btn
            icon={CloudOff}
            onClick={() => act('drive.disconnect', {}, 'Disconnected. Your local history is preserved.')}
          >
            Disconnect
          </Btn>
        )}
        {!connected && (
          <>
            <Btn icon={FolderOpen} onClick={() => connect(false)}>
              Local folder
            </Btn>
            <Btn icon={Cloud} onClick={() => connect(true)}>
              {account?.desktopOAuth ? 'Access token' : 'Google Drive'}
            </Btn>
            {account?.desktopOAuth && (
              <Btn tone="primary" icon={Cloud} onClick={() => begin(true)}>
                Sign in with Google
              </Btn>
            )}
            {signIn && <DesktopSignIn close={() => begin(false)} connected={setAccount} />}
          </>
        )}
      </div>
    </Card>
  )
}
function TransferList() {
  const { p, act, form, show } = useApp()
  if (!p.transfers.length) return null
  function control(t, action) {
    return act('drive.control', { id: t.id, action }, label(action) + ' requested')
  }
  return (
    <Card title="Transfers" className="flush">
      <Table
        headers={['Operation', 'Progress', 'Status', 'Actions']}
        rows={p.transfers.toReversed().map((t) => [
          <div className="baWrap">
            <button
              className="link"
              onClick={() => show({ type: 'json', title: 'Transfer details', data: t })}
            >
              {label(t.kind)} · {date(t.created)}
            </button>
            <div className="small muted">
              {t.file} {t.fileProgress != null && bytes(t.fileProgress) + ' / ' + bytes(t.fileTotal)}
            </div>
          </div>,
          <div className="baProgress">
            <progress value={t.progress || 0} max={t.total || 1} />
            <span className="muted small">
              {bytes(t.progress)} / {bytes(t.total)}
            </span>
          </div>,
          <div className="baWrap">
            <Status value={t.status} />
            {t.error && <div className="small">{t.error}</div>}
            {t.status === 'running' && <div className="small muted">{label(t.phase)}</div>}
          </div>,
          <div className="row">
            {t.status === 'running' && (
              <IconBtn icon={Pause} title="Pause transfer" onClick={() => control(t, 'pause')} />
            )}
            {t.status === 'paused' && (
              <IconBtn icon={Play} title="Resume transfer" onClick={() => control(t, 'resume')} />
            )}
            {t.status === 'failed' && (
              <Btn icon={RotateCw} onClick={() => control(t, 'retry')}>
                Retry
              </Btn>
            )}
            {!['completed', 'canceled'].includes(t.status) && (
              <IconBtn
                title="Cancel transfer"
                icon={X}
                onClick={() =>
                  form(
                    'Cancel transfer',
                    [],
                    () => control(t, 'cancel'),
                    'Cancel transfer',
                    <p>Partial archive parts will be retained. Your original files will stay in place.</p>,
                  )
                }
              />
            )}
            {t.status === 'completed' && t.verified && (
              <span className="row">
                <ShieldCheck size={15} />
                Verified
              </span>
            )}
          </div>,
        ])}
      />
    </Card>
  )
}
function useArchiveRestore() {
  const { act, call, form } = useApp()
  return function restore(a, checkpoints) {
    form(
      'Restore archive',
      [
        ['base', 'Parent folder', 'path', '', null, true],
        ['folder', 'New folder name', 'input', 'restore-' + a.id.slice(0, 8), null, true],
      ],
      async ({ base, folder }) => {
        if (!folder.trim() || folder === '.' || folder === '..' || /[\\/:]/.test(folder))
          throw Error('Choose a new folder name')
        const args = {
          archive: a.id,
          checkpoints,
          destination: base + (base.includes('\\') ? '\\' : '/') + folder,
        }
        const plan = await call('drive.restore.preview', args)
        if (plan.missing.length) throw Error('Missing dependencies: ' + plan.missing.join(', '))
        if (plan.bytes > plan.available) throw Error('The selected drive does not have enough free space')
        form(
          'Confirm restore',
          [],
          () => act('drive.restore', { ...args, confirm: true }, 'Restore started'),
          'Restore verified files',
          <>
            <Summary
              items={[
                ['Required', bytes(plan.bytes)],
                ['Available', bytes(plan.available)],
                ['Files', plan.files.length],
              ]}
            />
            <p className="baWrap">New folder · {plan.destination}</p>
            <p>Each file will be staged and verified before use. An existing file will stop the restore.</p>
            <div className="baScroll">
              <Table headers={['Name', 'Size']} rows={plan.files.map((f) => [f.relative, bytes(f.size)])} />
            </div>
          </>,
        )
      },
      'Preview restore',
    )
  }
}
function Archives() {
  const { p, show } = useApp()
  const restore = useArchiveRestore()
  return (
    <Card title="Archive history" className="flush">
      <Table
        headers={['Archive', 'Created', 'Size', 'Status', 'Destination', 'Actions']}
        rows={p.archives.toReversed().map((a) => [
          <button
            className="link"
            onClick={() => show({ type: 'json', title: 'Verified manifest', data: a })}
          >
            {a.name}
          </button>,
          date(a.created),
          bytes(a.bytes),
          a.verified ? 'Verified' : 'Catalog only',
          <div className="baWrap">{a.drive.destination}</div>,
          <div className="row">
            <Btn icon={Download} onClick={() => restore(a)}>
              Restore
            </Btn>
            <Btn
              icon={Archive}
              onClick={() =>
                download(
                  'receipt-' + a.id + '.json',
                  JSON.stringify({ id: a.id, object: a.object }, null, 2),
                  'application/json',
                )
              }
            >
              Export receipt
            </Btn>
          </div>,
        ])}
        empty="Once a backup passes all checks, you can restore it here."
      />
    </Card>
  )
}
function ReportPreview({ data }) {
  return (
    <>
      <div className="small muted">
        {data.name} · {data.account}
      </div>
      <iframe
        sandbox=""
        title="Frozen Drive report"
        srcDoc={data.html}
        style={{ height: 320, border: '1px solid var(--border)', background: 'white', borderRadius: 8 }}
      />
      <details>
        <summary>Inspect HTML source</summary>
        <Json data={data.html} />
      </details>
    </>
  )
}
function DriveReports({ request, ready, account }) {
  const { p, call, form, act, show } = useApp()
  const [notes, setNotes] = useState(false)
  if (p.drive?.provider !== 'google' && !p.reports?.length) return null
  const connected = account?.provider === 'google' && account.connected
  async function save() {
    const selection = { ...request, include: 'report', notes }
    const data = await call('drive.publish.preview', selection)
    form(
      'Review standalone report',
      [],
      () =>
        act(
          'drive.publish',
          { ...selection, confirm: true, fingerprint: data.fingerprint },
          'Private report saved to My Drive',
        ),
      'Save private report',
      <>
        <p>Only this HTML file will be saved in the root of My Drive. Nobody will be granted access.</p>
        <ReportPreview data={data} />
      </>,
    )
  }
  function share(r) {
    form(
      'Share one Drive report',
      [['recipient', 'Recipient email', 'input', '', 'researcher@example.com', true]],
      async ({ recipient }) => {
        const request = { id: r.id, recipient }
        const data = await call('drive.share.preview', request)
        form(
          'Review read-only access',
          [],
          () =>
            act(
              'drive.share',
              { ...request, confirm: true, fingerprint: data.fingerprint },
              'Read-only permission granted',
            ),
          'Grant read-only access',
          <>
            <div className="warn">
              Grant {data.recipient} read-only access to this HTML report. The app requests no email
              notification. The archive, project and checkpoints stay private.
            </div>
            <ReportPreview data={data} />
          </>,
        )
      },
      'Review access',
    )
  }
  return (
    <Card title="Standalone Drive reports">
      <div className="stack">
        <div className="row wrap">
          <p className="grow muted small">
            Save the selected measurements as a separate HTML report. Review sharing permissions after saving.
          </p>
          <CheckBox checked={notes} change={() => setNotes(!notes)}>
            Include briefs and notes
          </CheckBox>
          <Btn icon={CloudUpload} disabled={!ready || !connected} onClick={save}>
            Preview report
          </Btn>
        </div>
        {!!p.reports?.length && (
          <Table
            headers={['File', 'Created', 'Access grants', 'Actions']}
            rows={p.reports.toReversed().map((r) => [
              <button
                className="link"
                onClick={() => show({ type: 'json', title: 'Report and permission history', data: r })}
              >
                {r.name}
              </button>,
              date(r.created),
              r.grants.length,
              <div className="row">
                <CopyButton text={'https://drive.google.com/file/d/' + r.object.id + '/view'} />
                <Btn disabled={!connected} onClick={() => share(r)}>
                  Share
                </Btn>
              </div>,
            ])}
          />
        )}
      </div>
    </Card>
  )
}

function SyncControls({ account }) {
  const { p, call, act, form, show } = useApp()
  const status = p.catalogSync
  const origin = p.portable?.origin || p.id
  const unresolved = p.runs.filter((r) =>
    r.checkpoints.some((c) => c.files.some((f) => f.status !== 'local' && f.sha256)),
  )
  function configure() {
    form(
      'Link project revisions',
      [['origin', 'Project sync ID', 'input', origin, null, true]],
      async (args) => {
        const data = await call('drive.sync.preview', args)
        form(
          'Review automatic metadata exchange',
          [
            [
              'approve',
              'I approve syncing these records and future metadata edits in this project.',
              'check',
            ],
          ],
          async (d) => {
            if (!d.approve)
              throw Error('Review the metadata and destination before enabling synchronization.')
            await act(
              'drive.sync.enable',
              { ...args, confirm: true, fingerprint: data.fingerprint },
              'Metadata synchronization enabled',
            )
          },
          'Enable sync',
          <>
            <p>
              Exchange catalog revisions with {data.destination} every minute while the app is open. Records
              include measurements, notes, filenames, checksums and scalar configuration. Model files stay
              where they are.
            </p>
            <Summary
              items={[
                ['Runs', data.report.runs.length],
                ['Notes', data.report.notes.length],
                ['Remote revisions', data.revisions],
              ]}
            />
            <details open>
              <summary>Outgoing metadata</summary>
              <div className="baScroll">
                <Json data={data.report} />
              </div>
            </details>
          </>,
        )
      },
      'Preview exchange',
      <p>
        Keep this ID to link another computer. To join an existing project, paste its ID into an empty project
        connected to the same archive.
      </p>,
    )
  }
  function map() {
    form(
      'Map existing local files',
      [
        ['run', 'Run', unresolved.map((r) => [r.id, r.id + ' · ' + (r.name || r.experiment)])],
        ['root', 'Search this folder only', 'path', '', null, true],
      ],
      async (args) => {
        const plan = await call('drive.map.preview', args)
        if (!plan.matches.length)
          throw Error(
            'No unique checksum matches. ' +
              plan.ambiguous.length +
              ' ambiguous files and ' +
              plan.missing.length +
              ' missing.',
          )
        form(
          'Confirm local references',
          [],
          () =>
            act(
              'drive.map',
              { ...args, fingerprint: plan.fingerprint, confirm: true },
              'Verified references linked',
            ),
          'Link verified files',
          <>
            <Summary
              items={[
                ['Verified', plan.matches.length],
                ['Ambiguous', plan.ambiguous.length],
                ['Missing', plan.missing.length],
              ]}
            />
            <p>Only these local paths will be attached. No files will be copied or moved.</p>
            <div className="baScroll">
              <Table
                headers={['File', 'Local path', 'Size']}
                rows={plan.matches.map((m) => [
                  m.expected,
                  <div className="baWrap">{m.path}</div>,
                  bytes(m.size),
                ])}
              />
            </div>
            {(plan.missing.length > 0 || plan.ambiguous.length > 0) && (
              <Json data={{ missing: plan.missing, ambiguous: plan.ambiguous }} />
            )}
          </>,
        )
      },
      'Find matches',
      <p>
        Verify files by size and content. Symbolic links and hidden directories are skipped. Duplicate matches
        require a narrower root.
      </p>,
    )
  }
  return (
    <Card
      title="Metadata sync"
      actions={
        <div className="row wrap">
          {status?.enabled ? (
            <>
              <Btn icon={Pause} onClick={() => act('drive.sync.disable', {}, 'Automatic sync paused')}>
                Pause
              </Btn>
              <Btn
                disabled={!account?.connected}
                icon={RotateCw}
                onClick={() => act('drive.sync.now', {}, 'Revisions checked')}
              >
                Sync now
              </Btn>
            </>
          ) : (
            <Btn disabled={!account?.connected} icon={Cloud} onClick={configure}>
              Link revisions
            </Btn>
          )}
          {unresolved.length > 0 && (
            <Btn icon={FolderOpen} onClick={map}>
              Map local files
            </Btn>
          )}
        </div>
      }
    >
      <div className="stack">
        <div className="row wrap">
          <div className="grow">
            <b>{status?.status || 'Disabled'}</b>
            <p className="small muted">
              {status?.last
                ? 'Checked ' +
                  date(status.last.at) +
                  ' · ' +
                  status.last.sent +
                  ' sent · ' +
                  status.last.received +
                  ' received'
                : 'Connect the same private archive on another computer to exchange immutable catalog revisions.'}
            </p>
          </div>
          <div className="row">
            <span className="small muted">Project sync ID</span>
            <code>{origin}</code>
            <CopyButton text={origin} />
          </div>
        </div>
        {(p.portable || p.rootMappings) && (
          <div className="row wrap">
            <button
              className="link"
              onClick={() =>
                show({
                  type: 'json',
                  title: 'Device mappings and revisions',
                  data: {
                    revisions: p.portable?.revisions,
                    removed: p.portable?.deletions,
                    mappings: p.rootMappings,
                  },
                })
              }
            >
              Review revision history and local mappings
            </button>
            {!!p.portable?.deletions?.length && (
              <span className="small muted">
                {p.portable.deletions.length} remote removals retained for review
              </span>
            )}
          </div>
        )}
      </div>
    </Card>
  )
}

function Recovery() {
  const { p, form, call, act, show } = useApp()
  const conflicts = p.portable?.conflicts || []
  async function inspect(e) {
    const f = e.currentTarget.files[0]
    e.currentTarget.value = ''
    if (!f) return
    if (f.size > 8 * 1024 * 1024) throw Error('Choose an exported archive receipt')
    const manifest = JSON.parse(await f.text())
    const plan = await call('drive.recover.preview', { manifest })
    form(
      'Review catalog recovery',
      [],
      () =>
        act(
          'drive.recover',
          { manifest, confirm: true, fingerprint: plan.fingerprint },
          'Catalog imported. Weights stay in the archive.',
        ),
      'Merge catalog',
      <>
        <p>
          {plan.name} · {plan.project}
        </p>
        <Summary
          items={[
            ['Runs', plan.runs],
            ['Notes', plan.notes],
            ['Archives', plan.archives],
          ]}
        />
        <p>
          Only catalog records and remote references will be imported. Download models when needed. Each
          restored file will be checked against the saved manifest.
        </p>
        {!!plan.conflicts && (
          <div className="warn">
            {plan.conflicts} conflicting edits need a decision. Both versions will remain available.
          </div>
        )}
        {!!plan.missing.length && (
          <div className="warn">{plan.missing.length} linked archives are unavailable.</div>
        )}
      </>,
    )
  }
  function resolve(c) {
    form(
      'Resolve revisions',
      [
        [
          'choice',
          'Keep this revision',
          [
            ['local', 'Local'],
            ['remote', 'Imported'],
          ],
        ],
      ],
      (d) =>
        act(
          'drive.resolve',
          { id: c.id, choice: d.choice },
          'Revision selected. Both versions are retained.',
        ),
      'Resolve',
      <>
        <h3>Local revision</h3>
        <Json data={c.local} />
        <h3>Imported revision</h3>
        <Json data={c.remote} />
      </>,
    )
  }
  return (
    <Card
      title="Portable catalog"
      actions={
        <label className="btn baImport">
          <Database size={16} />
          Import receipt
          <input
            type="file"
            aria-label="Import archive receipt"
            accept="application/json,.json"
            onChange={inspect}
          />
        </label>
      }
    >
      <p className="muted small">
        Export a receipt from an archive above. On the other machine, open an empty project, connect the same
        storage and import the receipt. Use the original project to merge later revisions.
      </p>
      {!!conflicts.length && (
        <Table
          headers={['Revision', 'Created', 'Status']}
          rows={conflicts.map((c) => [
            <button
              className="link"
              onClick={() => show({ type: 'json', title: 'Revision history', data: c })}
            >
              {label(c.kind)} · {c.local.id}
            </button>,
            date(c.created),
            c.resolution ? (
              'Kept ' + c.resolution.choice
            ) : (
              <Btn onClick={() => resolve(c)}>Review conflict</Btn>
            ),
          ])}
        />
      )}
    </Card>
  )
}

function Rules() {
  const { p, act, call, form } = useApp()
  function configure() {
    const s = p.backupRule?.settings || {}
    form(
      'Automatic backup rule',
      [
        ['include', 'Content', modes.slice(0, 2).concat([modes[3]]), s.include || 'metadata'],
        [
          'select',
          'Checkpoint choice for model backups',
          ['starred', 'latest', 'best', 'threshold'],
          s.select,
        ],
        ['metric', 'Selection metric', p.metrics.map((m) => [m.key, m.name]), s.metric || p.metric],
        ['threshold', 'Metric threshold', 'number', s.threshold],
        [
          'exclusions',
          'Excluded run IDs, checkpoint IDs or path fragments',
          'tags',
          s.exclusions?.join(', '),
        ],
        ['budget', 'Archive budget', 'input', s.budget, 'e.g. 250GB'],
        ['bandwidth', 'Bandwidth limit in bytes / second', 'number', s.bandwidth],
        ['quietStart', 'Quiet hours start (0–23)', 'number', s.quietStart],
        ['quietEnd', 'Quiet hours end (0–23)', 'number', s.quietEnd],
        ['pauseDuringTraining', 'Wait for training to finish', 'check', s.pauseDuringTraining ?? true],
      ],
      async (settings) => {
        const plan = await call('drive.policy.preview', { settings })
        form(
          'Review automatic backups',
          [],
          () =>
            act(
              'drive.policy.enable',
              { settings, ruleFingerprint: plan.ruleFingerprint, confirm: true },
              'Backup rule enabled',
            ),
          'Enable rule',
          <>
            <p>
              Check every minute while the application is open. New runs need another review. This rule can
              only back up to {plan.destination}.
            </p>
            <Review plan={plan} />
          </>,
        )
      },
      'Preview rule',
    )
  }
  return (
    <div className="row wrap">
      <div className="grow">
        <h2>Automatic backups</h2>
        <div className="small muted">
          {p.backupRule
            ? label(p.backupRule.settings.include) + ' · ' + p.backupRule.status
            : 'Disabled · Verified copies always preserve the originals.'}
        </div>
      </div>
      {p.backupRule && (
        <Btn onClick={() => act('drive.policy.disable', {}, 'Automatic backups disabled')}>Disable</Btn>
      )}
      <Btn icon={SlidersHorizontal} disabled={!p.drive} onClick={configure}>
        Configure rule
      </Btn>
    </div>
  )
}
function ArchiveMode({ include, mode, roles, setRoles }) {
  return (
    <>
      <Select
        options={modes}
        value={include}
        onChange={(e) => mode(e.target.value)}
        aria-label="Archive content"
      />
      {include === 'custom' && (
        <div className="row wrap">
          {['weights', 'state', 'config', 'tokenizer', 'source', 'data', 'log', 'other'].map((r) => (
            <CheckBox key={r} checked={roles.includes(r)} change={() => setRoles(toggle(roles, r))}>
              {label(r)}
            </CheckBox>
          ))}
        </div>
      )}
    </>
  )
}
function useArchivePlan(param) {
  const { p, call } = useApp()
  const [include, mode] = useState(param?.include || 'weights'),
    [roles, setRoles] = useState(param?.roles || ['weights'])
  const allCP = p.runs.flatMap((r) => r.checkpoints.map((c) => c.id))
  const initial = param?.checkpoints?.length
    ? param.checkpoints
    : p.runs
        .filter((r) => !param?.runs?.length || param.runs.includes(r.id))
        .flatMap((r) => r.checkpoints.map((c) => c.id))
  const [selected, choose] = useState(initial)
  const [runs, setRuns] = useState(
    param?.checkpoints?.length
      ? p.runs.filter((r) => r.checkpoints.some((c) => initial.includes(c.id))).map((r) => r.id)
      : param?.runs?.length
        ? param.runs
        : p.runs.map((r) => r.id),
  )

  const [plan, setPlan] = useState(),
    [error, setError] = useState('')
  const metadata = ['metadata', 'report'].includes(include)
  const limited = selected.length && (!metadata || selected.length < allCP.length)
  const filtered = metadata
    ? runs
    : p.runs.filter((r) => r.checkpoints.some((c) => selected.includes(c.id))).map((r) => r.id)
  const request = { runs: filtered, checkpoints: limited ? selected : [], include, roles }
  const ready = metadata ? runs.length > 0 || !p.runs.length : selected.length > 0
  useEffect(() => {
    let active = true
    setError('')
    setPlan(null)
    if (ready) {
      call('drive.preview', request)
        .then((data) => {
          if (active) setPlan(data)
        })
        .catch((e) => {
          if (active) setError(e.message)
        })
    }
    return () => {
      active = false
    }
  }, [JSON.stringify(request), p.updated, ready])

  return {
    allCP,
    include,
    mode,
    roles,
    setRoles,
    selected,
    choose,
    runs,
    setRuns,
    request,
    ready,
    error,
    plan,
    metadata,
  }
}

// The chart stays mounted, including its zoom range and unsaved selections.
// Transfers are only available after leaving this read-only preview and
// reviewing the current manifest on the destination page.
export function ArchiveEstimate() {
  const { modal, close, go } = useApp()
  const { include, mode, roles, setRoles, selected, runs, ready, error, plan } = useArchivePlan(modal)
  return (
    <Modal title="Backup preview" close={close} wide>
      <div className="row spread wrap">
        <div className="grow">
          <h3>
            {selected.length} {selected.length === 1 ? 'checkpoint' : 'checkpoints'} · {runs.length}{' '}
            {runs.length === 1 ? 'run' : 'runs'}
          </h3>
          <p className="muted small">Estimate only. No transfer has started.</p>
        </div>
        <ArchiveMode {...{ include, mode, roles, setRoles }} />
      </div>
      {!!selected.length && (
        <div className="row wrap">
          {selected.slice(0, 8).map((id) => (
            <span key={id} className="tag">
              {id}
            </span>
          ))}
          {selected.length > 8 && <small>and {selected.length - 8} more</small>}
        </div>
      )}
      {!ready ? (
        <Empty>No checkpoints in this selection. Choose a report or metadata.</Empty>
      ) : error ? (
        <div className="warn">{error}</div>
      ) : !plan ? (
        <Empty>Preparing preview…</Empty>
      ) : (
        <Review plan={plan} />
      )}
      <div className="row end wrap">
        <Btn onClick={close}>Close preview</Btn>
        <Btn
          icon={ArrowRight}
          tone="primary"
          disabled={!ready || !!error || !plan}
          onClick={() => go('Drive backups', { include, roles, checkpoints: selected, runs })}
        >
          Continue to Drive backups
        </Btn>
      </div>
    </Modal>
  )
}

export function Backups() {
  const { p, param, call, act, form, go } = useApp()
  const [account, setAccount] = useState()
  const {
    allCP,
    include,
    mode,
    roles,
    setRoles,
    selected,
    choose,
    runs,
    setRuns,
    request,
    ready,
    error,
    plan,
    metadata,
  } = useArchivePlan(param)
  useEffect(() => {
    call('drive.status').then(setAccount)
  }, [JSON.stringify(p.drive), p.archives.length])
  const m = metric(p)
  function selectCP(c, r) {
    const ids = toggle(selected, c.id)
    choose(ids)
    const any = r.checkpoints.some((cp) => ids.includes(cp.id))
    if (any !== runs.includes(r.id)) setRuns(toggle(runs, r.id))
  }
  function selectRun(r) {
    const ids = r.checkpoints.map((c) => c.id)
    const enabled = runs.includes(r.id)
    setRuns(toggle(runs, r.id))
    choose(enabled ? selected.filter((id) => !ids.includes(id)) : [...new Set([...selected, ...ids])])
  }
  function start() {
    form(
      'Review backup',
      [['review', 'I reviewed the selected files and report for private data.', 'check']],
      async (data) => {
        if (!data.review) throw Error('Review the contents before starting a transfer')
        await act(
          'drive.backup',
          { ...request, fingerprint: plan.fingerprint, confirm: true },
          'Backup started',
        )
      },
      'Start backup',
      <>
        <p className="baWrap">Destination · {plan.destination}</p>
        <Review plan={plan} />
      </>,
    )
  }
  const simulated = plan?.files.some(
    (f) =>
      p.example &&
      p.runs.some((r) => r.checkpoints.some((c) => c.files.some((v) => v.demo && v.id === f.id))),
  )
  return (
    <>
      <Title
        name="Drive backups"
        subtitle="Select a preservation set, review its contents and keep a verified copy."
      >
        <Btn icon={HardDrive} onClick={() => go('Disk map')}>
          Disk map
        </Btn>
      </Title>
      <Connection account={account} setAccount={setAccount} />
      <div className="baColumns">
        <Card
          title="Selection"
          actions={
            <div className="row">
              <button
                className="link"
                onClick={() => {
                  choose(allCP)
                  setRuns(p.runs.map((r) => r.id))
                }}
              >
                All
              </button>
              <button
                className="link"
                onClick={() => {
                  choose([])
                  setRuns([])
                }}
              >
                Clear
              </button>
            </div>
          }
        >
          <div className="stack">
            <ArchiveMode {...{ include, mode, roles, setRoles }} />
            <div className="baScroll baSelection">
              {p.runs.map((r) => (
                <div className="baRun" key={r.id}>
                  <CheckBox checked={runs.includes(r.id)} change={() => selectRun(r)}>
                    <b>{r.id}</b> {r.name || r.experiment}
                  </CheckBox>
                  {r.checkpoints.map((c) => (
                    <div className="row spread" key={c.id}>
                      <CheckBox checked={selected.includes(c.id)} change={() => selectCP(c, r)}>
                        {titleOf(c)} {c.starred && <Star size={13} />}
                      </CheckBox>
                      <div className="row small">
                        {best(r, m)?.id === c.id && <span className="tag">Best</span>}
                        {latest(r)?.id === c.id && <span className="muted">Latest</span>}
                        {format(exact(r, c, m.key), m)}
                      </div>
                    </div>
                  ))}
                </div>
              ))}
              {!p.runs.length && <Empty>Import a run or save project metadata.</Empty>}
            </div>
          </div>
        </Card>
        <Card
          title="Archive preview"
          actions={<span className="tag">{metadata ? 'No weights' : selected.length + ' checkpoints'}</span>}
        >
          <div className="stack">
            {!ready ? (
              <Empty>Select {metadata ? 'a run' : 'at least one checkpoint'} to review a backup.</Empty>
            ) : error ? (
              <div className="warn">{error}</div>
            ) : !plan ? (
              <Empty>Preparing preview…</Empty>
            ) : (
              <>
                <Review plan={plan} />
                {simulated && (
                  <div className="small muted">
                    Example model files are simulated. Switch to Report only to make a real backup.
                  </div>
                )}
                <div className="row wrap spread">
                  <span className="muted small">
                    {plan.available != null ? bytes(plan.available) + ' available' : 'Quota unavailable'}
                  </span>
                  <Btn
                    tone="primary"
                    icon={CloudUpload}
                    onClick={start}
                    disabled={
                      simulated ||
                      !plan.connected ||
                      !!plan.missing.length ||
                      (plan.available != null && plan.available < plan.bytes + plan.overhead)
                    }
                  >
                    Review backup
                  </Btn>
                </div>
              </>
            )}
          </div>
        </Card>
      </div>
      <TransferList />
      <Archives />
      <DriveReports request={request} ready={ready} account={account} />
      <SyncControls account={account} />
      <Recovery />
      <Card>
        <Rules />
      </Card>
    </>
  )
}

const mapColors = ['#547bdd', '#7961cb', '#218d89', '#ca7942', '#377baf', '#b55d8a', '#657c9e']
const sumSize = (rows) => rows.reduce((n, d) => n + (d.file.size || 0), 0)
const distinct = (rows) => [...new Map(rows.map((d) => [d.file.identity || d.file.id, d])).values()]
function partition(groups, x = 0, y = 0, w = 100, h = 100) {
  const total = groups.reduce((n, g) => n + g.size, 0)
  if (!total) return []
  if (groups.length === 1) return [{ ...groups[0], x, y, w, h }]
  let cut = 1,
    part = groups[0].size
  while (cut < groups.length - 1 && part < total * 0.45) part += groups[cut++].size
  const ratio = part / total
  if (w * 2.8 > h)
    return [
      ...partition(groups.slice(0, cut), x, y, w * ratio, h),
      ...partition(groups.slice(cut), x + w * ratio, y, w * (1 - ratio), h),
    ]
  return [
    ...partition(groups.slice(0, cut), x, y, w, h * ratio),
    ...partition(groups.slice(cut), x, y + h * ratio, w, h * (1 - ratio)),
  ]
}
const byOptions = [
  ['run', 'Run'],
  ['experiment', 'Experiment'],
  ['checkpoint', 'Checkpoint'],
  ['role', 'File type'],
  ['location', 'Location'],
  ['machine', 'Machine'],
  ['volume', 'Volume'],
  ['distribution', 'WSL distribution'],
  ['status', 'Availability'],
]
function diskRows(p) {
  const rows = []
  for (const r of p.runs) {
    const add = (file, c) =>
      rows.push({
        file,
        run: r.id,
        experiment: r.experiment,
        checkpoint: c?.id,
        role: file.role,
        location: r.location,
        machine: file.machine,
        volume: file.volume,
        distribution: file.distribution,
        status: file.status || 'unknown',
      })
    r.files.forEach((f) => add(f))
    r.checkpoints.forEach((c) =>
      c.files.forEach((f) => {
        add(f, c)
        if (f.quarantine && f.status === 'drive')
          add(
            {
              ...f,
              path: f.quarantine,
              role: 'Quarantined copy',
              status: 'local',
              verified: false,
              id: f.id + '-held',
            },
            c,
          )
        const retained = f.original || f.alternative
        if (retained) add({ ...retained, role: 'Retained copy', id: f.id + '-retained' }, c)
      }),
    )
  }
  return rows
}
function SortHead({ sort, setSort, field, children }) {
  return (
    <button onClick={() => setSort([field, sort[0] === field ? -sort[1] : 1])}>
      {children}
      {sort[0] === field ? (sort[1] === 1 ? ' ↑' : ' ↓') : ''}
    </button>
  )
}
function FileTable({ rows }) {
  const { openCP, show } = useApp()
  const [sort, setSort] = useState(['size', -1]),
    [page, setPage] = useState(0)
  const [key, direction] = sort
  const by = (r) => r[key] ?? r.file[key] ?? ''
  const sorted = rows.toSorted(
    (a, b) => direction * String(by(a)).localeCompare(String(by(b)), undefined, { numeric: true }),
  )
  const headers = ['name', 'run', 'checkpoint', 'role', 'size', 'status'].map((k) => (
    <SortHead field={k} sort={sort} setSort={setSort}>
      {k === 'name' ? 'File' : label(k)}
    </SortHead>
  ))
  return (
    <>
      <Table
        headers={headers}
        rows={sorted.slice(page * 25, (page + 1) * 25).map(({ file: f, run, checkpoint }) => [
          <div className="baWrap">
            <button className="link" onClick={() => show({ type: 'json', title: f.name, data: f })}>
              {f.name}
            </button>
            <div className="small muted">{f.path}</div>
          </div>,
          <RunLink id={run} />,
          checkpoint ? (
            <button className="link" onClick={() => openCP(run, checkpoint)}>
              {checkpoint}
            </button>
          ) : (
            '—'
          ),
          label(f.role),
          bytes(f.size),
          <div>
            {label(f.status)} {f.verified && <ShieldCheck size={14} />}
          </div>,
        ])}
        empty="No files match your search."
      />
      {rows.length > 25 && (
        <div className="row end">
          <Btn disabled={!page} onClick={() => setPage(page - 1)}>
            Previous
          </Btn>
          {page + 1} of {Math.ceil(rows.length / 25)}
          <Btn disabled={(page + 1) * 25 >= rows.length} onClick={() => setPage(page + 1)}>
            Next
          </Btn>
        </div>
      )}
    </>
  )
}
function Budget() {
  const { p, call, act, form, show } = useApp()
  const rule = p.offloadRule
  const restore = useArchiveRestore()
  const history = (p.quarantine || []).filter((x) => x.automated)
  function configure() {
    form(
      'Local storage budget',
      [
        ['budget', 'Project storage target', 'input', rule?.settings.budget || '300GB', '300GB', true],
        ['days', 'Minimum days since last run activity', 'number', rule?.settings.days ?? 30, null, true],
        [
          'protect',
          'Additional tags to preserve',
          'tags',
          rule?.settings.protect?.join(', ') || 'published,important',
        ],
      ],
      async (settings) => {
        const plan = await call('storage.budget.preview', settings)
        const eligible = plan.items.filter((i) => i.eligible)
        const details = (
          <div className="stack">
            <Summary
              items={[
                ['Local storage', bytes(plan.total)],
                ['Potential savings', bytes(plan.release)],
                ['Shortfall', bytes(plan.shortfall)],
                ['Restore transfer', bytes(plan.restoreBytes)],
              ]}
            />
            {!!plan.uncertain && (
              <p className="muted small">
                Physical allocation is uncertain for {bytes(plan.uncertain)}. The projection uses file size
                for these entries.
              </p>
            )}
            {plan.shortfall > 0 && (
              <div className="warn">
                The target cannot be met safely. No files will be removed. Adjust the budget, back up more
                checkpoints or migrate verified copies.
              </div>
            )}
            <div className="baScroll">
              <Table
                headers={['Checkpoint', 'Size', 'Protection or impact']}
                rows={plan.items.map((i) => [
                  <div className="baWrap">
                    {i.run} · {i.checkpoint}
                  </div>,
                  bytes(i.bytes),
                  <div className="baWrap">{(i.eligible ? i.losses : i.protections).join(' · ')}</div>,
                ])}
              />
            </div>
          </div>
        )
        if (!eligible.length || !plan.connected || plan.shortfall) {
          form(
            'Budget preview',
            [],
            async () => {},
            'Close',
            <>
              {details}
              {!plan.connected && <p>Connect an independent archive to use managed offload.</p>}
            </>,
          )
          return
        }
        form(
          'Approve managed offload',
          [
            ...eligible.map((i, n) => [
              'cp' + n,
              <div className="baWrap">
                {i.run} · {i.checkpoint} · {bytes(i.bytes)}
                <div className="small muted">{i.paths.join(' · ')}</div>
              </div>,
              'check',
              false,
            ]),
            [
              'approve',
              'I have checked these files are outside synchronization folders and not in use by external tools. I authorize automatic removal of these specific managed copies.',
              'check',
            ],
          ],
          async (data) => {
            const checkpoints = eligible.filter((_, n) => data['cp' + n]).map((i) => i.checkpoint)
            if (!checkpoints.length || !data.approve)
              throw Error('Select and confirm the specific managed copies to include')
            await act(
              'storage.budget.enable',
              { ...settings, checkpoints, confirm: true, fingerprint: plan.fingerprint },
              'Offload rule enabled for the selected copies',
            )
          },
          'Enable automatic offload',
          <>
            {details}
            <div className="warn">
              Above the target, the app may remove the selected local copies without another prompt. It checks
              their contents and independent archive before removal. Restore from {plan.destination} to
              reverse the action. This requires space and may use network bandwidth.
            </div>
          </>,
        )
      },
      'Preview budget',
      <p>
        Only copies created by migration or restore are eligible. Every file needs a verified independent
        archive. Imported originals remain protected.
      </p>,
    )
  }
  return (
    <Card
      title="Managed offload"
      actions={
        <div className="row wrap">
          {rule?.enabled && (
            <>
              <Btn onClick={() => act('storage.budget.disable', {}, 'Offload disabled')}>Disable</Btn>
              <Btn icon={Play} onClick={() => act('storage.budget.run', {}, 'Budget check finished')}>
                Apply approved rule
              </Btn>
            </>
          )}
          <Btn icon={SlidersHorizontal} onClick={configure}>
            Preview budget
          </Btn>
        </div>
      }
    >
      <p>{rule?.enabled ? rule.status : 'Disabled · Original files remain outside automatic cleanup.'}</p>
      {rule && (
        <div className="row wrap muted small">
          <span>
            Target {rule.settings.budget} · {rule.settings.days} days inactive ·{' '}
            {rule.settings.approved.length} checkpoints approved
          </span>
          {rule.checked && (
            <span>
              Last checked {date(rule.checked)} · {bytes(rule.shortfall)} shortfall
            </span>
          )}
          <button className="link" onClick={() => show({ type: 'json', title: 'Reviewed rule', data: rule })}>
            Rule details
          </button>
        </div>
      )}
      {!!history.length && (
        <Table
          headers={['Reviewed operation', 'Status', 'Space released', 'Recovery']}
          rows={history.toReversed().map((op) => [
            <button
              className="link"
              onClick={() => show({ type: 'json', title: 'Managed copy history', data: op })}
            >
              {date(op.created)}
            </button>,
            op.status,
            bytes(op.released),
            <div className="row wrap">
              {op.restore.map((r) => (
                <Btn
                  key={r.checkpoint}
                  icon={Download}
                  onClick={() =>
                    restore(
                      p.archives.find((a) => a.id === r.archive),
                      [r.checkpoint],
                    )
                  }
                >
                  Restore {r.checkpoint}
                </Btn>
              ))}
            </div>,
          ])}
        />
      )}
    </Card>
  )
}

function Offload({ plan, target, setTarget }) {
  const { p, call, act, form, backup, openCP } = useApp()
  const [chosen, setChosen] = useState([])
  const eligible = plan.items.filter((i) => i.eligible)
  const active = chosen.filter((id) => eligible.some((i) => i.checkpoint === id))
  async function review() {
    const request = { checkpoints: active, free: target || 0 }
    const latest = await call('storage.plan', request)
    form(
      'Review local quarantine',
      [['accept', 'I checked the exact paths and confirmed they are outside synchronized folders.', 'check']],
      async (d) => {
        if (!d.accept) throw Error('Review the paths before confirming')
        await act(
          'storage.offload',
          { ...request, fingerprint: latest.fingerprint, confirm: true },
          'Moved to reversible quarantine',
        )
        setChosen([])
      },
      'Move to quarantine',
      <>
        <div className="warn">{latest.warning}</div>
        <p>All selected archives will be verified again before the original paths are moved.</p>
        <div className="baScroll">
          {latest.items.map((i) => (
            <div className="stack" key={i.checkpoint}>
              <b>
                {i.run} · {i.checkpoint} · {bytes(i.bytes)}
              </b>
              <div>{i.losses.join(', ')}</div>
              <Json data={i.paths} />
            </div>
          ))}
        </div>
      </>,
    )
  }
  const operations =
    p.quarantine?.filter((q) => !['restored', 'releasing', 'offloaded'].includes(q.status)) || []
  return (
    <Card
      title="Cleanup preview"
      actions={
        <div className="row">
          <span className="muted small">Target</span>
          <input
            aria-label="Space to free"
            className="baTarget"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder="100GB"
          />
        </div>
      }
    >
      <div className="stack">
        <Summary
          items={[
            ['Eligible after removal', bytes(plan.reclaimable)],
            ['Shortfall', bytes(plan.shortfall)],
            ['Protected', plan.items.length - eligible.length],
          ]}
        />
        <div className="muted small">{plan.warning}</div>
        <Table
          headers={['Checkpoint', 'Local size', 'Protection', 'If removed', 'Review']}
          empty="No checkpoints to review."
          rows={plan.items.map((i) => [
            <div>
              <RunLink id={i.run} />
              <div>
                <button className="link" onClick={() => openCP(i.run, i.checkpoint)}>
                  {i.checkpoint}
                </button>
              </div>
            </div>,
            bytes(i.bytes),
            <div className="baWrap small">
              {i.protections.length ? i.protections.join(' · ') : <span className="positive">Eligible</span>}
            </div>,
            <details className="baWrap small">
              <summary>{i.losses[0] || 'Review details'}</summary>
              <p>{i.losses.join(', ')}</p>
              <p>
                Checkpoint restore · {i.restoreBytes == null ? 'size unknown' : bytes(i.restoreBytes)}{' '}
                excluding dependencies.{' '}
                {i.restoreSeconds == null
                  ? 'Transfer time unknown.'
                  : 'About ' +
                    i.restoreSeconds +
                    ' s at ' +
                    bytes(i.restoreRateBps) +
                    '/s from the last verified restore, including verification time.'}
              </p>
              <p>
                {i.observedGpuHours != null
                  ? 'Run recorded ' + i.observedGpuHours.toLocaleString() + ' GPU h. '
                  : ''}
                Retraining cost unknown.
              </p>
              {!!i.options?.length && (
                <>
                  <strong>Ranked alternatives</strong>
                  <p>
                    Simulated file sizes overlap. Actual savings depend on protections, shared blocks and
                    retained copies.
                  </p>
                  <ol>
                    {i.options.map((o) => (
                      <li key={o.name}>
                        <b>
                          {o.name} · {o.bytes == null ? 'unknown' : bytes(o.bytes)}
                        </b>{' '}
                        {o.impact}
                      </li>
                    ))}
                  </ol>
                </>
              )}
              <p>{i.paths.join(' · ')}</p>
            </details>,
            i.eligible ? (
              <CheckBox
                checked={active.includes(i.checkpoint)}
                change={() => setChosen(toggle(chosen, i.checkpoint))}
              >
                Select
              </CheckBox>
            ) : (
              <button className="link" onClick={() => backup([i.checkpoint], [i.run])}>
                Backup
              </button>
            ),
          ])}
        />
        <div className="row wrap spread">
          <div className="small muted">
            Shared files, active jobs and protected checkpoints remain in place.
          </div>
          <Btn icon={Archive} disabled={!active.length} onClick={review}>
            Review quarantine ({active.length})
          </Btn>
        </div>
        {operations.map((op) => (
          <div className="row" key={op.id}>
            <History size={15} />
            <div className="grow">
              Quarantine · {date(op.created)} · {op.files.length} files · {op.status}
            </div>
            <Btn
              icon={RotateCcw}
              onClick={() =>
                form(
                  'Restore original paths',
                  [],
                  () => act('storage.undo', { id: op.id, confirm: true }, 'Original paths restored'),
                  'Restore originals',
                  <>
                    <p>Existing files will never be replaced.</p>
                    <Json data={op.files.map((f) => f.path)} />
                  </>,
                )
              }
            >
              Undo
            </Btn>
          </div>
        ))}
      </div>
    </Card>
  )
}
function MigrationControls() {
  const { p, call, act, form, close, message } = useApp()
  const [open, setOpen] = useState(false),
    [checkpoints, setCP] = useState([])
  const available = p.runs.flatMap((r) =>
    r.checkpoints
      .filter(
        (c) =>
          c.complete &&
          c.files.length &&
          c.files.every(
            (f) =>
              !f.demo &&
              f.status === 'local' &&
              f.sha256 &&
              f.identity &&
              !f.migration &&
              !f.alternative &&
              !f.quarantine,
          ),
      )
      .map((c) => ({ r, c })),
  )
  const fields = [
    ['base', 'Destination parent folder', 'path', '', null, true],
    ['folder', 'New folder name', 'input', 'migrated-checkpoints', null, true],
  ]
  async function preview({ base, folder }) {
    if (!folder.trim() || folder === '.' || folder === '..' || /[\\/:]/.test(folder))
      throw Error('Choose a new folder name')
    const args = { checkpoints, destination: base + (base.includes('\\') ? '\\' : '/') + folder }
    const plan = await call('storage.migrate.preview', args)
    if (plan.available < plan.bytes) throw Error('Not enough space on the destination volume')
    setOpen(false)
    form(
      'Review migration',
      [],
      async () => {
        close()
        setCP([])
        message('Copying to the new volume. Originals will stay in place.')
        try {
          await act(
            'storage.migrate',
            { ...args, confirm: true, fingerprint: plan.fingerprint },
            'Copies verified and catalog paths updated',
          )
        } catch (e) {
          message(e.message)
        }
      },
      'Copy, verify and switch',
      <>
        <Summary
          items={[
            ['Copy size', bytes(plan.bytes)],
            ['Available', bytes(plan.available)],
            ['Files', plan.files.length],
          ]}
        />
        <p>
          Every selected file must verify before the catalog switches to the new paths. External scripts and
          original files will stay unchanged.
        </p>
        {!!plan.warnings.length && <div className="warn">{plan.warnings.join(' ')}</div>}
        <div className="baScroll">
          {plan.files.map((f) => (
            <div key={f.id} className="baMove">
              <span>{f.path}</span>
              <ArrowRight size={15} />
              <span>{f.to}</span>
            </div>
          ))}
        </div>
      </>,
    )
  }
  return (
    <>
      <Btn icon={HardDrive} onClick={() => setOpen(true)}>
        Migrate
      </Btn>
      {open && (
        <Modal title="Migrate checkpoints" close={() => setOpen(false)}>
          {!available.length ? (
            <Empty>
              Import complete, verified local checkpoint files to enable migration. Simulated, offline and
              previously migrated files are excluded.
            </Empty>
          ) : (
            <Form fields={fields} save={preview} submit="Preview migration">
              <div className="baScroll stack">
                {available.map(({ r, c }) => (
                  <CheckBox
                    key={c.id}
                    checked={checkpoints.includes(c.id)}
                    change={() => setCP(toggle(checkpoints, c.id))}
                  >
                    {r.id} · {titleOf(c)} · {bytes(c.files.reduce((n, f) => n + f.size, 0))}
                  </CheckBox>
                ))}
              </div>
            </Form>
          )}
        </Modal>
      )}
    </>
  )
}
function MigrationHistory() {
  const { p, show, form, act } = useApp()
  if (!p.migrations?.length) return null
  return (
    <Card title="Migration history" className="flush">
      <Table
        headers={['Destination', 'Files', 'Progress', 'Status', 'Action']}
        rows={p.migrations.toReversed().map((m) => [
          <button
            className="link baWrap"
            onClick={() => show({ type: 'json', title: 'Migration details', data: m })}
          >
            {m.destination}
          </button>,
          m.files.length,
          bytes(m.progress) + ' / ' + bytes(m.bytes),
          <div className="baWrap">
            <Status value={m.status} />
            {m.error && <div className="small">{m.error}</div>}
          </div>,
          m.status === 'completed' ? (
            <Btn
              icon={RotateCcw}
              onClick={() =>
                form(
                  'Roll back migration',
                  [],
                  () => act('storage.rollback', { id: m.id, confirm: true }, 'Original references restored'),
                  'Verify and roll back',
                  <>
                    <p>
                      Restore the original paths after checking their content. The new copies will be
                      retained.
                    </p>
                    <Json data={m.files.map((f) => f.path)} />
                  </>,
                )
              }
            >
              Roll back
            </Btn>
          ) : m.status === 'copying' ? (
            <Btn
              onClick={() =>
                act('storage.cancel', { id: m.id }, 'Migration canceled. Partial copies are retained.')
              }
            >
              Cancel
            </Btn>
          ) : (
            '—'
          ),
        ])}
      />
    </Card>
  )
}

export function Storage() {
  const { p, backup, call, go, show } = useApp()
  const [by, setBy] = useState('run'),
    [group, select] = useState(''),
    [plan, setPlan] = useState(),
    [target, setTarget] = useState('100GB'),
    [error, setError] = useState('')
  const [query, setQuery] = useState(''),
    [sort, setSort] = useState(['size', -1])
  const rows = diskRows(p)
  const bucket = (r) => String(r[by] || 'Unspecified')
  const filtered = rows.filter(
    (r) =>
      (!group || bucket(r) === group) &&
      [r.file.name, r.file.path, r.run, r.role, r.checkpoint]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase()),
  )
  const local = distinct(rows.filter((r) => r.status === 'local')),
    unique = sumSize(local)
  const groups = [...Map.groupBy(rows, bucket)].map(([name, rows]) => {
    const here = distinct(rows.filter((r) => r.status === 'local'))
    const size = sumSize(here)
    return {
      name,
      size,
      count: rows.length,
      logical: sumSize(rows),
      remote: sumSize(distinct(rows.filter((r) => r.file.verified))),
      offline: sumSize(distinct(rows.filter((r) => r.status === 'offline'))),
      allocated: here.every((d) => d.file.allocated != null)
        ? here.reduce((s, r) => s + r.file.allocated, 0)
        : null,
    }
  })
  const map = partition(groups.filter((g) => g.size).sort((a, b) => b.size - a.size))
  const toggleGroup = (name) => select(group === name ? '' : name)
  useEffect(() => {
    let enabled = true
    call('storage.plan', { free: target || 0 })
      .then((x) => {
        if (enabled) {
          setPlan(x)
          setError('')
        }
      })
      .catch((e) => {
        if (enabled) setError(e.message)
      })
    return () => {
      enabled = false
    }
  }, [p.updated, target])
  const headers = [
    ['name', byOptions.find((x) => x[0] === by)[1]],
    ['count', 'Files'],
    ['logical', 'Logical'],
    ['size', 'Local'],
    ['allocated', 'Allocated'],
    ['remote', 'Verified archive'],
    ['offline', 'Offline'],
  ]
  const sorted = groups.toSorted(
    (a, b) =>
      sort[1] *
      String(a[sort[0]] ?? '').localeCompare(String(b[sort[0]] ?? ''), undefined, { numeric: true }),
  )
  const duplicated = Array.from(
    Map.groupBy(
      local.filter((r) => r.file.sha256),
      (r) => r.file.sha256,
    ).values(),
  ).filter((v) => v.length > 1)
  return (
    <>
      <Title
        name="Disk map"
        subtitle="Explore storage locations, identify duplicates and review protected files."
      >
        <Btn icon={FolderOpen} onClick={() => show({ type: 'scan' })}>
          Scan folders
        </Btn>
        <MigrationControls />
        <Btn icon={CloudUpload} tone="primary" onClick={() => backup()}>
          Drive backups
        </Btn>
      </Title>
      <Card
        title="Local storage"
        actions={
          <div className="row">
            <span className="muted small">Group by</span>
            <Select
              value={by}
              aria-label="Group by"
              onChange={(e) => {
                setBy(e.target.value)
                select('')
              }}
              options={byOptions}
            />
          </div>
        }
      >
        <div className="stack">
          <Summary
            items={[
              ['Local files', bytes(unique), local.length + ' unique files'],
              ['Logical size', bytes(plan?.logical), 'All local references'],
              [
                'Allocated',
                bytes(plan?.uncertain ? null : plan?.allocated),
                plan?.uncertain ? 'Allocation unknown' : 'Counted once',
              ],
              ['Shared', bytes(plan?.shared), duplicated.length + ' duplicate groups'],
            ]}
          />
          {map.length ? (
            <div className="baTree">
              {map.map(({ name, x, y, w, h, size }, i) => (
                <button
                  key={name}
                  aria-label={name + ' · ' + bytes(size)}
                  title={name + ' · ' + bytes(size)}
                  onClick={() => toggleGroup(name)}
                  style={{
                    left: x + '%',
                    top: y + '%',
                    width: w + '%',
                    height: h + '%',
                    background: mapColors[i % mapColors.length],
                    opacity: group && group !== name ? 0.45 : 1,
                  }}
                >
                  {w > 7 && h > 12 && (
                    <span>
                      {name}
                      {h > 22 && <small>{bytes(size)}</small>}
                    </span>
                  )}
                </button>
              ))}
            </div>
          ) : (
            <Empty>No online files. Scan existing training folders to map their storage.</Empty>
          )}
          <div className="row wrap muted small">
            Area shows file size within each group. Shared references can appear in multiple groups.
            {group && (
              <button className="link" onClick={() => select('')}>
                Clear selection
              </button>
            )}
          </div>
          <Table
            headers={headers.map(([k, l]) => (
              <SortHead field={k} sort={sort} setSort={setSort}>
                {l}
              </SortHead>
            ))}
            rows={sorted.map((g) => [
              <button className="link" onClick={() => toggleGroup(g.name)}>
                {g.name}
              </button>,
              g.count,
              bytes(g.logical),
              bytes(g.size),
              bytes(g.allocated),
              bytes(g.remote),
              bytes(g.offline),
            ])}
            empty="No indexed files."
          />
        </div>
      </Card>
      {error && <div className="warn">{error}</div>}
      <MigrationHistory />
      <Budget />
      {plan && <Offload plan={plan} target={target} setTarget={setTarget} />}
      <Card
        title={group ? 'Files · ' + group : 'All files'}
        actions={
          <input
            placeholder="Search files…"
            aria-label="Search files"
            onChange={(e) => setQuery(e.target.value)}
          />
        }
      >
        <FileTable key={query + group} rows={filtered} />
      </Card>
      {!!duplicated.length && (
        <Card title="Identical content">
          <Table
            headers={['File', 'Independent copies', 'Locations']}
            rows={duplicated.map((copies) => [
              copies[0].file.name,
              copies.length,
              <div className="baWrap">{copies.map((d) => d.file.path).join(' · ')}</div>,
            ])}
          />
        </Card>
      )}
      <div className="row end">
        <button className="row link" onClick={() => go('Checkpoints')}>
          Inspect checkpoints <ArrowRight size={16} />
        </button>
      </div>
    </>
  )
}
