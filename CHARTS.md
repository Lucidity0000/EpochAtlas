# Quick Plot and reports

Select runs, checkpoints or comparison results, then choose **Quick Plot**. Use the controls on the left to include additional runs or metrics. **Full series** plots the available observations. **Best**, **Latest**, **Starred** and **All** select checkpoint evidence. **Baseline** selects the current project reference.

## Inspect a result

1. Choose **Line** for trajectories within runs, **Bar** for selected checkpoints or best values per run, or **Scatter** for paired measurements. Individual runs keep separate paths.
2. Choose an X axis. Training plots support epoch, step, elapsed seconds, wall time and another metric. Each measurement has its own panel. You can group legend entries by experiment, source, dataset or location.
3. Drag horizontally to restrict all panels to a range of recorded positions. **Clear range** restores the full window. For precise boundaries or keyboard entry, open **Axis limits and display units**. Wall-time bounds use UTC milliseconds.
4. Set per-panel vertical bounds or change display units. Conversion is explicit. For example, choosing percent for a fraction multiplies the display by 100. The source values and catalog definitions stay unchanged.
5. Hover over a point for its source value, or select a checkpoint marker for its files, evidence and actions. The source table also offers keyboard-accessible observation links and pagination. Offline checkpoints retain their recorded values.

**Compare checkpoints** opens a comparison over the selected states. Change the baseline checkpoint or metric, add another state, inspect configuration and resource differences or export the comparison as CSV. Only measurements linked by ID or an unambiguous exact position are eligible. Repeated exact measurements use the metric's aggregation in both Compare and Quick Plot’s **Best** selection. With a single state, EpochAtlas offers the project's best baseline checkpoint or another state from the same run for comparison.

**Backup preview** keeps the current Quick Plot open. Review the included checkpoints, switch between weights, full state and report modes, then close the preview to return to your selection. **Continue to Drive backups** carries the selection forward for a separate transfer review. Open the live version of a frozen figure to work with current files.

Select a measurement without a checkpoint to annotate that particular observation. A citation records the raw value even when display units or smoothing are active. If the observation changes during editing, select it again before saving. In the journal, choose the individual observation when a run records several measurements at the same epoch.

Nonpositive values are omitted on logarithmic axes and reported in the panel. Missing observations retain gaps. Rolling means use the selected number of contiguous observations, restart after gaps and retain exact checkpoint values. Large line charts reduce rendered points while preserving local extrema, boundaries, gaps and checkpoint markers. The source table and CSV use the selected source records before display reduction.

## Repeat uncertainty

Choose **95% CI across seeds** or **±1 SD across seeds** for line plots. The calculation requires completed runs, distinct recorded seeds, matching source revisions, resolved settings and evaluation conditions. Performance measurements also require matching hardware, precision and protocol. An observed seed that conflicts with the recorded seed excludes that run. A dataset, split or evaluation mismatch on a measurement also excludes the series for that metric. Matching uses the exact horizontal coordinate. Missing measurements are never interpolated. Multiple measurements from the same seed at one coordinate are excluded from that estimate to avoid treating them as independent trials.

At least two independent seeds must contribute. The center is their arithmetic mean. The standard deviation uses the sample divisor n − 1. Confidence intervals use the two-sided Student t critical value times the standard error. Above 30 degrees of freedom, conservative critical-value buckets are used. When smoothing is enabled the calculation uses the displayed values. Disable smoothing for estimates from raw observations. These intervals describe repeated measurements at a position and do not establish causal effects.

## Advanced charts

The **Advanced charts** tab uses recorded outcomes and resolved parameters from selected runs. Choose the reference run and inspect the eligibility column before drawing conclusions.

- **Heatmap** averages run scores for each observed pair of parameter values. Empty cells lack a measurement.
- **Radar** normalizes the selected outcomes to the range of eligible runs. Better values are farther from the center.
- **Parallel coordinates** shows normalized profiles including numeric runtime parameters. A constant axis uses the midpoint.
- **Pareto frontier** applies each objective's preferred direction and the chosen constraints. Tied observations remain eligible. A separate weighted score uses the normalized objectives and does not change frontier membership.

The source table and CSV retain original units. Where available, **Include unranked measurements** adds records with protocol warnings for exploratory charts. The frontier always excludes ineligible runs.

**Save preset** or **Pin** remembers the reference run, axes, limits and weighting. Freeze a figure to keep the selected axis definitions, raw scores, exact checkpoint links and eligibility decisions at that time. **Open live version** runs the selection again on current records. Advanced figures stay in the local catalog and its database backups. The portable Drive metadata format only carries training chart presets.

## Save or export

**Save preset** stores a live query. Select **Freeze source values and definitions** for a timestamped snapshot that remains readable after the original records change. A frozen observation opens its stored data. **Open live version** returns to current catalog values. **Pin** saves the figure for access from Overview.

Training charts and the advanced gallery export SVG, PNG, PDF and CSV. **Copy** places a PNG on the clipboard. Training CSV keeps run and checkpoint IDs, source and displayed values, units and selected coordinates. A bar chart without an explicit checkpoint selection exports the selected best value for each run and metric. Gallery CSV records the original values on each axis, their units and the eligibility decision for each run.

## Review an offline report

Choose **HTML report** from a training chart. The review panel starts with the figure, metric definitions, checkpoint references and source observations. Select the comparison baseline if needed. For a live chart you can explicitly include approved configuration fields, linked conclusions and reproduction instructions. Device paths, raw prompts, logs and private examples are excluded from automatic configuration selection. Check any free text and inserted commands for secrets.

Frozen training charts saved in RC3 retain the comparison checks from the selected observations, even if the live run changes. Older frozen figures still show their data. If their comparison evidence is unavailable, open the live version and review the current records before freezing another copy.

The preview and the downloaded file use the same HTML string. The report works offline with native series toggles and a collapsible observation table. It uses no scripts or external resources. Approved Google Drive links are optional and open only when selected. Saving an HTML report does not upload data, create a Drive permission or share the linked checkpoints.
