# CV2-24 — Bedding as separate guest products on beds (66-B categories + soft-host rules, 66-C assets)

Status: SPEC rev 2 (2026-11-10): owner answers recorded in §0a; they override the options and recommendations elsewhere. Docs only, not yet architect-reviewed. Base `origin/main` c4bd444f, branch `feat/cv2-24-bedding`.
ClickUp: z8tj1hpghk (one tree) and z8tj1hpghp (seed and import). Owner request 2026-11-10 (via the editor window): like IKEA Kreativ, a bed
carries separate bedding products that the user can select, replace or remove.
Split: **66-A** editor UI ("Üzerindekiler" list, engine rules) belongs to the editor window and is NOT in this spec. **66-B** (categories and
soft-host rules) and **66-C** (assets, import, sets) are here. Section 5 lists the engine questions 66-A answers; this spec depends on them.

## 0. Owner decisions in force (2026-11-10)
1. Bedding are **separate products in new categories**: yastık (pillow), yorgan/nevresim (duvet + cover), yatak örtüsü (bedspread / quilt),
   battaniye (blanket / throw). Each is placed on the bed as a surface guest (`parentItemId` = the bed) and can be selected, replaced or
   removed on its own. Bedding is never part of the bed GLB.
2. Add **undressed beds** (open mattress, nothing on top). Existing dressed beds (bedding baked into the GLB) stay.
3. The "Üzerindekiler" list is done by the editor window (66-A).
4. A dressed bed can be added in one step as a **SET** through the existing bundle mechanism (price = sum of the parts). After it is placed,
   each part can be replaced.

## 0a. Owner answers (2026-11-10, rev 2): decisions
| # | Decision | Effect in this spec |
|---|---|---|
| S1 | The four leaves are **flat under `dekorasyon`, next to `kirlent`** (no group) | §2.1 as written; the `yatak-tekstili` alternative is dropped |
| S2 | Undressed beds in **six sizes 90×190, 100×200, 120×200, 140×190, 160×200, 180×200**: 8 families × 6 = **48 beds** | §4.1 as written |
| Q2 | `yorgan-nevresim` is **one product (duvet + cover) per mattress width** 90/100/120/140/160/180; `yatak-ortusu` follows the same per-width rule. **The editor auto-picks the fitting size** (E6 becomes a 66-A requirement) | §4.2: the per-width members are the plan (yorgan-nevresim 48, yatak-ortusu 24, bedding total 93); the sales-size fallback is dropped |
| Q3 | **Yes**: `battaniye` also goes on `kanepe`, `moduler-kanepe`, `koltuk` and `berjer`; `cocuk-karyolasi` takes bedding | §3.1: the four sofa/armchair hosts are in the v2 file (v1 guests + `battaniye`, fraction unchanged) |
| Q4 | **Tucked look in v1** (`drapeM` = 0, `bottom-centre` origin, no gate or engine change). The overhanging drape (E1/E2, `rest-plane` origin) is **round 2** | §4.2 and §4.5: no `rest-plane` rule in v1 |
| Q5 | The owner sets the exact prices later; the §4.1 and §6 bands stay proposals | The price overlays are filled with the owner's figures before the freeze |

**Dependency on CV2-22 (orchestrator agrees in principle; the CV2-22 author is told by the orchestrator, rev 2 in progress there):**
- The four leaf rows are folded into CV2-22's frozen `catalog-cv222-tree-v1.json`. CV2-22's generator must accept SURFACE anchors and `dekorasyon` as an
  existing-root parent, and its counts grow by 4 leaves, 4 rules and 4 gated slugs.
- CV2-24 step 2 then adds only:
  - the roles and canonical-leaf overlay rows (if CV2-22 does not generate them from the frozen file);
  - the `textiles.throw` → `battaniye` mapping;
  - the separate `catalog_soft_host_v2` migration, dated after CV2-22's M2.
- If CV2-22 is not merged when 66-B must ship, use the standalone fallback in §2.2.

## 1. Verified facts (origin/main c4bd444f; file:line)

