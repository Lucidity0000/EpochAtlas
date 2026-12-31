# Python recorder and execution guide

Use `from epochatlas import Run, replay` with the SDK folder on your Python path. The `mlm` import remains supported.

The recorder works with the Python standard library. Put the `sdk` folder on your Python module path or copy `mlm.py` alongside your training script. Managed launches set the project ID, run ID and paths for the CLI automatically.

```python
from mlm import Run
from pathlib import Path

with Run(compact=True) as run:  # Inside a managed launch
    run.heartbeat(observed={"dropout": 0.3})
    # In your training loop, once the checkpoint is completely written
    state = run.output / "epoch_25.safetensors"
    # Write your own weights to state first.
    cp = run.checkpoint(state, epoch=25)
    run.log({"val_accuracy": 89.2, "val_loss": 0.378}, epoch=25, checkpoint=cp)
```

Pass raw percentages on the project scale. The example uses 89.2 for 89.2 percent. An exact checkpoint ID keeps the evidence unambiguous when several observations share an epoch. To record a multi-file state, call `run.checkpoint(files=[{"path": "/absolute/weights.pt", "role": "weights"}, {"path": "/absolute/optim.pt", "role": "state"}], expectedFiles=2, resumable=True)` only when the framework has finished writing all required state. The recorder checks the files and records hashes. It relies on your declaration of framework readiness and never loads serialized objects. Use `run.log(..., batch={"id": "b5", "samples": [{"id": "s20", "loss": 9.8}]})` to opt into batch attribution.

For independent local work provide `Run(project="transformer", experiment="baseline", human=True)` and put the `mlm` CLI on PATH or set `MLM_NODE` and `MLM_CLI` to the runtime and absolute cli.mjs path. The explicit human flag is for the researcher’s own terminal. Agent clients must use the project's annotation permission. Outside a managed launch a context manager finalizes the run or reports failure. Inside a managed launch the wrapper records the actual exit status.

## Frequent measurements

Use `Run(compact=True)` for long jobs. Each online `log` and `heartbeat` call returns the run ID, status, creation time and latest complete checkpoint ID when available. The catalog retains all measurements. Existing scripts using `Run()` still receive the full run.

On Windows and Linux, start a managed command directly with `python`, `python3` or a versioned Python interpreter. Compact measurements and heartbeats can then use a private pipe to the running recorder. Update any copy of `mlm.py` beside your training script to the SDK shipped with this build.

For a Windows virtual environment, use the absolute interpreter path in the reviewed command. For example, from your training folder in PowerShell, replace `PROJECT_ID` with your project ID and run

```powershell
$atlas = Join-Path $env:LOCALAPPDATA 'Programs\EpochAtlas'
$python = (Resolve-Path '.\.venv\Scripts\python.exe').Path
$env:PYTHONPATH = "$atlas\sdk;$env:PYTHONPATH"
& "$atlas\mlm.cmd" run --human --project PROJECT_ID --cwd "$PWD" -- "$python" train.py
```

The pipe uses inherited file descriptor 3 and closes when the command exits. The SDK verifies the Windows pipe server and parent process, including the standard CPython virtual environment launcher. On Linux it verifies the peer process and user. Other launchers such as `py.exe`, workers without the pipe and unrecognized process trees use the CLI. A lost reply triggers a CLI retry with the same event ID to avoid duplicate measurements. Validation errors go straight back to the caller.

Full responses, checkpoints, messages over 1 MiB, standalone online jobs and the WSL bridge continue to use the CLI. For high-frequency logging on any platform, pass up to 128 observations to `log_many` in one call. Each dictionary uses the same arguments as `log`. For example, record a window of three steps inside a managed run.

```python
with Run(compact=True) as run:
    run.log_many([
        {"step": 1, "values": {"loss": 1.25}},
        {"step": 2, "values": {"loss": 1.10}},
        {"step": 3, "values": {"loss": 0.87}},
    ])
```

`log_many` returns the number of rows submitted. Each nonempty call writes one event with one retry ID. If any row fails validation, the whole event rolls back. With a spool, validation in the catalog happens during replay. Keep batches small enough for timely loss alerts. Measurements held in your training loop are visible and durable only after submission. Supply `time` per observation as an ISO 8601 timestamp to preserve collection times.

## Remote scheduler integration

For a remote job supply an explicit project, scheduler job ID, host, and new private spool path. The remote host needs only this Python module.

