# CV2-09 architect review (09a engine/API/data, 09b editor/render)

Date: 2026-10-27. Reviewer: independent Software Architect (took over a partial Codex review).
Reviewed: `CV2-09a-recess-engine-api-data.md`, `CV2-09b-recess-editor-render.md` against parent
`CV2-09-recessed-items.md` §6 (R1-R11) and the code at HEAD `1b79b4e` (working tree has unrelated
seed-track WIP only). Docs only: no code, DB, server, network or commit action. Two throwaway Node
scripts were run read-only against the already built `dist` bundles (see C1).

## Verdict: APPROVE WITH CLARIFICATIONS

- **Depth-1 recess core** (sink/hob/inset basin in one root host, derived mode, cutout shader) is
  architecturally sound and consistent with CV2-07/08, subject to clarifications C2-C14.
- **Depth-2 tap chain and the fixture "deck" rule are NOT approved as written.** The previous
  reviewer's finding is confirmed; both drafts' "Review record" claiming it was closed is wrong.
  C1 is blocking for that slice only. The drafts may proceed for depth 1 once C1 is applied
  (descope or re-specify) and the review-record paragraphs are corrected.

## 1. Code claims verified

Verified true (file:line checked against the tree): schema stores SURFACE + `parentItemId` +
`assetVersion` (`packages/scene-schema/src/index.ts:186-198`, no depth constraint in the schema);
`surfaceHostOf` rejects any parent that has a parent (`surfaceBindings.ts:30`), and compares items by
object identity (`:20`, `validation.ts` `placed.find(h => h.item === rawHost)`); `surfaceSupport` takes
the max over positively-overlapped cells, rejects `null` cells (hole) and >0.02 unevenness, falls back
to bounds for an absent/invalid map (`surfaceSupport.ts:86-162`); `surfaceGuestBase` is identity
(`surfacePlacement.ts:8`); `carryGuests` is one pass over direct parents and compares `before`/`after`
host objects, so a depth-2 tap whose sink did not change in `after` is not carried (`:29-55`);
`SurfaceSpot.position.y` doubles as ray plane and guest base (`:61`, `:166`); validator requires
`carriesItems` and `|y - topY| <= 0.01` (`validation.ts:277-311`) and only warns for same-host pairs
(`:502-509`); server dims use `isCurrent && VALIDATED`, `take: 1` (`designs.service.ts:224`), editor
uses the current asset by product id (`editor.store.ts:359-370`); renderer prefers the saved
`assetVersion` GLB (`PlacedItemMesh.tsx:56-58`); `replaceItem` only revisits direct children
(`editor.store.ts:1190`), `removeItem` only direct children (`:1352-1356`), `setItemAnchor` blocks
children with the `nested` notice (`:1294`); admin rule DTO already works around global implicit
conversion (`admin-placement.controller.ts` `@Transform(obj[key])`; `main.ts:33` enables it); seed
role rows for `ocak`/`evye`/`lavabo`/`batarya` are SURFACE-only, `carriesItems:false`, bottom-centre
for all three sources (parent R8 is stale, the drafts are right); the `placement_rules`/support
migration + frozen-JSON generator pattern the drafts reuse exists
(`migrations/20261025190000_catalog_support_capability`, `prisma/scripts/genCategorySupport.ts`).
Source HEAD in both drafts matches. Minor: `anchors.ts:34`/`:54` cite blank/closing lines
(real: `effectiveAnchors` :31, `productPlacement` :52); cosmetic.

Verified false or incomplete: the "closed" deck finding (C1); the claim that editor and server
resolve the same asset (C5); `ProductVariant` has no asset link (`schema.prisma:644`), so the
"geometry-affecting variants" paths of 09b §3/§5 have nothing to act on yet (C9).

## 2. Deck counterexample: independent verification

The conservative worker raster (`apps/worker/src/glb.ts:177-229`) stamps every triangle's **axis-aligned
bounding box** with the triangle's maximum Y (ceil to 1 mm). A cell's `max` is therefore an upper
bound of any triangle touching its AABB, not the surface height at the cell. `min` is the lowest
vertex (0 for any closed model) and carries no deck information. 09a §4.4 / D3 compares only cell
`max` to `host.y + geometricHeight` and uses the same `surfaceSupport` flatness, so any footprint
whose covered cells are all stamped by a rim-height triangle passes regardless of the true surface.