### 1.1 Soft hosts (task 63)
| Fact | Where |
|---|---|
| `yatak` is a soft host with guests `{kirlent}` and seat fraction 0.45. `kanepe`, `moduler-kanepe` and `koltuk` use 0.5, `berjer` 0.44, all with `{kirlent}` | `apps/api/prisma/seed/category-soft-host-v1.json:3-9`; migration `20261107120000_catalog_soft_host/migration.sql:28-34` |
| The v1 migration writes a rule only **while both columns are still empty** (`soft_host_guests = '{}' AND soft_host_seat_fraction IS NULL`). Changing `yatak` therefore needs a NEW migration with its own guard. The frozen v1 file and migration stay byte-identical (generator header "Do not edit") | migration `:42-43`; generator `apps/api/prisma/scripts/genCategorySoftHost.ts:7-8,29-60` |
| The snapshot schema allows at most 8 guests per host and a fraction in 0.05..0.95 | `genCategorySoftHost.ts:10-19` |
| The dev seed reads only the v1 snapshot (`softHostRules()`) | `apps/api/prisma/seed/catalog.ts:9,416,435` |
| `softSeatFraction` applies only to a FLOOR host whose `softHostGuests` contains the guest's category and whose model height is within 0.3..1.3 m. Below 0.6 m (platform or divan beds) the plane is 0.9 × height instead of the rule's fraction | `packages/scene-engine/src/softHost.ts:12-35` |
| `hostAcceptsGuest` = `carriesItems` OR the soft-host list. So a SURFACE-anchored bedding product is also accepted by every `carriesItems` host (tables, dressers, shelves) | `softHost.ts:41-45` |
| The seat support is footprint support (`surfaceSupport` without the heightMap) with the top at `bottom + fraction × height` and an accepted y range of 5–95 % of the height. The heightMap is a stated follow-up | `softHost.ts:47-67` |
| Validation accepts **any y in the seat range** for a soft guest, so a guest stacked above the plane is valid | `packages/scene-engine/src/validation.ts:1134-1157` |
| **Overhang:** a guest whose footprint reaches past the host's half-extents by more than `SURFACE_OVERHANG` = 0.02 m is refused (`reason 'footprint'`). The host footprint is the host product's bbox (the frame, headboard included) | `packages/scene-engine/src/surfaceSupport.ts:4,122-133` |
| The editor's `supportGuestDetailed` → `itemSurfaceSupport` → `softSeatSupport` → `surfaceSupport` applies the same check. `clampSurfaceGuest` can only pull a guest back to `host half-extent + 0.02 − guest half-extent` (0 if the guest is wider), so it never rescues a guest that is too wide. **A duvet wider than the bed's bbox + 2 × 2 cm is refused, in the picker, on drag, in a bundle and in validation** | `apps/web/src/editor/editor.store.ts:2204-2254`; `packages/scene-engine/src/surfacePlacement.ts:15-33,115-145` |
| Nesting is refused: a host must be a root (`parentItemId` undefined, anchor FLOOR or WALL). A pillow therefore cannot be a guest of a duvet; every bedding item is a direct guest of the bed | `packages/scene-engine/src/surfaceBindings.ts:11-35` |
| Sibling guests: `surfaceSpot` tries the centre and then row-major cells, ignoring siblings, so a second guest lands on the first. Validation has only a WARNING `ITEM_OVERLAP` `{kind:'surface-guests'}` for a same-host pair. There is no layering rule (66-A finding, confirmed here) | `surfacePlacement.ts:75-112`; `validation.ts:1218-1234` |
| The soft-host fields are stripped from public cards and product detail. Only the editor batch carries them, so a bedding filter must use the editor batch or a server-side filter (66-A finding) | `apps/api/src/catalog/placement.ts:33-41` |
| Size is fixed per product (scale 1; dimensions come from the product record). Stretch and params exist only behind `ITEM_PARAMS_ENABLED` (off) | `CV2-16e0-product-params-stretch.md` §1.1; `apps/api/src/sharing/sharing.service.ts:160,222` |

### 1.2 Categories
| Fact | Where |
|---|---|
| `yatak` (Yatak / Beds) is a leaf under the root `yatak-odasi`, room types `[BEDROOM]`. Its role is `object`, mount `floor`, origin `bottom-centre` for `abo`, `renoda-fixture` and `renoda-sam3d` | `apps/api/prisma/seed/catalog-v2-tree.json:369-378`; `packages/catalog-manifest/data/category-roles.json` |
| `kirlent` (Kirlent ve Minder / Cushions) is a depth-1 leaf under the root `dekorasyon` ("Tekstil ve Dekor"), sort 9, anchors FLOOR (default) + SURFACE | migrations `20261024090000_catalog_kirlent_leaf`, `20261024100000_catalog_placement_rules:105` |
| `dekorasyon` children use sort 0..9 (`hali` … `kutu-sepet` 8, `kirlent` 9) | `catalog-v2-tree.json`, `seed/catalog.json:669-675` |
| Other bed-like leaves: `cocuk-karyolasi`, `ranza`, `besik` (under `cocuk-odasi`). None of them is a soft host | `catalog-v2-tree.json` |
| SURFACE-only rules exist (`vazo-obje`, `monitor`, `bilgisayar-yazici` …) | `20261024100000_catalog_placement_rules/migration.sql:49-93` |
| Visibility: new categories are hidden in the public tree until they hold ≥ 2 ACTIVE **cards** (a family counts once). `?sparse=1` (vendor/admin pickers) shows them | `CV2-16a-taxonomy.md` §3; `apps/api/src/catalog/categories.controller.ts:106-130` |
| A leaf is a category without children. Admin `MAX_DEPTH` = 2. Mobile `CategoryFilters` shows root chips plus one row of children only | `CV2-22-detector-expansion-categories.md` §1 (wt-22) |

### 1.3 CV2-22 (wt-22, `b0430ca4`, spec rev 1, not reviewed, not implemented)
- Freezes `catalog-cv222-tree-v1.json` and generalises the CV2-16a generator into `genCatalogCv222Tree.ts`: parents may be existing roots, frozen roots or frozen
  groups; depth ≤ 2; rule columns include `carries_items`, `soft_host_guests` and `soft_host_seat_fraction`. It produces the M2 migration and the overlay data
  (`category-roles-cv222.json`, `canonical-leaves-cv222.json`, `seed-import-defaults-cv222.json`, `catalog-gated-cv222.json`) and a gate union `CATALOG_GATED_SLUGS`
  (CV2-22 §4.1, §4.4).
- Its generator limits anchors to FLOOR/WALL/CEILING (§4.1) and the existing-root preflight to `yapi-elemanlari`, `ofis`, `depolama`, `aydinlatma` (§4.2).
- Existing-leaf rule changes ship as separate guarded migrations (`bilgisayar-yazici` widening, §4.3).
- Capture remap: `textiles.cushion` → `kirlent` (§6.1). `textiles.throw` ("Battaniye", `packages/scene-schema/src/taxonomy/registry.ts:122`) has no slug today.

### 1.4 Bundles (task 19)
| Fact | Where |
|---|---|
| A bundle is a Product with `isBundle = true` and no model of its own. `BundleMember` has offsets (x, y, z), `rotationDelta` and `sortOrder` | `apps/api/prisma/schema.prisma:740-742,1003-1021` |
| `@@unique([bundleProductId, memberProductId])`, and the API refuses a duplicate member (`BUNDLE_DUPLICATE_MEMBER`). **Two identical pillows cannot be two members** | `schema.prisma:1016`; `apps/api/src/catalog/vendor-products.controller.ts:511-513` |
| Members must be the vendor's own OBJECT products and must not be bundles | `vendor-products.controller.ts:514-524` |
| `addBundle` places members around one drop point with their offsets. A SURFACE member gets y = 0 and is bound to the first member host that contains its point and passes `supportGuest`. Everything is placed or nothing is. After placement each member is an ordinary, independent item | `editor.store.ts:3909-4066` |
| The bundle's catalogue price is its own `price` field (vendor-set; nothing computes a sum). The design cost is the sum of the placed members anyway | `vendor-products.controller.ts:161-190` |
| No importer writes bundles today | `packages/catalog-manifest/src/*` (grep) |

