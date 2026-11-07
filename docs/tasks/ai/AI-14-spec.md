# AI-14: phone-test round 2 fixes (layout zones, TV facing, curtains, finish prices, sticky Propose, optional budget)

Status: draft rev 1 (2026-11-02). Diagnosis with file:line evidence: `AI-14-diagnosis.md`. Owner notes in the phone-test
artifact (F7–F11). Owner room (9.73 × 5.70 m, NW entrance recess) is the reference case.

## F9a Zones for non-rectangular rooms (API `apps/api/src/ai/propose/room-summary.ts`)

- Today a bbox half/quadrant zone survives only if fully inside the polygon; there is no centre zone. Owner room loses
  z-left, z-top, z-nw; 8/39 eval rooms lose zones, c16 has none.
- Change: zone polygon = bbox rect ∩ floor polygon (clip; keep the largest piece when the clip splits); keep it when the
  clipped area ≥ 60 % of the rect area. Add `z-centre` (middle 50 % × 50 % of the bbox, same clip rule). Zone ids stay
  stable strings; candidates use the clipped polygon (centre = clipped centroid, sampled points must be inside).
- `roomSummary`: add for each wall its endpoints (rounded) and a compass label (top=north, right=east, bottom=south,
  left=west) and say so once in the prompt: "north = top of the plan". Prompt prefix hash and brief cache change.
- Tests: room-summary spec for the owner room (z-left, z-top, z-nw, z-centre present; inside polygon); rectangle rooms
  unchanged except the added `z-centre`.

## F9b Seating faces the TV (prompt + `packages/scene-engine/src/layout`)

- Prompt (relations stage): seating group items and the TV unit always carry `facing` to each other; TV `against` the
  wall opposite the main seat when one is named.
- Solver: when a TV/media item has `facing` (or a pairing) to a seat that is already placed, generate wall candidates
  on the seat's facing axis first (projected onto the TV's wall, clamped to free span) before the wall-midpoint order,
  even when `against`/`centeredOn` is present (R1b extended). Seat-first order: if the TV is larger in solve order,
  defer the TV until its seat is placed when both are in the same group.
- Tests: scene-engine case from the diagnosis (sofa against wall 3 in z-sw, TV against wall 2) → TV centre within
  0.5 m of the sofa axis projection; existing fixtures green.

## F10 Curtains on every window (API `slots.ts`, `code-placed.ts`, scene-engine candidates)

- Cap the curtain slot count at the number of windows (and balcony doors when the brief names them) that can take a rail;
  extra requested curtains are dropped silently (no "WINDOW_FULL" noise for a count the room cannot hold).
- Distribute one curtain per window in window order; a second curtain on the same window only when the brief asks for
  pairs and the rail span fits both.
- Floor candidates that intrude into a curtain rail span (rail width × 0.15 m depth in front of the wall) rank last, like
  the existing window-front rule, so large furniture does not take a window's curtain zone first.
- Tests: owner room → 2 windows → 2 curtains placed, 0 WINDOW_FULL; replay gate no worse on placed count.

## F11 Finish rows show area totals (web `apps/web/src/editor/ai/aiReview.ts`, `AiReview.tsx`)

- Floor/wall/ceiling finish rows take their total from `proposal.cost.surfaceLines` (match productId + target) and show
  "₺180/m² × 50,6 m²" (or "/L × litre" for paint), reusing the `CostSheet` surface line formatter. Layer header sums
  these totals. Fallback when no surface line matches: unit price with the unit suffix, never a bare number.
- Test: unit test with a surface line → header equals the line total.

## F7 Sticky Propose button (web editor AI form, mobile WebView too)

- The AI form's primary action row (Öner + mode-specific secondary) is a fixed footer of the sheet/panel: content
  scrolls, footer stays, keyboard-safe (visualViewport on mobile web), safe-area padding. Reuse the `data-sheet-footer`
  mechanism from AI-12 F1 where the form already lives in `Sheet`.
- Test: component test that the button is outside the scroll container; e2e spec note (mobile viewport, long brief).

## F8 Budget optional

- Propose with no price range is valid end to end: web form does not require it and shows no extra hint; DTO fields
  optional (check `ProposeDto`); pipeline uses no budget cap (or the existing default) and the review shows no budget
  bar when none was given. Test: API spec without budget → 201; web form submits without budget.

## Out of scope

Kitchen catalogue content, slot cap for portmanto (TOO_MANY_SLOTS stays), interior/L walls (ClickUp z8tj1hu3jb), other
modals' sticky buttons (ClickUp z8tj1hu5pm).

