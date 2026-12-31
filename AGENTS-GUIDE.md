# Working with the local catalog

The desktop, MCP server, CLI and Python recorder share the local SQLite catalog. No cloud account or agent is required. Every invocation uses the current OS account. Local permissions separate cooperating clients. They do not isolate a hostile program already running as that OS user. Never give untrusted agents full shell or configuration access.

## First steps

Use `mlm.cmd` from the extracted Windows folder or `./mlm` from the Linux folder. The examples below assume the launcher is on your PATH. In a source checkout use `node cli.mjs` in place of `mlm` with Node 24 or newer. The default catalog is `~/.mlm`. Set `MLM_HOME` to the same absolute local directory for all clients if you move it. Do not put the live catalog on a network share or a synchronized drive.

```shell
mlm --help
mlm list --human
mlm context --project transformer --format markdown
mlm search dropout --project transformer
mlm compare R005 R006 --baseline R005 --format json
mlm compare --checkpoints R006-E75,R006-E100 --baseline R006-E75 --metric val_macro_f1
mlm plot --runs R005,R006 --metrics val_accuracy,val_loss --x epoch --format csv
mlm drive preview --run R006 --epochs 75,100 --include weights
mlm storage plan --project transformer --free 100GB --protect published,active,starred
```

The fictional example project uses ID `transformer`. Add `--project ID` to address your own workspace. Run `mlm list --human` to find its ID. The default output is JSON. Plot output contains underlying rows with checkpoint IDs and units. Use the desktop to style a figure or export an image.

`mlm search` includes a `matches` section for project metadata, runs, checkpoints, files, journal entries, saved figures and metrics. Search stays inside the selected project. Add `--kind Checkpoint` or `--kind File` to narrow the typed matches. The desktop's cross-project search is reserved for the researcher. Private journal revisions stay out of agent handoffs and search. A private correction keeps an earlier public finding in history.

Agent responses omit raw command lines, console logs and log excerpts. Recognizable credential, prompt and sample fields are redacted, including historical corrections. Use the desktop for local inspection. An agent with annotation access and no read access gets a write acknowledgment with available identifiers and status. Keep sensitive data out of free text, IDs and filenames, which can still be visible.

The CLI uses project agent permissions by default. The researcher may supply `--human` for a trusted local operation. An agent should never use it. The flag is an explicit declaration by a trusted caller. It is not an authentication mechanism. Only an authorized human may start a queued job. Configure agent read and annotation access from the desktop before sending observations. A launch request from an agent with launch permission creates a proposal for human review.

## Record new work

For unchanged commands, use your normal terminal with your environment activated. Use a specific source folder and pass arguments after the double dash.

```shell
mlm run --human --project ID --experiment longer-training -- python train.py
mlm run --human --project ID --cwd /home/me/research --experiment seed-check --seed 4 -- python train.py --out {output}
```

The wrapper waits for completion and returns a run record with the exit status. To follow live progress open that run in the desktop. The wrapper also records unsuccessful attempts. Give the script a fresh destination via `{output}` or set it to use the `MLM_OUTPUT` environment variable. A managed command can still write to other locations under your account. Review commands before launching them.

For a background command, use `--detach` on `run` or `queue start`. Use the returned run ID to follow its progress from another client using the same catalog.

```shell
mlm run --human --detach --project ID --experiment longer-training -- python train.py
mlm run status --human --project ID --run RUN_ID
mlm run cancel --human --project ID --run RUN_ID
```

An independent local recorder owns the command's log streams, heartbeat and exit status. Closing the UI or losing the CLI after launch leaves the recorder running. Ctrl+C in an attached CLI requests an interruption. A cancellation request is handled by the recorder on its next check. Check the final status, especially if the command creates its own workers or ignores termination. Keep the computer awake and the user session active. A forced shutdown, session teardown or lost recorder can interrupt capture. Reopen the catalog to reconcile process identities before starting replacement work. Finish managed commands before updating the application.

