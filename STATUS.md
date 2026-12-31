# Verification and release status

**EpochAtlas 1.0.0-rc.3** targets Windows x64 and Linux x64, including Ubuntu amd64. Builds are unsigned. The [specification](SPEC.md) defines the acceptance scenarios. The table below distinguishes automated exercises from the remaining platform and service checks.

## Comparing the two builds

Both builds target the same specification. The current source keeps the release tools, portable archive format and public command names. It [upgrades the local SQLite catalog](STORAGE.md#upgrading-the-local-training-catalog).

| Workflow | Python ML Experiment Manager 0.1 | EpochAtlas RC1 | EpochAtlas RC3 |
| --- | --- | --- | --- |
| Desktop | Python package, optional native WebView | Electron, React, Windows and Ubuntu installers | Same installers, with upgrade tests against the published RC1 and RC2 packages |
| Catalog | SQLite with a different schema at the same default path | SQLite with compressed observation and figure data | Detects the Python catalog before writing, then offers a preview and a separate import |
| Recording | Independent recorder | Local recording tied to the originating process | Separate recorder, process identity checks and explicit cancellation from another client |
| Finding results | Search and short descriptions in the workspace | Run filters, project switcher and journal | Cross-project search, direct evidence links and a remembered view for each project |
| Comparing checkpoints | Select individual states and inspect storage estimates | Run comparison, checkpoint inventory and backup review | Compare states from one or several runs, change the reference and check both archive sizes from a plot |
| Charts | Seven chart types and frozen selections | Training chart presets, advanced gallery, offline HTML reports | Live and frozen presets for all seven chart types, plus individual observation citations |
| Recovery | Portable revision files and reversible quarantine | Verified archives, linked metadata revisions and managed offload | Retains the EpochAtlas archive format and keeps imported file references offline until reviewed |

## Verification

RC3 adds regression coverage for column mapping conflicts, JSON round trips, shared files across projects, selective restore, dependency ordering during backup, previously synced checkpoints, overlapping and out-of-order archive receipts, metric names, comparison evidence, seed conflicts, repeated measurements, paused starts and scheduler reconnection. See the [upgrade checks for existing archives](STORAGE.md#check-existing-archives-after-upgrading).

- EpochAtlas uses an Electron desktop, SQLite schema 3, native installers, SDK, CLI and agent protocol. The Python ML Experiment Manager 0.1 project uses a different schema. Its [reviewed import](STORAGE.md#bring-over-an-ml-experiment-manager-01-project) copies supported records into a separate project and leaves the source intact. Imported file references start offline.
- Run `MLM_LOOPBACK_TESTS=1 npm test` with Node 24 on Linux to include local transfer, agent and scheduler fixtures without external accounts.
- After `npm run build`, the five headless Chromium workflows cover navigation, exact checkpoint comparisons, the archive preview, chart exports, frozen gallery figures, report privacy, journal evidence, large catalogs and a real CPU evaluation.
- The package verifier compares both native installer payloads with their portable counterparts and checks the application sources, guides and screenshot. Electron 42.11.18 and the installer tool archives are checked against pinned checksums.
- [Native installer checks](https://github.com/Lucidity0000/EpochAtlas/actions/workflows/native-install.yml) run on GitHub-hosted Windows and Ubuntu. The upgrade checks verify both published RC1 and RC2 installer checksums. Each records a CPU run and frozen plot, upgrades in place and reopens the same data. A separate clean installation checks both attached and detached CPU runs. Each uninstall must retain the catalog and checkpoints. Ubuntu uses a virtual display. The [release workflow](https://github.com/Lucidity0000/EpochAtlas/releases) only publishes a tag after those checks pass.

| Acceptance scenarios | Evidence | Remaining qualification |
| --- | --- | --- |
| A01–A02, A06–A07 | Safe traversal, aliases, independent copies, offline and moved files, sharded checkpoints, dependencies and retained corrections | Windows drive identities, WSL mounts, removable hardware and permissions on real systems |
| A03–A05, A10 | Parent lookup, metric changes, baseline eligibility, exact checkpoint selection, upload arithmetic, CSV IDs and frozen offline exports | Large demo weights are simulated. Actual transfer tests use small files. |
| A08, A11 | Interrupted child process, partial results, duplicate events, separate clients, corrections and superseded brief history | Confirm recorder recovery on native hosts after an actual machine restart. |
| A09, B02, B05 | Interrupted, corrupt and retried transfers, verified restore, frozen source, restored parent launch, stale cleanup blocks and retained records | Local archives and simulated Google APIs. Test token revocation and quota pressure on a disposable live Drive account. |
| B01, B03, B04 | Intent compared with runtime evidence, 1,000-sample prediction join, repeated seeds, matrix proposals, confidence intervals and immutable evidence links | Attribution is a settings check. Review actual training code and input semantics. |
| B06–B07 | Alerts with and without sample attribution, frozen HTML, selected settings, privacy checks, offline controls and standalone report sharing | Check live GPU instrumentation and actual Drive reader permissions. |
| C01–C03 | Cross-project reservations, shared capacity, two SQLite catalogs, sync conflicts, local file mapping, protection checks, infeasible budgets and managed offload | Live multi-device sync and shared physical drives require native testing. |
| C04–C05 | Protected-work refusal, separate host and guest readings, reference execution, remote replay, submission review and host attribution | WSL operations and scheduler endpoints were simulated. No actual shutdown, compaction or compute submission occurred. |

## Daily training checks

### Windows x64 desktop and recorder

The [Windows installer check](https://github.com/Lucidity0000/EpochAtlas/actions/runs/53008612067/job/164134064707) compared the published RC2 installer with the build at `6f38de9`. Each value is the median of three fresh launches using copies of the same synthetic catalog. It contains 99,152 observations and as many recording receipts. One run has 50,000 observations. Each of the other 48 has 1,024 observations, 120,000 characters of console output and 240 hardware samples.

| Workload | RC2 | Updated |
| --- | ---: | ---: |
| Open Run on an attempt with 1,024 observations, peak private memory across Electron processes | 424.0 MiB | 123.7 MiB |
| Read project metadata 16 times, peak catalog process working set | 410.3 MiB | 42.2 MiB |
| Register a new run with a retry ID, peak catalog process working set | 189.1 MiB | 43.5 MiB |
| Commit 32 individual compact measurements on the 50,000-step run, peak catalog process working set | 431.3 MiB | 50.5 MiB |
| Time to commit those 32 measurements | 22.90 s | 0.67 s |

The desktop check uses a fresh profile with GPU acceleration disabled and samples the sum of private bytes for all EpochAtlas processes every 50 ms. The catalog checks use the installed runtime in Node mode and report its peak resident working set. These measurements exclude migration, Python model memory and GPU VRAM. Training speed depends on the model, hardware and logging frequency.

Run `python test/training_memory.py` from a checkout with Node 24 or pass the path to an extracted desktop build to reproduce the catalog workloads in a temporary folder. The [native installer workflow](https://github.com/Lucidity0000/EpochAtlas/actions/workflows/native-install.yml) adds desktop sampling on a disposable Windows runner.

The packaged Python checks exercise direct and virtual-environment interpreters, 32 committed writes without extra CLI launches and a retry after a lost reply. Canceling a detached virtual-environment job stops the training interpreter and preserves the last committed step. Monitoring a healthy recorder avoids a PowerShell launch. A manual check still verifies process identity.

On Linux x64 with Node 24.22.3, all 229 Node tests passed with loopback fixtures enabled. The large-catalog Chromium check verifies that opening a new run releases the previous chart's observations, a canceled read cannot replace a later view, and logging the first point transfers just that record.

### Earlier Linux desktop measurements

The following measurements compare the optimized full desktop with `0b33b37`, which already included the shared dashboard improvements. They are medians of three local Linux x64 trials with synthetic data.

| Workload | Before | Optimized |
| --- | ---: | ---: |
| Open Checkpoints, peak sampled memory across the Electron process tree | 462 MiB | 290 MiB |
| Record 32 sequential compact Python SDK observations | 2,345 ms | 50 ms |
| Extra CLI launches during those 32 writes | 32 | 0 |

The desktop startup check used Electron 42.11.18 in headless mode with GPU acceleration disabled and a fresh profile for each launch. A synthetic project contained 64 runs, 64,000 observations, console and device histories, and four frozen figures containing 160,000 rows in total. The measurement sums proportional set size (PSS) across the application and child processes, counting shared pages proportionally. It excludes the training process. The SDK trial used a direct managed Python launch and the bundled Electron runtime. It timed the synchronous logging loop only. Training throughput depends on the workload.

### Shared dashboard and import changes

The earlier comparison below measured `0b33b37` against `d6e645d`. Values are medians of three local trials with synthetic inputs. They describe the measured process or view only. Actual memory depends on the model, observation shape and catalog size.

| Workload | Baseline | After shared changes |
| --- | ---: | ---: |
| Import a 150,000-row CSV and a one-row CSV into an empty project, peak Node RSS | 319 MiB | 182 MiB |
| Attach the Python SDK to a 50,000-point run and log one value, peak Python RSS | 76 MiB | 14 MiB using `compact=True` |
| Same SDK test, peak child process RSS | 100 MiB | 37 MiB |
| Checkpoints with 40,000 observations and 1,000 checkpoints, retained Chromium JavaScript heap | 12.47 MiB | 6.04 MiB |
| Quick Plot on the same data, retained Chromium JavaScript heap | 24.41 MiB | 16.12 MiB |

The CSV was generated before starting each Node 24 process. Each SDK trial began with a fresh copy of the same SQLite catalog. The browser checks used a fresh 1280 × 960 Chromium page and measured the heap after garbage collection. They exclude native browser and Electron memory. Initial JavaScript fell from about 1.38 MB to 0.54 MB before compression. PDF export loads its local code on demand.

## Operational limits

- SQLite stores compressed, checksummed chunks for observations, frozen rows, console tails, telemetry and captured source lists. Projects and Queue skip observation histories. Run detail loads the selected attempt. Comparisons and journal evidence can load other runs. Analysis views reuse unchanged chunks on refresh. Frozen figures load when opened. Large scans, full exports, changes to formulas and detailed plots can still require memory proportional to the selected data.
- Compact writes update project metadata and look up retry IDs in an index. They decode at most two blocks of observations for the target run. The direct recorder connection is available to managed Python commands on Windows and Linux. Other online SDK calls use the CLI. Streaming discovery caps individual records and non-streamable sidecars at 8 MiB. See [import limits](DISCOVERY.md).
- Protocol equivalence depends on recorded versions and instrumentation. Opaque model formats remain opaque. The bundled evaluator is for the example model. Other models need the researcher's trusted evaluator. See [research workflows](RESEARCH.md).
- Child processes run with the user's privileges. Review arguments, snapshots, exclusion lists and mutable dependencies. Python environment preparation uses local, hash-locked wheels. Drivers, system packages and remote file staging remain external. A disconnected child can outlive a recorder.
- Google Drive needs an authorized desktop OAuth client and an unlocked OS keyring for durable credentials, or a temporary token. The application provides no shared cloud credentials. Remote gateways, Slurm and HTTPS webhooks are opt-in. Network and OS keyring tests used substitutes.
- Automatic offload is scoped to previously reviewed manager-created copies with a verified independent archive. Quarantine alone releases no bytes. Storage and time estimates depend on filesystem and hardware evidence. Review active writers and external dependencies. Keep an independent backup.
- Metadata exchange uses append-only revisions with a 64 MiB limit per revision. Free-text notes, filenames and intentionally selected raw files require a privacy review. The application does not encrypt research files at rest. See [storage and recovery](STORAGE.md).

## Before broad deployment

On representative Windows and Ubuntu workstations, exercise OS credential storage, folder selection, notifications, accessibility, GPU monitoring and reconnecting an external disk. On Windows, compare the same scan from WSL and the native host and verify protection behavior with an active job. Test migration rollback and host measurements on an expendable distribution. Back up, revoke access, reconnect and restore from a disposable Google destination. Check the restored hashes independently. Qualify each scheduler against its actual API version. Use the publisher's signing credentials for distribution.
