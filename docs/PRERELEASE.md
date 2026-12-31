EpochAtlas is a local desktop app for organizing training runs, comparing experiments and managing model checkpoints. The SDK, CLI, offline reports and guides are included.

## Changes in RC3

- Windows training can record compact Python measurements through the existing recorder, including from a CPython virtual environment. Use the bundled SDK with `Run(compact=True)`.
- Queue skips observation histories and loads captured file lists on demand. Run detail opens the selected attempt's measurements and releases other runs when you return from a comparison.
- Quarantine rechecks other projects before each move. Selective restores include shared configs and tokenizers. Cleanup protects tied winners using the same checkpoint scores as Compare.
- Scan previews flag raw columns that would overwrite a formula. Remap the column to keep both values. JSON round trips preserve stale flags and measurement protocol warnings.
- Full backups include the training state for selected parent checkpoints. Restore and local mapping refresh the availability of synced files.
- Import overlapping receipts without losing checkpoint scores. Sync preserves names like `val/loss` and keeps observation warnings attached to the right measurements.
- Compare and Quick Plot agree on repeated checkpoint measurements. Confidence intervals exclude conflicting runtime seeds. Frozen chart reports retain comparison evidence.
- Pause pending batch starts during recorder startup. Scheduler links distinguish API bases, and unresolved submissions stay blocked after reconnecting.

## Download

| Platform | Installer | Portable |
| --- | --- | --- |
| Windows x64 | EpochAtlas-Windows-x64-Setup.exe | EpochAtlas-Windows-x64.zip |
| Ubuntu amd64 and Linux x64 | EpochAtlas-Ubuntu-amd64.deb | EpochAtlas-Linux-x64.tar.gz |

The downloads are unsigned. Verify the file against SHA256SUMS.txt before use. See the [installation guide](https://github.com/Lucidity0000/EpochAtlas#start-the-desktop) and [known limitations](https://github.com/Lucidity0000/EpochAtlas/blob/main/STATUS.md). Keep independent backups of research data.

If upgrading from RC1 or RC2, finish active jobs and transfers, save a catalog snapshot in Settings and close all clients before installing. First use upgrades the catalog to schema 3 and creates a verified copy. Keep that copy for rollback. Older clients cannot open the upgraded catalog. Review older full backups before removing local copies. See the [storage and import guide](https://github.com/Lucidity0000/EpochAtlas/blob/v1.0.0-rc.3/STORAGE.md).

GitHub Actions built these packages from the release tag. Publication requires the regression and Chromium suites, installer comparisons, fresh installs and upgrades from the published RC1 and RC2 packages on Windows and Ubuntu. The native tests check CPU training, detached recording, preserved frozen figures and retained data after uninstall. Physical GPU behavior, WSL maintenance and live cloud and scheduler integrations still require testing.
