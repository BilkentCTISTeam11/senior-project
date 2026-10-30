# CV2-05v-3c - independent review (code, API security, web)

Reviewed: branch `feature/cv2-05v-3c` at 9b000ae (base origin/main b0ae8a3). Date 2026-10-29.
Spec: `CV2-05v-2-6-wave2-spec.md` section 7, owner answer Q2, finding B8. Implementer record: `CV2-05v-3c-validation.md`.

**Verdict: APPROVE.** No exploitable vulnerability, no data-integrity defect and no authorisation gap was found. Two small findings (F1, F2) are worth fixing on this branch because they are cheap; the rest are follow-ups.

## What I ran (own scratch resources, all dropped)

Scratch DB `keyif_rev_v3c_e2e` (migrated and seeded), Redis DB 13, bucket `keyif-rev-v3c`, worker running, API ports not needed (supertest).

| check | result |
| --- | --- |
| `eslint --max-warnings 0` on the touched api/web trees | clean |
| `tsc` api, web (+ e2e tsconfig) | clean |
| api unit `src/admin`, `src/catalog/product-families*` | 152 pass |
| web unit `src/admin`, `src/vendor`, `src/i18n` | 45 pass |
| new `admin-product-family.e2e.ts` | 44/44 pass |
| touched/related e2e: admin-moderation, catalog-bundle, product-family, product-family-collapse, product-family-guards, admin-object-products, catalog, vendor-access | 86 pass |
| Playwright `admin-family.spec.ts` | not run (needs the full web stack); I read the spec and the committed screenshots (mobile form, vendor card) instead |

## Authorisation

- Class guard `@Roles(ADMIN)` plus handler `@AdminAreas('catalog')`; `RolesGuard` reads `getAllAndOverride([handler, class])`, so the handler wins. Effective: SUPER_ADMIN, MODERATOR, VENDOR_OPS pass; ANALYST fails closed in `adminMay` (read-only role, non-GET); CONTENT_EDITOR has no `catalog` area; vendors/customers fail the `Roles` check. All server-side, no client trust. The e2e covers 401, customer, owner vendor, other vendor, analyst, editor, VENDOR_OPS. MODERATOR (a listed editing role) is not exercised; it follows from `ROLE_AREAS` and is low risk.
- IDOR: the route is keyed by product id and admin-only, so "across families/products" is not an attack surface; the service re-reads the family after taking the lock and rejects a product that changed family or was deleted meanwhile (404). No path lets a vendor reach another vendor's family: vendor detail uses `owned()`, the list context is built from the page's own ids, and the DB trigger keeps a family single-vendor, so `memberCount` cannot include a foreign product.
- Vendor exposure: only `{ id, label, memberCount }` of the vendor's own listing. No sibling names, slugs, statuses, take-down info or other vendors. Hidden internals are not leaked. `GET admin/products/:id` returns hidden/deleted members, admin only.

## Validation, injection, error bodies

