# CV3-01b-2 — independent API and security review

Scope: the API side of `git diff 6237909..5ff2a7f` (commits 4bc5d10, 380ad1e, 5ff2a7f), reviewed against
[CV3-01b-config-tables.md](CV3-01b-config-tables.md) rev 2.1: §3.3 (the four allow-list places), §5 (reads), §6.3
(save/check order and `CONFIG_*` 422s), §6.4 and §7. Reviewer: Application Security Engineer sub-agent, 2026-10-30.
Read-only apart from this file. All probes ran on the e2e DB only.

## Verdict: APPROVE WITH CHANGES

Nothing blocks. The allow-list stays in the four places the spec allows. DRAFT content is never served by the
revisions or options reads, or in the share. `configuredLines` never reaches inquiry snapshots, inquiry flags, vendor
subtotals or messaging. The save and check order matches §6.3. The OpenAPI document and the client match the code.

One MAJOR (a reproducible 500 from client input on save and check) should be fixed before `CUSTOM_FURNITURE_ENABLED` is
switched on anywhere. It is cheap, so fix it now. The MINORs are hardening and decisions to record in the spec.

## Findings

### 1. MAJOR: `config.templateRev` above int4 crashes save and check with a 500
- `packages/scene-schema/src/index.ts:283` accepts any positive integer: `templateRev: z.number().int().positive()`.
  `templateRevisionPairs` passes it into `productConfigTemplateRev.findMany({ rev: { in: [...] } })`
  (`apps/api/src/rooms/designs.service.ts:618`). Postgres `integer` rejects any value above 2147483647, and Prisma
  throws `PrismaClientKnownRequestError` ("Value out of range for the type"). The global filter turns that into
  500 `INTERNAL_ERROR` and logs it at error level.
- Reproduced (scratch probe, real `AppModule`, flag on): `POST /designs/:id/check` with one configured module at
  `templateRev` 2147483648 gave **500**. With 9007199254740991 it also gave **500**. `PUT /designs/:id` goes through
  the same `catalogFor` and fails the same way. Nothing is written, but any account can trigger an error-level log
  line on every request (log noise and alert fatigue), and the request never gets its `CONFIG_*` 422.
- With the flag off the request is refused earlier with `FEATURE_DISABLED`. So the bug is latent today and goes live
  with the flag.
- Fix: bound the schema with `templateRev: z.number().int().positive().max(999_999_999)`. That is the same bound as
  the revisions read's `PAIR` regex (`[1-9][0-9]{0,8}`), so the web and the API agree, and the web's
  `/config-templates/revisions` call cannot get a `PAIRS_INVALID` for the whole chunk because of one item. A stored
  scene can never hold a larger value, because saving one has always failed. As defence in depth, have
  `templateRevisionPairs` drop pairs outside 1..2^31-1 before the query. Add a unit test (schema) and an e2e test
  (check returns 400 `SCENE_INVALID`).

### 2. MINOR: a repeated `pairs` query parameter gives a 500 (type confusion)
- `apps/api/src/config-lines/config-lines.controller.ts:61`: `@Query('pairs') raw = ''` is typed `string`, but
  Express parses `?pairs=a&pairs=b` into an array, and `raw.split` then throws a TypeError. Reproduced: **500**
  `INTERNAL_ERROR`.
- Fix: declare it as `@Query('pairs') raw: unknown`. When it is not a string (or is missing), answer 400
  `PAIRS_INVALID`, or 200 `[]` for missing as today. `GET /products/batch` `ids` has the same pattern
  (`products.controller.ts:46`). That one is older than this change; fix it while you are there or open a ClickUp
  item.

### 3. MINOR: the server's revision query loads the product × rev cross product
- `apps/api/src/rooms/designs.service.ts:618-621` filters `productId IN (…) AND rev IN (…)` and keeps only the
  wanted pairs in memory afterwards. The rev set comes from client-controlled `config.templateRev` values (up to 400
  submitted items plus the stored ones). A crafted save, check or autosave can therefore load **every** revision of
  every template in the scene: up to 32 kB of payload each, plus a Zod parse per row in `templateCatalogOf`, on every
  request. Admin authoring bounds the total today, but the cost grows with revision history, and it runs on the
  hottest write path (autosave).
