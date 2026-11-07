# CV2-16d0 validation

## G2 — read-only live count of opening specs (2026-11-07)

Run by the orchestrator on live `keyif` (main 202a6d57, read-only session, `default_transaction_read_only=on`),
script `~/cv2-05f3-s2-tools/openq.sh` on ai-server:

| Query | Result |
|---|---|
| `product_opening_specs` rows on live, grouped by vendor and opening type | 0 rows |
| Live (not deleted) design scene items whose `productId` has an opening spec | 0 |

Consequence: no legacy `mera-form` (or any) door/window product carries an opening spec on live, and no stored design places an
opening-spec product as a free item. The new `OPENING_PRODUCT_AS_ITEM` rule therefore touches no stored item on live; the C1
baseline path stays a guard for future data only.

## G1 — owner informs Dilara

Closed 2026-11-07. Owner: "dilaralık bir iş yok devam et" — no coordination with Dilara is needed; the gate is
waived for 16d0a and 16d2.

## 16d1-lite (gate block + opening-spec writer), 2026-11-07

Branch `feat/cv2-16d1-lite`. Evidence (implementer run, re-run by the independent reviewer):

| Check | Result |
|---|---|
| catalog-manifest vitest | 775 passed, 4 skipped |
| worker `src/catalog-import` | 414 passed, 3 skipped |
| `CV216_SCRATCH_DB=1 CV216_SCRATCH_ENV=<main checkout .env> vitest run src/catalog-import/opening-db.test.ts` | 3/3 PASS on a fresh `keyif_cv216_scratch_*` (57 migrations), dropped afterwards: apply kapi+pencere then rollback leaves no product/spec row (batch ROLLED_BACK); spec row in the product's transaction; OBJECT-only trigger refuses a non-OBJECT parent; cam-bolme gets no row |
| Reviews | code review FIX FIRST (rollback blocker, z-range) → fixed → re-review SHIP |

Open before any live wave: `OPENING_OUTER_REACH = 0.15` is provisional — confirm against the measured GLBs of the 8 fixtures;
descriptor/adapter loader, `Glass*` mesh/material measurement, kapi/pencere price defaults and the ACTIVE/DRAFT decision.
