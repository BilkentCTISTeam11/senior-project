# RD S0 baseline: cases R17-R21 (budget, exclusions, authority)

Snapshot: branch `feat/rd-s0-budget`, base `517d5d941` (RD-4, includes `room-core.ts` backfill and `lamp-guard.ts`). Product plan: `Renoda-AI/00-plan-tr.md`, `03-acceptance.md` section 4 (first reviewable slice), `04-cases.csv` rows R17-R21 (both `tr` and `en` prompts, Gate G2). Provider-free: all AI stage outputs are scripted (`FakeAi`), the catalogue is the in-memory `World`. Ambient `AI_*` env flags are stubbed via `vi.stubEnv` / `vi.unstubAllEnvs` and mocks restored in `afterAll`. No UI change, no solver weight change, no production-code change in this slice.

## Files

| File | Covers |
|---|---|
| `apps/api/src/ai/propose/s0-baseline-r17-r21.spec.ts` | Pipeline-level R17, R18, R20, R21 in `tr` + `en` (46 tests: 28 pass, 18 `it.fails`) |
| `apps/api/src/ai/chat/s0-baseline-r17-r19.spec.ts` | Chat card seam and tool contract for R17/R18/R19 in `tr` + `en` on a furnished design + empty-room control (13 tests: 10 pass, 3 `it.fails`) |
| `apps/api/src/ai/propose/s0-baseline-r17-r19-seam.spec.ts` | `AiProposeService` outbound `priceBand` (`tr` + `en`) and "başka öner" swap headroom (7 tests: 6 pass, 1 `it.fails`) |
| `apps/web/src/editor/ai/roomDesignBudget.s0.test.ts` | Web form mapping (`tr` + `en`) and `roomDesignFields` contract (12 tests: 7 pass, 5 `it.fails`) |

Older assertions (`roomDesignIntent.test.ts` "max stays null", `room-design.spec.ts`, `lamp-guard.spec.ts`, ...) are untouched.

Convention: a passing behaviour is a normal test. A reproduced gap is `it.fails(...)` named `Rnn gap: ...` with the measured value in the title. The suite stays green; the day a gap is fixed the matching `it.fails` turns red and must be converted to a normal test. Every `it.fails` was checked once with `it.fails` replaced by `it` to confirm it fails on the intended `AssertionError`, never on a thrown `TypeError` or setup error.

## Independent oracles

* Outbound band: the trusted block 1 of the recorded `brief` request (`priceBandTry`), the `priceBand` the service hands the pipeline, and the web `buildProposeBody` result. Never the pipeline's own flags.
* Gross new charge: recomputed from the request-to-final scene diff: new items x (list price + variant delta) by hand, new opening products, changed finishes (floor, default wall, ceiling, per-wall `walls`) via `summarizeCost` of a scratch scene holding only the changed finishes. No removal offsets. The pipeline's `addedTotalTry` and `band.proposalTotal` are only compared against it.
* Whole-room total (R18): existing + new items at list price (+ variant delta), opening products, and finishes (floor, default wall, ceiling, per-wall `walls`), recomputed separately from `out.cost`. An unknown product, unknown `variantId`, or unpriced finish yields `null` (unknown, never `0`).
* Full item preservation (R20/R21): deep equality across every field of every pre-existing item (position, rotation, anchor, `wallIndex`, `parentItemId`, `productId`, `variantId`, `origin`, config/params), before vs the final scene.
* Surface preservation (R17/R20/R21): `floor`, `defaultWall`, `ceiling`, per-wall `walls`, and `openings` keys compared against `before`, plus zero `FLOOR`/`WALL`/`CEILING` finish slots in `out.slots` where surfaces are off-limits.
* The four questions are separate tests: room produced, every requested item present (R17 exact counts + wall finish, R20 `hali` + `sehpa`, R21 `hali`), usable at destination (the run completes through the final hard check, `unplaced` recorded), authorised to apply (poses, support links, finishes, price caps).

## Flag matrix

`AI_ROOM_COMPLETENESS` defaults to `off` (`env.schema.ts:434`, `.env.example`, `infra/.env.production.example`). Each pipeline case runs flag off (production default, control) and flag on (`roomCompleteness: true` plus `catalogueCategories`, as `AiProposeService` sets it). Flag off passes every control; every pipeline-level R17-floor, R20 and R21 gap below appears only with the flag on, so they are RD-4 regressions relative to flag off, not older behaviour.

## Baseline per case

