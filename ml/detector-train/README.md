# Private detector training

Standalone YOLOX-S training from random weights for M8-18d exports.
The ordered class contract is read from each export (48, 58 or 61 classes).
No weights, images, detections or review secrets are printed or uploaded. The
data package validates the encrypted private root; all run outputs stay in its
`runs/` directory. There is no conversion or shipping command.

## Server use

Use the existing, unmodified Apache-2.0 YOLOX checkout at revision `6ddff48`.
`RENODA_YOLOX_ROOT` defaults to `~/renoda/YOLOX`. The loader verifies its revision
before importing it. No YOLOX code or weights are included in this package.

```sh
cd ~/renoda/detector-train
UV_PYTHON_DOWNLOADS=never uv sync --frozen
uv run renoda-train fit --export pilot-2026-10b --profile pilot
uv run renoda-train fit --export pilot-2026-10b --profile pilot --resume
uv run renoda-train status
uv run renoda-train evaluate --run yolox-pilot-2026-10b-pilot --split val
uv run renoda-train evaluate --run yolox-pilot-2026-10b-pilot --split eval/heldout-name
```

The orchestrator starts training in tmux. Full-profile runs require the owner's
authorization because their cap exceeds three hours. CLI profiles require CUDA.
Training is serial; the deterministic run ID is `yolox-<export>-<profile>`. An
existing run requires `--resume`; it is never silently replaced. A copied source
tree without Git metadata must receive the source's full 40-character commit in
`RENODA_TRAIN_GIT_COMMIT` before launch.

Exports with `tainted.val_same_site=true` are refused unless `fit` receives
`--allow-tainted-val`. This explicit validation-site exception is recorded in
the immutable training contract, ledger and status, and must match on resume.
It never permits forgotten inputs or forget-tainted ledger rows. Unknown or
malformed taint metadata is refused.

`checkpoint.pt` contains the last completed epoch, raw model, EMA, optimizer,
scaler, RNG and cumulative time. Epoch zero is saved before updates begin.
`stop-checkpoint.pt` retains a stopped partial epoch for diagnosis; resume uses
the completed-epoch checkpoint, so partial updates are not applied twice.
`status.json` carries cumulative time including interrupted work and evaluation.
Resume restarts the interrupted epoch and is not bitwise deterministic with
`cudnn.benchmark`. The pipeline lock serializes run registration with `forget`;
a live `.active` PID prevents forgetting any code in that run. Dead markers are
ignored and retained until restart. Ledger rows are appended once, never updated
for ordinary progress.

At epoch boundaries, a busy pipeline lock is retried with 1–30 second backoff
for at most ten minutes. If contention persists, that epoch's export check is
deferred and counted in status; `.active` still prevents forgetting its inputs.
Malformed/missing/forgotten exports remain errors. Final marker cleanup has the
same bounded retry; contention or failure records `cleanup_pending` and leaves
the marker for stale-PID recovery after the process exits, without raising from
cleanup or replacing the run's completion/stop reason.

Stop checks run at epoch/batch boundaries, each validation image, each evaluation
class and every ten bootstrap draws. They cannot interrupt an individual native
GPU operation, image decode or checkpoint write. Epoch one times a fixed seeded
subset evaluation (up to 1,000 validation images). Projection separates training
cost per epoch from the scheduled subset evaluations and the final full-split
evaluation, estimating final cost from subset throughput. A failed measurement
is marked `evaluation_cost_estimated=false`; its attempted elapsed time is the
only available evaluation estimate. Low disk space or an I/O
error may prevent even the final checkpoint/status write; the previous atomic
checkpoint remains available.

## Loss and metrics

Float32 zones carry one exhaustive indicator per class, avoiding a packed integer
mask's loss of precision. Targets, zones and ignores have separate dynamic batch
padding and explicit counts. Foreground positives take priority over ignores;
objectness negatives require fully exhaustive zones. Federated background-class
negatives exclude ignores and same-class GT interiors and have weight `1 / num_classes`.
Masked logits pass through `torch.where` before BCE so masked NaNs cannot leak
gradients. A null/all-class ignore also removes every non-target class term at
foreground anchors; this intentionally extends rule 2's class-specific wording.
The assigned positive still contributes. Public partial labels may leave objectness high; evaluation compares
`obj_cls` and `cls`. Only public validation selects the score definition; heldout
evaluation uses the recorded choice. Best-F1 thresholds are descriptive, never
used as the operating threshold. Public metrics establish no home-quality gate.

