"""Validate an extracted package with a fresh, private catalog and synthetic training data."""
from pathlib import Path
import json
import os
import subprocess
import sys
import tempfile


def verify(root, home):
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
    smoke = subprocess.run(
        [str(executable), *([] if win or os.getenv("DISPLAY") else ["--ozone-platform=headless"]), "--disable-gpu",
         "--user-data-dir=" + str(home / "profile"), "--smoke-test"],
        cwd=root, env=env, timeout=25
    )
    assert smoke.returncode == 0
    print("Packaged desktop opened successfully")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        verify(Path(sys.argv[1]).resolve(), Path(folder))
