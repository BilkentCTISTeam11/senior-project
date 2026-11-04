# MOD-00 architect review (rev 1, 2026-11-02)

Independent architect sub-agent review of [MOD-00-modular-configurator.md](MOD-00-modular-configurator.md) rev 1.
Read-only; no files changed by the reviewer. All findings are accepted and applied in rev 2 (see the spec's §12).

**Verdict: APPROVE WITH CHANGES.** Direction right (compositions of ordinary `PlacedItem`s, CV3 guard/flag/filter
reuse, wardrobes to CV3-09, price via `summarizeCost`). Two engine-contract defects (F1, F2) must be fixed before
MOD-1a; editor, quota, payload and phasing gaps (F3–F12) must be closed in rev 2; scope gated on MOD-0 (F11).

Verified: `PlacedItemSchema` `scene-schema/src/index.ts:239-254`; `isBundle` `schema.prisma:618`, `BundleMember`
`:754`, `ProductVariant` `:773`; `ITEM_OVERLAP` WARNING `validation.ts:673`; `addBundle` `editor.store.ts:2028`;
`usePlaceProduct`; `ProductPreviewPage` uses `isEmbedded`; category rules `category-rules.json:218-240`; on CV3
(`feature/cv3-01a`) `capabilities.ts`, `sceneFilter.ts`, `customFurniture.ts` (`placementCount`,
`changedCustomFurniture`) exist and are not on main. Reference error: `schema.prisma:684` is `enum FamilyAxis`;
`ProductFamily` starts at `:701`.

## Findings
- **F1 BLOCKING — layout depends on mutable product dims.** Connectors derived from effective dims (asset version,
  per-finish GLB bounds, editor vs server dims per `productDims.ts:28-31`) make one `(systemId, rev)` lay out
  differently; finish swaps shift modules; `LAYOUT_MISMATCH` fails server-side. Change: store resolved connectors and
  a nominal footprint `{w, d}` per module in the revision; `layoutComposition` reads no product dims; refuse a mapping
  whose measured footprint differs from nominal by > ~1 cm.
- **F2 BLOCKING — connectors have no polarity.** RIGHT↔RIGHT mates by rotating 180° (back-to-back), so the
  handedness claim is false and SELF_OVERLAP does not catch it. Change: LEFT↔RIGHT only; corner FRONT/BACK joins via
  explicit `mates`/polarity; per-type default table incl. CORNER (FRONT at outer edge `x = ±w/2, z = +d/2`); define
  `LEFT = -X` facing the front (+Z); map ABO "Left-Facing" (LAF); tests rejecting RIGHT↔RIGHT and LEFT↔LEFT.
- **F3 MAJOR — "unchanged" includes the transform.** A plain move after a new revision / HIDDEN system / removed
  mapping becomes BLOCK or 422 with the flag off; CV3 excludes position (`customFieldsOf`). Change: structural
  identity `{id, systemId, systemRev, finishKey, modules}` + members' `{id, productId, variantId, compositionId}`;
  transform-only changes re-run layout/room rules only; `LAYOUT_MISMATCH` WARNING when unchanged;
  `MEMBER_MISSING` BLOCK when new/changed.
- **F4 MAJOR — CV3 flag checks hard-wired to CV3.** `sharing.service.ts` (~243-250) refuses copies on
  `!CUSTOM_FURNITURE_ENABLED && requiredSceneCapabilities(...).length > 0`; `assertCustomFurniture` likewise;
  `requiredSceneCapabilities` takes `Pick<…,'items'|'kitchenRuns'>`. Change: capability→flag map, per-feature
  "changed" detection, per-feature copy refusal, one `features` object; test the flag matrix.
- **F5 MAJOR — editor mutators incomplete.** `replaceItem`/`startReplace` (`:331`, `:307`), `swapFamilyMember`
  (`:2234`, `remountForSwap` `:855`), `setVariant` (`:359`), `setItemAnchor`, `setItemHeight`, `moveItem`,
  `rotateItem`, `setRotation`, `requestRemoveItem`/`confirmRemoveItem`/`removeItem` (`:1470-1500`, `:2472`),
  `settleOnFloor` (`:630-660`), `PlacedItemMesh.tsx` drag (~`:1281+`), `MountSwitch`, `setRoom` reprojection
  (`:2924`), load repair (`:1535`), future AI apply. Change: one `compositionOf(itemId)` guard; refuse or route to a
  composition operation; `selectedCompositionId`; one test per path.
- **F6 MAJOR — reconfigure orphans surface guests.** Keep surviving module ids; mint only for new ones; remove guests
  of removed modules after confirmation; move guests with host deltas; anchor on a surviving module, not "the root".
- **F7 MAJOR — quota bypass.** Unbounded free offsets, 20 × 12 quota-free priced items, MOD-6 with no category
  restriction. Change: mapped products in the system category subtree (trigger); ≤ 2 free modules within bounds + 1 m;
  quota-free only when catalogue validation passes; cap 8 compositions; web counters (`usePlaceProduct.ts:40`,
  `CatalogSheet.tsx:98`) use the shared `placementCount`; numbers in owner Q2.
- **F8 MAJOR — payload estimate omits items.** CV3 worst case 149,759 B vs the 172.8 kB target; MOD items and
  records push it to ~210 kB. Measure now and lower caps.
- **F9 MAJOR — group snap/clamp/height undefined.** `snapFootprintToWalls` (`snap.ts:33`) and
  `clampFootprintToPolygon` take one rectangle; y comes from `floorElevationAt`. Change: composition-frame bounding
  rectangle for snap/clamp, member boxes for validation; y per member, excluded from `LAYOUT_MISMATCH`; rotate around
  the footprint centre; WARNING across raised-area edges; angles modulo 2π.
- **F10 MAJOR — dependencies understated.** `requestPlacement` (CV2-12) is not on main (docs only, `7f0832cb`);
  MOD-1a needs CV3-01b pieces (catalogue in `validateScene`, `ITEM_DUPLICATE_ID`) and 01a-2 (400 cap,
  `placementCount`). Change: MOD-1a after 01a + 01b merge; MOD-3 depends on CV2-12 or ships its own ghost.
- **F11 MAJOR — v1 over-scoped for unknown supply.** Make MOD-0 a go/no-go gate (≥ 2 series passing a visual join
  check); v1 = admin API JSON + "Doğrula" preview, presets + add/remove at chain ends, L shapes; defer reorder,
  mirror, free modules, U, card collapse, 3D connector handles, vendor self-service.
- **F12 MAJOR — WebView draft handoff.** Separate WKWebViews do not share `sessionStorage`; target design
  unspecified. Change: compact schema-validated URL draft or a native bridge message; reuse `?place=` design
  selection; phone test.
- **F13 MINOR — schema/validation gaps.** Composition `id` bounds; `COMPOSITION_DUPLICATE_ID`; an item in two
  compositions or twice in one; member with CV3 fields / non-FLOOR anchor / `parentItemId`
  (`COMPOSITION_MEMBER_INVALID`); mapping `variantId` must belong to `productId`.
- **F14 MINOR — DB constraints.** `@@unique([productId, variantId])` with nullable `variantId` allows duplicate
  `(product, NULL)`; use partial unique indexes or `NULLS NOT DISTINCT`; triggers for variant ownership and
  immutable `vendor_id`; key checks under `SELECT … FOR UPDATE` on the system.
- **F15 MINOR — public reads.** Filter the mapping to publicly visible products; bound and rate-limit `pairs=`.
- **F16 MINOR — share/copy.** `filterSceneItems` strips `compositionId` from survivors; copy is raw server-side
  (no remap; ids are per scene).
- **F17 MINOR — phone memory.** `frameloop="never"` keeps GPU memory; unmount the editor scene or render through the
  existing canvas; dedupe GLBs, CV2-15 1024 derivatives; measure with `embed/PerfMeter`.
- **F18 MINOR — "why not ConfigLine" partly inaccurate.** `ConfigLine` allows `ownerKind VENDOR` and `STORAGE`; the
  trigger ties template products to the line owner's vendor. Lead with the model difference; extract CV3's revision
  trigger function and catalogue loader as shared helpers.
- **F19 MINOR — wardrobe dispatcher speculative.** Ship `openConfigurator` with the MOD branch only; CV3-09 adds its own.

Nits: `schema.prisma:701`; origin = footprint centre relies on model normalisation (`geometricSize.ts`); mirror needs
a tested helper; property-test generator defined; OpenAPI 422 codes; i18n TR+EN; concrete Q2 numbers.

Missing tests: RIGHT↔RIGHT rejected; finish swap keeps layout; move after new revision saveable; flag matrix copy and
save; one test per mutator; guests survive reconfigure; free-offset bounds and web quota counter; payload worst case
with items; raised-area straddle and column snap; native → editor draft handoff on device; `(product, NULL)`
duplicate rejected; public endpoint hides DRAFT products.
