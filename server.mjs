import http from 'node:http'
import { pipeline } from 'node:stream/promises'
import fs from 'node:fs'
import { randomBytes } from 'node:crypto'
import { open } from './core/catalog.mjs'

export async function serve({ port = 0, picker, notify, desktop, home } = {}) {
  const catalog = open(home, desktop),
    secret = randomBytes(32).toString('hex'),
    watched = new Map()
  let closed = false,
    polling = false,
    lastVersion
  const executing = new Set()
  // Use one clock for the entire catalog. Leave idle projects without
  // timers or live contexts, including while the window is minimized.
  async function sync() {
    const version = catalog.version()
    if (version === lastVersion) return
    for (const item of catalog.list()) {
      if (closed) return
      const state = watched.get(item.id) || {}
      if (state.revision === item.revision) continue
      watched.set(item.id, state)
      const ctx = catalog.context(item.id)
      const p =
        item.hasRoots == null || item.archivePending == null || item.executionPending == null
          ? ctx.serviceSummary()
          : item
      if (
        !state.archive &&
        (p.archivePending !== false || (state.revision == null && p.transferring !== false))
      ) {
        const { startArchive } = await import('./core/archive.mjs')
        if (closed) return
        state.archive = startArchive(ctx)
      } else if (state.archive && !p.archivePending && !p.transferring) {
        state.archive()
        delete state.archive
      }
      if (!state.watcher && p.hasRoots !== false) {
        const { startWatchers } = await import('./core/discovery.mjs')
        if (closed) return
        state.watcher = startWatchers(ctx)
      } else if (state.watcher && p.hasRoots === false) {
        state.watcher()
        delete state.watcher
      }
      if (p.executionPending !== false) {
        if (!state.execution) {
          const { executionService } = await import('./core/execution.mjs')
          if (closed) return
          state.execution = executionService(ctx)
        }
        executing.add(state.execution.tick)
      } else if (state.execution) {
        executing.delete(state.execution.tick)
        state.execution.close()
        delete state.execution
      }
      if (
        state.revision == null &&
        (p.running || (p.starting ?? ctx.metadata().jobs.some((j) => j.status === 'starting')))
      )
        await ctx.dispatch('run.reconcile').catch((e) => console.error(e.message))
      if (closed) return
      if (notify && p.notifications !== false) {
        const snapshot = ctx.metadata()
        if (snapshot.settings.notifications) notify(snapshot)
      }
      state.revision = item.revision
    }
    lastVersion = version
  }
  const poll = async () => {
    if (polling || closed) return
    polling = true
    try {
      await sync()
      if (!closed) for (const tick of executing) void tick()
    } finally {
      polling = false
    }
  }
  await sync()
  const timer = setInterval(() => poll().catch((e) => console.error(e.message)), 2000)
  timer.unref()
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
        if (action === 'list' && args?.volumes && Object.hasOwn(args, 'ifVersion')) {
          const version = catalog.version()
          if (args.ifVersion === version) return json({ version })
          return json({ version, items: await ctx.dispatch(action, args) })
        }
        if (action === 'plot.get') {
          const json = ctx.frozenPlot(args.id)
          res.setHeader('Content-Type', 'application/json')
          await pipeline(json(), res)
          return
        }
        if (action === 'plot.evidence') return json(ctx.figureEvidence(args.run))
        if (action === 'queue.sourceFiles') return json(ctx.sourceFiles(args.digest))
        if (action === 'get' && Array.isArray(args?.knownBlocks)) {
          const snapshot = ctx.snapshot(args.knownBlocks, args)
          if (notify && snapshot.project.settings.notifications) notify(snapshot.project)
          res.setHeader('Content-Type', 'application/json')
          await pipeline(snapshot.json(), res)
          return
        }
        const result = await ctx.dispatch(action, args)
        if (args?.compact === true && ['correct', 'plot.save'].includes(action))
          return json({ id: result.id })
        if (action === 'catalog.location') return json({ ...result, picker: !!picker })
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
      if (res.headersSent || res.destroyed) return res.destroy()
      return json({ error: e.message }, 400)
    }
  })
  await new Promise((resolve, reject) => server.on('error', reject).listen(port, '127.0.0.1', resolve))
  origin = 'http://127.0.0.1:' + server.address().port
  return {
    busy: () =>
      catalog.list().some((p) => {
        if (p.running || p.starting || p.transferring) return true
        if (p.transferring === false) return false
        const project = catalog.context(p.id).metadata()
        return (
          project.jobs.some((j) => j.status === 'starting') ||
          project.transfers.some((t) => ['queued', 'running', 'uploading', 'downloading'].includes(t.status))
        )
      }),
    url: origin + '/#' + secret,
    close() {
      closed = true
      clearInterval(timer)
      server.close()
      for (const state of watched.values()) {
        state.execution?.close()
        state.watcher?.()
        state.archive?.()
      }
      executing.clear()
      watched.clear()
      catalog.close()
    },
  }
}
