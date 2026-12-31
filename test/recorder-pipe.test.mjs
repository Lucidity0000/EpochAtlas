import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { open } from '../core/catalog.mjs'
import { attachRecorderPipe } from '../core/recorder.mjs'

const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const supported = {
  skip:
    !['linux', 'win32'].includes(process.platform) ||
    !/^python(?:\d+(?:\.\d+)?)?(?:\.exe)?$/i.test(path.basename(python)),
}
const cwd = path.resolve(import.meta.dirname, '../sdk')
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-sdk-'))
  const catalog = open(dir)
  t.after(() => {
    catalog.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return catalog.context('transformer')
}

test(
  'A queued SDK loop writes synchronously without launching a CLI per observation',
  supported,
  async (t) => {
    const ctx = setup(t)
    const script = `
from concurrent.futures import ThreadPoolExecutor
import sys
from mlm import Run
calls = []
def track(event, args):
    if event == "subprocess.Popen":
        calls.append(args[0])
with Run(compact=True) as r:
    sys.addaudithook(track)
    r.heartbeat(logs="a" * 100000)
    try:
        r.log({"val_loss": 1}, checkpoint="unknown")
    except RuntimeError as error:
        assert "Unknown checkpoint" in str(error)
    else:
        raise AssertionError("Missing error from recorder")
    def step(i):
        assert r.log({"val_loss": 0.5}, step=i)["id"] == r.id
    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(step, range(16)))
    r.log_many([{"step": 16, "values": {"val_loss": 0.4}}])
    assert calls == [], calls
`
    const job = await ctx.dispatch('queue.enqueue', { cwd, command: [python, '-c', script] })
    await ctx.dispatch('queue.start', { id: job.id, wait: true })
    const run = await ctx.dispatch('run.status', { run: job.run })
    assert.equal(run.status, 'completed', run.logs?.slice(-500) || run.error)
    assert.equal(run.logs.length, 100000)
    assert.deepEqual(
      run.points.map((p) => p.step).sort((a, b) => a - b),
      Array.from({ length: 17 }, (_, i) => i),
    )
    const audit = (await ctx.dispatch('activity')).filter(
      (e) => e.target === run.id && e.action === 'run.metric',
    )
    assert.equal(audit.filter((e) => e.outcome === 'ok').length, 17)
    assert.equal(audit.filter((e) => e.outcome === 'error').length, 1)
  },
)

test(
  'A lost pipe acknowledgment retries the original event through the CLI only once',
  supported,
  async (t) => {
    const ctx = setup(t)
    const script = `
import json
import mlm
with mlm.Run(compact=True) as r:
    original = mlm._exchange
    received = []
    def lose_reply(frame):
        received.append(json.loads(original(frame))["eventId"])
        raise ConnectionError("Lost reply after commit")
    mlm._exchange = lose_reply
    call = mlm._call
    retried = []
    def retry(project, action, payload, human):
        retried.append(payload["eventId"])
        return call(project, action, payload, human)
    mlm._call = retry
    assert r.log({"loss": 1}, step=1)["id"] == r.id
    assert len(received) == 1 and retried == received
    assert r.log({"loss": 0.5}, step=2)["id"] == r.id
    assert len(retried) == 2
`
    const run = await ctx.dispatch('run.launch', { cwd, wait: true, command: [python, '-c', script] })
    assert.equal(run.status, 'completed', run.logs || run.error)
    assert.deepEqual(
      run.points.map((p) => p.step),
      [1, 2],
    )
    assert.equal(run.receipts.filter((e) => e.action === 'run.metric').length, 2)
  },
)

test(
  'A missing descriptor, unrelated parent and large frames keep the CLI fallback',
  supported,
  async (t) => {
    const ctx = setup(t)
    const script = `
import os, mlm
with mlm.Run(compact=True) as r:
    original = mlm._exchange
    frames = []
    def track(frame):
        frames.append(len(frame))
        return original(frame)
    mlm._exchange = track
    parent = os.environ["MLM_SDK_PARENT"]
    os.environ["MLM_SDK_PARENT"] = "0"
    r.log({"val_loss": 1}, step=1)
    os.environ["MLM_SDK_PARENT"] = parent
    r.heartbeat(logs="x" * (1024 * 1024))
    assert not frames
    r.log({"val_loss": 0.5}, step=2)
    assert len(frames) == 1
    os.close(3)
    r.log({"val_loss": 0.25}, step=3)
    assert len(frames) == 2
    assert mlm._pipe_failed
`
    const run = await ctx.dispatch('run.launch', { cwd, wait: true, command: [python, '-c', script] })
    assert.equal(run.status, 'completed', run.logs?.slice(-500) || run.error)
    assert.deepEqual(
      run.points.map((p) => p.step),
      [1, 2, 3],
    )
    assert.equal(run.logs.length, 131072)
  },
)

test('The private pipe rejects unrelated work and closes when the child exits', () => {
  const payload = { run: 'r', compact: true, eventId: 'id' }
  const request = { action: 'run.metric', project: 'p', payload }
  let calls = 0
  for (const frame of [
    JSON.stringify({ ...request, project: 'other' }),
    JSON.stringify({ ...request, payload: { ...payload, run: 'other' } }),
    JSON.stringify({ ...request, payload: { ...payload, compact: false } }),
    JSON.stringify({ ...request, action: 'run.cancel' }),
    '{broken',
    'x'.repeat(1024 * 1024),
    null,
  ]) {
    const child = new EventEmitter()
    const pipe = new PassThrough()
    child.stdio = [null, null, null, pipe]
    attachRecorderPipe(child, { projectId: 'p', dispatch: () => calls++ }, 'r')
    if (frame) pipe.write(frame + '\n')
    else child.emit('exit')
    assert.ok(pipe.destroyed)
  }
  assert.equal(calls, 0)
})
