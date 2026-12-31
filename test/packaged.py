"""Validate an extracted package with a fresh, private catalog and synthetic training data."""
from pathlib import Path
import json
import os
import re
import subprocess
import sys
import tempfile
import time


def packaged_cli(root, home):
    win = sys.platform == "win32"
    executable = root / ("EpochAtlas.exe" if win else "EpochAtlas")
    env = dict(os.environ, MLM_HOME=str(home / "catalog"), PYTHONDONTWRITEBYTECODE="1")
    # Windows .cmd interpolation is deliberately avoided for arbitrary command arguments.
    command = [str(executable), str(root / "resources/app/cli.mjs")] if win else [str(root / "mlm")]

    def call(*args):
        run = subprocess.run(
            [*command, *args], cwd=root,
            env=dict(env, ELECTRON_RUN_AS_NODE="1"), timeout=90, check=True, stdout=subprocess.PIPE
        )
        return json.loads(run.stdout)

    return call


def check_windows_monitor(root, env, project):
    # Observe the real process checks while the detached command is alive.
    script = """
import assert from 'node:assert/strict'
import cp from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { open } from './core/catalog.mjs'
import { executionService } from './core/execution.mjs'
const db = open()
const ctx = db.context(process.argv[1])
const live = ctx.metadata().runs.find((r) => r.status === 'running')
assert.ok(live.recorder.heartbeat)
let checks = 0
const exec = cp.execFileSync
cp.execFileSync = (file, ...args) => {
  if (file.toLowerCase().endsWith('powershell.exe')) checks++
  return exec(file, ...args)
}
syncBuiltinESMExports()
const service = executionService(ctx)
await service.tick()
service.close()
assert.equal(checks, 0)
assert.deepEqual(await ctx.dispatch('run.reconcile'), {changed: []})
assert.equal(checks, 1)
db.close()
"""
    subprocess.run(
        [str(root / "EpochAtlas.exe"), "--input-type=module", "-e", script, project],
        cwd=root / "resources/app", env=dict(env, ELECTRON_RUN_AS_NODE="1"),
        timeout=20, check=True,
    )
    print("No PowerShell launch during background monitoring. Manual identity check passed.")


def verify_detached(call, root, project, monitor_env=None):
    # The child waits for a signal from this test after the starting CLI exits.
    # A bounded wait makes even a failed smoke test self-terminating.
    script = '''
import os, time
from pathlib import Path
from example import train
ready = Path(os.environ["MLM_OUTPUT"]) / "release"
deadline = time.monotonic() + 45
while not ready.exists():
    if time.monotonic() >= deadline:
        raise SystemExit("CLI did not detach")
    time.sleep(0.1)
train()
'''
    started = call(
        "run", "--human", "--detach", "--project", project, "--cwd", str(root / "sdk"),
        "--experiment", "detached", "--seed", "43", "--", sys.executable, "-c", script
    )
    assert started["status"] == "running"
    assert started["pid"] != started["recorder"]["pid"]
    try:
        if monitor_env:
            check_windows_monitor(root, monitor_env, project)
    finally:
        (Path(started["output"]) / "release").touch()
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        result = call("run", "status", "--human", "--project", project, "--run", started["id"])
        if result["status"] != "running":
            break
        time.sleep(0.35)
    assert result["status"] == "completed", result.get("error")
    assert len(result["checkpoints"]) == 4 and len(result["points"]) == 20
    print("Detached recorder completed CPU training after CLI exit")


def verify_sdk_loop(call, root, interpreter=sys.executable):
    project = call("create", "--human", "--name", "SDK loop check")["id"]
    script = '''
import json, sys, time
import mlm
calls = []
def track(event, args):
    if event == "subprocess.Popen":
        calls.append(args[0])
with mlm.Run(compact=True) as r:
    sys.addaudithook(track)
    r.heartbeat(logs="Δ" * 90000)
    start = time.perf_counter()
    for step in range(32):
        r.log({"val_loss": 1 / (step + 1)}, step=step)
    print("32 committed SDK writes in %.1f ms" % ((time.perf_counter() - start) * 1000), flush=True)
    try:
        r.log({"val_loss": 1}, checkpoint="missing")
    except RuntimeError as error:
        assert "Unknown checkpoint" in str(error)
    else:
        raise AssertionError("Missing recorder validation")
    assert calls == [], calls
    exchange = mlm._exchange
    def lose_reply(frame):
        answer = json.loads(exchange(frame))
        assert answer["result"]["id"] == r.id
        raise ConnectionError("Lost reply after commit")
    mlm._exchange = lose_reply
    r.log_many([{"values": {"val_loss": 0.02}, "step": 32}])
    assert len(calls) == 1, calls
'''
    try:
        result = call(
            "run", "--human", "--project", project, "--cwd", str(root / "sdk"),
            "--experiment", "SDK loop", "--", interpreter, "-c", script
        )
    except subprocess.CalledProcessError as error:
        print(error.stdout[-2000:])
        raise
    assert result["status"] == "completed", result.get("logs")
    assert [pt["step"] for pt in result["points"]] == list(range(33))
    assert result["logs"].startswith("Δ" * 90000)
    assert len([e for e in result["receipts"] if e["action"] == "run.metric"]) == 33
    label = "Python" if interpreter == sys.executable else "Windows venv"
    print(label, result["logs"][90000:].strip(), "without extra CLI processes. Lost reply retried once.")