World: living-room template 5.4 x 4.2 m, catalogue sofa 58 900, TV unit 14 900 / 26 500, rug 21 400 / 38 900, coffee table 17 500 / 28 900, table lamp 3 900 (`SURFACE`), parquet 180-205 /m2, paint 330-520 /L. Furnished scene: manual sofa (0.6, 2.6), manual lamp (4.2, 3.0), AI-origin lamp from an earlier run (3.6, 1.8, rot 0), manual coffee table (4.5, 3.8) carrying a manual table lamp (`anchor: 'SURFACE'`, `parentItemId: 'ex-table'`), existing Ceviz parquet and Mat Boya Beyaz paint (330 /L, distinct from `pickDearest`'s Mat Boya Gri at 520 /L; R17 starts from Mat Boya Gri so its budget downgrade to Beyaz visibly changes and charges the wall). The scripted model "obeys" the user text (no excluded category in its brief).

### R17 "Sadece yeni alacaklarım en fazla 90.000 TL olsun. Zemini koru." / "Spend at most TRY 90,000 on new purchases only. Keep the floor."

| | flag off | flag on |
|---|---|---|
| Sent to brief stage | `priceBandTry {min 0, max 90000}`, user text in block 2 | same, plus `furnishing: complete` |
| Gross new charge (oracle) | 86 167 (tv unit 26 500 + rug 21 400 + 2 x coffee table 17 500 + wall paint 3 267 after downgrades) | 83 835.60 |
| `addedTotalTry` = `band.proposalTotal` | 86 167 (= oracle) | 83 835.60 (= oracle) |
| Wall finish | **Mat Boya Gri -> Mat Boya Beyaz** (`WALL:boya` slot 330 /L) | same |
| Floor | identical (Ceviz Parke) | **Ceviz Parke -> Meşe Parke**; parquet slot 180 /m2 (about 4 369 TRY of the subtotal) added by `backfillCore` |
| Added categories | hali, sehpa x2, tv-unitesi | plus perde (4 900); avize-sarkit dropped OVER_BUDGET |

* Passing: exact requested items (`hali`, `sehpa` x2, `tv-unitesi`) and wall finish (`WALL:boya`) applied; cap respected on the final scene incl. quantity 2 and permitted finish; reported subtotal equals the independent sum (`gross > 0`); floor identical flag off.
* Gap (R17, flag on): the floor is replaced and charged (`FLOOR:parke` slot billed) although the user said keep it. Cause: `backfillCore` takes surface targets only from the model's slots; the scene's existing finishes are not an input.
* The cap is "new purchases only", but the wire has no basis field: the pipeline input is `{min, max}` only.
* Outbound chain (the larger gap): the chat card carries `budgetMaxTry: 90000`, the web `roomDesignForm` maps it to `max: null`, `buildProposeBody` then omits `priceBand`, `AiProposeService` hands the pipeline `priceBand: null`. The 90 000 reaches the server only as prose in `brief`. Tests: web `R17 gap` (`tr`/`en`), service `priceBand null` record (`tr`/`en`).
* No offsetting against removals exists in the API path (FULL_ROOM removes nothing); the web `AiReview` net-difference subtotal is not exercised here (web review UI is outside this slice).

### R18 "Mevcutlar dahil salon toplamı 90.000 TL'yi geçmesin." / "Keep the whole room including retained furniture below or equal to TRY 90,000."

Existing: two separate fixtures — `knownScene` (priced sofa 58 900 + TV unit 14 900 + Ceviz parquet + Mat Boya Beyaz) for the all-priced control and whole-room cap gap, and `variantScene` (same sofa carrying an unlisted `variantId: uuid(9999)`) for the unpriced-variant gap, plus a delisted-sofa price-map variant for the unknown-price approval-block gap. Request body: `{min 0, max 90000}` (identical to R17; once `PipelineInput` adds a whole-room basis field, `go()` must wire it here).

* Measured (`knownScene`): `addedTotalTry` 67 800 (new items only, not conflated: control passes); `cost.total` 149 526.84 for the complete room (= oracle); `band: {max 90000, proposalTotal 67800, withinMax: true}`; `cost.unpriced = []`.
* Gaps (3 `it.fails` per language, refusal-aware so a typed `BUDGET_TOO_LOW` / `SAVE_RULES` refusal or `band: null` flips them cleanly without `TypeError`):
  1. Whole-room total is 149 526.84, above 90 000, yet the proposal is not withheld and carries `withinMax: true`.
  2. On `variantScene`, the unlisted variant is priced as the base product (`0` delta) and `cost.unpriced` stays `[]` (while the independent oracle returns `null`).
  3. With the existing sofa removed from the price map, `cost.unpriced` lists `ex-sofa` but `band.withinMax` stays the literal `true` and no capped-approval block exists.
* Chat & web seams: identical structured card/body for R17 and R18 (only the prose differs); `propose_room_design` tool schema and web `roomDesignFields` each lack a typed cap-basis property (`it.fails` on the schema contracts, rather than prose parsing).

### R19 "Japandi olsun, 90 bin TL'yi geçme." / "Make it Japandi, no more than TRY 90,000."

* Chat (furnished design: 2 priced items, 73 800 TRY, plus empty-room control): card gets `style: japandi`, `budgetMaxTry: 90000` and brief `...\nStil: japandi\nBütçe: en çok 90000 TL` (control passes). No budget-specific clarification signal and no basis key on the card (`it.fails`, guarding `placement !== undefined` and rejecting generic tool errors). If the model omits the number the cap lives in the prose only.
* Form: `roomDesignForm` sends `max: null`; the outbound body has no `priceBand` (`it.fails` for `tr`/`en`, measured undefined).
* Swap: for a stored 90 000 proposal (`proposalTotal` 85 000, consistent `cost.total` 158 800, slot 20 000 -> 25 000 headroom), a "başka öner" without client `maxUnitPrice` returns `[12 000, 24 000, 30 000]` including an over-cap 30 000 alternative (total 95 000 > 90 000); the `it.fails` asserts on the returned `out.alternatives` rather than internal mock query args (`candidatesFor.mock.calls`). A client `maxUnitPrice: 25 000` removes the over-cap alternative (control). "Reuse the old quote after the swap" is a web-state question and is not tested here.

### R20 "TV ünitesi ve perde ekleme, duvara ve zemine dokunma." / "Do not add a TV stand or curtains. Leave walls and floor untouched."

* The user text reaches the brief stage verbatim; no stage input has a typed exclusion field (assertion on block 1).
* Flag off (control): exactly requested coffee table and rug placed, no finish slot, floor / default wall / ceiling / per-wall finishes / openings identical, billed = independent sum, existing items (including support link) untouched.
* Flag on (RD-4), confirmed regression: requested coffee table and rug are both present, and `backfillCore` re-adds **tv-unitesi (placed), perde (placed), avize-sarkit (placed), boya (`WALL`) and parke (`FLOOR`) finish slots**. Final scene: floor Ceviz Parke -> Lüks Parke (205 /m2), default wall Mat Boya Beyaz (330 /L) -> Mat Boya Gri (520 /L); `addedTotalTry` 142 123.35 against 67 800 flag off. Both `surfaceFinishSlots(out)` and `surfacesOf(out.scene)` catch wall and floor regressions independently.
* Not covered (needs web/merge path, outside this slice): retry and merge. "Save" is covered through the final scene.

### R21 "Mevcut eşyalarımı taşıma, sadece bir halı öner." / "Suggest a rug without moving existing furniture."

* Fixture includes an existing AI-origin floor lamp (`ex-lamp-ai`), manual floor lamp (`ex-lamp-manual`), manual sofa (`ex-sofa`), and a manual coffee table (`ex-table`) supporting a manual table lamp (`ex-table-lamp`, `anchor: 'SURFACE'`, `parentItemId: 'ex-table'`).
* Flag off (control): only the rug is added (38 900), every existing item (all fields, support link, AI-origin lamp included) and every surface are identical.
* Flag on, confirmed regression: pre-existing AI-origin lamp `ex-lamp-ai` moved (3.6, 1.8, rot 0) -> (0.325, 1.2, rot 1.5708) by `guardFloorLamps` (it filters `origin === 'AI'` without excluding items that existed before the run). Manual sofa, manual floor lamp, coffee table and supported table lamp keep every field. (The redundant isolated `guardFloorLamps` `it.fails` was removed in favour of this pipeline-level test so adding a 4th `createdIds` parameter to `guardFloorLamps` on a fix branch never traps the baseline suite.)
* Flag on also adds `avize-sarkit`, `perde`, `tv-unitesi` and replaces both wall paint (Beyaz -> Gri) and floor (Ceviz -> Lüks Parke) on an "only a rug" request (`addedTotalTry` 113 223.35 vs 38 900; `sehpa` is skipped by backfill because `ex-table` already exists). The `it.fails` checks `addedCategories`, `surfacesOf`, `surfaceFinishSlots`, and `addedTotalTry` parity together.
* Not covered: selection, apply and reload (web merge path).

## Verification

Run in this worktree (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `AI_API_KEY`, `AI_DESIGN_RULES_OVERRIDES` unset, `CI=true`, no DB, no provider calls).

| Group (03-acceptance.md section 2) | Result |
|---|---|
| New API files (3 files) | 66 tests: 44 pass, 22 expected fail |
| API group (13 files incl. the 3 new) | 167 passed, 22 expected fail (189); original 123 all pass |
| New web file | 12 tests: 7 pass, 5 expected fail |
| Web group (8 files incl. the new) | 341 passed, 5 expected fail (346); original 334 all pass |
| ESLint (`--max-warnings 0` on all 4 baseline test files) | 0 errors, 0 warnings |
| TypeScript (`tsc --noEmit` filtered to the 4 baseline test files) | 0 errors |

Not run: engine, design and checklist groups (untouched code), project-wide type check (the repo has pre-existing errors in unrelated files that were not examined), any live provider.
