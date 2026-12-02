# CV2-16g: realistic doors, windows, curtains and blinds from our own Blender generator

Status: rev 2 (orchestrator, 2026-11-08). The architect review (REVISE FIRST, 12 changes) is applied in §10, which overrides the earlier sections wherever they conflict.
Parents: CV2-16d0 (openings rebase, `CV2-16d0-openings-rebase.md` §4.2–4.4), CV2-16e0 (params/stretch), CV2-04g (gen_light pattern).
Reference: `CV2-16r-realism-brief.md` (Turkish market dimensions, construction, realism checklists).
Prototype: scratchpad `realism-proto/` (door_proto.py, curtain_proto.py, common.py). Owner review page: https://claude.ai/artifact/4i4QwDuAooyQCdLJbnm9dq.

## 1. Owner decisions (2026-11-08)

- CC/stock door models (Quaternius, Kenney, Sketchfab) are rejected because they look like game assets.
- Realism is the priority. Products are generic, modelled on what Turkish door and curtain sellers sell. No brand designs or logos.
- The prototype direction is approved: "harika, gösterdiklerin çok iyi görünüyor".
- Doors, windows and curtains each need variety (colours and finishes) and type differences.
- Implementation runs on Sonnet sub-agents. The orchestrator writes this spec; architect and reviewers are Sonnet.

## 2. Scope and waves

Each wave is a hash-pinned generator run on ai-server with the pinned `renoda/blender:4.2.3` image. Each wave goes through:
1. owner visual approval on a render sheet;
2. freeze and pin;
3. PR;
4. live import via the CV2-16d1 runbook pattern (backup, rehearsal, R2, canary, ACTIVE).

| Wave | Content | Depends on |
|---|---|---|
| **G0** generator core | `gen_opening.py`, `gen_textile.py`, shared `gen_common.py`; params schema, validator, receipts, bake-to-GLB pipeline, render sheet. No products. | — |
| **G1** doors | 10 looks × leaf 76/86/96 × 202, hinged single leaf, colour family axis (see §3). Steel entrance door and barn sliding as separate looks. | G0, 16d0a/b/c (live) |
| **G2** windows + balcony doors | PVC: fixed, single sash, double sash, tilt-turn (`TILT_TURN`), balcony door (hinged and sliding). White / antrasit / altın meşe foil. Widths 0.6/0.9/1.2/1.5/1.8, heights 1.2/1.4 (balcony 2.2). | G0, 16d0 |
| **G3** curtains (fixed width) | Tül (düz, şantuk, keten-look) and fon (keten, kadife, blackout). Headings: büzgü, Fransız pile, wave, kruşe. Pile 1/2, 1/2.5, 1/3. Fixed widths 140/200/280/400 cm, floor length 250/260/270 cm. | G0. 16d3 for rail binding; ships as ordinary `perde` items first (16d0 §4.4) |
| **G4** blinds and rails | Stor, zebra, plise, 25 mm alu jaluzi, 50 mm wood jaluzi, Roman, dikey. Rustik 25 mm (siyah, meşe, beyaz, krom), U ray, tavan rayı, double rail. | G0. Stretch via 16e0 when `ITEM_PARAMS_ENABLED` goes on |
| **G5** stretch | Curtains, blinds and rails as stretchable products: end caps plus repeated middle slice, `product_param_specs` (16e0b live). | 16e0c/d, flag |

Glass partitions (`cam-bolme`) stay in 16d2 and reuse G2's profile code.

## 3. Look catalogue

The editorial top looks come from the realism brief. Leaf 40 mm, kasa band 14-17 (also 10-13 for 76 cm), pervaz 7.5 cm.

**Doors (G1)**

| # | Look | Finishes (COLOUR family axis) | Handle |
|---|---|---|---|
| 1 | Amerikan panel, 6 | beyaz saten | krom rozet |
| 2 | Amerikan panel, 4 | beyaz saten | krom rozet |
| 3 | Düz melamin | beyaz, meşe, ceviz, antrasit | saten rozet |
| 4 | Fugalı, 3 horizontal | beyaz, antrasit, beton gri | siyah rozet |
| 5 | Fugalı, vertical lines | beyaz, meşe | saten rozet |
| 6 | Lake shaker | beyaz, krem | pirinç / saten |
| 7 | Yarım camlı amerikan (buzlu) | beyaz | krom |
| 8 | Şerit camlı modern (buzlu or füme) | beyaz, meşe, antrasit | siyah |
| 9 | Barn sürgülü (siyah ray) | meşe, beyaz, antrasit | flat pull |
| 10 | Çelik giriş, 90×200 / 95×205, L/R | ahşap desen, antrasit, beyaz | pull + cylinder + spyhole |

