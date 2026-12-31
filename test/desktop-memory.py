"""Optional Linux benchmark. Run with psutil and an extracted EpochAtlas folder."""
import os
from pathlib import Path
import shutil
from statistics import median
import subprocess
import sys
import tempfile
import time

import psutil


FIXTURE = r"""
import { open } from './core/catalog.mjs'
const catalog = open()
const ctx = catalog.context('transformer')
ctx.edit(p => {
  const seed = p.runs[0]
  p.notes = []
  p.baseline = seed.id
  p.plots = []
  p.jobs = []
  p.transfers = []
  p.runs = Array.from({length: 64}, (_, i) => ({
    ...seed, id: i ? 'run-' + i : seed.id, checkpoints: [], files: [],
    logs: ('sample ' + i + ' batch loss=0.574\n').repeat(6500).slice(-120000),
    telemetry: Array.from({length: 120}, (_, t) =>
      ({host: 'local', cpu: 48, vram: 2.9, time: new Date(t * 5000).toISOString()})),
    points: Array.from({length: 1000}, (_, step) =>
      ({step, time: step, values: {val_accuracy: 55 + i / 5 + step / 100, val_loss: 1 - step / 2000}}))
  }))
})
for (let i = 0; i < 4; i++) await ctx.dispatch('plot.save', {
  name: 'Experiment ' + i, metrics: [i % 2 ? 'val_accuracy' : 'val_loss'],
  runs: ctx.metadata().runs.slice(i * 4, i * 4 + 40).map(r => r.id), x: 'step', freeze: true
})
await ctx.dispatch('preferences', {view: 'Checkpoints', current: 'transformer'})
if (ctx.read().plots.reduce((n, p) => n + p.frozen.length, 0) !== 160000) throw Error('Unexpected fixture')
catalog.close()
"""


def measure(root, folder, index):
    home = folder / f"catalog{index}"
    shutil.copytree(folder / "seed", home)
    env = dict(os.environ, MLM_HOME=str(home), XDG_CONFIG_HOME=str(folder / f"config{index}"))
    command = [root / "EpochAtlas", "--ozone-platform=headless", "--disable-gpu",
               f"--user-data-dir={folder / f'profile{index}'}", "--smoke-test"]
    peak = 0
    with subprocess.Popen(command, cwd=root, env=env, text=True, stdout=subprocess.PIPE) as process:
        app = psutil.Process(process.pid)
        deadline = time.monotonic() + 25
        while process.poll() is None:
            if time.monotonic() > deadline:
                process.kill()
                raise TimeoutError("Desktop smoke test did not finish")
            try:
                processes = [app, *app.children(recursive=True)]
                peak = max(peak, sum(p.memory_full_info().pss for p in processes))
            except psutil.NoSuchProcess:
                pass  # A renderer exited between enumeration and sampling.
            time.sleep(0.045)
        if process.returncode or "Desktop ready true" not in process.stdout.read() or not peak:
            raise RuntimeError("Desktop did not start successfully")
    return round(peak / 2**20, 1)


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve()
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        env = dict(os.environ, MLM_HOME=str(folder / "seed"), ELECTRON_RUN_AS_NODE="1")
        subprocess.run([root / "EpochAtlas", "--input-type=module", "-e", FIXTURE],
                       cwd=root / "resources/app", env=env, check=True)
        peaks = [measure(root, folder, i) for i in range(3)]
        print("Sampled startup PSS (MiB)", peaks, "median", median(peaks))
