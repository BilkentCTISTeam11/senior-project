# RD S0 baseline: cases R17-R21 (budget, exclusions, authority)

Snapshot: branch `feat/rd-s0-budget`, base `517d5d941` (RD-4, includes `room-core.ts` backfill and `lamp-guard.ts`). Product plan: `Renoda-AI/00-plan-tr.md`, `03-acceptance.md` section 4 (first reviewable slice), `04-cases.csv` rows R17-R21. Provider-free: all AI stage outputs are scripted (`FakeAi`), the catalogue is the in-memory `World`. No UI change, no solver weight change, no production-code change in this slice.

## Files

| File | Covers |
|---|---|
| `apps/api/src/ai/propose/s0-baseline-r17-r21.spec.ts` | Pipeline-level R17, R18, R20, R21 (22 tests: 13 pass, 9 `it.fails`) |
| `apps/api/src/ai/chat/s0-baseline-r17-r19.spec.ts` | Chat card seam for R17/R18/R19 (6 tests: 4 pass, 2 `it.fails`) |
| `apps/api/src/ai/propose/s0-baseline-r17-r19-seam.spec.ts` | `AiProposeService` outbound priceBand and "başka öner" swap (5 tests: 4 pass, 1 `it.fails`) |
| `apps/web/src/editor/ai/roomDesignBudget.s0.test.ts` | Web form mapping to the outbound body (6 tests: 3 pass, 3 `it.fails`) |

Older assertions (`roomDesignIntent.test.ts` "max stays null", `room-design.spec.ts`, `lamp-guard.spec.ts`, ...) are untouched.

Convention: a passing behaviour is a normal test. A reproduced gap is `it.fails(...)` named `Rnn gap: ...` with the measured value in the title. The suite stays green; the day a gap is fixed the matching `it.fails` turns red and must be converted to a normal test. Every `it.fails` was checked once with `it.fails` replaced by `it` to confirm it fails on the intended assertion, not on a thrown setup error.

## Independent oracles

* Outbound band: the trusted block 1 of the recorded `brief` request (`priceBandTry`), the `priceBand` the service hands the pipeline, and the web `buildProposeBody` result. Never the pipeline's own flags.
* Gross new charge: recomputed from the request-to-final scene diff: new items x (list price + variant delta) by hand, new opening products, changed finishes via `summarizeCost` of a scratch scene holding only the changed finishes. No removal offsets. The pipeline's `addedTotalTry` and `band.proposalTotal` are only compared against it.
* Whole-room total (R18): existing items at list price plus finishes, recomputed separately from `out.cost`.
* Poses (R20/R21): position, rotation, anchor, wallIndex and `parentItemId` of every pre-existing item, before vs the final scene.
* The four questions are separate tests: room produced, every requested item present (R20/R21 "requested rug / table placed"), usable at destination (the run completes through the final hard check, `unplaced` recorded), authorised to apply (poses, finishes, price caps).

## Flag matrix

`AI_ROOM_COMPLETENESS` defaults to `off` (`env.schema.ts:434`, `.env.example`, `infra/.env.production.example`). Each pipeline case runs flag off (production default, control) and flag on (`roomCompleteness: true` plus `catalogueCategories`, as `AiProposeService` sets it). Flag off passes every control; every pipeline-level gap below appears only with the flag on, so they are RD-4 regressions relative to flag off, not older behaviour.

## Baseline per case

World: living-room template 5.4 x 4.2 m, catalogue sofa 58 900, TV unit 14 900 / 26 500, rug 21 400 / 38 900, coffee table 17 500 / 28 900, parquet 180-205 /m2, paint 330-520 /L. Furnished scene: manual sofa (0.6, 2.6), manual lamp (4.2, 3.0), AI-origin lamp from an earlier run (3.6, 1.8, rot 0), existing Ceviz parquet and Gri paint. The scripted model "obeys" the user text (no excluded category in its brief).

### R17 "Sadece yeni alacaklarım en fazla 90.000 TL olsun. Zemini koru."

| | flag off | flag on |
|---|---|---|
| Sent to brief stage | `priceBandTry {min 0, max 90000}`, user text in block 2 | same, plus `furnishing: complete` |
| Gross new charge (oracle) | 86 167 (tv unit 26 500 + rug 21 400 + 2 x coffee table 17 500 + wall paint 3 267 after downgrades) | 83 835.60 |
| `addedTotalTry` = `band.proposalTotal` | 86 167 (= oracle) | 83 835.60 (= oracle) |
| Floor | identical (Ceviz Parke) | **Ceviz Parke -> Meşe Parke**; parquet slot 180 /m2 (about 4 369 TRY of the subtotal) added by `backfillCore` |
| Added categories | hali, sehpa x2, tv-unitesi | plus perde (4 900); avize-sarkit dropped OVER_BUDGET |

