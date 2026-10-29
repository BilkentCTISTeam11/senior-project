# M8-18d — review fixes (before the pilot)

Worktree `/Users/ulasctmac/projects/keyif-mobile`, scope `ml/detector-train/` (and its README). Do not commit.
Source: independent code review 2026-10-17. Loss, masks and privacy were found correct; fix these first.

## High
1. **Evaluator speed** (`evaluate.py:309–328`, `train.py:341–345, 416–420`). Per-image Python decode over ~8,400
   anchors × 48 classes plus dict building and a Python NMS will cost 0.5–2 h per evaluation on 6,338 val images and
   hit the 3 h cap.
   - Decode in torch on the GPU, batched.
   - Pre-filter per anchor by score ≥ `test_conf` (score = `cls` or `obj*cls` per definition), keep the top 1,000 per
     image before any Python objects; then `torchvision.ops.batched_nms` (IoU 0.65), max 300 detections.
   - Count and skip non-finite rows (report the count) instead of raising `NonfiniteInference`.
   - Intermediate evaluations use a fixed, seeded subset of 1,000 val images; the final evaluation uses the full split.
     Record which in `metrics.json`.
   - Include the expected evaluation cost in the epoch-1 projection (time one subset evaluation right after epoch 1,
     or estimate from per-image throughput).
   - In `fit`, catch evaluator exceptions: record them in `status.json` (counts-only type) and keep training.
2. **Busy pipeline lock is treated as "export forgotten"** (`train.py:209–216, 457`). `pipeline_lock` raises
   `PipelineBusy` immediately; `check_epoch_export` turns that into a stop. Treat `PipelineBusy` as "check later":
   retry with backoff up to 10 minutes, then skip this epoch's check (safe, because `forget` refuses while `.active`
   exists). In the `finally` block, retry the lock (bounded) before removing `.active`; never raise out of `fit` after
   `status.json` is written.

## Medium / low
3. `train.py:86` checks `manifest.get('tainted') is True`, but exports write `tainted = {"val_same_site": bool}`. Replace
   with an explicit check: refuse training if any value in `tainted` is true unless `--allow-tainted-val` is given
   (record the flag in the ledger row and `status.json`).
4. Document in README and in a code comment that null (all-class) ignore regions also remove non-target class terms at
   foreground anchors (stricter than spec rule 2, intended).

## Verify
`uv sync --frozen`, `uv run pytest -q`, `uv run ruff check` in `ml/detector-train` (psutil was added to
`pyproject.toml`/`uv.lock` by the orchestrator; if the local cache lacks the wheel, use the existing `.venv` and say
so). Add tests for: batched decode equals the old decode on a small case, non-finite rows skipped, busy-lock retry
then skip, evaluator exception does not stop training, tainted-val refusal.
