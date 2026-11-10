# AI-14 validation (API / scene-engine parts)

Spec: `AI-14-spec.md` (rev 2 overrides). Diagnosis: `AI-14-diagnosis.md`. Review: `AI-14-spec-review.md`.
Baseline before part (3) at `e7d051e8`: api `vitest run` 105 files / 1508 tests, scene-engine 48 files / 866 tests, all green.

## Replay corpus note

`--expect-identical` on `e9c0-*` fails at HEAD **before any AI-14 change** (22/497 byte-identical; the solver has moved on since
the e9c0 capture: E9d-E10e). The newest corpus `e10e-*` reproduces at HEAD: 486/486 byte-identical, deterministic 486/486, exit 0
(dist `index.cjs` sha256 `809ffb36ade83ea2`). So `--expect-identical` runs on `e10e-*`; the e9c0 numbers are kept for the
curtain baseline only. At HEAD (before AI-14) e9c0 already shows curtain `NO_FIT` 9/497 (the captured arm: 28), e10e-* 10/486.

## (3) F9a zones + relations-only room summary

- `serverZones`: a bbox half/quadrant fully inside the polygon is kept byte-identical; otherwise the largest axis-aligned rectangle
  inside both it and the polygon (rectilinear: exact over vertex coordinates; with a diagonal edge plus a 1/12 grid), kept when it
  covers >= 60 % of the rectangle, rounded inwards to the cm. New `z-centre` = middle third x third, appended last (spot order
  `SPOT_ZONE_ORDER` unchanged). Owner room: 2 ms.
- `roomSummary(room, { plan: true })` (relations stage only) adds per wall `compass` (top=north, right=east, bottom=south,
  left=west; D2) and `fromM`/`toM`. The brief stage keeps the plain summary: brief prefix and brief messages unchanged, so
  `briefCacheKey` keeps hitting (pinned brief hash `e86b9806…` unchanged). The relations prefix gains one compass/zone line
  (not pinned; relations calls are not cached by the eval brief cache).
- Tests: new `room-summary.spec.ts` (6): rectangle zones byte-identical + `z-centre`; owner room zones; all zones inside and >= 60 %;
  diagonal room has zones; `z-centre` overlaps every half/quadrant (so `zonesOverlap` cohesion accepts it); plan vs brief summary.
  `pipeline.spec` L-room spot test updated: zones `z-left z-nw z-sw` -> `z-left z-ne z-nw z-sw z-top`, still 4 spots placed, no overlap.
- Suites: api 106 files / 1514 tests green; scene-engine unchanged (no source change). `tsc` api clean.
- Replay `layout-replay e10e-ta e10e-tb e10e-v e10e-hs --gate --expect-identical`: 486/486 byte-identical, exit 0 (the replay
  uses the captured zone polygons, so this is the no-regression proof only; the effect needs the live run of part 7).

Zone snapshot, 38 eval rooms (3 hard + 35 hard-suite), the 8 half/quadrant zones (h4 added in part 7):

| room | vertices | lost before | lost after | z-centre |
|---|---:|---|---|---|
| h1-acik-plan | 6 | z-right z-bottom z-se | z-right z-bottom z-se | yes |
| c01-l-salon-kolon | 6 | z-right z-bottom z-se | z-right z-bottom z-se | yes |
| c02-u-mutfak-beyaz-esya | 8 | z-left z-right z-nw z-ne | - | yes |
| c16-t-sekil | 8 | all 8 | z-left z-right z-bottom z-sw z-se | yes |
| c17-cokgen-cumba | 8 | z-left z-right z-bottom z-sw z-se | - | yes |
| c22-en-kitchen-diner | 6 | z-right z-bottom z-se | z-se | yes |
| c30-irregular-5gen | 5 | z-right z-bottom z-se | z-se | yes |
| c35-l-yatak-kolon-giyinme | 6 | z-right z-top z-bottom z-ne z-se | z-right z-ne | yes |

Total: rooms losing a zone 8 -> 6; zones lost 34/304 -> 15/304; `z-centre` present in 38/38. Owner room: before lost z-left,
z-top, z-nw; after loses only z-nw (largest inscribed rectangle 48 % of the quadrant, below 60 %).

