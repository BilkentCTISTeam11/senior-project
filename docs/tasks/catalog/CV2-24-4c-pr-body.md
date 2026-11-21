# CV2-24 step 4c: drape/fold asset metadata (PR body draft)

Adds 13 nullable `assets_3d` columns (per-asset drape and the folded model), the importer and live-mirror support for them, and a promotion guard. No engine or web behaviour changes; every product stays flat until the importer writes drape metadata (step 4e/4f consume it).

## Runbook
Run `prisma migrate deploy` first, then deploy the API, worker/importer and live mirror: the new code selects and writes the new columns, so it must never run before the migration. Rollback: re-HIDE drape products, roll the code back, then run `apps/api/prisma/rollbacks/20261114120000_catalog_asset_drape.sql` (export acknowledgement and saved-scene guard inside).

## Deviations from the spec (CV2-24 rev 10)
- Spec item 7 / architect F5 suggested refusing vendor uploads and promotions into the two drape leaves. This PR keys the refusal on the metadata instead: a promotion is refused (409 `ASSET_DRAPE_METADATA`) when the product's current asset has drape metadata and the target does not; vendor upload, parametric and team delivery are refused early for such a product. No slug list is needed.
- The `designs.service.ts:993` asset select is deferred to step 4e, because its only consumer is `productDimsOf` in scene-engine.
- Public asset DTOs gain optional nullable `drape` and `fold` (needed so the live mirror, which reads the public API snapshot, carries them).
