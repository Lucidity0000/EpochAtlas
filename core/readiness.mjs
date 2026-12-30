// Only explicitly registered inputs are read. No model deserializer or project code is run.
import path from 'node:path'
import { identifyFile } from './recorder.mjs'
import { now, id } from './example.mjs'
import { canonical } from './analytics.mjs'

function inputs(p, run, checkpoint, home) {
  const r = p.runs.find((r) => r.id === run)
  if (!r) throw Error('Unknown attempt')
  const j = p.jobs.find((j) => j.run === r.id && j.id === r.job)
  const candidates = []
  const seen = new Set()
  function add(key) {
    if (seen.has(key)) return
    seen.add(key)
    const c = p.runs.flatMap((r) => r.checkpoints).find((c) => c.id === key)
    if (!c || !c.files?.length) {
      candidates.push({ checkpoint: key, missing: true })
      return
    }
    for (const f of c.files)
      candidates.push({
        checkpoint: key,
        id: f.id,
        role: f.role,
        name: f.name,
        path: f.path,
        sha256: f.sha256,
        status: f.status,
        demo: f.demo,
      })
    for (const base of c.dependencies || []) add(base)
  }
  if (checkpoint) {
    if (!r.checkpoints.some((c) => c.id === checkpoint)) throw Error('Unknown checkpoint')
    add(checkpoint)
  }
  if (j && /^[\da-f-]{36}$/.test(j.id)) {
    const source = path.resolve(home, 'jobs', j.id, 'source')
    for (const file of j.manifest?.files || []) {
      const location = path.resolve(source, file.path)
      if (!location.startsWith(source + path.sep)) throw Error('Invalid snapshot path')
      candidates.push({
        role: 'source',
        name: file.path,
        path: location,
        sha256: file.sha256,
        status: 'local',
      })
    }
    for (const f of j.inputs || [])
      candidates.push({ role: 'input', name: f.name, path: f.path, sha256: f.sha256, status: f.status })
  }
  return candidates
}

export async function checkReadiness(ctx, { run, checkpoint }) {
  const candidates = inputs(ctx.read(), run, checkpoint, ctx.home)
  const findings = []
  for (const f of candidates) {
    const entry = { name: f.name || f.checkpoint, role: f.role, checkpoint: f.checkpoint }
    if (!f.path || f.demo || f.status !== 'local')
      entry.status = f.demo ? 'Example only' : f.status || 'Unavailable'
    else
      try {
        const current = await identifyFile(f.path, f.role)
        entry.sha256 = current.sha256
        entry.status = !f.sha256
          ? 'No previous hash'
          : current.sha256 === f.sha256
            ? 'Verified'
            : 'Content changed'
      } catch (e) {
        entry.status = e.code || 'Read failed'
      }
    findings.push(entry)
  }
  return ctx.edit((p) => {
    if (canonical(inputs(p, run, checkpoint, ctx.home)) !== canonical(candidates))
      throw Error('The inputs changed during the check. Check again.')
    const r = p.runs.find((r) => r.id === run)
    const result = { id: id(), created: now(), actor: ctx.actor, checkpoint, findings }
    ;(r.readiness ??= []).unshift(result)
    return result
  })
}
