# AI-28 F0: placement benchmark, raw trace, sketch sheet, baseline

Plan: `/Users/utkukaya/renoda/specs/AI-PLACEMENT-QUALITY-PLAN-TR.md` (F0), problem spec next to it. Branch `feat/ai-chat`.
Measurement only: do NOT change placement behaviour (pipeline, solver, validator, prompts).

## 1. Raw stage trace (dev only)
Extend the existing layout capture (`apps/api/src/ai/propose/layout-capture-observer.ts`, env `AI_CAPTURE_LAYOUT_DIR`,
refused in production / inside git checkouts) so each proposal also writes: mode, permissions (allowMoveManual, pins,
fixed/locked ids), the raw JSON of every LLM stage output (brief, selection, relations, repair, notes), the solver input,
the final scene, unplaced items with reasons and the hard-check result. One folder per proposal. No secrets, no user PII
beyond ids.

## 2. Benchmark scenes (`apps/api/test/placement-bench/`)
- >= 10 scenes per flow: A rearrange (existing items, PLACE_ONLY + allowMoveManual) and B from scratch (FULL_ROOM with a
  fixed product list and a scripted selection). Cover: narrow and wide living room, bedroom, dining/office mixed room,
  partly furnished room, L-shaped/irregular room, balcony door, inward and outward doors, an item that cannot fit.
  Include `packages/scene-engine/src/layout/__fixtures__/ai-rearrange-living.json` (with the owner's golden layout as an
  expected reference) and any captures under `/Users/utkukaya/renoda-captures/layout` that exist when you run (convert,
  strip PII).
- Products: real catalogue dims and categories (copy dims into fixtures; no DB access at test time).
- Model answers: for the offline run, scripted relation/selection answers per scene (plausible, as the live model would
  answer; reuse FakeAi from `apps/api/src/ai/propose/__fixtures__/world.ts`). Record the answer with the scene.
- Runner: `pnpm --filter @keyif/api bench:placement` runs every scene through the real pipeline with the scripted model,
  writes `out/placement-bench/<runId>/results.json`.

## 3. Checks per result
Mandatory (spec §6): no new out-of-bounds, physical overlap (rug-under-table etc. allowed), door/opening access
(entrance, balcony), fixed-item movement; rearrange keeps product ids and counts; unplaced items listed with reasons.
Quality metrics: placed ratio, walkway/access, group cohesion (judge the best-facing seat, not only the largest sofa),
coffee-table access, seat-TV relation, bed-nightstand relation, use zones, unnecessary movement (rearrange). Reuse
existing code (`quality.ts`, cohesion, walkway, validation) and list which thresholds are hard vs comfort.

## 4. Sketch sheet and rating
`out/placement-bench/<runId>/index.html`: per scene a top-down SVG of input and result (walls, door swing arcs, windows,
balcony, footprints labelled, facing arrows, translucent rug), check results, and a 3-way rating control (direct use /
small fix / unusable) that saves ratings to a downloadable JSON (no server). Static, no external assets.

## 5. Baseline
Run once on the current branch and commit nothing under out/. Write `docs/tasks/ai/AI-28-F0-baseline.md`: table per flow,
room type and scene (pass/fail of mandatory checks, metrics), plus a short list of the failure classes seen.
Live baseline with the real model is a separate, later step (budget <= 3 USD, owner approval): only add a `--live` flag
guarded like `test/live` (RUN_AI_LIVE=1, AI_LIVE_MAX_USD), do not run it.

## Quota rule
Run only the new bench tests/runner and typecheck of touched packages; no full suites, no e2e, no sub-agents.
No live model calls, no DB writes, no server restarts, do not commit.
