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

from packaged import packaged_cli, verify
from training_memory import benchmark


# Pin published packages independently of the current build artifacts.
RELEASES = "https://github.com/Lucidity0000/EpochAtlas/releases/download"
SHA256 = {
    "1.0.0-rc.1": {
        "EpochAtlas-Windows-x64-Setup.exe": "55754a1259c2364ba9ea83c91a4c9eecbfd48eb35c5147aa554db5fc14f2ce24",
        "EpochAtlas-Ubuntu-amd64.deb": "6ab3bb6733693c423d22b6a96994e6c4cfcf5f24edf2ee41d933b14b3342efe8",
    },
    "1.0.0-rc.2": {
        "EpochAtlas-Windows-x64-Setup.exe": "d1de6d4b169a677ea70c3928a02d8bd0a85e82a0ee9fefdeb0dd788fb7234b17",
        "EpochAtlas-Ubuntu-amd64.deb": "11ceabd3ed76a7e5d4c22b5434a2db70534ca1df6ba60665d184a5496ed6b0e3",
    },
}


def previous_installer(folder, version, name):
    folder.mkdir()
    path = folder / name
    invoke("curl.exe" if sys.platform == "win32" else "curl",
           "--proto", "=https", "--proto-redir", "=https", "--fail", "--location",
           "--silent", "--show-error", "--retry", "3", "-o", path, f"{RELEASES}/v{version}/{name}")
    if sha256(path.read_bytes()).hexdigest() != SHA256[version][name]:
        raise RuntimeError(f"{version} installer checksum mismatch")
    return path.resolve()


def verify_upgrade(root, home, previous_version, install_new):
    def version():
        return json.loads((root / "resources/app/package.json").read_text(encoding="utf-8"))["version"]

    assert version() == previous_version
    legacy = previous_version == "1.0.0-rc.1"
    project = verify(root, home, legacy=legacy, sdk_loop=False)
    call = packaged_cli(root, home)
    figure = call("call", "plot.save", "--project", project, "--human",
                  "--name", "Before upgrade", "--metrics", "val_loss", "--freeze", "--pinned")
    # RC2 also records the detached run in the same project.
    assert len(figure["frozen"]) == (20 if legacy else 40)
    before = call("get", "--human", "--project", project)
    check_catalog(home)
    measure = sys.platform == "win32" and previous_version == "1.0.0-rc.2"
    if measure:
        benchmark(root, home / "synthetic", previous_version, desktop=True)
    install_new()
    expected = Path(__file__).resolve().parents[1] / "package.json"
    assert version() == json.loads(expected.read_text(encoding="utf-8"))["version"]
    after = call("get", "--human", "--project", project)
    assert after["runs"] == before["runs"]
    assert after["plots"] == before["plots"]
    check = call("call", "catalog.check", "--human")
    assert check["result"] == "ok" and check["schema"] == 3
    assert Path(check["migrations"][-1]["backup"]).is_file()
    if measure:
        benchmark(root, home / "synthetic", "Upgraded", desktop=True)
    check_catalog(home)
    print(f"Upgrade from {previous_version} preserved CPU results, frozen chart and checkpoints.")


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
        assert any(r["experiment"] == "linear" for r in built["runs"])
        for run in built["runs"]:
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
    def install(path):
        if win:
            invoke(path, "/S")
        else:
            invoke("sudo", "apt-get", "install", "--no-install-recommends", "-y", path)

    def remove():
        if win:
            invoke(uninstall, "/S")
        else:
            invoke("sudo", "apt-get", "remove", "-y", "epochatlas")
        # NSIS removes the uninstaller last, after the other application files.
        pending = [executable, uninstall] if win else [executable]
        deadline = time.monotonic() + 90
        while any(file.exists() for file in pending) and time.monotonic() < deadline:
            time.sleep(0.5)
        if any(file.exists() for file in pending):
            raise RuntimeError("Uninstall left application files behind")

    with tempfile.TemporaryDirectory(prefix="EpochAtlas test ") as tmp:
        home = Path(tmp).resolve()
        upgrades = []
        for version in SHA256:
            previous = previous_installer(package / f"previous-{version}", version, installer.name)
            upgraded = home / f"upgrade {version} Δ"
            install(previous)
            try:
                verify_upgrade(root, upgraded, version, lambda: install(installer))
            finally:
                remove()
            check_catalog(upgraded)
            upgrades.append(upgraded)

        fresh = home / "fresh Δ"
        install(installer)
        try:
            assert executable.is_file()
            assert (root / ("mlm.cmd" if win else "mlm")).is_file()
            verify(root, fresh)
            check_catalog(fresh)
        finally:
            remove()
        check_catalog(fresh)
        for upgraded in upgrades:
            check_catalog(upgraded)
        print("Native installer passed. All catalogs and checkpoint files survived uninstall.")


if __name__ == "__main__":
    main()