Reproduced `/private/tmp/cv2-09-deck-counterexample.mjs` unchanged: supported=true, topY 0.301,
actual bowl bottom 0.05, D3 passes, 0.251 m false height. That guest is 1 cm wide, so on its own it
is a thin sliver case. I therefore tested a realistic input with the same worker/engine bundles
(`/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/scratchpad/scan2.mjs`):
a 0.8 m tapered low-poly bowl (rim 0.20 m high, flat bottom 0.02 m, 10 cm wall run), 5x8 cm tap
footprint scanned on a 1.25 cm grid. **672 of 3477 positions pass D3 while the real surface under the
footprint is more than 2 cm below the plane; worst error 0.18 m** (tap hovering over the sloped
bowl wall). The bounding-box footprint of a real tap (spout included) is larger than the 1 cm sliver,
so the thin-sliver variant is rarely reachable, but the sloped-wall variant is a normal low-poly
sink/tub and is accepted. Fine-meshed bowls would be rejected correctly; the rule's soundness
depends on triangle sizes, which the engine cannot see. Conclusion: D3 is an unsound heuristic, not a
deck proof. The same AABB over-estimation exists in CV2-08 ordinary support, but there it only
yields a plane at the host's own rim height; here it would stack a second guest on a false plane.

## 3. Binding clarifications

### Blocking (depth-2 / tap-on-sink slice)

**C1. Withdraw D3 and the deck evidence rule (09a §4.4, §4.1 depth-2 sentence, §7 "tap on deck",
D3, review record; 09b §4 deck paragraph, §5 Entry/Tap, §7.1 and §7.4 tap cases, review record).**
A valid map, a `host.y + height` reference and local flatness cannot prove a deck. Default
recommendation: **split the chain out as CV2-09d** and ship depth-1 now. Taps remain ordinary
CV2-08 guests on the worktop/vanity top (`tezgah`, `lavabo-dolabi`, `mutfak-dolabi` carry items
today), and ITEM_OVERLAP WARNING covers a tap over an opening. The e2e "inset basin with tap" uses a
tap on the vanity top. If the owner insists on tap-on-sink now, the only acceptable contracts are
(a) authored per-asset deck regions (`deckRegions Json?`: model-space rectangles + `y`, validated
against bounds, vendor/admin set with D2 moderation, engine requires the whole tap footprint inside
**one** region and `|y_tap - y_region| <= 0.01`, otherwise `no-deck-data`/`deck-support`), or (b) a
new worker-computed exact top-facing raster (per-cell sample height, not AABB) with backfill like
`height-map-backfill.ts`, plus the authored override. Whichever is chosen, the flat-bowl fixture
(`cv2-09-deck-counterexample.mjs`, the tapered scan above and a fine-mesh control) become **must-fail
engine tests** and the owner fixtures. The depth-2 pieces that depend on it move with it: restricted
chain in `surfaceHostOf`, `mountsOn`, transitive `carryGuests`, tap-on-sink delete/replace/bundle
rules, `kuvet` fixture path. Also correct both "Review record" paragraphs, they currently assert
closure.

**C1a (if chain stays).** The kuvet/lavabo-dolabi "depth-1 fixture" path (09a §4.2, §4.4) tightens
ordinary behaviour: a tap on `lavabo-dolabi` is valid today with a bounds fallback and `carriesItems`
true (`category-support-v1.json`). Requiring a valid map there is a CV2-08 regression for existing
saved designs; scope the stricter rule to hosts that actually have `deckRegions`/positive depth, and
keep parent R4 ("tap on kuvet/lavabo-dolabi is an ordinary level-1 guest") unless C1 data exists.

### Data / API / migration (09a)

