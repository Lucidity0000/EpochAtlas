# Research workflows

## Compare like with like

Choose a completed baseline under **Compare**. Dataset, split, preprocessing and evaluation procedure must be recorded and agree. Provide hardware, precision and measurement protocol for timing, throughput and memory benchmarks. A missing or incompatible result remains visible with its warning. Percentage scores use percentage points for absolute change. A relative change is unavailable for a zero baseline.

Review individual measurements when the dataset, split or evaluation differs from the run. These conflicts can exclude runs from comparisons, repeated-seed summaries and chart intervals. A frozen figure keeps the comparison checks available when it was saved. Earlier figures still display their recorded values. To compare them in a report, review the source runs and freeze a new figure.

Use **Last N observations** to restrict the reporting window. Thresholds follow the preferred direction. Add a resource limit for duration, estimated GPU hours, reported VRAM or local disk. **Save ranking** stores the selection, baseline, reporting window and constraints. The best eligible result is chosen by the selected metric and ties are ordered by run ID. For a weighted score or non-dominated set use **Quick Plot** and see [Charts and reports](CHARTS.md).

In **Settings → New metric**, use a stable key and plain arithmetic. An example objective is `val_accuracy - 10 * val_loss`. Preview the first values, choose a scope and decide whether missing inputs propagate or count as zero. Formulas use values from the same observation. Division by zero leaves the result missing. Raw measurements cannot be overwritten by a formula. Editing recomputes calculated values, including dependent formulas. Check **History** for previous definitions and freeze a plot before changing its definition when preserving a published result.

## From a question to repeated measurements

1. Save a question in **Research journal**. Under **Matrix**, select two parameters and open an untested cell. Edit the factors and the inherited recipe. The launch script must consume those settings. Check declared settings against actual runtime observations under **Run → Reproducibility**.
2. Choose **Queue**, set the command and working folder, and supply matched seeds such as `11, 22, 33`. Each job gets a separate snapshot, reservation and output. Pass `{seed}` as an argument or read `MLM_SEED`. Review the jobs in **Queue** and start individually or approve the listed batch. If a reservation fails partway through, earlier jobs remain queued for review.
3. Record the resolved settings, source revision, dataset, split, preprocessing and evaluation version. Use the SDK to record runtime observations. **Compare → Repeated seeds** groups matching configurations and shows the individual values. Missing seeds, incomplete runs, unknown settings and duplicated seeds are excluded from the estimate. The confidence interval is two-sided Student t at 95% with sample standard deviation. It requires at least two independent observations. Review the warning if the deviation exceeds 10% of the absolute mean.
4. Choose **Link evidence** and select the question as the subject. The saved citation includes the measurements, summary and method. Revising the text preserves the earlier record. The journal also accepts evidence from a specific epoch or observation, a configuration field, an exact console excerpt, a file, a checkpoint, a frozen figure or an evaluation. Avoid copying confidential information into free text. The private checkbox excludes that revision from reports and metadata exchange. Other local clients using the same account can still read it.

## Evaluate the same protocol on different weights

After the [CPU example](README.md#record-a-real-cpu-training-run), choose **Library → Models → Evaluate** on a local checkpoint. Choose the bundled SDK directory as the evaluator folder. Enter `linear-v1` as the dataset revision and keep the example numeric prompts, split and scoring procedure. On Linux, use the command below. Replace `python3` with the trusted Python executable on Windows.

```sh
python3 evaluate.py --checkpoint {checkpoint} --prompts {prompts} --output {output}
```

The example reads only the simple JSON weights created by the bundled example. It rounds the linear model's output for each input and writes a prediction file. Review and capture the job, launch it in **Queue**, then choose **Library → Evaluations → Collect results**. Reuse the protocol for another checkpoint. Choose the first evaluation as the comparison baseline and click **Compare** on the second. Collection creates a new observation on the evaluation attempt. The training attempt retains its original scores.

For another framework, provide a trusted command that takes the same three arguments. The checkpoint placeholder resolves to the first verified weights file. Use your framework's loader for models that need extra shards, adapters, tokenizers or configuration. Register dependencies and check paths before launching. Choose a new protocol revision whenever an external scoring dependency changes. The manager checks the captured source, command, prompt set, judge descriptor and declared versions. External libraries and model semantics still require human review.

- Each question needs a unique string or numeric `id`, a scalar `prompt`, a scalar `expected` value and an optional `slice`.
- The private JSONL input passed to the evaluator contains IDs and prompts. Each line of `predictions.jsonl` in the output directory must contain one ID and its scalar `prediction`. Missing, repeated and unknown IDs block scoring. Exact match uses type-sensitive equality. A judge can be implemented in the trusted evaluator. Judge settings are recorded for provenance. The manager makes no model service requests.
- To compare existing files directly, open **Compare → Predictions** and choose two JSON arrays or JSONL files. Include `id`, `version`, `expected`, `prediction` and optional `slice` on every row. Only identical IDs, versions and expected answers are compared. Pin selected regressions or all regression IDs. Keep files under 50 MB.
- Prompt sets, expected answers and collected predictions live in the private catalog folder under `evaluations`. The job output contains the evaluator's own files. Back up the full folder separately. A trusted external command has the permissions of your account.

## Registry and rechecks

Use **Library → Datasets** to register a file or manifest under an immutable name and revision. Starting a run from that entry records the digest as a required input. The manager checks it again before launch. A manifest fingerprint covers only the manifest bytes. Verify its listed contents separately. **Library → Environments** groups observed hosts, hardware, precision and revisions.

Use **Check local files** under the run's reproducibility tab to compare recorded hashes with available checkpoints, dependencies, snapshot inputs and source. This may read many gigabytes. Inspect each status for its evidence. A correct hash establishes file integrity only. Use **Rerun** or **Check a recorded rerun** to evaluate actual reproduction with a declared tolerance. See the [execution guide](AGENTS-GUIDE.md#reviewed-queues-and-reproducibility) for offline environment preparation and reference comparisons.