### 1.5 Beds in the catalogue
- Seed (`packages/catalog-manifest/data/seed-v2-metadata.json`): 14 `yatak` + 2 `ranza`, all ABO (licence CC-BY-4.0). Examples: `B07GFRKNBK` (Movian Kolva,
  h 0.50), `B075QGD5HS` (Gwyneth, h 1.24), `B086TG9Q4V` (metal, h 0.97), `B07DBCFNFR` (Wolcott, h 1.57), `B07B4SCPPX` (Bridgewater, h 1.44),
  `B073WRLNS9` (metal platform frame, h 0.68), `B07H8PWFFS` (Cinca, 1.30 × 0.67 × 0.14, probably not a bed), `B07K7K25ZL` (Alkove Hayes 160×200).
- Bulk (`selection-r4-bulk.json` joined with `abo-mapped.json`): 143 `yatak` (124 tall, 19 low) and 3 `ranza`.
- **Which beds are dressed is not recorded anywhere** (no doc, no flag). Several "beds" are only headboards or frames (titles "Headboard", "Bed Frame"). Some
  heights exceed the 1.3 m soft-host band (e.g. 1.57), so those beds take no guests at all today. Step 1 audits this.
- ABO has **no** duvet, quilt, bedspread or blanket models. Its 275 `PILLOW` items are decorative throw pillows (200 → `kirlent`, 25 → `bahce-mobilyasi`), not
  sleeping pillows. All bedding is therefore our own generation.

### 1.6 Generator and import pipeline (G1a/G2a/G3a/G1b)
- Generators live in `tools/catalog-cv216/blender/`: `gen_common.py` (bmesh primitives, UV charts, Cycles bake, pure-Python `patch_glb`, receipts, render rig),
  `gen_opening.py`, `gen_window.py`, `gen_sliding.py`, `gen_light.py`, and `gen_textile.py` (curtains: parametric fold model, numpy-synthesised tileable textures,
  `KHR_materials_sheen`, BLEND alpha, budgets, tests `test_gen_textile.py`).
- Run (`gen_textile.py:4-17`): `docker run --rm --network none … renoda/blender:4.2.3 … blender -b --factory-startup -P gen_*.py -- --params … --out … --image-digest …`.
  The run happens twice on ai-server through the owner's SSH pane, and every output sha is compared. Then copy to the Mac, `freeze` (mobile derivation with
  `buildMobileDerivative`, freeze report, pins), commit the pins, PR (owner go), and the live runbook: backup, rehearsal G-B1, R2 upload, apply `--hidden`,
  canary `--only <id>` G-A1, owner glance, `--after-canary`, ACTIVE (`CV2-16g1a-door-import.md` §3.7; `CV2-16g3a-validation.md`).
- Import path B (opening delta) has a set registry `OPENING_SETS` (g1a, g1b, g2a, g3a; `packages/catalog-manifest/src/opening-sets.ts:1-14`), SIZE families, a
  per-set price overlay, receipts → rows, and a canary per set. Path A (`object-import.ts:65-153`) is spot-specific: waves `c1|rec`, source `renoda-blender`,
  ceiling origin only.
- Gate: a `renoda-fixture` record with role `object` passes natively when `category-roles` has the mount and origin rule for it
  (`packages/catalog-manifest/src/gate.ts:282-299,414-422`). `yatak` already has `floor → renoda-fixture → bottom-centre`. The textile lift is `perde` only
  (`opening-g3a-core.ts:122-140`).
- Mobile budget: 25 000 triangles and 1024 px (`apps/worker/src/catalog-import/derive-mobile.ts:20`). Primary: 50 000 (`apps/worker/src/config.ts:22`).

## 2. Categories (66-B)

### 2.1 New leaves (recommended: flat under `dekorasyon`, next to `kirlent`)
| Slug | TR / EN | Parent (depth) | Sort | Anchors default / allowed | carries | accepts_recessed | Room types | Fixture | Importer price default (indicative, TRY) |
|---|---|---|---|---|---|---|---|---|---|
| `yastik` | Yastık / Pillows | `dekorasyon` (1) | 10 | SURFACE / SURFACE | false | false | BEDROOM, KIDS (+HOSPITALITY if CV2-22 M1 is in the release) | NONE | PIECE 350-1,800 |
| `yorgan-nevresim` | Yorgan ve Nevresim / Duvets & Duvet Covers | `dekorasyon` (1) | 11 | SURFACE / SURFACE | false | false | BEDROOM, KIDS (+HOSPITALITY) | NONE | PIECE 1,500-6,500 |
| `yatak-ortusu` | Yatak Örtüsü ve Pike / Bedspreads & Quilts | `dekorasyon` (1) | 12 | SURFACE / SURFACE | false | false | BEDROOM, KIDS (+HOSPITALITY) | NONE | PIECE 700-3,500 |
| `battaniye` | Battaniye ve Şal / Blankets & Throws | `dekorasyon` (1) | 13 | SURFACE / SURFACE | false | false | LIVING, BEDROOM, KIDS (+HOSPITALITY) | NONE | PIECE 500-2,500 |

- None of the new leaves is itself a soft host (soft host null). They are gated: hidden until ≥ 2 ACTIVE cards each. A SIZE family counts once, so every leaf
  ships with at least 2 families (section 4.3).
