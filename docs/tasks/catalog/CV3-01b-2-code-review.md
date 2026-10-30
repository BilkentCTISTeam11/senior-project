# CV3-01b-2 — independent code and web review

Scope: `git diff 6237909..5ff2a7f` (4bc5d10b scene, 380ad1eb api, 5ff2a7f2 editor) against
[CV3-01b-config-tables.md](CV3-01b-config-tables.md) rev 2.1 (01b-2: §3.3 allow-list, §5, §6.1, §6.3, §6.4, §7, §9).
Focus: engine (`templateCatalog.ts`, `customFurniture.ts`, `validation.ts`, `cost.ts`, `productDims.ts`) and web
(`editor.api.ts`, `EditorPage.tsx`, `editor.store.ts`, `SharePage.tsx`, `CostSheet.tsx`, i18n, `templateCatalog.test.tsx`).
The API/security review runs separately; API code was read only where it feeds the engine (`catalogFor`,
`templateCatalogFor`, `assertConfiguredItems`, `evaluate`, batch, share, messaging).

## Verdict: APPROVE WITH CHANGES

No blocking or major defect. The engine contract is clean: one builder (`templateCatalogOf`) on both sides, one
availability predicate (`placeable`) on both sides, fail-closed slot and revision handling, and configured modules
never reach `lines`, `vendors`, totals, inquiry flags or the inquiry snapshot. The findings below are small fixes:
one visible cost-panel defect, the share view never showing configured modules, and some hardening of the implicit
"no catalogue means skip the rules" contract.

## Checks run (actual output, this review)
| Check | Result |
|---|---|
| `packages/scene-engine` `pnpm test` | 42 files, 708/708 passed |
| `apps/web` `pnpm test` | 112 files, 1090 passed, 1 skipped |
| `packages/scene-engine` `pnpm typecheck` | clean |
| `apps/web` `pnpm typecheck` (incl. e2e tsconfig) | clean |
API unit/e2e were not re-run here (the implementer reports 658/658 unit and 538 e2e passed; the API review owns them).

## Verification notes (what holds)
- **Parity of `TemplateCatalog`.** API `templateCatalogFor` (`designs.service.ts:607-628`) and web `fetchTemplateCatalog`
  (`editor.api.ts:177-193`) both feed `templateCatalogOf` with (a) products carrying `configTemplate` +
  `available = placeable(p)` (the same function, `template-visibility.ts:18`; batch `products.service.ts:365`), (b) the
  pairs from the same `templateRevisionPairs`, (c) line option rows. Soft-deleted products are absent on both sides
  (`catalogFor` `deletedAt: null`; batch omits `configTemplate` when `deletedAt`, deviation 9). DRAFT revisions are
  dropped inside the builder, so the API (which does not filter DRAFT in its own query) and the web (whose reads never
  serve DRAFT) end with the same revisions. The only structural difference is DRAFT `lineOptions` (finding 6), which
  no rule reads.
- **`templateIssues`.** New/changed vs unchanged is decided by the full CV3 identity (`customFieldsOf`: id, product,
  variant, config, runId, slot), counted one stored identity per item, so a copy of a stored broken item BLOCKs.
  Slot issues downgrade only when guest and host are both unchanged (`pairKept`, `customFurniture.ts:271`). A missing
  host revision or unknown host template gives `SLOT_KEY_UNKNOWN` (fail closed); a guest without a category id gives
  `SLOT_GUEST_NOT_ACCEPTED` (fail closed). Slot checks run only for `valid`/`duplicate` guests, so invalid hosts stay
  with `SLOT_HOST_INVALID` and `host.config!` is safe.
- **Template-rule call sites.** API: the only `validateScene` call is `evaluate` (`designs.service.ts:645`), which
  always passes `templates` and a baseline built with them; save and check load the catalogue once and reuse it
  (§6.3 order: flag → item cap → `catalogFor` → `CONFIG_*` → quota → `validateScene` — matches). `get` and the share
  go through `evaluate` too. `recessPreflight.ts` is a structural script (no CV3 data needed). Web: every
  `validateEditorScene` call passes `customFurnitureBaseline`, which carries the catalogue from `load`/`markSaved`;
  the one bare `validateScene` call is `cancelDrag` (finding 3).