## Validation

- Unit/spec suites: api, scene-engine, web all green (no grep filtering; read the summary lines).
- e9c0 replay `--expect-identical` for the parts that should not change, then `--gate` for F9b/F10 ($0).
- Owner room added as `hard-rooms/h4-giris-girintili.json` + brief probe; one live hard-suite run on the 8
  non-rectangular rooms + h4 with `AI_EVAL_CAPTURE_LAYOUT=1` (estimate ≤ $0.10 from the $50 test allowance).
- Phone/web: artifact steps 21–22.

## Rev 2: review resolution and owner decisions (2026-11-02) — overrides the sections above

Architect review: `AI-14-spec-review.md` (approve with changes). Owner decisions:

- **D1 No budget (F8):** "Tasarımda iyi gördüklerine göre seçsin; mimarlık bilgisine göre ideal olanı arasın." Without a
  price range: no unit budgets, no BUDGET_TOO_LOW, no budget-driven downgrade; brief prompt gets no budget block; the
  selection prompt says "no budget was given: pick the candidate that best fits the brief, style, palette, room size and
  function, as an interior architect would; price is not a criterion (neither prefer cheap nor expensive)". Request
  `priceMin/priceMax` optional (both or none); `proposal.band` nullable in contract + fixture; review shows total only,
  no budget bar. With a budget, behaviour is unchanged.
- **D2 Compass:** north = top of plan, south = bottom, east = right, west = left (consistent with the room draft).
- **D3 Curtains:** one curtain per window. Balcony doors are out of scope.

Review items adopted:
1. F9a: zone = largest axis-aligned rectangle inside the polygon within the quadrant/half, kept when ≥ 60 % of it;
   zones stay convex rectangles. `z-centre` = middle third × third of the bbox, same rule. `centre`/`polygonCentre`
   byte-identical for rectangles; `--expect-identical` replay must pass. Test `zonesOverlap` cohesion with z-centre.
2. F9a: wall endpoints + compass labels only in the relations stage summary; the brief stage keeps its current summary
   so `briefCacheKey` keeps hitting. Zone snapshot for all 39 eval rooms (lost before/after) in the evidence doc.
3. F9b: "TV waits for seat" only when the seat has a positional field; preferred point = seat facing ray ∩ TV wall,
   fallback perpendicular projection; fed as a preferred candidate point + score term; model fields never overridden.
   Tests: deferred seat does not push TV to the end, relaxWallPose unchanged, TV places when its seat is NO_FIT.
   Prompt: seating and TV carry `facing`.
4. F10a: clamp curtain slot count to window count in `planSlots` before selection; dropped extras recorded in
   `dropped` with an honest reason (not WINDOW_FULL); unit spec.
5. F10c: curtain-span ranking only for windows with an `onWindow` relation in this solve; wall branch and free-floor
   samples; `--gate` replay, expect curtain NO_FIT below 28/497.
6. F11: row totals from the client's `next.surfaceLines − current.surfaceLines`, key `productId:variantId:target`
   (accent walls via `wallIndexes`); unselected row → 0; show "₺180/m² × 50,6 m²" / "/L".
7. F7: `data-sheet-footer` sticky footer inside the scroll container (AI-12 pattern), submit stays inside `<form>`,
   remove the stale "NOT sticky" comment; Android WebView manual check.

Commit order: (1) F11 web, (2) F7 web, (3) F9a API, (4) F10a API, (5) F9b, (6) F10c, (7) h4 fixture + live hard run
(≤ $0.10), (8) F8 API + contract + web.

### D1 update (owner, 2026-11-02): design quality first, with or without a budget

"Bütçe varsa da her zaman iç mimar gözüyle seçecek ama eğer bütçe aşılmışsa ancak o zaman belli kısıtlamalara gidebilir."
- Selection always picks the candidate an interior architect would find ideal for the brief/style/room; the selection
  prompt no longer steers toward a per-slot target price ("price near unitBudgetTry" goes).
- With a budget: candidates may still exclude items that alone exceed the whole budget's sensible ceiling, but per-slot
  shares no longer pre-filter good options. After selection, only if the total exceeds the budget, the existing
  deterministic downgrade runs (least important slots first, cheapest acceptable alternative), then BUDGET warnings as
  today. BUDGET_TOO_LOW stays for impossible budgets.
- Without a budget: as D1 (no downgrade, no budget bar).
- Validation: replay/live numbers report over-budget rate and mean total vs band before/after on the eval suite.