- Fix: query the exact pairs, as `revisionsByPairs` already does (`OR: pairs.map(...)`, at most 2 × items). For large
  scenes, join on `unnest($1::text[], $2::int[])` in raw SQL. Rows read then never exceed what the catalogue uses.

### 4. MINOR: the public share publishes the whole line option catalogue, hidden entries included
- `apps/api/src/config-lines/config-lines.service.ts:189-205` (`sceneReads`) returns every option of every involved
  line, hidden ones flagged, to an **unauthenticated** viewer. It also returns each template's *current* revision
  next to the pinned one. Probe: a hidden finish (`id: 'secret'`) that no item used appeared in
  `GET /public/shares/:token` `configLines`.
- §5 says the share carries what "the shared scene needs". A read-only view needs only the pinned revisions and the
  options the shown configs reference. Hidden entries can be retired finishes, but staged (not yet released) finishes
  are also plausible.
- The exposure is small, because `/config-lines/:id/options` already serves hidden entries to any signed-in account
  and sign-up is open. Still, the share is the one place that is reachable without an account and can be indexed or
  forwarded.
- Fix (choose one and record it in spec §5):
  - (a) trim `sceneReads` to non-hidden options plus the ids referenced by `shown.items[].config`, and serve pinned
    revisions only;
  - (b) accept as is and state in §5 that the share carries the full catalogue of the lines it uses.

### 5. MINOR: the public batch serves the facts of a DRAFT-line template product
- `apps/api/src/catalog/products.service.ts:365`: `GET /products/batch` is `@Public()`. For a template product whose
  line is DRAFT it returns the product row (name, slug, dimensions, vendor) and
  `configTemplate {lineId, lineStatus: 'DRAFT', moduleType, currentRev}` to anyone holding the product UUID. The new
  e2e asserts exactly this (`config-templates.e2e.ts:158`).
- This conflicts with "a DRAFT line is never served" (revisions, options, share). The risk is low: product ids are
  UUIDv7 with 74 random bits, and the batch has always returned any product by id, flagged unavailable.
- Fix (choose one and record it):
  - (a) accept and document in §5 that the batch reveals a DRAFT line's id and status to callers that already hold a
    product id;
  - (b) for a DRAFT line return `configTemplate: { lineStatus: 'DRAFT' }` without `lineId` and `currentRev`. The
    engine needs neither once the line is DRAFT: `configuredItemProblem` stops at `CONFIG_LINE_UNAVAILABLE`, and the
    revisions are dropped. Parity holds as long as the web keeps building the catalogue entry.

### 6. MINOR (judgement on the open question): the platform vendor block in the share and batch payloads
- The public share `products[]` and the public batch carry
  `vendor {id: <fixed platform vendor id>, slug: 'renoda-standart-seri', companyName: 'Renoda Standart Seri'}` for
  platform products (probe P3b/P5). The 01b-1 assertion that the share never contains `renoda-standart-seri` was
  narrowed to `design.cost` (`config-lines.e2e.ts:441`).
- **Judgement: acceptable exposure.**
  - The id and slug are fixed, reserved values that are already in the code (`PLATFORM_LINE_OWNER`).
  - Every public surface keyed on them refuses or 404s: store page, reviews, inquiries, favourites and map, as the
    01b-1 matrix e2e covers.
  - Sign-in and reset are refused, and the account status is locked by trigger.
  - `SharePage` does not render the vendor block, and cost lines never carry it (`configuredLines` has no vendor;
    `vendors` and `lines` exclude template products).
- Requested change: record this decision in spec §3.3, and keep the regression guard that is now implicit. Add one
  assertion that a platform product never yields a store link in web (editor product card or share), for example in
  `templateCatalog.test.tsx` or the share page test. Optionally return `vendor.slug: null` for platform products in
  `toEditorProduct`. That is cheap, but it changes the response type, so only do it if the web change is wanted
  anyway.

