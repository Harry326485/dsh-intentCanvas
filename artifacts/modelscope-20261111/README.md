# ModelScope technical evidence — 2026-11-11

This directory preserves all twelve original images from one four-turn series
under three conditions. Images were not selected from multiple candidates.
All calls used `Qwen/Qwen-Image-2.1-Turbo`, without a fixed seed or requested
size; each output was 760×1280. Status `SUCCEED` means the API succeeded, not
that the task requirements were met.

- [Real-image test report](../../docs/LIVE_MODELSCOPE_TEST.zh.md)
- [No-plugin comparison report](../../docs/BASELINE_COMPARISON.zh.md)
- [Matched plain text vs IntentCanvas](matched-current-vs-intent.png)
- [All three conditions](baseline-vs-intent.png)
- [Comparison table](baseline-vs-intent.csv)
- [Machine-readable comparison](baseline-vs-intent.json)

The root `round-*.json`, prompt files, and four original PNGs are the scripted
IntentService condition. [Full-history baseline](baseline-full-history/)
passes chronological user requirements directly to the image model.
[Matched-current baseline](baseline-matched-current/) flattens the same effective
phrases from the IntentService records into plain text. It assumes the current
intent is already correctly resolved and is a content-matched formatting
ablation, not evidence of an independent chat agent resolving intent.

Each condition has one image per round. In the full-history baseline, later
outputs mixed old subjects or became multi-panel images. Matched plain text and
structured prompts both followed the principal subject/lighting requirements
in this run. The evidence does not establish a visual advantage for the plugin,
nor a benefit to user effort, usability, or task completion time.

The tests do not run a GUI or a chat LLM. Effective IntentCanvas tags were
specified by the script. No reference images or identity controls were used.
Conditions ran sequentially, without randomization or replication.

Logs retain task ids, exact prompts, timestamps, hashes, and state snapshots.
API tokens, authorization headers, and signed image URLs are not included.
Scratch `checks-home/` and `isolated-home/` directories are ignored by Git;
`session-snapshot.json` is the intentionally retained final evidence snapshot.

Scripts in [the scripts directory](../../scripts/):

- `modelscope-smoke.mjs`: IntentService condition.
- `modelscope-baseline.mjs`: full-history condition; `--matched-current` selects
  the matched-content condition. `--prepare-only` prepares prompts without API calls.
- `summarize-modelscope-smoke.py`: validates original evidence and creates the
  first results table and image board.
- `compare-modelscope-baseline.py`: validates all twelve images and produces
  comparison tables and boards.

Live scripts read `MODELSCOPE_API_KEY` from the process environment. Use Node 24
or newer for these source-loading test scripts. Python summary scripts need
Pillow and a CJK font for Chinese labels. Completed image records are verified
and skipped when a live script is rerun; resuming a completed evidence directory
does not reproduce stochastic images. Use a separate output directory when
planning a genuinely new experiment, and budget for its API calls.