- Why `dekorasyon`: it is already "Tekstil ve Dekor" and holds `kirlent`. Depth 1 keeps the leaves visible as mobile chips, and the CV2-22 generator needs no
  group-under-existing-root generalisation. Alternative (owner question S1): a group `yatak-tekstili` (Yatak Tekstili / Bed Linen) under `dekorasyon` with the
  four leaves at depth 2. That gives one tidy chip on mobile, but the leaves are reachable there only through the group chip.
- SURFACE only, not FLOOR: a pillow on the floor is a `kirlent` (minder). Because of `hostAcceptsGuest` (`softHost.ts:41-45`), bedding is also accepted on any
  `carriesItems` host (a duvet on a dining table). Restricting that is engine question E5.
- Category-roles overlay row per leaf (in the CV2-22 overlay layer): `role: object`, `mounts: ['surface']`, `defaultMount: 'surface'`,
  `originRules.surface['renoda-fixture'] = 'bottom-centre'` (or the rest-plane rule if E2 is accepted), `carriesItems: false`. No `abo` or `renoda-sam3d` rule:
  no source exists.
- Capture taxonomy: map the existing key `textiles.throw` → `battaniye` (it is unmapped today). No new capture keys (section 8).

### 2.2 Migration placement — recommendation: fold into CV2-22
- **Tree rows: fold the four leaves into CV2-22's frozen `catalog-cv222-tree-v1.json`** (same generator, same M2, same gate list and overlay layer, one release).
  CV2-22 is still spec rev 1, so folding costs one table edit. Two small generator generalisations are needed and are tested in CV2-22's step 3:
  1. SURFACE in anchors (SURFACE-only rules already exist on main);
  2. `dekorasyon` in the existing-root preflight list.
  Counts in CV2-22 become 28 categories / 20 rules / 28 gated slugs (`catalog-gated-cv222.json`).
- **Soft-host change: a separate small migration** `<ts>_catalog_soft_host_v2` (section 3), dated after M2 in the same release. It is an existing-leaf rule
  change, the same pattern as CV2-22 §4.3.
- Fallback, if CV2-22 slips or the owner wants bedding first: a standalone `<ts>_catalog_cv224_tree` (own frozen `catalog-cv224-tree-v1.json`) built with the
  same generalised generator. Whichever lands first carries the generator generalisation, and the other rebases on it. **Decision for the orchestrator before
  CV2-22 step 3 starts**; the CV2-22 window must be told either way.

## 3. Soft-host rules v2 (66-B)

### 3.1 Frozen input `apps/api/prisma/seed/category-soft-host-v2.json`
```json
{
  "schemaVersion": 2,
  "revision": "soft-host-2",
  "hosts": {
    "yatak":            { "from": { "guests": ["kirlent"], "seatFraction": 0.45 },
                          "to":   { "guests": ["kirlent", "yastik", "yorgan-nevresim", "yatak-ortusu", "battaniye"], "seatFraction": 0.45 } },
    "cocuk-karyolasi":  { "from": null,
                          "to":   { "guests": ["kirlent", "yastik", "yorgan-nevresim", "yatak-ortusu", "battaniye"], "seatFraction": 0.45 } },
    "kanepe":           { "from": { "guests": ["kirlent"], "seatFraction": 0.5 },  "to": { "guests": ["kirlent", "battaniye"], "seatFraction": 0.5 } },
    "moduler-kanepe":   { "from": { "guests": ["kirlent"], "seatFraction": 0.5 },  "to": { "guests": ["kirlent", "battaniye"], "seatFraction": 0.5 } },
    "koltuk":           { "from": { "guests": ["kirlent"], "seatFraction": 0.5 },  "to": { "guests": ["kirlent", "battaniye"], "seatFraction": 0.5 } },
    "berjer":           { "from": { "guests": ["kirlent"], "seatFraction": 0.44 }, "to": { "guests": ["kirlent", "battaniye"], "seatFraction": 0.44 } }
  }
}
```
- Owner Q3 (rev 2): a throw also goes on sofas and armchairs. The fractions are unchanged.
- The B2 throw has to look right on a seat as well. The fit matrix (§4.6) adds one ABO `kanepe` and one ABO `koltuk`.
- `ranza` and `besik` are excluded: a bunk bed has two decks with no single seat plane, and crib bedding (60×120) is a separate size class.
- The seat fraction stays 0.45. Its meaning stays "the mattress top". Every bedding item rests on that plane (section 3.3).

### 3.2 Migration `<ts>_catalog_soft_host_v2` (generated by `genCategorySoftHostV2.ts`; v1 file, generator output and migration byte-identical)
- `SET LOCAL lock_timeout = '10s';`, then one `DO $$` block.
- **Preflight, fail closed:** every `to` guest exists as a leaf. Otherwise `RAISE EXCEPTION 'catalog_soft_host_v2: guest leaf % missing'`, which makes the
  migration order vs the tree migration explicit. Every host slug is a leaf. A missing host gets `RAISE NOTICE` and is skipped (as in v1).
- **Per host:**
  - `UPDATE … SET soft_host_guests = to.guests, soft_host_seat_fraction = to.fraction, updated_at = now()` only while the row equals `from` exactly
    (`from = null` means both columns are still empty);
  - a row already equal to `to` → NOTICE "already" (idempotent);
  - anything else is an admin edit → `RAISE NOTICE` and the row is kept. A rule row that is missing → NOTICE (none is expected; every leaf has a rule).
- **INVERSE** in `--|` lines, one transaction: restore `from` only while the row still equals `to`.
- Columns and CHECKs already exist (v1). No product row is touched.
- Seed: `catalog.ts` reads `softHostRules()` merged as v1 then v2 `to` (v2 wins). `category-soft-host.test.ts` keeps pinning v1. A new
  `category-soft-host-v2.test.ts` checks:
  - regeneration byte for byte;
  - the guard SQL;
  - that the guests exist in a frozen tree file;
  - ≤ 8 guests;
  - that the merged seed equals the post-migration state on a scratch DB.
- CI: S1-S6 of `apps/api/test/run-migration-chain.cjs` (CV2-22 §8). A second `migrate deploy` changes nothing.