Size is a SIZE family member (76/86/96). Colour is a COLOUR axis. Left/right handing is per product for steel doors only; interior doors hinge left, and the editor mirror covers handing (open question 4).

**Windows (G2):** fixed, single sash, double sash, tilt-turn, balcony hinged, balcony sliding. Each comes in beyaz, antrasit and altın meşe. The size set is above.

**Curtains (G3):** the top combos are the brief's §B6 items 1–4 and 7. Colours: ekru, krem, bej, açık gri, antrasit, taupe; velvet in gri, bordo, zümrüt. Tül + fon is sold as two products, not a set.

**Blinds and rails (G4):** see the brief, §B4–B5.

## 4. Generator contract (applies to all waves)

- **Files:** `tools/catalog-cv216/blender/gen_common.py`, `gen_opening.py`, `gen_textile.py`, `params-16g-<wave>.json`, `test_gen_16g.py`. CLI and receipts mirror `gen_light.py`:
  - `--params`, `--out`, `--image-digest`, `--check-params`;
  - one directory per assetId with `<id>.glb`, `studio.webp`, `room.webp`, `receipt.json`;
  - the receipt holds paramsSha256, scriptSha256, blender version and image digest.
- **Determinism:** fixed seeds per assetId (fold jitter, grain offset). The same params give the same bytes on the pinned image. Test: generate twice and compare sha.
- **Coordinates (glTF):**
  - Y up, +Z toward the room.
  - Opening products: origin at `opening-bottom-centre` with **z = 0 at the wall centre** (16d1 rev 2). Outward reach ≤ `OPENING_OUTER_REACH` (0.15). Inward reach within the gate (`max(OPENING_FRAME_DEPTH, WINDOW_SILL_INWARD_REACH)`); the window sill is trimmed to that.
  - Wall-hung textiles (rails, curtains, blinds): origin at the top-centre on the wall plane, per the existing `perde` / `kornis` role defaults in category-roles.json. Check those defaults first.
- **Declared dimensions:** measured from the generated bounds and written into the record. Never hand-typed. This fixes the 16d1 6 cm mismatch.
- **Glass:** a primitive whose material name starts with `Glass` (case-sensitive), using `KHR_materials_transmission`; frosted glass gets roughness 0.4 and `KHR_materials_volume` for thickness.
- **Fabric:**
  - Tül: alpha-blend plus transmission.
  - Fon: opaque with `KHR_materials_sheen` (kadife: high sheen roughness; keten: low).
  - Viewer support is checked in G0 (open question 2).
- **Materials:** every procedural shader is baked to tileable base colour, ORM and normal textures, at most 2048 px, within `ASSET_MAX_TEXTURE_PX` 2048 and `ASSET_MAX_FILE_BYTES` 5 MB. Wood grain is baked per finish with no visible tiling at 1 m.
- **Budgets:**

  | Product | Max triangles |
  |---|---|
  | Door | 30k |
  | Window | 20k |
  | Curtain panel | 40k |
  | Blind | 25k |
  | Rail | 5k |

  Worker limit is `ASSET_MAX_TRIANGLES` 50k. The worker builds the mobile GLB as today.
- **Realism checklist:** brief §C, plus the prototype's "still fake" items:
  - real wood grain with knots and cathedral figure;
  - frosted glass with thickness and edge glow;
  - a modelled lever profile with a rozet cap;
  - fon fold jitter of 15–20% plus gravity sag;
  - velvet nap via sheen;
  - glass pane and spacer bar in windows;
  - pervaz-to-wall shadow gap.
- **Render sheet:** for every asset, a studio image and a room image with a fixed HDRI-free light rig (as in the prototype). Also one contact sheet per wave for owner approval, published as an artifact.

## 5. Catalogue mapping

| Category | Product data |
|---|---|
| `kapi` | `product_opening_specs`: `opening_type` DOOR, `operation` SINGLE_LEAF / SLIDING. `clear_width` = leaf − 2×stop (measured). `clear_height`. `sill_height` 0. Sliding: `slide_depth` measured from the rail, `stack_hint`. |
| `pencere` | WINDOW, operation FIXED / SINGLE_LEAF / DOUBLE_LEAF / TILT_TURN. `sill_height` 0.90, which equals `DEFAULT_WINDOW_SIZE.sillHeight`. Balcony doors are kind `door` in `kapi` with sill 0. |
| `perde` | Ordinary item until 16d3. Fixed width. No opening spec. |
| `stor`, `kornis` | Ordinary items until G5. |

