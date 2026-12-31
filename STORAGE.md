# Storage and recovery

## Upgrading the local training catalog

Schema 3 moves console tails and device samples into checksummed blocks. Identical lists of captured source files share one block within a project. The recorder looks up event IDs in a separate index to recognize retries without rereading every previous event. Model files, captured source directories and existing observation and figure blocks stay in place.

1. Finish managed commands and transfers, save a snapshot in **Settings → Catalog maintenance**, then close the desktop, local servers and CLI clients. Keep a separate backup of model files and job folders. Leave room for a database copy and the upgrade transaction.
2. Open the new build. On first access to a version 1 or 2 EpochAtlas catalog it creates and checks a snapshot in `MLM_HOME/backups/catalog-before-v3-*.sqlite`. The upgrade validates the stored histories before committing. A failed upgrade rolls back. If a recorder is still running, let it finish in the older build before trying again.
3. Use updated clients together. Older builds cannot open a schema 3 catalog. In **Settings → Catalog maintenance**, check integrity and review the latest runs and a frozen figure before resuming work.

To inspect the prior version, copy the pre-upgrade snapshot into a **new, empty** local folder as `catalog.sqlite`. Set `MLM_HOME` to that folder before starting the older build. Keep the upgraded folder intact. The old snapshot excludes subsequent writes and still refers to the original file locations. Avoid running commands or moving files from both catalogs.

## Bring over an ML Experiment Manager 0.1 project

**Settings → Catalog maintenance** shows the active database. Existing EpochAtlas installations continue to use `catalog.sqlite` in `MLM_HOME` (by default `~/.mlm`). If the Python ML Experiment Manager already owns that filename, EpochAtlas uses `epochatlas.sqlite` alongside it. The two applications have separate schemas. Back up each catalog separately before moving either one.

1. Choose **Projects → Review earlier catalog**, or **Settings → Import earlier catalog** to select another local SQLite file or a version 1 portable JSON revision. Use a trusted source. Projects up to 64 MiB each are supported.
2. Choose **Preview import**, select a source project and review its counts, warnings and destination ID. If that ID is taken, EpochAtlas proposes a separate ID. The preview must match the source at import time.
3. Choose **Import as new project**. Importing the same revision again offers to open the existing copy. Later revisions create separate copies. This is a one-time transfer, with no automatic synchronization.

EpochAtlas preserves run and checkpoint IDs, parent links, observations, selected scalar settings, questions, journal revisions, resolvable evidence and line, bar and scatter plots. Frozen plots retain their stored measurements. Original commands, logs, private records, approvals and backup credentials stay in the source. Open attempts are historical snapshots. Imported files are offline and cannot be used to resume a job. Scan the original data folders separately to verify files. Keep the source for separate evaluations, unsupported plots and other omitted records. Check free text, filenames and metric definitions before enabling agent access or sharing.

## Check existing archives after upgrading

1. If you backed up a parent checkpoint and a dependent child together in RC1 or RC2, check the archived state files for **each** checkpoint before removing any local copy. A verified older archive can lack the parent’s state. Create a new full backup from the original files if needed. Verification cannot recover bytes that were never uploaded.
2. If an earlier receipt import omitted measurements, preview and import the original receipts again. RC3 merges their observations and preserves the values already present. New receipts record the original order of observations. If older receipts were imported out of order, sync from the original catalog or check the latest score and rolling windows there. After restoring an earlier synced checkpoint, use **Map local files** if the catalog still marks a verified local copy as missing.
3. A selective restore from a new backup includes shared run configs and tokenizers. For older backups, restore the whole archive if you no longer have the original catalog. Earlier receipts can associate shared files with just the first checkpoint.
4. Upgrade linked devices together, then sync from the original catalog first. Earlier exports omitted observation-level comparison checks. A replica with unknown protocol evidence stays out of the ranking until the original supplies that evidence. Use the original data to review older results before sharing.

## Make a verified backup

1. Open **Drive backups**. Select a run or individual checkpoints. A preview does not write files. The sample project uses fictional model files. Select **Report only** to try a real backup of its measurements.
2. Choose **Local folder** on an independent volume or **Sign in with Google**. Select an existing private Drive folder or use `root` for My Drive. Use the same OAuth client on each linked computer.
3. Review the exact paths and report. Reports include observations, a static SVG and CSV, briefs, notes and evidence. Metadata mode adds numeric and named training settings and plot definitions. It omits evaluation prompts, judge settings, per-sample results, private dataset files, batch attribution, command arguments, launch manifests and console logs. Aggregate evaluation scores remain visible. Automatic redaction is best effort. Inspect notes and filenames for private information. Selected model files, custom logs and configurations transfer byte for byte.
4. Start the backup. Keep the application open until **Verified** appears. Pause and resume from **Transfers**. After a restart, resume interrupted transfers manually. Retry failed jobs after resolving the cause. A changed source needs a fresh preview.
5. Export the small archive receipt and keep it separately. It identifies a manifest and its expected checksum. Keep it private.

Backups use immutable parts up to 8 MiB locally and 4 MiB on Google Drive and a versioned JSON manifest. Each part is read back and verified with SHA-256. The manifest is published only after all selected files pass. An upload interrupted before verification can leave unused parts. These consume space. The application has no automatic garbage collection.

Local archives live under `.mlm-archive` in the chosen directory. Drive objects have generated names. Preserve the entire store. Renaming, deleting or combining parts by hand can make backups unusable. Checksums check integrity. Files are not encrypted by the application. Use a trusted account or encrypted volume.

## Google sign-in

