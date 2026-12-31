// The endpoint and credential are bound to one project and never echoed to logs.
// An encrypted credential survives restart only when the OS vault is available.
import { randomUUID } from 'node:crypto'
import { canonical } from './analytics.mjs'
import { finishScheduled } from './execution.mjs'
import { digest, sanitized, scrub } from './recorder.mjs'
const credentials = new Map()
const now = () => new Date().toISOString()
const need = (value, message) => {
  if (!value) throw Error(message)
}
const validId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]{0,149}$/.test(id)
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] != null).map((k) => [k, o[k]]))
const sealedKey = (ctx, key) => [ctx.home, ctx.projectId, key].join('\0')

function endpoint(value) {
  const u = new URL(value)
  need(
    u.protocol === 'https:' && !u.username && !u.password && !u.hash,
    'Use a trusted HTTPS endpoint without embedded credentials or fragments',
  )
  return u
}
function store(ctx, id, payload) {
  const value = JSON.stringify({ project: ctx.projectId, id, ...payload })
  if (ctx.desktop?.encrypt) {
    try {
      const encrypted = ctx.desktop.encrypt(value)
      if (typeof encrypted === 'string' && encrypted) return encrypted
    } catch {}
  }
  credentials.set(sealedKey(ctx, id), value)
}
function unlock(ctx, connection) {
  need(connection, 'Connect the service first')
  let decoded
  try {
    decoded = JSON.parse(
      connection.sealed
        ? ctx.desktop.decrypt(connection.sealed)
        : credentials.get(sealedKey(ctx, connection.id)),
    )
  } catch {}
  need(
    decoded &&
      decoded.project === ctx.projectId &&
      decoded.id === connection.id &&
      endpoint(decoded.url).host === connection.host,
    'Reconnect the service to unlock its credentials',
  )
  return decoded
}
function configure(ctx, a, key) {
  need(a.confirm === true, 'Review the destination before enabling network access')
  const url = endpoint(a.url)
  const id = randomUUID()
  const scheduler = key === 'scheduler'
  const token = String(a.token || '')
  need(!token || /^[\x21-\x7e]{1,8192}$/.test(token), 'Invalid API token')
  const type = scheduler ? a.type || 'gateway' : 'webhook'
  if (scheduler)
    need(
      ['gateway', 'slurm'].includes(type) && !url.search,
      'Choose a scheduler API base address without query parameters',
    )
  if (type === 'slurm')
    need(/^[A-Za-z0-9_.-]+$/.test(a.user || '') && token, 'Slurm requires a user and token')
  const interval = Math.max(10, Math.min(3600, Number(a.interval) || 30))
  const previous = ctx.metadata()[key]
  const namespace = (base) => digest(base + '\0' + type + '\0' + (a.user || ''))
  const connection = {
    id,
    namespace: namespace(url.href),
    type,
    host: url.host,
    created: now(),
    interval,
    sealed: store(ctx, id, { url: url.href, token, user: a.user }),
  }
  const result = ctx.edit((p) => {
    if (scheduler) {
      // request() strips trailing slashes. Preserve the original namespace if
      // an older catalog already has jobs under the slash-terminated spelling.
      const base = url.href.replace(/\/+$/, '')
      const known = new Set([...(p.remoteJobs || []), ...(p.submissions || [])].map((j) => j.namespace))
      connection.namespace =
        [base, base + '/', url.href].map(namespace).find((key) => known.has(key)) ?? namespace(base)
    }
    p[key] = connection
    if (!scheduler) p.delivery = { sent: [], pending: [], since: connection.created }
    return { id, host: url.host, type, persistent: !!connection.sealed }
  })
  if (previous) credentials.delete(sealedKey(ctx, previous.id))
  return result
}
async function request(ctx, c, route, method, payload, send, requestId) {
  const secret = unlock(ctx, c)
  const headers = { Accept: 'application/json' }
  if (payload) headers['Content-Type'] = 'application/json'
  if (requestId) headers['Idempotency-Key'] = requestId
  if (c.type === 'slurm') {
    headers['X-SLURM-USER-NAME'] = secret.user
    headers['X-SLURM-USER-TOKEN'] = secret.token
  } else if (secret.token) headers.Authorization = 'Bearer ' + secret.token
  const target = route ? secret.url.replace(/\/+$/, '') + route : secret.url
  let res
  try {
    res = await send(target, {
      method,
      headers,
      body: payload ? JSON.stringify(payload) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    })
  } catch {
    throw Error('The remote service is unavailable. Check the connection.')
  }
  need(res.ok, 'Remote service returned HTTP ' + res.status)
  if (c.type === 'webhook' || method === 'DELETE') {
    await res.body?.cancel()
    return {}
  }
  let size = 0,
    parts = []
  for await (const block of res.body) {
    size += block.length
    need(size <= 4 * 1024 * 1024, 'The response exceeded 4 MiB. Use paginated events.')
    parts.push(block)
  }
  let json
  try {
    json = JSON.parse(Buffer.concat(parts))
  } catch {
    throw Error('Invalid scheduler response')
  }
  need(json && typeof json === 'object' && !json.errors?.length, 'Scheduler rejected the operation')
  return json
}
function preview(ctx, a, c = ctx.metadata().scheduler) {
  need(c, 'Connect a scheduler first')
  const secret = unlock(ctx, c)
  const { experiment, spec } = a
  need(
    typeof experiment === 'string' &&
      experiment.trim() &&
      spec &&
      typeof spec === 'object' &&
      !Array.isArray(spec),
    'Give the remote job a name and a scheduler specification',
  )
  need(
    JSON.stringify(spec) === JSON.stringify(sanitized(spec)),
    'Remove credentials from the submission. Use the scheduler credential store.',
  )
  const slurm = c.type === 'slurm'
  if (slurm)
    need(
      typeof spec.script === 'string' && spec.script.startsWith('#!') && spec.job?.name,
      'Supply a Slurm script and a job name',
    )
  const route = slurm ? '/job/submit' : '/jobs'
  const body = slurm ? spec : { experiment, spec }
  const fingerprint = digest(JSON.stringify([c.id, experiment, body]))
  return { destination: secret.url.replace(/\/+$/, '') + route, route, body, fingerprint, experiment }
}

