# MOD-00 — Modular product configurator (modular sofas; wardrobes via CV3-09)

ClickUp: `z8tj1hu2e3` (parent `z8tj1hpghh` "Katalog v2"). Status: **spec rev 2.6, 2026-11-04** — D11, placement without a ghost. Rev 2.5.1 (connector nudge = z only, MOD-2 review). Rev 2.5, 2026-11-02 — MOD-1b sync (one system per product, 16 pairs, own revision guard). Rev 2.4: MOD-1a review sync: 40-char OptionId, payload in bytes, transform-aware layout severity ([MOD-1a](MOD-1a-contracts.md)). Rev 2.3: — owner decisions D8–D10 on the MOD-0 result (§0a): v1 = Bagley, per-module finish, prices as listed. Rev 2.2: MOD-0 findings applied ([MOD-0-survey.md](MOD-0-survey.md)): corner by rotation, module type from the render, corner sofas; rev 2.1 recorded owner decisions D1–D7 (§0a). Docs only, no code.
Rev 1 had an independent architect review ([MOD-00-architect-review.md](MOD-00-architect-review.md), APPROVE WITH
CHANGES, F1–F19); all findings are accepted and applied (§12).
Source: `origin/main` 597abde3 (worktree `renoda-modular`, branch `docs/modular-configurator`).
Related: `z8tj1hu2e2` (colour/fabric as variants, CV2-05v families), `z8tj1hu2e1` (bundle layout without overlap),
CV3 programme (`renoda-custom-furniture`, branch `feature/cv3-01a`: CV3-00 rev 3, CV3-01a rev 2.2, CV3-01b rev 2.2,
CV3-02), CV2-16 plan rev 2 (branch `docs/cv2-16-catalogue-completion`, §16e0 `params`), CV2-12 (placement UX, spec).

Owner request (2026-11-02): "diyelim ki bu ürünü seçtik, eğer modüler olduğunu biliyorsak editör'e koymadan önce
nasıl bir modülerlik seçeceğimizi de seçebiliriz. Bu modülerlik ve custom'luk wardrobe'larda da oluyor bildiğim
kadarıyla. Zaten renk ve kumaş seçenekleri varyant olmalı. Modülerlik ayrı bir şey."