```python
from mlm import Run

with Run(project="transformer", host="gpu-07", scheduler="Slurm",
         remoteId="4481", experiment="repeat", seed=8,
         spool="4481.jsonl") as run:
    run.log({"val_loss": 0.71}, step=10)
    run.heartbeat(gpuHours=0.25, transferStatus="results ready")
```

Review the file locally. A spool contains private metadata and can include paths or logs. Only replay your own trusted files. Copy it back using your existing transport and call `mlm.replay("4481.jsonl", "transformer", human=True)` after `import mlm` in Python. Replaying the same events is idempotent. Remote checkpoint paths remain marked offline. Fetch them separately before local verification. The recorder does not submit or cancel scheduler jobs, transfer files, or execute commands from the spool.

## Job lifecycle

A direct launch runs the approved command with its original working directory. Queued work instead runs a copy of captured source. Both receive a new output folder via `MLM_OUTPUT` and a JSON configuration path in `MLM_CONFIG`. Optional `MLM_SEED` and `MLM_CHECKPOINT` contain the supplied seed and verified parent weight path. Use `{output}`, `{seed}` and `{checkpoint}` in arguments to substitute those values. The recorder does not sandbox a trusted training command. Configure the script to write only to its designated folder. Prefer a JSON argument list to a string. Shell pipes, environment expansion and command chaining require an explicit shell, which should never be used for untrusted data.

A queued snapshot allows common source and configuration file types. It omits hidden directories, generated outputs, dependencies, links, likely credentials and Git-ignored files. The limits are 1 MiB per file, 32 MiB total, 2,000 captured files and 20,000 inspected entries. Review `manifest.excluded` and `manifest.truncated`. Dependency files provided as absolute `inputs` are recorded by hash, identity and modification time, then rechecked before launch. They are not copied. Use paths outside the source directory for data. An input change pauses the job. Reject or cancel the stale attempt and create a new one. Start jobs individually or explicitly approve the captured batch. The concurrency setting limits simultaneous local starts.

Set project settings `diskBudget` (bytes), `gpuBudget` (hours), `maxSeconds`, `lossLimit`, `targets` (metric-key to numeric threshold), `lowDiskBytes`, `stallSeconds`, and `cooldown` (seconds) as needed. Loss-based stopping requires explicit `stopOnLoss: true`. Use `queue.preview` before `queue.reserve` with an experiment, revision, configuration, seed, dataset, evaluation, output path, byte estimate and GPU hours. Release a planning reservation when it is superseded. Active queue reservations release when their run finishes. Disk checks use the output filesystem and standard Windows mount aliases. An inspected WSL distribution can also be charged to its Windows backing volume. Refresh inspection after a move. Arbitrary filesystem aliases and unknown guest backing files cannot be reliably detected.

The local launch folder keeps a console log with best-effort redaction. The catalog shows its last 131,072 characters. Progress bars using carriage returns update during training. To bound memory, the recorder can omit lines longer than 262,144 characters and inserts a marker when it does. Avoid including credentials on the command line, in code or logs. Command capture never records the full environment. Software version metadata from the Python module and observed settings enrich the launch record.

Host CPU and RAM are sampled system-wide. NVIDIA utilization, memory in MiB and process lists require the system `nvidia-smi` utility. Missing counters are unknown. GPU-hours can come from SDK telemetry, scheduler accounting or estimated NVIDIA process residency when available. Closing the monitor can lose terminal output and the exit result. Reconciliation checks known local process identity before marking an orphaned attempt interrupted. A stale heartbeat on its own triggers an alert, never a forced release.

## Limits of the recorder

Source capture is a filtered local copy. It does not recreate an environment or freeze arbitrary external programs, working-directory paths embedded in code, datasets, submodules or virtual environments. Use a pinned interpreter and declare mutable files as inputs. Running code is trusted and can still access external resources. Cancellation targets the launched child process. Supervisors, detached descendants and remote schedulers require their own stop checks. If the recorder is lost, verify any surviving process independently before restarting work. Stalled registrations are checked at reconciliation, including a manual **Check jobs** action. The running desktop or local server can poll a reviewed HTTPS scheduler, send selected alert metadata to a separately approved webhook and start reviewed batches. Resource reservations include shared capacity in other projects of the same catalog. They remain estimates and do not enforce GPU isolation on your hardware. The System tab extrapolates checkpoint growth from recent same-volume saves with a one-copy temporary-space allowance. See the [automation guide](../AGENTS-GUIDE.md) for scheduler protocols, offline virtual environments, reproducibility checks and recovery after connection failures.
