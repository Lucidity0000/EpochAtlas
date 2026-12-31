// OAuth for an installed desktop application, RFC 8252 + PKCE. The authorization
// code returns only through an ephemeral loopback listener. Google receives the
// verifier at token exchange, never via browser history.
import { randomBytes, createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import fs from 'node:fs'
import path from 'node:path'

const SCOPE = 'https://www.googleapis.com/auth/drive.file'
const sessions = new Map()
const pending = new Map()
const key = (ctx) => JSON.stringify([path.resolve(ctx.home), ctx.projectId ?? ctx.read().id])
const ensure = (ok, message) => {
  if (!ok) throw Error(message)
}
const digest = (s) => createHash('sha256').update(s).digest('hex')
const vaultFile = (ctx) => path.join(ctx.home, 'credentials', 'drive-' + digest(key(ctx)) + '.bin')
const matches = (s, d) => s.account === d.account && s.destination === d.destination
const validToken = (t) => typeof t === 'string' && /^[A-Za-z0-9._~+\/=-]{10,8192}$/.test(t)
function secureDesktop(ctx) {
  ensure(
    ctx.desktop?.encrypt && ctx.desktop.decrypt,
    'Open the desktop app with an unlocked system credential store to use saved Google credentials.',
  )
}
function save(ctx, session) {
  secureDesktop(ctx)
  const file = vaultFile(ctx)
  const sealed = ctx.desktop.encrypt(
    JSON.stringify({
      binding: digest(key(ctx)),
      account: session.account,
      destination: session.destination,
      clientId: session.clientId,
      clientSecret: session.clientSecret,
      refresh: session.refresh,
    }),
  )
  ensure(typeof sealed === 'string' && sealed.length > 0, 'Credential encryption unavailable')
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  ensure(!fs.lstatSync(path.dirname(file)).isSymbolicLink(), 'Credential directory must be local')
  const temp = file + '.' + randomUUID() + '.tmp'
  const handle = fs.openSync(temp, 'wx', 0o600)
  try {
    fs.writeFileSync(handle, sealed)
    fs.fsyncSync(handle)
  } finally {
    fs.closeSync(handle)
  }
  fs.renameSync(temp, file)
}
function load(ctx, drive) {
  secureDesktop(ctx)
  const file = vaultFile(ctx)
  ensure(fs.existsSync(file) && fs.lstatSync(file).isFile(), 'Reconnect Google Drive on this computer.')
  let s
  try {
    s = JSON.parse(ctx.desktop.decrypt(fs.readFileSync(file, 'utf8')))
  } catch {
    throw Error('Unlock the operating system credential store or reconnect Google Drive.')
  }
  ensure(
    s.binding === digest(key(ctx)) && matches(s, drive) && validToken(s.refresh),
    'Google credentials belong to another project or account. Reconnect Drive.',
  )
  return s
}
function clearVault(ctx) {
  const file = vaultFile(ctx)
  if (fs.existsSync(file)) {
    ensure(
      !fs.lstatSync(path.dirname(file)).isSymbolicLink() && fs.lstatSync(file).isFile(),
      'Invalid credential location',
    )
    fs.unlinkSync(file)
  }
}
export function forget(ctx) {
  pending.get(key(ctx))?.abort()
  sessions.delete(key(ctx))
  clearVault(ctx)
}
export function remember(ctx, drive, token, auth) {
  ensure(validToken(token), 'Invalid Google Drive token')
  const session = { account: drive.account, destination: drive.destination, token, ...auth }
  if (auth) save(ctx, session)
  else clearVault(ctx)
  sessions.set(key(ctx), session)
}
export function cancelSignIn(ctx) {
  const controller = pending.get(key(ctx))
  if (controller) controller.abort()
  return { canceled: !!controller }
}

async function exchange(values, signal) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(values),
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
  })
  if (!res.ok)
    throw Error(
      'Google authorization failed (HTTP ' + res.status + '). Check the desktop client or reconnect Drive.',
    )
  const data = await res.json()
  ensure(
    validToken(data.access_token) && (!data.token_type || data.token_type.toLowerCase() === 'bearer'),
    'Google returned an invalid token',
  )
  if (data.scope) ensure(data.scope === SCOPE, 'The desktop client must request only drive.file access')
  const ttl = Number(data.expires_in || 3600)
  ensure(Number.isFinite(ttl) && ttl > 0, 'Invalid Google token expiry')
  return { token: data.access_token, expires: Date.now() + ttl * 1000, refresh: data.refresh_token }
}

