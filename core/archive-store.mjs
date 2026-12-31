// Immutable, independently verified parts are the resume unit for both backends.
// Bearer credentials live only in this process, and never in projects or URLs.
import { constants as fs, promises as io } from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'
import path from 'node:path'
import { authorize, credentialsFor, remember, forget } from './drive-auth.mjs'

export const PART = 8 * 1024 * 1024
export const hash = (data) => createHash('sha256').update(data).digest('hex')
export function requireThat(ok, message) {
  if (!ok) throw Error(message)
}
export async function realDirectory(folder) {
  requireThat(typeof folder === 'string' && path.isAbsolute(folder), 'Choose an absolute folder path')
  const real = await io.realpath(folder)
  requireThat((await io.stat(real)).isDirectory(), 'Choose a directory')
  return real
}
export async function freeSpace(folder) {
  const vol = await io.statfs(folder)
  return { available: vol.bavail * vol.bsize, used: (vol.blocks - vol.bfree) * vol.bsize }
}
export function folderInside(folder, parent) {
  const rel = path.relative(parent, folder)
  return !(rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel))
}
const driveId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(id)

class GoogleStore {
  constructor(token, destination) {
    requireThat(driveId(destination), 'Supply a Google Drive folder ID')
    requireThat(
      typeof token === 'function' ||
        (typeof token === 'string' && /^[A-Za-z0-9._~+\/=-]{10,8192}$/.test(token)),
      'Reconnect with a Google Drive access token',
    )
    this.token = token
    this.destination = destination
  }
  async request(route, init = {}, retry = false) {
    const token = typeof this.token === 'function' ? await this.token(retry) : this.token
    const res = await fetch('https://www.googleapis.com/' + route, {
      ...init,
      headers: { ...init.headers, Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(120000),
      redirect: 'error',
    })
    if (res.status === 401 && !retry && typeof this.token === 'function')
      return this.request(route, init, true)
    requireThat(
      res.ok,
      'Google Drive HTTP ' + res.status + (res.status === 401 ? ' — reconnect with a fresh token' : ''),
    )
    return res
  }
  async status() {
    const { user, storageQuota } = await (
      await this.request('drive/v3/about?fields=user(emailAddress),storageQuota')
    ).json()
    const folder = await (
      await this.request(
        'drive/v3/files/' + this.destination + '?fields=mimeType,trashed,shared,capabilities(canAddChildren)',
      )
    ).json()
    requireThat(
      !folder.trashed &&
        folder.mimeType === 'application/vnd.google-apps.folder' &&
        folder.capabilities?.canAddChildren,
      'Select a writable Drive folder',
    )
    const used = Number(storageQuota?.usage ?? 0)
    requireThat(!folder.shared, 'Use a private Google Drive folder for backups')
    return {
      account: user.emailAddress,
      used,
      available: storageQuota?.limit ? Number(storageQuota.limit) - used : null,
    }
  }
  async put(data, kind, reportName, revision) {
    const boundary = randomUUID()
    const mime = reportName ? 'text/html' : 'application/octet-stream'
    const meta = JSON.stringify(
      reportName
        ? { name: reportName, mimeType: mime, parents: ['root'] }
        : {
            name: 'MLM-' + boundary + '.' + kind,
            parents: [this.destination],
            ...(revision ? { appProperties: revision } : {}),
          },
    )
    const body = Buffer.concat([
      Buffer.from(
        '--' +
          boundary +
          '\r\nContent-Type: application/json\r\n\r\n' +
          meta +
          '\r\n--' +
          boundary +
          '\r\nContent-Type: ' +
          mime +
          '\r\n\r\n',
      ),
      data,
      Buffer.from('\r\n--' + boundary + '--\r\n'),
    ])
    const res = await this.request('upload/drive/v3/files?uploadType=multipart&fields=id', {
      method: 'POST',
      headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
      body,
    })
    const { id } = await res.json()
    requireThat(driveId(id), 'Google Drive did not return a file ID')
    return id
  }
  async appendRevision(channel, data) {
    const sha256 = hash(data)
    const id = await this.put(data, 'json', null, { mlmStream: channel, sha256 })
    return { id, size: data.length, sha256 }
  }
  async revisions(channel) {
    requireThat(/^[a-f0-9]{64}$/.test(channel), 'Invalid revision stream')
    const out = []
    let pageToken
    do {
      const q =
        "trashed=false and '" +
        this.destination +
        "' in parents and appProperties has { key='mlmStream' and value='" +
        channel +
        "' }"
      const params = new URLSearchParams({
        q,
        pageSize: 500,
        fields: 'nextPageToken,files(id,size,appProperties)',
        ...(pageToken ? { pageToken } : {}),
      })
      const data = await (await this.request('drive/v3/files?' + params)).json()
      for (const f of data.files) out.push({ id: f.id, sha256: f.appProperties.sha256, size: Number(f.size) })
      pageToken = data.nextPageToken
    } while (pageToken)
    return out
  }
  async reportState(id) {
    requireThat(driveId(id), 'Invalid report ID')
    const res = await this.request(
      'drive/v3/files/' + id + '?fields=id,ownedByMe,trashed,shared,name,mimeType,version',
    )
    const state = await res.json()
    requireThat(
      state.id === id && state.ownedByMe && !state.trashed && state.mimeType === 'text/html',
      'The selected report is not a standalone file owned by the connected account',
    )
    return state
  }
  async grantRead(id, recipient) {
    requireThat(driveId(id), 'Invalid report ID')
    const res = await this.request(
      'drive/v3/files/' + id + '/permissions?sendNotificationEmail=false&fields=id,role,type',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'user', role: 'reader', emailAddress: recipient }),
      },
    )
    const permission = await res.json()
    requireThat(
      permission.role === 'reader' && permission.type === 'user' && permission.id,
      'Could not confirm a read-only permission',
    )
    return permission.id
  }
  async get(id, size) {
    requireThat(driveId(id), 'Invalid Drive file ID')
    const res = await this.request('drive/v3/files/' + id + '?alt=media')
    const parts = []
    let bytes = 0
    for await (const b of res.body) {
      bytes += b.length
      requireThat(bytes <= size, 'Drive size mismatch')
      parts.push(b)
    }
    return Buffer.concat(parts)
  }
}

