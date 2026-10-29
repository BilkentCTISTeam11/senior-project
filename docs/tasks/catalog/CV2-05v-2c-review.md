# CV2-05v-2c independent review

Date 2026-10-29. Branch `feature/cv2-05v-2c` at 986dba3. Spec: `CV2-05v-2-6-wave2-spec.md` rev 2, section 4.7 (and test-matrix row 2c).
Implementer record: `CV2-05v-2c-validation.md`. Reviewer did not modify code.

## Summary

Small, well-scoped, and faithful to the spec. The preflight, the filter mapping and the `(id, productId)` PLACE diff are each
isolated in a small module with direct unit tests, plus a real-database e2e file. I found no blocker. Four suggestions and a few
nits follow; none changes behaviour that ships today.

## What I ran (scratch resources only)

Database `keyif_rev_v2c_e2e` (migrated + seeded), Redis DB 13, bucket `keyif-rev-v2c` (auto-created by the seed; removed). All dropped,
flushed and deleted afterwards; no other database, port or worktree touched.

| Check | Result |
|---|---|
| `tsc --noEmit` (apps/api) | clean |
| eslint `--max-warnings 0` on every touched api source/test file | clean |
| vitest: `product-families*`, `common/`, `rooms/place-events` | 6 files, 31 tests pass |
| e2e `test/product-family-guards.e2e.ts` | 14 tests pass (the validation says 13; the file has 14 `it`s, harmless) |
| `pnpm --filter @keyif/api-client check` (export, regenerate, `git diff --exit-code`) | in sync, tree clean |
| Facts probed in the DB | the "unnamed 23514" fixture (`width = -1`) really is `products_dims_positive_finite`; the only other 23514 triggers in the repo are the CV2-03c surface-integrity ones with different texts; `lc_messages=en_US.utf8` |

## Checks against the brief

**Spec conformance (4.7).** Preflight sits in `product-families.query.ts`, runs right after `assertKindUnchanged` and before the
category, SKU, surface and bundle checks and before the transaction, with the prospective flag `dto.isBundle ?? product.isBundle`
(no query when the result is not a bundle). Filter maps notBundle to `FAMILY_MEMBER_NOT_BUNDLE`, the other four to
`FAMILY_CONSTRAINT`, unnamed 23514 untouched. PLACE uses the `id\0productId` pair set, `dims` filter retained, `catalogFor`,
`validateScene`, `summarizeCost` untouched. Matches the spec text.

**Zero writes.** The whole PATCH write path (variants, bundle members, product update) is one `$transaction`, so a failed deferred
COMMIT rolls everything back; the preflight path throws before any write. The first e2e test asserts the full product row equals
its pre-image (`toEqual(before)`) and no bundle members exist, so it does prove zero writes for the preflight 409.

**No SQL text leaks.** Bodies are exactly `{statusCode, code, message}` with fixed strings; the e2e asserts the body has no
`product_family|23514|constraint`, the unit test asserts the key set and that the 409 text has no `snake_case`/SQLSTATE/"relation".
Verified in the filter source: nothing from the exception is copied into the body. Unrelated 23514 stays the opaque 500
(`INTERNAL_ERROR`), unit-tested for a wrong message, a wrong SQLSTATE and a plain error, and e2e-tested against a real
`products_dims_positive_finite` violation.

**Message-matching robustness.** Reasonable.
- RAISE EXCEPTION user text is not translated by `lc_messages`, and Postgres returns it unchanged (no trimming or wrapping), so
  strict equality is safe on locale and whitespace. The matcher only runs when SQLSTATE is 23514 (`code` or `originalCode`), and a
  native `constraint` field wins when present. Prototype keys (`toString`) are rejected via `hasOwnProperty`; cyclic cause chains
  and the node cap are covered.
- The unit test pins each message and each `CONSTRAINT = '...'` to the migration SQL and asserts exactly five keys. Together with the
  e2e (each of the five produced by the real client against the real triggers) this is a good two-layer pin. See S1 for the one gap.