export function credentialsFor(ctx, drive) {
  const id = key(ctx)
  let session = sessions.get(id)
  if (!session && drive.authorization === 'desktop') {
    session = load(ctx, drive)
    sessions.set(id, session)
  }
  ensure(session && matches(session, drive), 'Reconnect this account with a fresh Google Drive token')
  return async (force) => {
    ensure(sessions.get(id) === session, 'Google session ended')
    if (!session.refresh) return session.token
    if (!force && session.token && session.expires - Date.now() > 90000) return session.token
    if (!session.refreshing) {
      session.refreshing = (async () => {
        const result = await exchange({
          client_id: session.clientId,
          client_secret: session.clientSecret,
          refresh_token: session.refresh,
          grant_type: 'refresh_token',
        })
        ensure(sessions.get(id) === session, 'Google session ended during refresh')
        if (result.refresh && result.refresh !== session.refresh) {
          ensure(validToken(result.refresh), 'Invalid Google refresh token')
          session.refresh = result.refresh
          save(ctx, session)
        }
        session.token = result.token
        session.expires = result.expires
        return result.token
      })().finally(() => {
        delete session.refreshing
      })
    }
    return session.refreshing
  }
}

export async function authorize(ctx, a) {
  secureDesktop(ctx)
  ensure(ctx.human && ctx.desktop.openExternal, 'Google sign-in requires the desktop app')
  // Verify that a secure OS-backed service is available before opening a browser.
  const probe = randomUUID()
  ensure(
    ctx.desktop.decrypt(ctx.desktop.encrypt(probe)) === probe,
    'No secure credential storage is available',
  )
  const clientId = String(a.clientId || '').trim(),
    clientSecret = String(a.clientSecret || '').trim()
  ensure(
    /^[A-Za-z0-9_-]{6,200}\.apps\.googleusercontent\.com$/.test(clientId),
    'Enter your Google Desktop OAuth client ID',
  )
  ensure(
    clientSecret.length > 0 && clientSecret.length < 4096,
    'Enter your Google Desktop OAuth client secret',
  )
  const id = key(ctx)
  ensure(!pending.has(id), 'A browser sign-in is already in progress')
  const controller = new AbortController()
  pending.set(id, controller)
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(64).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const result = Promise.withResolvers()
  const { signal } = controller
  const timer = setTimeout(() => controller.abort(), 180000)
  let host
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Security-Policy', "default-src 'none'")
    res.setHeader('Referrer-Policy', 'no-referrer')
    let url
    try {
      url = new URL(req.url, 'http://' + host)
    } catch {
      res.writeHead(400)
      res.end()
      return
    }
    if (
      req.method !== 'GET' ||
      req.headers.host !== host ||
      url.host !== host ||
      url.pathname !== '/oauth2/callback' ||
      url.searchParams.get('state') !== state
    ) {
      res.writeHead(400)
      res.end('Invalid sign-in response.')
      return
    }
    const code = url.searchParams.get('code')
    if (url.searchParams.has('error') || !code || code.length > 4096) {
      res.end('Sign-in declined. Return to EpochAtlas.')
      result.reject(Error('Google sign-in was declined.'))
      return
    }
    res.end('Response received. Close this tab and return to EpochAtlas.')
    result.resolve(code)
  })
  // Attach a rejection handler while binding, so cancellation is safe on every path.
  result.promise.catch(() => {})
  signal.addEventListener('abort', () => result.reject(Error('Google sign-in canceled or timed out.')), {
    once: true,
  })
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    host = '127.0.0.1:' + server.address().port
    const redirect_uri = 'http://' + host + '/oauth2/callback'
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri,
      response_type: 'code',
      scope: SCOPE,
      access_type: 'offline',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      prompt: 'consent',
    })
    await ctx.desktop.openExternal('https://accounts.google.com/o/oauth2/v2/auth?' + params)
    const code = await result.promise
    const tokens = await exchange(
      {
        client_id: clientId,
        client_secret: clientSecret,
        code,
        code_verifier: verifier,
        grant_type: 'authorization_code',
        redirect_uri,
      },
      signal,
    )
    ensure(validToken(tokens.refresh), 'No offline refresh grant. Reconnect and approve offline access.')
    return { ...tokens, clientId, clientSecret }
  } finally {
    clearTimeout(timer)
    pending.delete(id)
    server.close()
    server.closeAllConnections()
  }
}
