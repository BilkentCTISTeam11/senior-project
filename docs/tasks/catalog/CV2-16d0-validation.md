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

Pending. Required before 16d0a merges and again before 16d2 merges.