**Race handling.** The trigger is the authority and the filter maps the failed COMMIT (raw `DriverAdapterError`) and the immediate
P2039 shape; both shapes are covered in unit tests and the commit shape in e2e. The race e2e simulates the window deterministically
(preflight blind, membership present) and verifies a real HTTP 409 with the row unchanged. The opposite direction (member attached
while a bundle PATCH is in flight) is trigger-only, as the validation states.

**PLACE.** The diff is correct: new item, identical re-save, move and tint produce no event; a same-id swap logs the new product once
and again only when it returns (A to B to A, accepted per spec C3). The e2e checks both the `interactionEvent` rows and `placeCount`
for A and B at every step, plus review eligibility 403 before and 201 after, so normal saves do not double. One behaviour change
worth knowing (not a defect): the existing editor "replace" flow also keeps the item id, so replacing a placed item with any other
product (not just a family sibling) now logs PLACE for the new product where it logged nothing before. That is consistent with the
spec's definition and arguably a fix; the validation could say so.

**i18n and client.** `apiErrors.FAMILY_MEMBER_NOT_BUNDLE` and `FAMILY_CONSTRAINT` exist in en and tr, are resolved by `toErrorText`
(scope key, then `apiErrors.<CODE>`, then the 409 fallback), and the copy is sensible. OpenAPI change is only the documented 409
on the vendor PATCH; the export-regenerate-diff check is clean. Whether the vendor product form displays `apiErrors.*` for this PATCH
is unverified (the validation lists it as open risk 3); 05v-3c should cover it.

## Findings

### Blockers
None.

### Suggestions

1. **S1. Message pin reads only the original migration.** `product-families.spec.ts` checks `20261029110000_product_families/migration.sql`
   only. The spec already plans a later migration (`20261030090000`); a future `CREATE OR REPLACE FUNCTION` that rewords a message would
   keep the unit test green and only the DB-backed e2e would notice. Consider reading all migration files and asserting that the
   last definition of each function contains the text, or noting in the spec that the e2e is the pin of record. The e2e does catch it,
   so this is hardening, not a hole.
2. **S2. Mapped 409s from the database are not logged.** The filter logs only status >= 500, so a trigger refusal that reaches the
   filter (a race, or a bug in a future writer that skips the preflight) leaves no server trace, while before this change it was a
   logged 500. Consider a `warn` with the constraint name (not in the response) in the family branch.
3. **S3. `FAMILY_CONSTRAINT` text is misleading for `products_vendor_immutable`.** That trigger guards every product, not only family
   members, so the message "the product family the product belongs to" would be wrong for a standalone product. No API path changes
   `vendor_id` today, so this is latent; a vendor-immutable case could use a distinct generic 409 or neutral wording.
4. **S4. Race e2e could assert the full row.** The first test uses `toEqual(before)` on the whole row; the race test checks
   `isBundle`, `name` and member count only. Reusing the full pre-image comparison (and variants count) would make "zero writes" in
   the race case as strong as in the preflight case. The proxy also replaces the entire `productFamilyMember` delegate for the
   controller with a single `findUnique`; fine here, but fragile if the controller later uses another method of that delegate.

### Nits

- N1. Validation says 13 e2e tests; the file has 14.
- N2. Preflight uses `this.prisma` outside the update transaction (intended, trigger is the backstop). A one-line comment at the
  call site that it is advisory would help the next reader.
- N3. `placeCount` still increments by 1 per distinct product, not per newly placed item (pre-existing, unchanged); worth keeping in
  mind if two siblings are swapped in at once.
- N4. Prettier would reformat several touched files (the repo does not enforce it in CI and neighbours are also unformatted), so not raised.

## Praise

The error-shape probing (adapter drops the constraint name; commit-failure vs P2039) was done against the real client and drove a
design that is both precise and conservative (exact message plus SQLSTATE, never a prefix or regexp). The unit tests for the mapping
are thorough (prototype keys, cycles, wrong SQLSTATE, near-miss text), and the e2e exercises each trigger through the real client
instead of mocking errors. `newlyPlacedItems` is a clean pure function with an explicit separator test.

## Verdict

APPROVE (suggestions S1 to S4 are optional follow-ups; S1 and S2 are the most worthwhile).
