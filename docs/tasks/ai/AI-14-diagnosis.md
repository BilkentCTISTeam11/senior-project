# AI-14 diagnosis: FULL_ROOM proposal ignored the brief's layout (phone test 2026-11-02)

Read-only diagnosis. No source change. Scratch evidence: `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/c64d75fc-c2ba-43ae-a70f-78a4fe4fef33/scratchpad/ai13-diag/`.

## 1. What is stored

- Operation `prop-807e6881-…` (ai_calls: brief 1789, selection 1847, relations 1985 µUSD); receipt `01a19dc0-5b5f-734c-87ba-cdf5f15406a3`;
  design `01a19dbb-3195-…`, room `01a19dbb-3178-…` (8 vertices, openings o1 E window 1.45 m, o2 E balcony door, o3 W window 1.2 m,
  o4 entrance door wall 6, o5 WC opening wall 5).
- Stage outputs are **not persisted** (only the final `proposal_json`). Brief slots are recoverable from `slots`: kitchen slots s3–s9
  `CATEGORY_EMPTY`, s21 portmanto `TOO_MANY_SLOTS`, **perde count 3** for 2 windows.
- Reconstruction: two live A5 relations calls with the production prompt (`relations.live.ts`, key via `test/live/guard.ts`), then
  offline `solveLayout` (`c-solve.ts`, $0). Cost: r2 = 1 833 µUSD (measured); r1 not captured (same prompt, ≈1 800–2 000 µUSD).
  Total ≈ $0.004.
- Both samples: no `facing` at all; sofa `zone z-sw` (r1) or `against 2 + z-sw` (r2); TV `against 2` (r1) or `against 3` (r2);
  table `centeredOn z-right` (r1) / `centeredOn z-ne` (r2, = live position 7.30/1.43). Hypothesis V1 (sofa `against 3, z-sw`, TV
  `against 2`) reproduces the live result: TV at 4.87/5.47, curtain on o3 `NO_FIT ITEM_OVERLAP`, third curtain `WINDOW_FULL`.

## 2. Root causes

**(a) Zones.** `room-summary.ts:34-48` builds 8 bbox halves/quadrants and keeps only those fully inside the polygon (`:46`). Here
z-left, z-top, z-nw vanish; there is no centre zone even for rectangles. "Middle, between kitchen and living" is inexpressible, so
the model puts the table in a quadrant centre (`candidates.ts:77-79`). Corpus: 8 of 39 eval rooms lose zones (h1, c01, c02, c16 has
**0**, c17 3, c22, c30, c35 3). `roomSummary` walls (`:61`) carry only `position`/length, no coordinates or compass mapping, so
"north/west" in the brief maps only through top/left guesses (walls 0, 4, 6 are all `top`; 3, 5, 7 all `left`).

**(b) Sofa/TV facing.** Model side: neither sample emits `facing` (vocabulary `common.ts:33` is only an example). Solver side: the
R1b focal rule and kind pairs apply only to *free* items (`effective.ts:142-145`, `hasPositionalField` `:98-102` counts `against`),
so a TV with `against` keeps the wall-midpoint-first sample order (`candidates.ts:472`); facing is just a late score term
(`scoring.ts:290`). V2 (both `facing` added) moved the TV only 4.87 → 4.27. e9c0 corpus: 39/39 TV `facing` relations also carry
against/centeredOn, so R1b never fires. Also the 3.12 m west wall cannot take a 1.88 m sofa beside its 1.2 m window (0.9 + 1.02 m
clear), so `against 3` falls back to a corner pose under the recess.

**(c) Curtains.** `slots.ts:151` only checks "has a window"; the brief's count 3 is never clamped to window capacity.
`code-placed.ts:71-76`: o1 takes one (span 1.75 < 2×1.69) → third `WINDOW_FULL` (`pipeline.ts:836-841`). o3's curtain is solved
after the larger sofa (`solve.ts:1399-1406`, area order); the sofa pushed to the wall-3 corner intrudes into the curtain span
(window ±0.25 m) → `NO_FIT ITEM_OVERLAP`, and code-placed items never trigger the repair (`pipeline.ts:965-967`). The window-front
rule (`candidates.ts:486-500`) protects only the window width, not the curtain span. 28/497 e9c0 captures have a curtain `NO_FIT`.

**(d) Layer header price.** `aiReview.ts:134` makes FLOOR/WALL finish rows with `unitPrice` = per-unit price and `itemIds: []`;
`rowTotal` (`aiReview.ts:306-310`) returns `unitPrice × 1`; `AiReview.tsx:266-271` sums that into the header (₺180 per m², ₺410
per **litre**). The server already has `cost.surfaceLines` (50.58 m² → 9 104.4; 15.2 L → 6 232), used only by the footer total.

## 3. Minimal fixes and eval effect

1. **Zones:** keep a zone when ≥ 60 % of it is inside and clip it to the polygon (solver uses `pointInPolygon`), add `z-centre`
   (middle third). Add compass labels (`top=north`, `left=west`) and wall endpoints to `roomSummary`. Replay e9c0 is unchanged by
   construction (captured zone polygons) — run `--expect-identical` as a no-regression proof; the effect needs a live hard-suite run
   on the 8 non-rectangular rooms.
2. **Facing:** prompt rule "seating faces the TV unit; give both `facing`"; solver: for a focal item with a named wall and a
   placed seat, order wall samples by projection of the seat axis before `wall.length/2`. Measurable on $0 replay: 39 TV relations
   move; gate with `--gate` and judge renders.
3. **Curtains:** clamp the curtain slot count to `codeRelations` capacity in `planSlots` (honest note instead of `WINDOW_FULL`), and
   rank FLOOR samples that intrude into a curtain span last (same treatment as `inFront`). Replay: the 28 `NO_FIT` cells should
   drop; check placed-count gate.
4. **Price:** in `buildReview`, take the row total from `proposal.cost.surfaceLines` (productId + target) and show
   "₺180/m² × 50.58 m²" (reuse `SurfaceCostLines` of `CostSheet.tsx`). Web unit test only.

**Fixture:** add `room-document.json` as `hard-rooms/h4-giris-girintili.json` + the brief to `hard-briefs.json` (unscored probe), a
`room-summary` spec asserting its zones, a `code-placed` spec (3 curtains → 2 relations + 1 full), and a scene-engine test from V1
(sofa `against 3` + curtain on o3 must both place). One live hard run with `AI_EVAL_CAPTURE_LAYOUT=1` then makes it $0-replayable.
