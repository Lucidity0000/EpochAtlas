# Import training results

Open a project, choose **Scan folders**, then select an absolute training folder. Set the maximum directory depth, with zero for the selected directory alone. The exclusions field accepts comma-separated names and glob patterns such as `scratch, *.tmp, private/**`. Select **Preview scan** to inspect the detected runs, formats, size estimates, repeated content and missing inputs.

- Pause, resume or cancel while files are being checked. A scan never starts training, executes a script, uploads files or moves the originals.
- Open **Review associations** to correct the name, parent or brief. You can combine two detected folders or move selected checkpoints and their exact observations into a separate run during initial import. After import, edit the run to correct its metadata. The catalog retains the prior inference and manual revisions.
- Choose **Import selected runs** to save the reviewed records. If the files changed after preview, rescan before committing.
- In **Settings → Scan roots**, use **Refresh status** to check for missing, inaccessible and offline files. Enable **Watch** on a root to update known runs every minute while the application is open. Newly detected runs still require a preview.
- If an interrupted scan left a journal, reopen **Scan folders** in the same project and choose **Resume an interrupted scan**. The manager reads the folder again, reusing complete large-file digests only when the file identity, length and timestamps agree. **Forget preview** removes the selected journal.

The initial size estimate counts referenced bytes. Hard links can contribute more than one reference. The catalog estimate approximates serialized metadata before database overhead. Use **Disk map** to inspect known physical allocations, shared files and verified duplicate content.

If the preview flags a raw column with the same key as a calculated metric, open **Column mapping and custom files**. Assign the logged column a distinct key such as `logged_score`, scan again, then review both values. This check also applies to watched folders and to definitions changed after preview.

## Recognized evidence

| Format | Collected evidence |
| --- | --- |
| PyTorch and Lightning | Weight filenames, hashes, checkpoint groups, epoch or step labels, hyperparameters and CSV logs |
| Hugging Face Trainer | Checkpoint folders, trainer state, log history, optimizer sidecars and file indexes |
| Safetensors | Bounded header inspection, tensor names, data types, shapes and offsets |
| LoRA and model caches | Adapter configuration, base model references and local snapshot files |
| TensorBoard | TFRecord checksums, scalar summaries, scalar tensor values, step and wall time |
| YOLO | Results CSV, argument files and checkpoint names |
| MLflow | Local run metadata, parameters and per-metric files |
| Weights & Biases | Local configuration, JSONL history and summary files |
| Custom records | Numeric observations in CSV, TSV, JSON, JSONL, NDJSON and YAML |

For a custom file, expand **Column mapping and custom files**. Map a source header such as `iteration` to `step` or `accuracy_dev` to `val_accuracy`. Use **Set file format** for a nonstandard filename. The importer uses numeric values as recorded. For an accuracy of 0.948, keep the original unit as fraction and choose the percentage display conversion in Quick Plot.

A run sidecar named `run.json` can identify a historical attempt and its evaluation conditions. A minimal example follows.

```json
{
  "run_id": "R042",
  "name": "Longer schedule",
  "status": "completed",
  "parent": "R041",
  "relation": "recipe",
  "dataset": "benchmark-v1",
  "split": "validation-a",
  "preprocessing": "tokenizer-v2",
  "evaluation": "accuracy-v1",
  "config": {"dropout": 0.3},
  "observed": {"dropout": 0.3},
  "seed": 42,
  "points": [{"epoch": 75, "values": {"val_accuracy": 94.8}}],
  "checkpoints": [{"id": "R042-E75", "epoch": 75, "files": ["epoch-75.safetensors"]}]
}
```

Manifest paths resolve only against files already found inside the selected root. A unique exact step or epoch can associate a measurement with a checkpoint. A conflicting or ambiguous position remains unassigned. A complete set of files alone cannot prove that a training framework can resume from them. Opaque pickles and unsupported binary tracker payloads stay opaque.

## Data safety and scale

The scanner checks file identities and hashes before recording a copy. Native paths remain available with translated aliases when known. Windows drive mount translations and WSL distribution paths are display hints. A path spelling alone never establishes physical identity. Directory loops, symbolic links, common temporary names and credential files are skipped. A disconnected root retains its last recorded history.

Large CSV, TSV, JSONL, NDJSON, MLflow scalar files, TensorBoard events and JSON observation arrays stream through the hashing pass. Recognized JSON history keys include `points`, `log_history`, `history`, `records` and `metrics`. The reader keeps a bounded record buffer. It still retains parsed observations for the catalog, so memory use grows with observation count. An individual streamed record, tensor header or non-streamable sidecar above 8 MiB may be skipped with a warning. Text log previews retain up to the last 65,536 characters. Malformed files and partial event tails stay visible for review.

In **Run → Files**, select a Safetensors file to inspect its index, filter tensor names and read a bounded sample at a flat offset. Supported scalar decoders include F16, BF16, F32, F64, signed and unsigned integer types from 8 to 64 bits, and booleans. Unsupported types show metadata only. The reader validates shape, offsets, byte counts and file stability. It never loads a model runtime. CSV and TSV tables page at complete records and support quoted, multiline fields. A page reads at most 2 MiB of body data. Cells are shortened after 2,048 characters and at most 96 columns are displayed.

## Export compatible records

Open **Run → Evaluation → Export measurements** and review the records. Choose JSON for a `run.json` sidecar or TensorBoard for a TFRecord scalar event file. The latter uses finite non-stale float32 values, the recorded step or integer epoch, and the observation index when neither is usable. It uses export time for missing timestamps. Save the event file in a new log folder and point TensorBoard at its parent folder. The JSON option retains the run identifier and source when available, checkpoint names and hashes, measurement positions, stale flags, metric versions and per-measurement protocol fields. Both exports exclude console logs and instrumented batch samples.
