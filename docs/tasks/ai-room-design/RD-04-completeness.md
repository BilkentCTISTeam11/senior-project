# RD-4: whole-room completeness (env `AI_ROOM_COMPLETENESS`, off | on, default off)

## Problem
An empty living room asked for "Japandi salon" came back with 6 slots (sofa, coffee table, rug, floor, 2 wall lights, 2 plants): no wall
finish, TV unit, armchair, curtain, floor lamp or ceiling light. The brief prefix says maxNewItems is "an upper limit, not a goal ...
most rooms need far fewer". Also a 4.0 x 2.8 m rug ended NO_FIT in a T-shaped room whose arms are 2.6 m deep.

## Change (FULL_ROOM only, flag on; flag off is byte-identical)
- `ai/propose/room-core.ts`: `ROOM_CORE` per room type (LIVING, BEDROOM, DINING, OFFICE, STUDY, ENTRANCE, HALLWAY; kitchen, bath etc. have
  no core). Every `add` slug is a catalogue leaf (spec test). An entry is satisfied by existing items, pinned products, planned slots
  (finishes by planned/pinned surface target). Wall and floor finish, ceiling light (`plafonyer`, else `avize-sarkit`), curtain (only with a
  window), floor lamp, TV unit, armchair (`berjer`, else `koltuk`).
- Prompt: `briefPrefix({ complete: true })` swaps the "far fewer" rule for COMPLETE ROOM rules and appends a static core table; the block-1
  data adds `furnishing: "complete"` and `unavailableCategories` (leaf categories with no live product, from `catalogueCategories`).
  `briefPrefix()` is unchanged.
- `backfillCore` (pipeline, after `trimBrief`, before `planSlots`): appends each missing core category as an unnamed, non-mustHave,
  priority 2 slot. Limits: `maxNewItems` (minus pinned) and `AI_MAX_NEW_ITEMS`, `MAX_BRIEF_SLOTS`, `capacity.floorItems` (planned floor
  objects + pinned; existing furniture is already subtracted inside `usableFloorM2`, so it is not counted again), no curtain without a
  window, doors/windows never added. A category with no live product is replaced by the next `add` option or skipped (empty categories
  such as `yan-sehpa` in a local catalogue are never backfilled). Dining chairs are added as a group (4, at least 2).
- Trace: `ProposalTrace.completeness` on the 'hard-check' event: `{ added: [{category,count}], skipped: {...counts}, rugsFiltered }`.
- Fix B: `roomRectFit(room)` (0.1 m occupancy grid + prefix sums, either orientation) and `filterRugsThatFit`: in `fetchCandidates` the
  strict and relaxed pools of a `hali` slot drop rugs whose footprint + 0.3 m per side does not fit; no fitting rug keeps the pool.
  Other floor categories are untouched (clearances make a generic footprint test risky).

## Cost and time
Worst case per call (Haiku 5.5, `typicalInputTokens x 1.5` + max output): brief 2.47k micro-USD (about 2.57k with the longer prefix),
selection for 14 slots 3.04k (18 slots 3.28k), relations 2.53k; first attempts ~8.1k of the 30k cap. No cap changed. Recommendation:
raise the brief's `typicalInputTokens` (2800) to about 3500 when the flag is on (not done).

## Tests
`room-core.spec.ts`: table slugs, prefix off/on, data block, backfill (empty living room, existing/pinned, no window, limits, empty
categories, dining chairs), rug fit (T-room, fallback).

## Follow-up: placement and look (same flag)
- Floor lamp (`lamp-default.ts`, applied in `arrangeAndSolve` right after the parsed relations, FULL_ROOM + flag on): a `lambader` (or
  FLOOR_LAMP fixture) whose relation has no against/beside/under/above/onSurface/centeredOn/onWindow/destination gets `beside` the main
  seating piece (sofa > armchair; planned before existing) on the first free side (right, then left), gap 0.1 m, its zone and facing
  kept; without seating, `against` the wall nearest its zone (a wall with an opening only as a last choice).
- Living-room rugs (`selectRugs`, in `fetchCandidates`): among rugs that fit the room, longer side >= max(1.9 m, 0.8 x sofa width of an
  existing or pinned sofa) and shorter side >= 1.4 m; a step that would empty the pool is skipped. Bedrooms unchanged.
- Wall paint (`style-ranking.ts` `paintTerm`): with AI_STYLE_RANKING=on, the flag on, a LIGHT palette or japandi/minimalist/sandinavyan
  style and no user colour wish, a WALL paint scores up to +2 for lightness >= 0.82 and down to -2 for chroma above 0.12 (read from the
  candidate's existing `paintHex`; no query or migration change). Style weight is 7, so the term only reorders paints.

## Follow-up: robustness of re-runs (same flag)
- `dropUnavailableSlots` (room-core.ts): before the core backfill, unnamed brief slots whose category has no live product
  (`catalogueCategories` known) are removed, so no UNPLACED NO_MATCH/CATEGORY_EMPTY row and no empty slot; named slots stay.
- `selectionParserTolerant` (stages/selection.ts): selection only ever sends slots with candidates. A slot the model omitted, repeated,
  invented or answered outside its list no longer fails the call when >= 70 % of the slots carry a valid pick: the rest get the middle
  candidate of their list (base variant, reason OTHER; the pool is price-ordered, so the middle is the neutral choice).
- Relations: `a5MinUsableShareTolerant` (a third instead of half) and `forgottenDefaults` (lamp-default.ts): items with no relation get
  against a free wall (wall furniture, floor decor), a rug goes under sofa/armchair + coffee table; lamps use `lampDefaults`. Seating
  list of `lampDefaults` is filtered to seating categories.
- Trace `completeness` gains `droppedUnavailable`, `selectionFilled`, `relationsDefaulted` (counts).

## Follow-up: stranded lamp and misfiled tables (same flag)
- `lamp-guard.ts` `guardFloorLamps`: after the final solve (every route), an AI floor lamp > 0.9 m from all seating and > 0.5 m from all
  walls is moved beside the main seating (either side, behind its front edge), else into the corner nearest the seating; spots that
  overlap a floor item (rugs excluded), leave the room or sit at an opening are skipped; no spot = the lamp stays. Trace: `lampsMoved`.
- `lampDefaults` now also drops the model's `zone` when it adds its anchor (a zone that does not contain the sofa's side fights it).
- `SIZE_ENVELOPES` / `filterBySizeEnvelope`: sehpa <= 0.55 m high and <= 1.5 m long, yan-sehpa <= 0.75 m, tv-unitesi <= 0.9 m, applied in
  `fetchCandidates` before the rug rules; a pool where none fits is kept.
