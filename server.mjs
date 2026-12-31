import http from 'node:http'
import fs from 'node:fs'
import { randomBytes } from 'node:crypto'
import { open } from './core/catalog.mjs'
export async function serve({ port = 0, picker, notify, desktop } = {}) {
  const catalog = open(undefined, desktop),
    secret = randomBytes(32).toString('hex'),
    cleanups = []
  const start = async (key) => {
    const ctx = catalog.context(key)
    const { startArchive } = await import('./core/archive.mjs')
    cleanups.push(startArchive(ctx))
    const { startExecution } = await import('./core/execution.mjs')
    if (startExecution) cleanups.push(startExecution(ctx))
    try {
      const { startWatchers } = await import('./core/discovery.mjs')
      cleanups.push(startWatchers(ctx))
    } catch (e) {
      console.error(e.message)
    }
    try {
      if (
        ctx.read().runs.some((r) => r.status === 'running') ||
        ctx.read().jobs.some((j) => j.status === 'starting')
      )
        await ctx.dispatch('run.reconcile')
    } catch (e) {
      console.error(e.message)
    }
  }
  for (let p of catalog.list()) await start(p.id)
  if (notify) {
    const watched = new Map()
    const poll = () => {
      for (const p of catalog.list()) {
        if (watched.get(p.id) === p.revision) continue
        watched.set(p.id, p.revision)
        const snapshot = catalog.context(p.id).metadata()
        if (snapshot.settings.notifications) notify(snapshot)
      }
    }
    poll()
    const timer = setInterval(poll, 10000)
    timer.unref()
    cleanups.push(() => clearInterval(timer))
  }
  let origin
  const server = http.createServer(async (req, res) => {
    const json = (data, status = 200) => {
      res.setHeader('Content-Type', 'application/json')
      res.writeHead(status)
      res.end(JSON.stringify(data))
    }
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    )
    if ('http://' + req.headers.host !== origin) return json({}, 403)
    try {
      if (req.method === 'POST' && req.url === '/api') {
        if (req.headers.origin !== origin || req.headers['x-mlm'] !== secret)
          return json({ error: 'Unauthorized. Reopen the application.' }, 403)
        let body = '',
          size = 0
        req.setEncoding('utf8')
        for await (const chunk of req) {
          size += chunk.length
          if (size > 16777216) throw Error('Request too large')
          body += chunk
        }
        const { action, project, args } = JSON.parse(body)
        if (action === 'pick') {
          if (!picker)
            throw Error('Type the absolute path or open the desktop app for a native folder picker.')
          return json(await picker(args))
        }
        const ctx = catalog.context(project || 'transformer')
        const result = await ctx.dispatch(action, args)
        if (action === 'catalog.location') return json({ ...result, picker: !!picker })
        if (action === 'create' || action === 'catalog.import') await start(result.id)
        if (notify && action === 'get' && result.settings.notifications) notify(result)
        return json(result)
      }
      if (req.method === 'GET' && /^\/(?:[a-zA-Z0-9_-]+\.(?:js|css|woff2|svg))?$/.test(req.url)) {
        const name = req.url === '/' ? 'index.html' : req.url.slice(1)
        const data = fs.readFileSync(new URL('./dist/' + name, import.meta.url))
        res.setHeader(
          'Content-Type',
          {
            html: 'text/html; charset=utf-8',
            css: 'text/css',
            js: 'text/javascript',
            woff2: 'font/woff2',
            svg: 'image/svg+xml',
          }[name.split('.').pop()],
        )
        res.end(data)
        return
      }
      return json({}, 404)
    } catch (e) {
      return json({ error: e.message }, 400)
    }
  })
  await new Promise((resolve, reject) => server.on('error', reject).listen(port, '127.0.0.1', resolve))
  origin = 'http://127.0.0.1:' + server.address().port
  return {
    busy: () =>
      catalog.list().some(
        (p) =>
          p.running ||
          catalog
            .context(p.id)
            .read()
            .transfers.some((t) => ['running', 'uploading', 'downloading'].includes(t.status)),
      ),
    url: origin + '/#' + secret,
    close() {
      server.close()
      for (let fn of cleanups) fn?.()
      catalog.close()
    },
  }
}
