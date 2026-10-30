# CV2-05v-2c validation: write-side guards for product families

Date 2026-10-29. Branch `feature/cv2-05v-2c` from `origin/main` f014441 plus the three spec commits (fe63331, edff4de, e8344b6
cherry-picked). Spec: `CV2-05v-2-6-wave2-spec.md` section 4.7 (rev 2). Not pushed.

## What changed

| Area | File | Change |
|---|---|---|
| Vendor PATCH guard | `apps/api/src/catalog/product-families.query.ts` (new), `vendor-products.controller.ts` | `assertFamilyMemberNotBundle(db, productId, dto.isBundle ?? product.isBundle)` runs right after `assertKindUnchanged`, before the category/SKU/bundle checks and any write; a member that would be a bundle gets 409 `FAMILY_MEMBER_NOT_BUNDLE`. The PATCH operation documents 200 and 409 in OpenAPI. |
| Exception filter | `apps/api/src/common/http-exception.filter.ts`, `product-families.ts` | A non-HTTP error that is SQLSTATE 23514 and one of the five trigger refusals (`notBundle`, `objectOnly`, `vendorMatch`, `productVendorImmutable`, `familyVendorImmutable`) becomes 409: `notBundle` -> `FAMILY_MEMBER_NOT_BUNDLE`, the other four -> `FAMILY_CONSTRAINT`. The body is `{statusCode, code, message}` only. Any other 23514 keeps the opaque 500. |
| PLACE accounting | `apps/api/src/rooms/place-events.ts` (new), `designs.service.ts` | `newlyPlacedItems` diffs the previous and next scene by the `(id, productId)` pair (key `id\0productId`); a same-id swap to a sibling logs PLACE for the new product, an identical re-save, a move or a tint change logs none. `catalogFor`, `validateScene`, `summarizeCost` untouched. |
| i18n | `apps/web/src/i18n/locales/{en,tr}.json` | `apiErrors.FAMILY_MEMBER_NOT_BUNDLE`, `apiErrors.FAMILY_CONSTRAINT` (resolved by `toErrorText`). |
| API client | `packages/api-client/openapi.json`, `src/schema.d.ts` | regenerated; only the PATCH 409 response is new. `pnpm --filter @keyif/api-client check` is clean (after staging). |

No change to `packages/scene-schema` or `packages/scene-engine` (`git diff --stat` empty), no migration, no schema change.

## Finding that shaped the mapping

The Prisma 7 pg adapter drops the constraint name. Probed against the scratch database:
a failed COMMIT of a deferred trigger is a raw `DriverAdapterError` (`cause.originalCode = 23514`, `cause.originalMessage` = the
`RAISE` text, no `constraint`); an immediate refusal is a `PrismaClientKnownRequestError` P2039 with
`meta.driverAdapterError.cause` of the same shape. So the filter identifies a refusal by SQLSTATE 23514 plus a native `constraint`
field when one exists (raw `pg`), else by the exact trigger message (`FAMILY_TRIGGER_MESSAGES`). A unit test pins every message and
constraint name to the text of `20261029110000_product_families/migration.sql`, so a changed trigger message cannot silently
unmap the 409.

## Evidence (scratch resources only)

Scratch: database `keyif_v2c_e2e` (the recess e2e helper refuses any database not ending in `_e2e`; the first run on `keyif_v2c`
failed only those two suites for that reason and was repeated on the renamed database), Redis DB 7, bucket `keyif-v2c`, API test
apps on ephemeral ports, one worker process of this worktree. `.env` was built from `.env.example` with those values.

| Check | Result |
|---|---|
| `pnpm install --frozen-lockfile` | ok |
| `pnpm --filter './packages/*' build`, `pnpm db:generate`, `pnpm db:deploy`, `pnpm seed` | ok |
| `pnpm build` (all workspaces) | ok |
| `pnpm lint` (`--max-warnings 0`) | ok |
| `pnpm typecheck` | ok (api, web, worker, mobile, packages) |
| `pnpm test` | exit 0: packages 13 + 137 + 622 + 292 (4 skipped); api 93 files / 943 tests (1 skipped); web 48 / 487; worker 32 / 402 (3 skipped, 1 file skipped); mobile 80 suites / 1173 tests (1 todo) |
| `pnpm --filter @keyif/api test:e2e` with the worker running | 46 files passed, 410 tests passed, 1 skipped (exit 0) |
| `pnpm --filter @keyif/api-client check` | in sync |
| Mutation check | PLACE key reduced to the item id alone: 3 of the 14 new e2e tests fail (swap, reviewable, A to B to A), then restored |

New tests: `product-families.spec.ts` (+5: messages equal the migration SQL, native, Prisma-wrapped and cyclic shapes, non-matches),
`product-families.query.spec.ts` (2), `http-exception.filter.spec.ts` (4), `place-events.spec.ts` (6), and
`apps/api/test/product-family-guards.e2e.ts` (13 e2e tests):

- PATCH member to bundle: 409, zero writes (row identical, no bundle members), answers before bundle validation, ordinary edits and
  a standalone product becoming a bundle still work.
- Trigger race: the controller client is swapped for one whose preflight finds no membership while the membership exists; the
  deferred trigger fails the COMMIT and the real HTTP response is 409 `FAMILY_MEMBER_NOT_BUNDLE`, row unchanged.
- Each of the five named constraints, produced by the real client against the real triggers (plain update and interactive
  transaction for not-bundle, SURFACE member, foreign-vendor member, product vendor change, family vendor change), goes through
  `HttpExceptionFilter` to the expected 409; an unnamed 23514 (`width = -1`) stays 500 `INTERNAL_ERROR`.
- Rooms: first save logs PLACE once (event and `placeCount`); identical re-save and a move log none; a same-id swap to a sibling logs
  PLACE for the sibling once and not again on re-save; a customer who only placed A gets 403 `REVIEW_NOT_ELIGIBLE` for B before and
  201 after the swap; swapping back A -> B -> A counts A again (accepted, documented).

## Not run, and why

- `pnpm --filter @keyif/api test:migration-chain` (CI step): no migration changed in this part, and it creates `chain_*`
  databases outside the allowed `keyif_v2c*` names.
- `test:product-family:reviewed` (db-check): the runner targets `keyif_catalog_e2e`, which this task must not touch; no migration or
  trigger changed.
- Web Playwright, mobile native builds: not part of this API-only part; the web change is two locale keys (unit suites pass).

## Open risks

1. The filter identifies the four non-bundle refusals only by their trigger message when the error came through the Prisma adapter.
   A future migration that rewords a message must update `FAMILY_TRIGGER_MESSAGES` (the unit test fails if they diverge).
2. The 409 `FAMILY_CONSTRAINT` text is generic; 05v-3c (admin/vendor family edit) should pre-validate so users rarely reach it.
3. The vendor product form may not yet show `apiErrors.*` for this PATCH (the keys exist and `toErrorText` resolves them; the form's
   use of it was not changed here).
4. PLACE for A -> B -> A across autosaves counts B repeatedly (accepted, spec C3). Items saved before this change that were swapped
   in place without a PLACE are not back-filled.
5. A race in the other direction (the member is attached while a bundle PATCH is in flight) is covered by the trigger and its
   mapping, not by the preflight.
