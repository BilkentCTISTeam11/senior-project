# CV2-09 split review (independent architect check)

Date: 2026-10-27. Reviewer: independent Software Architect (did not write the specs). Scope: uncommitted
CV2-09 split (index, 09a1, 09a2, 09b1, 09b2, 09d, the two pointer files, the mapping table at the end of
`CV2-09-architect-review.md`) against `CV2-09-architect-review.md` (C1-C16, D1-D8) and the tree at HEAD
`df1673c`. Docs only: no code, DB, server, network, test run, commit or stash. The only file written is this one.
A previous reviewer's two open points are confirmed below as S-01 and S-02.

> **Update 2026-10-27:** the owner resolved S-06 (decision E1: no `recessOriginVerified` column, attestation or evidence field) and accepted E2. References to `recessOriginVerified`/`originEvidence` below, including the S-01 and S-08 quoted text, are historical; the specs no longer contain them (see `CV2-09-architect-review.md`, "Owner decisions 2026-10-27 (E1, E2)").

## Verdict: APPROVE WITH FIXES

The split is faithful to the approved decisions, internally consistent on the rejected deck rule, and the
code citations are accurate. Two release/contract gaps (S-01 High, S-02 Medium) and one ownership gap
(S-03 Medium) must be fixed in the docs before any part is dispatched for implementation. S-04..S-09 are
small and may be fixed in the same edit pass.

## 1. What was verified (no change needed)

- **Mapping table, C1-C16 and D1-D8.** Every row was read against the cited section. All 24 rows point to a
  section that actually contains the claimed rule. All 20 markdown anchors/links across the CV2-09 files
  resolve (scripted check: 0 missing files, 0 bad anchors). Specific spot checks that held: C3 (null evye
  at migration, SURFACE-only depth) a1 §2 + a2 §2; C7 approve/PATCH/make-current revalidation a1 §4;
  C10 reason table with no new IssueCode (`ANCHOR_SURFACE`, `ITEM_OVERLAP`, `SURFACE_HOST_NO_LONGER_ALLOWED`
  exist, `validation.ts:84-90`) a2 §3; C11 candidate cap + saved overflow marks host and all children
  a2 §3; C14 no height handle / nested guard only on SURFACE branch (`editor.store.ts:1293`) b1 §3;
  C15 WebGL-first + negative-control pixel probes b2 §6; C16 grazing/proxy/shared predicate b2 §4/§6;
  D2, D4, D5, D6, D7, D8 likewise.
- **Deck rule gone from the active flow.** `grep deck` over index/a1/a2/b1/b2/pointers: every hit is a
  negation ("not a deck proof", "no deck support", "out of scope", "withdrawn"). No `deckRegions`,
  `mountsOn`, `RECESSED_TOP`, `ON_GUEST`, `rimHeight` or "closed" claim remains in an active part.
  09d states "The deck finding is not closed" and is labelled deferred planning, not an implementation
  allowlist. The two pointer files withdraw the old closure paragraph. Taps are ordinary CV2-08 guests on the
  vanity/worktop root in index §3, a2 §3, b1 §4 and the E2E.
- **Cited files exist.** All ~50 existing files in the a1/a2/b1/b2/09d allowlists exist (only
  `apps/web/src/editor/issues.test.ts` is missing, and b1 §5 correctly marks it "(new)"). All spot-checked
  line anchors land on the cited symbol: `schema.prisma:443/:644/:712`, `anchors.ts:46`,
  `placement.ts:8`, `products.service.ts:188/:229`, `designs.service.ts:213/:224`, `product.response.ts`
  class lines `:28/:76/:88/:94/:130/:165`, `surfaceBindings.ts:11/:30`, `validation.ts:278`,
  `surfaceSupport.ts:86/:135`, `geometry.ts:69`, `surfacePlacement.ts:68/:151/:166`, the `editor.store.ts`
  list (`:359/:524/:532/:554/:726/:777/:1139/:1284/:1293/:1352/:1375`), `editor.api.ts:108`, `issues.ts:5`,
  `PlacedItemMesh.tsx:45/:56/:585/:598/:620/:641/:678/:705/:717/:731/:747/:974`, `Viewport.tsx:178/:184`,
  `lampShadows.ts:8`, `EditorPage.tsx:149`, `category-roles.json:662/:1030/:1043/:1087`. One off-by-one
  only (S-09).