class LocalStore {
  constructor(destination) {
    this.destination = destination
    this.folder = path.join(destination, '.mlm-archive')
  }
  async ensureFolder() {
    const parent = await realDirectory(this.destination)
    requireThat(parent === this.destination, 'Archive volume moved')
    try {
      await io.mkdir(this.folder, { mode: 0o700 })
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
    }
    requireThat((await realDirectory(this.folder)) === this.folder, 'Archive location cannot be a link')
  }
  async status() {
    return { account: 'Local archive', ...(await freeSpace(this.destination)) }
  }
  async put(data, kind) {
    await this.ensureFolder()
    const id = randomUUID() + '.' + kind
    const handle = await io.open(path.join(this.folder, id), 'wx', 0o600)
    try {
      await handle.writeFile(data)
      await handle.sync()
    } finally {
      await handle.close()
    }
    return id
  }
  async appendRevision(channel, data) {
    requireThat(/^[a-f0-9]{64}$/.test(channel), 'Invalid revision stream')
    const id = await this.put(data, 'json')
    const obj = { id, size: data.length, sha256: hash(data) }
    await readVerified(this, obj)
    // Publish the zero-byte marker last. An interrupted write cannot become a
    // visible revision and a concurrent client cannot overwrite another one.
    const marker = ['revision', channel, id, obj.size, obj.sha256].join('_') + '.v1'
    await io.writeFile(path.join(this.folder, marker), '', { flag: 'wx', mode: 0o600 })
    return obj
  }
  async revisions(channel) {
    requireThat(/^[a-f0-9]{64}$/.test(channel), 'Invalid revision stream')
    try {
      requireThat((await realDirectory(this.folder)) === this.folder, 'Archive location changed')
    } catch (e) {
      if (e.code === 'ENOENT') return []
      throw e
    }
    const out = []
    for (const entry of await io.readdir(this.folder)) {
      if (!entry.startsWith('revision_' + channel + '_')) continue
      const match = /^revision_[0-9a-f]{64}_([0-9a-f-]{36}\.json)_(\d+)_([a-f0-9]{64})\.v1$/.exec(entry)
      if (match) out.push({ id: match[1], size: Number(match[2]), sha256: match[3] })
    }
    return out
  }
  async get(id, size) {
    requireThat(/^[0-9a-f-]{36}\.(part|json)$/.test(id), 'Invalid archive file ID')
    requireThat((await realDirectory(this.folder)) === this.folder, 'Archive location changed')
    const file = path.join(this.folder, id)
    const stat = await io.lstat(file)
    requireThat(
      stat.isFile() && stat.nlink === 1 && stat.size === size,
      'Archive size mismatch or redirected file',
    )
    const handle = await io.open(file, fs.O_RDONLY | (fs.O_NOFOLLOW || 0))
    try {
      const current = await handle.stat()
      requireThat(
        current.ino === stat.ino && current.dev === stat.dev && current.size === size,
        'Archive object changed',
      )
      return await handle.readFile()
    } finally {
      await handle.close()
    }
  }
}
export async function connect(ctx, args) {
  const google = args.provider === 'google'
  const destination = google ? args.destination : await realDirectory(args.destination)
  const auth = google && args.authorize ? await authorize(ctx, args) : null
  const store = google ? new GoogleStore(auth?.token || args.token, destination) : new LocalStore(destination)
  const status = await store.status()
  const drive = { provider: google ? 'google' : 'local', destination, account: status.account }
  if (auth) drive.authorization = 'desktop'
  if (google) remember(ctx, drive, auth?.token || args.token, auth)
  else forget(ctx)
  ctx.edit((p) => {
    p.drive = drive
  })
  return { ...drive, ...status, connected: true }
}
export function disconnect(ctx) {
  forget(ctx)
  ctx.edit((p) => {
    delete p.drive
  })
  return { connected: false }
}
export function getStore(ctx, expected) {
  const drive = (ctx.metadata?.() ?? ctx.read()).drive
  requireThat(drive, 'Connect an archive destination first')
  requireThat(
    !expected || ['provider', 'account', 'destination'].every((k) => drive[k] === expected[k]),
    'Reconnect the archive’s original account and destination',
  )
  if (drive.provider === 'google') {
    return new GoogleStore(credentialsFor(ctx, drive), drive.destination)
  }
  return new LocalStore(drive.destination)
}
export async function status(ctx) {
  const drive = (ctx.metadata?.() ?? ctx.read()).drive
  if (!drive) return { connected: false }
  try {
    const info = await getStore(ctx).status()
    return { ...drive, ...info, connected: true }
  } catch (e) {
    return { ...drive, connected: false, error: e.message }
  }
}
export async function readVerified(store, part) {
  const data = await store.get(part.id, part.size)
  requireThat(
    data.length === part.size && hash(data) === part.sha256,
    'Archive checksum mismatch for ' + part.id,
  )
  return data
}
export async function putPart(store, data, kind = 'part') {
  return { id: await store.put(data, kind), size: data.length, sha256: hash(data) }
}