async function submit(ctx, a, send) {
  const c = ctx.metadata().scheduler
  const plan = preview(ctx, a, c)
  need(
    a.confirm === true && plan.fingerprint === a.fingerprint,
    'Review the current submission before sending',
  )
  // Approval is connection-specific. A lost response, however, must block
  // resending the same scheduler request even after credentials are renewed.
  const requestKey = digest(canonical([c.namespace, plan.body]))
  const item = {
    id: randomUUID(),
    fingerprint: plan.fingerprint,
    requestKey,
    namespace: c.namespace,
    name: plan.experiment,
    host: c.host,
    started: now(),
    status: 'submitting',
  }
  ctx.edit((p) => {
    need(p.scheduler?.id === c.id, 'Review the current submission before sending')
    const items = (p.submissions ??= [])
    need(
      !items.some((row) => {
        if (!['submitting', 'unconfirmed'].includes(row.status)) return false
        // Legacy submissions retained neither the namespace nor the request body.
        return row.requestKey ? row.requestKey === requestKey : row.host === c.host && row.name === item.name
      }),
      'Check the previous submission with the scheduler before retrying. Link its job ID to reconcile it.',
    )
    items.unshift(item)
  })
  try {
    const response = await request(ctx, c, plan.route, 'POST', plan.body, send, item.id)
    const remoteId = String(response.job_id ?? response.id ?? '')
    need(validId(remoteId), 'The scheduler returned no usable job ID')
    return await attach(ctx, c, { ...a, remoteId, submission: item.id })
  } catch (e) {
    ctx.edit((p) => {
      const row = p.submissions.find((r) => r.id === item.id)
      row.status = 'unconfirmed'
      row.error = scrub(e.message)
    })
    throw e
  }
}
async function attach(ctx, c, a) {
  need(c && a.confirm === true && validId(a.remoteId), 'Confirm a valid scheduler job ID')
  if (c.type === 'slurm') need(/^\d+$/.test(a.remoteId), 'Slurm requires a numeric job ID')
  const source = ctx.metadata().submissions?.find((row) => row.id === a.submission)
  if (a.submission)
    need(
      source?.host === c.host && (!source.namespace || source.namespace === c.namespace),
      'Reconnect the original scheduler to reconcile this submission',
    )
  const linkId = digest(c.namespace + '\0' + a.remoteId)
  const r = await ctx.dispatch('run.register', {
    compact: true,
    experiment: source?.name || a.experiment || a.remoteId,
    host: c.host,
    scheduler: c.type,
    schedulerNamespace: c.namespace,
    remoteId: a.remoteId,
    eventId: 'link:' + linkId,
    submission: { id: a.submission, source: c.host, spec: sanitized(a.spec || {}), created: now() },
    transferStatus: 'Waiting for results',
  })
  return ctx.edit((p) => {
    const links = (p.remoteJobs ??= [])
    const prior = links.find((l) => l.id === linkId)
    const link = prior || {
      id: linkId,
      run: r.id,
      remoteId: a.remoteId,
      host: c.host,
      namespace: c.namespace,
      status: 'submitted',
      created: now(),
    }
    if (!prior) links.unshift(link)
    if (source)
      Object.assign(
        p.submissions.find((row) => row.id === source.id),
        { status: 'linked', remoteId: a.remoteId, run: link.run },
      )
    return link
  })
}
const terminal = ['completed', 'failed', 'canceled', 'interrupted']
function normalizeSlurm(body, job) {
  const row = body.jobs?.find((item) => String(item.job_id) === job.remoteId)
  need(row, 'Slurm no longer reports this job. Check the accounting service.')
  const state = String([row.job_state].flat()[0] || '').toLowerCase()
  const status =
    state === 'completed'
      ? 'completed'
      : state === 'cancelled'
        ? 'canceled'
        : ['failed', 'node_fail', 'out_of_memory', 'timeout', 'preempted', 'boot_fail', 'deadline'].includes(
              state,
            )
          ? 'failed'
          : ['pending', 'configuring'].includes(state)
            ? 'queued'
            : 'running'
  return {
    status,
    host: row.nodes || job.host,
    transferStatus: 'Slurm status received',
    error: status === 'failed' ? state : undefined,
    results: pick(row, [
      'job_id',
      'job_state',
      'exit_code',
      'nodes',
      'start_time',
      'end_time',
      'standard_output',
      'standard_error',
      'tres_alloc_str',
    ]),
    events: [],
  }
}
async function applyEvents(ctx, link, data) {
  need(
    Array.isArray(data.events || []) && (data.events || []).length <= 10000,
    'Too many results in one response',
  )
  for (const evt of data.events || []) {
    need(
      validId(evt.id) && ['metric', 'heartbeat', 'checkpoint'].includes(evt.type),
      'Scheduler event must have a stable ID and supported type',
    )
    // Never pass an arbitrary action or a local path flag supplied by a server.
    const fields = pick(evt, [
      'values',
      'epoch',
      'step',
      'time',
      'telemetry',
      'gpuHours',
      'vram',
      'transferStatus',
      'observed',
      'logs',
      'software',
      'files',
      'path',
      'expectedFiles',
      'checkpoint',
    ])
    if (fields.checkpoint) fields.checkpoint = link.id + ':' + fields.checkpoint
    // The scheduler only needs a committed acknowledgment. A full run
    // response for each event would reread its entire history on every step.
    await ctx.dispatch('run.' + evt.type, {
      ...fields,
      compact: true,
      run: link.run,
      eventId: 'remote:' + link.id + ':' + evt.id,
    })
  }
}
async function poll(ctx, id, send, auto = false) {
  const p = ctx.metadata()
  const c = p.scheduler
  const link = p.remoteJobs?.find((j) => j.id === id)
  need(c && link && link.namespace === c.namespace, 'Reconnect the same scheduler before polling')
  // Earlier catalogs can contain observations from several jobs in one run.
  // Leave these records intact and avoid retrying ambiguous imports.
  if (p.remoteJobs.some((other) => other.run === link.run && other.id !== link.id)) {
    if (auto) return
    throw Error(
      'Multiple scheduler jobs share this run. Imports have stopped. Check the original results on each scheduler and link the jobs in a new project.',
    )
  }
  if (terminal.includes(link.status)) return link
  const resource = encodeURIComponent(link.remoteId)
  const slurm = c.type === 'slurm'
  const route = slurm
    ? '/job/' + resource
    : '/jobs/' + resource + '?cursor=' + encodeURIComponent(link.cursor || '')
  // Manual and background polls can overlap. Ignore a superseded response
  // before it can append measurements, advance the cursor or report an error.
  const outdated = (p, row) =>
    p.scheduler?.id !== c.id || !row || terminal.includes(row.status) || row.cursor !== link.cursor
  try {
    const result = await request(ctx, c, route, 'GET', null, send)
    const latest = ctx.metadata()
    const current = latest.remoteJobs?.find((j) => j.id === id)
    if (outdated(latest, current)) return current || link
    const data = slurm ? normalizeSlurm(result, link) : result
    need([...terminal, 'running', 'queued', 'submitted'].includes(data.status), 'Unknown scheduler state')
    need(
      !data.cursor || (typeof data.cursor === 'string' && data.cursor.length < 2048),
      'Invalid scheduler cursor',
    )
    await applyEvents(ctx, link, data)
    const ended = terminal.includes(data.status) && !data.more
    const status = data.more ? 'running' : data.status
    return ctx.edit((p) => {
      const row = p.remoteJobs.find((j) => j.id === id)
      if (outdated(p, row)) return row || link
      const r = p.runs.find((r) => r.id === link.run)
      if (ended) {
        finishScheduled(p, r, row, data)
        ctx.event('run.' + status, r.id, { outcome: 'ok' })
      }
      Object.assign(row, {
        status,
        lastPoll: now(),
        cursor: data.cursor ?? link.cursor,
        error: undefined,
        nextPoll: Date.now() + (data.more ? 0 : c.interval * 1000),
        failures: 0,
      })
      if (data.host && typeof data.host === 'string') {
        r.executionHost = scrub(data.host)
        r.location = r.executionHost
      }
      if (data.environment && typeof data.environment === 'string') r.environment = scrub(data.environment)
      if (data.transferStatus) r.transferStatus = scrub(data.transferStatus)
      if (data.results) r.remoteResults = sanitized(data.results)
      if (!ended) r.heartbeat = now()
      return row
    })
  } catch (e) {
    ctx.edit((p) => {
      const row = p.remoteJobs.find((j) => j.id === id)
      if (outdated(p, row)) return
      row.error = scrub(e.message)
      row.failures = (row.failures || 0) + 1
      row.nextPoll = Date.now() + 1000 * Math.min(3600, c.interval * 2 ** Math.min(row.failures, 8))
    })
    if (!auto) throw e
  }
}