**C2. Scope split and gating (09a §2, §9; 09b §9).** The drafts treat D1-D6 as one gate, which
blocks everything on the hardest decisions. Proposed slices with their own gates:
09a1 data/API (columns, rule, asset endpoints, resolver, responses, admin UI; inert, gated by D1, D2);
09a2 depth-1 engine (support, `baseY`, margin, clearance, pair block, cutout descriptors, parity
tests; D4, D5);
09b1 store/UX depth-1 with preview/move/rotate/replace/delete (D6 policy; needs masks to be useful
so ships with 09b2 behind the same release);
09b2 shader cutout + pick filtering (D4, D6, D7);
09d chain + deck contract (C1). 09a1 must not change any validator behaviour.

**C3. Migration defaults (09a §3, D1).** Ship the columns and `acceptsRecessed`/`mountsOn` flags, but
migrate `defaultRecessDepth` for `evye` as **NULL** and enable 0.20 only through a separate,
reversible admin/seed step after sampling real evye assets. Reason: the fallback is retroactive for
every evye already placed or imported; a shallow sink (height <= 0.22) would flip from valid ordinary
placement to inadmissible, and a saved item at `topY` would flip to `base-height` BLOCK. Require a
read-only pre-flight on the target DB (counts of evye/ocak/lavabo/batarya SURFACE items in saved
designs and the min `boundsHeight` of evye assets) before any default is enabled; record it in the
validation doc. Depth applies only when `anchor === 'SURFACE'`; FLOOR/WALL ignore it (state this in
09a §4.2, a FLOOR cooker with an asset depth must stay ordinary).

**C4. `mountsOn` by slug (09a §3).** Category slugs are admin-editable
(`admin-categories.controller.ts:222`), so slug arrays dangle after a rename. Either reject renaming a
slug referenced by any rule (transactional check) or store category ids. Engine must treat unknown
slugs as non-matching, never as wildcard. (Moves with C1 if the chain is descoped; `acceptsRecessed`
is a boolean and is unaffected.)

**C5. Editor/server asset parity (09a §3 "Shared resolution"; 09b §3).**
`products.service.ts:229` resolves `current = assets.find(isCurrent) ?? assets[0]`, i.e. the editor
falls back to the newest validated version when none is current, while `designs.service.ts:224`
(`isCurrent: true`, `take: 1`) yields no asset and `geometricSize` falls back to listing dimensions.
A recess depth resolved in the editor could exist where the server has none. Spec the rule: depth is
resolved only from an `isCurrent && VALIDATED` asset in **both** paths; no current asset means depth 0
plus `recess-depth` BLOCK on a positive-depth request. Add the divergence as a parity test. The
`take: 1` selection must also carry `recessDepth` in every `select` list (designs.service 224,
products.service 155/353, bundle member include).

**C6. Response contract (09a §3, OpenAPI).** `product.response.ts` has three `carriesItems` classes
(:40 card, :106, :178). State per class which new fields appear. Cards have no asset, so they may
carry `acceptsRecessed`/`mountsOn` but never resolved `recessDepth`; the 08b card hint
(`anchorType === 'SURFACE'`, E12) stays unchanged, no "gömme" badge in this task. Name the raw asset
field and the resolved product field differently in the DTO (`recessDepth` on asset vs
`resolvedRecessDepth`/`effectiveRecessDepth` on product) to avoid client confusion; generated
api-client diff must be produced by the repo generator only.

**C7. Metadata moderation, default for D2 (09a §3 endpoints, §9).** Recommendation: vendors may set
`recessDepth` only while the asset is `ADMIN_REVIEW` (the admin sees it in the A20 detail and
`approve` is the moderation point; `admin-assets.controller.ts:115`), admins may edit VALIDATED
versions with audit; auto-validated tiers get admin-only depth. Two additions the drafts miss:
(1) `approve` and the admin PATCH must re-validate `0 < depth < boundsHeight` so a VALIDATED version
never holds an invalid depth; (2) vendors can already switch the current version at any time
(`vendor-assets.controller.ts:177-200` `make-current`), which silently changes depth/map used to
validate every customer's saved design; the spec must acknowledge that path and choose either
admin-notice-on-metadata-difference or accept it under C8. Reject non-finite/string/boolean inputs
with the real pipe (tests already planned); cap at a sane maximum (e.g. <= 1.5 m) at DTO level.
Tenant check reuse (`owned()` + asset `findFirst({productId})`) is correct; never accept host
capability fields on the vendor endpoint (already stated).

