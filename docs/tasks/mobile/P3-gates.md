# P3 acceptance gates

Status: 2026-11-15. Branch `feature/p3-4-6q`. These are the two gates that [P3-00-vision.md](P3-00-vision.md) section 8 and
[P3-open-items.md](P3-open-items.md) ("Acceptance gates") said were missing:

1. **The home corpus** (vision section 3.7): real and realistic layouts as geometry-only fixtures; every phase must pass the whole
   corpus. Built as an engine test, runs in CI. Section 1 below.
2. **The performance budget** (vision section 4, "what you see is what loads"): measured numbers for a large home. The engine half
   is a test (triangle and time budgets); the rendering half (fps) can only be measured on a device or in a browser by hand. Section 2.

Nothing here touches a server, a database or the network. The Playwright specs of section 3 are **written, not run**.

## 1. Gate 1: the home corpus

### Run it

```sh
PERF_BUDGET_SCALE=5 pnpm --filter @keyif/scene-engine exec vitest run src/homeCorpus.test.ts   # CI value; drop PERF_BUDGET_SCALE locally
pnpm --filter @keyif/scene-engine typecheck
```

Files: `packages/scene-engine/src/homeCorpus.test.ts` (the invariants), `packages/scene-engine/src/__fixtures__/homeCorpus.ts` (the homes and
the rigid motion). Evim comes from `__fixtures__/evimStairHome.json` (the owner's own home, already in the repo).

### The corpus

| id | home | what it stresses |
|---|---|---|
| a-evim | Evim as is: 9 rooms, 2 levels, a stair; the stair hall is scanned 96 % inside the corridor | real scan data, rotated rooms, a nested pair, winders |
| b-evim-merged | Evim after `mergeRoomIntoZone(Corridor / Hall, Stairs)`, the stair connection re-pointed | zones, the merge result |
| c-flat31 | 3+1 flat: living room with a column, kitchen, bath, WC, corridor, 3 bedrooms | the plain flat, doors and links, an entrance |
| d-open-plan-l | L-shaped open-plan living room with a kitchen and a dining zone, bedroom, bath, hall | non-rectangular floor, zones |
| e-duplex | double-height living room (5.6 m ceiling), upper rooms over 40 % of it, a straight stair | gallery void, void guard, stair void |
| f-villa | 3 levels, a balcony (OUTDOOR), two U stairs (turned balusters, stairwell guard) | OUTDOOR group, stacked stairs, heavy stairs |
| g-unplaced-invalid | flat with a pending block (two unplaced rooms with a session pose), a loose unplaced room, an invalid room with a polygon and one without | unplaced strip, invalid rooms, `sessionBlocks` |
| h-stress17 | 17 rooms on 4 levels, three straight stairs, an L-shaped room | the timing budget |

The synthetic homes are described in an axis-aligned design frame and stored the way a scan arrives: every room has its own local
frame (origin at its minimum corner, an own `rotationY` of -0.15 to +0.15 rad). A fixture that is not valid (a stair that leaves its
room, a zone that does not validate, a stair with an error) throws in the builder, so a broken fixture fails loudly instead of showing up as
an engine finding. The field-room fixtures the task mentioned (`__fixtures__/field`) do not exist in this tree; the corpus uses Evim and the
builder only.

### The invariants (one test per home and invariant)

- **Fixture**: each home has the rooms, placed rooms, stairs, voids, nested pairs, zoned rooms and pending blocks its entry says.
- **homePlan**: every placed valid room has a polygon of 3 or more points, a finite area equal to its own polygon's area, a net area not above it; an invalid room has none; bounds contain every room; doors lie on their wall; the unplaced strip lies right of the bounds and its rooms do not overlap.
- **homeAreaTable**: rows add up to the subtotals; total = INDOOR + CIRCULATION; total <= the sum of the net areas; nested and uncounted rows count 0; **total = the union of the counted floors (computed here with polygon-clipping) minus the stairwell and gallery cuts, within 0.05 m2**; zone sub-rows add up to the scanned net area.
- **homePlanDrawing / planDrawingToDxf**: finite, layers declared, closed outlines have 3 points, no repeated vertex, room areas match their outlines; the DXF parses (the parser of `planExport.test.ts`), every layer, linetype and block reference is declared, closed polylines are closed, handles are unique and below `$HANDSEED`.
- **Dollhouse**: every drawable room is built (none is silently skipped), no NaN in any mesh, indices in range, floors and walls not empty; every stair with a layout has a mesh; floors survive the cuts; same with shared walls.
- **Shell and grounds**: finite, valid indices, one shell per level with a room, the shell never fell back to its approximation, every room lies inside its level's shell, shell under 5 000 triangles.
- **sharedWalls**: bodies finite, 5 to 30 cm thick, with a height and known rooms; intervals point at their bodies.
- **nestedPairs / classifyNesting**: pairs are real (share above 30 %), ordered, on one level, none is missed; the classification agrees with the share.
- **Voids**: rings sane, cuts on the upper level, no void invented for a home without a tall room, a guard rail for every gallery void.
- **homeStairs**: warnings are known codes (`satisfies Record<StairWarningCode, true>`, so adding a code breaks the build until it is listed), no stair error in the clean homes, stairwell is one spike-free ring without redundant collinear vertices.
- **sessionBlocks**: empty for placed homes, one block per scan session otherwise.
- **homeBoxes** (the synthetic contents builder): finite, inside their room's bounds, between floor and ceiling, within the per-level cap, nothing lost (kept + truncated + skipped = in).
- **Purity**: no entry point changes a deep-frozen copy of its input; the DXF is deterministic.
- **Moved copy, all invariants**: every invariant above runs a second time on the rigidly moved copy (cases tagged `moved: `), so a frame bug in a door, a DXF, a shell or a box shows up as a failure and not only as a difference.
- **Rigid motion, comparisons**: on top of that, everything frame independent is compared between the home and a copy moved and turned as one rigid body (theta 0.7 rad, shift 13.7 / -8.4 m: every space pose and every stair `origin` / `direction`): table, plan counts and areas, drawing entities and lengths, dollhouse rooms (identical before the cuts, area equal after) and stairs, shell and grounds, stairs, voids, nested pairs, shared walls, boxes. A quarter-turn case swaps the axes of the room outlines (axis-aligned sizes are only invariant at 90 degrees). Plan bounds, room numbers and DXF coordinates are left out on purpose: `homeViewAngle` wraps at 45 degrees.

### How findings are kept

A case the engine does not meet today keeps its assertion and is listed in `FINDINGS` (key `homeId:invariant`, with the observed numbers) and
runs as `it.fails`: the gate stays green and the finding stays visible. The day the engine is fixed the case turns red ("expected to fail but
passed"); the entry is then deleted. Never weaken an assertion to make a case pass. Today: finding F1 (the stairwell opening is not frame
independent) and F2 (a repeated vertex in a drawing); the numbers are in the file and in the 2026-11-15 report to the orchestrator.

### Add a home

Add a builder to `homeCorpus.ts` (rooms through `makeSpace`, stairs through `straightAt` / `uStairAt`, which reuse the parameters of
`roomStairTestKit.ts`), add an entry with its `expect` counts to `corpusHomes()`. Real scans: only geometry (the RoomPlan JSON of rooms),
from homes whose owners agreed (vision 3.7); run files stay outside the repo (`tools/p3/README.md`).

## 2. Gate 2: the performance budget

### Thresholds (from the sources, not invented here)

| What | Threshold | Source |
|---|---|---|
| Phone floor | 30 fps in Low Power Mode | vision section 4 |
| Low Power Mode, level stage, 17 x 150 data, orbiting | p50 >= 29 and p10 >= 25 fps | furniture-boxes spec section 4 (as CV3-02) |
| Normal mode | p10 >= 45 fps | same |
| Furniture boxes | at most 400 per level, 12 triangles each (4 800), one draw call per room with boxes, `frameloop="demand"` unchanged | same |
| Shell | under 5 000 triangles; baked home under 15 000; a 17-room 4-level home builds in under 50 ms on a desktop | P3-3e overview spec, asserted in `homeShell.test.ts` |
| Building view | merged exteriors only, no interiors downloaded | vision section 4 |

### The engine half (automatic)

`homeCorpus.test.ts` holds a triangle report and a timing budget. It prints `[homeCorpus triangles]` lines (shell, rooms, stairs, guards per home;
run with `--reporter=verbose` to see them) and asserts the shell stays under 5 000 triangles on every home. The 17-room home is timed per entry point
(best of 5 after a warm-up on a fresh copy; budgets about 5 to 10 times the measured worst; scaled by `PERF_BUDGET_SCALE` in CI). Measured on the
author's Mac, in ms: homePlan (4 levels) 18 to 26, homeAreaTable 6, drawing + DXF 62 to 135, homeDollhouse 6 to 11, shell + grounds 4 to 9, homeBoxes 0.2.
These say the engine is not the bottleneck. They say nothing about frames.

Observation for the budget talk: in the corpus a U stair with turned balusters and a stairwell guard (the seed's U preset) is **16 292 triangles**
(two in the villa: 32 584, against a shell of 205 and rooms of 2 340). The 15 000 "baked home" budget has no line for stairs; decide whether railings
get a level of detail before the phone sees a villa.

### The rendering half (by hand)

What the tools can and cannot tell (read from `apps/web/src/embed/PerfMeter.tsx`, `rendererStats.ts`, `HomeDetailPage.tsx`):

- `?perf=1` on the **home page** shows a box at the top left: `N fps · p50 X · p10 Y`. It counts `requestAnimationFrame` callbacks on its own loop in
  1 s buckets over a rolling **20 s** window (`PERF_WINDOW_SEC`); a gap of 2 s or more (tab hidden, loop paused) drops that bucket; p10 is the
  slow tenth of the window (nearest rank). It updates every second. So a reading is only complete after 20 s of the same activity.
- It counts callbacks, **not rendered frames**. With `frameloop="demand"` (both home canvases use it) an untouched scene reads about the display rate while nothing is drawn.
  **Orbit or drag continuously during the whole window**, or the number is meaningless.
- **Draw calls and triangles do not show up on the home page**: the box appends them only when `rendererStats.current` is filled, which only
  `RendererInfoProbe` does, mounted by the editor viewport, dev server only (`MODE === 'development'`). The home canvases have no probe. So the table's
  draw-call and triangle columns stay empty until a probe is mounted there (about ten lines in `HomeOverview` / `HomeDollhouse` under `?perf=1`;
  not done, it is code). Until then use the engine-side triangle counts above for triangles and leave draw calls "n/a".
- `?boxes=0` turns the furniture boxes off (the A/B switch). The overview stage can be deep-linked: `?stage=out|level|room&level=<id>&room=<id>`.
- The app's WebView opens `/embed/home/:id?v=...` and the browser fallback drops the query, so the meter cannot be reached from inside the app; the phone is
  measured in **Safari** against the dev server (numbers may differ from the in-app WebView; say so in the table).

### Protocol

Prepare (once):

1. Seed the data. The 17 x 150 stress home is what the thresholds name and it exists in no database: `seedStressHome(request, customer)` in
   `apps/web/e2e/homeSeed.ts` builds it through the API (written, not run; the owner's own account can also be used with his real home).
   Also seed the plain two-level home (`seedTwoLevelHome`) for a small-home baseline.
2. Start the dev stack of this window (see the roomplan window services note: API 3210, web 5383). For the phone the web server needs the allowed host:
   `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=<mac host name> WEB_DEV_PORT=5383 WEB_DEV_API_PROXY=http://localhost:3210 pnpm dev --host` in `apps/web`.
3. Sign in on the device or browser as the seeded user. Close other tabs and apps. Phone: charge above 50 %, screen brightness fixed, same Wi-Fi.

For **each** row of the table (home, view, stage):

1. Open `http://<host>:5383/homes/<id>?perf=1` (add `&boxes=0` for the "off" rows; add `&stage=level&level=<id>` or `&stage=room&room=<id>` for a stage;
   the classic 3B tab is the tab "3B").
2. Phone only: set Low Power Mode as the row says (Settings, Battery) and wait a minute for the temperature to settle. Note the device model and iOS version.
3. Wait for the picture to be complete (boxes loaded), then orbit/drag **continuously** for 20 s, reading the box at the end. Repeat for **three** windows
   and write the three p50 / p10 pairs; the row passes on the **worst** window.
4. Desktop Chrome: same URL; also record once with DevTools Performance and "CPU: 4x slowdown" as a rough proxy for a mid-range phone (a proxy, not evidence of the
   phone budget). Close DevTools for the real reading (an open panel lowers fps).
5. Write the numbers into the table below and mark each cell against its threshold. A pass needs all three windows.

### Table to fill in

Thresholds (furniture-boxes spec, phone only): Low Power p50 >= 29 and p10 >= 25; normal mode p10 >= 45. The spec sets none for desktop Chrome: read those rows as a comparison with the phone, not as pass or fail (a desktop floor of p10 >= 45 at 60 Hz is a proposal, not from a spec). Draw calls and triangles stay empty until a probe exists
(see above); the engine-side triangles are in the second table.

| home | view | stage | boxes | device / mode | fps p50 (w1 / w2 / w3) | fps p10 (w1 / w2 / w3) | draw calls | triangles | pass |
|---|---|---|---|---|---|---|---|---|---|
| 17 x 150 | overview | level | on | iPhone Safari, Low Power | | | n/a | | |
| 17 x 150 | overview | level | off | iPhone Safari, Low Power | | | n/a | | |
| 17 x 150 | overview | level | on | iPhone Safari, normal | | | n/a | | |
| 17 x 150 | overview | level | off | iPhone Safari, normal | | | n/a | | |
| 17 x 150 | overview | out | n/a | iPhone Safari, Low Power | | | n/a | | |
| 17 x 150 | overview | room | on | iPhone Safari, Low Power | | | n/a | | |
| 17 x 150 | classic 3B tab | level | on | iPhone Safari, Low Power | | | n/a | | |
| 17 x 150 | classic 3B tab | level | off | iPhone Safari, Low Power | | | n/a | | |
| 17 x 150 | overview | level | on | Chrome desktop | | | n/a | | |
| 17 x 150 | overview | level | on | Chrome desktop, CPU 4x | | | n/a | | |
| 17 x 150 | overview | out | n/a | Chrome desktop | | | n/a | | |
| 17 x 150 | classic 3B tab | level | on | Chrome desktop | | | n/a | | |
| Evim (owner's home) | overview | level | on | iPhone Safari, Low Power | | | n/a | | |
| Evim | overview | out | n/a | iPhone Safari, Low Power | | | n/a | | |

Engine-side triangles (fill from `[homeCorpus triangles]`; rerun when the engine changes): 

| home | shell | rooms | stairs | guards |
|---|---|---|---|---|
| a-evim | 159 | 2 144 | 462 | 0 |
| e-duplex | 79 | 1 074 | 106 | 108 |
| f-villa | 205 | 2 340 | 32 584 | 0 |
| h-stress17 | 257 | 3 258 | 318 | 0 |

The gate is met when every fps row passes, the shell and boxes stay inside the triangle budgets, and the owner has the table. Until the table is filled the
gate is **not met**; the engine half is met.

## 3. Browser specs (written, not run)

`apps/web/e2e/`: `homeSeed.ts` (the seeding helper), `home-page.spec.ts`, `home-plan-export.spec.ts`, `home-stair-editor.spec.ts`,
`home-nested-and-blocks.spec.ts`. They follow the style of the existing specs (fresh user per test through the API, `keyif.auth` in localStorage, role and
test-id selectors, no sleeps, waits on responses and downloads). Run on the e2e database and ports of this worktree only:
`pnpm --filter @keyif/web exec playwright test e2e/home-*.spec.ts` with the e2e stack up.

Seeding uses only routes that exist: `POST /auth/register`, `POST /users/me/plan`, `POST /homes/capture/rooms`, `POST /homes/:id/connections`,
`PUT /homes/:id/capture-layout`, `GET /homes/:id`. **Unverified**: the consent version (4), the plan code, that `capture-layout` leaves unlisted spaces
alone (all are listed), the capture categories of the stress seed, the save of the seeded stair without a solid conflict, the exact Turkish labels (read
from `tr.json`, not rendered), the `Genişlik artır` stepper name. The first run settles them; a seeding failure prints the status and body.