- **Scene-schema compatibility and live data.** `PlacedItemSchema` (`packages/scene-schema/src/index.ts:186-198`)
  and `SCHEMA_VERSION = 1` are untouched by every part; a2 §1/§5 say so explicitly, b1 adds no API
  parent fields, 09d adds nothing now. The only data effects are (a) the a1 additive migration (see S-05),
  (b) in-memory load resnap of supported guests (D5-approved, no dirty/history, persists only on the user's
  next authoritative save). No part rewrites `assetVersion` or stored scenes.
- **Independent implementability and order.** a1 is genuinely separable (pure resolver, selects, DTOs,
  moderated endpoints, migration; "validateScene must be identical" is a stated test). a2 depends only on
  a1 outputs. b1 needs a2 queries. b2 needs a2 descriptors. Each has an exact file list and a concrete test
  list. Gaps in this chain are S-01, S-03, S-04.

## 2. Findings

### S-01 (High) - No release boundary between 09a2 and the old editor (confirms previous point 2)

**Doc §:** index §1 (table, "09a2: After a1; consumer placement waits for b1+b2"); a2 §6 last line;
a1 §1 ("inert"); b1 header.

**Problem.** The only guard is prose ("not a consumer feature release alone"). It is not a gate:
- 09a2 changes server-side `validateScene` the moment it deploys (`designs.service.ts:264`, shared engine).
- 09a1's admin/vendor UI can already store a positive `recessDepth` + `recessOriginVerified` + RECTANGLE
  on an asset, and a positive `defaultRecessDepth` later. Nothing prevents that before 09b1+09b2.
- The old editor offers such a product as an ordinary SURFACE guest at `topY`
  (`editor.store.ts:359-370` dims, `surfacePlacement.ts:8` identity base). Once 09a2 is live and the
  asset has depth, the server blocks that save with `base-height` (stored y must equal `topY - depth`).
  The product becomes unplaceable/unsavable until b1+b2 ship, and already-saved ordinary placements of it
  flip to BLOCK.
- Same exposure inside the branch: b1 can be merged before b2 and would expose the picker while the host
  still covers the bowl (b1 header says "do not", but nothing enforces it).
- Evidence that web ordering is not the problem: the mobile app loads the same web build through a URL
  (`apps/mobile/src/app/editor/[designId].tsx:110` `editorUrl(WEB_URL, ...)`), so there is no separate
  native editor to order. The real stale clients are open browser tabs/PWA sessions on the old bundle. The
  API has an env-switch precedent (`apps/api/src/config/env.schema.ts:16`, `RATE_LIMIT_ENABLED: bool.default(true)`).

**Exact text fix.**
1. Index §1, insert after the table:

   > **Activation gate (blocking for a2/b1/b2 merge order).** The API reads boolean env `RECESS_ENABLED`
   > (`bool.default(false)` in `apps/api/src/config/env.schema.ts`, the same pattern as `RATE_LIMIT_ENABLED`).
   > When false, the single resolver wiring (`designs.service.ts catalogFor`, `products.service.ts`
   > editorBatch/detail) returns `resolvedRecessDepth=0`, `recessEligible=false`, `recessPlacementReason=null`
   > for every product, whatever metadata is stored, so `validateScene`, the editor picker and the renderer
   > behave exactly as before. 09a1, 09a2, 09b1 and 09b2 merge with the flag off. The flag is turned on per
   > environment only after 09b1+09b2 are deployed there; turning it on is a separate owner-approved step,
   > and on live it needs the owner's go and a backup if recess metadata is written in the same step. No
   > positive `recessDepth`, `recessOriginVerified` or `defaultRecessDepth` may be written to live data
   > before that step. A stale open tab after the switch gets the existing `base-height` BLOCK on
   > check/save until reload; this is accepted (D5, no snapshot). The mobile app uses the same web build
   > through its WebView URL, so no native ordering is needed.