### 3.3 Seat-plane semantics (what the assets are built for)
- All bedding rests on **the mattress top** = the soft seat plane (`bottom + 0.45 × H`, or `0.9 × H` for a model below 0.6 m).
- **Default arrangement (no layering needed):**
  - the duvet covers the foot-side ~70 % of the mattress (from the foot edge to 45–55 cm short of the headboard);
  - the pillows lie flat on the bare head zone;
  - a throw lies folded across the foot.
  - On a plane all three are disjoint: no sibling overlap and no stacking.
- **Bedspread** (`yatak-ortusu`): a thin (≤ 1.2 cm) cover over the whole top. Pillows put on it sink ≤ 1.2 cm into it, which is visually acceptable. The
  stacked y is still valid (validation accepts any y in the 5–95 % seat range).
- **Duvet under pillows** (the user drags the duvet to the headboard): the pillows sink 4–6 cm. This needs the layering answer E3.
- **Our generated undressed beds are built so the plane is exact** (section 4.1): mattress top = 0.45 × H ± 1 cm, and 0.6 ≤ H ≤ 1.3. For ABO beds the plane is
  approximate (E7).

## 4. Assets (66-C)

### 4.1 Wave B1 — undressed beds, `gen_bed.py` (new, shares `gen_common.py`)
- **Source:** own parametric generation, CC0-1.0, author Renoda, no third-party inputs. Vendor `renoda-studyo`, source `renoda-fixture`, category `yatak`,
  anchor FLOOR, origin bottom-centre, headboard toward −Z and foot toward +Z (the ABO bed convention; Step 1 confirms it on 3 ABO beds).
- **Styles** (Turkish market, generic, no brand designs):
  - `baza-kapitone`: storage divan base (baza) + button-tufted fabric headboard + mattress. This is the dominant Turkish format.
  - `ahsap-karyola`: wooden frame with a slatted panel headboard.
  - `metal-karyola`: tube frame with a rail headboard.
  - `dosemeli-cerceve`: upholstered low frame with a wing headboard.
- **Colours** (8 families):
  - baza-kapitone: gri, bej, antrasit;
  - ahşap: meşe, ceviz;
  - metal: siyah, beyaz;
  - döşemeli: adaçayı yeşili.
- **Sizes** (mattress W × L, cm), one SIZE family per style × colour: **90×190, 100×200, 120×200, 140×190, 160×200, 180×200** (default 160×200). 8 × 6 =
  **48 products**. Owner question S2 can reduce this.
- **Mattress:** bare, quilted ticking (damask-like synthesised pattern, piped edge, light sheen), 22–25 cm visible, top at 0.48–0.55 m. **Nothing on top.**
- **Seat-plane constraint** (asserted per receipt): `mattressTopY` = 0.45 × H ± 0.01 with 0.6 ≤ H ≤ 1.3. For example, top 0.52 → H = 1.156. The headboard
  height is derived from this, not chosen freely.
- **Frame width** ≥ mattress width (+0 to +8 cm), so a bedding product built for the mattress width is within the 2 cm overhang (section 4.2).
- **Receipt `measured`:** outer {w, h, d}, `mattress {w, l, topY, x0, z0, z1}`, `seatFractionError`, triangles. The mattress box is also written to the product
  description dims (e.g. "Yatak ölçüsü 160×200 cm").
- **Budgets:** ≤ 25 000 triangles (never simplified on mobile); base colour 2048, ORM and normal 1024; ≤ 6 MB.
- **Prices** (owner sets; proposed bands, TRY, mattress included, multiples of 50):

  | Size | Band |
  |---|---|
  | tek 90/100 | 8,000-16,000 |
  | 1.5 (120) | 10,000-20,000 |
  | çift 140/160 | 14,000-32,000 |
  | 180 | 18,000-38,000 |

  Within a family, price rises with size. Baza-kapitone and ahşap are at the top of the band, metal at the bottom.

### 4.2 Wave B2 — bedding, `gen_bedding.py` (new; reuses `gen_textile.py`'s texture synthesis, sheen and determinism, and `gen_common.py`)
**Drape model.** Parametric and deterministic, like the approved curtain fold model. Cloth simulation is not used: it is not byte-reproducible enough for the
double-run gate. A Blender cloth sim may be used once, offline, as a visual reference to tune the parameters.
- **Top layer:** a rounded slab with quilt puff, a stitch-channel normal map and edge roll radius = thickness / 2.
- **Side skirt:** a curve from the mattress edge down to `drapeM`. It hugs the mattress side within a 0.8–1.5 cm gap, carries seeded ripple folds (period and
  amplitude jitter per assetId), and has a slight outward flare at the hem.

**Engine-fit constraints (they hold whatever E1/E2 decide):**
- Outer footprint ≤ nominal mattress W + 2 × 1.5 cm and ≤ L + 1.5 cm. The frame is wider than or equal to the mattress, so this fits the existing 2 cm
  overhang (`surfaceSupport.ts:4,126-133`).
- **Origin:**
  - If E2 is accepted, a new origin rule `rest-plane`: origin at the underside of the top layer at its centre, the skirt down to y = −`drapeM`, and the receipt
    records `drapeM`.
  - Otherwise `bottom-centre` with `drapeM` = 0. This is the "tucked" look: the skirt is folded under the top layer and no geometry is below the rest plane.
  - The generator supports both. The params file chooses, and the frozen run uses whatever the architect and 66-A accept. **Default for the first run:
    `drapeM` = 0 (tucked)**, because it needs no engine or gate change.
- **Visibility test:** the skirt must not show below the mattress bottom on the smallest bed in the band (`drapeM` ≤ visible mattress height − 2 cm).

**Products** (colourways shared across `yastik` and `yorgan-nevresim`, so matching sets exist; no brand designs):

