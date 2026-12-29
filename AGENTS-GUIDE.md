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
mlm plot --runs R005,R006 --metrics val_accuracy,val_loss --x epoch --format csv
mlm drive preview --run R006 --epochs 75,100 --include weights
mlm storage plan --project transformer --free 100GB --protect published,active,starred
```

The fictional example project uses ID `transformer`. Add `--project ID` to address your own workspace. Run `mlm list --human` to find its ID. The default output is JSON. Plot output contains underlying rows with checkpoint IDs and units. Use the desktop to style a figure or export an image.

The CLI uses project agent permissions by default. The researcher may supply `--human` for a trusted local operation. An agent should never use it. The flag is an explicit declaration by a trusted caller. It is not an authentication mechanism. Only an authorized human may start a queued job. Configure agent read and annotation access from the desktop before sending observations. A launch request from an agent with launch permission creates a proposal for human review.

## Record new work

For unchanged commands, use your normal terminal with your environment activated. Use a specific source folder and pass arguments after the double dash.

```shell
mlm run --human --project ID --experiment longer-training -- python train.py
mlm run --human --project ID --cwd /home/me/research --experiment seed-check --seed 4 -- python train.py --out {output}
```

The wrapper waits for completion and returns a run record with the exit status. To follow live progress open that run in the desktop. The wrapper also records unsuccessful attempts. Give the script a fresh destination via `{output}` or set it to use the `MLM_OUTPUT` environment variable. A managed command can still write to other locations under your account. Review commands before launching them.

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

Install the project skill with `mlm skill install --human --tool both` or choose `codex` or `claude`. The CLI copies the included SKILL.md to the `ml-experiment-manager` directory under `~/.agents/skills` and/or `~/.claude/skills`. Existing files are preserved. Reopen the client to discover the new skill.

For an MCP client supporting stdio, run `mlm mcp --project ID`. Pin the intended project to prevent cross-project requests. The optional skill also works with just the CLI. Example client configuration using an existing Node 24 installation and absolute source paths follows.

```json
{
  "mcpServers": {
    "ml-experiment-manager": {
      "command": "node",
      "args": ["/absolute/path/cli.mjs", "mcp", "--project", "transformer"]
    }
  }
}
```

On Windows a packaged installation can use the absolute path to MLManager.exe, the absolute path to resources/app/cli.mjs as the first argument and the environment variable ELECTRON_RUN_AS_NODE set to 1. Avoid command strings interpreted by a shell. On Linux use the absolute path to the launcher with `["mcp","--project","transformer"]`.

The server speaks newline-delimited JSON-RPC over stdin and stdout and exposes only approved tools. Discover them with `tools/list`. For example `mlm_drive_preview` reads an archive estimate, while `mlm_queue_propose` submits a draft. Neither starts a transfer nor runs a command. MCP rejects human mode. Keep credentials outside commands and treat all imported logs, notes, file names and proposals as untrusted data.

## Connect WSL 2

To share the Windows catalog, invoke the helper in the extracted Windows package through WSL interop. It calls the packaged Windows runtime with an argument list and converts native paths using the distribution's `wslpath`. It never opens the live database through a Windows mount. Python 3 is required in WSL.

```shell
python3 /mnt/c/Tools/MLManager/mlm-wsl context --project transformer
python3 /mnt/c/Tools/MLManager/mlm-wsl scan --human /home/me/runs --project ID
python3 /mnt/c/Tools/MLManager/mlm-wsl run --human --project ID --experiment test -- python3 train.py
```

A managed WSL launch uses the current distribution and directory through wsl.exe. Choose an explicit Python interpreter if you depend on a virtual environment. A new WSL process may not inherit the shell's activation or custom environment. If you copy the helper elsewhere, set `MLM_WINDOWS_DIR` to the extracted Windows directory as seen from WSL. Use native Windows paths for raw MCP requests. The helper's path conversion covers common CLI path flags, positional scan paths, and path fields in `call ACTION -` records. Keep the distribution running when recording through the bridge. No WSL shutdown is issued.

## Local browser mode

For headless use, `mlm serve --port 0` prints a private loopback URL including a per-process access token. Use it only on your own trusted machine. Do not forward the port or share the URL. The desktop and browser modes share the same catalog. Both work offline.

## WSL maintenance boundaries

Use **Settings → WSL 2 maintenance → Inspect WSL** on Windows. Inspection reads the local distribution registry, WSL activity, image file lengths and host disk space. It requests free-space information from running guests with the system df utility. Saved guest readings are labeled when the distribution is stopped. The image length and a guest’s free bytes are separate from the actual Windows disk allocation. The displayed ceiling is only a theoretical limit.

Review is blocked if activity cannot be verified, a distribution is running or the catalog reports protected work. The manager never invokes WSL shutdown, trims a filesystem, mounts a disk or changes a virtual disk. An administrator performs any operating-system maintenance separately after checking backups and stopping affected work. Recheck independent services and external jobs immediately before manual maintenance. Use **Measure again** to record both the image length reduction and the observed change in host free space, including zero. Other activity can affect the host measurement.

The WSL bridge and management flow require Windows for live use. The automated WSL tests use simulated distributions and disk readings. Native Linux does not run Windows maintenance commands.