**C8. Compatibility default for D5 (09a §5).** Choose the narrow option: no persisted metadata
snapshot. Keep the existing behaviour that already covers map changes today: server GET readable
with issues, `base-height` BLOCK on check/save from a stale client, editor `load` resnaps supported
chains parent-first (`editor.store.ts:782-786`, no dirty/history). Capability downgrade keeps the
identity-baseline WARNING (`SURFACE_HOST_NO_LONGER_ALLOWED`). Do not assert parent R10's "no SURFACE
scene saves" claim: `origin/main` already has `parentItemId`/SURFACE (older lamp-on-table flow), so
saved SURFACE scenes can exist; the exposure for these four categories is limited because their
products do not yet exist on live, and imported hobs arrive with depth null (CV2-05a5 §4). A new
snapshot schema is not justified by that risk.

**C9. Render alignment, default for D6 (09a §9; 09b §3).** Choose "current validated geometry for
recess-chain participants" (host and guest) in render, support, depth and masks, i.e. the renderer
uses `product.asset.glbUrl` instead of the pinned `assetVersion` URL for those items. Document the
visible drift as an accepted limitation and that `item.assetVersion` is not rewritten. Item/version-keyed
resolution would need a new dims map and versioned bounds/maps/depth in the editor payload
(`assetVersions` only exposes URLs, `products.service.ts:269`); defer to CV2-05c. Remove the
"geometry-affecting variant" acceptance lines from 09b §5/§7/§8 until 05c exists (variants are
colour/texture only today); keep the colour-variant tint-preservation test.

### Engine rules (09a §4)

**C10. Validator issue shape (09a §4.5, §4.7).** Two positive-depth guests currently also match the
existing same-host `ITEM_OVERLAP` WARNING (`validation.ts:502-509`). Emit the BLOCK only (skip the
legacy warning for that pair) so one pair never yields two issues of different severity. List every
new `details.reason` string in one table with severity and the TR/EN key it maps to (the web store
has no engine-reason to copy mapping today: `grep base-height apps/web` is empty); the 09b example
banners need those keys. Keep `IssueCode` additions to zero if possible (reasons live in `details`).

**C11. Cutout cap semantics (09a §4.6, D4).** Approve four. The cap must be checked on the
**candidate** before commit (new, moved or replaced item), so an ID-sort cannot make an already-placed
sink "the fifth" because a new random UUID sorts lower. For saved/crafted scenes with more than four,
the validator marks the host and all its positive-depth children in `itemIds` with `cutout-limit`
rather than choosing one; the renderer draws the first four in ID order and shows the explicit limitation (09b §6).

