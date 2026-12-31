"""Compare actual installer and portable payloads without installing, then smoke-test Linux."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from zipfile import ZipFile

from packaged import verify

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "out"


def run(*command):
    return subprocess.run(command, check=True, stdout=subprocess.PIPE).stdout


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.digest()


def manifest(root):
    return {p.relative_to(root).as_posix(): digest(p)
            for p in root.rglob("*") if p.is_file()}


def web_assets():
    # Older hashed chunks may still be in dist. Follow this build's HTML,
    # JS imports (including lazy chunks) and font URLs independently.
    expected = {}
    pending = ["index.html", "icon.png", "icon.svg", "NOTICES.txt"]
    while pending:
        name = pending.pop()
        if name in expected:
            continue
        file = ROOT / "dist" / name
        expected[name] = digest(file)
        if file.suffix in (".html", ".css", ".js"):
            pending.extend(re.findall(
                r"""["'](?:\./|/)?([\w-]+\.(?:css|js|woff2|svg|png))["']""",
                file.read_text(encoding="utf-8")))
    assert "app.js" in expected and "app.css" in expected
    return expected


def compare(portable, installed):
    left, right = manifest(portable), manifest(installed)
    missing = set(left) - set(right)
    assert not missing, sorted(missing)[:10]
    assert all(left[name] == right[name] for name in left), "Installer content differs"
    version = json.loads((ROOT / "package.json").read_text())["version"]
    assert json.loads((portable / "resources/app/package.json").read_text())["version"] == version
    expected = web_assets()
    prefix = "resources/app/dist/"
    yaml = "resources/app/node_modules/yaml/"
    for payload in (left, right):
        web = {name[len(prefix):]: sha for name, sha in payload.items() if name.startswith(prefix)}
        assert web == expected, "Missing, stale or mismatched web assets"
        for file in ("LICENSE", "package.json", "dist/index.js"):
            assert payload[yaml + file] == digest(ROOT / "node_modules/yaml" / file), file
        assert not any(name.startswith(yaml + "browser/") or name.endswith(".d.ts")
                       for name in payload if name.startswith(yaml))
    for source in ("core", "sdk", "skills"):
        for name, sha in manifest(ROOT / source).items():
            if "__pycache__" not in name:
                assert left[f"resources/app/{source}/{name}"] == sha, name
    for source in ("server.mjs", "desktop.cjs", "cli.mjs", "package.json"):
        assert left["resources/app/" + source] == digest(ROOT / source), source
    for guide in ("README.md", "AGENTS-GUIDE.md", "STORAGE.md", "STATUS.md", "SPEC.md",
                  "CHARTS.md", "RESEARCH.md", "DISCOVERY.md", "docs/EpochAtlas-overview.png"):
        assert left[guide] == left["resources/app/" + guide] == digest(ROOT / guide), guide
    print(len(left), "portable files verified against installer and current source", version)


def check(tmp, seven, smoke):
    deb = OUT / "EpochAtlas-Ubuntu-amd64.deb"
    assert run("dpkg-deb", "-f", deb, "Architecture").strip() == b"amd64"
    run("dpkg-deb", "-x", deb, tmp / "debian")
    run("dpkg-deb", "-e", deb, tmp / "control")
    for script in ("postinst", "prerm"):
        run("sh", "-n", tmp / "control" / script)
    linux = tmp / "Linux"
    linux.mkdir()
    run("tar", "-xzf", OUT / "EpochAtlas-Linux-x64.tar.gz", "-C", linux)
    directory = tmp / "debian/opt/epochatlas"
    compare(linux / "EpochAtlas", directory)
    for executable in ("EpochAtlas", "mlm", "chrome_crashpad_handler"):
        assert (directory / executable).stat().st_mode & 0o005 == 0o005
    assert os.readlink(tmp / "debian/usr/bin/mlm") == "/opt/epochatlas/mlm"
    win = tmp / "Windows"
    with ZipFile(OUT / "EpochAtlas-Windows-x64.zip") as z:
        assert z.testzip() is None
        z.extractall(win)
    nsi = tmp / "nsis"
    run(seven, "x", "-o" + str(nsi), OUT / "EpochAtlas-Windows-x64-Setup.exe")
    compare(win / "EpochAtlas", nsi)
    exe = run("file", nsi / "EpochAtlas.exe").decode()
    assert "PE32+" in exe and "x86-64" in exe, exe
    print("Windows x64 executable and setup payload verified")
    if smoke:
        for name, root in (("deb", directory), ("tar", linux / "EpochAtlas")):
            verify(root, tmp / (name + " private home"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--seven", default=shutil.which("7z") or shutil.which("7zz"))
    parser.add_argument("--no-smoke", action="store_true")
    args = parser.parse_args()
    if not args.seven:
        parser.error("Provide full 7-Zip with NSIS support via --seven")
    with tempfile.TemporaryDirectory(prefix="EpochAtlas package check ") as tmp:
        check(Path(tmp), args.seven, not args.no_smoke)