export async function remoteAction(ctx, action, a, send = fetch) {
  need(ctx.human, 'A researcher must review remote connections and submissions')
  const key = action.startsWith('queue.webhook.') ? 'webhook' : 'scheduler'
  const op = action.split('.').at(-1)
  if (op === 'configure') return configure(ctx, a, key)
  const c = ctx.metadata()[key]
  if (op === 'disconnect') {
    if (c) credentials.delete(sealedKey(ctx, c.id))
    ctx.edit((p) => {
      delete p[key]
      if (key === 'webhook') delete p.delivery
    })
    return { disconnected: true }
  }
  if (key === 'webhook' && op === 'retry') return deliver(ctx, send, true)
  if (key === 'scheduler') {
    if (op === 'preview') return preview(ctx, a)
    if (op === 'submit') return submit(ctx, a, send)
    if (op === 'attach') return attach(ctx, c, a)
    if (op === 'poll') return poll(ctx, a.id, send)
    if (op === 'dismiss') {
      need(a.confirm === true, 'Confirm that no remote job exists')
      return ctx.edit((p) => {
        const item = p.submissions?.find((r) => r.id === a.id && r.status === 'unconfirmed')
        need(item, 'Submission unavailable')
        item.status = 'dismissed'
        return item
      })
    }
    if (op === 'cancel') {
      const job = ctx.metadata().remoteJobs?.find((j) => j.id === a.id)
      need(
        c && job && c.namespace === job.namespace && a.confirm === true,
        'Review the linked job before requesting cancellation',
      )
      need(!terminal.includes(job.status), 'This scheduler job has already ended')
      await request(
        ctx,
        c,
        (c.type === 'slurm' ? '/job/' : '/jobs/') + encodeURIComponent(job.remoteId),
        'DELETE',
        null,
        send,
      )
      return ctx.edit((p) => {
        const j = p.remoteJobs.find((j) => j.id === job.id)
        j.cancelRequested = now()
        j.nextPoll = 0
        return j
      })
    }
  }
  throw Error('Unsupported remote action')
}