| Leaf | Looks × colours | Sizes (SIZE family members) | Count |
|---|---|---|---|
| `yorgan-nevresim` (duvet in a cover; product = yorgan + nevresim, see Q2) | ranforce düz: beyaz, gri, bej, toz pembe; pamuk saten: ekru, antrasit; çizgili: lacivert-beyaz; keten-look: haki | **Tek** (built for a 100×200 mattress, fit band 90–120), **Çift** (built for 160×200, band 140–160), **King** (built for 180×200, band 180) | 8 × 3 = 24 |
| `yastik` (50×70, lying flat, in a pillowcase of the same colourways) | same 8 colourways | **1 adet** (50×70), **2'li** (two pillows side by side, 105×70) | 8 × 2 = 16 |
| `yatak-ortusu` (pike / kapitone, thickness ≤ 1.2 cm, covers the whole top) | waffle pike: beyaz, ekru; kapitone: gri, mavi | **Tek** (band 90–120), **Çift** (band 140–180) | 4 × 2 = 8 |
| `battaniye` (throw 130×170 folded in three across the foot: ~130 × 57 × 4 cm) | örgü (knit cable normal map): krem, gri, hardal; peluş: antrasit; müslin: bej | one size; standalone products | 5 |

Total **53 products**.

**One duvet across widths (no `ITEM_PARAMS`):**
- One rigid GLB per sales size. Each is modelled for the **widest mattress of its band** (Tek → 120, Çift → 160, King → 180), so that it never overhangs the frame
  of any bed in its band.
- On a narrower mattress the top layer is wider than the mattress, so the skirt hangs further out. Footprint check: the Tek duvet (120 + 3 = 1.23 m) on a 90 bed
  whose frame is ≥ 0.90 is **refused** (1.23 > 0.90 + 0.04).
- **Recommended fix, kept consistent with the engine:** members per **mattress width**, not per sales size, for the duvet and the bedspread: 90, 100, 120, 140,
  160, 180 (length 200; on a 190 bed the duvet lies 10 cm short of the head, which is invisible under the pillow zone).
  - Each member is named by the Turkish sales size it corresponds to, e.g. `Ranforce Nevresim + Yorgan, Gri — Çift kişilik (160×200 yatak)`.
  - This raises `yorgan-nevresim` to 8 × 6 = **48** and `yatak-ortusu` to 4 × 6 = **24** (bedding total **93**).
  - The fallback with fewer products (sales sizes, built for the narrowest width of the band) leaves the duvet visibly narrow on the wider beds. The owner
    chooses (Q2).
- **Editor (E6):** when a bedding item is dropped on or carried to a bed, auto-pick the family member whose width fits the host (the largest member with outer
  width ≤ host bbox width + 0.04). When the bed is replaced with another width, the guest swaps to the fitting member or is reported.

**Materials and budgets:**
- Opaque fabric with `KHR_materials_sheen` (satin and peluş higher, ranforce low), baked base colour + ORM + normal, tileable numpy synthesis (as `gen_textile.py`).
- Material names never hit `isGlassName` (tested, as in g3a).
- Triangles: pillow ≤ 4 000, duvet and bedspread ≤ 15 000, throw ≤ 6 000. Base colour 1024 (duvet 2048), ORM and normal 1024, file ≤ 4 MB.

### 4.3 Family and card counts (gate)
Every leaf has ≥ 2 cards (families or standalone products) at the first ACTIVE wave:
- `yorgan-nevresim`: 8 families;
- `yastik`: 8 families;
- `yatak-ortusu`: 4 families;
- `battaniye`: 5 standalone;
- `yatak` +8 families.

### 4.4 Wave B3 — dressed SETS (bundles)
- **Constraint:** no duplicate members (`schema.prisma:1016`), hence the `2'li` pillow product. A quantity on `BundleMember` is the alternative; it is a schema,
  API and `addBundle` change and is not proposed.
- **Sets** (vendor `renoda-studyo`, category `yatak`, `isBundle` true, product key `renoda-fixture:set-<bed>-<bedding>`). 6 proposed:

  | Set | Bed | Duvet | Pillows | Throw |
  |---|---|---|---|---|
  | 1 | baza-kapitone gri 160 | ranforce beyaz 160 | 2'li beyaz | örgü gri |
  | 2 | baza-kapitone bej 180 | pamuk saten ekru 180 | 2'li ekru | — |
  | 3 | ahşap meşe 160 | keten-look haki 160 | 2'li haki | müslin bej |
  | 4 | metal siyah 140 | çizgili lacivert 140 | 2'li lacivert | — |
  | 5 | döşemeli yeşil 160 | toz pembe 160 | 2'li toz pembe | örgü krem |
  | 6 | ahşap ceviz 90 | ranforce gri 90 | 1 adet gri | — |

- **Member offsets** (bundle frame, bed at 0,0,0, headboard at −Z):
  - duvet `offsetZ = +(L_mattress − coverLen)/2` (foot-aligned);
  - pillows `offsetZ = −(L_mattress/2 − 0.30)`;
  - throw `offsetZ = +(L_mattress/2 − 0.35)`;
  - `offsetY` 0 (SURFACE members get y from `supportGuest`, `editor.store.ts:4011,4045`).
  - A unit test runs `addBundle` with the frozen offsets on the six sets and asserts all-or-nothing success: the members bind to the bed with no
    `editor.surface.bundleRefused`.
- **Price** = sum of the member prices, computed at apply time; the apply refuses a mismatch. A drift audit line goes into the 16-0 audit (an admin may edit a
  member price later).
- **Image:** the B2 render of the dressed set (studio + room). No GLB (`has3d` via `isBundle`, `products.service.ts:250`).
- **Import:** a small frozen `bundle-sets-cv224-b3.json` plus an idempotent bundle step in the delta (upsert the bundle product and members, price check,
  rollback deletes only these bundles). Members must already be ACTIVE (B1 and B2 live). The alternative, manual creation in the vendor UI as `renoda-studyo`,
  is rejected (not reproducible, no rollback).

