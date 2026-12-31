// React retains the prior render until the following update. Narrow the
// displayed copy immediately on navigation, while the last complete block
// cache stays available for the in-flight read and for rapid navigation back.
export function previewProject(previous, { metadataOnly, onlyRun }) {
  if (!previous || previous.metadataOnly) return previous
  if (!metadataOnly && (!onlyRun || previous.onlyRun === onlyRun)) return previous
  // Moving directly between two runs needs a fresh set of measurements.
  if (previous.onlyRun) {
    metadataOnly = true
    onlyRun = null
  }
  const runs = previous.project.runs.map((r) => {
    if (r.id === onlyRun) return r
    const { points, logs, telemetry, ...summary } = r
    if (logs || telemetry?.length) summary.diagnosticsDeferred = true
    return summary
  })
  return { project: { ...previous.project, runs }, metadataOnly, onlyRun }
}

// Retain only blocks referenced by the active snapshot. A failed or superseded
// refresh must leave the displayed project and its cache intact.
export function restoreProject(
  { project, revision, blocks, metadataOnly = false, onlyRun = null },
  previous,
) {
  if (previous?.project.id !== project.id) previous = undefined
  const cache = new Map()
  const series = new Map()
  const discovered = new Set()
  if (metadataOnly) return { project, revision, metadataOnly, onlyRun: null, cache, series, discovered }
  function restore(owner, field) {
    const digests = owner[field]
    const key = JSON.stringify([field, owner.id])
    const prior = previous?.series.get(key)
    const same = prior?.digests.length === digests.length && digests.every((d, i) => d === prior.digests[i])
    let rows = same ? prior.rows : []
    for (const digest of digests) {
      let block = cache.get(digest) ?? previous?.cache.get(digest)
      if (!block) {
        const data = blocks[digest]
        if (!Array.isArray(data)) throw Error('Missing catalog data block')
        block = { data }
      }
      cache.set(digest, block)
      if (field === 'points') {
        if (!block.metrics) {
          const metrics = new Set()
          for (const point of block.data) for (const name of Object.keys(point.values)) metrics.add(name)
          block.metrics = metrics
        }
        for (const name of block.metrics) discovered.add(name)
      }
      if (!same) {
        if (digests.length === 1) rows = block.data
        else for (const point of block.data) rows.push(point)
      }
    }
    if (rows.length !== owner[field + 'Length']) throw Error('Incomplete measurements for ' + owner.id)
    delete owner[field + 'Length']
    owner[field] = rows
    series.set(key, { digests, rows })
  }
  for (const run of project.runs) if (!onlyRun || run.id === onlyRun) restore(run, 'points')
  for (const plot of project.plots) if (plot.frozen) restore(plot, 'frozen')
  return { project, revision, metadataOnly, onlyRun, cache, series, discovered }
}