Additional rules:
- Vendor `renoda-studyo`, source `renoda-blender` (object path, as with 04g spots). Licence `CC0 1.0 (generated by Renoda, no third-party assets)`.
- Families: SIZE (76/86/96, window widths, curtain widths) and COLOUR. Picker scope follows `familyPickerScopeOf`, so the size picker shows in the editor only where the family axis is SIZE-only.
- Prices are set by the orchestrator from the market bands in the brief and in the research page (https://claude.ai/artifact/BMKJ8UvzynziAHsAd4Rfk2), in multiples of 50 TRY:

  | Product | Band (TRY) |
  |---|---|
  | Melamin door | 3,600–5,500 |
  | Amerikan panel | 4,500–7,000 |
  | Lake | 8,000–11,000 |
  | Camlı | +1,000–2,000 |
  | Barn | 9,000–14,000 |
  | Steel | 30,000–60,000 |
  | PVC window | by m², about 6,000–9,000/m² supplied |
  | Tül | 250–1,850 per panel |
  | Fon | 900–2,500 |
  | Stor | 190–1,600 |
  | Zebra | m² 650–900 |
  | Rustik | 800–1,300 |

  The full table goes in each wave's params file and is shown on the render sheet for the owner.

## 6. Relation to CV2-16d1 (the 8 legacy fixture products)

16d1 rev 2 fixes the 8 existing products (re-origin windows, trim sill, measure dimensions) and ships them ACTIVE. G1/G2 then add the realistic range. The 8 stay unless the owner wants them retired, in which case they are deactivated once G1/G2 are live. **This depends on an open owner decision**: ship the 8 now, or skip straight to G1.

## 7. Tests

- Python (`test_gen_16g.py`, runs in the pinned image in CI, as with test_gen_light):
  - params validation;
  - determinism (sha equality);
  - bounds vs declared;
  - origin rule;
  - z extents;
  - glass material naming;
  - triangle and texture budgets;
  - glTF extensions present (transmission, sheen, volume);
  - no external texture references.
- Worker:
  - the existing GLB inspect accepts the extensions;
  - the mobile derivation keeps transmission (or falls back to alpha).
- Importer:
  - freeze/verify on the object path with a new set name per wave (`g1`, `g2`, …);
  - the opening-spec writer fills the 16d0a columns from the record.
- Web: viewer smoke test that a frosted door, tül and velvet render without console errors on desktop and mobile WebView (Playwright, isolated stack 3101/5274).

## 8. Open questions

1. Curtains as single panels or as pairs? Recommendation: a pair is one product, matching how Turkish shops sell "2 kanat".
2. Sheen and transmission in the mobile WebView: check cost in G0. Fallback is roughness-only and alpha.
3. Steel entrance door placement: does the editor have an "entrance" notion, or is it just a `kapi` with a deeper kasa?
4. Handing: interior doors are mirrored in the editor (check the 16d0b engine) versus separate L/R products for steel doors.
5. Window `TILT_TURN`: ship in G2 or later? The 16d0 plan recommended FIXED/SINGLE_LEAF first.

## 9. Delivery

- G0 is one PR, with code, tests and no products.
- Each wave (G1–G4) is one PR plus its live import.
- Each step is reviewed by an architect, a code reviewer and a web reviewer (for viewer changes), all Sonnet.
- Push, merge and deploy happen only with the owner's go.

## 10. Rev 2: architect review applied (overrides §2–§8 where they conflict)

1. **Import path.**
   - Doors and windows (G1/G2) use **path B**: the CV2-16d1 `renoda-fixture` opening loader. It already has the `opening` block, the gate, the `opening-bottom-centre` origin rule and the spec writer. Provenance is `renoda-fixture`, licence `CC0 1.0 (generated by Renoda, no third-party assets)`, vendor `renoda-studyo`, which already admits source `renoda-fixture`.
   - The 16d1 loader and price overlay are therefore a **prerequisite of G1** and are built first, whatever the owner decides about the 8 legacy products. That decision only controls whether those 8 records are imported and made ACTIVE.
   - Textiles (G3/G4) use **path A** later: extend the object path for `opening`-role categories (per-category origin rule, fixtureType exemption, PIECE pricing). This is specified in a separate G3 spec.
2. **Origins.**
   - Origin rules are keyed by category.
   - Doors and windows: `opening-bottom-centre` with z=0 at the wall centre.
   - Curtains (`perde`): bottom-centre in x, with **the rod line at z=0** (CURTAIN_RAIL_STANDOFF 0.22 from the wall is applied by the engine; folds extend about +0.10 at most). This is `back-bottom` per category-roles, not top-centre.
   - Stor: origin and binding wait for 16d3.
3. **Gate window.**
   - z ∈ [-0.205, +0.175] absolute, total depth ≤ 0.38, the same for doors and windows.
   - G0 dry-runs the gate on the measured prototype numbers before any wave.
   - The kasa band is the wall-thickness range. The engine wall is 0.10, so G1 generates the **10-13** band (14-17 is dropped from G1).
4. **Frame and nominal.**
   - `nominal` is the clear opening. Names, size labels (76/86/96 means leaf width → nominal is derived from it and stated) and `clear_width` all come from `nominal`.
   - `outer − nominal ≤ OPENING_MAX_FRAME_M (0.20)`: pervaz plus kasa of 2×(7.5 cm + kasa) exceeds this. G0 measures it and either narrows the pervaz to 6 cm (the market range is 6–8 cm) or raises the constant in a reviewed change.
   - Barn sliding gets a reviewed sliding exception (rail width ≈ 2× nominal), with `slide_depth` defined as the panel-plus-rail depth in front of the wall plane (≤ 0.30, and inside +0.175 total).
   - The barn door moves to G1b if the exception is not ready.
5. **Glass naming.**
   - Only real glass panes carry `Glass*` materials. Spacers are `Spacer`, beads are `Bead`, frames `Frame`.
   - A test asserts that the gate prefix rule and web `isGlassName` agree on every material name in a set.
   - **Tül uses alpha only**, through a texture alpha with no opacity factor below 0.9 and **no transmission**, so the web does not count it as glass (no `glassShare`, shadows kept).
   - The worker allow-list already has transmission, volume, sheen and webp. No allow-list change, only a regression test.
6. **Textures.**
   - Bake straight onto product UVs; no tileable bake.
   - Base colour: Diffuse Color pass, samples 1, view transform Standard.
   - Roughness and metal: emit-pass trick.
   - Normal map: built in numpy from a baked height map.
   - Encoding: WebP or JPEG base colour at 2048, ORM and normal at 1024, with pinned quality (EXT_texture_webp).
   - Determinism: `PYTHONHASHSEED=0`, Cycles CPU, fixed seed and threads, no denoise or adaptive sampling.
   - Test: a double-run sha comparison on a **textured** GLB.
   - Velvet: sheen plus a baked nap texture; no view-dependent nodes are baked.
   - Fallback if the Blender 4.2.3 exporter output is incomplete: a pinned gltf-transform patch step in the same image.
7. **Mobile.**
   - G0 runs real door and curtain GLBs through derive-mobile (25k triangles, 1024 px), checks `mobile_bounds_mismatch` and `mobile_derivation_mismatch`, and measures the transmission cost in the mobile WebView.
   - Budgets are tightened to fit without heavy simplification: door ≤ 20k, curtain pair ≤ 25k.
8. **Handing.** RoomShell rotates the whole GLB about the hinge jamb and does not mirror. G1 ships **separate L and R products** for hinged looks, as a HANDING family axis, or as a size×colour family per hand if a family axis is not allowed. G0 checks this in product-families. Steel doors: L/R likewise.
9. **Picker scope.** G1 adds `kapi`, `pencere` and `perde` to `EDITOR_ONLY_FAMILY_CATEGORIES`, with API, web and mobile tests, so cards show no size picker outside the editor. This is consistent with the spot decision.
10. **Prices.**
    - PIECE prices only, per size, for windows as well.
    - The `kapi`/`pencere` price overlay comes from 16d1 and is extended per wave.
    - "By m²" in §5 is replaced by per-size piece prices computed from the m² band.
11. **Order.**
    1. 16d1 loader and overlay (code).
    2. G0 core and gate dry-run.
    3. G1 doors.
    4. G2 windows.
    5. G3 curtains (path A).
    6. G4 stor and rails **behind 16d3 + 16x**: sold rails need `curtainRails[].productId` behind a capability key, and stor needs a binding.
    7. G5 behind the 16e0 flag.
12. **Open questions resolved.**
    - Q1: a curtain pair is one product, and its outer width is checked against `railAt`'s 0.3 m margin.
    - Q2: measured in G0.
    - Q3: the steel door is a plain `kapi`, with its outward pervaz ≤ 0.15.
    - Q4: separate L and R products.
    - Q5: TILT_TURN ships in G2. No schema change: `OpeningOperation` already has it, and doors refuse it.
    - The 8 legacy products remain an owner decision; they do not block the code.