- **Cost.** `configuredLines` take name from the snapshot and line/moduleType from the catalogue, sizes from the
  config; no price or vendor. A configured item outside the snapshot or catalogue is `unpriced`; a template product
  without config is `unpriced` by either marker. `withInquiryFlags` reads `vendors` only; the inquiry snapshot
  (`messaging.service.ts:366-389`) is an allow-list (`surfaceLines`, `vendors`, `lines`) and never copies
  `configuredLines` or `unpriced`, so calling `summarizeCost` there without a catalogue is harmless.
- **Web.** No request without template products (tested). DRAFT lines get no options request (tested). Revisions are
  chunked at 100 pairs. Caching relies on the HTTP cache (`immutable` revisions, 60 s options), which is adequate for
  a once-per-load read. The batch maps the vendor block field by field, so `vendor.platform` never leaks into the
  payload.

## Findings

1. **MINOR — Cost panel says "no products placed" next to the configured modules.**
   `apps/web/src/editor/sheets/CostSheet.tsx:59` shows `editor.costEmpty` ("Henüz ürün yerleştirilmedi.") whenever
   `cost.vendors.length === 0`. A kitchen-only design (flag on) therefore shows "no products placed" directly above
   the "Ölçüye özel (fiyat teklifle)" list. Fix: `cost.vendors.length === 0 && configured.length === 0`, and add the
   case to `templateCatalog.test.tsx` (a scene with only a configured module must not contain the empty text).

2. **MINOR — The share view never lists configured modules.** `SharePage.tsx:46-67` does not pass
   `customFurnitureEnabled`, and the share response carries no `features`, so `CostSheet` always hides the section on a
   share (`CostSheet.tsx:56`). The server's `publicCost` does contain `configuredLines`. With the flag on (05a), a shared
   kitchen would show a 0 total and no mention of the modules. Fix (pick one): add `features: {customFurniture}` to
   `PublicShareResponse` and pass it to `load`, or show the section on the share whenever `configuredLines` is
   non-empty (they exist only if they were placed under the flag). Either is small; if it is deferred to 05a, record it
   in the spec.

3. **MINOR — Deviation 6 is safe today, but the skip is implicit and one web path already misses it.**
   `validation.ts:800` runs the template rules only if `templates` or `previousCustomFurniture.templates` is set. All
   current API and web call sites satisfy this, except `editor.store.ts:1934` (`cancelDrag`), which calls
   `validateScene(room, dragStartScene, dimsOf(products))` with no baselines at all: after a cancelled drag the issue
   list has no template rules (and, pre-existing, no C1 downgrades) until the next action. Fixes: (a) route
   `cancelDrag` through `validateEditorScene(... get().customFurnitureBaseline)`; (b) harden the contract so a future
   caller cannot skip silently, e.g. make the second parameter of `customFurnitureBaselineOf` required
   (`TemplateCatalog | null`, structural callers pass `null`), or have `validateEditorScene` also pass
   `templates: customBaseline?.templates ?? new Map()` so the editor never runs without the rules.

4. **MINOR — A failed template read makes the design unopenable.** `EditorPage.tsx:54-78`: any rejection from
   `fetchTemplateCatalog` (a transient 5xx, or the options read 404ing because an admin moved the line back to DRAFT
   between the batch and the options read — `PATCH` allows `status: DRAFT`) ends in `setLoadError`, so the whole editor
   fails to load. The engine already degrades safely with a partial catalogue (kept items only warn, new configured
   items BLOCK, the server re-checks on save). Suggest catching per read: `Promise.allSettled` for the option reads
   (a missing line → `EMPTY_OPTIONS` via the builder) and a caught revisions read (→ no revisions), optionally with a
   toast; keep the hard failure only for the batch.

