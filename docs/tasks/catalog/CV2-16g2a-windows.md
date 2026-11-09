# CV2-16g2a: generated PVC windows and balcony doors

Status: rev 2 (orchestrator, 2026-11-08). Architect review (REVISE FIRST) is applied in §8, which overrides §2–§5 where they conflict.
Parents: CV2-16g (§3 windows, §10), CV2-16g1a-door-import (rev 2), CV2-16g3a-curtains (rev 2: the set registry lands there), CV2-16r-realism-brief (§Doors type 9, PVC).
Owner (2026-11-08): "perdeyle başla, pencere spec'ini de paralel yaz".

## 1. Facts this spec relies on (research 2026-11-08, `feat/cv2-16g1a-import`)

- **Gate** (`packages/catalog-manifest/src/opening.ts`).
  - Operations allowed on a WINDOW: FIXED, SINGLE_LEAF, DOUBLE_LEAF, TILT_TURN, SLIDING.
  - Doors refuse FIXED and TILT_TURN (`opening_operation_invalid`, :126).
  - A window needs `sillHeight` in (0, 1.5] (`opening_sill_missing`, `opening_sill_invalid`, :95, :166-175). There is no DB CHECK on the window sill.
  - z extents are [-0.205, +0.175] around the wall centre, with total depth ≤ 0.375 (:27-37, :139-150).
  - Size: outer − nominal ∈ [-0.005, 0.20] per axis (:132-137).
  - Glass: material name prefix `Glass`, case-sensitive, and it must agree with web `isGlassName` (:49-93). Other glass codes: `opening_glass_missing`, `opening_glass_unexpected`, `opening_mobile_glass_mismatch`.
  - `slide_depth`/`stack_hint` are SLIDING-only.
- **Editor and engine.**
  - `DEFAULT_WINDOW_SIZE` = 1.2 × 1.2, sill 0.9 (`apps/web/src/editor/openings.ts:31`).
  - `effectiveFit` resizes the hole to the product's outer size and takes `spec.sillHeight` (`packages/scene-engine/src/openingProducts.ts:118-174`). Windows never swing and are never mirrored (`openingProductPose`, door-only).
  - **The engine draws its sill ledge only for procedural windows** (`OpeningMesh.tsx:207`). A fitted product draws just its GLB, so **the PVC model brings its own inner denizlik**.
  - Collision still adds the engine ledge (inward reach 0.12) for sills ≥ 0.03 (`geometry.ts:~315`).
  - Daylight: a WINDOW always admits daylight. `glassShare` applies only to fitted doors. A curtain multiplies the fill by 0.35. The window GLB casts no shadow; the shadow comes from a procedural frame ring 0.06 × 0.06 (`openingCasters.ts`).
- **Balcony door.** `kind: door` in `kapi`, sill 0, glazed. It is mirrored at render like any door. The rotation is a hinged swing. **There is no sliding render** (`openingProductPose` rotates every open door), and the editor creates no curtain rail for doors.
- **Curtain rails.** A rail is the window's outer width + 0.30, raised to at least the head (`curtainRails.ts:17-25`, `:124-142`).
  - 1.2 window → ~1.5 rail (fits a 1.4 curtain).
  - 1.5 window → ~1.8 rail (1.4).
  - 1.8 window → ~2.1 rail (2.0).
  - 2.8 curtains need a window of 2.5 or wider (none in G2a).
- **Generator.** `gen_opening.py` is door-specific: `GEOMETRIES`, leaf widths {0.76, 0.86, 0.96}, kasa band, a hard-wired `GlassFrosted`. Reusable parts:
  - `slab`, `C.box`/`prism_xz`;
  - `frame()` as a template;
  - the glass-pane + bead pattern;
  - factor materials, `merge_by_material`, the export/patch/receipt/render pipeline.
- **Import.** The opening delta is hard-wired to the 15 g1a doors (`fixture-policy.ts:105-190`, `opening-g1a*.ts`, pins). G3a introduces the set registry (`OPENING_SETS`). **G2a is a third registered set, `g2a`, built on top of G3a's registry.**
- **Prices.** In `seed-import-defaults-openings.json` (pinned under g1a): pencere band 3,000–9,000, kapi 4,000–12,000, rounding 50.

## 2. Products

PVC, 70 mm 5-chamber profile, white EPDM-look grey gaskets, double glazing 4+16+4. Three colours per type: **beyaz**, **antrasit** (foil, both faces) and **altın meşe** (foil, both faces). Size = PVC frame size, which is the sold size and the nominal.