2. a2 §1, append: "09a2 resolves recess only when the activation gate (index §1) is on; with the gate off
   the engine receives `resolvedRecessDepth=0` and is behaviour-identical to today."
3. a2 §6, add test: "Gate off: `validateScene` output on a fixture with populated positive metadata is
   identical to the pre-change output (server and web). Gate on: existing a2 tests."
4. b1 §6 and b2 §6, add: "No recess picker or mask is reachable with the gate off (store and render tests)."
5. a2 §6 last line, replace "09b1+09b2 must ship together before placement is offered" with
   "09b1+09b2 must be deployed before the gate is turned on (index §1)."

### S-02 (Medium) - Historical-asset diagnostics are not bound to one contract (confirms previous point 1)

**Doc §:** a1 §3 (second sentence of the first paragraph; last paragraph on selects); a2 §2
("absent current asset on a positive request"); a2 §6 parity bullet.

**Problem (evidence).** a1 §3 says that with no current asset a "positive raw metadata on a validated
historical candidate" must still yield failure reason `recess-depth`. The three asset reads cannot supply
that candidate consistently:
- `products.service.ts:286` (`editorBatch` `memberInclude`): all VALIDATED versions, newest first. It
  can see a historical candidate.
- `products.service.ts:353` (detail): `isCurrent: true, status: 'VALIDATED', take: 1`. It cannot.
- `designs.service.ts:224` (server validation): same current-only `take: 1`. It cannot.
- `products.service.ts:229` (legacy editor asset): `find(isCurrent) ?? assets[0]`.

So a product with historical positive metadata and no current asset gets `recess-depth` from the editor batch
only; detail and server see "no request". The scene cannot carry the request either: `PlacedItemSchema`
(`scene-schema/src/index.ts:186-198`) has no recess field, so the server derives only from catalogue data.
For a saved sink at `baseY` the server then reports the legacy `base-height` BLOCK, while the editor says
`recess-depth`. a2 §6 requires server/browser parity of `code/severity/reason/itemIds`, so that test would
fail or be vacuous. Safe (both block) but the diagnostic contract is split.

**Exact text fix (narrow option; keeps D6 "no historical geometry ever").**
Replace in a1 §3 the sentences "No current asset means resolvedRecessDepth 0; if a positive fallback ...
(diagnosis only, never use its geometry/depth). A newest validated but non-current asset is never a depth
source." with:

> No current asset means `resolvedRecessDepth` 0. `recessPlacementReason` is `recess-depth` for a missing
> current asset only when the category rule default is positive (a request that needs no asset). Raw
> metadata on a non-current asset is never read by any path, including diagnosis. Every consumer
> (`designs.service.ts:224`, card `products.service.ts:155`, `editorBatch` `:286` including bundle members,
> detail `:353`) obtains the asset through one helper `pickCurrentValidated(assets)` exported from
> `recessMetadata.ts` and passes only that row (or null) to `resolveRecessMetadata`. A saved guest whose
> product has no current asset and no positive default is ordinary in all paths; if its y was saved at
> `baseY` it receives the existing `base-height` BLOCK identically from server and editor.

In a2 §2 replace "absent current asset on a positive request" with "no current asset while the category
default is positive, or the current asset's raw depth is positive". Add to a1 §6 and a2 §6: "Parity matrix:
(current | newest-validated-only | none) x (rule default null | positive) through designs.service, detail,
editorBatch and web `dimsOf` must give identical `(resolvedRecessDepth, recessEligible, reason)`."

### S-03 (Medium) - Nobody owns the saved-scene cutout feed and the "first four by ID" rule

**Doc §:** a2 §2/§5; b2 §2 (last bullet), §3, §5; b1 §5.

