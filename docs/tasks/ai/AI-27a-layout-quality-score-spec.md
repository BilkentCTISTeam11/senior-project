# AI-27a: layout quality score, benchmark rooms, sketch sheet

Rulebook: `AI-27-interior-design-rulebook.md` (sections 2-4, 6). Branch `feat/ai-chat`. Goal: measure layouts the way
an interior designer would, before changing the solver (AI-27b archetypes/scoring in search, AI-27c prompt).

## 1. Score (pure, `packages/scene-engine/src/quality/`)
- `scoreLayout(room, scene, products, opts?) -> { valid, score 0-100, hardFails[], checks[{id, penalty, detail}] }`.
- Implement the hard fails (4.2) and the soft checks (4.3) that are computable from current data (room polygon,
  openings with swing, items with pose, catalogue dims/category). Checks needing unknown data (outlets, screen size
  when absent) are skipped and listed as `skipped`. Room type: from the room/design if present, else inferred from
  anchor categories.
- Use effective item sizes (`itemDims`/`effectiveProduct`), never raw product lookups (itemDims guard).
- Unit tests per check with tiny hand-built rooms (pass and fail case each).

## 2. Benchmark rooms (`packages/scene-engine/src/quality/benchmark/`)
- The 28 rooms of rulebook section 6 as JSON fixtures (room + openings + furniture list with catalogue-like dims).
- Offline runner: for each room, generate the layout with the existing engine using a deterministic relation set
  (reuse the code-default relations the pipeline uses when the model gives none, or a fixture answer per room),
  score it, write `out/benchmark/<runId>/results.json` and a summary table (per room: score, hard fails, top 3
  penalties; overall mean). `pnpm --filter @keyif/scene-engine benchmark:layout`.
- A vitest "floor" test asserts no regression below a stored baseline (`baseline.json`, updated deliberately with
  `UPDATE_LAYOUT_BASELINE=1`).

## 3. Sketch sheet
- The runner also writes `out/benchmark/<runId>/index.html`: one top-down SVG per room (walls, door swing arcs,
  windows, item footprints with labels and facing arrows, rug translucent), its score and failing checks. Static,
  no external assets.

## 4. Live proposals
- The API propose pipeline computes the score for the final layout and stores it in the proposal receipt / layout
  capture metadata (no schema migration if receipt JSON can carry it; else report). Log, don't block.

## Checks
Run only the new quality tests and the benchmark command; the orchestrator runs full suites. No live model calls,
no DB writes, do not commit.
