# CV2-05v-2a / 2b — independent review

Date 2026-10-29. Reviewed: branch `feature/cv2-05v-2ab`, commits `a8d808b` (2a) and `a9d7f91` (2b), rebased on `origin/main` 631350b.
Against: `CV2-05v-2-6-wave2-spec.md` (4.1-4.6, B1, B2, B7, A1, C1) and `CV2-05v-2ab-validation.md`. No code was changed by this review.

## Verdict

**APPROVE.** No blocking defect. The collapse SQL, the visibility rules and the zero-family behaviour hold up against an independent oracle and
against adversarial fixtures. Five low-severity findings (L1-L5) and two notes are listed; L1 and L2 are cheap and should be fixed in the next
part (2c or 3a) rather than left open.

## What I ran (all on scratch resources, dropped afterwards)

Scratch: database `keyif_rev_v2ab_e2e` (container `keyif-postgres-1`), Redis DB 13, bucket `keyif-rev-v2ab`, API on port 3199 built with `nest build`.
All were dropped/flushed/removed at the end. No reserved port, no other database, no other worktree, no pane, no server touched.

| check | result |
|---|---|
| `tsc --noEmit` (apps/api), eslint on `src/catalog`, `src/health`, the two new e2e files and helpers (`--max-warnings 0`) | clean |
| unit tests (`vitest run`, apps/api) | 50 files, 532 passed |
| `pnpm --filter @keyif/api-client check` (export OpenAPI, regenerate, `git diff --exit-code`) | no diff |
| e2e `product-family.e2e.ts`, `product-family-collapse.e2e.ts`, `catalog.e2e.ts`, `catalog-placement.e2e.ts`, `catalog-surfaces.e2e.ts`, `catalog-bundle.e2e.ts` | 63/63 passed on the second run; the first run had one failure caused by a fixture fragility (L3) |
| oracle run, 2,500 synthetic products + 405 families / 1,215 members (repo fixtures `synthetic-catalog.sql`, `synthetic-families.sql`) with deliberately tied prices, dates, place and view counts, 361 INACTIVE and 205 taken-down products | see below |

Oracle (independent SQL computed outside the app, node script in the reviewer scratchpad):

- 4 sorts x 4 filter sets (none, price range, colour, has3d) paged with `pageSize=7` until exhausted, versus the 60-row page: `total` stable on every page,
  no repeated id, no repeated `family.id`, paged count equals `total`, paged prefix equals the whole page, every card is a visible member of its group.
  Unfiltered `total` equals the oracle's distinct-group count (1,417 groups from 1,978 visible rows).
- `price_asc` representative price equals the cheapest visible member of the group, for every card of page 1; `price_asc`/`price_desc` are monotone;
  `newest` is non-increasing by oracle family age (min `created_at` over visible members).
- Text queries (4 queries x relevance/newest/price_asc) paged with `pageSize=5`: no duplicate, no gap, prefix equal.
- Per card (150 cards over 3 listings): `memberCount`, `priceMin/priceMax` equal the oracle over visible members only, first swatch is the card product, no swatch
  is a hidden member. Lazy route for 300 families: no hidden member ever appears. `GET /products/batch`: `familyMemberCount` visible-only, `familyId` kept for withdrawn rows.
- Vendor `productCount` equals the oracle `count(DISTINCT gid)`; every category-tree node (all roots and all descendants) equals the `total` of the matching
  subtree listing, including families split across leaves.

Hand-built fixtures: default member taken down (representative falls to next `sort_order`), INACTIVE requested row, only one visible member left (card `family: null`,
route `null`), family of a PENDING vendor (route `null` even for an ACTIVE or INACTIVE member), non-UUID id (400 `BAD_REQUEST`, no SQL reached).

## Findings

### Correctness of the collapse SQL: no defect found

- Representative choice follows spec 4.5: filters run per member, `DISTINCT ON (gid)` with default first, `sort_order`, id; price sorts take the cheapest/dearest
  matching member; relevance with `q` takes the best-ranked member. A colour or price filter shows the family through the member that matches.
- `total` is `count(DISTINCT coalesce(family_id, id))` over the same predicate as the id query, so page count and total agree (proved by the oracle).
- Every ordering ends in the member id (`id ASC`, `gid ASC, id ASC` for `newest`), so OFFSET paging is stable. `view_count` is mutable by view logging (pre-existing, not
  introduced here).
- `family_created_at` is computed independently of the request filters (the `fa` join), so a colour filter cannot lift an old family; the windowed home query
  correctly requires that no visible picker member is older than the window.
- The picker allow-list is applied in SQL as `m.axis::text = ANY(...)` (B1); the non-picker member is excluded from `matched` and from the category counts. `Prisma.raw`
  is used only on closed string-literal unions (`'m.axis' | 'm2.axis'`, alias unions in `publicWhere`), never on input; all request values are bound parameters.
  Alias collisions with `m`, `fa`, `reps`, `matched` do not occur in `list()` (its subqueries use `c`, `sub`, `ss`, `sl`, `a`, `r`).
- Category tree: standalone rows plus a set union of family ids up the tree. A visible non-picker member is in neither set, which matches the listing (never a card).

### Security: no IDOR or leak found beyond the intended B7 exception

- `GET /products/:id/family` is `@Public`, throttled (120/min), UUID-validated by `ParseUUIDPipe`. Siblings are always selected through the public predicate
  (`ACTIVE`, not deleted, not taken down, vendor `APPROVED`); hidden siblings never appear. DRAFT, deleted, unknown and standalone ids return JSON `null`, as does a
  member of a non-approved vendor (the vendor filter empties the family). An uppercase UUID passes the pipe and returns `null` (stored ids are lowercase); harmless.