* Passing: cap respected on the final scene incl. quantity 2 and a permitted finish; reported subtotal equals the independent sum; floor identical flag off.
* Gap (R17, flag on): the floor is replaced and charged although the user said keep it. Cause: `backfillCore` takes surface targets only from the model's slots; the scene's existing finishes are not an input.
* The cap is "new purchases only", but the wire has no basis field: the pipeline input is `{min, max}` only.
* Outbound chain (the larger gap): the chat card carries `budgetMaxTry: 90000`, the web `roomDesignForm` maps it to `max: null`, `buildProposeBody` then omits `priceBand`, `AiProposeService` hands the pipeline `priceBand: null`. The 90 000 reaches the server only as prose in `brief`. Tests: web `R17 gap`, service `priceBand null` record.
* No offsetting against removals exists in the API path (FULL_ROOM removes nothing); the web `AiReview` net-difference subtotal is not exercised here (web review UI is outside this slice).

### R18 "Mevcutlar dahil salon toplamı 90.000 TL'yi geçmesin."

Existing: sofa with a variant id absent from the catalogue (unpriced variant) and a TV unit. Request body: `{min 0, max 90000}` (identical to R17; the whole-room basis cannot be expressed).

* Measured: `addedTotalTry` 67 800 (new items only, not conflated: control passes); `cost.total` 151 407.84 for the complete room; `band: {max 90000, proposalTotal 67800, withinMax: true}`; `cost.unpriced = []`.
* Gaps (3 `it.fails`): the response whole-room total is 151 407.84, above 90 000, yet carries `withinMax: true` (a literal type in `propose.types.ts`); the unknown variant is priced as the base product (0 delta) and is not reported unknown; with a genuinely unpriced existing item (product dropped from the price list) `cost.unpriced` lists it but `band.withinMax` stays `true` and no capped-approval block exists.
* Chat seam: identical structured card for R17 and R18 (only the prose differs); the tool description says "maximum total budget".

### R19 "Japandi olsun, 90 bin TL'yi geçme."

* Chat: card gets `style: japandi`, `budgetMaxTry: 90000` and brief `...\nStil: japandi\nBütçe: en çok 90000 TL` (control passes). No clarification, no interpretation field (`it.fails`). If the model omits the number the cap lives in the prose only.
* Form: `roomDesignForm` sends `max: null`; the outbound body has no `priceBand` (`it.fails`, measured undefined).
* Swap: for a stored 90 000 proposal (`proposalTotal` 85 000, slot 20 000) a "başka öner" without client `maxUnitPrice` queries the catalogue up to `priceMax 30 000`, so one swap can reach 95 000; the stored `band.max` is not read (`it.fails`). A client `maxUnitPrice` is honoured (control). "Reuse the old quote after the swap" is a web-state question and is not tested here.

### R20 "TV ünitesi ve perde ekleme, duvara ve zemine dokunma."

* The user text reaches the brief stage verbatim; no stage input has a typed exclusion field (assertion on block 1).
* Flag off (control): requested coffee table and rug placed, no TV unit/curtain, floor and wall identical, existing items unmoved.
* Flag on (RD-4), confirmed regression: `backfillCore` re-adds **tv-unitesi (placed), perde (placed), avize-sarkit (placed), boya and parke finish slots**. Final scene: floor Ceviz Parke -> Lüks Parke (205 /m2); wall slot priced (520 /L) although the product equals the existing one; `addedTotalTry` 142 123.35 against 67 800 flag off. The model prompt does say "respect the user's wishes first"; the server backfill runs after it regardless.
* Not covered (needs web/merge path, outside this slice): retry and merge. "Save" is covered through the final scene.

### R21 "Mevcut eşyalarımı taşıma, sadece bir halı öner."

* Flag off (control): rug added (38 900), every existing pose identical, including the AI-origin lamp.
* Flag on, confirmed regression: pre-existing AI-origin lamp `ex-lamp-ai` moved (3.6, 1.8, rot 0) -> (0.325, 1.2, rot 1.5708) by `guardFloorLamps` (it filters `origin === 'AI'` without excluding items that existed before the run). Manual lamp and manual sofa unchanged. The same function alone moves the lamp (`moved = 1`).
* Flag on also adds avize-sarkit, perde, sehpa, tv-unitesi and changes the floor (Ceviz -> Lüks Parke) on a "only a rug" request (addedTotalTry 142 123.35 vs 38 900).
* Not covered: selection, apply and reload (web merge path). Support links are asserted through `parentItemId`/`anchor` in the pose oracle, but the fixture has no item resting on another item.

## Verification

Run in this worktree (packages built with `pnpm --filter` for scene-schema, scene-engine, catalog-manifest, api-client, jobs, legal; `prisma generate` with a dummy `DATABASE_URL`, no DB used; `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `AI_API_KEY`, `AI_DESIGN_RULES_OVERRIDES` unset, `CI=true`).

| Group (03-acceptance.md section 2) | Result |
|---|---|
| New API files (3 files) | 33 tests: 21 pass, 12 expected fail |
| API group (13 files incl. the 3 new) | 144 passed, 12 expected fail (156); original 123 all pass |
| New web file | 6 tests: 3 pass, 3 expected fail |
| Web group (8 files incl. the new) | 337 passed, 3 expected fail (340); original 334 all pass |
| Engine group (5 files, unchanged) | 176/176 |

Not run: design and checklist groups (untouched code), project-wide type check (the new files compile clean under `tsc --noEmit`; the repo reports other, pre-existing errors in unrelated files that were not examined), any live provider.
