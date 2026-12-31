// The event ID is the retry key across all runs in one project. Keep one
// authoritative copy of each receipt, in arrival order, in the same database
// transaction as the measurements it acknowledges.
export function createReceipts(db) {
  db.exec(`
    CREATE TABLE run_events (
      project TEXT NOT NULL REFERENCES projects(id) DEFERRABLE INITIALLY DEFERRED,
      run TEXT NOT NULL,
      position INTEGER NOT NULL CHECK(position>=0),
      data TEXT NOT NULL,
      PRIMARY KEY(project,run,position)
    ) WITHOUT ROWID;
    CREATE INDEX run_event_id ON run_events(project,data -> '$.id');
  `)
}

export function eventStore(db) {
  // Prepared lazily because these tables don't exist before the upgrade.
  let match, read, insert, clear
  const pinned = new WeakMap()
  const lookup = (project, eventId) => {
    if (typeof eventId !== 'string' || !eventId) return
    // Both sides use JSON.stringify's exact spelling. Binding the decoded
    // text can replace unpaired UTF-16 surrogates and break retry identity.
    match ??= db.prepare("SELECT run FROM run_events WHERE project=? AND data -> '$.id'=?")
    const hits = match.all(project.id, JSON.stringify(eventId))
    if (hits.length) {
      // Preserve the original project order even in a legacy catalog
      // containing the same receipt on more than one run.
      const run = project.runs.find((r) => hits.some((hit) => hit.run === r.id))
      if (!run) throw Error('Orphaned event receipt')
      return run
    }
  }
  function remove(key, run) {
    clear ??= db.prepare('DELETE FROM run_events WHERE project=? AND run=?')
    clear.run(key, run)
  }
  function append(key, run, rows, offset = 0) {
    insert ??= db.prepare('INSERT INTO run_events(project,run,position,data) VALUES(?,?,?,?)')
    for (const row of rows) insert.run(key, run, offset++, JSON.stringify(row))
    return offset
  }

  // Full reads still expose the original array and must remain a snapshot
  // after another process commits or the catalog closes. Defer creating the
  // individual JS objects. Metadata, UI reads and compact writes skip this.
  function readRows(key, id, expected) {
    read ??= db.prepare(`SELECT count(*) AS n, max(position) AS last, json_group_array(json(data)) AS rows
      FROM (SELECT position,data FROM run_events WHERE project=? AND run=? ORDER BY position)`)
    const { n, last, rows } = read.get(key, id)
    if (n !== expected || (n && last !== n - 1)) throw Error('Missing catalog event receipts for ' + id)
    return rows
  }
  function restore(key, run, defer) {
    if (run.receiptsLength == null) return
    const { id, receiptsLength: n } = run
    delete run.receiptsLength
    const state = { key, id, n }
    const load = () => readRows(key, id, n)
    // An edit that returns a detached result can consult SQLite on first
    // access. Normal reads pin their own copy before the transaction closes.
    if (defer) state.load = defer(load)
    else state.rows = load()
    const set = (value) =>
      Object.defineProperty(run, 'receipts', { value, enumerable: true, configurable: true, writable: true })
    const get = () => {
      const events = JSON.parse((state.rows ??= state.load()))
      set(events)
      return events
    }
    state.get = get
    pinned.set(run, state)
    Object.defineProperty(run, 'receipts', { enumerable: true, configurable: true, get, set })
  }
  function save(key, run, info, existing, original) {
    const prior = original ? pinned.get(run) : undefined
    if (prior?.key === key && prior.id === run.id) {
      if (
        Object.getOwnPropertyDescriptor(run, 'receipts')?.get === prior.get ||
        (prior.rows != null && JSON.stringify(run.receipts) === prior.rows)
      ) {
        info.receiptsLength = prior.n
        return
      }
    }
    if (existing) remove(key, run.id)
    if (run.receipts != null) {
      if (!Array.isArray(run.receipts)) throw Error('Invalid catalog event receipts')
      info.receiptsLength = append(key, run.id, run.receipts)
    }
  }
  function check(project) {
    const remaining = new Map(
      project.runs.filter((r) => r.receiptsLength).map((r) => [r.id, r.receiptsLength]),
    )
    for (const row of db
      .prepare('SELECT run,position,data FROM run_events WHERE project=? ORDER BY run DESC,position DESC')
      .iterate(project.id)) {
      if (remaining.get(row.run) !== row.position + 1 || typeof JSON.parse(row.data)?.id !== 'string')
        throw Error('Invalid catalog event receipt for ' + row.run)
      remaining.set(row.run, row.position)
    }
    for (const count of remaining.values()) if (count) throw Error('Missing catalog event receipts')
  }
  return { lookup, remove, append, restore, save, check }
}
