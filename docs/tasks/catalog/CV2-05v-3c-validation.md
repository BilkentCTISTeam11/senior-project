# CV2-05v-3c - validation

Date 2026-10-29. Spec: `CV2-05v-2-6-wave2-spec.md` rev 3, section 7, test-matrix row "3c", owner answer Q2, architect finding B8.
Branch `feature/cv2-05v-3c`, based on `origin/main` b0ae8a3 (PR #40 = 05v-3a/3b; 05v-2a/2b/2c, 05v-5 and 05v-6b already on main). Nothing pushed or deployed.
No migration and no schema change: the existing `product_family_members` columns and `admin_audit_logs` are used as they are.

## What changed

### API

| area | change |
| --- | --- |
| `GET admin/products/:id` | adds `family: { id, axis, visibleCount, members[] } \| null`. Members are every row of the family, hidden and deleted ones included: `{ id, slug, name, label, axis, colourHex, isDefault, sortOrder, status (DRAFT/ACTIVE/INACTIVE/DELETED), takenDown, visible, thumbnailUrl }`. `visibleCount` tells the UI when the family is not effective (fewer than two visible members). |
| `PATCH admin/products/:id/family-member` (new, `admin-product-family.service.ts`) | body `{ label?, axis?, colourHex?, sortOrder?, isDefault? }`, at least one field. Handler area `catalog` (SUPER_ADMIN, MODERATOR, VENDOR_OPS; ANALYST is read-only, CONTENT_EDITOR has no catalogue area, vendors and customers get `ROLE_FORBIDDEN`). Returns the whole family block. |
| validation | label: surrounding spaces removed, NFC, then `isAcceptableFamilyLabel` (the 05v-5 rule, the same one the database CHECK mirrors) -> 400 `FAMILY_LABEL_INVALID` with `details.reason`; unique within the family case-insensitively (Turkish) -> 409 `FAMILY_LABEL_TAKEN` (a deleted member still holds its label); `axis` is the picker allow-list in the DTO, so `MOUNT`, unknown and lowercase values are 400 `VALIDATION_FAILED`; colour: lowercase `#rrggbb`, 400 `FAMILY_COLOUR_INVALID`, and a colour on an axis without colour (or an axis change that strands a stored colour) -> 400 `FAMILY_COLOUR_AXIS`; `sortOrder` integer 0..1000; no implicit type conversion (`"false"` is not `true`, `null` is refused); unknown fields (for example `name`) refused. |
| default switch | one transaction: the family row is locked (`SELECT ... FOR UPDATE`, so two admins in one family are serialised), the old default is cleared, then the new one is set (the partial unique index is not deferrable). Unsetting the current default is 400 `FAMILY_DEFAULT_REQUIRED` (make another member the default instead). |
| DB backstop | `mapFamilyMemberDbError` maps a CHECK or unique refusal of a member row to the same 400/409 codes (never 500, no constraint or SQL text in the body). Tested against the errors the real client throws. |
| audit | `AuditService.record` in the same transaction, action `product.family_member_update`, `targetType product`, metadata `{ familyId, vendorId, changes: { field: { from, to } }, previousDefaultProductId?, nameUnchanged: true }`. A request that changes nothing answers 200 without an audit row. A refused edit leaves no row and no write. The product `name` is never rewritten (spec 7). |
| take-down / restore | their audit metadata now carries `familyId` when the product is a family member (spec 7); unchanged otherwise. |
| vendor | `GET vendor/products` items and `GET vendor/products/:id` add `family: { id, label, memberCount } \| null` (member count = not deleted; one member query plus one grouped count per page). The 05v-2c PATCH 409 guard is unchanged. |
| OpenAPI | regenerated: new path and schemas `UpdateFamilyMemberDto`, `AdminFamilyResponse`, `AdminFamilyMemberResponse`; `pnpm --filter @keyif/api-client check` equivalent (export, generate, no diff) is clean. |

### Web

| area | change |
| --- | --- |
| `admin/components/FamilyPanel.tsx`, `admin/family.ts` (new) | "Ürün ailesi" card on the admin product detail: every member with swatch, chips (this product, default, status, taken down, "Ad ve etiket farklı"), product name beside the label, edit button per member (not for deleted ones). Inline edit form: label (live count, rename note "Etiketi değiştirmek ürün adını değiştirmez ..."), axis select (the eight picker axes, no `MOUNT`), colour picker + hex field + clear (disabled with an explanation when the axis carries no colour), order, "make default" (disabled for the current default). Client checks mirror the server rules; the server stays authoritative and its codes are shown as words (`admin.family.errors.*`, 409 fallback). Wrapped in `AdminWrite`, so the analyst sees but cannot edit. Focus goes to the label on open and back to the opening button on close/Escape; errors are `role=alert` and linked with `aria-describedby`; 44 px targets; one column on a phone. |
| vendor | `vendor/components/FamilyContext.tsx`: read-only card on the product edit page ("Aile: Gri (5 seçenek)", who manages it, "Bir ürün ailesinin üyesi paket ürün olamaz"), the bundle checkbox is disabled with that text as its description; the product list shows the same line under each member. |
| i18n | `admin.family.*` and `vendor.family.*` in tr and en (plural forms for the count). A locale parity test pins keys, placeholders, axes, statuses and the error codes. |

## Tests

| level | what |
| --- | --- |
| API unit (`admin-product-family.service.spec.ts`, `product-families.query.spec.ts`) | DTO pipe (exact types, null, MOUNT, unknown field), label cleaning, DB-error mapping for every constraint, the service flow on a fake transaction (lock, clear-then-set default, audit in the same transaction, no-op, each refusal writes nothing, raced unique -> 409), `vendorFamilyContexts` (one query + one grouped count per page). |
| API e2e (`test/admin-product-family.e2e.ts`, 44 tests, real database) | admin block with hidden/deleted members and a standalone product -> null; 401, customer/vendor/other vendor `ROLE_FORBIDDEN`, analyst and content editor `ADMIN_AREA_FORBIDDEN`, VENDOR_OPS allowed; 22 validation cases (400, nothing written, no SQL text); 404 for non-member, deleted member, unknown id, 400 for a malformed id; DB-error mapping against the real client; label trim/NFC, product name untouched, audit row content (changes before/after, actor), colour/axis/order edits, no-op without audit row, duplicate label exact/case/deleted, atomic default switch with `previousDefaultProductId`, unsetting refused, concurrent default switches leave one default, concurrent label claims give 200 + 409, a refused combined edit rolls back the default switch; audit log lists the entries and stays append-only; the customer family route shows the new label/order and the editor batch still reports a taken-down sibling's family (saved-design reload); take-down/restore audit rows carry `familyId`; vendor list and detail family line, foreign vendor 404, vendor PATCH to bundle still 409. |
| web unit | `family.test.ts` (label/hex/divergence/draft rules), `FamilyPanel.test.tsx` (15: listing, chips, links, focus, Escape, patch body, colour drop, axis list without MOUNT, validation, default rules, server errors, read-only role, tr and en), `FamilyContext.test.tsx`, `familyLocales.test.ts`. |
| Playwright (`apps/web/e2e/admin-family.spec.ts`, mobile and desktop, `--workers=1`) | panel, no horizontal scroll, 44 px edit target, keyboard open/Escape/focus return, client and server (409) errors, label save with the divergence chip, customer data and audit log show the edit, default switch, colour/axis drop, vendor list line, vendor card and locked bundle checkbox. 6/6 pass; the tests restore the fixture. |

## Checks (mirroring CI)

On scratch resources only: databases `keyif_v3c_api_e2e` (API e2e) and `keyif_v3c_e2e` (web stack, demo seed + `family-variants.sql`), Redis DB 12, bucket `keyif-v3c`, API 3231, web 5431, worker for the e2e; all dropped afterwards.

| check | result |
| --- | --- |
| `pnpm install --frozen-lockfile`, `pnpm --filter './packages/*' build`, `pnpm db:generate`, `pnpm db:deploy` | ok |
| `pnpm lint` (`--max-warnings 0`), `pnpm typecheck` (all workspaces) | clean |
| `pnpm build` | ok |
| `pnpm test` (all workspaces) | 13, 137, 622, 465 (+4 skipped), 1,061 web in 106 files (+1 skipped), 577 api, 407 (+3 skipped), mobile jest 1,173: all pass |
| API e2e with the worker running (`pnpm --filter @keyif/api test:e2e`) | 49 files, 494 passed, 1 skipped |
| api-client regeneration | no diff |
| `admin-family.spec.ts` | 6/6 |
| migration chain | not run: no migration in this part |

## Review follow-up (`CV2-05v-3c-review.md`, APPROVE)

| finding | change |
| --- | --- |
| F1 | Two labels are one option when either the Turkish fold or the default fold matches (`sameFamilyLabel`): "KOYU GRI", "KOYU GRİ", "Koyu Gri" and "SILVER"/"Silver" are duplicates (409). The web divergence chip uses the same rule. Unit and e2e cases added. A mixed pair such as "KOYU GRI" against "KOYU GRİ" is not caught by either single fold; accepted. |
| F2 | When the default moves, the cleared old default gets its own `product.family_member_update` audit row (same transaction, `changes.isDefault` true -> false, `newDefaultProductId`), so a search of the log by that product finds it. |
| F3 | After a server refusal the focus moves to the error alert (`tabIndex -1`); the save confirmation is a live region that exists before its text. |
| F4 | `isDefault: true` on a member customers cannot see (draft, inactive, taken down) is 400 `FAMILY_DEFAULT_NOT_VISIBLE`; the form disables the checkbox with the reason. Other edits of hidden members stay allowed. New tr/en keys and parity test entry. |
| F7 | MODERATOR positive case added to the role test (editing role). |
| F8 | The read-only hint is shown as text on the family panel (not hover only). The rest of the console keeps its hover hint (console-wide, not this part). |
| F5, F6 | Not done: stale-form protection (optimistic concurrency) stays a follow-up; mixed axes inside one family are a product call. |

Re-run on fresh scratch resources (dropped afterwards): lint and typecheck clean; `pnpm test` passes (web 1,064 in 106 files, api 587, other workspaces unchanged); API e2e for `admin-product-family` (now 46 tests), `admin-moderation`, `catalog-bundle`, `product-family`, `-collapse`, `-guards`, `admin-object-products`, `catalog`, `vendor-access`, `admin-foundation`: 147 pass; Playwright `admin-family.spec.ts` 6/6; OpenAPI regeneration shows no diff. Screenshots refreshed. The branch was merged with `origin/main` (still b0ae8a3, nothing to merge).

## Choices to review

1. Handler area is `catalog` (not the class' `catalog`+`moderation`): a label edit is catalogue work.
2. A deleted member is listed (it still holds its label and may hold the default) but cannot be edited (404); the UI shows no edit button. Making another member the default clears a deleted default.
3. `isDefault: false` on the current default is refused rather than leaving the family without a default.
4. Duplicate labels are refused case-insensitively in the application (the database unique index is exact), so "Gri" and "gri" cannot be two chips.
5. The divergence chip is a heuristic: a name of the shape "..., Tail" whose tail differs from the label. An anchor name that itself contains ", " is flagged too (harmless, still true: the name does not end with the label).
6. Vendor `memberCount` counts non-deleted members (drafts and hidden ones included), not the public picker count.
7. The Playwright file changes one shared family: run it with `--workers=1`.
8. The independent review (`CV2-05v-3c-review.md`) approved the part; its findings are in the follow-up section above.