// Webhook payloads are intentionally fixed. Never forward notes, command text,
// metric values, sample IDs, file paths, destination credentials or console logs.
async function deliver(ctx, send, retry = false) {
  const p = ctx.metadata(),
    c = p.webhook
  if (!c || !p.delivery || (!retry && p.delivery.next > Date.now())) return
  const items = (p.alerts || [])
    .filter((e) => e.time > p.delivery.since && !p.delivery.sent.includes(e.id))
    .reverse()
    .slice(0, 20)
  for (const e of items) {
    if (ctx.metadata().webhook?.id !== c.id) return
    const payload = { event: e.id, kind: e.type.split(':')[0], time: e.time, run: e.run }
    try {
      await request(ctx, c, '', 'POST', payload, send, e.id)
      if (ctx.metadata().webhook?.id !== c.id) return
      ctx.edit((project) => {
        const journal = project.delivery
        journal.sent = [...journal.sent.slice(-999), e.id]
        journal.last = now()
        journal.error = null
        journal.failures = 0
        journal.next = 0
      })
      ctx.event('webhook.deliver', e.id, { outcome: 'ok' })
    } catch (err) {
      ctx.edit((project) => {
        if (project.webhook?.id !== c.id) return
        const journal = project.delivery
        journal.error = scrub(err.message)
        journal.failures = (journal.failures || 0) + 1
        journal.next = Date.now() + 1000 * Math.min(3600, 10 * 2 ** Math.min(8, journal.failures))
      })
      ctx.event('webhook.deliver', e.id, { outcome: 'error' })
      if (retry) throw err
      break
    }
  }
  return { count: items.length }
}
export async function serviceRemote(ctx, send = fetch) {
  const p = ctx.metadata()
  if (p.scheduler) {
    for (const j of p.remoteJobs || []) {
      if (j.namespace === p.scheduler.namespace && !terminal.includes(j.status) && !(j.nextPoll > Date.now()))
        await poll(ctx, j.id, send, true)
    }
  }
  if (p.webhook) await deliver(ctx, send)
}
