import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { open } from '../core/catalog.mjs'
import { compare, matchedSeeds, predictions, metric, observationEvidence } from '../core/analytics.mjs'
import { example } from '../core/example.mjs'
function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'research-'))
  const dbs = []
  t.after(() => {
    dbs.reverse().forEach((db) => db.close())
    rmSync(home, { recursive: true, force: true })
  })
  function track(db) {
    dbs.push(db)
    return db
  }
  return {
    home,
    file: join(home, 'catalog.sqlite'),
    track,
    connect: () => track(open(home)).context('transformer'),
  }
}
test('Schema migration preserves original catalog, large measurements and empty snapshots across clients', async (t) => {
  const { file, track, connect } = setup(t),
    old = new DatabaseSync(file),
    p = example()
  old.exec('CREATE TABLE projects(id TEXT PRIMARY KEY,data TEXT NOT NULL);PRAGMA user_version=1;')
  p.runs[0].points = Array.from({ length: 2555 }, (_, i) => ({ epoch: i, values: { val_loss: i + 1 } }))
  p.plots = [{ id: 'keep', frozen: [{ value: 15 }] }, { id: 'empty', frozen: [] }, { id: 'live' }]
  old.prepare('INSERT INTO projects VALUES(?,?)').run(p.id, JSON.stringify(p))
  old.close()
  const a = connect(),
    b = connect()
  const c = await a.dispatch('catalog.check'),
    backup = track(new DatabaseSync(c.migrations[0].backup, { readOnly: true }))
  assert.equal(backup.prepare('PRAGMA user_version').get().user_version, 1)
  assert.equal(JSON.parse(backup.prepare('SELECT data FROM projects').get().data).runs[0].points.length, 2555)
  const db = track(new DatabaseSync(file))
  const watch = () =>
    db.prepare('SELECT block,digest FROM series WHERE stream LIKE ? ORDER BY block').all('%R004%')
  const before = watch()
  assert.equal(before.length, 3)
  b.edit((p) => p.runs[0].points.push({ epoch: 2555, values: { val_loss: 42 } }))
  assert.deepEqual(watch().slice(0, 2), before.slice(0, 2))
  assert.notDeepEqual(watch()[2], before[2])
  assert.equal(a.read().runs[0].points.length, 2556)
  assert.deepEqual(
    a.read().plots.map((q) => q.frozen),
    [[{ value: 15 }], [], undefined],
  )
  assert.throws(() =>
    a.edit((p) => {
      p.runs[0].points.length = 0
      throw Error('stop')
    }),
  )
  assert.equal(b.read().runs[0].points.length, 2556)
  assert.equal((await a.dispatch('catalog.backup')).version, 3)
  db.prepare('UPDATE series SET digest=? WHERE block=1').run('corrupt')
  await assert.rejects(b.dispatch('catalog.check'), /integrity/)
})
test('Nested formulas apply to future events and reject cycles and overwriting measurements', async (t) => {
  const ctx = setup(t).connect(),
    d = (name, formula, options) =>
      ctx.dispatch('metric', { key: name, name, formula, precision: 3, ...options })
  await d('a', 'val_accuracy + val_loss', { missing: 'zero' })
  await d('b', '2*a')
  await assert.rejects(d('a', 'b+1'), /cycle/)
  await assert.rejects(d('b', 'unknown'), /Unknown metric/)
  const run = await ctx.dispatch('run.register', { experiment: 'trial' })
  await ctx.dispatch('run.metric', { run: run.id, values: { val_accuracy: 4 } })
  await assert.rejects(ctx.dispatch('run.metric', { run: run.id, values: { a: 1 } }))
  const result = () => ctx.read().runs.find((r) => r.id === run.id).points[0].values
  assert.equal(result().b, 8)
  await d('a', 'val_accuracy*2')
  assert.equal(result().b, 16)
  await d('b', 'a+1', { group: 'another' })
  assert.equal(result().b, undefined)
})
test('Matched seeds exclude ambiguous duplicates, unknown settings and failed attempts', () => {
  const p = example(),
    base = {
      dataset: 'v1',
      split: 'dev',
      evaluation: 'eval',
      preprocessing: 'p',
      observed: { rate: 1 },
      revision: '1',
      status: 'completed',
    }
  const group = [0, 1, 2, 3, 3, null, 4].map((seed) => ({
    ...base,
    seed,
    points: [{ values: { val_accuracy: seed + 1 } }],
    status: seed === 4 ? 'failed' : 'completed',
  }))
  const [result] = matchedSeeds(group, p.metrics[0])
  assert.equal(result.summary.n, 3)
  assert.equal(result.summary.mean, 2)
  assert.ok(result.summary.ci > 2.48)
  assert.ok(result.warnings.includes('Missing seed'))
})
test('Registered dataset revisions detect replacement', async (t) => {
  const { home, connect } = setup(t),
    ctx = connect(),
    file = join(home, 'examples.csv')
  writeFileSync(file, 'id,value\n1,2')
  const r = await ctx.dispatch('dataset.add', { name: 'Data', version: '1', path: file })
  assert.equal((await ctx.dispatch('dataset.check', r)).sha256, r.file.sha256)
  writeFileSync(file, 'id,value\n1,3')
  await assert.rejects(ctx.dispatch('dataset.check', r), /changed/)
})
test('Queue and collect two real checkpoint evaluations on a shared protocol, preserving training data', async (t) => {
  const { connect, home } = setup(t),
    ctx = connect()
  const cwd = resolve('sdk'),
    py = process.platform === 'win32' ? 'python' : 'python3'
  const train = await ctx.dispatch('run.launch', {
    experiment: 'linear',
    command: [py, 'example.py'],
    seed: 42,
    cwd,
    wait: true,
  })
  assert.equal(train.status, 'completed', train.error)
  const ids = [],
    results = []
  const prompts = [
    { id: 'a', prompt: 1, expected: 3 },
    { id: 'b', prompt: -1, expected: -1 },
  ]
  for (const c of [train.checkpoints[0], train.checkpoints.at(-1)]) {
    const data = {
      name: 'Line',
      checkpoint: c.id,
      dataset: 'linear-v1',
      split: 'test',
      preprocessing: 'none',
      procedure: 'nearest-integer',
      cwd,
      prompts,
      command: [
        py,
        'evaluate.py',
        '--checkpoint',
        '{checkpoint}',
        '--prompts',
        '{prompts}',
        '--output',
        '{output}',
      ],
      confirm: true,
    }
    await assert.rejects(
      ctx.dispatch('evaluation.enqueue', { ...data, prompts: [prompts[0], prompts[0]] }),
      /unique/,
    )
    const entry = await ctx.dispatch('evaluation.enqueue', data)
    assert.ok(!readFileSync(join(home, 'evaluations', entry.id + '.jsonl'), 'utf8').includes('expected'))
    await assert.rejects(ctx.dispatch('evaluation.collect', entry), /Complete/)
    const run = await ctx.dispatch('queue.start', { id: entry.job, wait: true })
    assert.equal(run.status, 'completed', run.error)
    const output = join(run.output, 'predictions.jsonl'),
      valid = readFileSync(output)
    writeFileSync(output, '{"id":"a","prediction":3}\n')
    await assert.rejects(ctx.dispatch('evaluation.collect', entry), /Missing/)
    writeFileSync(output, valid)
    const final = await ctx.dispatch('evaluation.collect', entry)
    assert.equal(final.result.score, (await ctx.dispatch('evaluation.collect', entry)).result.score)
    if (!ids.length) {
      const edited = await ctx.dispatch('metric', { key: 'prompt_exact_match', precision: 3 })
      assert.equal(edited.source, 'Evaluation')
      // A prior release could already have saved the editor as the source.
      ctx.edit((p) => {
        metric(p, 'prompt_exact_match').source = 'Researcher'
      })
    }
    ids.push(entry.run)
    results.push(await ctx.dispatch('evaluation.results', entry))
  }
  const p = ctx.read()
  assert.equal(p.runs.find((r) => r.id === train.id).points.length, 20)
  assert.equal(p.runs.find((r) => r.id === ids[1]).points.length, 1)
  assert.equal(metric(p, 'prompt_exact_match').precision, 3)
  assert.equal(metric(p, 'prompt_exact_match').source, 'Evaluation')
  assert.equal(compare(p, ids, ids[0], 'prompt_exact_match')[1].comparable, true)
  assert.ok(predictions(...results).every((row) => row.status !== 'Unmatched'))
})
test('A matched-seed citation keeps measurements and confidence limits after a later correction', async (t) => {
  const { connect } = setup(t),
    ctx = connect(),
    ids = ['r1', 'r2', 'r3']
  for (const [i, run] of ids.entries()) {
    await ctx.dispatch('run.register', {
      id: run,
      experiment: 'ablation',
      revision: 'r',
      seed: i,
      observed: { learning_rate: 0.1, seed: i },
      dataset: 'dev',
      split: 'test',
      preprocessing: '1',
      evaluation: 'acc-v1',
    })
    await ctx.dispatch('run.metric', { run, values: { val_accuracy: 92 + i } })
    await ctx.dispatch('run.finalize', { run })
  }
  const question = await ctx.dispatch('note', { kind: 'question', text: 'Is the gain stable?' })
  const note = await ctx.dispatch('note', {
    kind: 'conclusion',
    text: 'Repeated at three seeds',
    subject: question.id,
    evidence: [{ run_id: ids[0], kind: 'seeds', ids, key: 'val_accuracy' }],
  })
  assert.equal(note.evidence[0].summary.mean, 93)
  assert.ok(note.evidence[0].summary.ci > 2.48)
  assert.deepEqual(
    note.evidence[0].measurements.map((m) => m.value),
    [92, 93, 94],
  )
  ctx.edit((p) => {
    p.runs.find((r) => r.id === ids[0]).points[0].values.val_accuracy = 88
  })
  const revision = await ctx.dispatch('note', { text: 'Corrected interpretation', supersedes: note.id })
  assert.equal(revision.evidence[0].summary.mean, 93)
})
test('Integrity recheck detects replaced weights independently from training status', async (t) => {
  const { home, connect } = setup(t),
    ctx = connect()
  const path = join(home, 'weights.bin')
  writeFileSync(path, 'model')
  const r = await ctx.dispatch('run.register', { experiment: 'test' })
  await ctx.dispatch('run.checkpoint', { run: r.id, path, epoch: 1 })
  const c = ctx.read().runs.find((x) => x.id === r.id).checkpoints[0]
  const verify = () => ctx.dispatch('readiness.check', { run: r.id, checkpoint: c.id })
  assert.equal((await verify()).findings[0].status, 'Verified')
  writeFileSync(path, 'other')
  assert.equal((await verify()).findings[0].status, 'Content changed')
  const after = ctx.read().runs.find((x) => x.id === r.id)
  assert.equal(after.readiness.length, 2)
  assert.equal(after.status, 'running')
})
test('Catalog rejects a newer schema without changing the version', (t) => {
  const { file, connect } = setup(t),
    db = new DatabaseSync(file)
  db.exec('PRAGMA user_version=42')
  assert.throws(connect, /newer version/)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 42)
  db.close()
})
test('A conflicting measurement needs explicit evidence when an epoch has repeated observations', async (t) => {
  const ctx = setup(t).connect()
  const r = await ctx.dispatch('run.register', { experiment: 'two' })
  for (const value of [1, 2])
    await ctx.dispatch('run.metric', { run: r.id, epoch: 5, values: { val_loss: value } })
  const evidence = { run_id: r.id, epoch: 5, metric: 'val_loss' }
  await assert.rejects(ctx.dispatch('note', { text: 'Ambiguous', evidence: [evidence] }), /individual/)
  const observation = ctx.read().runs[0].points[1].id
  const note = await ctx.dispatch('note', {
    text: 'Second measurement',
    evidence: [{ ...evidence, observation }],
  })
  assert.equal(note.evidence[0].value, 2)
})
test('Chart annotations verify a repeated step and reject a stale, replaced or redefined source', async (t) => {
  const ctx = setup(t).connect()
  const point = { epoch: 4, step: 11, time: '2026-10-02T03:00:00Z', values: { val_accuracy: 52 } }
  ctx.edit((p) => {
    p.runs[0].points = [
      { ...point, values: { val_accuracy: 92 } },
      point,
      { ...point, id: 'stable-id', values: { val_accuracy: 55 } },
    ]
  })
  const p = ctx.read(),
    r = p.runs[0],
    m = metric(p)
  const selected = observationEvidence(r, m, 1),
    identified = observationEvidence(r, m, 2)
  const save = (e) => ctx.dispatch('note', { text: 'An observation, not the peak', evidence: [e] })
  const original = (await save(selected)).evidence[0]
  assert.equal(original.value, 52)
  assert.equal(original.observationIndex, 1)
  assert.equal(original.step, 11)
  assert.ok(!Object.hasOwn(original, 'reviewed'))
  ctx.edit((p) => p.runs[0].points.unshift({ ...point, values: { val_accuracy: 45 } }))
  await assert.rejects(save(selected), /observation changed/)
  const moved = (await save(identified)).evidence[0]
  assert.equal(moved.observation, 'stable-id')
  assert.equal(moved.value, 55)
  ctx.edit((p) => {
    p.runs[0].points.at(-1).stale = true
  })
  await assert.rejects(save(identified), /observation changed/)
  ctx.edit((p) => {
    p.runs[0].points.at(-1).stale = false
    p.metrics[0].version++
  })
  await assert.rejects(save(identified), /observation changed/)
  assert.equal(ctx.read().notes.at(-2).evidence[0].value, 52)
})
test('TensorBoard scalar export round-trips exact steps and excludes private samples', async () => {
  const { tensorBoardExport } = await import('../core/interchange.mjs')
  const { parseFile } = await import('../core/importFormats.mjs')
  const data = Buffer.from(
    tensorBoardExport({
      points: [
        { step: 302, values: { loss: 0.25, score: 2 }, batch: { id: 'never-export' } },
        { step: 303, stale: true, values: { loss: 0.1 } },
      ],
    }),
  )
  assert.equal(data.includes('never-export'), false)
  const parsed = parseFile({ name: 'events.out.tfevents.demo', size: data.length }, data)
  assert.ok(parsed.points.some((p) => p.step === 302 && p.values.loss === 0.25))
  assert.ok(!parsed.points.some((p) => p.step === 303))
})