### 7. MINOR: `placeable` ignores the line status for an APPROVED owner (forward hardening)
- `apps/api/src/config-lines/template-visibility.ts:18-21` returns true for any APPROVED vendor before it looks at
  `configTemplate.line.status`. Today every line is PLATFORM-owned, and the owner is locked SUSPENDED by
  `admin-vendors.controller.ts:299-300` and a DB trigger, so this cannot be reached.
- Once a VENDOR-owned line exists (the schema has `ownerKind VENDOR`), a DRAFT or HIDDEN line's template would show
  `available: true` in the batch and count as `visible` in `catalogFor`. The save path would still refuse it
  (`configuredItemProblem` checks `lineStatus` separately), but the editor and the server would disagree.
- Fix: `if (p.configTemplate && p.configTemplate.line.status !== 'ACTIVE') return false;` before the vendor check.
  Add a unit test for both owner kinds.

### 8. MINOR: OpenAPI and handler disagree on `pairs`, and an empty read is cached as immutable
- The OpenAPI marks `pairs` `required: true`, but the handler accepts it missing or empty and answers 200 `[]` with
  `Cache-Control: private, max-age=31536000, immutable` (probe P6). The cache header is harmless (an empty answer to
  an empty question), but the contract is inconsistent.
- Fix: either `@ApiQuery({ required: false })`, or 400 `PAIRS_INVALID` for an empty list. Use `no-store` whenever
  `pairs.length === 0`.

### 9. MINOR (nit): `CONFIG_*` 422 details are taken from the first item with that id
- `apps/api/src/rooms/designs.service.ts:476` uses `scene.items.find((item) => item.id === itemIds[0])`. With
  duplicated item ids (which `ITEM_DUPLICATE_ID` flags elsewhere), `itemId`, `currentRev` and `reasons` can describe
  a different item than the refused one. This does not crash and leaks nothing.
- Fix: carry the item (or its index) on the issue, or compute `configuredItemProblem` from the issue's own details.
  `templateIssues` already puts `currentRev` and `reasons` into `details`.

## Checked and fine
- **Allow-list (§3.3):** a grep of `placeable`, `PLATFORM_SHARE_PRODUCT` and `PLATFORM_BINDING_SELECT` finds them
  only in:
  1. `catalogFor` (`designs.service.ts:547,612`);
  2. the editor batch (`products.service.ts:350,365`);
  3. the share item filter (`sharing.service.ts:123`);
  4. the config-line reads (`config-lines.service.ts`: palette `placeable`; revisions, options and `sceneReads`
     select by line, never by vendor).

  The other `platform` matches (admin vendors, products, appeals) are refusals, not let-ins. `catalogFor` also feeds
  the inquiry snapshot (`messaging.service.ts:365`), but `summarizeCost` without templates leaves template products
  unpriced. The e2e asserts that the snapshot holds neither the module nor the platform vendor.
- **Revisions read:**
  - It is authenticated (global `JwtAuthGuard`, 401 tested) and allows at most 100 deduplicated pairs (400
    `PAIRS_INVALID` tested).
  - The id regex is anchored, and rev is ≤ 9 digits (it fits int4).
  - DRAFT is excluded in SQL. Results come only from `product_config_template_revs`, so a non-template product or
    another vendor's ordinary product yields nothing.
  - It sends `immutable` only when complete and `no-store` on a partial answer. There is no global `Cache-Control`
    override.
  - Enumeration needs a template product UUID (v7), and for non-DRAFT templates it reveals only payloads the editor
    is meant to read.
- **Options read:** `ParseUUIDPipe`, 404 for DRAFT or unknown, authenticated, `private, max-age=60`. **Palette:** the
  flag is checked before any query (404 when off), ACTIVE lines only, non-hidden options, `placeable` templates only.
  The three routes do not collide (different path depths).
- **Save and check order:** VERSION check → safeParse → capability → flag rule (`templateProductIds`) → item cap
  (400) → one `catalogFor` (products of the stored and submitted scenes, templates, pinned and current revisions, line
  options) → `CONFIG_*` 422 (fixed precedence, ≤ 10 ids, ≤ 20 reasons, static messages) → surfaces and openings →
  quota → `validateScene` → CAS write. `check` follows the same order without the quota (it never had one).