### 4.5 Import path — recommendation: path B, new set kind `object`
- Extend `OPENING_SETS` with `b1: {kind: 'object', categories: ['yatak'], mount: 'floor', familyAxis: 'SIZE', …}` and
  `b2: {kind: 'object', categories: ['yastik','yorgan-nevresim','yatak-ortusu','battaniye'], mount: 'surface', …}`.
- An `object`-kind record carries no opening block. It passes the gate natively (role `object`, `category-roles` row and origin rule; `gate.ts:292-299,421`), so
  no `role_unsupported` lift is needed. If E2 is accepted, the gate gains the `rest-plane` origin rule for the four bedding leaves only (an allowlist, as
  `TEXTILE_ORIGIN_RULES`).
- Descriptors: an own `object` branch in `opening-descriptors.ts`. `OPENING_KIND_CATEGORY` gains `bed → yatak` and the four bedding kinds.
- Path A (`object-import.ts`) stays spot-specific. Architect question A1: confirm path B, or argue for path A with evidence.
- Pins of g1a/g1b/g2a/g3a stay byte-identical (tested as in g3a).
- **Canaries:** B1 `yatak-baza-kapitone-gri-160x200`, B2 `yorgan-nevresim-ranforce-gri-160`, B3 set 1.

### 4.6 QA renders and owner approval
- **Per asset:**
  - `studio.webp`;
  - `room.webp`: the bedding on the matching B1 bed. `gen_bedding.py` imports `gen_bed.py`'s builder with pinned params, so B2 renders are self-contained and
    deterministic.
- **Per wave:**
  - a contact sheet;
  - for B2, a **fit matrix**: every duvet and bedspread member on every bed width 90…180, plus one ABO tall bed and one ABO low bed with their 0.45 / 0.9
    plane, so float or sink is visible.
- An owner approval page is published as an Artifact, like the CV2-16g review page. Prototype renders of 1 bed and 1 duvet, pillow and throw come first, for an
  early look check before the full run.

### 4.7 Run, freeze, ship (per wave B1 → B2 → B3; each live step is an owner go)
1. Prototype renders → owner look approval.
2. Full run on ai-server, pinned `renoda/blender:4.2.3`, `--network none`, **twice**; refuse on any sha difference.
3. Copy to the Mac → `freeze` (mobile derivation, freeze report, pins) → commit the pins and data.
4. PR → merge (owner go) → live: manual backup, rehearsal G-B1, R2 upload, apply `--hidden`, canary `--only` (G-A1), owner glance, `--after-canary`, ACTIVE.

B1 can go live before the categories (`yatak` exists). B2 needs the 66-B release live (leaves + soft host v2). B3 needs B1 + B2 ACTIVE.

## 5. Engine questions for the editor window (66-A answers; this spec follows)
- **E1 Overhang.** `SURFACE_OVERHANG` 0.02 m (`surfaceSupport.ts:4`) refuses wider guests; supportGuest/clamp cannot rescue them (§1.1). The assets keep the
  outer footprint ≤ mattress + 1.5 cm per side, and the frame is wider than or equal to the mattress, so v1 needs no change. Is a per-category allowance wanted
  for bedspreads that drape over a wider frame (later)?
- **E2 Rest-plane origin.** Accept guests whose geometry hangs below the seat plane (origin at the rest plane, min y = −drapeM; gate rule `rest-plane` for the
  bedding leaves)? Does anything use the product height of a SURFACE guest in a way that breaks (too-tall, collision)? Without it, v1 ships "tucked" (drapeM 0).
- **E3 Layering.** There is no stacking rule. `surfaceSpot` ignores siblings, so a second guest lands on the first (`surfacePlacement.ts:75-112`). Proposed: a
  bedding layer order (bedspread/duvet 0, throw 1, pillow 2): a higher-layer guest dropped over a lower-layer sibling rests at `seat + lower.thickness`
  (valid, since y ∈ seat range), and the pair is exempt from the `surface-guests` ITEM_OVERLAP warning (`validation.ts:1218-1234`), like `wallPairLayered`. No
  nesting (`editor.surface.nested`, `surfaceBindings.ts:30-31`).
- **E4 Spot choice.** For a bedding guest on a bed, place it by category: duvet foot-aligned, pillow head zone, throw at the foot (instead of centre-first), so
  that the default arrangement is disjoint.
- **E5 Hosts.** Should the bedding leaves be "soft-host-only guests" (refused on `carriesItems` tables and dressers)? Today `hostAcceptsGuest` accepts them
  everywhere (`softHost.ts:41-45`). Recommendation: yes for duvet and bedspread; pillow and throw everywhere.
- **E6 Width fit.** Auto-pick the fitting SIZE member on drop, replace and bed swap (`carryGuests`, `surfacePlacement.ts:36`), and refuse with a notice when no
  member fits. Replace must check `hostAcceptsGuest` (66-A is fixing this).
- **E7 ABO plane accuracy.** 0.45 × H is approximate on ABO beds, and beds above 1.3 m take no guests. Follow-ups: the heightMap seat, or a per-product seat
  override. Step 1 measures the error.
- **E8 Public cards.** The soft-host fields are editor-batch only (`placement.ts:33-41`). The "Üzerindekiler" suggestions must use the editor batch or a
  server-side filter.

## 6. Pricing
The owner sets every price before the freeze; it is edited in the price overlays (`seed-import-defaults-bedding-b2.json`, `-beds-b1.json`). Proposed bands
(TRY, multiples of 50, 2026 Turkish retail):

| Product | Band |
|---|---|
| yastık 1 adet | 350-900 |
| yastık 2'li | 650-1,600 |
| yorgan + nevresim, tek 90-120 | 1,500-3,500 |
| yorgan + nevresim, çift 140-160 | 2,200-5,000 |
| yorgan + nevresim, 180 | 2,800-6,500 |
| yatak örtüsü, tek | 700-1,800 |
| yatak örtüsü, çift | 1,000-3,500 |
| battaniye / şal | 500-2,500 |
| beds | section 4.1 |
| sets | sum of the members |