Inference batches eight images by default. Box/score filtering stays on the
model's tensor device: each score definition ranks the best score per anchor,
keeps at most 1,000 anchors per image, and preserves every qualifying class on
those anchors. `torchvision.ops.batched_nms` uses image-and-class groups at IoU
0.65. At most 300 retained detections per image reach CPU/Python objects.
Non-finite raw rows are skipped before ranking and counted once across both
score definitions in `metrics.json`.

Intermediate evaluations use a fixed seeded subset of up to 1,000 images;
annotations are filtered to exactly those images too. Epoch one measures this
subset once for runtime projection; interval evaluations use the same subset.
The final epoch and explicit `evaluate` command use the full split. The report's
`evaluation` object records actual `mode` (`subset`/`full`), selected and total
image counts, seed, batch size and non-finite row count. An evaluator exception
records only its type and cumulative failure count in status, and training
continues. Wall-clock, thermal and disk `TrainingStop` signals still stop the run;
an evaluation failure can leave the last successful metrics report in place.

`model.json` records BGR 0–255, no normalization, bottom/right 114 letterbox
padding, input dimensions, ordered classes and their SHA, the export-derived class
output count and score semantics. Evaluation checks the ordered category contract before inference.

## Forgetting and option C

Both home- and store-tainted runs retain their weights after `forget`; input
videos/frames/labels/exports are erased by the data tool as before. Retraining or
resume on a forgotten/tainted export is refused. Evaluation does not convert or
ship weights, and `evaluate --export-model` is unsupported for every run.

Under the owner's option C, future conversion/shipping may use a run tainted
**only by forgotten stores (`M…`) until the next retrain**. A forgotten-home
(`E…`) taint blocks conversion/shipping unless the KVKK review permits it.
Any future converter must check the current run ledger and forgotten-code
provenance; the general `tainted` Boolean alone cannot decide this distinction.
Conversion and that future eligibility implementation remain outside M8-18d.

## Synthetic verification

```sh
UV_OFFLINE=1 UV_PYTHON_DOWNLOADS=never uv sync --frozen
UV_OFFLINE=1 UV_PYTHON_DOWNLOADS=never uv run pytest -q
UV_OFFLINE=1 UV_PYTHON_DOWNLOADS=never uv run ruff check
```

CPU tests use generated images and a minimal fake YOLOX API, not copied YOLOX
implementation. The server orchestrator must also run the two real CUDA tests:

```sh
uv run pytest -q tests/test_head.py::test_real_yolox_cuda_loss_adapter tests/test_train.py::test_real_yolox_cuda_two_epoch_synthetic_smoke
```

Those tests skip if CUDA or the external checkout is unavailable. The two-epoch
smoke creates only a temporary synthetic private root, asserts finite loss and
checks checkpoint and metrics output. The real pilot starts only after the server
smoke passes; local CPU success does not verify real SimOTA/CUDA or pilot quality.

### Initial implementation results — 2026-10-17

Worktree branch: `feature/mobile-m7`. All test inputs were synthetic. Commands
used `UV_OFFLINE=1 UV_PYTHON_DOWNLOADS=never` for verification.

| Package / command | Exact final result |
|---|---|
| detector-train `uv sync --frozen` | `Checked 45 packages in 0.96ms` (exit 0) |
| detector-train `uv run pytest -q` | `109 passed, 2 skipped, 7 warnings in 1.47s` (exit 0) |
| detector-train `uv run ruff check` | `All checks passed!` (exit 0) |
| detector-data `uv sync --frozen` | `Checked 39 packages in 5ms` (exit 0) |
| detector-data `uv run pytest -q` | `154 passed, 10 skipped, 29 subtests passed in 18.40s` (exit 0) |
| detector-data `uv run ruff check` | `Found 6 errors.` (exit 1; existing files outside this change) |
| detector-data changed files: `uv run ruff check src/renoda_data/data.py tests/test_active_runs.py` | `All checks passed!` (exit 0) |