## 0a. Owner decisions (2026-11-02)
All §11 recommendations accepted ("1. evet … 6. evet. 7. … Evet."); D8–D10 answer the MOD-0 questions ("1. evet, 2. evet desteklensin, 3. olduğu gibi kalsın"):
| # | Decision |
|---|---|
| D1 | v1 = modular sofas built from live ABO series, behind the MOD-0 go/no-go gate (≥ 2 cleanly joining series). |
| D2 | A valid composition counts as one placement; at most 4 compositions per scene, 8 modules each. |
| D3 | Wardrobes stay entirely in CV3-09; fixed-price vendor wardrobe systems (PAX-like) come later. |
| D4 | v1 keeps separate module cards with a "Modüler" badge; the series card collapse comes later. |
| D5 | Price = sum of module prices; no set discount. |
| D6 | "Dağıt" (ungroup) is allowed; the default is the group. |
| D8 | MOD-0 gate (1 of 2 by the letter): **Bagley alone is enough for v1.** Elvas and other series come later (§8 "Later"). |
| D9 | **Per-module finish is supported:** each module may carry its own fabric/colour (mixed-colour sofa). The group finish stays the default and the one-tap "change all". |
| D10 | Bagley prices stay as listed in the catalogue; the configurator shows the plain sum (D5). |
| D11 | (2026-11-04) Groups are placed without a ghost: a free spot is searched and the group is placed directly, then it can be dragged. The ghost comes with CV2-12. MOD-2 code starts after MOD-1b (#71) is on `main`. |
| D7 | MOD-0 data comes read-only from the catalogue window. **Scope rule from the owner:** only products known to be modular and part of a multi-piece series enter the survey group ("Sadece modüler ve fazla parçası olduğunu bildiğin ürünleri bu gruba al"). Complete sectionals, single-piece sofas and series with only one live piece are left out, without further analysis. |

## 0. Summary
- A **modular system** is a vendor's series of **fixed-size, priced, GLB-backed module products**: arm unit, armless
  seat, corner, chaise and so on. Its **connectors**, with polarity, say how the modules join. Connectors and nominal
  footprints are frozen in an immutable **revision**.
- The user builds a **composition** in a configurator before placing it: presets, add or remove at the ends, and a
  finish. The configurator has a live 3D preview with dimensions and the total price.
- In the scene the composition is **one group**. Its members are ordinary `PlacedItem`s, so render, cost, collision
  and share keep working. A `compositions[]` record owns the members, and the engine derives each member's transform
  from it. Reopening the group reopens the configurator.
- Price = sum of the member products plus variant deltas, through the existing `summarizeCost`.
- Fabric and colour are a **system finish**. A finish maps each module to a product (a family member, CV2-05v) or a
  variant. Changing the group finish swaps every module at once; a single module may override it (D9). A finish
  change never moves the layout.
- **Wardrobes are CV3-09** (made-to-measure storage on the CV3 engine). Fixed-module wardrobe systems sold by vendors
  are reserved for later (owner Q3).
- **v1 is gated on MOD-0:** a read-only survey must find at least 2 ABO series that join cleanly. Otherwise MOD stops
  after MOD-0 and reports back to the owner.

## 1. Ownership: what is CV3 and what is new
| Concern | Owner | Notes |
|---|---|---|
| Scene-capability registry, header transport, compare-and-set save | **CV3-01a** (reused, extended) | MOD adds `modular-v1`; the registry gains a capability→flag map (§4.5). |
| Flag rule "new or changed refused, unchanged saveable"; copy-invite refusal | **CV3-01a** (generalised) | Per feature: `custom-furniture-v1` → `CUSTOM_FURNITURE_ENABLED`, `modular-v1` → `MODULAR_ENABLED`. |
| `filterSceneItems` (share filtering with group membership) | **CV3-01a** (extended) | Learns `compositionId` like `runId`/`slot`. |
| `ITEM_DUPLICATE_ID`, 400-item cap, `placementCount`, "unchanged = same identity" | **CV3-01a/01b** (reused) | Identity extended (§4.3); `placementCount` learns compositions. |
| Immutable revisions pinned per use, C1 warnings, reject-never-clamp, catalogue input to `validateScene` | **CV3-01b** (reused) | The revision-immutability trigger function and the pinned-pair catalogue loader are extracted as shared helpers, not copied. |
| Kitchens, made-to-measure storage, wardrobes (door count, carcass widths, interior, door type) | **CV3** (03–09) | §6. MOD builds nothing parametric. |
| Modular systems, modules, connectors, finishes, presets, compositions, configurator, admin authoring | **New (MOD)** | §2–§5, §7. |
| Per-item stretch (`params`) | **CV2-16e0** | Not used (§4.4). |
| Bundles (`is_bundle`, `bundle_members`, `addBundle`) | **main / z8tj1hu2e1** | Unchanged. A bundle can be a one-click drop of independent items. A bundle whose members all belong to one system can later become a preset (§3.3). |

**Why not CV3 `ConfigLine`/templates for sofas.** The models differ:
- A CV3 template is **one procedural product configured to many sizes**. Its `config` dims regenerate a Part-list
  mesh, and its revision carries ranges.
- A sofa module is **one of many fixed, priced GLB products**, each with its own category and family.

01b's triggers bind template products to `price = 0`, the line owner's vendor and the reserved `mutfak-modulu` leaf
(CV3-01b §3). `ConfigLine` does allow `ownerKind VENDOR` and `kind STORAGE`, but fitting sofas into it would mean
loosening those triggers and adding a second geometry mode. MOD therefore uses parallel tables with the same
revision and catalogue conventions and shares CV3's helpers. Both meet in the shared guard, flag map, filter and
quota counter.

## 2. Verified current state (main 597abde3 unless noted)
| Fact | Source |
|---|---|
| `PlacedItem` = `{id, productId, variantId, assetVersion, position, rotationY, anchor, wallIndex?, parentItemId?, origin}`; scale always 1 (FR-VND-07); no group field. | `packages/scene-schema/src/index.ts:239-254` |
| Bundles: `Product.isBundle`, `BundleMember {offsetX/Y/Z, rotationDelta, sortOrder}`; `addBundle` drops independent items. | `schema.prisma:618`, `:754`; `apps/web/src/editor/editor.store.ts:2028` |
| Families (CV2-05v): `ProductFamily` (vendor-scoped) + `ProductFamilyMember {label, axis, colourHex, isDefault}`; each colour is its own `Product` and GLB. `ProductVariant` (MATERIAL/COLOUR/FINISH, `priceDelta`) is the other form. Live: 0 families, 0 variants. | `schema.prisma:701-736`, `:773`; z8tj1hu2e2 |
| Geometry dims differ by source: the server uses the strict-current product row, the editor the displayed model. | `scene-engine/src/productDims.ts:28-31` |
| `ITEM_OVERLAP` is a WARNING. `snapFootprintToWalls` and `clampFootprintToPolygon` take one oriented rectangle. y comes from `floorElevationAt`. | `validation.ts:673`; `snap.ts:33` |
| Per-item mutators: `startReplace`/`replaceItem` (`:307`, `:331`), `setVariant` (`:359`), `settleOnFloor` clamp (`:630-660`), `remountForSwap` (`:855`), remove flow (`:1470-1500`), load repair (`:1535`), `swapFamilyMember` (`:2234`), `removeItem` (`:2472`), `setRoom` reprojection (`:2924`); plus `moveItem`, `rotateItem`, `setRotation`, `setItemAnchor`, `setItemHeight`, `MountSwitch`, per-item drag in `PlacedItemMesh.tsx`. | `apps/web/src/editor/editor.store.ts`; `three/PlacedItemMesh.tsx` |
| Web quota counters use `scene.items.length`. | `usePlaceProduct.ts:40`; `CatalogSheet.tsx:98` |
| `?place=<productId>` opens the editor placement flow; `ProductPreviewPage` is an embeddable R3F page. CV2-12 `requestPlacement` is **not on main** (spec only). | `usePlaceProduct.ts:16-36`; `pages/ProductPreviewPage.tsx` |
| Live: 125 `moduler-kanepe` products, each a fixed ABO model. Some are modules ("Alkove Elvas tekli modül", "şezlong modülü", "Grand module repose-pieds … 93 × 93"); many are complete sectionals ("Rivet Edgewest … Left L-Sectional"); some are components ("Stone & Beam Bagley Sectional Component, Left-Facing Corner Sofa"). | brief; `tools/catalog-cv2/category-rules.json:218-240`; `owner-review-cards.json` |
| **CV3-01a and 01b are not on `main`** (`feature/cv3-01a`; 02b in progress). Their `capabilities.ts`, `sceneFilter.ts`, `customFurniture.ts` (`placementCount`, `changedCustomFurniture`) exist only there. CV3's copy-invite refusal and `assertCustomFurniture` are tied to `CUSTOM_FURNITURE_ENABLED` alone, and `requiredSceneCapabilities` takes `Pick<…,'items'|'kitchenRuns'>`. | `renoda-custom-furniture` (read-only) |
| CV3 payload: worst case measured 149,759 B against a target of < 90 % of the 192 kB design body limit (172.8 kB). | CV3-01a §8 |
| CV2-16e0 `params` is plan only. | CV2-16 plan §16e |

## 3. Data model

### 3.1 API (Prisma; forward-only, `lock_timeout`, named CHECKs, shared immutability trigger, reviewed rollback)
```text
ModularSystem          id, vendorId (FK RESTRICT, immutable), slug @unique, name, kind (SOFA; WARDROBE reserved),
                       categoryId (FK; default moduler-kanepe), status (DRAFT|ACTIVE|HIDDEN), currentRev,
                       contentVersion, moderatedVersion, createdAt, updatedAt
ModularSystemRev       systemId, rev, payloadVersion, payload Json (§3.2), createdById, createdAt
                       @@id([systemId, rev]); UPDATE refused, DELETE only by cascade (same pattern as CV3-01b's guard; own function, MOD-1b §3)
ModularSystemProduct   systemId, moduleKey, finishKey, productId, variantId?   (mutable, audited)
                       unique (systemId, moduleKey, finishKey);
                       partial unique (productId) WHERE variantId IS NULL; unique (productId, variantId) WHERE NOT NULL;
                       one system per product, no NULL/variant mix (MOD-1b §2)
```
- Native FK `(modular_systems.id, current_rev) → modular_system_revs`; `current_rev` only moves forward.
- **Mapping triggers:**
  - The product is OBJECT, not a bundle, and not soft-deleted.
  - Its vendor is the system's vendor.
  - Its category is in the system category's subtree.
  - `variantId` belongs to `productId`.
- **Mapping writes in the service:**
  - Take `SELECT … FOR UPDATE` on the system row.
  - Check that `moduleKey` and `finishKey` exist in the current revision.
  - Check that the product's measured footprint matches the module's nominal `{w, d}` within 1 cm. This applies on
    every footprint axis, after the module's declared rotation.
  - Stored mappings to retired keys stay readable.
- The mapping sits outside the revision, so adding a fabric product needs no new revision. Removing a mapping never
  breaks a saved design: items keep their `productId` (§4.3).

### 3.2 Revision payload (`ModularSystemRevPayloadSchema` in scene-schema; engine type derived)
```ts
{
  modules: Array<{                                  // ≤ 16
    key: OptionId,
    moduleType: 'ARM_LEFT' | 'ARM_RIGHT' | 'ARMLESS' | 'CORNER' | 'CORNER_SOFA_LEFT' | 'CORNER_SOFA_RIGHT'
              | 'CHAISE' | 'OTTOMAN',
    labelTr: string, labelEn: string,
    footprint: { w: number, d: number },            // nominal metres, frozen
    free?: true,                                    // OTTOMAN only
    connectors: Array<{                             // ≤ 2, resolved at authoring time, frozen
      key: OptionId,
      x: number, z: number,                         // local metres; frame below
      side: 'LEFT' | 'RIGHT' | 'FRONT',             // outward face
      profile: OptionId,                            // seat height/depth class
    }>,
  }>,
  finishes: Array<{ key: OptionId, labelTr, labelEn, colourHex? }>,   // ≤ 48; default = first
  // OptionId everywhere in MOD = CV3 ConfigOptionId: /^[a-z0-9_-]{1,40}$/ (MOD-1a §2.1)
  presets: Array<{ key, labelTr, shape: 'STRAIGHT' | 'L_LEFT' | 'L_RIGHT', chain: OptionId[] /* module keys */ }>,
  rules: { maxModules: number /* ≤ 8 */, openEnd: 'WARN' | 'BLOCK' },
}
```
- **Frame:**
  - Origin = the centre of the module footprint.
  - +Z is the front, the side you sit facing. LEFT = −X as seen by a viewer **facing the sofa front**.
  - The normalised model frame (`geometricSize.ts`) is assumed. MOD-0 checks it per GLB.
  - **The module type is set from the render, per product, never from the name.** MOD-0: Bagley "Left-Facing" sofa
    and loveseat are arm-left, but the "Left-Facing Sofa Chaise" is arm-right (the name gives the open lounge end).
- **Mating (polarity):**
  - A `RIGHT` connector joins only a `LEFT` connector of the same `profile`, and the reverse.
  - A `FRONT` connector (corner, corner sofa) joins only the connector side its table row declares (`mates`).
  - Same-side joins are never valid.
  - Join maths: the child is rotated so that its connector side points opposite the parent's, then translated so the
    two connector points coincide.
- **Default connector table** (from `moduleType` + `footprint`; admin may nudge only `z` of LEFT/RIGHT connectors within
  ±0.1 m before freezing; FRONT is fixed, since connectors must stay on their face within 5 mm; MOD-2 §3.1):

| Type | Connectors |
|---|---|
| ARM_LEFT | RIGHT at (+w/2, −d/2) |
| ARM_RIGHT | LEFT at (−w/2, −d/2) |
| ARMLESS | LEFT at (−w/2, −d/2), RIGHT at (+w/2, −d/2) |
| CORNER (incl. a chamfered wedge; backs on top and right) | LEFT at (−w/2, −d/2); FRONT at (+w/2, +d/2) mates LEFT |
| CORNER_SOFA_LEFT (arm left, built-in corner right) | FRONT at (+w/2, +d/2) mates LEFT |
| CORNER_SOFA_RIGHT (arm right, built-in corner left) | FRONT at (−w/2, +d/2) mates RIGHT |
| CHAISE (armless lounge) | LEFT and RIGHT at the back edge |
| OTTOMAN | none (`free`) |

Side connectors sit at the **back edge**, so modules of different depth align their backs. **One corner product
serves both L hands by rotation** (MOD-0 test C): used for a left L, its FRONT face takes the back row and its LEFT
face takes the leg. No mirroring is needed. A system needs mirrored products only for handed modules (arm units,
corner sofas).
- **Validation on insert:**
  - Keys are unique.
  - Connectors sit on their face within 5 mm after the nudge.
  - Every preset resolves to a valid composition (§4.3).
  - The payload is ≤ 32 kB.
- The **module type is a label and palette group**. Joining comes only from connectors, sides and profiles.

### 3.3 Mapping existing ABO products
- **MOD-0 survey (read-only, go/no-go gate)** over the live `moduler-kanepe` products that are known modules of a
  multi-piece series (D7: name or source says module/component/sectional piece, and at least two pieces of the series
  are live). Complete sectionals and lone pieces are excluded up front. For each included product:
  - Classify it COMPONENT or COMPLETE.
  - Group components by series (brand + series name).
  - Record nominal dims and the GLB front axis.
  - List its colour siblings.
  - Run a visual join check: render each candidate series' straight and L preset from the frozen connectors.
  Output: a reviewed JSON and a render sheet for the owner. No writes.
- **Result (MOD-0, [survey](MOD-0-survey.md)):** Bagley passes, Elvas does not; the owner accepted Bagley alone for v1
  (D8). The criterion below is kept for adding later series.
- **Gate:** at least 2 series pass, meaning each has an end unit and a seat on a shared profile (seat height within
  ± 2 cm) and its joins render without visible gaps or overlaps above 1 cm. Otherwise MOD stops after MOD-0.
- **COMPLETE sectionals stay fixed products.**
- A system belongs to the vendor that owns its products (for ABO, the import vendor).
- Bundles of one series can become presets later. Bundles that mix series stay bundles (z8tj1hu2e1).

### 3.4 Pricing
- Members are ordinary priced items, so `summarizeCost` sums them and groups by vendor.
- The configurator shows the same sum client-side (`price + variant priceDelta`) with "toplam N modül".
- No system discounts in v1 (owner Q5). Module prices are used as listed, even where they look inconsistent across
  pieces (D10).

## 4. Scene and engine

### 4.1 Scene fields (additive, optional; no `SCHEMA_VERSION` bump)
```ts
PlacedItem += { compositionId?: z.string().min(1).max(64) }
SceneDocument += {
  compositions?: z.array(z.object({
    id: z.string().min(1).max(64),
    systemId: z.string().uuid(), systemRev: z.number().int().min(1).max(999_999_999),
    finishKey: OptionId,
    anchorItemId: z.string().min(1).max(64),          // the member whose transform is the group transform
    position: z.object({ x: finite, z: finite }).strict(), rotationY: finite,
    modules: z.array(z.object({
      itemId: z.string().min(1).max(64), moduleKey: OptionId,
      finishKey: OptionId.optional(),                 // per-module override (D9); absent = the composition finishKey
      attach: z.object({ toItemId: z.string().min(1).max(64), toConnector: OptionId, connector: OptionId })
               .strict().optional(),                  // absent = the chain head
    }).strict()).min(1).max(8),
  }).strict()).max(4)
}
```
- Per-field schema only. CV3-01a's rule applies: no `superRefine` on `SceneDocumentSchema`. Cross-item rules are
  `validateScene` codes (§4.3).
- `productId`, `variantId` and `assetVersion` stay on the member items. Each member's **effective finish**
  (`module.finishKey ?? composition.finishKey`) must map to them.
- A module `finishKey` equal to the composition `finishKey` is normalised away by the engine helpers and by the save
  path before persisting. When every module overrides to the same key, the helpers promote it to the group finish.
- **v1 limits:**
  - Members are FLOOR items only.
  - Members are never guests: no `parentItemId`.
  - Members carry no CV3 fields.
  - Members may host SURFACE guests (cushions, trays).
  - Free modules (ottomans) are left out of v1 (§8). An ottoman stays an ordinary product placed next to the sofa.

### 4.2 Engine (`packages/scene-engine/src/compositions.ts`, shared by API and web)
- `layoutComposition(comp, rev) → Map<itemId, {x, z, rotationY}> | issues`.
  - Reads only the revision, **never product dims**.
  - The anchor member sits at the group transform.
  - The chain is laid out both ways from it using the frozen connectors (§3.2). Angles are normalised modulo 2π.
- `compositionBounds(comp, rev)`: the bounding rectangle in the composition frame, plus each member's box.
- Pure helpers, used by the configurator and tested:
  - `presetToComposition(rev, presetKey, finishKey)`.
  - `swapFinish(comp, finishKey, mapping) → {comp, skipped: itemId[]}`: sets the group finish and clears the override
    of every module mapped for `finishKey`. A module without that mapping keeps its current effective finish as an
    explicit override (listed in `skipped`). Changes products only, never transforms. Refused only when no chain
    module is mapped for `finishKey`. (MOD-0: Linen maps 8 and Stone 6 of the 13 Bagley types, so partial coverage
    is the normal case.)
  - `setModuleFinish(comp, itemId, finishKey | null, mapping)`: sets or clears one member's override; changes only
    that member's product/variant. Refused when `(moduleKey, finishKey)` has no mapping, and `null` is refused when
    the group finish has no mapping for that module.
  - `presetToComposition` and `appendModule` give a module with no mapping for the group finish the first mapped
    finish (revision order) as an override. A module that no finish maps is not offered in the palette.
  - `diffForReconfigure` keeps each surviving module's `finishKey`.
  - `appendModule(comp, end, moduleKey)`.
  - `removeModule(comp, itemId)`: re-chains, and moves the anchor to a surviving neighbour without moving it.
  - `diffForReconfigure(old, next)`: keeps the `itemId` of every module that survives, matched by chain position
    and module key, and mints ids only for added modules.
- **Group transform:**
  - Move and snap: `snapFootprintToWalls` and `clampFootprintToPolygon` work on the **bounding rectangle**.
  - Rotate: around the bounding-rectangle centre. The anchor transform is recomputed.
  - Height: each member's `y` comes from `floorElevationAt` at its own position. It is not stored in the composition
    and not part of the layout comparison.
  - A group that straddles a raised-area edge gets the WARNING `COMPOSITION_UNEVEN_FLOOR`.
- **Exclusions:** composition members are skipped by `reprojectWallItems`, `repairDetachedWallItems`,
  `pinFixedItems` and the per-item `settleOnFloor` clamp. The group operations above replace them.

### 4.3 Validation (`validateScene` with `ModularCatalog`; editor and server parity)
`ModularCatalog = Map<systemId, {status, vendorId, currentRev, revisions: Map<rev, payload>, mapping}>`.
- Both sides build it with the shared engine helper.
- The server reads exactly the pinned `(systemId, rev)` pairs.
- The mapping is filtered to products the reader may see (§7).

**Structural identity** (for "new or changed"): the composition's `{id, systemId, systemRev, finishKey,
anchorItemId, modules}`, with each module's **effective** finish compared (not the raw field, so a redundant
override is not a change and `validateScene` raises no issue for it), plus each member's `{id, productId, variantId, compositionId}`. **Transforms are not
identity.** A move changes only position, which re-runs the layout and room rules, never the catalogue or flag
rules. This follows CV3 (`customFieldsOf`: "moving it does not change it").

| Code | New / changed | Unchanged |
|---|---|---|
| `COMPOSITION_UNKNOWN` (item `compositionId` names no composition) | BLOCK | BLOCK |
| `COMPOSITION_DUPLICATE_ID`; `COMPOSITION_MEMBER_MISMATCH` (module `itemId` missing, listed twice or in two compositions, or the item's `compositionId` differs) | BLOCK | BLOCK |
| `COMPOSITION_MEMBER_INVALID` (member has `runId`/`config`/`slot`, a non-FLOOR anchor or a `parentItemId`) | BLOCK | BLOCK |
| `COMPOSITION_SYSTEM_UNKNOWN` / `COMPOSITION_SYSTEM_UNAVAILABLE` (DRAFT, HIDDEN) | BLOCK | WARNING |
| `COMPOSITION_REVISION_STALE` (must use the current revision) | BLOCK | WARNING `COMPOSITION_REVISION_RETIRED` |
| `COMPOSITION_INVALID {reasons}` (unknown module or connector key, unknown finish key (group or module) in the pinned revision, same-side or profile mismatch, connector reused, chain broken or branched, more than `maxModules`) | BLOCK | BLOCK |
| `COMPOSITION_FINISH_MISMATCH` (member product or variant is not the mapping of `(moduleKey, effective finish)`: mapping drifted or removed) | BLOCK | WARNING |
| `COMPOSITION_MEMBER_MISSING` (member product deleted or not visible) | BLOCK | WARNING (the configurator offers a fix) |
| `COMPOSITION_LAYOUT_MISMATCH` (x/z differ from `layoutComposition` by > 1 mm, or rotation by > 0.001 rad modulo 2π) | BLOCK | WARNING only if no group or member transform changed (MOD-1a §3.2) |
| `COMPOSITION_SELF_OVERLAP` (members overlap > 1 cm beyond touching faces) | BLOCK | WARNING only if no group or member transform changed (MOD-1a §3.2) |
| `COMPOSITION_OPEN_END` (an unused connector) | per `rules.openEnd` (default WARNING) | WARNING |
| `COMPOSITION_UNEVEN_FLOOR` | WARNING | WARNING |

- Members of one composition that touch are exempt from `ITEM_OVERLAP` against each other.
- Room boundary, wall penetration, openings, walkway and overlap with other items run per member, as today.
- The new codes are listed in the OpenAPI 422 descriptions.

### 4.4 Why not CV2-16e0 `params`
`params` resizes one item within a range (stretch kit, per-metre price). A composition is several fixed items with
joints, and nothing stretches. The two can coexist. MOD adopts 16e0's host-binding vocabulary only if a composition
ever needs a wall host (not in v1).

### 4.5 Guard, flags, quota, payload, share
- **Capabilities:**
  - `requiredSceneCapabilities` widens its input to the whole scene. It returns `modular-v1` when any item has
    `compositionId` or `compositions` is non-empty.
  - A capability→flag map drives every flag check: `custom-furniture-v1` → `CUSTOM_FURNITURE_ENABLED`, `modular-v1`
    → `MODULAR_ENABLED`.
- **Per-feature checks:**
  - "Changed" detection runs per feature (`changedCompositions` beside `changedCustomFurniture`).
  - The copy-invite refusal applies per feature.
  - The design GET returns one `features` object (`customFurniture`, `modular`).
- **`MODULAR_ENABLED`** (server + web, default off): new or changed composition content → 422 `FEATURE_DISABLED`.
  Unchanged content stays saveable, including transform-only moves.
- **Quota** (owner Q2, recommended): a composition counts as **one placement** only when it has no BLOCK issue in
  §4.3 on that save. Otherwise every member counts.
  - Limits: at most **4 compositions** per scene and **8 modules** each, so at most 28 extra quota-free items.
  - `placementCount` (shared) is the only counter. The web counters (`usePlaceProduct.ts:40`, `CatalogSheet.tsx:98`)
    switch to it.
- **Payload** (estimate; MOD-1a adds the measured test as a gate):
  - Starting point: the CV3 worst case of 149,759 B.
  - 28 extra items at ~400 B (CV3's slotted-item size) ≈ 11.2 kB.
  - 4 records (8 modules, 40-char keys, overrides, uuid ids) ≈ 12.0 kB, measured in the MOD-1a review.
  - Total ≈ 171.5 kB against the 176,947 B target (0.9 × 192 KiB), about 5 kB headroom (MOD-1a §4.3). If the measurement exceeds it, the caps go down
    before anything else changes.
- **Share and copy:**
  - `filterSceneItems`: when any member is filtered out, the composition record is dropped and `compositionId` is
    stripped from the surviving members, which become loose items in the shared view.
  - Design copy stays the existing raw server-side copy. No id remap: ids are scene-scoped.

### 4.6 Editor rules for members (one guard: `compositionOf(itemId)`)
| Path | Behaviour for a member |
|---|---|
| Selection | Tapping a member selects the group (`selectedCompositionId`, with `selectedId` kept for the tapped member). |
| `moveItem`, viewport drag (`PlacedItemMesh.tsx`), `rotateItem`, `setRotation` | Routed to the group transform. The composite ghost is drawn from `compositionBounds`, with live collision. |
| `setVariant`, `swapFamilyMember`, `remountForSwap` | The member's variant/family picker is filtered to that module's mapped targets. A pick is routed to `setModuleFinish` for the tapped member (D9). If several finishes map to the target, the group finish wins (override cleared), otherwise the first in revision order. Anything else is refused with "Grubu yapılandır". The whole-group change lives in the configurator. |
| `startReplace` / `replaceItem`, `setItemAnchor`, `setItemHeight`, `MountSwitch` | Refused with "Grubu yapılandır". |
| `requestRemoveItem` / `confirmRemoveItem` / `removeItem` | One confirmation offers "Modülü çıkar" (`removeModule`, re-chain) or "Kanepeyi sil" (whole group). Surface guests of the removed members are removed under the same confirmation, as `requestRemoveItem` does today. |
| `settleOnFloor`, `setRoom` reprojection, load repair | Members skipped. The group is re-clamped once on its bounding rectangle. |
| Surface guests on members | Move with their host by the host's delta on group move and re-layout. |
| AI apply (not on main; `feature/ai-assistant`) | Must call the same guard when it lands. The capability key protects older builds. |
Each path gets a store test.

## 5. Configurator UX (web and mobile WebView)

### 5.1 Entry points (v1)
- **Product page** of any member of an ACTIVE system: "Bu ürün *Elvas* modüler serisinin parçası" + **Yapılandır**.
- **Editor catalogue panel:** a member card shows a "Modüler" badge. Tapping it offers **Yapılandır** or placing the
  single product.
- `openConfigurator(product)` ships with the MOD branch only. CV3-09 adds its own branch when it exists.
- **Native mobile:** the native product screen's "Yapılandır" opens the configurator page in the WebView, the same
  way `ProductPreviewPage` is embedded. No new bridge message is needed (§5.3).
- Collapsing a series into one catalogue card is deferred (owner Q4).

### 5.2 Screen
- Full-screen sheet at phone width first, with 44 px targets and TR + EN strings via i18n:
  - a 3D preview on top (R3F, orbit, contact shadow);
  - **Hazır düzen** chips (Düz / L sol / L sağ, from the presets);
  - **Kumaş/renk** swatches: with no tile selected they set the group finish ("Tümü", `swapFinish`; every finish
    is shown, and a partially mapped one carries "N modülde yok": those modules keep their colour). With a tile selected they set that module's finish (finishes mapped for that
    module), with a "Grupla aynı" reset;
  - a **module strip** of 2D top-view tiles in chain order.
- Tiles show a colour dot when a module overrides the group finish. An added module takes the group finish, or the
  first mapped finish as an override (§4.2).
- **Add:** "+" at either end offers only modules whose connectors fit there. **Remove:** the × on a tile. Reorder in
  the middle, mirror and free modules are deferred (§8).
- Live **dimensions** in 3D and as text: overall width × depth, and each leg for an L.
- **Total price** and module count.
- Turkish validity messages next to the strip. A BLOCK disables "Odaya yerleştir".
- **Phone memory:**
  - Inside the editor, the editor scene is **unmounted** while configuring; its state lives in the store. Only the
    configurator canvas holds a WebGL context.
  - Repeated module GLBs are deduplicated.
  - The CV2-15 1024 texture derivatives are used.
- **Perf gate:** an 8-module L on the reference iPhone at 30 fps, without memory warnings, measured with
  `embed/PerfMeter` / `perf`.

### 5.3 Placing and reopening
- **Odaya yerleştir:**
  - **Inside the editor:** the composition goes to placement with a composite ghost from `compositionBounds`.
  - **Outside the editor** (product page, native): the draft is carried **in the URL** as `?compose=<base64url JSON>`
    (`{s, r, f, m: [[moduleKey, finishKey?]]}` in chain order; ≤ 1.5 kB, checked by a unit test at 8 modules with
    40-char keys).
    - The editor schema-validates it and rebuilds the composition with the engine.
    - The server never trusts it; the normal save rules apply.
    - Choosing the design reuses the existing `?place=` flow, so the same route works in separate WebViews.
- **Placement layer (owner D11, 2026-11-04):** the editor has no ghost for any product yet, so MOD-3 places a group
  directly in a searched free spot (`compositionBounds`), and the user can drag it afterwards. If no free spot is found,
  nothing is placed and a notice is shown. A composite ghost is added when CV2-12 `requestPlacement` lands on `main`
  (MOD-3 §3.4).
- **Yeniden yapılandır** on the group:
  - Opens the configurator with the stored composition.
  - Apply uses `diffForReconfigure`: surviving modules keep their ids and guests, added modules get new ids, and
    removed modules' guests go through a confirmation.
  - The anchor member keeps its transform, so adding at either end never shifts the existing modules.
  - The whole apply is one commit and one undo step.
  - Modules whose mapping was removed or drifted (`COMPOSITION_FINISH_MISMATCH`) are marked and offer **Eşle**
    (`setModuleFinish` to the first mapped finish), as for `COMPOSITION_MEMBER_MISSING`; other finish changes are
    blocked until they are resolved.
- **Dağıt** (ungroup, owner Q6) turns the members into loose items: it drops `compositionId` and the record.

## 6. Wardrobes (CV3-09)
- Door count, carcass widths, interior layout (shelves, rails, drawers) and door type belong to CV3-09. It is a
  STORAGE line with WARDROBE templates on the CV3 engine:
  - `config` dims and the Part list;
  - `layout` defined by CV3-02/09;
  - placed as a run against a wall;
  - priced by the CV3 range and quote flow.
- MOD contributes nothing to wardrobes in v1. CV3-09 adds its own `openConfigurator` branch and decides whether to
  reuse MOD's configurator components (sheet, preset chips, strip, dimension overlay).
- Fixed-module wardrobe systems sold at fixed prices (PAX-like frames + doors + accessories): `kind WARDROBE` is
  reserved. Interior accessories would need CV3-style slots. Owner Q3.
- Existing fixed ABO wardrobes (e.g. Alkove Olney 110 × 200 × 60) stay fixed products.

## 7. Vendor and admin side
- **MOD-1b admin API** (`@Roles(ADMIN) @AdminAreas('catalog')`; every write audited in its transaction, with CAS on
  `contentVersion`):

| Route | Effect |
|---|---|
| `POST /admin/modular-systems` | vendor, name, slug, kind, category |
| `PATCH /admin/modular-systems/:id` | name, status |
| `POST /admin/modular-systems/:id/revisions` | `{baseRev, payload}`; 409 on a race |
| `PUT /admin/modular-systems/:id/mapping` | module × finish → product/variant; triggers + footprint check (§3.1) |
| `POST /admin/modular-systems/:id/validate` | runs the engine on every preset; returns issues and the preset renders' layout |

- **v1 authoring:** JSON plus a **Doğrula** preview page (admin web). It renders each preset from the frozen
  connectors and pre-fills connectors from the default table (§3.2). Finishes are pre-filled from family labels or
  colours when families exist.
- 3D drag handles for connectors and **vendor self-service** come later (MOD-6). Vendor self-service would reuse the
  same API in the vendor panel:
  - the vendor's own products only (trigger);
  - the A10/A11 moderation queue (`moderatedVersion`).
- **Public reads:**
  - `GET /modular-systems/by-product/:productId` and `GET /modular-systems/:slug`: flag on, ACTIVE only. The mapping
    is filtered to **publicly visible** products (ACTIVE, vendor APPROVED, not deleted or taken down).
  - `GET /modular-systems/revisions?pairs=`: authenticated, flag-independent, ≤ 16 pairs (MOD-1b §5), rate-limited, immutable cache only when
    complete (as CV3-01b §5). Used to render stored designs.

## 8. Phasing
| Phase | Content | Depends on |
|---|---|---|
| MOD-0 | Read-only survey + render sheet; **go/no-go gate** (§3.3). | read-only data from the catalogue window (owner Q7) |
| MOD-1a | Contracts: scene fields, `compositions.ts`, validation codes, `ModularCatalog`, capability→flag map, per-feature changed/copy rules, `placementCount`, filter, **measured payload test**, shared helper extraction. | MOD-0 go; **CV3-01a + 01b merged to `main`** |
| MOD-1b | Tables, triggers, rollback, admin API, public reads, OpenAPI/client. | 1a |
| MOD-2 | Admin JSON authoring + Doğrula preview. | 1b |
| MOD-3 | Configurator (web + WebView): presets, add/remove at ends, group and per-module finish (D9), dimensions, price; placement (CV2-12 or own ghost); group editor rules (§4.6); reopen, ungroup; Playwright mobile + desktop; phone test incl. native → editor handoff. | 1a, 1b |
| MOD-4 | Entry points: product page, editor panel badge, native button. | 3 |
| MOD-5 | Seed **Bagley** (D8; Dove/Linen/Stone mappings that pass the 1 cm check, i.e. without the Stone armless chair, Linen armless loveseat and Linen armless sofa): admin authoring on live after a backup and the owner's go. **First useful release: MOD-0…5**, flag on after the owner's go. | 2–4 |
| Later | Elvas and other series once authored and checked (D8); reorder in the middle, mirror, ottomans as free modules, U shapes, series card collapse, 3D connector handles, vendor self-service (MOD-6), fixed-module wardrobe systems. | usage + owner |
| — | Wardrobes: CV3-09 (custom-furniture window). | CV3 |

Each phase follows the same flow: spec → independent architect review → implementation → code, web, API and security
reviews → checks → local commit. The flag stays off until the owner's go.

**Finishes before z8tj1hu2e2:** a system may map colour siblings directly as finishes; no family is required. MOD-5
is therefore not blocked by the family wave.

## 9. Tests
- **Engine:**
  - `layoutComposition` for straight, L_LEFT and L_RIGHT, a chaise end, and mixed depths with aligned backs.
  - RIGHT↔RIGHT and LEFT↔LEFT joins are rejected.
  - `swapFinish` and `setModuleFinish` never change transforms; `swapFinish` clears overrides and refuses an
    finish only when no module maps it, else keeps unmapped modules as overrides (`skipped`); an override equal to the
    group finish is normalised away and is not a change; all-same overrides are promoted; unknown finish key →
    `COMPOSITION_INVALID`; `?compose=` 1.5 kB at 8 × 40-char keys.
  - append/remove, anchor move, `diffForReconfigure` id retention.
  - Every `COMPOSITION_*` code in both severities, with editor/server parity.
  - Property test: a generator of random valid chains over the fixture revisions (≤ 8 modules, random ends) produces
    no self-overlap > 1 cm.
- **Schema:** the limits; `.strict()`; stored scenes with dangling references still parse.
- **API:**
  - Guard 409.
  - Flag matrix: each of the two flags on and off, for save, check and copy invite.
  - A transform-only move after a new revision, a HIDDEN system or a removed mapping stays saveable.
  - Quota rule, including the invalid composition counting per member.
  - A mixed-finish composition saves; a wrong per-module product gives `COMPOSITION_FINISH_MISMATCH`.
  - Measured payload worst case (CV3 fixture + 4 × 8).
  - Triggers:
    - revision immutability;
    - vendor match, category subtree and variant ownership;
    - a `(product, NULL)` duplicate is rejected;
    - immutable `vendor_id`.
  - Mapping footprint check, and the key check racing a revision insert.
  - Admin authz; migration chain.
  - The public endpoint hides DRAFT and non-visible products; `pairs` bounds.
  - Share filtering strips `compositionId`.
- **Web:**
  - One store test per §4.6 path.
  - Guests survive a reconfigure and move with the group.
  - A group straddling a raised area; a group snapping against a wall and a column.
  - `?compose=` validation.
  - Playwright mobile + desktop.
  - Perf/memory gate and the native → editor handoff on the reference iPhone.

## 10. Risks
| Risk | Mitigation |
|---|---|
| ABO modules are not designed to join (gaps, overhangs, inconsistent axes) | MOD-0 render check and gate; frozen nominal footprints; ±0.1 m nudge; 1 cm mapping tolerance. |
| Too few usable series | Gate stops MOD after MOD-0; COMPLETE sectionals stay fixed products. |
| CV3-01a/01b not yet on `main` | MOD-1a waits; MOD-0 and authoring design proceed meanwhile. |
| Schema file contention (CV3, CV2-10/16, P3) | MOD-1a after CV3; rebase on whichever `validateScene` catalogue signature lands; shared registry. |
| Quota abuse via groups | Category subtree trigger, 4 × 8 caps, quota-free only when valid, one shared counter. |
| Payload over the limit | Measured test in MOD-1a; caps lowered first. |
| Phone memory | Editor scene unmounted while configuring; dedupe; 1024 derivatives; perf gate. |
| Stale clients dropping `compositions` | `modular-v1` capability; API before web; no rollback below MOD-1a once used. |
| Finish mapping drift | Footprint check at mapping write; finish swap never moves members; WARNING when unchanged. |
| Users expect free per-module move | Group by default; explicit ungroup (Q6). |

## 11. Owner questions (all answered 2026-11-02, see §0a)
1. **Kapsam ve kapı:** v1 yalnızca canlıdaki ABO serilerinden kurulan modüler kanepeler mi olsun? Öneri: evet. Önce MOD-0 taramasını yapalım. Temiz birleşen en az 2 seri çıkmazsa MOD'u orada durdurup size dönelim.
2. **Kota:** Geçerli bir modüler kanepe, tüm modülleriyle tek yerleştirme sayılsın mı? Öneri: evet, sahnede en çok 4 kanepe ve her birinde en çok 8 modül olsun. Ücretsiz plan 15 yerleştirmeyle aynı kalır.
3. **Gardırop:** Gardırop tamamen CV3-09'a (ölçüye özel) mi bırakılsın? Satıcının sabit fiyatlı modül sistemi (PAX benzeri) sonraya mı kalsın? Öneri: evet.
4. **Katalog kartı:** v1'de modüller ayrı kartlar olarak kalsın ve üzerlerinde "Modüler" rozeti olsun mu? Serinin tek kartta toplanması sonraya kalsın mı? Öneri: evet.
5. **Fiyat:** Fiyat yalnızca modül fiyatlarının toplamı mı olsun (set indirimi yok)? Öneri: evet.
6. **Gruptan ayırma:** Kullanıcı yerleştirilen kanepeyi "Dağıt" ile serbest modüllere ayırabilsin mi? Öneri: evet, ama varsayılan grup.
7. **MOD-0 verisi:** Canlıdaki 125 ürünün salt-okunur listesi ve GLB'leri katalog penceresinden mi alınsın?

MOD-0 questions ([survey](MOD-0-survey.md)), answered 2026-11-02: 1 → D8, 2 → D9, 3 → D10.

## 12a. Review disposition (rev 2.3 delta)
Independent architect review of the D8–D10 delta: APPROVE WITH CHANGES, 6 major/minor findings + 4 nits, all applied:
partial-coverage `swapFinish` with `skipped` and "N modülde yok" (§4.2, §5.2); unmapped-group-finish rules for
preset/append/reconfigure/null (§4.2); identity on effective finish and save-path normalisation (§4.1, §4.3); unknown
finish key → `COMPOSITION_INVALID` (§4.3); filtered picker and tie rule (§4.6); "Eşle" for removed mappings (§5.3);
OptionId bound (now CV3's 40 chars, MOD-1a) and compact `?compose=` (§3.2, §5.3); payload with key bound (§4.5); promotion of all-same overrides
(§4.1); named exclusions in MOD-5 (§8).

## 12. Review disposition (rev 1 → rev 2)
| Finding | Change |
|---|---|
| F1 BLOCKING layout on mutable dims | §3.2 frozen footprints and connectors; §4.2 layout reads no dims; §3.1 1 cm mapping check |
| F2 BLOCKING connector polarity | §3.2 frame, LEFT↔RIGHT and FRONT mating, default table incl. CORNER, LAF mapping; §9 tests |
| F3 transform in "unchanged" | §4.3 structural identity without transforms; unchanged severities column |
| F4 CV3 flag wiring | §1, §4.5 capability→flag map, per-feature changed/copy, one `features` object |
| F5 editor mutators | §2 inventory; §4.6 guard and per-path behaviour |
| F6 guests on reconfigure | §4.2 `diffForReconfigure`, anchor member; §4.6; §5.3 |
| F7 quota bypass | §3.1 category subtree trigger; §4.5 caps 4 × 8, valid-only, shared counter; free modules deferred; Q2 |
| F8 payload | §4.5 estimate with items; measured test gate in MOD-1a |
| F9 group snap/height | §4.2 bounding rectangle, per-member y, rotation centre, modulo 2π, uneven-floor warning |
| F10 dependencies | §2, §8: CV3-01a + 01b on main; CV2-12 or own ghost |
| F11 scope | §0, §3.3 gate; §8 v1 cut and "Later" row |
| F12 WebView handoff | §5.3 URL draft + `?place=` design selection; phone test |
| F13 schema/validation gaps | §4.1 bounds; §4.3 duplicate/member-invalid codes; §3.1 variant ownership |
| F14 DB constraints | §3.1 partial unique indexes, triggers, `FOR UPDATE` |
| F15 public reads | §7 visibility filter, pairs bound, rate limit |
| F16 share/copy | §4.5 strip `compositionId`; raw copy, no remap |
| F17 phone memory | §5.2 unmount editor scene, dedupe, derivatives, PerfMeter |
| F18 ConfigLine reasoning | §1 rewritten; shared helpers extracted |
| F19 wardrobe dispatcher | §5.1, §6: MOD branch only |
| Nits | §2 `:701`; §3.2 normalised frame; mirror helper; §9 generator; §4.3 OpenAPI; §5.2 i18n; Q2 numbers |
