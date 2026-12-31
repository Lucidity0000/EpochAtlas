# EpochAtlas

An offline desktop catalog for existing training folders, new attempts, experiment comparisons and reviewed backups. **Version 1.0.0-rc.3** is an unsigned release candidate for x64. Keep a separate backup of valuable training data. See [verification and limitations](STATUS.md) before using the storage tools.

The desktop, CLI and Python SDK now use the EpochAtlas name. Existing `mlm` scripts, `MLM_*` variables, the `mlm-wsl` bridge and local catalogs remain compatible. The original project specification retains its working title.

Moving from the Python ML Experiment Manager 0.1 build? [Compare the builds](STATUS.md#comparing-the-two-builds) and [preview an import](STORAGE.md#bring-over-an-ml-experiment-manager-01-project) without changing the original database.

[Download the Windows and Linux builds](https://github.com/Lucidity0000/EpochAtlas/releases) · [Native installer checks](https://github.com/Lucidity0000/EpochAtlas/actions/workflows/native-install.yml)

![EpochAtlas showing the Transformer Lab example project](docs/EpochAtlas-overview.png)

## Daily training with the current source

**Before first launch**, finish managed jobs, save a catalog snapshot and close older clients. This source upgrades older EpochAtlas catalogs to schema 3 and saves a verified copy first. Use matching desktop, CLI and Lite builds with the upgraded catalog. See [upgrade and rollback](STORAGE.md#upgrading-the-local-training-catalog).

Leave **Queue** open to monitor a long job. Queue and Projects skip measurement histories. Expand a job's source details to inspect the captured files. **Run** opens just the selected attempt's measurements, console and device samples. Comparing checkpoints or linking evidence loads the other measurements as needed. Minimizing the desktop pauses hardware sampling for the Queue display. Recorders, scheduling, alerts and configured watches keep working while the app is open.

For managed Python training, use the current bundled SDK and `Run(compact=True)`. On Windows, launch `python.exe` directly. For a virtual environment, use the absolute path to `.venv\Scripts\python.exe`. The SDK can send compact measurements to the running recorder without starting a process on each step. Each acknowledgment waits for the catalog write. See the [PowerShell example and SDK guide](sdk/README.md#frequent-measurements).

For a lightweight setup on a machine with Node.js 24 and a modern browser, extract **EpochAtlas-Lite.zip** and run `node cli.mjs serve` in the extracted folder. Open the private loopback URL it prints on that computer. Do not share the URL or forward its port. Leave the terminal running for queue starts, folder watches and scheduled checks. Enter paths directly. The native file picker, desktop notifications, persistent OS credential storage and bundled WSL bridge require the desktop build.

To build the Lite ZIP from this checkout on Linux with Node.js 24, npm and `zip`, run

```sh
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci
npm run package:lite
```

The ZIP in `out/` includes the local browser interface, CLI, SDK, guides and runtime dependency. Use `node cli.mjs` in place of `./mlm` in the examples. Both builds use the same local catalog. Save a catalog snapshot before switching builds, and keep separate backups of model files.

Use [`run.log_many(...)`](sdk/README.md#frequent-measurements) to submit up to 128 observations together when a short delay before alerts is acceptable. Running and completed attempts appear in training curves. The chart can show a recorded metric when the preferred metric has no readings. Rankings still use the preferred metric and exclude incomplete runs.

These source changes are newer than the published installers. See [resource measurements and limits](STATUS.md#daily-training-checks).

## What changed in RC3

- The Windows recorder accepts compact writes from managed Python and virtual environments. Queue skips histories, Run loads one attempt and captured file lists load on demand.
- Quarantine rechecks other projects before each move. Selective restores include shared configs and tokenizers. Cleanup protects tied winners using the same checkpoint scores as Compare.
- Scan previews flag raw columns that would overwrite a formula. Remap the column to keep both values. JSON round trips preserve stale flags and measurement protocol warnings.
- Full backups include the state of every selected resumable checkpoint, even when a child also depends on it. Restoring a synced checkpoint refreshes its availability.
- Overlapping receipts merge measurements. Sync preserves metric names such as `val/loss` and carries comparison warnings without copying private observation labels.
- Quick Plot and Compare use the same checkpoint aggregation. Repeated-seed estimates exclude conflicting runtime seeds. New frozen reports retain the evidence needed for comparisons.
- Pausing a batch withdraws automatic starts that are still preparing. Remote jobs stay separate across scheduler endpoints, and reconnecting preserves unresolved submission checks.

**Before upgrading from RC1 or RC2**, finish or cancel active work, save a catalog snapshot in Settings, close all clients and keep your existing backups. RC3 opens the same catalog. [Review older backups and synced records](STORAGE.md#check-existing-archives-after-upgrading). If you used multiple schedulers on one host, check earlier job links against the scheduler histories. RC3 cannot separate measurements already combined in one run.

## Features introduced in RC2

- Find runs, checkpoints, files, notes, plots and metrics across projects with **Ctrl+K**. Return to your last view when switching projects.
- Follow a result from the overview to its exact checkpoint. Open **GPU time** for per-run costs and **Projects** for local storage by volume.
- Compare selected checkpoints, switch archive modes and review estimated bytes without losing a chart selection. Annotate a specific measurement even when several share the same epoch.
- Save, pin, freeze and export all four advanced charts. Keep original scores, units and eligibility decisions in a frozen figure.
- Approved local commands keep recording when their launching client exits. Use `mlm run --human --detach` to return immediately. An explicit cancellation still stops the command.

## Start the desktop

Both installers and both portable archives include the desktop runtime. Keep the extracted files together. No Node installation, account, language model or internet connection is needed to browse local projects.

| Platform | Steps |
| --- | --- |
| Windows 10/11 x64 | Run **EpochAtlas-Windows-x64-Setup.exe** and launch **EpochAtlas** from Start, or extract the entire ZIP and open **EpochAtlas.exe**. The CLI is **epochatlas.cmd** or **mlm.cmd**. The package is unsigned. Windows may display a publisher warning. |
| Linux or Ubuntu x64 | On Ubuntu install the amd64 package below. For portable use extract the tarball on an executable filesystem. From the extracted folder run **./EpochAtlas** as your normal user. The CLI is **./epochatlas** or **./mlm**. A graphical session and normal Chromium libraries are required. |
| Windows with WSL 2 | Start the Windows application and use **mlm-wsl** from your distribution. See [WSL instructions](AGENTS-GUIDE.md#connect-wsl-2). |

For a per-user Windows installation, the default directory is `%LOCALAPPDATA%\Programs\EpochAtlas`. Close the app and finish active commands before installing an update. Use Windows Installed apps to uninstall. The installer includes an optional desktop shortcut. The catalog stays under your profile.

To try the Windows ZIP with sample data before upgrading your catalog, close EpochAtlas and open a **new PowerShell window** in the extracted folder containing `EpochAtlas.exe`. These commands use a fresh catalog and desktop profile in a temporary folder. Close this PowerShell window after the trial. Keep real training outputs outside that temporary folder.

```powershell
$trial = Join-Path $env:TEMP ("EpochAtlas-" + [guid]::NewGuid())
$env:MLM_HOME = Join-Path $trial 'catalog'
.\EpochAtlas.exe --user-data-dir="$trial\profile"
```

On Ubuntu 22.04 or 24.04, run these commands from the download directory as a normal user.

```sh
sudo apt install ./EpochAtlas-Ubuntu-amd64.deb
epochatlas-desktop
```

The package installs to `/opt/epochatlas` with the `epochatlas-desktop` launcher and `epochatlas` CLI. On compatible AppArmor 4 systems it enables Chromium user namespaces for the installed executable only. To remove the application, use `sudo apt remove epochatlas`. The catalog remains in your home directory.

For the Linux portable build, run

```sh
tar -xzf EpochAtlas-Linux-x64.tar.gz
cd EpochAtlas
./EpochAtlas
```

Some Linux installations restrict Chromium user namespaces for unpackaged apps. If the desktop cannot start its sandbox, run `./mlm serve` and open the private loopback URL it prints in a trusted local browser. Enter paths directly in this mode. Do not share that URL or forward its port. Leave the terminal open during use. This fallback uses the same local records.

## Five-minute tour

1. The first launch opens **Transformer Lab**, an example project containing R004–R007. The storage sizes, history, GPU usage and locations are illustrative. The large model files do not exist. Click **Projects** for recent and starred workspaces.
2. Open **Compare**. R006 improves on R005 by 1.2 percentage points. Review the baseline, dataset revision, split, preprocessing and evaluation before ranking your own attempts. Unknowns and mismatches are flagged.
3. Open **R006** from the run table. Choose **Quick Plot**. Add **Validation loss** and **Macro F1**, then select epochs **75** and **100**. Export a figure or open **Backup preview**. Expect 4.8 GB of weights or 19.2 GB of full training state, plus the report. The preview never starts a transfer.
4. In **Settings**, select Macro F1 as the primary metric. The best checkpoint moves to epoch 100. In **Research journal**, revise a finding or link an observation to a question. Older revisions remain available.
5. Click **Projects → New project** to create your own workspace. Choose **Scan folders**, set the root, depth and exclusions, inspect the proposals and confirm the selected records. Set a baseline and preferred metric in **Settings**. Numeric values stay on the source scale. For example, the built-in accuracy definition expects 94.8 for 94.8%. For fractions, define a calculated metric such as `accuracy_fraction * 100` with unit `%`.

Press **Ctrl+K** to search across projects. Try `R006-E75`, `weights.safetensors` or `learning_rate=0.005`. Filter by result type and use the arrow keys and Enter to open a record. File matches highlight the row without opening the underlying file. Switching projects remembers each workspace's last page and run.

Use **Tab** to move through controls, **Escape** to dismiss a dialog and the moon or sun icon to switch themes. The navigation button at the top left toggles the sidebar. Charts have tabular data.

## Record a real CPU training run

The included [example](sdk/example.py) fits a small linear regression to synthetic data using Python 3.10 or newer and its standard library. It records twenty validation observations and four small weights files in a fresh managed output folder. No packages, data downloads or GPU are needed.

In a new project, open **New run**. Choose **Queue**, enter an experiment name and select the extracted **sdk** folder as the working directory. Enter `python3 example.py` on Ubuntu or `python example.py` on Windows. Enter seed 42 and a declared configuration such as `{"learning_rate":0.15,"epochs":20}`. Choose **Add to queue**, review the snapshot, then start the command. Set **Validation loss** as the metric to inspect the curve. Enter consistent data, split, preprocessing and scoring versions before comparing repetitions.

For a trusted terminal, replace PROJECT_ID with the ID in Settings. From the extracted Linux directory run

```sh
./mlm run --human --project PROJECT_ID --cwd "$PWD/sdk" --experiment linear --seed 42 -- python3 example.py
```

For Windows PowerShell use

```powershell
.\mlm.cmd run --human --project PROJECT_ID --cwd "$PWD\sdk" --experiment linear --seed 42 -- python example.py
```

Unchanged commands capture their launch context, console output, process state and exit. Use the [Python SDK](sdk/README.md) or scan their output for metrics and checkpoint links. Commands run with your own account permissions. Inspect them and configure output paths before launch. Use `{output}` in an argument or the `MLM_OUTPUT` environment variable to use a new folder.

Once a local managed command starts, a separate recorder can keep collecting logs and writing its exit status after the window closes. The CLI waits by default. Add `--detach` before `--` for an immediate run record. [Follow or cancel a command](AGENTS-GUIDE.md#record-new-work) from the same catalog. Keep the app or local server running for new batch starts, folder watches, transfers and scheduled checks.

## Working guides

- [Import existing results and export to TensorBoard](DISCOVERY.md)
- [Evaluate checkpoints, register datasets and compare seeds](RESEARCH.md)
- [Build charts and review offline reports](CHARTS.md)
- [Configure backup, Google sign-in, recovery and metadata sync](STORAGE.md)
- [Connect agents, schedulers and WSL](AGENTS-GUIDE.md)

## Data and privacy

- The default private working directory is `~/.mlm` on Linux and `%USERPROFILE%\.mlm` on Windows. Set the absolute environment variable `MLM_HOME` before startup to choose a different directory. The desktop, CLI, Python recorder and MCP service must use the same local directory.
- Under **Settings → Catalog maintenance**, check integrity or save a verified database snapshot. Schema upgrades from versions 1 and 2 create a snapshot in `backups` automatically. The snapshot includes measurements and frozen figures. Model files, private evaluation sets and job directories are separate.
- Use a local filesystem supporting SQLite locks. Avoid network shares and synchronized folders for the working catalog. Back up the entire directory with all clients closed. The live database should never be exchanged between machines.
- **Discovery** indexes files in place. It does not execute training code or load pickled model objects. Opaque checkpoints have unknown capabilities until evidence is provided. Scripts you explicitly launch are trusted code and can write outside the new folder.
- See [Storage and recovery](STORAGE.md) for destinations, verified transfers, portable receipts, migration, reversible quarantine and report sharing. Review sensitive content, paths and credentials before export. Data is not encrypted by the app.
- See [Agent and CLI guide](AGENTS-GUIDE.md) for commands, WSL interoperability, the MCP service and optional skills. The local permissions are for cooperating clients. They cannot constrain a program with independent access to your account.

## Build and verify from source

Use Node.js 24 and npm. The source archive includes the lockfile and specification. Dependency installation and initial runtime downloads require network access.

```sh
npm ci
npm run build
npm test
npm start
```

`npm start` prints a private URL for browser mode. `npm run desktop` uses Electron. To exercise the browser workflow separately, install Playwright for Python and run `python3 test/desktop.py`. Point `CHROMIUM` at an installed Chromium executable if it is not at `/usr/bin/chromium`.

On a Linux x64 build host with curl, tar, unzip, zip and dpkg-deb, `npm run package` builds both installers and both portable archives under `out/`. It checks the Electron runtimes and NSIS tool archive against pinned checksums. Use `python3 test/release.py` with full 7-Zip, file and the required desktop libraries to compare the installed payloads and launch both extracted Linux builds. To test an extracted package with the CPU example, run `python3 test/packaged.py /path/to/EpochAtlas` from the checkout. The package script uses a new assembly directory under `.runtime/` on each run. Keep these build directories out of source control.
