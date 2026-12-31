EpochAtlas is a local desktop app for organizing training runs, comparing experiments and managing model checkpoints. The SDK, CLI, offline reports and guides are included.

| Platform | Installer | Portable |
| --- | --- | --- |
| Windows x64 | EpochAtlas-Windows-x64-Setup.exe | EpochAtlas-Windows-x64.zip |
| Ubuntu amd64 and Linux x64 | EpochAtlas-Ubuntu-amd64.deb | EpochAtlas-Linux-x64.tar.gz |

The downloads are unsigned. Verify the file against SHA256SUMS.txt before use. See the [installation guide](https://github.com/Lucidity0000/EpochAtlas#start-the-desktop) and [known limitations](https://github.com/Lucidity0000/EpochAtlas/blob/main/STATUS.md). Keep independent backups of research data.

GitHub Actions built these packages from the release tag. The regression suite, three Chromium workflows and package comparisons passed. On Windows and Ubuntu, the native tests installed the app, opened the desktop, ran a CPU training example and verified that the catalog and checkpoints survived uninstall. WSL, GPU hardware and live cloud and scheduler integrations still require testing.