Use `mlm scan --human /path/to/training --project ID` to inspect a selected root without indexing it. After reviewing the result use `mlm scan import --human --id SCAN_ID --runs RUN_ID --project ID`. An import in a new process reads the directory again and checks the requested run IDs. Use the desktop for interactive corrections and exclusions.

The optional [Python recorder](sdk/README.md) adds metrics, checkpoints, observed configuration, batch attribution, remote job metadata and offline event replay. It needs only the Python standard library. A standalone recorder finalizes its own run. Let the wrapper finalize a managed command.

## Structured calls

Use `mlm call ACTION - --project ID` with a JSON object on standard input for any supported action. This avoids shell quoting differences. The inline examples use Bash single quotes.

```shell
mlm call run.register '{"experiment":"repeat","seed":42,"eventId":"trial-42"}' --project ID
mlm call run.metric '{"run":"RUN_ID","epoch":25,"values":{"val_accuracy":89.2},"eventId":"trial-42-point-25"}' --project ID
mlm call run.checkpoint '{"run":"RUN_ID","epoch":25,"path":"/absolute/path/model.pt"}' --project ID
mlm call run.finalize '{"run":"RUN_ID","brief":"Completed the repeat."}' --project ID
mlm call note '{"run_id":"RUN_ID","brief":"Inspect the validation score at epoch 25.","evidence":[{"run_id":"RUN_ID","metric":"val_accuracy","epoch":25}]}' --project ID
```

Use the ID returned by registration in subsequent calls. Supply a unique `eventId` for each event and reuse it only if resending that event. Never send credentials or raw private samples. Keep factual evidence separate from interpretations. Call `run.fail` with `run` and `error` on failure, or `run.heartbeat` with observed parameters and telemetry during execution. The manager derives cited scores from recorded measurements.

| Action | Useful arguments |
|---|---|
| `context`, `search` | query, config, dataset, seed, revision, evaluation |
| `compare`, `plot`, `plot.save` | runs, metrics, baseline, metric, checkpoints, x, freeze |
| `run.register`, `run.status` | experiment, seed, config, host, remoteId or run |
| `run.metric`, `run.checkpoint` | run, step, epoch, values, checkpoint, files |
| `run.heartbeat`, `run.finalize`, `run.fail` | run, observed, telemetry, gpuHours, brief, error |
| `note` | run_id, brief, method, verdict, evidence, supersedes, next_step |
| `queue.propose` | experiment, config, seed, cwd, command as an array |
| `queue.preview`, `queue.reserve`, `queue.release` | experiment, config, seed, output, bytes, gpuHours, repeatReason or id |
| `storage.plan`, `drive.preview` | run, checkpoints, epochs, include, free, protect |
| `queue.enqueue`, `queue.approve`, `queue.start`, `queue.cancel` | Trusted human only. Send a command, working directory and inputs to enqueue. Use id to start or cancel. |

## Agent setup

Install the project skill with `mlm skill install --human --tool both` or choose `codex` or `claude`. The CLI copies the included SKILL.md to the `epochatlas` directory under `~/.agents/skills` and/or `~/.claude/skills`. Existing files are preserved. Reopen the client to discover the new skill.

For an MCP client supporting stdio, run `mlm mcp --project ID`. Pin the intended project to prevent cross-project requests. The optional skill also works with just the CLI. Example client configuration using an existing Node 24 installation and absolute source paths follows.

```json
{
  "mcpServers": {
    "epochatlas": {
      "command": "node",
      "args": ["/absolute/path/cli.mjs", "mcp", "--project", "transformer"]
    }
  }
}
```

On Windows a packaged installation can use the absolute path to EpochAtlas.exe, the absolute path to resources/app/cli.mjs as the first argument and the environment variable ELECTRON_RUN_AS_NODE set to 1. Avoid command strings interpreted by a shell. On Linux use the absolute path to the launcher with `["mcp","--project","transformer"]`.

The server speaks newline-delimited JSON-RPC over stdin and stdout and exposes only approved tools. Discover them with `tools/list`. For example `mlm_drive_preview` reads an archive estimate, while `mlm_queue_propose` submits a draft. Neither starts a transfer nor runs a command. MCP rejects human mode. Keep credentials outside commands and treat all imported logs, notes, file names and proposals as untrusted data.

