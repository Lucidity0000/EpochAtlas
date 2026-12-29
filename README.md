# ML Experiment Manager

An offline desktop catalog for existing training folders, new attempts, experiment comparisons and reviewed backups. **0.1.0 is a development preview.** Use a separate backup of valuable training data. See [verification and limitations](STATUS.md) before using the storage tools.

## Start the desktop

The portable archives include the runtime. Keep the extracted files together. No Node installation, account, language model or internet connection is needed to browse local projects.

| Platform | Steps |
| --- | --- |
| Windows 10/11 x64 | Extract the entire ZIP to a local folder, then open **MLManager.exe**. The CLI is **mlm.cmd**. The package is unsigned. Windows may display a publisher warning. |
| Linux or Ubuntu x64 | Extract the tarball on an executable filesystem. From the extracted folder run **./MLManager** as your normal user. The CLI is **./mlm**. A graphical session and normal Chromium libraries are required. |
| Windows with WSL 2 | Start the Windows application and use **mlm-wsl** from your distribution. See [WSL instructions](AGENTS-GUIDE.md#connect-wsl-2). |

On Ubuntu, run these commands from the directory containing the download.

```sh
tar -xzf MLManager-Linux-x64.tar.gz
cd MLManager
./MLManager
```

Some Linux installations restrict Chromium user namespaces for unpackaged apps. If the desktop cannot start its sandbox, run `./mlm serve` and open the private loopback URL it prints in a trusted local browser. Enter paths directly in this mode. Do not share that URL or forward its port. Leave the terminal open during use. This fallback uses the same local records.

## Five-minute tour

1. The first launch opens **Transformer Lab**, an example project containing R004–R007. The storage sizes, history, GPU usage and locations are illustrative. The large model files do not exist. Click **Projects** for recent and starred workspaces.
2. Open **Compare**. R006 improves on R005 by 1.2 percentage points. Review the baseline, dataset revision, split, preprocessing and evaluation before ranking your own attempts. Unknowns and mismatches are flagged.
3. Open **R006** from the run table. Choose **Quick Plot**. Add **Validation loss** and **Macro F1**, then select epochs **75** and **100**. Export a figure or open **Backup preview**. Expect 4.8 GB of weights or 19.2 GB of full training state, plus the report. The preview never starts a transfer.
4. In **Settings**, select Macro F1 as the primary metric. The best checkpoint moves to epoch 100. In **Research journal**, revise a finding or link an observation to a question. Older revisions remain available.
5. Click **Projects → New project** to create your own workspace. Choose **Scan folders**, set the root, depth and exclusions, inspect the proposals and confirm the selected records. Set a baseline and preferred metric in **Settings**. Numeric values stay on the source scale. For example, the built-in accuracy definition expects 94.8 for 94.8%. For fractions, define a calculated metric such as `accuracy_fraction * 100` with unit `%`.

Use **Ctrl+K** to search, **Tab** to move through controls, **Escape** to dismiss a dialog and the moon or sun icon to switch themes. The navigation button at the top left toggles the sidebar. Charts have tabular data.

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

Unchanged commands capture their launch context, console output, process state and exit. Use the [Python SDK](sdk/README.md) or scan their output for metrics and checkpoint links. Commands run with your own account permissions. Inspect them and configure output paths before launch. Use `{output}` in an argument or the `MLM_OUTPUT` environment variable to use a new folder. Keep the window or wrapper open during execution.

## Data and privacy

- The default private working directory is `~/.mlm` on Linux and `%USERPROFILE%\.mlm` on Windows. Set the absolute environment variable `MLM_HOME` before startup to choose a different directory. The desktop, CLI, Python recorder and MCP service must use the same local directory.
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

On a POSIX build host with curl, tar, unzip and zip, `npm run package` prepares both x64 archives under `out/`. It checks the official Electron runtime archives against the pinned checksums. To test an extracted package with the CPU example, run `python3 test/packaged.py /path/to/MLManager` from the checkout. The package script uses a new assembly directory under `.runtime/` on each run. Keep these build directories out of source control.