Within a family the price rises with width; satin and peluş sit above ranforce and müslin.

## 7. Step split with acceptance
| Step | Content | Size | Acceptance |
|---|---|---|---|
| 0 | Architect review of this spec (+ CV2-22 coordination decision §2.2); 66-A answers E1–E8 | S | written review; E2/E3 decided |
| 1 | **Bed audit** (no writes): every live/seed `yatak`/`ranza` product classified dressed / bare mattress / frame-only / not-a-bed from thumbnails + GLB top-profile (height-map tool), plus the seat-plane error vs 0.45·H and the out-of-band (H > 1.3) list; orientation convention check | S | table in `CV2-24-bed-audit.md`; owner sees the not-a-bed list (e.g. `B07H8PWFFS`) |
| 2 | 66-B: tree rows folded into CV2-22 (or the fallback file), roles/leaves overlay rows, `textiles.throw` → `battaniye`, soft-host v2 frozen file + generator + migration + seed merge + tests | M | CV2-22 §8 S1–S6 green; v1 files byte-identical; v2 guard: admin-edited `yatak` rule kept with NOTICE; second deploy no-op; scratch-DB seed equals the post-migration state; scene-engine test: a `yorgan-nevresim` guest is accepted on `yatak` and `cocuk-karyolasi` and refused on `ranza` |
| 3 | B1 `gen_bed.py` + params + tests + prototype renders → owner look approval | M | pytest determinism, bounds, seat-fraction ≤ 1 cm, budgets; owner OK on the page |
| 4 | B2 `gen_bedding.py` + params + tests + prototypes + fit matrix → owner approval | M | pytest determinism, footprint ≤ mattress + 3 cm, drape visibility, no glass names, budgets; owner OK |
| 5 | Import path B `object` kind: registry b1/b2, descriptors, gate (rest-plane only if E2), overlays, pins null; worker scratch DB plan/apply/rollback | M | catalog-manifest/worker tests as in g3a; g1a/g1b/g2a/g3a pins unchanged |
| 6 | Server double run + Mac freeze + pins for B1, then B2 | S | 0 sha differences; verify `--freeze` admissible, 0 blockers |
| 7 | B3 bundle data + bundle step + `addBundle` fixture test | S | six sets place all-or-nothing on a test room; price = sum enforced; rollback leaves members |
| 8 | Live (each an owner go): 66-B release, then B1, B2, B3 per runbook | — | canaries ACTIVE after glance; leaves become visible at ≥ 2 cards |

Order: 0 → (1 ∥ 2 ∥ 3) → 4 (needs 3's bed builder) → 5 → 6 → 7 → 8. Reviewers:
- architect: spec, step 2 generator, step 5 path;
- code: all steps;
- API/security: step 2 (migrations) and step 7;
- web/editor: the step 4 fit matrix with 66-A.

## 8. M9 / detector
- No new detector classes are proposed. The detector already has `bed` and `cushion`; soft bedding on a bed is low-value and hard to label, and the 100-class
  plan (DETECTOR-CLASSES-03) has none.
- Mapping changes: `textiles.throw` → `battaniye` (through CV2-22 §6). `textiles.cushion` stays → `kirlent`.
- Note for M9 (renoda-m9-23), sent when the categories land on a branch:
  - a matched `bed` should prefer **undressed** beds, then offer a SET;
  - bedding is never auto-placed from a scan (owner rule: suggestions need approval).

## 9. Out of scope
- The editor UI and engine changes (66-A).
- Stretch duvets (`ITEM_PARAMS`).
- Crib and bunk-bed bedding.
- Sheets (çarşaf) as separate products.
- Duvet inserts without a cover.
- Bundle quantities.
- Re-categorising ABO decorative pillows.
- Changes to dressed ABO beds.

## 10. Owner questions (Turkish, with recommendations): ANSWERED 2026-11-10, see §0a (S1 düz liste; S2/Q2 altı ölçü; Q3 evet; Q4 sıkıştırılmış görünüm; Q5 fiyatlar sonra)
- **S1 — Kategori yeri.** Dört yeni kategori "Tekstil ve Dekor" altında, Kırlent'in yanında düz liste olsun (öneri). Alternatif: aynı kökte tek bir
  "Yatak Tekstili" grubu, dördü onun altında; mobilde tek çip olur ama alt kategoriler oradan seçilemez.
- **S2 — Kaç çıplak yatak.** Öneri: 4 stil (bazalı kapitone, ahşap, metal, döşemeli) × 8 renk ailesi × 6 ölçü (90×190, 100×200, 120×200, 140×190,
  160×200, 180×200) = 48 ürün. Daha az istenirse yalnızca 90×190, 160×200 ve 180×200 (24 ürün).
- **Q2 — Nevresim ürünü ve ölçüler.** Ürün "yorgan + nevresim" olarak tek parça satılsın; fiyata ikisi de dahil (öneri). Ölçü her yatak genişliği için ayrı
  ürün olsun (90…180; görüntü her yatakta oturur; 48 nevresim ürünü), ya da piyasa ölçüsü (tek/çift/king; daha az ürün ama geniş yatakta dar görünür).
  Öneri: yatak genişliğine göre.
- **Q3 — Battaniye kanepede de olsun mu?** Öneri: evet. Şal/battaniye kanepe, koltuk ve berjere de konabilsin; çocuk karyolası da yatak gibi nevresim alsın.
- **Q4 — Sarkma (drape).** İlk sürüm "yatağa sıkıştırılmış" görünümle çıksın (motor değişikliği gerekmez). Kenardan sarkan görünüm editör ekibinin onayıyla
  ikinci tur (öneri).
- **Q5 — Fiyatlar.** Bölüm 6'daki bantlar uygun mu? Kesin fiyatları siz verin; setler parçaların toplamı.
