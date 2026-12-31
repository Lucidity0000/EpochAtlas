# Verification and release status

**EpochAtlas 1.0.0-rc.1** targets Windows x64 and Linux x64, including Ubuntu amd64. The deliverables are unsigned. Native installer smoke tests passed on GitHub-hosted Windows and Ubuntu runners. Upgrades, hardware checks and live-service tests remain open. The included [specification](SPEC.md) defines the acceptance scenarios.

## Verification results

- On Debian 13 x64, the Node 24 test suite with `MLM_LOOPBACK_TESTS=1` passed all 103 tests, with no skipped tests. The installed dependency audit reported zero known vulnerabilities at build time.
- Three headless Chromium workflows passed. They covered the desktop, chart selection and exports, report privacy and offline interaction, dataset registration, journal links and a real CPU checkpoint evaluation.
- Packaging uses Electron 42.11.18 and checksums for both runtime archives. The Linux desktop smoke test checks the main view. The packaged CLI test creates a fresh project, runs the Python example, checks twenty observations and four complete checkpoints and scans its output.
- [Native installer checks for the tagged commit](https://github.com/Lucidity0000/EpochAtlas/actions/runs/52867469321) passed on `windows-latest` and `ubuntu-24.04`. Both runners installed the app, opened the desktop, ran a CPU training example and uninstalled the app. After removal, the SQLite catalog passed its integrity check and all four checkpoints remained on disk. Ubuntu used a virtual display.
- The bundled copy of this document predates the hosted checks. The [current verification record](https://github.com/Lucidity0000/EpochAtlas/blob/main/STATUS.md) includes the results.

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

## Operational limits

- SQLite stores compressed, checksummed chunks for observations and frozen rows. The application still loads a selected project's working data into memory. Streaming discovery caps individual records and non-streamable sidecars at 8 MiB. See [import limits](DISCOVERY.md).
- Protocol equivalence depends on recorded versions and instrumentation. Opaque model formats remain opaque. The bundled evaluator is for the example model. Other models need the researcher's trusted evaluator. See [research workflows](RESEARCH.md).
- Child processes run with the user's privileges. Review arguments, snapshots, exclusion lists and mutable dependencies. Python environment preparation uses local, hash-locked wheels. Drivers, system packages and remote file staging remain external. A disconnected child can outlive a recorder.
- Google Drive needs an authorized desktop OAuth client and an unlocked OS keyring for durable credentials, or a temporary token. The application provides no shared cloud credentials. Remote gateways, Slurm and HTTPS webhooks are opt-in. Network and OS keyring tests used substitutes.
- Automatic offload is scoped to previously reviewed manager-created copies with a verified independent archive. Quarantine alone releases no bytes. Storage and time estimates depend on filesystem and hardware evidence. Review active writers and external dependencies. Keep an independent backup.
- Metadata exchange uses append-only revisions with a 64 MiB limit per revision. Free-text notes, filenames and intentionally selected raw files require a privacy review. The application does not encrypt research files at rest. See [storage and recovery](STORAGE.md).

## Before broad deployment

Use disposable data on Windows and Ubuntu to exercise installation, upgrades and removal, non-ASCII paths, OS credential storage, folder selection, notifications, accessibility, GPU monitoring and reconnecting an external disk. On Windows, compare the same scan from WSL and the native host and verify protection behavior with an active job. Test migration rollback and host measurements on an expendable distribution. Back up, revoke access, reconnect and restore from a disposable Google destination. Check the restored hashes independently. Qualify each scheduler against its actual API version. Use the publisher's signing credentials for distribution.