| Type | Category / operation | Sizes (w × h cm) | Look |
|---|---|---|---|
| Sabit pencere | `pencere` / FIXED | 60×120, 90×120, 120×120 | frame + glazing bead, no sash |
| Tek kanat vasistas | `pencere` / TILT_TURN | 60×120, 90×120, 90×140 | frame + sash; handle on the right, hinges left (seen from the room) |
| Çift kanat | `pencere` / DOUBLE_LEAF | 120×120, 150×140, 180×140 | mullion-free double sash (left turn, right tilt-turn), handle on the right sash |
| Balkon kapısı | `kapi` / SINGLE_LEAF | 80×220, 90×220 | PVC sash with a bottom panel (lower ~40 cm opaque) and glass above; tilt-turn handle; threshold profile |

- Families: one SIZE family per type × colour, 12 families in total. The count is **33 products**: 27 windows + 6 balcony doors.
- Windows are not mirrored. They ship in one hand. A left-handed vasistas is a later item, since windows have no swing toggle.
- Balcony doors use the door mirror like g1a, so either hand comes from the toolbar.
- The sliding balcony door (sürme) is **out of scope**: there is no sliding render. It joins the ClickUp item [Editörde sürgülü ve farklı açılan kapılar](https://app.clickup.com/t/z8tj1hwdwz).

### Prices (TRY, PIECE, multiples of 50)

Beyaz is the base. Antrasit is +15% and altın meşe +20%, both rounded to 50.

| Product | Beyaz | Antrasit | Altın meşe |
|---|---|---|---|
| Sabit 60×120 | 3,000 | 3,450 | 3,600 |
| Sabit 90×120 | 3,600 | 4,150 | 4,300 |
| Sabit 120×120 | 4,300 | 4,950 | 5,150 |
| Vasistas 60×120 | 4,200 | 4,850 | 5,050 |
| Vasistas 90×120 | 5,000 | 5,750 | 6,000 |
| Vasistas 90×140 | 5,500 | 6,300 | 6,600 |
| Çift kanat 120×120 | 6,500 | 7,450 | 7,800 |
| Çift kanat 150×140 | 7,800 | 8,950 | 9,350 |
| Çift kanat 180×140 | 8,800 | 10,100 | 10,550 |
| Balkon kapısı 80×220 | 9,000 | 10,350 | 10,800 |
| Balkon kapısı 90×220 | 9,800 | 11,250 | 11,750 |

- Three window prices exceed the current pencere band of 9,000: çift kanat 150×140 meşe, and 180×140 antrasit and meşe.
- **Each registered set gets its own defaults file**, `seed-import-defaults-openings-g2a.json`, with pencere 3,000–12,000 and kapi 4,000–12,000. The g1a defaults file and its pin stay byte-identical.
- The band follows the market research of about 6,000–9,000 TRY/m² supplied. A 180×140 window is 2.5 m², which puts it at about 15,000–22,000 TRY, so the prices here are deliberately on the low side.

## 3. Generator: `gen_opening.py` gains `kind: window` and `kind: balcony`

- **Coordinates.** As g1a: glTF Y up, +Z toward the room, origin opening-bottom-centre, **z = 0 at the wall centre** (engine wall 0.10).
  - The z placement in RoomShell is being verified and fixed against this convention before PR #90 merges. G2a uses the corrected placement.
- **Depth layout.**
  - PVC frame 70 mm deep, centred on the wall centre: z ∈ [-0.035, +0.035].
  - Inner denizlik (white marble look, `Sill`): from the frame's inner face to the room face of the wall + 3 cm overhang, so z up to ≈ +0.08. It is 2 cm thick, with its top level with the frame bottom.
  - Outer denizlik: an aluminium-look drip to z ≈ -0.08, 1 cm thick.
  - Inward reach therefore stays well inside +0.175, and outward stays inside -0.205.
- **Height.**
  - The denizlik occupies y ∈ [0, 0.02], so min y = 0 (the origin rule). The frame starts at y = 0.02.
  - Nominal height is the frame height (e.g. 1.20).
  - Outer height is the frame height + 0.02.
  - Outer width is the frame width + 2 × 0.03 denizlik overhang.
  - So outer − nominal = 0.06 in width and 0.02 in height, both inside 0.20.
  - Balcony door: no inner denizlik, a 2 cm threshold profile, min y = 0.
- **Spec values.**
  - Window `sill_height` = 0.90, except vasistas 60×120: also 0.90 (bathroom placement is the user's choice).
  - Balcony door sill 0.
- **Profile detail.**
  - Visible frame face 6 cm, sash face 7.5 cm.
  - Sash step 1 cm proud of the frame.
  - Rounded edges, radius 2 mm.
  - Grey EPDM gasket lines (`Gasket`) on frame and sash.
  - Glazing bead (`Bead`) inside the sash.
  - Drainage slot caps on the outer bottom frame.
  - Tilt-turn handle (`Handle`, white for beyaz, silver for antrasit and meşe) at sash mid-height.
  - Hinges (`Hinge`) visible on the hinge side.
- **Glazing.**
  - Two 4 mm panes named `Glass`: clear, transmission 1, roughness 0.02, ior 1.5, with a slight green tint at the edge allowed through the volume attenuation colour.
  - A 16 mm grey `Spacer` frame between them.
  - No frosted glass in G2a.
  - Only the panes carry `Glass*`. Every other name (`Frame`, `Sash`, `Bead`, `Spacer`, `Gasket`, `Sill`, `Handle`, `Hinge`, `Panel`) is checked against web `isGlassName`.
- **Foil colours.**
  - Antrasit: matte (roughness 0.55) with a fine wood-embossed normal.
  - Altın meşe: baked wood grain along each profile member (reuse the g1a oak bake with a golden palette).
  - Beyaz: satin factor material.
- **Budgets.** Window ≤ 15k triangles, balcony door ≤ 20k. Textures 2048/1024, file ≤ 5 MB, renders 1024 px.
- **Renders.**
  - Room scene: the window in a 2.6 m wall with daylight from outside; the inner denizlik is visible.
  - Studio: front and three-quarter views.
- **Tests.**
  - `test_gen_16g.py`, extended:
    - per-kind params validation;
    - determinism on a textured meşe window;
    - bounds, z layout and origin;
    - denizlik inward reach < 0.175;
    - two Glass panes plus a Spacer;
    - name agreement;
    - budgets for all 33.
  - Pinned-image double run on ai-server, as for g1a.

## 4. Import (set `g2a`, on the G3a registry)

- `OPENING_SETS.g2a = { kind: 'opening', categories: ['pencere', 'kapi'], ... }`. Rows come from receipts, as in g1a.
  - `kind` window → `pencere`, balcony → `kapi`. The `door` mapping already exists.
  - Operation per type (§2).
  - `glazed` true for all.
  - `sillHeight` from params.
- The fixture expectation types widen to every `OpeningOperation` that is valid for the kind. The gate stays as is.
- Families: 12 SIZE families. Shared key `sha256("g2a:" + type + ":" + colour)[:32]`. Members are ordered by area.
- `product_opening_specs`: WINDOW / FIXED / TILT_TURN / DOUBLE_LEAF with `sill_height` 0.90, and DOOR / SINGLE_LEAF with sill 0. `clear_width`/`clear_height` = nominal.
- Canary: `pencere-vasistas-beyaz-90x120`.
- Set-specific defaults file (§2), with the strictly-increasing price rule generalised per family, ordered by area.
- Names (Turkish), for example:
  - `PVC Pencere, Tek Kanat Vasistas, Beyaz — 90 × 120 cm`
  - `PVC Balkon Kapısı, Altın Meşe — 90 × 220 cm`
- Description: profile, glazing (4+16+4 ısıcam), açılım, "iç denizlik dahil", and for windows "açılım yönü sabittir (menteşe solda)".

## 5. Engine checks (no change expected)

- A fitted window keeps the engine's sun-shadow frame ring and its collision ledge. Confirm that the GLB denizlik and the engine collision ledge do not produce a double `OPENING_*` warning.
- Curtain auto-rail over a fitted 1.2/1.5/1.8 window gives 1.5/1.8/2.1 m rails, which fit the G3a 1.4/2.0 pairs. Scene-engine test.
- A balcony door's daylight goes through the door `glassShare` path (floor 0.15). Confirm it reads as a glazed door.

## 6. Questions for the architect

1. Should the set registry carry per-set defaults files (§2), or one file with per-set sections? The g1a pins must not move.
2. Denizlik in the GLB plus the engine's collision ledge (inward 0.12): conflict or double counting?
3. Balcony door as `kapi`/SINGLE_LEAF with a tilt-turn handle: any validation or picker issue (door picker vs window picker)?
4. Is nominal = PVC frame size, with outer = frame + denizlik overhang, consistent with `effectiveFit` (the hole becomes the outer size, so the denizlik overhang widens the hole by 6 cm)? Should outer exclude the denizlik overhang instead?
5. Mobile WebView cost of two transmissive panes per window, with many windows in a home. Should the mobile derivative fall back to alpha?

## 7. Out of scope

- Sliding windows and balcony doors (ClickUp).
- Roof windows.
- Window hand variants.
- Frosted or patterned glass.
- Shutters and panjur.
- Steel entrance door (G1 rest).

## 8. Rev 2: architect review applied (overrides §2–§5)

1. **No sideways denizlik overhang.**
   - `effectiveFit` cuts the wall hole to the product's outer size (`openingProducts.ts:118-174`). A wider denizlik would therefore leave a see-through gap beside the frame.
   - Outer width = frame width = nominal. Outer height = frame height + 0.02. The denizlik projects only in z: inner to ≈ +0.08, outer drip to ≈ −0.08.
   - So outer − nominal = 0 in width and 0.02 in height.
   - Curtain rails over fitted 1.2/1.5/1.8 windows become exactly 1.50/1.80/2.10 m. Scene-engine test: rail lengths, and `openingCollisionVolumes` for sill 0.9 returns exactly [frame, sill].
   - The fitted shadow ring (`RoomShell.tsx:399-417`) then matches the PVC frame.
2. **Collision ledge.**
   - The engine's ledge (inward 0.12, 3 cm under the sill) stays. The GLB is not a collision source, so nothing is counted twice.
   - The ledge reaches about 9 cm beyond the visible denizlik. This is accepted and noted in the validation doc; the engine is not changed in G2a.
3. **Per-set defaults files.**
   - The registry entry gets `defaultsFile` and `defaultsSha256`. G2a uses `seed-import-defaults-openings-g2a.json`.
   - The price check is generalised per family: strictly increasing by area.
   - The g1a loader path and pin (`opening-delta.ts:87`, `b393b601…`) do not move, and the g1a byte-identity test stays.
4. **Sill on pick.**
   - `effectiveFit` applies `spec.sillHeight` (0.90) to a window.
   - The picker's sill-change note currently shows only for doors (`OpeningProductPicker.tsx:162`). G2a extends it to windows, so the user sees "denizlik yüksekliği 90 cm olacak" before picking.
   - Web test for the note.
5. **Balcony door.**
   - Names and descriptions do not promise tilt-turn, because the render is a hinged swing. The description reads "Kilitli kol; editörde kanat olarak açılır."
   - Known gap: the editor creates no curtain rail for doors, so a balcony door cannot get a curtain yet. This is added to the ClickUp item [Editörde sürgülü ve farklı açılan kapılar](https://app.clickup.com/t/z8tj1hwdwz) as a note.
6. **Mobile glass.**
   - The mobile derivative merges the two panes into one `Glass` primitive and drops `Spacer`, so there is one transmissive material per window.
   - The glass names stay a subset, so `opening_mobile_glass_mismatch` still passes.
   - This is a derivation rule plus a worker test.
7. **Scope.** All 33 products stay in one set (`g2a`), because the owner asked for variety. The generator cost is the same.
8. **Prices.** The §2 table is the owner-facing proposal, and it is shown on the render sheet for approval with the "low for large sizes" note.
9. **Gate fixture.** A 70 mm frame with denizlik at z ∈ [−0.08, +0.08] passes the inward and outward limits. Gate test.

## 9. Owner decision 2026-11-09: a picked window keeps the opening's sill (overrides §8.4)

Owner: "Bence mevcut yükseklik korunsun."

- `effectiveFit` (`packages/scene-engine/src/openingProducts.ts`) uses the opening's current `sillHeight` for a WINDOW opening and ignores `spec.sillHeight`. Doors keep today's rule: the spec sill, 0 for doors.
- If the kept sill plus the product's outer height no longer fits under the ceiling, the existing `validateOpeningResize` result applies (`blocked: TOO_TALL`). The sill is never lowered silently.
- The product's `sill_height` (0.90) stays in `product_opening_specs`, because the gate requires it for windows. It is the recommended sill, and it is not applied on pick.
- The window branch of the §8.4 picker note goes, because a window pick no longer changes the sill. The door note is unchanged.
- Tests:
  - a window pick on an opening at sill 1.5 keeps 1.5;
  - the default 1.2 × 1.2 opening at sill 0.9 picking a 1.5 × 1.42 window keeps 0.9;
  - a pick that is too tall with the kept sill gives `TOO_TALL`;
  - the door rule is unchanged.