## (4) F10a curtain clamp in `planSlots`

- `planSlots` clamps the merged `perde` count to `curtainWindows(room).length` (D3: one curtain per window) before selection, so no
  query or budget share goes to a curtain that would be dropped. Each extra instance is reported as a dropped slot with the new
  unplaced code `ONE_CURTAIN_PER_WINDOW` (API `UNPLACED_CODES`; never `WINDOW_FULL`). **Web follow-up:** locale keys
  `editor.ai.unplaced.ONE_CURTAIN_PER_WINDOW` (tr suggestion "Her pencereye bir perde: fazlası eklenmedi") are not added here
  (apps/web is owned by the web agent).
- `WINDOW_FULL` stays for real capacity limits (window already curtained, span shared, curtain wider than its wall).
  The code-placed pair rule (`2w <= span`) is unchanged but a brief can no longer request a pair.
- Tests: `slots.spec` (clamp + one dropped row per extra; owner room 3 asked -> 2 planned, 1 dropped); `pipeline.spec` curtain
  cases rewritten to D3 (1.43 m x2 on one window -> 1 centred + 1 `ONE_CURTAIN_PER_WINDOW`; 2.8 m window -> one centred curtain;
  long rail -> centred on the window; two windows / 3 asked -> 2 hung + 1 `ONE_CURTAIN_PER_WINDOW`, no `WINDOW_FULL`).
- Suites: api 106 files / 1515 tests green; `tsc` api clean; scene-engine unchanged. Replay not affected (captures exclude the
  curtains dropped before the solve; review item 7); the eval `BriefIndex` re-plan of old captures may now see a smaller curtain
  count (only `--density`/`--importance` replays use it).

## (5) F9b TV faces the seat (prompt + solver)

- Solver (`effective.ts`, `candidates.ts`, `scoring.ts`, `solve.ts`): new code-only `EffectiveRelation.aim`. Set on a FLOOR TV unit
  (`focal`) that has `against` (not `centeredOn` a wall, no `pair`) and is paired by `facing`, either way, with seating that has a
  position of its own (a positional field, or a fixed scene item); the largest seat wins. Preferred point = the seat's forward ray
  hitting the TV's wall (when that wall faces back), else the seat centre projected perpendicularly, clamped (`aimAlong`). It is
  the first wall sample and a residual term (distance along the wall), so the midpoint cannot win on a later key. Order-only edge
  TV -> seat (`aimEdge`), dropped while the seat is deferred (E10b); a failed seat releases it and leaves no aim point. A free seat
  keeps the existing `front` pair (no aim); model fields are never rewritten; `relaxWallPose` untouched.
- Prompt (relations prefix only): "Seating and the TV unit always face each other … TV unit against the wall opposite the sofa".
  New pinned hash test for the relations prefix (`e1bb5d1e…`, includes the F9a compass line). Brief prefix/hash unchanged, so the
  brief cache is unaffected; relations calls are not cached.
- Tests: new `layout/ai14.test.ts` (7): sofa top wall in the left zone + TV bottom wall -> TV within 0.5 m of the sofa's x (without
  facing: mid-wall 3.5 m, the old behaviour); seat-only facing suffices; `centeredOn` wall never re-aimed; a TV larger than its
  seat waits for it; a free seat gets the `front` pair, no aim; TV places when its seat is unplaced; deferred seat drops the edge.
- Suites: scene-engine 49 files / 873 tests; api 106 / 1516; `tsc` both clean. Dist rebuilt (`index.cjs` sha256 `41e1a6aec11cf719`).
- Replay `--gate` ($0): `e10e-*` exit 0 — 476/486 byte-identical, deterministic 486/486, 1 item moved > 0.5 m, placed 3008 -> 3008,
  unshippable regressed 0, essentials lost 0, curtain NO_FIT 10 -> 10, p95 205 -> 198 ms. `e9c0-*` exit 0 — placed 2992 -> 3017,
  essentials lost 5 (identical to HEAD before F9b: the pre-existing capture drift), curtain NO_FIT 28 -> 9 (also 9 at HEAD).
  The aim fires on 14 TV units in each corpus (TVs with `against`: e10e 70, e9c0 68): most captured TV relations either have a
  free seat (already the `front` pair) or no `facing`, so the effect needs the new prompt rule (live run, part 7).
