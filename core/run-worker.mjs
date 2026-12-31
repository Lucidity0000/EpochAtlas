// One detached recorder per approved command. IPC is only the startup and
// completion handshake. After startup the catalog is the control channel.
import { open } from './catalog.mjs'
import { recordCommand } from './execution.mjs'
import { scrub } from './recorder.mjs'

function reply(value) {
  return new Promise((resolve) => {
    if (!process.connected) return resolve()
    // A closed client must never take down the monitor or its pipes.
    try {
      process.send(value, () => resolve())
    } catch {
      resolve()
    }
  })
}

if (process.send)
  process.once('message', async ({ home, project, actor, client, id, wait, command, batchId }) => {
    let catalog
    const controller = new AbortController()
    const interrupt = (message) => {
      if (message === 'interrupt') controller.abort()
    }
    process.on('message', interrupt)
    try {
      catalog = open(home)
      const ctx = catalog.context(project, true, actor, client)
      const ready = (run) => {
        if (!wait) void reply({ run })
      }
      const result = await recordCommand(ctx, id, command, controller.signal, ready, batchId)
      if (wait) await reply({ run: result.id, check: result.check })
    } catch (e) {
      await reply({ error: scrub(e.message) })
    } finally {
      process.off('message', interrupt)
      catalog?.close()
      if (process.connected) process.disconnect()
    }
  })
