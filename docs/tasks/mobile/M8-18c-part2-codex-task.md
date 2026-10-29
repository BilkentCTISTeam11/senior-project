# Codex task — implement M8-18c Part 2 (training export)

Worktree: `/Users/ulasctmac/projects/keyif-mobile` (branch `feature/mobile-m7`). Scope: `ml/detector-data/` only.

Spec (authoritative): `docs/tasks/mobile/M8-18c-part2-export.md`. Implement every section except "Out of scope" and
"Notes for M8-18d".

Rules:
- Do not touch the review page (`review.html`), `review_server.py` behaviour, `classes.json`, or any label data.
- No access to `ai-server`, no network except the fake HTTP server in tests. Synthetic data only; never real frames.
- New code: `src/renoda_data/public_meta.py`, `src/renoda_data/export.py`, CLI wiring in `cli.py`
  (`public fetch-meta`, `public prepare`, `export`, `export-test`), `configs/pilot-2026-10.yaml`, `configs/full.yaml`,
  a committed `related` classes JSON (start with the LVIS examples in the spec; mark it "to be reviewed").
- Keep counts-only output and the existing privacy guards. Never call `review_server.Store()` or `clear_review_lock`
  from export code.
- Add the tests listed in the spec. Reuse `tests/support.py` helpers.
- Do not commit. Report: files changed, test/ruff results, anything in the spec you could not implement or found
  ambiguous.

Verification: in `ml/detector-data`: `uv sync --frozen`, `uv run pytest -q`, `uv run ruff check`.