- Owner room V1 (diagnosis: sofa `against 3, z-sw`, TV `against 2`, **no** `facing`): unchanged by construction (no aim without a
  facing); the sofa falls into the corner on wall 2 itself, so no TV position on wall 2 could face it. Fix there is the prompt
  (facing + "wall opposite") and F9a zones. Judge renders not produced in this step.

## (6) F10c curtain-span ranking

- `curtainStrips` (scoring.ts): one strip per window that carries an `onWindow` relation in this solve (only those; a sofa under a
  window without a curtain is not penalised). Along the wall: the window's rail span (existing rail, else `railForWindow`) widened
  to the curtain's width when it hangs centred; depth `max(0.15 m, rail standoff + half the curtain depth)` = 0.255 m for a 7 cm
  curtain (the spec's 0.15 m would miss a curtain hanging at the 0.22 m standoff; deviation noted).
- Ranking: wall branch — strip-overlapping wall samples go to the late group with the window-front samples; scoring — strip area is
  added to the `windowFront` key. Both only for **large furniture** (footprint >= 1.0 m², `CURTAIN_STRIP_LARGE_M2`) without a
  model point relation; smaller or point-pinned items weigh the strip area only in `residual`. Reason: ranking every item made an
  armchair (zone item) dodge the strip into the slot of a later `beside` nightstand, failing the E9d review-R1 test (a pinned
  nightstand pushed 2.4 m off its point; corpus cell e5eba6431705). Rugs never count.
- Tests (`layout/ai14.test.ts`, +4): strip geometry, none without `onWindow`; a sofa against the window wall moves clear and the
  curtain hangs (COMPLETE); without the curtain the sofa keeps the wall midpoint; an armchair is not strip-ranked.
- Suites: scene-engine 49 files / 877 tests; api 106 / 1516; `tsc` both clean. Dist `index.cjs` sha256 `a5fb511e059e5647`.
  Note: the replay tooling's gate (and `eval-layout.spec`) fail with "dist older than src/layout" whenever a `src/layout` file
  (tests included) is newer than the dist: rebuild after the last edit.
- Replay `--gate` ($0): `e10e-*` exit 0 — 471/486 byte-identical, deterministic, placed 3008 -> 3010, curtain NO_FIT 10 -> **8**,
  no input loses >= 2 items, unshippable regressed 0, essentials lost 0. `e9c0-*` exit 0 — placed 2992 -> 3018 (3017 before F10c),
  curtain NO_FIT 28 (captured) / 9 (HEAD) -> **8**, essentials lost 5 = the pre-existing capture drift (same list as at HEAD).

## (8) F8 budget optional (D1 + "D1 update")

Done before part 7 on purpose: the one live run then measures the final code (budgeted and unbudgeted cases in one spend).

- Request: `ProposeDto.priceBand` optional; when sent, `min` and `max` are both required (nested DTO); `propose.service` validates
  only a sent band (`min <= max`, `max > 0`, else `PRICE_BAND`). The web sends no `priceBand` for an empty range (web agent).
  `proposalInputHash` takes `priceBand: null` (a band hashes exactly as before). `resolvePinned` skips `PINNED_OVER_BUDGET`.
- Contract (`propose.types.ts`, API only; no shared package): `band` is nullable; `null` = no band. Contract fixture
  (`apps/web/src/editor/ai/__fixtures__/proposal.full-room.json`, generated by `contract-fixture.spec`) regenerated: new
  `responseWithoutBand` view (`band: null`); fixture band 190 000 -> 215 000 TRY, because the open window now offers the dearer
  products and the old band downgraded the wall paint and broke a web F11 test premise (one paint on both wall slots). Web
  `src/editor/ai` + `src/editor/sheets`: 14 files / 289 tests green on the new fixture. **This is the one apps/web file touched.**
- Pipeline:
  - Candidate pool (D1 update): no per-slot budget share pre-filters candidates. One open query per slot, window `[0, available]`
    (objects: unit price <= whole budget; surfaces: `surfaceUnitWindow(available)`), none without a band (`NO_BUDGET_MAX`),
    20 rows, then `spreadByPrice` keeps 8 spread over the price order (cheapest and dearest kept; compact slots then `compactFirst`).
    The relaxed retry is a no-op now (the window is already the widest); the roomType retry keeps the same window.
  - Selection prompt: `unitBudgetTry` removed (prompt and block 1). New rule: choose as an interior architect would (brief, style,
    palette, room size, function); "Price is not a criterion: prefer neither cheap nor expensive". Selection prefix changed (not
    in the eval brief cache).
  - With a band: unchanged `minimumTotal` / `BUDGET_TOO_LOW`, deterministic `enforceBudget` downgrade only when the selected total
    is over the band. Without a band: no `BUDGET_TOO_LOW`, no downgrade, no `SAVE_RULES BAND`, `band: null`, opening-size
    suggestions not capped. Unit budgets survive only for ranking opening-size suggestions (with a band).
  - Brief: block 1 omits `priceBandTry` without a band; the budgeted brief message and the brief prefix are byte-identical
    (pinned hash `e86b9806…` unchanged), so the brief cache keeps hitting.
- Tests: pipeline (no band: no BUDGET_TOO_LOW, dearest pick kept, open queries, no `priceBandTry`; budgeted brief block 1
  unchanged; selection prefix/message without `unitBudgetTry`; open window + spread; `spreadByPrice`); service (no band ->
  `priceBand: null`, hash); controller DTO (optional, both-or-none); input hash; 9 earlier tests rewritten from the per-slot
  window to the open window (CATEGORY_EMPTY/PRICE_WINDOW one query, roomType retry same window, 20-row limits, compact path).
- Over-budget baseline (before, `e10e-*` captured cells, budgeted): 489 OK proposals; downgrade ran in 44 (9.0 %), an `OVER_BUDGET`
  drop in 21 (4.3 %); mean `budgetFit` 0.930. A replay cannot re-run selection, so "after" comes only from the live run (part 7).
- Suites: api 106 files / 1522 tests green (8.5 s; two earlier full runs showed one test at ~900 s while the machine slept — the
  file alone runs in 6 s and the rerun is clean); `tsc` api clean; scene-engine unchanged (877).

## (7) h4 owner room fixture + live hard run

- Fixture: `hard-rooms/h4-giris-girintili.json` (the owner's room document as stored, 9.73 x 5.70 m, 8 vertices, NW entrance
  recess) + `hard-briefs.json` h4 (the owner's brief verbatim, 1083 characters, band 0-900 000 TRY as in the phone test, essentials
  kanepe/tv-unitesi/yemek-masasi/perde). Hard-brief text limit 600 -> 2000 (the API limit since AI-12 F6). `HARD_ROOM_KEYS` + h4;
  pinned hard-probe hash moved on purpose (`1c1e2d81…` -> `ccfc49d7…`); eval specs 218/218. Local eval DB rebuilt with
  `eval:db` (`keyif_ai_eval`, 166 products, catalogue hash `0f89ca0b…`).
- Zone snapshot with h4 (39 rooms): rooms losing a zone 9 -> 7, zones lost 37/312 -> 16/312, `z-centre` 39/39; h4 loses only z-nw.
- Live runs (code at `e7da7f2b` + this fixture; `AI_EVAL_CAPTURE_LAYOUT=1`, `AI_EVAL_REUSE_BRIEF=1`, all briefs were bought live):
  - `ai14-hs`: hard suite c01, c02, c16, c17, c22, c30, c35 — 7/7 OK, spend **$0.0181** (cap 0.07).
  - `ai14-h`: hard probes h1, h4 — 2/2 OK, spend **$0.0079** (cap 0.08). **Total $0.0260** (cap $0.10).
  - Curtains: 0 curtain `WINDOW_FULL`/`NO_FIT` in 9 cells (e10e-hs on the same 7 briefs: 2 `WINDOW_FULL` in 21 cells); h1 reports
    1 `ONE_CURTAIN_PER_WINDOW`.
  - TV facing (captures): TV units with `facing` 4/4 and a seat facing them 4/4 (e10e-hs: 7/20 and 13/20); TV inside the seat's
    ±30° view 3/4 (e10e-hs 8/20); the aim rule fired on 2/4.
  - Budget (D1 update, budgeted cells): c16 76 754 / 120 000, c22 87 170 / 250 000, h4 102 969 / 900 000; downgrades 0, `OVER_BUDGET`
    0 (all 9 cells). Before (e10e-hs, same briefs): c16 mean 79 347, c22 62 503, downgrades 0. Over-budget rate over the whole
    e10e corpus before: downgrade 9.0 %, `OVER_BUDGET` 4.3 %; after: 0/9 live cells — too small a sample to claim a rate.
- h4 result: table (`yemek-masasi`) `centeredOn z-centre` at (4.87, 2.85) — the middle of the room, as the brief asks; 2 chairs +
  2 bar stools beside it; pendant above it. Seating (`koltuk` + berjer + sehpa + rug) in z-left at (2.79, 3.35), facing east
  (towards the table). TV unit against wall 2 (south) at (2.79, 5.46), aimed at the seat by the perpendicular fallback, i.e. **beside
  the seat's view, not in front of it** (the seat was placed first, facing east, before the TV existed). Curtains: none — `perde`
  was dropped by the item quota (`QUOTA_ITEMS`, maxNewItems 15) together with lambader, LED strip and portmanto; kitchen
  categories `NO_MATCH` (catalogue has none, out of scope). Nothing unplaced in the solve.

## Follow-ups (coordinator, 2026-11-03)

Machine note: during these runs a foreign headless Chromium used ~840 % CPU (load average 12-19). Wall-clock-bound tests timed out
or exceeded their bounds: with the default 5 s timeout `noLoss` (one test, varying run to run) and with `--testTimeout=60000` the two
`performance.test` 15 s bounds (32 s / 24 s) plus one `noLoss` case. None of them involves a TV, a curtain or `faceWall`; the replay
solve times of byte-identical inputs rose the same way (e10e p95 205 ms at capture, 198 ms after F9b, 361 ms now). Functional
results: scene-engine 879/879 with `--testTimeout=60000` before the residual term below; api 1527/1527.

1. **Seat placed before its TV turns towards the TV wall** (`effective.ts`, `candidates.ts`, `scoring.ts`): when F9b aims a TV
   at a positioned seat, the seat gets `faceWall` = the TV's named wall. Until the TV is placed: an extra relation angle towards
   `wallFacePoint` (the seat's projection onto that wall, 0.5 m inside its ends), the `facing` key against it, and (second step)
   the angle error in the residual (1 m per radian, so it may move the seat off its zone point but never outranks a violation or a
   lost member). Tests: `ai14.test.ts` +3 (h4 geometry seat + TV; no faceWall for a `centeredOn` wall TV; the full live h4 input
   with both groups). The full-h4 test fails without the residual term (seat east, as live) and passes with it.
   $0 re-solve of the captured h4 input: seat (3.04, 3.85) facing south, TV (3.04, 5.46) on its axis, armchair (3.98, 3.79), coffee
   table (2.13, 3.88), rug under them, table (4.87, 2.85) in z-centre with its chairs/stools and pendant, nothing unplaced.
2. **Named curtains**: the live h4 brief already had `perde` named + mustHave (count 1); the quota removed it because every slot was
   mustHave and the last loop removes from the end. Now, when the brief names curtains (`namesCurtains`: perde/tül/curtain/drape,
   letter-bounded, not `perdesiz`), the curtain slot is named + mustHave with **one per window** (D3) and the quota trims and
   removes it last. The eval re-plan (`run-cell.ts`) passes the brief text too. Tests: `slots.spec` +3 (named/unnamed/no text; the
   live h4 slot list at quota 15; `namesCurtains`). $0 re-plan of the cached live h4 brief: before `perde: QUOTA_ITEMS`; after
   `perde` count 2 kept, the quota takes `avize-sarkit` and `bulasik-makinesi` instead (with lambader, LED strip, portmanto) — the
   pendant over the table is the trade-off. $0 re-solve with the two code-placed curtains: both hang (wall 1 at o1, wall 3 at o3).
3. **Locale keys** `editor.ai.unplaced.ONE_CURTAIN_PER_WINDOW` (tr "Her pencereye bir perde: fazlası eklenmedi", en "One curtain per
   window: the extra ones were not added"). No locale-parity test exists in web; web `src/editor/ai` + `sheets` 289/289.
4. **Price-spread candidate pool**: `CandidateContext.pricing: 'SPREAD'` (pipeline default for every selection query) reads every
   page (bounded: 5 x 60 listed rows, as before for the any-size query) and returns the limit spread over the whole window
   (`price-spread.ts`); the pipeline then keeps 8 of those 20 spread. Tests: service +2 (spread picks across 3 pages; 5-page bound),
   pipeline asserts `pricing: 'SPREAD'`. Timing ($0 cache-only candidates runs on the eval DB, 166 products, loaded machine):
   candidate phase per proposal 71-337 ms (mean 165; a quieter rerun of h1/h4: 73 / 89 ms) vs 26-65 ms (mean 47) cheapest-first in the
   live runs; max slot 158 ms, never near the 5 s phase deadline. A real catalogue reads up to 5 pages per slot instead of 1.
5. **Live re-run of h4**: not done. The eval harness reserves `PER_CELL_RESERVE_USD` = $0.02 (the pipeline's per-proposal cap)
   before starting a cell, so a ≤ $0.01 cap aborts with `SPEND_CAP` and $0 spent (run `ai14-h4b`). The h4 evidence above is the
   $0 re-plan / re-solve of the live h4 brief and layout. A live check needs a cap of $0.02 (expected cost ~$0.004, as h4 cost $0.0039).
- Replay `--gate` after follow-ups 1 (both steps), 2 and 4 (dist `index.cjs` sha256 `f14492d34b0983a4`): `e10e-*` exit 0 — 470/486
  byte-identical, deterministic 486/486, 2 items moved > 0.5 m, placed 3008 -> 3010, curtain NO_FIT 10 -> 8, no input loses >= 2
  items, unshippable regressed 0, essentials lost 0. `e9c0-*` exit 0 — placed 2992 -> 3018, curtain NO_FIT 28 (captured) -> 8,
  essentials lost 5 = the pre-existing capture drift (same list as at HEAD before AI-14). Solve-time columns are inflated by load.
- Suites at the end: api 106 files / 1527 tests (`--testTimeout=60000`), web AI 289/289, scene-engine 877/880: the 3 failures are
  the two `performance.test` wall-clock bounds (32 s / 24 s against 15 s) and `noLoss` c34|3 at its 30 s timeout — all three under
  the load above; c34|3 alone passes in 8 s, and none of the three inputs has a TV, a curtain or `faceWall` (plain c34 solve 393 ms).

## Review fixes (independent review of d0d50e90..6866ad08, 2026-11-03)

- **B1 named curtain protected for one instance** (`slots.ts`): the quota's trim loop now trims a named curtain's extra instances
  (2..windows) like any count, before any mustHave slot is removed, each reported `QUOTA_ITEMS` (own slot id); the remove loop
  trims a protected slot before removing it and takes the single protected curtain last. Repro (3 windows, `kanepe` mustHave +
  `perde`, "salon, perde olsun"): quota 4 -> sofa + 3 curtains; 3 -> sofa + 2 (+1 `QUOTA_ITEMS`); 2 -> sofa + 1 (+2); 1 -> the one
  curtain (+2, sofa `QUOTA_ITEMS`); 0 -> nothing. Before: quota 3 kept perde x3 and dropped the sofa, quota 1-2 gave an empty plan.
  The h4 slot list at quota 15 now keeps 1 curtain (+1 `QUOTA_ITEMS` on a 2-window room) instead of 2 — follow-up 2's "perde count
  2 kept" no longer holds by design.
  **Budget side not done (needs `pipeline.ts`, AI-15 area):** "only one curtain instance counts toward `minimumTotal` / is undroppable
  in `enforceBudget`; extra instances droppable with an honest reason" needs the pipeline to report a trimmed instance. `respond()`
  reports unplaced by slot id and `settled.dropped` marks the whole slot `OVER_BUDGET`, while `buildInstances` builds
  `pick.slot.count` instances, so a budget trim done inside `budget.ts` alone would either mis-report the whole slot or drop an
  instance silently. Proposed: `PlanSlot.protectedCount` (1 for a named curtain) used by `minimumTotal`; `enforceBudget` step 2
  trims an over-protected count (pick with `slot: { ...slot, count: count - 1 }`) before failing and returns `trimmed: {slotId}[]`;
  the pipeline adds one `OVER_BUDGET` dropped entry with a fresh slot id per trimmed instance. Until then a band below N curtains'
  cost gives `BUDGET_TOO_LOW` as before (no regression, no new silent loss).
- **S3 already-curtained windows** (`slots.ts`, `code-placed.ts`): new `curtainedWindowIds(room, scene, curtainWidth)` with the exact
  test `codeRelations` uses to call a window full (now shared: `windowSpan`/`curtainOver`); `PlanInput.curtainedWindowIds` makes a
  named curtain ask one per bare window (at least one). **Not wired**: `planSlots` is called in `pipeline.ts` (AI-15 area); the
  one-line wiring is `curtainedWindowIds: curtainedWindowIds(room, working, (id) => { const d = baseCatalog.dims.get(id); return d &&
  CURTAIN_CATEGORIES.has(d.categorySlug ?? '') ? d.width : null; })` (`baseCatalog` already holds the working scene's products and
  is built before `planSlots`; with `allowMoveManual` a moved curtain should be left out of `working.items` there, as `codeRelations`
  does with `fixed`). Absent = every window bare (today's behaviour).
- **S4 `namesCurtains`**: lower-cases with `tr-TR` (`PERDESİZ`/`PERDESIZ` negative; English accepts the dotless `ı` that `I` becomes);
  tül forms tülle/tülden/tüle/tüllü/tüller/tülü; drapery/draperies/curtained; a mention with a negation in its clause (3 words after:
  olmasın, olmamalı, istemiyorum/istemiyoruz, istemem/istemeyiz, yok, hayır; 2 words before: no, without, hayır) does not count. Table
  test: 21 positive, 19 negative rows.
- **S1 SPREAD pages** (`candidate-query.service.ts`): page 1 gives `total`; `spreadPages(total)` reads all pages up to 5, else 5 pages
  at `round(k (P-1) / 4) + 1` (first and last included, deduped). 480 rows -> pages 1 3 5 6 8, the dearest row is reachable; still
  <= 5 list + 10 batch queries per slot; deterministic (price, created_at DESC, id).
- **S2 inscribed rectangle** (`room-summary.ts`): above 24 polygon vertices the candidate edges are the box edges + 1/12 grid only.
  `serverZones` of the 39 eval rooms (hard incl. h4 + hard-suite; max 8 vertices) byte-identical before/after (sha256 `703ded5c…`);
  a 128-gon is under 100 ms (test). Doc comment fixed.
- **Nits** (scene-engine): `aimEdge` moved above the `solveLayout` JSDoc; `effectiveRelations` gives a TV no aim (and its seat no
  `faceWall`) when the seat's positional fields reference the TV (`centeredOn`/`beside`/`above`/`under`/`onSurface`), so no order
  cycle forces the global `ignoreOrder` round (test fails without the fix); one `pointPinned` helper in `scoring.ts` used by the
  residual and by the curtain-strip candidate order (the candidate side gains `above`/`under`, which never meet a >= 1 m2 wall/against
  item in practice; replay identical below).
- Not done by instruction: S5 (receipt `totalTry` fallback) and the neutral candidate order.
- Checks: targeted specs green (slots 34, candidate-query 68, room-summary 7, ai14 15). api `tsc` clean, scene-engine `tsc` clean.
  api `vitest run --testTimeout=90000` 108 files / 1577 passed + 1 failed: `pipeline.spec > repair > is skipped when fewer than
  REPAIR_MIN_MS remain` (wall-clock, loaded machine; passes alone and in a rerun of pipeline/slots/budget specs 202/202).
  scene-engine 49 files / 881/881. Dist rebuilt: `index.cjs` sha256 `daada4135a67d673`.
- Replay `layout-replay e10e-ta e10e-tb e10e-v e10e-hs --gate` ($0): exit 0 — 470/486 byte-identical, deterministic 486/486, 2 items
  moved > 0.5 m, placed 3008 -> 3010, curtain NO_FIT 10 -> 8, unshippable regressed 0, essentials lost 0: the same numbers as after
  follow-ups 1/2/4 (dist `f14492d3…`), i.e. the scene-engine nits change nothing on the corpus.
