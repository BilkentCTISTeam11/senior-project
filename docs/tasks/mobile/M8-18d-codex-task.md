# Codex task — implement M8-18d (detector training)

Worktree: `/Users/ulasctmac/projects/keyif-mobile` (branch `feature/mobile-m7`).
Scope: new package `ml/detector-train/`, plus the small `forget` change in `ml/detector-data/src/renoda_data/data.py`
described in the spec. Spec (authoritative): `docs/tasks/mobile/M8-18d-training.md`.

Rules:
- No access to `ai-server`; YOLOX source is not in the repo. For local tests, vendor nothing: add a dev-only test
  fixture that fakes the minimal YOLOX API you use (model forward shapes, `get_assignments`), and keep the real
  YOLOX import behind `RENODA_YOLOX_ROOT` (default `~/renoda/YOLOX`). Tests that need real YOLOX/torch CUDA are
  skipped when unavailable and run later on the server by the orchestrator.
- Never edit YOLOX itself. Head = subclass; mosaic, transform, collate, training loop = our own code.
- Synthetic data only; never real frames. No network in tests.
- Keep counts-only output, `PrivateRoot.startup()` + `offline()` at start, outputs only under `~/renoda-veri/runs/`.
- Copy the torch/torchvision pins and cu128 index from `ml/detector-data/pyproject.toml`; generate `uv.lock`.
- Do not commit. Report: files, test and ruff results, spec items not implemented or ambiguous.

Verification: in `ml/detector-train` and `ml/detector-data`: `uv sync --frozen`, `uv run pytest -q`,
`uv run ruff check`.