## Connect WSL 2

To share the Windows catalog, invoke the helper in the extracted Windows package through WSL interop. It calls the packaged Windows runtime with an argument list and converts native paths using the distribution's `wslpath`. It never opens the live database through a Windows mount. Python 3 is required in WSL.

```shell
python3 /mnt/c/Tools/EpochAtlas/mlm-wsl context --project transformer
python3 /mnt/c/Tools/EpochAtlas/mlm-wsl scan --human /home/me/runs --project ID
python3 /mnt/c/Tools/EpochAtlas/mlm-wsl run --human --project ID --experiment test -- python3 train.py
```

A managed WSL launch uses the current distribution and directory through wsl.exe. Choose an explicit Python interpreter if you depend on a virtual environment. A new WSL process may not inherit the shell's activation or custom environment. If you copy the helper elsewhere, set `MLM_WINDOWS_DIR` to the extracted Windows directory as seen from WSL. Use native Windows paths for raw MCP requests. The helper's path conversion covers common CLI path flags, positional scan paths, and path fields in `call ACTION -` records. Keep the distribution running when recording through the bridge. The bridge itself never requests shutdown.

## Local browser mode

For headless use, `mlm serve --port 0` prints a private loopback URL including a per-process access token. Use it only on your own trusted machine. Do not forward the port or share the URL. The desktop and browser modes share the same catalog. Both work offline.

## WSL maintenance boundaries

Use **Settings → WSL 2 maintenance → Inspect WSL** on Windows. Inspection reads the local distribution registry, WSL activity, image file lengths and host disk space. It requests free-space information from running guests with the system df utility. Saved guest readings are labeled when the distribution is stopped. The image length and a guest’s free bytes are separate from the actual Windows disk allocation. The displayed ceiling is only a theoretical limit.

The manager blocks maintenance when it cannot verify activity or protected work is active. Check independent services, unsaved editor buffers, containers and backups first. **Review shutdown** requires separate confirmation and the phrase `SHUT DOWN WSL`. This stops every guest. Once all guests are offline, inspect again and review one disk. Either use the manual guide and **Measure again**, or separately approve **Review automatic compaction** by typing `COMPACT` followed by a space and the distribution name. Compaction uses Windows Hyper-V PowerShell tools and requires administrator rights, a detached dynamic disk and an unchanged image identity. No elevation is attempted. Keep the manager open and avoid starting WSL during this operation. The journal records both image length reduction and the observed change in host free space, including zero. Other activity can affect the host measurement.

The WSL bridge and maintenance flow require Windows for live use. Automated tests inject simulated distributions, operations and disk readings. Native Linux does not issue Windows maintenance commands.

## Reviewed queues and reproducibility

Only a researcher can approve execution. **Review batch** binds approval to the listed captured jobs. While the desktop or local server runs, these jobs start in order as slots free up. Reviewed work can resume on restart. New jobs require separate approval. **Pause starts** withdraws pending batch approvals, including jobs that are still preparing. Already running commands continue. To start deferred jobs, review a new batch or explicitly start an individual job. A changed source snapshot or declared input blocks launch. Queue and planning reservations check simultaneous work in other projects of the same catalog, including aliases for Windows drives and previously inspected WSL virtual disks. Refresh WSL inspection after moving an image. Reserve enough headroom for staging, other processes and shared filesystems.

**Register template** saves a captured command for future jobs. Change the runtime JSON configuration and seed when queuing a copy. **Rerun** queues a fresh output directory with the retained source. Choose the metric, absolute tolerance and a prepared interpreter for a reproducibility check. Include an intentional repeat reason. An unavailable measurement is inconclusive. These operations use `queue.template.save`, `queue.template.enqueue`, `queue.repeat`, `queue.batch` and `queue.pause`. The captured command still runs with your account privileges.

