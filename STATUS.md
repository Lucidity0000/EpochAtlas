# Verification and release status

**Development preview 0.1.0 for x64.** The three proposed release gates in [the specification](SPEC.md) have not been certified. The Linux tests used a Debian 13 x64 host. Windows, Ubuntu-specific packaging policies, WSL 2 hardware, removable media and a live Google Drive account still need validation on their target systems. The archives are portable and unsigned.

## Acceptance evidence

| Spec scenarios | Checks in this project | Boundary |
| --- | --- | --- |
| A01–A02, A06–A07 | Safe traversal, hard links, path translation, independent copies, moved and offline files, sharded states, base consumers and corrected associations | Windows and WSL path handling uses fixtures. Offline disks are simulated. |
| A03–A05, A10 | Parent lookup, comparison eligibility, zero baseline, metric change, exact marker selection, CSV IDs, upload arithmetic, offline exports | The large R006 model files are simulated. Small real files exercise copy operations. |
| A08, A11 | Running process cancellation, partial measurements, replay, recorded corrections, evidence lookup and handoffs | A disconnected process can outlive the recorder. Verify it before relaunch. |
| A09, B02, B05 | Interrupted transfer, damaged part, retry, clean restore, captured source, new branch, stale plans and reversible quarantine | Local store and mock Google API tests. Quarantine still occupies disk space. |
| B01, B03–B04 | Declared and observed differences, 1,000-sample prediction join, linked evidence, repeated seeds and matrix proposals | Attribution is a settings check. Human interpretation is required. Matrix proposal, seed execution and evidence linking are separate operations. |
| B06–B07 | Instrumented and uninstrumented alerts, private sample exclusion, offline HTML controls, report-only sharing review | The HTML workflow uses Chromium with external requests blocked. Drive permissions are tested with mocked responses. |
| C01–C03 | Duplicate reservations, capacity checks, remote catalog receipts, concurrent notes, protection and insufficient budget | Reservations are per project. Receipt exchange is explicit. No unattended removal. |
| C04–C05 | Protected work blocks maintenance, separate guest and host readings, remote replay and host attribution | WSL is simulated. Real compaction and remote scheduler submission remain manual. |

The tests are in `test/*.test.mjs` and `test/desktop.py`. The latter checks the rendered workflow, invokes real export downloads and reopens the exported HTML in an isolated browser page. Headless tests do not replace interactive accessibility testing or validation on a real Windows workstation.

## Coverage and limitations

- **Catalog and import.** SQLite uses a transaction per project change and a separate audit log. This implementation stores project records as JSON in SQLite. Very large catalogs and time series may consume substantial memory. Larger text and event files over the 8 MiB parser limit remain cataloged as files. The TensorBoard reader handles scalar data. Tracker support is based on recognizable local sidecars and layouts. Merge and split are available at initial import. Watched roots refresh known records once a minute with explicit review for new runs.
- **Research.** The journal, question links, evidence revisions, matrix, arithmetic formulas, predictions and rerun checks are local. Protocol equivalence relies on the versions the researcher supplies. Readiness is based on recorded prerequisites. A recorded rerun check compares observations and reports drift. It does not reconstruct a software environment or independently certify an evaluation. The prediction tool compares existing files. It does not execute a model or a judge.
- **Visualization.** Training views support line, bar and scatter plots, independent metric panels, limits, log Y, simple smoothing, presets, snapshots and exports. The advanced gallery includes a heatmap, radar, Pareto frontier and parallel coordinates. Advanced charts have separate export controls. Uncertainty bands, drag-range selection and a full report designer are not included. Offline reports support series toggles, source tables and reviewed notes.
- **Compute.** Local launches, explicit queue starts, reservation checks, source snapshots, NVIDIA telemetry where available and offline event replay are included. Scheduled external compute, remote transport, autonomous multi-agent planning, webhook alerts and automatic environment rebuilding are not included. Monitoring cannot identify every external writer. Capacity forecasts are estimates.
- **Storage.** The application distinguishes historical claims from current verification. External writers, virtual disk backing, block sharing and custom mount identities can remain uncertain. Migration retains originals. Permanent deletion, automated offload and WSL shutdown are intentionally unavailable. Quarantine changes paths and is reversible. Use independent backups.
- **Online integrations.** Google Drive uses an explicitly provided short-lived OAuth token held in memory. There is no bundled Google sign-in client or saved refresh token. Reconnect after expiry or restart. Metadata portability uses user-selected archive receipts, without automatic live sync. Sharing is limited to separate standalone reports. No agent, Drive account or hosted service is required for local use.

## Recommended platform qualification

On Windows and Ubuntu, use a fresh local account and an isolated test catalog. Start the packaged desktop and run the included CPU example. Check folder picking, non-ASCII paths, cancellation and resuming the last view. On Windows, repeat a scan through WSL and a native path, then reconnect a removable test drive. Check real process permissions, notifications, host measurements and GPU reporting. With a disposable Google Drive destination, back up small non-sensitive files, revoke a token, reconnect and restore to an empty path. Verify source and restored checksums independently before entrusting research data to the application.
