# Storage and recovery

## Make a verified backup

1. Open **Drive backups**. Select a run or individual checkpoints. A preview does not write files. The sample project uses fictional model files. Select **Report only** to try a real backup of its measurements.
2. Choose **Local folder** on an independent volume, or connect **Google Drive**. For Google, supply a short-lived OAuth access token with the `https://www.googleapis.com/auth/drive.file` scope and a writable folder ID accessible to that OAuth app. Use `root` for the account root. The token stays in process memory. Reconnect after expiry or restart. This build has no built-in Google sign-in flow.
3. Review the exact paths and report. Reports include observations, a static SVG and CSV, briefs, notes and evidence. Metadata mode adds settings such as training configuration and plot definitions. Automatic redaction is best effort. Inspect notes and filenames for private information. Selected model files, custom logs and configurations transfer byte for byte.
4. Start the backup. Keep the application open until **Verified** appears. Pause and resume from **Transfers**. After a restart, resume interrupted transfers manually. Retry failed jobs after resolving the cause. A changed source needs a fresh preview.
5. Export the small archive receipt and keep it separately. It identifies a manifest and its expected checksum. Keep it private.

Backups use immutable 8 MiB parts and a versioned JSON manifest. Each part is read back and verified with SHA-256. The manifest is published only after all selected files pass. An upload interrupted before verification can leave unused parts. These consume space. The application has no automatic garbage collection.

Local archives live under `.mlm-archive` in the chosen directory. Drive objects have generated names. Preserve the entire store. Renaming, deleting or combining parts by hand can make backups unusable. Checksums check integrity. Files are not encrypted by the application. Use a trusted account or encrypted volume.

## Share a standalone Google report

Use a **private** Drive destination. In **Standalone Drive reports**, select the measurements above and choose whether to include briefs and notes. Review the complete HTML file before saving it in the root of My Drive. This creates one independent document. No checkpoint links or model files are included.

Choose **Share**, enter one recipient email address, and review the document and address again. Only **Grant read-only access** creates a reader permission on that file. The app requests no notification email. Copying a link does not grant access. Review current access or revoke a grant in Google Drive. The app displays the history of its own grants. It does not manage permissions added elsewhere.

## Restore or change computers

- **Restore** stages files next to a new destination and checks their contents before finalizing. Choose a new folder if a path already exists. Some filesystems need temporary extra space when hard links are unavailable. Paused downloads reuse verified blocks from the private staging folder. A canceled transfer can leave a `.mlm-restore-*` folder.
- On a second machine, create an empty project, connect the same archive and select **Import receipt**. Importing retrieves the catalog first. A **Catalog only** archive has a checked manifest. Downloaded weights are verified on restore. Import a new receipt to merge additional records from the same project. Resolve competing note revisions and run briefs in **Portable catalog**. Both versions remain in the history.
- Portable revisions use explicit snapshots. They do not synchronize live databases, local permissions, credentials, queued commands, removals or device paths. Re-register local roots and review environment requirements on the new machine. Changing a file on one device does not propagate a deletion to another.
- Automatic rules require a dry preview and explicit enablement. While the desktop is running, rules check the approved destination and runs once a minute. Review new runs before they can enter the rule. Budgets are conservative estimates, and quiet hours affect scheduling. Rules cannot remove files or grant access.

## Review disk use and migrate

**Disk map** groups indexed references and distinguishes physical identities when known. Allocation can be unavailable on Windows or uncertain on deduplicated or sparse storage. WSL guest bytes do not predict Windows host recovery. The app never shuts down WSL or compacts a virtual disk.

**Migrate** copies selected complete, verified local checkpoints and their known checkpoint dependencies into a new directory. Review related scripts and the exact path mapping. Avoid active jobs and synchronized locations. The app compares the source and destination by hash before switching the catalog references in one transaction. A failure or cancellation leaves originals intact and can leave partial destination files. **Roll back** verifies original contents before switching back. Both copies remain available. Migrate each group once while its history retains an extra copy. External scripts, untracked dependencies and training commands are never rewritten.

**Cleanup preview** estimates potential savings after independent removal. Eligible groups must pass protection checks and have a verified backup. **Quarantine** moves originals to private sibling directories after rechecking local identity, active work and archived contents. It changes the original paths and releases **zero bytes**. Use **Undo** before reusing those paths. Never quarantine synchronized folders or files in use by external software. The app cannot detect all synchronization providers or external writers. Permanent deletion and unattended offload are disabled.