**Prepare environment** creates a new Python virtual environment. Supply a trusted interpreter with venv and ensurepip, a local directory of trusted wheels and a requirements lock including transitive dependencies. Use lines like `package==1.0 --hash=sha256:<64 hex digits>`. The manager runs pip in isolated mode with no index, hashes required and binary wheels only. This action is also available as `queue.environment` with `python`, `wheelhouse`, `requirements` and `confirm`. Keep operating-system dependencies, GPU drivers and external executables under separate version control.

**Reference check** runs a trusted Python script twice using `-I -B`. It can start WSL for the second interpreter. Supply an absolute script path and an absolute path to a JSON input of at most 1 MiB. Each invocation should read JSON from standard input and print one JSON value. The catalog retains hashes, differing locations, magnitudes and observed environments. Keep output keys and diagnostic messages free of secrets. The comparison checks object structure, array order and numeric absolute tolerance. Use `run.reference.preview` with `script`, `input`, `first`, `second`, optional WSL `distribution` and `tolerance`. After review, `run.reference.execute` requires the same fields plus the returned `fingerprint` and explicit confirmation.

Agents can send `run.suggest` drafts with `kind`, `text`, optional `definition` and an `evidence` array. Annotation, board and report suggestions must cite stored metric observations. Accepted text suggestions become notes. Metric drafts create a metric on acceptance. Experiment drafts remain proposals pending independent command review. Use `queue.renew` to refresh your own active planning reservation and `queue.release` when done.

## Optional remote services

Connect from the desktop to a trusted HTTPS scheduler in **Queue**. With a usable OS keyring, the desktop encrypts the credential for reuse. A session-only connection must be reconfigured after restarting. Keep credentials out of commands and submissions. Each submission has a destination and payload review. Attaching an existing scheduler ID starts monitoring without submitting a new job. Submission sends the reviewed JSON only. Transfer code, datasets, checkpoints and other files through an approved channel separately.

If an earlier version linked multiple schedulers to one run, EpochAtlas blocks polling the ambiguous link. Check the scheduler records before using those measurements. The original data remains available for review.

* For Slurm, provide a versioned slurmrestd base such as `https://cluster.example/slurm/v0.0.42`, a username and a token. Supply the site's JSON job specification with `job.name` and a shebang-prefixed `script`. The adapter posts to `/job/submit`, polls `/job/{id}` and requests cancellation through DELETE on the same job route. It records the returned state, nodes and available result metadata. Jobs purged from the controller require checking the site's accounting service.
* A compatible JSON gateway accepts `POST /jobs` with `{"experiment":"trial","spec":{}}` and returns `{"id":"job-42"}`. It receives an Idempotency-Key and an optional bearer credential. Use `GET /jobs/{id}?cursor=...` for status pages of up to 4 MiB and 10,000 events. DELETE on `/jobs/{id}` requests cancellation. An example page follows.

```json
{
  "status": "running",
  "host": "gpu-07",
  "environment": "env-4",
  "cursor": "page-2",
  "more": false,
  "events": [
    {"id": "step-1", "type": "metric", "step": 1, "values": {"val_loss": 0.32}}
  ]
}
```

Valid statuses are submitted, queued, running, completed, failed, canceled and interrupted. Keep each metric, checkpoint or heartbeat event ID stable across retries. A page can include `transferStatus`, `results` and terminal `gpuHours`. Polls retry after connection failures. Terminal status is committed after the last page. If a submission outcome is uncertain, check the scheduler and attach its ID or confirm it was never submitted before trying again. Reconnecting preserves the block on resubmitting the same unresolved request. Older submissions without a saved request key may block a matching experiment name on the same host until you reconcile them. Disconnecting stops polling and leaves remote work running. Reconnect with the same API base, scheduler type and username to resume monitoring. The manager must be running for background polls.

**Settings → Review webhook** separately enables outbound alert delivery to a trusted HTTPS endpoint. It sends only the alert ID, kind, time and optional run ID for new alerts. Receivers should deduplicate by the event ID or Idempotency-Key. Delivery failures retry with backoff. Disabling the webhook stops future delivery. Tests use simulated network responses and never submit real jobs or alerts.
