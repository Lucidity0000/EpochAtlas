"""Measure catalog work in fresh processes, with a disposable synthetic project.

Run python test/training_memory.py [source checkout or extracted desktop folder].
The native installer check also uses this fixture on Windows before and after
upgrading the same catalog. Process peaks include the runtime, not the model.
"""
import json
import os
from pathlib import Path
import shutil
from statistics import median
import subprocess
import sys
import tempfile


WORKLOAD = r"""
import assert from 'node:assert/strict'
import { open } from './core/catalog.mjs'
const mode = process.argv[1]
const catalog = open()
const ctx = catalog.context('transformer')
const start = performance.now()
if (mode === 'seed') {
  await ctx.dispatch('run.register', {run: 'active'})
  ctx.edit(p => {
    const seed = p.runs[0]
    p.notes = []
    p.baseline = seed.id
    p.jobs = []
    p.plots = []
    p.runs = Array.from({length: 49}, (_, i) => {
      const length = i === 0 ? 50000 : 1024
      return {
        ...seed, id: i ? 'run-' + i : seed.id, status: i ? 'completed' : 'running',
        logs: i ? ('run ' + i + ' 1200/4500: 6.12it/s, loss=0.33, ETA: 0:48\r').repeat(3200).slice(-120000) : '',
        telemetry: Array.from({length: i ? 240 : 0}, (_, t) => ({
          time: new Date(t * 5000).toISOString(), host: 'workstation', cpu: 40, ram: 50, freeRam: 2 ** 34,
          gpus: [{name: 'GPU', utilization: 82, used: 10000, total: 20000}],
          processes: [{pid: 5501, name: 'python.exe', used: 9600}]
        })),
        points: Array.from({length}, (_, step) => ({step, values: {val_loss: 0.5 / (step + 1)}})),
        receipts: Array.from({length}, (_, step) => ({
          id: String(i).padStart(8, '0') + '-0000-4000-8000-' + String(step).padStart(12, '0'),
          time: new Date(step * 1000).toISOString(), action: 'run.metric'
        }))
      }
    })
  })
} else if (mode === 'verify') {
  const p = ctx.read()
  assert.equal(p.runs.length, 49)
  for (const [i, r] of p.runs.entries()) {
    assert.equal(r.points.length, i ? 1024 : 50000)
    assert.equal(r.receipts.length, r.points.length)
    assert.equal(r.telemetry.length, i ? 240 : 0)
    assert.equal(r.logs.length, i ? 120000 : 0)
  }
  assert.equal((await ctx.dispatch('catalog.check')).result, 'ok')
} else if (mode === 'metadata') {
  for (let read = 0; read < 16; read++) {
    const p = ctx.metadata()
    assert.equal(p.runs.length, 49)
    assert.equal(p.runs[0].status, 'running')
  }
} else if (mode === 'record') {
  for (let step = 50000; step < 50032; step++) {
    const result = await ctx.dispatch('run.metric', {
      eventId: 'write-' + step, run: 'active', compact: true, step, values: {val_loss: 0.17}
    })
    assert.equal(result.id, 'active')
  }
} else throw Error('Unknown workload')
catalog.close()
console.log(JSON.stringify({ms: performance.now() - start, MiB: process.resourceUsage().maxRSS / 1024}))
"""


def benchmark(root, folder, label):
    app = root / "resources/app"
    if app.is_dir():
        executable = str(root / ("EpochAtlas.exe" if sys.platform == "win32" else "EpochAtlas"))
    else:
        app, executable = root, "node"

    def run(mode, home):
        env = dict(os.environ, MLM_HOME=str(home), ELECTRON_RUN_AS_NODE="1")
        output = subprocess.check_output(
            [executable, "--input-type=module", "-e", WORKLOAD, mode],
            cwd=app, env=env, timeout=180,
        )
        return json.loads(output.splitlines()[-1])

    seed = folder / "seed"
    if not seed.exists():
        run("seed", seed)
    run("verify", seed)  # Complete any upgrade outside the measured processes.
    for mode in ("metadata", "record"):
        trials = []
        for _ in range(3):
            with tempfile.TemporaryDirectory(dir=folder) as tmp:
                home = Path(tmp) / "catalog"
                shutil.copytree(seed, home)
                trials.append(run(mode, home))
        peak = median(row["MiB"] for row in trials)
        ms = median(row["ms"] for row in trials)
        print(f"{label} {mode} median of 3: peak RSS {peak:.1f} MiB, {ms:.1f} ms", flush=True)


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[1]
    with tempfile.TemporaryDirectory() as tmp:
        benchmark(root, Path(tmp), root.name)
