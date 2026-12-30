"""Native installer lifecycle check. Run only on a fresh GitHub-hosted VM."""
from hashlib import sha256
from pathlib import Path
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import time

from packaged import verify


def checked_installer(folder, filename):
    manifest = (folder / "native-installers.sha256").read_text(encoding="utf-8")
    checks = {name: checksum for checksum, name in
              (line.split(maxsplit=1) for line in manifest.splitlines())}
    file = folder / filename
    with file.open("rb") as stream:
        if sha256(stream.read()).hexdigest() != checks[filename]:
            raise RuntimeError("Installer checksum mismatch")
    return file.resolve()


def check_catalog(home):
    catalog = home / "catalog" / "catalog.sqlite"
    if not catalog.is_file():
        raise RuntimeError("No retained catalog")
    db = sqlite3.connect(catalog.as_uri() + "?mode=ro", uri=True)
    try:
        assert db.execute("PRAGMA quick_check").fetchone() == ("ok",)
        docs = db.execute("SELECT data FROM projects").fetchall()
        built = next(p for p in (json.loads(data) for (data,) in docs) if p["name"] == "CPU check")
        run = next(r for r in built["runs"] if r["experiment"] == "linear")
        assert run["status"] == "completed"
        assert len(run["checkpoints"]) == 4
        for checkpoint in run["checkpoints"]:
            for f in checkpoint["files"]:
                assert Path(f["path"]).is_file()
    finally:
        db.close()


def invoke(*command):
    subprocess.run([str(s) for s in command], check=True, timeout=300)


def main():
    if os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
        raise SystemExit("Use the native installer workflow on a fresh hosted runner.")
    package = Path(__file__).resolve().parents[1] / "out"
    win = sys.platform == "win32"
    if win:
        installer = checked_installer(package, "EpochAtlas-Windows-x64-Setup.exe")
        root = Path(os.environ["LOCALAPPDATA"]) / "Programs" / "EpochAtlas"
        executable = root / "EpochAtlas.exe"
        uninstall = root / "Uninstall.exe"
    elif sys.platform == "linux":
        installer = checked_installer(package, "EpochAtlas-Ubuntu-amd64.deb")
        root = Path("/opt/epochatlas")
        executable = root / "EpochAtlas"
        package_name = subprocess.check_output(["dpkg-deb", "-f", installer, "Package"], text=True).strip()
        assert package_name == "epochatlas"
        existing = subprocess.run(["dpkg-query", "-W", package_name], capture_output=True)
        if existing.returncode == 0:
            raise RuntimeError("Existing package on test host")
    else:
        raise SystemExit("Unsupported runner")
    if root.exists():
        raise RuntimeError("Refusing to replace an existing installation")
    if win:
        invoke(installer, "/S")
    else:
        invoke("sudo", "apt-get", "install", "--no-install-recommends", "-y", installer)
    with tempfile.TemporaryDirectory(prefix="EpochAtlas test ") as tmp:
        home = Path(tmp).resolve()
        try:
            assert executable.is_file()
            assert (root / ("mlm.cmd" if win else "mlm")).is_file()
            verify(root, home)
            check_catalog(home)
        finally:
            if win:
                invoke(uninstall, "/S")
            else:
                invoke("sudo", "apt-get", "remove", "-y", "epochatlas")
            # NSIS launches an uninstaller copy from the temporary directory.
            deadline = time.monotonic() + 90
            while executable.exists() and time.monotonic() < deadline:
                time.sleep(0.5)
            if executable.exists():
                raise RuntimeError("Uninstall left the application executable behind")
        check_catalog(home)
        print("Native installer passed. Catalog and all checkpoint files survived uninstall.")


if __name__ == "__main__":
    main()
