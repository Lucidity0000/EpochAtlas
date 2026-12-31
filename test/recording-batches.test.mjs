import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { open } from '../core/catalog.mjs'

const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const root = path.resolve(import.meta.dirname, '..')

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'epochatlas-recording-'))
  const home = path.join(dir, 'catalog')
  const db = open(home)
  t.after(() => {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return { ctx: db.context('transformer'), home, dir }
}

test('Recorder keeps carriage-return progress and omits the entire tail of an oversized line', async (t) => {
  const { ctx, dir } = fixture(t)
  const cwd = path.join(dir, 'work')
  fs.mkdirSync(cwd)
  fs.writeFileSync(
    path.join(cwd, 'log.cjs'),
    `
    process.stdout.write('token=' + 'x'.repeat(600000) + 'PRIVATE_END\\n')
    process.stdout.write('first progress\\r' + 'progress\\r'.repeat(40000) + 'complete\\n')
  `,
  )
  const result = await ctx.dispatch('run.launch', {
    cwd,
    wait: true,
    command: [process.execPath, 'log.cjs'],
  })
  assert.equal(result.status, 'completed')
  const log = fs.readFileSync(result.manifest.logFile, 'utf8')
  assert.doesNotMatch(log, /PRIVATE_END/)
  assert.ok(log.startsWith('[long console line omitted]\nfirst progress\r'))
  assert.equal(result.logs.length, 131072)
  assert.ok(result.logs.endsWith('complete\n'))
})

test('Compact metric batches preserve tail evidence, roll back as a unit and replay once', async (t) => {
  const { ctx } = fixture(t)
  const { id: run } = await ctx.dispatch('run.register')
  ctx.edit((p) => {
    p.runs.find((r) => r.id === run).points = Array.from({ length: 1025 }, (_, step) => ({
      step,
      values: { val_loss: 1 },
    }))
  })
  const record = (observations) =>
    ctx.dispatch('run.metric', { run, compact: true, observations, eventId: 'batch' })
  const first = { step: 1025, values: { val_loss: 'NaN', new_metric: 12 } }
  await assert.rejects(record([]), /128/)
  await assert.rejects(record(Array(129).fill(first)), /128/)
  await assert.rejects(record([first, { values: { val_loss: 'invalid' } }]), /numbers/)
  const failed = ctx.read()
  assert.equal(failed.runs.find((r) => r.id === run).points.length, 1025)
  assert.ok(!failed.metrics.some((m) => m.key === 'new_metric'))
  assert.ok(!failed.alerts?.some((a) => a.run === run))

  const rows = [first, { step: 1026, values: { new_metric: 9 } }]
  const reply = await record(rows)
  assert.deepEqual(Object.keys(reply).sort(), ['created', 'id', 'status'])
  assert.deepEqual(await record(rows), reply)
  const status = await ctx.dispatch('run.status', { run })
  assert.equal(status.points.length, 1027)
  assert.equal(status.points.at(-1).values.new_metric, 9)
  assert.equal(status.receipts.filter((e) => e.id === 'batch').length, 1)
  const alert = ctx.read().alerts.find((a) => a.run === run)
  assert.deepEqual(
    alert.metrics.map((m) => m.step),
    [1022, 1023, 1024, 1025],
  )
})

test('Python SDK supports compact writes, full responses, exact checkpoint links and offline batches', async (t) => {
  const { dir, home, ctx } = fixture(t)
  const env = {
    ...process.env,
    MLM_HOME: home,
    MLM_CLI: path.join(root, 'cli.mjs'),
    MLM_NODE: process.execPath,
    PYTHONPATH: path.join(root, 'sdk'),
    PYTHONDONTWRITEBYTECODE: '1',
  }
  const script = `
from pathlib import Path
from epochatlas import Run, replay
with Run(project="transformer", human=True, experiment="compact", compact=True) as r:
    assert "points" not in r.heartbeat(logs="hello")
    assert "points" not in r.log({"val_loss": 1}, step=0)
    Path("weights.bin").write_bytes(b"checkpoint")
    cp = r.checkpoint("weights.bin")
    assert r.log_many({"step": i, "values": {"val_loss": i}, "checkpoint": cp}
                      for i in range(1, 129)) == 128
    assert r.log_many([]) == 0
    try:
        r.log_many({"values": {"val_loss": 0}} for _ in range(129))
    except ValueError:
        pass
    else:
        raise AssertionError("Oversize event accepted")
with Run(project="transformer", human=True, experiment="full") as r:
    assert r.log({"val_loss": 1})["points"][0]["values"]["val_loss"] == 1
with Run(project="transformer", spool="offline.jsonl", experiment="spooled") as r:
    r.log_many([{"values": {"val_loss": float("inf")}},
                {"values": {"reward": 3}, "batch": {"id": "b"}}])
for _ in range(2):
    replay("offline.jsonl", "transformer", human=True)
`
  await promisify(execFile)(python, ['-c', script], { env, cwd: dir })
  const { runs } = ctx.read()
  const compact = runs.find((r) => r.experiment === 'compact')
  assert.equal(compact.status, 'completed')
  assert.equal(compact.points.length, 129)
  assert.equal(compact.points.at(-1).checkpoint, compact.checkpoints[0].id)
  assert.equal(compact.receipts.filter((e) => e.action === 'run.metric').length, 2)
  const spooled = runs.find((r) => r.experiment === 'spooled')
  assert.equal(spooled.points.length, 2)
  assert.equal(spooled.points[0].values.val_loss, 'Infinity')
  assert.equal(spooled.points[1].batch.id, 'b')
})
