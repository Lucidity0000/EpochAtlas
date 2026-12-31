"""Optional standard library SDK for EpochAtlas.

An attached recorder joins the attempt started by "mlm run". Standalone
recorders can also buffer per-job events while away from the workstation.
"""
import importlib.metadata
import json
import math
import os
from pathlib import Path
import platform
import subprocess
import sys
import uuid


def _number(v):
    if v is None:
        return None
    if isinstance(v, int):
        return v
    x = float(v)
    if not math.isfinite(x):
        return "NaN" if math.isnan(x) else ("Infinity" if x > 0 else "-Infinity")
    return x


def _observation(values, *, epoch=None, step=None, checkpoint=None, batch=None, **fields):
    if batch is not None:
        fields.update(batch=batch, instrumented=True)
    return dict(values={k: _number(v) for k, v in values.items()}, epoch=epoch,
                step=step, checkpoint=checkpoint, **fields)


def _software():
    info = {"python": sys.version, "platform": platform.platform()}
    for package in ("torch", "transformers", "tensorflow", "jax", "numpy", "lightning"):
        try:
            info[package] = importlib.metadata.version(package)
        except importlib.metadata.PackageNotFoundError:
            pass
    return info


def _call(project, action, payload, human):
    cli = os.getenv("MLM_CLI")
    prefix = [os.getenv("MLM_NODE", "node"), cli] if cli else ["mlm"]
    if os.getenv("MLM_WSL_BRIDGE"):
        prefix = [sys.executable, os.environ["MLM_WSL_BRIDGE"]]
    args = prefix + ["call", action, "-", "--project", project]
    if human:
        args.append("--human")
    env = os.environ.copy()
    if cli:
        env["ELECTRON_RUN_AS_NODE"] = "1"
    p = subprocess.run(args, input=json.dumps(payload, allow_nan=False), text=True,
                       capture_output=True, env=env, encoding="utf-8")
    if p.returncode:
        raise RuntimeError(p.stderr.strip() or "Experiment recorder unavailable")
    return json.loads(p.stdout)


class Run:
    """Create a standalone run or join a managed run.

    Set spool to a new, private JSONL file to buffer events until explicit
    replay. Store the spool only on trusted storage. It includes metadata.
    Set compact=True to receive small write acknowledgments instead of full runs.
    """
    def __init__(self, project=None, run=None, *, spool=None, human=False, compact=False, **metadata):
        self.project = project or os.environ["MLM_PROJECT"]
        self.managed = "MLM_RUN" in os.environ and run is None
        self.id = run or os.getenv("MLM_RUN") or "R-" + uuid.uuid4().hex[:12]
        self.human = human or self.managed
        self.compact = compact
        self.spool = Path(spool) if spool else None
        self.output = Path(os.getenv("MLM_OUTPUT", os.getcwd()))
        if self.spool:
            fd = os.open(self.spool, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            os.close(fd)
        if not self.managed and not run:
            self._emit("run.register", **metadata)
        self.heartbeat(software=_software(), compact=True)

    def _emit(self, action, **fields):
        payload = {**fields, "run": self.id, "eventId": str(uuid.uuid4())}
        if self.spool:
            line = {"project": self.project, "action": action, "payload": payload}
            with self.spool.open("a", encoding="utf-8") as target:
                target.write(json.dumps(line, allow_nan=False) + "\n")
            return
        if self.compact or action in ("run.register", "run.checkpoint"):
            payload["compact"] = True
        return _call(self.project, action, payload, self.human)

    def heartbeat(self, **fields):
        """Record observed settings, software, telemetry or remote transfer status."""
        return self._emit("run.heartbeat", **fields)

    def log(self, values, *, epoch=None, step=None, checkpoint=None, batch=None, **fields):
        """Record raw metric values. Include batch only with deliberate opt-in."""
        row = _observation(values, epoch=epoch, step=step, checkpoint=checkpoint, batch=batch, **fields)
        return self._emit("run.metric", **row)

    def log_many(self, observations):
        """Record up to 128 log argument dictionaries in a single atomic event."""
        rows = []
        for item in observations:
            if len(rows) >= 128:
                raise ValueError("Supply at most 128 observations per event")
            rows.append(_observation(**item))
        if rows:
            self._emit("run.metric", observations=rows, compact=True)
        return len(rows)

    def checkpoint(self, path=None, *, files=None, epoch=None, step=None, **fields):
        """Call after writing all shards. Assign role 'weights' or 'state' to each."""
        checkpoint_id = str(uuid.uuid4())
        if files is None:
            if path is None:
                raise ValueError("Specify a checkpoint path or a list of files")
            files = [{"path": str(Path(path).absolute()), "role": "weights"}]
        self._emit("run.checkpoint", files=files, epoch=epoch, step=step,
                   checkpoint=checkpoint_id, **fields)
        return checkpoint_id

    def finish(self, *, error=None, brief=None, **fields):
        if not self.managed:
            return self._emit("run.fail" if error else "run.finalize",
                              error=error, brief=brief, **fields)

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        self.finish(error=str(exc) or exc_type.__name__ if exc else None)
        return False


def replay(spool, project, *, human=False):
    """Re-submit buffered observations to a chosen project. Does not delete the spool."""
    allowed = {"run.register", "run.metric", "run.checkpoint", "run.heartbeat",
               "run.fail", "run.finalize"}
    count = 0
    with open(spool, encoding="utf-8") as source:
        for line in source:
            event = json.loads(line)
            if event["project"] != project or event["action"] not in allowed:
                raise ValueError("Unexpected project or action in event file")
            if not event["payload"].get("eventId"):
                raise ValueError("Event ID is required for replay")
            _call(project, event["action"], {**event["payload"], "compact": True}, human)
            count += 1
    return count
