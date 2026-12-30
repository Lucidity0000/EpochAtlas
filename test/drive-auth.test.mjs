import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { get } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { handle } from '../core/archive.mjs'
import { remember, credentialsFor, forget } from '../core/drive-auth.mjs'

async function fixture(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'mlm-oauth-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const p = { id: randomUUID() }
  const vault = new Map()
  const desktop = {
    encrypt: (v) => {
      const ref = randomUUID()
      vault.set(ref, v)
      return ref
    },
    decrypt: (v) => vault.get(v),
  }
  const ctx = { home, human: true, desktop, read: () => structuredClone(p), edit: (f) => f(p) }
  const call = (action, a) => handle(ctx, action, a)
  return { ctx, p, call, vault }
}

test('OAuth refuses insecure storage, missing desktop integration and untrusted callers', async (t) => {
  const { ctx, call } = await fixture(t)
  await assert.rejects(call('drive.oauth'), /desktop/)
  ctx.desktop.openExternal = () => assert.fail('must not open the browser')
  ctx.desktop.encrypt = () => {
    throw Error('Secure store unavailable')
  }
  await assert.rejects(call('drive.oauth'), /Secure store/)
  ctx.human = false
  await assert.rejects(call('drive.oauth'), /human/)
})
test('Concurrent offline refresh uses one exchange, binds the account, and forgets the protected token', async (t) => {
  const { ctx, p, call } = await fixture(t)
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls++
    assert.equal(url, 'https://oauth2.googleapis.com/token')
    assert.equal(options.body.get('grant_type'), 'refresh_token')
    assert.equal(options.body.get('refresh_token'), 'refresh-token-fixture')
    return Response.json({ access_token: 'replacement-token-fixture', expires_in: 3600 })
  })
  const drive = {
    provider: 'google',
    account: 'local@example.invalid',
    authorization: 'desktop',
    destination: 'root',
  }
  p.drive = drive
  remember(ctx, drive, 'old-access-token', {
    refresh: 'refresh-token-fixture',
    expires: Date.now() - 1,
    clientId: 'installed',
    clientSecret: 'client-secret',
  })
  const getToken = credentialsFor(ctx, drive)
  assert.deepEqual(await Promise.all([getToken(), getToken()]), [
    'replacement-token-fixture',
    'replacement-token-fixture',
  ])
  assert.equal(calls, 1)
  const folder = path.join(ctx.home, 'credentials')
  const [filename] = await readdir(folder)
  assert.ok(filename)
  assert.doesNotMatch(
    (await readFile(path.join(folder, filename), 'utf8')) + JSON.stringify(p),
    /token-fixture|client-secret/,
  )
  assert.throws(() => credentialsFor(ctx, { ...drive, account: 'different' }), /Reconnect/)
  // Simulate a new process importing the same encrypted vault.
  const restarted = await import('../core/drive-auth.mjs?newProcess')
  const afterRestart = restarted.credentialsFor(ctx, drive)
  assert.equal(await afterRestart(), 'replacement-token-fixture')
  assert.equal(calls, 2)
  await call('drive.disconnect')
  assert.deepEqual(await readdir(folder), [])
  await assert.rejects(getToken(), /session ended/)
})
const request = (url) =>
  new Promise((resolve, reject) =>
    get(url, (res) => {
      res.resume()
      resolve(res.statusCode)
    }).on('error', reject),
  )
test(
  'Installed-app authorization validates state, binds only loopback and uses a PKCE verifier',
  { skip: !process.env.MLM_LOOPBACK_TESTS },
  async (t) => {
    const { ctx, p, call } = await fixture(t)
    let redirect, challenge
    ctx.desktop.openExternal = async (input) => {
      const url = new URL(input)
      assert.equal(url.origin, 'https://accounts.google.com')
      assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.file')
      assert.equal(url.searchParams.get('access_type'), 'offline')
      assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
      assert.ok(!input.includes('secret'))
      redirect = url.searchParams.get('redirect_uri')
      assert.equal(new URL(redirect).hostname, '127.0.0.1')
      challenge = url.searchParams.get('code_challenge')
      const state = url.searchParams.get('state')
      assert.equal(await request(redirect + '?state=wrong&code=misdirected'), 400)
      assert.equal(await request(redirect + '?state=' + state + '&code=fixture'), 200)
    }
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      if (url.endsWith('/token')) {
        assert.equal(init.body.get('code'), 'fixture')
        assert.equal(init.body.get('redirect_uri'), redirect)
        assert.equal(
          createHash('sha256').update(init.body.get('code_verifier')).digest('base64url'),
          challenge,
        )
        return Response.json({
          access_token: 'fictional-access-token',
          refresh_token: 'fictional-refresh-token',
          expires_in: 3600,
        })
      }
      assert.equal(init.headers.Authorization, 'Bearer fictional-access-token')
      if (url.includes('about?')) return Response.json({ user: { emailAddress: 'fixture@example.invalid' } })
      if (url.includes('files/root?'))
        return Response.json({
          mimeType: 'application/vnd.google-apps.folder',
          capabilities: { canAddChildren: true },
        })
      throw Error('Unexpected request')
    })
    const result = await call('drive.oauth', {
      clientId: 'sample-token.apps.googleusercontent.com',
      clientSecret: 'client-secret',
      destination: 'root',
    })
    assert.ok(result.connected)
    assert.doesNotMatch(JSON.stringify(p), /fictional-|secret/)
    forget(ctx)
  },
)