5. **MINOR — 422 details can describe the wrong item when ids are duplicated.** `designs.service.ts:476-477` picks
   `first` with `scene.items.find((item) => item.id === itemIds[0])`. `assertConfiguredItems` runs before
   `ITEM_DUPLICATE_ID` is raised, so with two items sharing that id `find` may return the other one; `currentRev` /
   `reasons` are then missing or belong to a different item. Fix: take `currentRev` from the issue's own
   `details.currentRev` (already set by `templateIssues`), and compute `reasons` from the item object that produced
   the issue (e.g. let `templateIssues` return the item alongside, or iterate the changed items with
   `configuredItemProblem` directly).

6. **MINOR (parity nit) — The same inputs do not yield an identical catalogue for DRAFT lines.**
   `templateCatalog.ts:82-83` empties `revisions` for a DRAFT line but keeps `lineOptions`; the API passes the DRAFT
   line's options (its `configLine.findMany` has no status filter, `designs.service.ts:621-624`) while the web never
   reads them, so `lineOptions` differ. No rule reads them (DRAFT is `CONFIG_LINE_UNAVAILABLE` first), but a future
   deep-equality parity test or a rule that reads options before the status check would diverge. Fix: in the builder,
   `lineOptions: template.lineStatus === 'DRAFT' ? EMPTY_OPTIONS : …`, so the claim "same builder, same catalogue" holds
   literally.

7. **MINOR (nit) — The web asks for DRAFT pairs, which turns the revisions response uncacheable.**
   `editor.api.ts:183` builds pairs from all template products, including DRAFT ones, whose pairs the server never
   returns; the response is then partial and `no-store` (by design, deviation 3), so every load of such a design
   re-fetches that chunk. Filter DRAFT templates out of the pairs, as is already done for `lineIds` on line 187.

8. **MINOR (note for 05a) — The editor catalogue is fixed at load.** `addProducts` (`editor.store.ts:1629`) does not
   extend `templates`. No 01b UI can add a template product (they are hidden from every public listing), so this is
   correct today; once 05a's palette adds modules in-session, the editor would flag them `CONFIG_TEMPLATE_UNKNOWN`
   while the server accepts them. Record it in the 05a spec (refresh the catalogue for newly added template products).

## Implementer deviations
- **1 — `available` on the catalogue entry: ACCEPT.** §6.3's visibility rule (INACTIVE product, taken down,
  unavailable platform product → `CONFIG_LINE_UNAVAILABLE`) needs it, and both sides compute it with `placeable`.
  Add it to the §6.1 type in the spec (rev 2.2).
- **5 — Unchanged means same CV3 identity: ACCEPT.** This is stricter and more correct than reusing issue keys: a
  changed item can never inherit a stored downgrade, a copy of a stored broken item BLOCKs, and slot downgrades need
  both ends unchanged. `SLOT_KEY_UNKNOWN` on a missing host revision is the right fail-closed choice. One consequence
  to note in the spec: changing only `variantId` of a stored module on a retired revision turns its warning into a
  BLOCK (the item must be reconfigured to the current revision).
- **6 — Engine skips template rules without a catalogue: ACCEPT WITH CHANGE (finding 3).** Every production call site
  supplies one, except the `cancelDrag` path. Make the skip explicit so it cannot happen by omission.
- **8 — `itemCount` unchanged; configured items are `unpriced` without a known template: ACCEPT.** The spec's
  "`itemCount` keeps `items.length`" is the design column (`designs.service.ts:322`), which is unchanged;
  `CostSummary.itemCount` stays the priced-line count. The new `unpriced` entries cannot leak: the inquiry snapshot
  does not copy `unpriced`, and every editor/API path that renders cost passes the catalogue. The panel's existing
  "no longer in the catalog" wording fits those items (deleted template or a non-template configured item).

## Open question: platform vendor block in product payloads
Keep it for 01b. The batch maps `vendor {id, slug, companyName}` explicitly (no binding leak), and no 01b surface
renders a template product's vendor: cost groups exclude template products, the only `/p/` link is inside vendor
groups, and catalogue search never returns them. The slug and name are reserved, public brand strings, not secrets.
For 03/05a, when a product panel or palette first shows template products, add an explicit marker (for example
`vendor.platform: true`, or `vendor: null` for template products in the batch) and have the web suppress the store
and product links, instead of letting them land on 404s.
