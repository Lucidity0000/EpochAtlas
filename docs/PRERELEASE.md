EpochAtlas is a local desktop app for organizing training runs, comparing experiments and managing model checkpoints. The SDK, CLI, offline reports and guides are included.

## Changes in RC2

- Search across projects with **Ctrl+K** and open exact records. The overview links results to checkpoint evidence and breaks down GPU time and storage use.
- Inspect checkpoint deltas against a selectable baseline, annotate repeated observations and preview archive sizes in Quick Plot.
- Save live or frozen heatmaps, radar charts, parallel coordinates and Pareto frontiers. Export CSV, SVG, PNG or PDF, or copy the chart.
- Keep approved local runs recording after the launching client closes. Use `--detach` to return immediately from the CLI.
- Import an earlier Python ML Experiment Manager project into a separate catalog after reviewing the source and warnings.
- Keep private revisions and sensitive settings out of agent searches and handoffs. Write-only clients receive limited acknowledgments.

## Download

| Platform | Installer | Portable |
| --- | --- | --- |
| Windows x64 | EpochAtlas-Windows-x64-Setup.exe | EpochAtlas-Windows-x64.zip |
| Ubuntu amd64 and Linux x64 | EpochAtlas-Ubuntu-amd64.deb | EpochAtlas-Linux-x64.tar.gz |

The downloads are unsigned. Verify the file against SHA256SUMS.txt before use. See the [installation guide](https://github.com/Lucidity0000/EpochAtlas#start-the-desktop) and [known limitations](https://github.com/Lucidity0000/EpochAtlas/blob/main/STATUS.md). Keep independent backups of research data.

If upgrading from RC1, finish active jobs and transfers, save a catalog snapshot in Settings and close the app before installing. Keep the snapshot for rollback. See the [import guide](https://github.com/Lucidity0000/EpochAtlas/blob/v1.0.0-rc.2/STORAGE.md) for the Python application.

GitHub Actions built these packages from the release tag. Publication requires the regression and Chromium suites, installer comparisons, fresh installs and upgrades from the published RC1 on Windows and Ubuntu. The native tests check CPU training, detached recording, preserved frozen figures and retained data after uninstall. Physical GPU behavior, WSL maintenance and live cloud and scheduler integrations still require testing.