The two training skips are the real YOLOX/CUDA loss adapter and two-epoch smoke.
The seven warnings concern `pin_memory` being unavailable on the local MPS/CPU
test environment. Data-package skips are existing environment-dependent tests.
The existing data Ruff findings are five `I001` import-order findings in
`tests/test_prepare_store_batch.py`, `tests/test_share_private_readonly.py`,
`tools/prepare_store_batch.py` (two), `tools/share_private_readonly.py`, plus
one `E741` name in `tests/test_share_private_readonly.py`. Those files were
preserved unchanged.

Independent read-only reviews covered augmentation/loss/YOLOX integration and
training/evaluation lifecycle. Findings fixed and regressed: failed-resume
checkpoint preservation; accumulated time across failed resume; evaluation
category-order validation; stop checks inside inference/bootstrap; separation of
partial stop snapshots from completed-epoch resume state. No remaining review
blocker was reported. Server smoke, real pinned YOLOX/SimOTA/CUDA compatibility,
and the actual pilot have **not** been run here. No commit was created.

### Review-fix verification — 2026-10-17

The frozen offline sync was attempted after the orchestrator's `psutil` lock
change. It exited 1 because the `psutil==7.2.2` macOS ARM wheel was absent from
the local cache. Per the review-fix task's fallback, verification used the
existing `.venv`; no dependency or lockfile was changed by this fix task.

| Command in detector-train | Exact result |
|---|---|
| `UV_OFFLINE=1 UV_PYTHON_DOWNLOADS=never uv sync --frozen` | exit 1: `Failed to download psutil==7.2.2`; offline cache miss |
| `.venv/bin/python -m pytest -q` | `148 passed, 3 skipped, 19 warnings in 1.71s` (exit 0) |
| `.venv/bin/ruff check` | `All checks passed!` (exit 0) |
| `git diff --check` from the worktree root | no output (exit 0) |

The three skips are CUDA decoder parity, the real YOLOX/CUDA loss adapter and
the real two-epoch GPU smoke. All 19 warnings are the expected CPU
`pin_memory` warning. Synthetic regressions cover batched decode against the
previous tiny-case oracle, multilabel and per-image NMS, top-k bounds,
non-finite-row counting, fixed subset/GT alignment, retry/defer/cleanup,
evaluator failure continuation and stop signals, tainted-val flag provenance
and forgotten-input refusals, and measured evaluation schedule projection.

Architect review and independent post-change training/loss and evaluator
reviews reported no remaining blocker. Independent evaluator verification:
`42 passed, 1 skipped in 0.86s`. CUDA throughput, the 3-hour pilot estimate and
the actual pilot remain unverified on the server. No remote access or commit
was performed.

## Fold runs: test-split evaluation (DETECTOR-FOLDS-01)

`renoda-train evaluate --run <id> --split test` works once per completed fold run. Before
inference it checks that the export still matches the run (fold id, fold manifest sha and export
sha recorded at fit), then writes `runs/<id>/test/.evaluating`. `.evaluated` is created as soon as
`metrics.json` is durable (before `metrics.md`); only then is `.evaluating` removed.

- `TestAlreadyEvaluated`: `.evaluated` exists. If `metrics.md` is missing after a crash, regenerate it
  from `metrics.json` with `renoda_train.evaluate._markdown`; never re-run inference.
- Crash before metrics (`.evaluating` only, no metrics, same checkpoint): simply run the command again;
  one retry is logged per crash in `ledger/test_retries.jsonl`.
- `TestEvaluationInconsistent` (metrics present without `.evaluated`, a different checkpoint, or an
  unreadable `.evaluating`): the run is not auto-recoverable. Inspect `runs/<id>/test/` by hand; only the
  owner may decide to delete the partial files, which spends the once-only guarantee knowingly.