**C12. Footprint vs mask shape (09a §4.5-§4.6, 09b §6) — new owner decision D8.** The mask is the
guest's bounding rectangle inset 0.015 m. A round or oval inset basin (common) therefore opens a
visibly larger hole than its flange at the corners (about 9 cm gap at a 45 cm round basin). Default:
state this limitation, add admission data so only rectangular-footprint products get a positive depth
(authored `recessShape` or the guest's own map showing outer-ring coverage), and add a rounded-corner
sink fixture to the visual tests; ellipse masks are a follow-up that only changes the shader
predicate. Without a decision the e2e basin must be rectangular.

**C13. Graph helper contract (09a §4.1, §4.7).** All object comparisons in the existing code are by
identity (`surfaceHostOf` `index.get(id) !== guest`, validator `placed.find(h.item === rawHost)`).
The new traversal must document that callers index the same array they pass or compare by id, and
must treat unknown-product nodes as chain-breaking. Keep exported `surfaceHostOf` behaviour for
existing callers and add the new function instead of loosening it (08 tests depend on it).

### Editor/render (09b)

**C14. UX consistency with 07b/08b.** Explicitly state: no height handle for recessed items (08b:
SURFACE height handles stay absent); MountSwitch/`setItemAnchor` keep the `nested` refusal for items
with children and offer SURFACE re-pick only when a recess spot exists; the delete confirmation stays
conditional on at least one descendant (`editor.store.ts:728`), so deleting a leaf tap keeps today's
immediate delete; undo of delete restores light entries (existing cleanup). `surfaceSpot`'s fixed
16x16 scan (`surfacePlacement.ts:115-127`) must be replaced by the new query for recessed guests,
since the existing check has no 3 cm margin and would list hosts that placement then rejects.

**C15. Test and evidence rules (09b §7).** Require at least one Playwright test with pixel probes
(known screen points above the opening, rim, cabinet below the band, shadow side) that fails when the
discard hook is removed, in addition to screenshots; assert WebGL availability up front so a headless
fallback cannot pass silently. Assert shader program count unchanged across drag/add/remove and
material count unchanged after unmount. Native WebView stays "pending" by default. D7 default:
record-only first iteration (frame-time baseline, program count, no per-frame allocations as hard
gates); set the numeric frame-time budget after the baseline, as the draft proposes.

**C16. Raycast filtering (09b §6 last bullet).** Keep, but add the test where the pointer hits the
opening from a camera at a grazing angle through the discard band edge, and the proxy-box host (no
real triangles) case; the filter predicate must be the same pure function the shader constants come
from (`topY`, `depth`, inset), covered by one shared unit test.

## 4. Owner decisions: recommended defaults

| Id | Recommendation |
| --- | --- |
| D1 | Column + resolution chain yes; evye default **null at migration**, enable 0.20 later after asset sampling and DB pre-flight (C3). Explicit asset 0 = ordinary: yes. |
| D2 | Vendor sets depth only in `ADMIN_REVIEW`; admin edits VALIDATED with audit; approve re-validates range (C7). |
| D3 | **Reject the proposed rule.** Descope chain to 09d; if kept, authored deck regions (or exact top raster) (C1). |
| D4 | Approve four (fixed shader arrays), BLOCK on candidate, mark host+children on saved overflow (C11). |
| D5 | Narrow R10: warnings for capability, BLOCK `base-height` until relevel, load resnap; no snapshot (C8). |
| D6 | Current validated geometry for chain participants, document drift, defer versioned keys to 05c (C9). |
| D7 | Record-only first, numeric budget after baseline; native device is the owner's to name (C15). |
| D8 (new) | Rectangular masks only in this task; round/oval products stay ordinary until an ellipse mask follow-up (C12). |

## 5. Other checks (no change needed)

- Scope boundary: both drafts correctly avoid `tools/catalog-cv2/`, `packages/catalog-manifest/`,
  `apps/worker/src/catalog/`; the seed-owner handoff (rule JSON fields, per-asset depth copy,
  CV2-05c identity) is correctly a request, not an edit. Note that if C1(b) is chosen, worker
  `glb.ts` + `height-map-backfill.ts` become 09 files and need an explicit allowlist entry.
- Security: vendor cannot set `acceptsRecessed`/`mountsOn`/rule defaults; admin rule PUT keeps
  transactional audit; no new paid/network call; recursion is bounded by the depth/visited-set
  requirement; admin and vendor endpoints reuse the existing tenant/lock patterns. Main residual
  risk is the cross-tenant effect of vendor-controlled geometry metadata (C7).
- Performance/resilience: fixed-size uniform arrays, constant program-cache key and ID-stable
  ordering are the right shape; unsupported material types failing visibly is the right default.
- Reversibility: no stored mode, no persisted masks, derived values only; the additive migration is
  reversible by dropping columns. The one irreversible-ish step is data written into saved scenes
  by load resnap/save, which is why the evye default must be a deliberate, late data step (C3).

## Owner decisions (2026-10-27)

The owner approved all recommended defaults: D1 evye `defaultRecessDepth` NULL at migration, 0.20 m enabled later as a
reversible step after a read-only check of saved designs; D2 vendors edit depth only in `ADMIN_REVIEW`, admins edit
VALIDATED versions with audit; D3 deck rule rejected — the tap-on-sink chain moves to CV2-09d, taps (`batarya`) stay
ordinary CV2-08 guests on the worktop / vanity top; D4 at most four recess openings per host (checked before commit;
saved overflow marks the host and its children); D5 narrow option, no snapshot; D6 current validated geometry; D7
record-only first; D8 rectangular masks only.