Use a **Desktop app** OAuth client in your Google Cloud project with the Google Drive API enabled. Set up the consent screen and authorize the intended user. Download the desktop client JSON. In the desktop app, choose **Sign in with Google**, import that JSON or enter the client details, then **Continue in browser**. The app uses the system browser, a PKCE challenge and an ephemeral loopback callback. Only the `drive.file` scope is requested. Choose a folder accessible to this OAuth app.

The Windows account credential service or an unlocked Linux keyring protects the refresh grant. The encrypted record is stored separately in the catalog home's `credentials` directory. The app refuses plaintext credential storage. If no secure store is available, an explicit short-lived **Access token** can be used for the current process. For that mode reconnect after expiry or restart.

**Disconnect** forgets the saved grant on this computer without removing local records, Drive files or existing sharing permissions. To revoke the app's authorization completely, remove access in your Google Account. Never paste credentials into notes, project configuration or logs.

## Share a standalone Google report

Use a **private** Drive destination. In **Standalone Drive reports**, select the measurements above and choose whether to include briefs and notes. Review the complete HTML file before saving it in the root of My Drive. This creates one independent document. No checkpoint links or model files are included.

Choose **Share**, enter one recipient email address, and review the document and address again. Only **Grant read-only access** creates a reader permission on that file. The app requests no notification email. Copying a link does not grant access. Review current access or revoke a grant in Google Drive. The app displays the history of its own grants. It does not manage permissions added elsewhere.

## Restore or change computers

- **Restore** stages files next to a new destination and checks their contents before finalizing. Choose a new folder if a path already exists. Some filesystems need temporary extra space when hard links are unavailable. Paused downloads reuse verified blocks from the private staging folder. A canceled transfer can leave a `.mlm-restore-*` folder.
- On a second machine, create an empty project, connect the same archive and select **Import receipt**. Importing retrieves the catalog first. A **Catalog only** archive has a checked manifest. Downloaded weights are verified on restore. Import a new receipt to merge additional records from the same project. Resolve competing note revisions and run briefs in **Portable catalog**. Both versions remain in the history.
- **Map local files** searches an explicitly chosen directory for missing or archived checkpoints. Only uniquely matched file sizes and SHA-256 checksums can reconnect a path. If identical copies are reported, choose a narrower root. The search skips hidden directories, symlinks and directories deeper than 12 levels, with a limit of 100,000 entries.
- Automatic rules require a dry preview and explicit enablement. While the desktop is running, rules check the approved destination and runs once a minute. Review new runs before they can enter the rule. Budgets are conservative estimates, and quiet hours affect scheduling. Backup rules cannot remove files or grant access.

## Link machines and synchronize metadata

1. Connect a private archive. In **Metadata sync**, select **Link revisions**, keep the source project's ID and preview the outgoing records. Check the text, file names and scalar settings for sensitive information. Enabling the link approves future metadata changes as well.
2. On a second computer, open an empty project connected to the same archive. Select **Link revisions** and paste the first project's sync ID. Review and enable. A shared local archive must be accessible on both computers.
3. **Sync now** checks immediately. Automatic checks run once a minute while the application is open. **Pause** stops automatic exchange. Disconnected changes remain local until a successful check. Review concurrent notes, run briefs and project field edits under **Portable catalog**. Both versions remain in history. Remote removals are recorded for review and never trigger file deletion.

Synchronization uses append-only, checksummed revisions up to 64 MiB of metadata each. It exchanges new records, recorded values, selected project fields, notes and plot definitions. It does not synchronize live databases, credentials, queued commands, raw samples, protections or local storage paths. A sync ID locates revisions and grants no permission. Archive access is required. Download weights separately and review local environment requirements before launching.

## Review disk use and migrate

**Disk map** groups indexed references and distinguishes physical identities when known. Allocation can be unavailable on Windows or uncertain on deduplicated or sparse storage. WSL guest bytes do not predict Windows host recovery. Volume migration and storage rules never shut down WSL or compact a virtual disk.

**Migrate** copies selected complete, verified local checkpoints and their known checkpoint dependencies into a new directory. Review related scripts and the exact path mapping. Avoid active jobs and synchronized locations. The app compares the source and destination by hash before switching the catalog references in one transaction. A failure or cancellation leaves originals intact and can leave partial destination files. **Roll back** verifies original contents before switching back. Both copies remain available. Migrate each group once while its history retains an extra copy. External scripts, untracked dependencies and training commands are never rewritten.

**Cleanup preview** estimates potential savings after independent removal. Eligible groups must pass protection checks and have a verified backup. The best score uses the metric’s checkpoint aggregation and protects all tied winners. **Quarantine** rechecks other projects in this catalog, local identity, active work and archived contents before moving each original to a private sibling directory. It changes the original paths and releases **zero bytes**. Use **Undo** before reusing those paths. Never quarantine synchronized folders or files in use by external software. The app cannot detect all synchronization providers or external writers.

## Optional managed offload

**Disk map → Managed offload → Preview budget** shows the target, projected savings, restore traffic and any shortfall. Only specific copies produced by a verified migration or restore are eligible. Imported originals are never eligible for unattended removal. Local archives must be on another volume. Keep archive and working locations outside synchronization folders.

Review every path, select individual checkpoint groups and confirm automatic offload separately. Once enabled, the app checks the target each minute while running. **Apply approved rule** checks immediately. New files and replacements are outside the approved scope. If protections make the budget impossible, no automatic removal occurs. Stop the rule with **Disable**.

Before releasing an approved copy the app verifies an independent complete archive, checks dependencies, activity and shared references, and moves the copy into private staging. It rechecks content and ownership before removing that staging file. A failed check can leave a recoverable quarantine entry. **Restore** in the operation history downloads and verifies the checkpoint into a new folder. It requires archive access, local space and possibly network traffic. File-size projections are estimates, especially for sparse and shared files. Do not enable unattended offload for files used by untracked scripts or external jobs.