**Problem.** a2 exports only `recessPlacement(scene, products, guest, candidateHost, polygon)` (a candidate
query) plus `recessMaskContainsPoint`. Rendering a saved, read-only, walkthrough or undo scene needs
host -> cutouts for the whole scene. No spec names that function or the store selector that feeds
`PlacedItemMesh`. b2 §2 makes the renderer "draw first four in ascending unique child ID", which is policy
logic in the renderer and contradicts b2's own "No independent renderer reconstruction of policy". The
b1/b2 allowlists both touch `PlacedItemMesh.tsx` but neither lists the store selector. b2 cannot be
implemented or reviewed alone against a defined input.

**Exact text fix.**
- a2 §2, add: "Export from `recessPlacement.ts`: `recessCutoutsByHost(scene, dimsById): Map<hostItemId,
  { cutouts: RecessCutout[]; overflow: boolean }>`. `cutouts` holds at most four, first four by ascending
  guest ID, result independent of `scene.items` order; `overflow` is true when the cap is exceeded
  (the same condition as `cutout-limit`). `RecessCutout = { guestId, cx, cz, hx, hz, rotationY, yMin, yMax }`."
- a2 §6, add: "Shuffled item order gives identical `recessCutoutsByHost`; five children give four cutouts +
  `overflow=true`; matches the `cutout-limit` issue itemIds."
- b2 §2 last bullet, replace "draw first four in ascending unique child ID" with "draw exactly the
  `cutouts` returned by `recessCutoutsByHost`; the renderer never sorts or slices; show the limitation when
  `overflow` is true."
- b1 §5 new files, add `apps/web/src/editor/recessSelectors.ts` (memoised selector store -> `recessCutoutsByHost`,
  owned by b1); b2 §5 and §1 state it consumes this selector.

### S-04 (Low-Medium) - New ProductDims fields are unnamed; dims are per productId, participation is per item

**Doc §:** a2 §2 first sentence; b1 §2 (second paragraph).

**Problem.** a2 §2 lists four fields then "plus the strict-current asset eligibility/proof/identity needed by
09a1" without names, so a2 and b1 can diverge and the parity test has no field to compare. Separately,
`dimsOf` and `catalogFor` build one `ProductDims` per product, while "participant" geometry is per item
(positive-depth guest and its root, "other items keep legacy rendering"). The same product used as a root
and elsewhere as an ordinary host would get two geometries in a map keyed by productId.

**Exact text fix.** a2 §2, replace the "plus ..." clause with: "plus `recessEligible: boolean` (default
false), `recessAssetId: string | null` and `recessAssetVersion: number | null` (default null), all from
`pickCurrentValidated` (a1 §3)." Add to a2 §2: "`ProductDims` stays keyed by productId and keeps today's
geometry for ordinary use. A root's strict-current geometry is passed to `recessPlacement` and
`recessCutoutsByHost` as an explicit per-query override and is never merged into the shared dims map; the
only case where the two differ is a root with no current asset, which uses listing size in the recess path
(same as the server today)." Mirror that sentence in b1 §2 where it says "Build the same participant geometry in dimsOf".

### S-05 (Low) - a1 is not entirely "no live write": the migration changes live rows at deploy

**Doc §:** index §4 last paragraph; a1 §2 ("frozen targeted host assignments").

**Problem.** The a1 migration adds columns/CHECKs and sets `accepts_recessed = true` on three live category
rules. That is a live-DB write whenever the branch deploys. The index says "no live write/deploy ... permission
is added" and only the evye default is called out for backup/owner go. AGENTS.md requires a backup when data
is touched and the owner's go for live changes.

**Exact text fix.** a1 §2, append: "Deploying this migration writes live rows (new columns, `accepts_recessed`
on tezgah/mutfak-dolabi/lavabo-dolabi). It follows the standard deploy rule: only via `main` +
`infra/deploy.sh origin/main`, after a manual backup, with the owner's go. It is inert while the activation
gate (index §1) is off."

### S-06 (Low) - C17-C21 and `recessOriginVerified` were never owner-ratified

**Doc §:** index §2 (third bullet of "Approved product/data rules"); a1 §2/§4; mapping table rows C17-C21.

**Problem.** The owner approved D1-D8 (review lines 257-264). C17-C21 were appended by a later audit and
are not owner decisions. The split nevertheless adds a third Asset3D column (`recess_origin_verified`), a new
mandatory admin attestation with evidence note before any positive depth can be approved, and a seed-track
requirement for hash-bound normalization evidence. That extends D2's moderation flow and creates work for
the seed owner. Product/process impact is real, so AGENTS.md says to surface it.

**Exact text fix.** Index §2, append: "Not owner-ratified: C17-C21 are an architect audit addition. In
particular `recessOriginVerified` (admin attestation of bottom-centre origin, required for positive depth)
extends D2; owner confirmation is requested before 09a1 is dispatched. If declined, a1 drops the column and
`recessEligible` relies on status + bounds only." Also report this to the owner when the orchestrator relays the verdict.

### S-07 (Low) - Rounded-corner regression is stated in b2 §2 but not in a2/b2 test lists, and its meaning is ambiguous

**Doc §:** b2 §2 (second paragraph) vs §6; a2 §6.

**Problem.** Admission is purely by the authored `recessShape = RECTANGLE` flag. An engine cannot detect a
rounded sink falsely labelled RECTANGLE. The text "rounded-corner sink refused for positive depth" is
ambiguous: refused because its `recessShape` is null (testable) or by geometry (not possible).

**Exact text fix.** b2 §6 first test paragraph, add: "Visual regression fixtures: (a) rectangular inset
basin, `recessShape=RECTANGLE`, passes; (b) rounded-corner sink with `recessShape=null`, positive depth
request is refused with `recess-shape` and the host is rendered uncut. A rounded sink wrongly authored as
RECTANGLE is a moderation risk (a1 §4 admin approval), not an engine test." Same sentence in a2 §6 for (b).

### S-08 (Low) - a1 PATCH body omits the attestation/evidence fields

**Doc §:** a1 §4 first paragraph.

**Problem.** "Admin may additionally set recessOriginVerified with an evidence note" but the body definition
lists only `recessDepth`, `expectedUpdatedAt`, `recessShape`. DTO and audit shape are therefore undefined, and
"unknown keys rejected" would reject them.

**Exact text fix.** a1 §4, replace the body sentence with: "Body: `recessDepth` (number|null, required),
`expectedUpdatedAt` (ISO string, required), `recessShape` (RECTANGLE|null, optional; omitted preserves).
Admin endpoint only: `recessOriginVerified` (boolean, optional) and `originEvidence` (string 1-500 chars,
required when `recessOriginVerified` changes to true, stored in the audit record, never on the vendor
endpoint)."

### S-09 (Info) - one cosmetic line reference

**Doc §:** a1 §4, `admin-placement.controller.ts:47`. The `@Transform(obj[key])` that preserves raw JSON
types is on `:48` (`:47` is the preceding `@ApiPropertyOptional`). Change to `:48`.

## 3. Part-by-part acceptance-test check

| Part | Own tests listed | Standalone-reviewable | Blocking fixes |
| --- | --- | --- | --- |
| 09a1 | Yes: resolver truth table, DB NaN/Inf, races, DTO parity, tenant, migration/rollback, before/after validateScene | Yes | S-02, S-05, S-08 (and S-06 question) |
| 09a2 | Yes: raster fixtures, thresholds, pairs/cap, saved overflow, graph negatives, server/web parity | Yes after a1 | S-01, S-03, S-04 |
| 09b1 | Yes: store tests, atomic ops, delete/undo, load/baseline, Playwright desktop+mobile | After a2 | S-01 (gate test), S-03 (selector) |
| 09b2 | Yes: R3F, shader, pixel probes with negative control, resource gates | After a2; needs S-03 input | S-03, S-07 |
| 09d | Planning contract only (explicitly no allowlist) | n/a | none |

## 4. Verdict

**APPROVE WITH FIXES.** Apply S-01, S-02, S-03 before dispatching any part; S-04..S-09 in the same pass.
No fix reopens D1-D8; S-06 asked the owner to confirm the post-D additions (C17-C21); resolved 2026-10-27 as E1.

## Fixes applied (2026-10-27, docs only)

All nine findings were applied to the CV2-09 spec files in one pass (no code, no commit). The review's exact
replacement text was used where given; new code references were checked against the tree
(`env.schema.ts:16` `RATE_LIMIT_ENABLED: bool.default(true)`; `products.service.ts` constructor `:48` takes only
`PrismaService`, asset reads `:155/:229/:286/:353`; `designs.service.ts` constructor `:55`, `catalogFor` `:213`,
asset query `:224`, `validateScene` `:264`; `admin-placement.controller.ts:48`; `apps/mobile/src/app/editor/[designId].tsx:110`).
Two facts found while verifying were added to the specs: `ProductsService` and `DesignsService` do not inject
`AppConfigService` today (global, `app-config.module.ts`), so 09a1 adds that dependency and updates the five
specs that construct them directly; and the `designs.service.ts:224` / `products.service.ts:155` selects lack
`isCurrent`/`status`, which `pickCurrentValidated` needs.

| Finding | Fixed in |
| --- | --- |
| S-01 (High) gate | Index §1 "Activation gate" paragraph (exact text, plus enable step as a separate owner-approved deploy and the `AppConfigService` note) and table rows; 09a1 §1 (env key, `.env.example`, `infra/.env.production.example`), §3 "Gate wiring", §5 allowlist, §6 gate tests (both states); 09a2 §1 (gate sentence), §6 (gate-off identical `validateScene`, last line replaced); 09b1 header, §6 (no picker with gate off); 09b2 header, §6 (no mask with gate off); 09d new "Constraints inherited" paragraph; mapping table C2 row and S-01 row |
| S-02 (Medium) one helper | 09a1 §3 (replacement text with `pickCurrentValidated`, select fields), §6 parity matrix; 09a2 §2 (replaced "absent current asset" wording), §4, §6 parity matrix; 09b1 §6; index §2 bullet; 09d inherited paragraph; mapping C5 and S-02 rows |
| S-03 (Medium) cutout feed ownership | 09a2 §2 (`recessCutoutsByHost` export, `RecessCutout`), §3 renderer-fallback sentence, §6 tests; 09b1 §5 (`recessSelectors.ts` owned by b1), §6; 09b2 header and §2 last bullet (draws exactly `cutouts`, no sort/slice), §6; index §1 table and §3; mapping C11 and S-03 rows |
| S-04 (Low-Medium) ProductDims names, per-query override | 09a2 §2 (`recessEligible`, `recessAssetId`, `recessAssetVersion`, override sentence), §6 override test; 09b1 §2 (mirrored sentence); mapping S-04 row |
| S-05 (Low) migration deploy rule | 09a1 §2 "Deploy rule for this migration"; index §1 table row for 09a1 and §4 correction of the "no live write" claim; mapping S-05 row |
| S-06 (Low) C17-C21 and `recessOriginVerified` (resolved by owner decision E1: column, attestation and evidence removed) | originally applied as a "pending owner confirmation" paragraph in index §2 and markers in 09a1; since 2026-10-27 index §2 carries the "Owner decision E1" paragraph and 09a1 no longer has the column, attestation or evidence (see the update note at the top of this file) |
| S-07 (Low) rounded-corner fixtures | 09b2 §2 sentence and §6 "Visual regression fixtures" (exact text); 09a2 §6 (same sentence for fixture (b)) |
| S-08 (Low) PATCH body | 09a1 §4 body replaced with the exact text (`originEvidence`, admin-only, vendor DTO rejects both keys) |
| S-09 (Info) line reference | 09a1 §4 `admin-placement.controller.ts:47` changed to `:48` |
