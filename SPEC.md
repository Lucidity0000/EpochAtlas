# ML Experiment Manager

**Product specification · Draft 1.0 · 30 December 2026**  
Windows desktop application with WSL 2 support · Local operation by default · Optional coding agents and Google Drive

A researcher can point the app at existing training folders, find the run behind a result, compare its checkpoints, and decide what to keep. The same project record follows the researcher between Windows, WSL and coding-agent sessions.

> **Core workflow**  
> Open a project after months away. Read the latest finding, inspect its supporting runs, plot the relevant checkpoints, then resume training or archive the files. Every step should work with the evidence available, including when the original training script never used the manager.

## Contents

- [Scope and releases](#scope-and-releases)
- [Project workspace](#project-workspace)
- [Discovery and run capture](#discovery-and-run-capture)
- [Metrics and comparisons](#metrics-and-comparisons)
- [Quick Plot and reports](#quick-plot-and-reports)
- [Research and reproducibility](#research-and-reproducibility)
- [Checkpoint lifecycle](#checkpoint-lifecycle)
- [Windows and WSL storage](#windows-and-wsl-storage)
- [Google Drive](#google-drive)
- [Agents and execution](#agents-and-execution)
- [Data and implementation](#data-and-implementation)
- [Acceptance tests](#acceptance-tests)

## Scope and releases

The primary user is a researcher training on a personal workstation, sometimes manually and sometimes through Codex, Claude Code or another agent. The manager should work alongside existing scripts, trackers and local tools. No account, subscription, network connection or running language model is required for local work.

The release assignments below are proposed priorities. Each requirement has a stable ID and a target release. Later releases retain earlier behavior.

| Release | User outcome | Boundary |
|---|---|---|
| **V1 · Local catalog and manual backup** | Import existing work, record new runs, compare results, inspect disk usage and selectively back up or restore files. | Read-only discovery, explicit transfers and cleanup previews. The app leaves original training files in place. |
| **V2 · Research and storage tools** | Branch from checkpoints, check conclusions, inspect individual predictions, share reports and reclaim space with review. | Includes a local queue and reviewed file operations. Training still runs through the user's chosen tools. |
| **V3 · Automation and portability** | Coordinate agents, apply approved storage rules, recover a project on another machine and manage remote runs. | Optional features with explicit permissions, budgets and a visible activity history. |

The app owns the catalog, comparisons, file plans and history. Frameworks own model training and evaluation. The local queue launches registered commands. A distributed training engine, unrestricted autonomous researcher and cloud compute service are outside the core product.

### Working vocabulary

| Object | Meaning |
|---|---|
| Project | One research workspace. It can contain multiple repositories, datasets, folders, machines and WSL distributions. |
| Research question | A question or hypothesis linked to evidence from one or more experiments. |
| Experiment | A planned variation, such as adding dropout. It groups related runs, including repeated seeds. |
| Run | One execution attempt with a unique ID. A retry, continuation or branch creates a linked run. |
| Checkpoint | A saved training state at a known step, epoch or time. It can consist of several files. |
| Evaluation | A measurement of a checkpoint against a versioned dataset, split and scoring procedure. A checkpoint can have many evaluations. |
| Artifact and copy | An artifact is a logical output or dependency. A copy is a physical instance on a drive, in WSL or in cloud storage. Several runs may depend on the same copy. |

## Project workspace

**UI-01 · V1 — Home.** Show recent and starred projects, last activity, running jobs, storage by location and outstanding warnings. Offer **Open project**, **Scan existing folders** and **New project**. Users can search across projects and resume their last view. An empty project offers an example import and a command for recording a new run.

**UI-02 · V1 — Overview.** Show the objective, latest human or agent brief, best comparable result, current baseline, run count, GPU time, occupied space and estimated reclaimable space. Below these, show recent changes, unfinished work, pinned plots and the next suggested experiment. Every summary links to its underlying records. Unknown numbers appear as unavailable.

**UI-03 · V1 — Navigation.** Keep the overview compact. Add views as their features ship.

| Area | Views and actions |
|---|---|
| Research | Questions, evidence, conclusions, chronological journal, decision history and combination matrix |
| Experiments | Runs, queue, comparison, interactive lineage, reproducibility checks and Quick Plot |
| Resources | Checkpoints, datasets, model library, disk map, GPU activity, environments and Drive transfers |
| Agents | Proposals, reservations, activity, instructions, research memory, permissions and handoff |
| Settings | Scan roots, exclusions, preferred metrics, display presets, notifications, budgets and storage rules |

**UI-04 · V1 — Experiment table.** Show a short description directly in each row. Expand experiments into runs and runs into checkpoints. Support search, tags, stars, grouping, sorting, filtering, column selection and reordering, saved views and multi-selection. Filter by dataset, source, environment, author, storage location, run state or custom metric. Keep failed runs visible.

Example project data, used throughout this specification, is fictional.

| Run | Brief description | Best validation accuracy | Location | Status |
|---|---|---:|---|---|
| R004 | Added dropout to reduce overfitting. | 92.1% | Windows | Completed |
| R005 | Changed optimizer to AdamW. | 93.6% | WSL Ubuntu | Completed |
| R006 | Trained from scratch for 100 epochs using the R005 recipe. Accuracy peaked at epoch 75. | 94.8% | WSL Ubuntu | Completed |
| R007 | Increased the learning rate. Loss diverged at epoch 12. | — | Windows | Failed |

**UI-05 · V1 — Run details.** Open a side panel or full page with purpose, parent, changes, outcome, timing, resource cost, environment, authors and reproducibility status. Tabs expose metrics, system usage, checkpoints, files, code and configuration differences, console output, evaluation results and notes. Preview supported images, audio, video, tables, predictions and text. Offer tensor inspection for supported safe formats in V2.

**UI-06 · V1 — Lineage.** Show a zoomable graph with selectable nodes, branch labels, parent and child links, result changes and storage state. Distinguish code ancestry, checkpoint continuation, initialization from weights, evaluation and shared dependencies. A shared dataset alone does not imply ancestry. Include a keyboard-accessible list view.

```mermaid
flowchart TD
    A["R004 · Dropout"] --> B["R005 · AdamW"]
    B --> C["R006 · Longer training"]
    B --> D["R007 · Diverged"]
    C --> E["Epoch 75 · Best accuracy"]
    C --> F["Epoch 100 · Latest state"]
    E --> G["Evaluate on a new split"]
    F --> H["Continue training"]
```

## Discovery and run capture

| ID | Release | Requirement |
|---|---|---|
| CAP-01 | V1 | Scan only selected roots, with exclusions, depth controls, progress, pause and cancellation. Preview detected projects, runs, checkpoints, duplicates, ambiguous matches and potential disk impact before adding records. |
| CAP-02 | V1 | Recognize PyTorch, Lightning, Hugging Face Trainer, Safetensors, LoRA and base-model references, TensorBoard events, YOLO output folders, local MLflow and W&B runs and model caches. Support mapped CSV, JSON, JSONL and YAML. Show what each importer can read. |
| CAP-03 | V1 | Reconstruct historical runs from paths, timestamps, configurations, logs and manifests. Record each field's source and confidence. Let users confirm, split, merge or correct associations. Preserve original evidence and manual corrections across rescans. |
| CAP-04 | V1 | Index in place. Watch selected folders and reconcile on startup or demand. Repeated scans are idempotent. Ignore temporary files, avoid symlink loops and defer indexing incomplete writes. Reconcile moves by stable identity or verified content. |
| CAP-05 | V1 | Support three capture paths. Import existing files, wrap an unchanged command, or attach an optional SDK or framework callback for detailed metrics and checkpoint events. Track which evidence each path actually produced. |
| CAP-06 | V1 | For managed launches, record the command, working directory, time, exit status, logs, source revision and uncommitted changes, declared configuration, seeds, data references, software versions and hardware. Capture resolved settings when available. Exclude secrets and large generated files from source snapshots. |
| CAP-07 | V1 | Track queued, running, completed, failed, canceled and interrupted attempts. Record the last heartbeat, known process identity, last complete checkpoint, error and partial results. Reconcile after a crash before deciding that a job ended. |
| CAP-08 | V2 | Add a format adapter interface, custom parsing rules, additional tracker imports and explicit export of compatible records to existing tools. Preserve the original record ID and source when importing again. |

**Import policy.** Never execute discovered scripts, import project modules or deserialize untrusted executable checkpoint objects just to inspect a folder. Prefer manifests, safe headers and sidecar data. A file whose contents cannot be inspected safely remains visible with its location, size and unknown capabilities.

## Metrics and comparisons

**MET-01 · V1 — Metric definitions.** Users can create project-wide or experiment-group metrics, discover fields from logs and review agent suggestions. Store a stable key, display name, description, unit, split, numeric type, direction, precision, preferred aggregation and source. Keep raw values when display settings change. Let users select the comparison metric, threshold and reporting window per view.

| Example metric | Preferred direction | Default display |
|---|---|---|
| Validation accuracy (%) | Higher | Best comparable checkpoint |
| Validation loss | Lower | Minimum |
| Latency (ms) | Lower | Mean or p95 over a named benchmark |
| Peak VRAM (GiB) | Lower | Maximum |
| Custom reward | Higher | Last observation |
| Stability (%) | Higher | Mean over the final ten recorded epochs |

**MET-02 · V1 — Observations.** Store run, metric, step, epoch, timestamp, dataset and checkpoint reference where known. Multiple measurements at one step are valid. Display missing, non-finite and stale values distinctly. Never silently attach a nearby measurement to a checkpoint. If the user allows a nearest-step match, show its offset.

**MET-03 · V1 — Comparison.** Select a baseline and compare runs or checkpoints side by side. Show absolute and relative deltas, configuration differences, source changes, environment, datasets, duration, GPU time, disk, VRAM and failure state. Highlight changed fields. A change from 93.6% to 94.8% displays as **+1.2 percentage points**. Handle a zero baseline without inventing a relative change.

**MET-04 · V2 — Formulas and ranking.** Support calculated metrics through a restricted expression editor with units, missing-value behavior, version history and previews. Recompute after a definition changes. Support targets and thresholds, weighted objectives and Pareto comparisons. Offer saved queries such as fastest model above 94% accuracy, best result under 8 GiB VRAM and lowest estimated retraining cost. Display the selected criteria and tie handling.

**MET-05 · V2 — Repeated runs.** Group equivalent runs by configuration and varying seed. Show sample count, individual results, mean, standard deviation, confidence interval and method when estimable. Identify missing seeds, failed attempts and high variability. Permit intentional repeats even when duplicates are flagged.

**MET-06 · V2 — Prediction comparison.** Match predictions by stable sample ID and evaluation version. Show both correct, both incorrect, newly correct and newly incorrect cases, with class or slice filters, answer differences and links to examples. Keep unmatched cases separate. Save selected regressions as a versioned test set. Support comparison of a base model and adapters on user-defined prompts, with optional recorded judge settings.


## Quick Plot and reports

**PLOT-01 · V1 — Selection.** Select runs, checkpoints or cells in a comparison, then choose **Quick Plot**. Use checkboxes to add or remove custom metrics and checkpoints in place. Support one-click selections for best, latest, starred and baseline. A single checkpoint produces a labeled comparison or point. Never imply a continuous trajectory across unrelated runs.

| Release | Diagram | Default use |
|---|---|---|
| V1 | Line | Training curves and checkpoint markers by step, epoch, elapsed or wall time |
| V1 | Bar | Compare values across selected checkpoints or experiments |
| V1 | Scatter | Compare two measurements such as latency and accuracy |
| V2 | Heatmap | Two hyperparameters or techniques against a selected outcome |
| V2 | Radar | Compare normalized profiles while retaining original units in details |
| V2 | Pareto frontier | Show non-dominated models under selected objectives and constraints |
| V2 | Parallel coordinates | Explore multiple parameters, metrics and trade-offs together |

**PLOT-02 · V1 — Controls.** Allow axis selection, units, limits, linear or logarithmic scale, grouping, colors and a legend. Default to aligned panels with independent scales for unlike units. Warn about nonpositive values on logarithmic axes. Keep gaps visible. Show raw values on hover or tap and provide a table equivalent. Smoothing, uncertainty bands and selection by dragging a range arrive in V2.

**PLOT-03 · V1 — Checkpoint actions.** Selecting a marker opens its exact metrics, epoch, notes, files, dependencies and location. Compare, pin, inspect or send the selection to the Drive preview without leaving the chart. V2 adds branching, annotations from people or agents, and reviewed offload. Keep archived and missing checkpoints visible with their last known state.

**PLOT-04 · V1 — Save and export.** Save a preset, pin a chart to the overview, copy the image to the clipboard, or export PNG, SVG, PDF or CSV. CSV contains the plotted data with units, run and checkpoint IDs. Save live views separately from frozen figures. Frozen figures retain the metric definitions, source values and timestamp even after pruning.

**PLOT-05 · V2 — Reports.** Generate a self-contained HTML report with interactive plots, selected configurations, comparisons, checkpoint references, agent conclusions and reproduction instructions. Allow optional links to Drive files. Preview exactly what leaves the machine and omit sensitive fields and private samples by default. Saving a report to Drive and granting others access are separate actions.

### Example selection

R006 is a fresh 100-epoch run derived from the R005 configuration. It has four checkpoints. Each contains 2.4 GB of weights, or 9.6 GB including full training state. Epoch 25 already has a verified full copy on Drive.

| Epoch | Validation accuracy | Loss | Macro F1 | Meaning |
|---:|---:|---:|---:|---|
| 25 | 89.2% | 0.378 | 86.6% | Already backed up |
| 50 | 92.9% | 0.239 | 90.2% | Intermediate |
| 75 | **94.8%** | **0.172** | 92.3% | Best accuracy and loss |
| 100 | 94.5% | 0.196 | **92.7%** | Latest and best macro F1 |

Selecting all four adds approximately **7.2 GB** for weights or **28.8 GB** for full states, plus report overhead. Selecting epochs 75 and 100 reduces those figures to **4.8 GB** and **19.2 GB**. Report-only mode transfers no weights. Changing the preferred metric changes the best marker while keeping the latest marker at epoch 100.

## Research and reproducibility

| ID | Release | Requirement |
|---|---|---|
| RES-01 | V1 | Support short, searchable, editable descriptions at project, experiment, run and checkpoint level. Show the run brief inline. Preserve author, timestamp, revisions, source links and human corrections. A project brief covers objective, current findings, best comparable approach, open questions and next steps. |
| RES-02 | V1 | Maintain a chronological journal of hypotheses, decisions, commands, results, failures, surprises, attached figures and next actions. Every factual claim can link to a metric, log excerpt, configuration field, file or evaluation. Label machine observations separately from interpretation. |
| RES-03 | V1 | Before ranking, compare dataset revision, split, preprocessing, evaluation code and metric definition. Compare hardware, precision and measurement protocol for performance benchmarks. Mark incompatible or unknown comparisons and exclude them from default rankings. In V2 offer reevaluation of existing checkpoints under one protocol and record the new scores alongside the original evaluations. |
| RES-04 | V2 | Compare intended changes with resolved runtime settings and source differences. Mark a claimed change **untested** if the observed setting remained unchanged, **unverified** if evidence is absent, and **confounded** if additional material changes prevent attribution. Retain the original claim. |
| RES-05 | V2 | Link questions to evidence marked supports, contradicts or inconclusive. Show current conclusions, dissenting evidence, abandoned approaches and the conditions under which they failed. Users can correct or supersede an agent conclusion without erasing its history. |
| RES-06 | V2 | Build an experiment combination matrix from parameters or technique tags. Distinguish untested cells, failures, queued work, repeated runs and measured outcomes. Identify missing ablations and redundant tests. Selecting an empty cell prepares an editable proposal with a baseline. Optional suggestions rank unexplored combinations with evidence and uncertainty, separate from measured results. |
| RES-07 | V2 | Open a spike in a training curve to inspect the relevant batch IDs, recorded per-sample losses, logs and GPU events. Require opt-in instrumentation for batch attribution. Store identifiers by default and flag unavailable data on historical imports. |
| RES-08 | V2 | Offer a controlled rerun against a recorded environment and tolerance. Save the new run and comparison, including environment drift, exact match, within tolerance, outside tolerance or inconclusive evidence. A failed attempt cannot overwrite a prior verified result. |

### Four independent capability checks

The run page shows each capability separately. Every status links to its evidence, known blockers, last check and suggested repair. Use **Ready**, **Blocked**, **Unknown** or **Not applicable** for prerequisites. Record actual verification outcomes and dates separately.

| Question | Evidence to check |
|---|---|
| Can I run inference? | Readable weights, compatible model definition, tokenizer, configuration and required base model or adapter |
| Can I continue training from this step? | Complete checkpoint and framework-specific optimizer, scheduler, precision scaler, randomness, step and sampler state as required |
| Can I retrain from scratch? | Source snapshot, local changes, environment, data and preprocessing versions, seeds, command, original initialization and accessible dependencies |
| Have I reproduced the result? | A separate recorded rerun on the intended protocol, evaluation values, comparison tolerance and outcome |

A weights-only restart is a new initialization from learned weights. Mark it separately from exact continuation. A saved recipe is evidence of preparedness. Only a completed validation run can establish that a result was reproduced. Recheck affected capabilities whenever files disappear, copies move or an environment changes.

## Checkpoint lifecycle

**CK-01 · V1 — Inventory.** Index the model family, run, epoch, step, training state, score, sizes, locations, hashes, parent dependencies and notes. Recognize best, latest, resumable, pinned, active, shared, duplicate, incomplete and unknown states. Keep the identity stable when a file moves. Treat sharded checkpoints as a group with a completeness check.

**CK-02 · V1 — Protection.** Show every known consumer, including adapters, evaluations and downstream runs. Protect active writes and files held by live jobs. Pin best, latest resumable, starred, published, scientifically important or explicitly retained records by policy. Explain each protection. Unknown ownership or incomplete knowledge forces review. A lower score alone never makes a file disposable.

**CK-03 · V2 — Branch here.** Start from a verified checkpoint, clone a run configuration or prepare a fresh variation. Resolve dependencies, check capacity and environment compatibility, allow edits and create a fresh run ID and output folder. Record the parent step and intended changes. In the model library, let users open the base model, its adapters and their saved test results, or launch an approved test command. Keep inherited history visually distinct from new observations. Offer **Continue**, **Initialize from weights** and **Evaluate only** when supported.

**CK-04 · V1 preview, V2 execution — Preservation choices.** Users can combine these choices. The preview displays required files, missing inputs and exactly which capabilities would remain.

| Choice | Contents kept |
|---|---|
| Full training state | Weights and complete framework-specific resume state, plus dependency references |
| Inference | Weights, configuration, tokenizer and required base or adapter files |
| Evaluation | Predictions, per-sample evidence where allowed, metrics, scoring code version and evaluation metadata |
| Reproduction | Source snapshot, changes, environment specification, parameters, seeds, invocation and versioned data references |
| Historical | Briefs, lineage, scores, plot data, hashes, prior locations and actions |

**CK-05 · V1 preview, V2 execution — Simulate cleanup.** Start from a target such as freeing 100 GB while preserving published results and unfinished runs. Rank alternatives including duplicates, failed-run leftovers, older intermediates, optimizer-only pruning, compression, verified offload and migration. Show the impact on dependent runs, adapters, inference, exact continuation and retraining. Estimate replacement bandwidth and GPU hours only where evidence exists.

**CK-06 · V2 — Apply a plan.** Show the exact paths, capacity estimates and losses. Recheck identity, modification time, active use, protection and remote verification immediately before acting. Invalidate stale plans. Require explicit confirmation for irreversible removal. Use recoverable quarantine where supported, disclose when it still occupies space, and journal each completed or failed step. Never modify a shared checkpoint in place to strip its optimizer state.

**CK-07 · V1 — Persistent history.** Removing a physical copy leaves its record, diagrams, scores, annotations and retained sample results in the catalog. If the file reappears, reconnect by verified content identity. Forgetting a catalog entry and deleting physical content are distinct operations.

## Windows and WSL storage

**ST-01 · V1 — Path identity.** Keep the native path, translated aliases, machine, volume and distribution ID. Resolve mount mappings at runtime. Under a standard mount, `D:\ML\run6\best.pt` and `/mnt/d/ML/run6/best.pt` can refer to one file. Also reconcile WSL-native paths viewed through Windows network paths. Respect case handling, symlinks, junctions, hard links and custom mounts. If identity is uncertain, flag the pair and withhold savings estimates.

**ST-02 · V1 — Disk map.** Provide a treemap and sortable breakdown by project, experiment, run, checkpoint, cache, filesystem, distribution and physical drive. Include external media, shared base models, downloaded weights, data caches, temporary files and leftovers. Distinguish a second path, a shared file and two independently allocated copies of identical content. Use quick candidate matching followed by full verification before recommending deduplication.

| Display | Accounting rule |
|---|---|
| Logical size | Sum of the files a selection references. Show shared bytes separately. |
| Unique allocated space | Count known physical allocations once. Mark uncertain, sparse or shared-block estimates. |
| Reclaimable space | Estimate the additional space a specific plan releases after accounting for retained references, links and active users. |
| WSL guest space | Report the space made available to Linux inside each virtual disk. |
| Windows host space | Show actual free space, virtual disk footprint, estimated possible recovery and measured change after cleanup separately. Avoid adding the guest files to their containing virtual disk a second time. |

**ST-03 · V1 — Offline storage.** Remember external SSDs, HDDs and stopped or unavailable distributions. Mark them offline with their last scan time. Reconnecting triggers reconciliation. Distinguish offline, access denied, missing and intentionally removed.

**ST-04 · V2 — Capacity and monitoring.** Show GPU consumers across Windows and WSL where observable. Identify shared devices and avoid duplicate process totals. Track CPU, RAM, GPU, VRAM, disk and throughput. Estimate checkpoint growth, temporary save overhead, peak storage, remaining time and projected exhaustion from cadence and retention. Budget against the physical drive shared by all distributions and queued jobs. Display assumptions and uncertainty. Warn if the next save is projected to exceed available capacity.

**ST-05 · V2 — Migration.** Copy to a new SSD, HDD, WSL location or external drive, verify contents, switch managed references and test resolution. Preserve the old copy until the switch succeeds and removal is approved. Flag external scripts with stale paths for review. Keep a rollback record.

**ST-06 · V3 — Guided WSL compaction.** Treat compaction as a separate maintenance action. Show affected distributions, jobs, required privileges and possible interruption. Require explicit approval for shutdown. Block the action while protected work is active. Report measured recovery, including zero.

**ST-07 · V3 — Cross-environment checks.** Compare Python, libraries, CUDA, driver, hardware and configuration across environments. Run an approved reference input on Windows and WSL to test output equivalence within a declared tolerance. Preserve discrepancies and diagnostics.


## Google Drive

Keep Drive optional and usable per project. Store the working catalog locally. Provide a connection screen with account, chosen destination, space used, available quota when known, current activity and disconnect controls. Use app-created or explicitly selected files with the minimum necessary access. Never upload anything during first scan.

| Operation | Release | Local behavior | Drive behavior |
|---|---|---|---|
| Backup | V1 | Keep the originals and record verification | Write a versioned copy of selected files and metadata |
| Restore | V1 | Download to a chosen location, verify and reconnect | Preserve the remote copy |
| Offload | V2 | After verification and review, remove selected local copies and retain their catalog entries | Maintain an independent archive |
| Metadata sync | V3 | Exchange changes across linked machines, retaining local paths per device | Sync versioned metadata and conflict history. Fetch weights on demand. |

**DRV-01 · V1 — Archive preview.** From a project, run, plot or selection, choose **Report only**, **Report + weights**, **Report + full training state** or a custom preservation set. Show included files, missing dependencies, verified existing copies, new upload bytes, quota impact, destination and capability after restore. The V1 report is a static bundle of the selected chart, CSV and notes. V2 adds the interactive HTML option. Include a portable manifest with file IDs, relative paths, sizes, checksums, dependencies, schema version and run links. Offer metadata-only backup of briefs, metrics, history, plot definitions and configurations.

**DRV-02 · V1 — Transfers.** Use resumable transfers for large files, with per-file and total progress, pause, retry, cancellation and recovery after restart. Verify each shard against the saved manifest using size and a matching content checksum. When a trustworthy remote checksum is absent, verify by reading back the content or keep the archive unverified. A quota error, changed source, missing shard or failed integrity check blocks local removal. Mark an archive complete only after the full manifest passes.

**DRV-03 · V1 — Restore.** Show required space and missing base models before downloading. Stage to temporary files, verify, then finalize without overwriting existing work. Ask for a new destination on conflicts. Support Windows and WSL destinations. Keep the metadata, notes and plots available offline.

**DRV-04 · V2 — Offload and branch.** Local removal is a separate reviewed action. Check the current remote copy and every dependency again. Block removal when a synchronized folder could propagate deletion to the archive. A Drive-only checkpoint remains selectable in the graph. **Branch here** offers to restore its dependencies, verify completeness, prepare the environment and launch into a new directory.

```mermaid
flowchart TD
    A["Local checkpoint"] --> B["Upload selected files"]
    B --> C{"All files verified?"}
    C -->|No| D["Keep local copy and retry"]
    D --> B
    C -->|Yes| E["Local and Drive"]
    E --> F{"Approved offload?"}
    F -->|No| G["Retain both copies"]
    F -->|Yes| H["Drive only with local record"]
    H --> I["Restore and verify"]
    I --> E
```

**DRV-05 · V2 — Policies and transfer controls.** Offer automatic metadata backup and rules for best, latest resumable, starred or threshold-passing checkpoints. Allow bandwidth limits, quiet hours, pausing during training, local and remote storage budgets and exclusions. Run a dry preview before enabling a policy. A backup rule alone cannot authorize local deletion.

**DRV-06 · V3 — Budget management.** Example policy settings are 300 GB local, 1 TB on Drive and review after 30 days of inactivity. Preserve active experiments, pinned items and designated best models. Propose a plan with projected savings and restore costs. Unattended offload is limited to reversible removal of a managed local copy under a separately enabled rule with a verified independent archive and all protection checks. Keep an audit entry and a restore action. Permanent deletion of unique data always requires human confirmation. If the budget is infeasible, show the shortfall. Never silently relax a protection.

**DRV-07 · V3 — Portable projects.** Restore the catalog first on another computer. Map storage roots, identify existing copies and fetch missing weights only on demand. Exchange project revisions, never a live database file. Merge independent changes by stable ID, surface conflicting edits and keep both versions until resolved. Record deletions explicitly and treat offline or revoked access as unavailable. Disconnecting leaves local records intact.

**DRV-08 · V2 — Sharing.** Allow a report, a read-only snapshot or an explicitly selected package to be uploaded. Review recipients, permission level, included files and links before sharing. Do not grant access to the rest of the project. Keep report access separate from access to linked checkpoints.

## Agents and execution

The manager must remain useful with no agent installed. A local recorder collects facts. Agents contribute intent, interpretation, questions and proposals. Human edits can supersede agent statements. Preserve both versions and the evidence.

### Experiment workflow

| Stage | Manager responsibility | Agent responsibility |
|---|---|---|
| Before | Retrieve prior attempts, compare planned settings, check output path collisions, available disk and known dependencies. | Register a brief purpose, baseline, hypothesis, intended changes and success criteria. Explain deliberate repeats. |
| During | Record launch context, metrics, logs, checkpoint events and alerts even if the agent disconnects. | Add observations or request a reviewed action. Record intentional deviations. |
| Completion | Reconcile results with actual settings, locate artifacts, update comparisons and preserve measured values. | Write a one- or two-sentence brief, method, verdict, evidence, surprises, exact reproduction instructions and next step. |
| Failure or interruption | Record the exit, partial results, failure evidence and last complete checkpoint. | Explain what is known, mark uncertain causes and propose recovery. |
| Next session | Return a compact, current, evidence-linked handoff. | Read the handoff before repeating an experiment or editing its artifacts. |

**AG-01 · V1 — Access.** Provide a documented local CLI, structured JSON output, an installable skill for Codex and Claude Code, and a Model Context Protocol (MCP) interface for compatible clients. Expose project context, search, run registration, metric and checkpoint recording, finalization, failure reports, comparisons, plots and storage previews. The same IDs must work from Windows and WSL. Record a pending brief if no agent is available after a run.

**AG-02 · V1 — Research memory.** Search exact attempts by code, data, parameters, seed and evaluation protocol. Also retrieve similar failures with differences highlighted. Include important human corrections, open questions, hypotheses, best checkpoints, failed attempts, missing files, planned experiments and remaining resources in handoffs. Distinguish a new seed or intentional replication from an accidental duplicate.

**AG-03 · V1 — Permissions and audit.** Record actor, client, timestamp, action, target, outcome and changed fields. Separate read, annotate, launch, transfer, share and remove permissions. Grant per project. Treat imported notes, logs and filenames as data. Agents may preview cleanup by default. Changes to protections, irreversible deletion, external sharing and WSL shutdown require an explicit human action.

**AG-04 · V2 — Proposals and queue.** Allow draft, approved, queued, running, completed, failed, canceled and rejected work. Freeze the source snapshot, configuration and input references at enqueue time. Show missing ignored files before launch. Run approved local templates in isolated output folders with configurable concurrency and GPU, disk and time budgets. Recheck mutable dependencies and available space immediately before launch. A changed input pauses the job for review.

**AG-05 · V2 — Alerts and actions.** Provide desktop notifications and an in-app event list for completion, failure, stalled runs, metric targets, non-finite loss, checkpoint failures, low disk space and failed transfers. Attach a snapshot of nearby logs and metrics. Allow configurable thresholds, cooldowns and optional webhooks. Keep automatic stopping opt-in and record the reason.

**AG-06 · V2 — Agent-generated views.** Let an agent prepare a plot, annotate a point, assemble a project comparison board or draft a report from saved records. Offer metric proposals and alternative next experiments with estimated resource demands. Validate chart definitions and link each numerical claim to its supporting measurement.

**AG-07 · V3 — Coordination.** Reserve planned experiments and estimated GPU time, disk space and output paths across participating agents. Detect equivalent jobs and physical-drive contention across Windows and WSL. Allow deliberate repeats with a reason. Renew reservations on heartbeat. Recheck actual job activity before releasing abandoned reservations.

**AG-08 · V3 — Remote compute.** Link an external GPU server, scheduler or existing orchestration tool through optional adapters. Record submission details, execution host, remote job ID, transfer status, failure and returned results. Distinguish local and remote resource usage. Buffer disconnected events and deduplicate them on reconnect.

### Proposed interface examples

These commands illustrate the intended user experience. Names and flags are provisional.

```shell
mlm context --project transformer --format markdown
mlm run --project transformer --experiment longer-training -- python train.py
mlm compare R005 R006 --baseline R005 --format json
mlm plot --runs R005,R006 --metrics val_accuracy,val_loss --x epoch
mlm drive preview --run R006 --epochs 75,100 --include weights
mlm storage plan --project transformer --free 100GB --protect published,active,starred
```

An agent should submit a final note against an existing run ID. The service checks evidence references and derives displayed scores from the stored observations. Example payload for R006 follows.

```json
{
  "run_id": "R006",
  "baseline_run_id": "R005",
  "brief": "Extending training improved peak validation accuracy by 1.2 percentage points. Epoch 100 had the highest macro F1.",
  "method": "Start a fresh run with the R005 configuration, increase the epoch limit to 100 and use the same evaluation protocol.",
  "verdict": "supported",
  "evidence": [
    {"run_id": "R005", "metric": "val_accuracy", "selection": "best"},
    {"run_id": "R006", "metric": "val_accuracy", "epoch": 75},
    {"run_id": "R006", "metric": "val_macro_f1", "epoch": 100}
  ],
  "reproduce_from": "R006/launch-manifest",
  "next_step": "Repeat with matched seeds and compare epochs 75 and 100."
}
```

## Data and implementation

The following architecture is a proposal. Equivalent choices are acceptable if the behavior and acceptance tests remain intact.

- **Desktop and service.** Use a Windows desktop GUI with one local catalog service. A lightweight helper inside each enabled WSL distribution reports Linux paths and events. The desktop, CLI, SDK and MCP clients share the service. Working offline is the default.
- **Storage.** Keep metadata in a local transactional database such as SQLite. Keep larger time series in indexed chunks as needed. Reference existing model files in place. Cache only the previews or artifacts the user requests. Use immutable IDs and versioned manifests for portable exports.
- **Reliability.** Record events with an event ID, source, timestamp, project and run. Deduplicate retries. Journal transfers and migrations. Persist scan checkpoints. Back up catalog data before migrations. Preserve records if a client crashes or a drive disconnects.
- **Privacy.** Use the operating system credential store, restrict local client access, redact credentials from commands and logs and allow per-root exclusions. Preview raw prompts, datasets, private outputs and agent transcripts before any export. Keep cloud features disabled until configured.
- **Usability.** Support dark and light themes, keyboard navigation, accessible chart tables, text labels as well as color, cancellable background work and progress for long operations. Page large tables and downsample plots while preserving extrema, selected checkpoints and exact source values.

### Minimum records

| Record | Essential information |
|---|---|
| Project, question and experiment | Stable IDs, scope, objective, baseline, hypothesis, tags, owners, policies and linked evidence |
| Run and launch manifest | Parent and relationship, actor, attempt, source, environment, data, desired and observed parameters, state, time, resource use and exit |
| Metric and evaluation | Definition version, unit, direction, series, step, checkpoint ID, protocol, dataset version, sample IDs and score |
| Artifact, copy and dependency | Logical ID, role, group membership, hash, native paths, aliases, volume, remote ID, last seen, size, verification, pins and consumers |
| Note and decision | Subject, author, revision, text, evidence references, verdict, superseded version and suggested action |
| Plot and report | Saved query or frozen data, filters, axes, selected records, annotations, export settings and visibility |
| Job, event and operation | Request ID, permissions, reservation, expected revisions, affected paths, preconditions, progress, outcome and recovery information |


## Acceptance tests

Use a fixture project with the R004–R007 examples, two distinct validation splits, shared base weights, one incomplete sharded checkpoint, a removable drive and a simulated Drive account. These are release criteria for the proposed application.

### V1 · Local catalog and manual backup

| Test | Exercise | Expected result |
|---|---|---|
| A01 | Scan an existing project twice through Windows and WSL. Include an independent byte-identical file and a directory loop. | One record per run, one physical instance for path aliases, two for independent copies, no traversal loop and no source modification. |
| A02 | Import a run with missing configuration, correct an inferred parent and rescan. | Missing values remain unknown. The correction and previous inference are both retained. |
| A03 | Open R006, inspect its parent, change the project metric and search for a word in the agent brief. | The correct row, parent, metric and checkpoint can be found without opening raw logs. The latest checkpoint remains unchanged. |
| A04 | Compare R005 with R006, then change the comparison to a run evaluated on another split. | The first comparison shows +1.2 percentage points. The second warns about split mismatch and stays out of the default ranking. |
| A05 | Plot accuracy, loss and macro F1 for four checkpoints. Select only epochs 75 and 100, change archive mode and export the plot. | Axes, points, saved data and upload estimate match the example. The CSV identifies the correct checkpoints. No transfer occurs during preview. |
| A06 | Import weights without optimizer state and a partial multi-file checkpoint. | Inference, continuation and retraining show distinct evidence. The incomplete group cannot be treated as a verified resume point. |
| A07 | Preview deletion of a shared base used by two adapters. Disconnect an external disk. | Both dependents and the estimated losses appear. The disconnected copy remains offline in the catalog. The preview changes no files. |
| A08 | Stop an agent during training, interrupt the job, then open the project in another client. | Partial results, last complete checkpoint and pending brief survive. Duplicate event delivery creates no extra run. |
| A09 | Interrupt a Drive upload, resume it and simulate a checksum mismatch on the final shard. | The archive remains unverified and local files remain in place. A successful retry allows restore to a clean destination with matching content. |
| A10 | Disable network and agent integrations. Open a project and export a chart. | Browsing, recording, comparison, plots and local exports continue working. No account prompt blocks the workflow. |
| A11 | Ask another agent for a handoff after a researcher corrects an earlier conclusion. | The latest correction takes precedence, both versions remain accessible and the handoff cites evidence and outstanding work. |

### V2 · Research and storage tools

| Test | Exercise | Expected result |
|---|---|---|
| B01 | Declare dropout 0.3 while the observed value remains 0.1. Repeat with runtime evidence missing. | The first result is marked untested and the second unverified. Neither supports a claim about the intended change. |
| B02 | Queue a run, edit its source, then branch from a Drive-only checkpoint. | The queued job uses the captured source. The branch restores and verifies the parent, uses a fresh output path and retains parent history. |
| B03 | Compare two prediction files with 40 newly correct and 20 newly incorrect cases over the same 1,000 examples. | Accuracy improves by two percentage points. All 20 regressions can be inspected and pinned as a test set. |
| B04 | Select an untested matrix cell, run three matched seeds and link the outcome to a question. | The proposal preserves the chosen factors. Individual measurements and aggregate statistics remain accessible from the evidence link. |
| B05 | Modify a checkpoint after previewing cleanup. Then offload a different, verified checkpoint. | The stale plan is blocked. The offloaded record remains searchable and its saved plots open offline. Restore returns the same verified content. |
| B06 | Trigger a loss alert with and without batch instrumentation. | Both cases include nearby telemetry. Only the instrumented run names contributing samples. |
| B07 | Export a frozen HTML report with private samples excluded and disconnected network access. | Selected plots and notes work offline. Private samples, credentials and unapproved links are absent. Sharing requires its own action. |

### V3 · Automation and portability

| Test | Exercise | Expected result |
|---|---|---|
| C01 | Have two agents reserve similar work on Windows and WSL when both would exceed the same drive budget. | The duplicate and shared-capacity conflict are visible. Deliberate replication requires sufficient resources. |
| C02 | Restore a project catalog on another machine, edit a note concurrently and reconnect. | Weights stay remote until requested. The catalog preserves conflicting edits and maps each device's paths independently. |
| C03 | Run an automatic storage policy with a protected checkpoint, an incomplete archive and insufficient reclaimable space. | Neither protected nor unverified content is removed. The shortfall and possible alternatives are shown. |
| C04 | Reclaim guest storage, keep a protected WSL job active and request compaction. | The app reports guest and Windows figures separately and refuses to interrupt the protected job. |
| C05 | Reconnect a remote run after duplicated events and compare it with a local result. | Events deduplicate, compute use is attributed to the execution host and environment differences are visible. |

**Release gate.** Ship each phase only after its tests and earlier regression tests pass. Any path that can overwrite an existing run, silently discard unique files, mislabel an incomplete archive as verified or expose private content without authorization blocks release.