- **§6.4:** `RUN_MODULE_NOT_TEMPLATE`, `SLOT_KEY_UNKNOWN` and `SLOT_GUEST_NOT_ACCEPTED` come out of `validateScene`
  as BLOCKs, and save answers `PLACEMENT_BLOCKED`. The slot category comes from the server catalogue, never the
  client. "Unchanged" means an exact CV3 identity, `[id, productId, variantId, config, runId, slot]`, so a forged
  item cannot inherit the warning-only treatment.
- **`catalogFor` bounds:** the submitted scene has at most 400 items (the cap is checked before the load), and the
  stored scene is bounded by its own earlier save (192 kB body). That is one `id IN` query of ≤ ~800 ids plus two
  small queries. Finding 3 is the only amplification.
- **Share:**
  - DRAFT-line modules are filtered out of the scene, products, revisions and lines (the e2e asserts that no
    `draftLineId` appears anywhere).
  - Revisions are only those of shown items, and lines only those of shown templates.
  - `design.cost.configuredLines` carries no price and no vendor, and `vendors` never holds the platform owner.
- **`configuredLines`:** grep shows the only readers are `CostResponse` and `summarizeCost`. `DesignSnapshot`
  (`messaging.service.ts:368-385`) whitelists its fields, `withInquiryFlags` reads `vendors` only, and
  `vendor-inbox.service.ts` never sees `configuredLines`.
- **OpenAPI and client:** a fresh export (`nest build` plus the export script, written to the scratchpad) is
  **byte-identical** to `packages/api-client/openapi.json`. `openapi-typescript` regenerated `schema.d.ts`
  byte-identical too. The new routes carry `bearer` security. `PublicShareResponse` requires `configRevisions` and
  `configLines`, and `CostResponse` requires `configuredLines`. The web tolerates their absence (`?? []`) for an
  older API.

## Test evidence (local only: DB `keyif_cv3_e2e`, Redis DB 10, `RATE_LIMIT_ENABLED=false`, suites run one after another)
| Suite | Result |
|---|---|
| `config-templates` | 7/7 |
| `config-lines` | 19/19 |
| `sharing` | 14/14 |
| `custom-furniture-guard` | 13/13 |
| `messaging` | 8/8 |

- Unit: `apps/api` `designs-capabilities.spec` + `src/sharing` 31/31, and `scene-engine` `templateCatalog` +
  `customFurniture` 42/42. `apps/api` `tsc --noEmit` exits 0.
- The e2e DB was already fully migrated (`prisma migrate status`: up to date, 48 migrations). 01b-2 has no
  migrations.
- Probes: one scratchpad vitest file booting the real `AppModule` on the e2e DB, with its own line and template,
  purged afterwards.

  | Probe | Request | Result |
  |---|---|---|
  | P1 | `GET /config-templates/revisions?pairs=X:1&pairs=X:1` | 500 `INTERNAL_ERROR` (finding 2) |
  | P6 | `GET /config-templates/revisions` (no pairs) | 200 `[]`, `immutable` (finding 8) |
  | P2 | `POST /designs/:id/check`, `templateRev` 2147483648 and 9007199254740991, flag on | 500 / 500 (finding 1) |
  | P3a | save of a valid configured module, flag on | 200 |
  | P3b | public share `products[].vendor` | the platform id, slug and name (finding 6) |
  | P3c | public share `configLines` contains an unused hidden option | true (finding 4) |
  | P5 | unauthenticated batch of an ACTIVE-line module | `available: true`, `configTemplate` and the platform vendor block |
- Note: a first attempt at the scratchpad OpenAPI export wrote a stray untracked `__OUT__` at the repo root. It was
  moved to the scratchpad at once, and `git status` is clean.
- Not run: the full API e2e suite, lint, `pnpm -r typecheck` beyond `apps/api`, and the web suites (out of scope).