- DTO: `@present()` + `@raw()` give exact types (no implicit conversion of `"false"`, null refused), allow-list axis, whitelist rejects `name`/unknown fields (tested), sortOrder 0..1000, label max 200 before cleaning, then the 05v-5 rule. All writes go through Prisma; the only raw SQL is `SELECT id ... FOR UPDATE` with a bound parameter. No injection path.
- Error bodies: constraint errors are mapped by constraint name (also through the adapter's nested `cause`/meta) to 400/409 codes; the default branch returns the original error to the global filter, which answers a generic 500 with no SQL. `details.reason` is a fixed enum. Tests assert no `product_family`/`23514`/`constraint` text.
- Colour: lowercased server-side, validated, and the axis/colour CHECK is mirrored in the app and mapped as backstop. Good.

## Transactions and races

- One writer per family: `FOR UPDATE` on `product_families`, then a re-read; default switch is clear-old-then-set-new (the unique index is not deferrable), audit row in the same transaction, every refusal throws before any write, and the combined-edit rollback test proves atomicity. The concurrent default test and the concurrent label-claim test (200 + 409, six distinct labels) are deterministic because the lock serialises them. I agree with the design.
- No-op returns 200 with no audit row; correct.
- sortOrder is not unique by design; ties resolve by `productId` in both the admin and the public query, so order is deterministic. No collision hazard.
- Label uniqueness vs writers that do not take the lock (importer, direct SQL): the exact DB unique index remains the backstop and is mapped to 409. Fine.
- Note (info): `FOR UPDATE` also blocks concurrent FK checks of member inserts into the family for the transaction's lifetime; `FOR NO KEY UPDATE` would serialise admins equally without that. Transactions are short; not a defect.

## Audit

- Row in the same transaction, actor, target product, target label snapshot, before/after per field, `familyId`, `vendorId`, `nameUnchanged`. The log is append-only (trigger, tested). Take-down/restore rows now carry `familyId`.
- F2 below: the cleared old default has no row of its own.

## Findings

| id | severity | finding | suggested fix |
| --- | --- | --- | --- |
| F1 | Low-Medium (fix on this branch, cheap) | The "case-insensitive" label check uses only `toLocaleLowerCase('tr-TR')`. For any label with an ASCII `I`, "KOYU GRI" and "Koyu Gri" fold to different keys (`grı` vs `gri`) so both are accepted (verified in node; "SILVER" vs "Silver" likewise). The DB index is exact, so nothing catches it. The test only uses `KOYU GRİ`. Result: visually identical duplicate chips. | Treat two labels as equal if either the `tr-TR` fold or the default (`toLowerCase`) fold matches; add `KOYU GRI` and `SILVER` cases to the e2e and to the unit spec. |
| F2 | Low | When the default moves, the old default's `isDefault: true -> false` is recorded only inside the new default's row (`previousDefaultProductId`). A search of the audit log by the old product shows nothing. | Add `previousDefaultProductId` as a `changes.isDefault` entry on a second audit row targeting the old product, or document the lookup. |
| F3 | Low (a11y) | While a save is pending every field is `disabled`, so the focused control loses focus; after a server error (e.g. 409) focus stays on `body` and the user must tab back. The `role=alert` is announced, which is good. The success `role=status` is inserted together with its text, which some screen readers skip. | On error focus the alert (tabIndex -1) or the label field; render the status container empty first and fill it, or reuse the console's existing live region. |
| F4 | Low (UX) | `isDefault: true` is allowed for a DRAFT, INACTIVE or taken-down member. Public reads fall back to the first visible member (`is_default DESC` among visible rows), so the choice silently has no customer effect. | Show a hint on the form ("this option is not visible yet") or restrict to visible members. |
| F5 | Info | No optimistic concurrency: two admins with stale forms get last-write-wins; the audit row keeps the real from/to, so nothing is lost. | Optional `If-Match`-style `updatedAt` later. |
| F6 | Info | An admin can mix axes inside one family (one member `OTHER`, others `COLOUR`); the union axis is derived. Not wrong, but undefined for the picker. | Product call; no change needed now. |
| F7 | Info (tests) | Gaps: MODERATOR positive case; DB default-conflict only through the mapper, not through the HTTP path; label race exercised only between two PATCHes. The test file is otherwise strong (22 validation cases that assert nothing is written, rollback, concurrency, audit immutability, vendor isolation, saved-design reload). | Add MODERATOR to the role test. |
| F8 | Info (UX) | Read-only role: the Edit buttons are disabled inside `AdminWrite`; the explanation is a hover `title` on the fieldset only (not reachable by touch or keyboard). Matches the rest of the console. | Console-wide, not for this part. |

## Judgement of the implementer's open choices

1. **A deleted member keeps its label reserved: accept.** The database unique index cannot be released without deleting the row, and the default-clearing rule already handles a deleted default. One gap: the admin cannot rename the deleted member (404), so a reserved label cannot be freed. Low; if it ever bites, allow a label-only edit of deleted members.
2. **Unsetting the default is refused: agree.** The importer always writes exactly one default and an "unset" would leave the family relying on fallback. The UI already disables the checkbox with an explanation, and the message tells the admin to pick another default.
3. **"Name differs" chip as a heuristic: acceptable.** It is advisory (warning tone, no blocking) and uses the same Turkish folding as the label check. It will flag names with several commas ("Halı, 160x230, Gri" against label "Gri") and misses names without ", ". Keep, as the chip text says only that the two differ.
4. **Vendor `memberCount` includes drafts and hidden members: acceptable.** The vendor sees only their own family, so no foreign data; the number matches what they manage. The line reads "5 seçenek" while customers may see fewer; the card text already says the team manages the options. Fine.

## Web checks

- Focus: label focused on open, returned to the opening button on close/Escape (effect on `editing === null`), Escape ignored while saving. Fields have labels, hints and errors linked by `aria-describedby`, `aria-invalid`, errors `role=alert`. The colour fieldset is disabled with a reason shown. The Edit button's `aria-label` ("Gri seçeneğini düzenle" / "Edit the Gri option") contains the visible text, so label-in-name holds.
- Targets: buttons, checkbox row, colour picker `min-h-11`/`size-11`; inline product-name links are small text links (acceptable). Phone: single column, no horizontal scroll (Playwright asserts it; the mobile screenshot matches).
- i18n: tr/en parity test pins keys, placeholders, axes, statuses, error codes; `_one/_other` provided; Turkish casing handled with `tr-TR` in `nameDiverges`. Turkish strings read correctly ("Yayından kaldırıldı", "Ad ve etiket farklı", curly quotes).
- Vendor UI: read-only card, locked bundle checkbox with `aria-describedby`; the list line is a `block truncate` span. After a vendor PATCH the detail query is refetched, so the card does not disappear.

## Verdict

APPROVE. Recommended before merge: F1 (and its test), F2 if cheap. Everything else is follow-up.