- The `@Res()` use bypasses no interceptor (the app registers none); errors are thrown before `res.json`, so the global filter still shapes them.
- The response carries no provenance, source, licence, vendor-private or batch data (e2e asserts the key set; I confirmed the live JSON).
- `GET /health` `capabilities` is a static build-time array of two `name@version` strings. It reveals feature names only (no version, commit, host or config).
  Acceptable for an unauthenticated probe endpoint, and needed by the importer gate (A1).

### The unlisted `cardsByIds` change: correct

Hiding taken-down products from `cardsByIds` is correct and required by spec 4.2. Admin takedown (A11) is documented as "hidden everywhere public"; `home.service`
`publicCards` and the detail route already enforce it, so favourites were the only public surface still showing them. INACTIVE/DRAFT/deleted were already dropped
there, so only `takenDownAt` is new. One loose end (L4): `FavoritesService.add` still accepts a taken-down product, which then can never be displayed.

### Zero-family identity claim: holds, with two caveats

By construction the new SQL equals the old one without family rows (`gid = id`, `family_created_at = created_at`, same sort columns, same final order), and the byte-equal
55-request snapshot at 7,705 products supports it. The normalisation is fair for `family`/`familyId`/`familyAxis`/`familyMemberCount`: the script asserts each is `null`/`0`
before removing it. Caveats, neither a defect:

1. `otherFromVendor` is dropped from the comparison entirely (`--drop-others`). The new query also adds the vendor-`APPROVED` predicate and the id tie-break. A
   set comparison (or a comparison on products without `place_count` ties) would have been stronger than dropping the list; reasoning shows the set is the same
   whenever the detail route itself serves the product (vendor approved).
2. The old vendor page ordered by `createdAt desc` only, with no id tie-break (the listing and home already had one). If live rows share a `created_at`
   (bulk-inserted seed/import rows), the vendor page order of those rows can change from heap order to id order after deploy. The synthetic fixture has distinct
   minutes per row, so the snapshot cannot show this. Cosmetic and deterministic now, but "all public outputs unchanged" is only strictly true up to tie order.
   The planned live before/after snapshot would reveal it; expect it and do not treat it as a regression.

### OpenAPI / client

Regeneration is exact (`api-client check` leaves no diff). The lazy route is typed `ProductFamilyDetailResponse | null` (`anyOf` with `{type: null}`), `HealthResponse.capabilities`
is required, `FamilyAxis` is a single shared enum. Gap (L5): the path parameter `id` is documented as plain `string` without `format: uuid`, and the 400 shape is not listed.

### Test quality

Good: behaviour is tested end to end (hidden members, split family, taken-down default, B2 with a filter, tree equals listing total, 40/41 cap), plus a reusable
`expectNoDuplicateFamilies`. The unit "SQL shape" tests are regex checks over the text and only guard against accidental edits; the e2e and the oracle above carry the real
weight. Gaps are in L2, L3 and L5.

## Low-severity findings

**L1. Lazy route exposes a DRAFT product that was taken down.** `withdrawnOnly` is `deletedAt === null && (status === 'INACTIVE' || takenDownAt !== null)`, so a
`DRAFT` product with `taken_down_at` set is returned as `available:false` with slug, price, dimensions and thumbnail (reproduced: the member with status DRAFT and a takedown
returned 200 with the full row). Spec 4.3 allows only INACTIVE or taken-down rows and says a DRAFT yields `null`. Requires knowing the UUID, so low. Fix: require
`status IN ('ACTIVE','INACTIVE')` in the taken-down branch, and add the e2e case (the e2e has DRAFT and taken-down separately, not combined).

**L2. A family above 40 visible members is collapsed in listings but treated as "no family" on cards.** `FAMILY_MAX_MEMBERS` is enforced in TypeScript only; the collapse SQL has
no cap and the database has none. Reproduced with a 43-member family: the listing shows one card with `family: null` and no picker, `total` drops by 42, and the other 42
products are unreachable from every listing. Needs corrupt data (importer/PATCH should cap at 40), so low, but "fail closed" should not hide products. Fix: cap at write time
(2c/6c guard) and/or exclude families above 40 from the collapse so they stay separate cards. The same mismatch exists for a member that fails `toMemberRow` narrowing
(no placement geometry): collapsed but not in swatches.

**L3. Time-fragile e2e.** `product-family-collapse.e2e.ts` `GET /home NEW_ARRIVALS` uses `days: 3, limit: 24` on a shared database; the 45 demo-seed products are inside the 3-day
window, and their `created_at` is newer than the fixtures (10-40 s old) when the seed ran less than about 40 s before the test. Reproduced on a freshly seeded database
(`expected ['s2'] to equal ['s2','fb1']`); it passes once the seed is older. In CI the gap is normally large, but the test should not depend on it. Fix: `limit` well above the
seed size, or fixture ages beyond 1 minute with a separate vendor filter, or assert against the module's own ids only.

**L4. `FavoritesService.add` accepts a taken-down product** (its `where` lacks `takenDownAt: null`) although the list now hides it, and `GET /favorites/ids` still returns it. Add
`takenDownAt: null` to `add`, and decide whether `ids` should follow. Out of the 2ab scope; track it.

**L5. OpenAPI detail.** Add `format: uuid` to the path parameter (`@ApiParam`), and list the 400 for the lazy route. A lowercase-only note would also help.

## Notes (no action)

- The `family-read@1` / `family-collapse@1` keys are static, so the deploy gate (A1) is only as honest as the build; keep the "never remove while an importer depends" comment.
- Latency (list p95 32.6 ms with 1,340 families, tree p95 21 ms at about 7.7k products, gates 150/100 ms) is plausible and my runs on a smaller set showed no outlier; I did not re-measure.

APPROVE