def verify_windows_cancel(call, root, interpreter):
    # The venv launcher and the training interpreter can have different PIDs.
    # Check the interpreter's actual lifetime as well as the catalog status.
    import _winapi
    project = call("create", "--human", "--name", "Cancellation check")["id"]
    script = """
import os, time, mlm
run = mlm.Run(compact=True)
run.log({"loss": 0.25}, step=7)
pending = run.output / "starting"
pending.write_text(str(os.getpid()), encoding="ascii")
pending.replace(run.output / "training.pid")
deadline = time.monotonic() + 45
while time.monotonic() < deadline and not (run.output / "release").exists():
    time.sleep(0.1)
"""
    started = call("run", "--detach", "--human", "--project", project, "--cwd", str(root / "sdk"),
                   "--", interpreter, "-c", script)
    output = Path(started["output"])
    pid = output / "training.pid"
    try:
        deadline = time.monotonic() + 20
        while not pid.exists() and time.monotonic() < deadline:
            time.sleep(0.1)
        process = _winapi.OpenProcess(_winapi.SYNCHRONIZE, False, int(pid.read_text(encoding="ascii")))
        try:
            request = json.dumps({"run": started["id"], "compact": True})
            ack = call("call", "run.cancel", request, "--human", "--project", project)
            assert ack["id"] == started["id"] and "points" not in ack
            assert _winapi.WaitForSingleObject(process, 15000) == _winapi.WAIT_OBJECT_0, "Training still running"
        finally:
            _winapi.CloseHandle(process)
    finally:
        (output / "release").touch()
    deadline = time.monotonic() + 20
    while True:
        result = call("run", "status", "--human", "--project", project, "--run", started["id"])
        if result["status"] != "running" or time.monotonic() >= deadline:
            break
        time.sleep(0.2)
    assert result["status"] == "canceled", result.get("error")
    assert [pt["step"] for pt in result["points"]] == [7]
    print("Windows venv cancellation stopped training and retained the last committed step.")


def verify(root, home, *, legacy=False, sdk_loop=True):
    win = sys.platform == "win32"
    executable = root / ("EpochAtlas.exe" if win else "EpochAtlas")
    env = dict(os.environ, MLM_HOME=str(home / "catalog"), PYTHONDONTWRITEBYTECODE="1")
    call = packaged_cli(root, home)

    assert call("compare", "R005", "R006")[1]["change"] == "+1.2 percentage points"
    project = call("create", "--human", "--name", "CPU check")
    result = call(
        "run", "--human", "--project", project["id"], "--cwd", str(root / "sdk"),
        "--experiment", "linear", "--seed", "42", "--", sys.executable, "example.py"
    )
    assert result["status"] == "completed", result.get("error")
    assert len(result["checkpoints"]) == 4 and len(result["points"]) == 20
    assert result["points"][0]["values"]["val_loss"] > result["points"][-1]["values"]["val_loss"]
    assert all(cp["complete"] for cp in result["checkpoints"])
    print("Bundled CLI and SDK passed, last loss", result["points"][-1]["values"]["val_loss"])
    scan = call("scan", "--human", "--project", project["id"], str(result["output"]))
    assert scan["state"] == "ready"
    if not legacy:
        checkpoints = call("compare", "--checkpoints", "R006-E75,R006-E100", "--baseline", "R006-E75")
        assert checkpoints[1]["change"] == "-0.3 percentage points"
        verify_detached(call, root, project["id"], env if win and sdk_loop else None)
        if sdk_loop and (win or (sys.platform == "linux" and
                                 re.fullmatch(r"python(?:\d+(?:\.\d+)?)?", Path(sys.executable).name))):
            verify_sdk_loop(call, root)
            if win:
                with tempfile.TemporaryDirectory(prefix="training venv ") as folder:
                    subprocess.run([sys.executable, "-m", "venv", "--without-pip", folder],
                                   timeout=60, check=True)
                    interpreter = str(Path(folder) / "Scripts/python.exe")
                    verify_sdk_loop(call, root, interpreter)
                    verify_windows_cancel(call, root, interpreter)
    smoke = subprocess.run(
        [str(executable), *([] if win or os.getenv("DISPLAY") else ["--ozone-platform=headless"]), "--disable-gpu",
         "--user-data-dir=" + str(home / "profile"), "--smoke-test"],
        cwd=root, env=env, timeout=25
    )
    assert smoke.returncode == 0
    print("Packaged desktop opened successfully")
    return project["id"]


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        verify(Path(sys.argv[1]).resolve(), Path(folder))
