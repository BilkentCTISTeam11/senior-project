# M9-8 Scanned surface colours in the editor (plan package N3)

Status: draft rev 1 (2026-11-21), architect review pending. Plan: `M9-NEXT-plan-2026-11-21.md` N3. Owner question 2 in
`M9-SAHIP-NOTLARI.md` sets the default (auto vs suggestion card).

**Summary.** The phone already samples a floor, a ceiling and a per-wall colour. The API stores them as `room.surfaceColors`,
and nothing in the editor reads them. This spec adds a pure scene-engine helper that corrects those samples and classifies
them. A web mapper turns the result into `MaterialRef`s for a fresh scanned design, in the existing new-room-defaults
commit, with one undo and a "Tarama renkleri" chip in the finish sheet.

**The spike (section 9) changes the expected outcome.** The stored samples are about 25–35 L* darker than the walls really
are, and they carry a green-yellow cast. Corrected for exposure, every wall and ceiling in the 7 stored scans (6 on the owner's test account, 1 on his own) is a
near-neutral white. Every floor comes out as a grey-beige that matches no real floor (parquet reads as "concrete"). Under
this spec's rules, N3 therefore makes **no visible change on the owner's flat**. It only changes surfaces whose colour is
clearly not white (coloured paint, accent walls). The floor is excluded in v1. Section 12 lists what would actually move
"Bu benim odam mı?".

## 1. Verified facts (code, 2026-11-21, branch `feature/m9-2-home-detector` 758cc666)

| Fact | Where |
|---|---|
| The phone samples per raw wall, floor and ceiling. A value exists only with ≥ 24 accepted samples over ≥ 3 frames. The 15 % brightest and 15 % darkest are dropped and the mean is taken in linear RGB. Luma is gated to 16–245 and the view angle to ≤ 70°. There is no white balance or exposure compensation: the colour is the camera's auto-exposed and auto-white-balanced YCbCr frame. | `apps/mobile/modules/capabilities/ios/RoomColorMath.swift` (`RoomColorAccumulator.hex`, `roomColorReadPatch`) |
| **Sample counts are not persisted.** `RoomColorValue` holds `accepted`/`frames`, but `applyRoomColors` writes the hex only. `capture_report` holds only `items, version, checkedAt, rulesVersion`. | `RoomColorMath.swift:262-280`, DB spike |
| Raw walls map to simplified polygon edges by projected overlap (≤ 10° direction, ≤ 0.3 m offset). An edge with a conflicting second wall (overlap ≥ 25 % of the edge, ΔE76 > 10) gets no colour. | `apps/mobile/src/capture/colors.ts` `wallEdgeColors`; `normalizeCapture.ts:732-736` |
| The user can turn colours off before saving (`saveColors`, the "Renkleri kaydet" switch). Home capture always sends `saveColors: false`. | `RoomColorsCard.tsx`, `flow.ts:122`, `homeUploader.ts:706` |
| Schema: `SurfaceColorsSchema {floor?, ceiling?, walls?: {wallIndex, colorHex}[] ≤ 40}`. `superRefine`: wall indices are unique and `< floorPolygon.length`. | `packages/scene-schema/src/index.ts:174-178, 521, 536-543` |
| The API accepts colours only with CAPTURE consent ≥ v3. A `floorPolygon` PATCH **drops the wall colours** and keeps floor and ceiling, so stored wall indices always name the current polygon's edges. Withdrawing CAPTURE consent purges crops and generated models, not room colours. | `rooms.service.ts:347-349, 620-624`, `users/consents.service.ts:118-123, 180-194` (`purgeObjects` → `objectCrops.purgeUserBestEffort` only) |
| Scene defaults: `floor {key:'floor/oak-light'}`, `defaultWall {key:'wall/paint-white'}`, `walls: []`, and no `ceiling` (the editor draws `DEFAULT_CEILING_KEY = 'ceiling/paint-warm-white'`). `defaultWall` also paints interior walls and columns that have no `structureFinishes` entry. | `index.ts:1253-1258`; `apps/web/src/editor/materials.ts:466` |
| `MaterialRef.colorHex` (`material-color-v1`, LV-8 ADR-1) cannot be combined with `productId`/`variantId`. It renders as a flat colour with no texture, winning over the key and any product. While `MATERIAL_COLOR_ENABLED` is off, the API refuses a new or changed `colorHex` with 422 `FEATURE_DISABLED`. The web learns the flag from `features.materialColor`. | `index.ts:676-690`; `designs.service.ts:1070-1084`; `RoomShell.tsx:112`; `editor.store.ts:439` |
| **CV2-19 new-room defaults already own the first open.** On `?newRoom=1`, version 1, no items and source TEMPLATE / CONFIGURATOR / **CAPTURE**, `applyNewRoomDefaults` replaces the untouched built-ins with the default paint product and the default floor product in **one commit**, then adds doors. All 6 stored designs of the test account show `{key:'wall/paint-white', productId: c51ed28f…}` and `{key:'floor/oak-light', productId: cf98bd48…}` at version 2. | `newRoomDefaults.ts:40-55`, `usePlaceProduct.ts:108-160`, `editor.store.ts:6703-6724`, DB spike |
| Match AUTO apply: runs only when the editor is quiet and saved. It claims on the server, then makes its own commit and save, and has its own "Geri al". `isFreshDesign` ignores surfaces, so a surface change made earlier does not block AUTO. | `match/useMatchProposal.ts:33-97`, `match/matchPlan.ts:39-44`, `room-match.service.ts:107` |
| Colour maths already in scene-engine: `hexToLab`, `ciede2000`, `deltaE2000`, `nearestPaintProduct` (paint suggestion tiers EXACT ≤ 1 / CLOSE ≤ 5 / FAR ≤ 12). `nearestBuiltinKey(hex, target)` (CIEDE2000 over the built-in library) lives in **apps/web** `materials.ts:571`. | `packages/scene-engine/src/paintMatch.ts`; `materials.ts` |
| `desaturateCapturedColour` lerps 20 % toward sRGB mid-grey #808080. This darkens whites (#ffffff → #e6e6e6). | `apps/web/src/editor/three/capturedProxyModel.ts:33` |
| Nothing in `apps/web/src` or `packages/scene-engine/src` reads `surfaceColors`. The only references are a roomMerge test and the CV2-20 baseline e2e. The worker's `colour.ts` has Lab/ΔE only and no normalisation. | `git grep surfaceColors` |
| Scene wall finishes carry `wallIndex` and no wall id. `changedMaterialColor` keys walls by index. | `materialColor.ts:23-36` |

## 2. Data path

```
room.surfaceColors (raw sRGB hex, per polygon edge / floor / ceiling)
  └─ scene-engine  scanSurfaceColours(room, rules = SCAN_COLOUR_RULES)   (pure, no web imports)
       → ScanSurfaceResult { rulesVersion, gain, walls: {wallIndex, hex, lab, cls}[], dominantWall?, floor?, ceiling?, skipped: reason[] }
  └─ apps/web  scanSurfacePlan(result, scene, { materialColor })            (maps classes to MaterialRefs; uses nearestBuiltinKey)
       → ScanSurfacePlan { floor?: MaterialRef, defaultWall?: MaterialRef, walls: WallFinish[], ceiling?: MaterialRef, changes: number }
  └─ editor.store  applyNewRoomDefaults({ …, scan })                        (one commit; or applyScanColours for the chip)
```

The dependency direction is deliberate. The helper returns corrected colours and a class per surface; it never names a
library key. Keys, the library and the flag are web concerns. The worker (`tools/m9-replay`, N4) can reuse the same helper
to score colour coverage.

### 2.1 Validation inside the helper

- Skip the whole result (`skipped: ['geometry']`) when `room.walls` exists and `room.walls.length !== floorPolygon.length`.
  The schema refuses this; the helper re-checks because it is pure.
- Ignore an entry with a duplicate or out-of-range `wallIndex` (`skipped: ['wallIndex']`). The API guarantees uniqueness,
  but old rows and the merge path are not trusted.
- Wall ids. Scene finishes have no ids, and the room side already drops wall colours when the polygon changes. The plan
  is computed and applied against the **same** `room` the editor has loaded, so no id mapping is needed. If the editor's
  room has changed since load (a room save is in flight, `roomSavePending`), the step is skipped. A wall added by the
  design layer (`designZones` new wall) is not a polygon edge and gets nothing.
- Interior walls and columns (`structures`) are not sampled. They follow `defaultWall` (section 4.2).

## 3. Colour correction (rules v1, constants in `SCAN_COLOUR_RULES`, versioned)

The spike (section 9) shows that the raw values cannot be shown as they are. White walls read L* 53–80, which would paint
every room mid-grey. The correction runs in linear RGB, which is what the sampler averaged in.

1. **Exposure anchor.** Among the coloured walls, take those with raw C*ab < 10. If there are none, take all walls. The
   anchor is the one with the highest luminance Y.
   `gain = clamp(Y_target / Y_anchor, 1, GAIN_MAX)`, with `Y_target = 0.80` (L* ≈ 92) and `GAIN_MAX = 2.5`. The spike
   needs 1.41–2.25. The same gain applies to every surface of the room.
   This assumes the brightest near-neutral wall is a white or off-white paint, which holds for the typical Turkish flat
   and for every stored scan. In a room whose walls are all coloured, no wall passes C* < 10, the anchor is the brightest
   coloured wall, and the gain lifts it to L* 92. That would wash out a dark accent room, so `gain` is capped at 1.3 when
   the anchor itself has C* ≥ 10. With no wall colours at all, gain is 1 and floor and ceiling are classified raw (which
   in practice means skipped, section 3.4).
2. **White balance (partial, neutral anchor only).** Channel gains `k_c = (Y_anchor / anchor_c)^WB_STRENGTH`, with
   `WB_STRENGTH = 0.7`. This removes 70 % of the anchor's cast. The spike's cast is a hue of 90–115° (green-yellow) at
   C* 2–9. A full grey-world correction would also turn a real cream wall white; 0.7 is a compromise with no ground truth
   behind it (open question O3).
   **When the anchor is not neutral (raw C* ≥ 10, so every wall is coloured), white balance is skipped (`k_c = 1`).**
   Balancing against a coloured wall removes the room's own colour. Simulated with an all-sage room (#7d8a6e on every
   wall), balancing gives L62 C4.9 (`tinted`, a grey key); without it the room gives L62 C15.6 (`colour`). The camera's
   cast then stays in a coloured room. That is accepted until O3 gives a reference.
3. **Desaturate and clamp.** In CIELAB, `C* ×= 0.85` with L* and hue kept, then L* is clamped to [20, 95]. This is
   **not** `desaturateCapturedColour`: that one lerps toward #808080, which darkens a white wall by about 10 L*. It suits
   proxy boxes; it does not suit walls.
4. **Classes after correction, by chroma only:**
   - `white`: C* < 6.
   - `tinted`: 6 ≤ C* < 12 (off-white, cream, greige).
   - `colour`: C* ≥ 12.
   Lightness is deliberately not a criterion. A dim white room whose anchor reads raw L* ≈ 47 stays under L* 80 even at
   the 2.5 gain cap (simulated: L65–70, C0.8–3.1). An L* rule would make it `tinted` and paint it grey. A dark neutral
   paint (charcoal) is therefore not recognised in v1. Light cannot be separated from paint without a reference (O3).
   - `unreliable`: the floor and ceiling rules below.
5. **Floor rule (v1).** The floor is `unreliable` unless the corrected floor has C* ≥ 15 and a hue in 40–90° (wood) **and**
   the room has ≥ 2 coloured walls (so the gain is grounded). The spike's floors have C* 2.2–7.9 after correction, so all are unreliable.
6. **Ceiling rule.** A ceiling is lit from below and reads darker than the walls in 5 of 6 scans. It is `unreliable`
   unless its class is `colour`. A white or tinted ceiling keeps the default.

`rulesVersion` (= 1) is part of the result. Changing any constant bumps it (section 5.3).

## 4. Material keys per surface (decision)

| Surface | Class | Result | Why |
|---|---|---|---|
| Walls, dominant | `white` | **no change** (the CV2-19 default paint product or `wall/paint-white` stays) | The default is already white. Swapping in a free colour would only drop the priced product. |
| Walls, dominant | `tinted` | `{ key: nearestBuiltinKey(hex′,'WALL') }`, **no `colorHex`**; `hex′` is the corrected colour with L* raised to ≥ 85 (off-whites are light; the anchor's L* is exposure, not paint) | The built-in paints (cream, beige, greige, light grey, sand …) cover the off-white band within ΔE00 ≈ 5. This needs no flag, and old clients render it. |
| Walls, dominant | `colour` | flag on: `{ key: nearestBuiltinKey(hex,'WALL'), colorHex: hex }`; flag off: `{ key: nearestBuiltinKey }` | A real colour is the case the feature exists for. The key stays the fallback an older client reads (ADR-1 §4.1). |
| Wall `i`, accent | `colour`, ΔE00 > 10 from the dominant, edge ≥ 1.0 m | `walls[] {wallIndex: i, material}` as above | One painted wall is common. Lighting differences between neutral walls are not accents (the spike's neutral walls span L* 66–92 within one room after correction), so only `colour` walls qualify. |
| Floor | v1: always `unreliable` in practice | **no change** (the CV2-19 default floor product stays) | Section 9: a single colour cannot tell oak from cream ceramic, and an open-plan salon+kitchen mixes both. A flat `colorHex` floor also loses the plank texture. Nearest family by colour sends both salons to `floor/carpet-beige` (ΔE00 3.9–5.2). That is wrong both times. |
| Floor | `wood` (rule 3.5 met) | `{ key: nearest of oak-light / herringbone-oak / oak-dark / walnut by L* }` (texture kept, no `colorHex`) | Kept for future scans; the spike never reaches it. |
| Ceiling | `colour` only | as for walls (key, and `colorHex` when the flag is on) | |

**The dominant wall is the corrected exposure anchor** (the brightest near-neutral wall, section 3.1), not a median. The
neutral walls of one room read L* 66–92 after correction. That spread comes from lighting (a wall facing the window is
lit, the one beside it is not), not from paint.
- A median sends the bedroom and the owner's 07.11 room to L* 76. That is `tinted`, and the nearest key would be
  `wall/paint-light-grey`: a white room painted grey.
- The anchor is L* ≈ 92 by construction, so a neutral room comes out `white`, and only a real cast or a real colour
  survives.

The dominant wall is applied only when the coloured edges cover ≥ 50 % of the perimeter length. Otherwise walls are
skipped (`skipped: ['wallCoverage']`). In the spike, coverage is 2/4 to 6/8 edges.

Applying a dominant wall writes `defaultWall` and keeps `walls: []` apart from accents. Interior walls and columns
follow it. That matches a painted flat.

**Trade-off named.** Whenever a wall or ceiling does change, the CV2-19 vendor paint product is replaced by a key or a
free colour. That surface then has no price and no "buy". The existing `FreeColorField` "Yakın boya: …" line
(`nearestPaintProduct`) offers the nearest catalogue paint, so the commercial path is one tap away. Floors are untouched
in v1, so the floor product is never lost.

## 5. When it applies

### 5.1 Fresh scanned design (the automatic path)

- **Seam: the CV2-19 step.** `applyNewRoomDefaults` takes an optional `scan` plan. The CV2-19 gate already passes
  (`?newRoom=1`, version 1, no items, `room.source === 'CAPTURE'`, not read-only).
  - Inside the one existing commit, a surface with a `scan` entry takes it **instead of** the default product. Every other
    surface takes the default product as today.
  - **One undo step** reverts defaults and colours together.
  - The scan plan is computed from the store's room at that moment. The step also runs when the product fetch fails: the
    `catch` branch calls `applyNewRoomDefaults({ wall: null, floor: null, spots: null, scan })`, so colours never depend on
    the catalogue.
- **Why not the match AUTO commit** (the plan's other option):
  - The proposal arrives up to minutes after the first open, and only with `VITE_ROOM_MATCH`, crops and a READY run.
  - A home room or a design with no crops never gets one.
  - The match "Geri al" would also take the walls back, which mixes two decisions.
  - Surfaces do not affect `isFreshDesign`, so applying them first never blocks AUTO.
  - Order on screen: first open shows the room with its scanned finishes at once. Match AUTO later places products in its
    own commit with its own "Geri al".
- **What the user sees:** the finish sheet's chip state (section 6). In v1 there is no banner of its own. The match banner
  stays the single banner. An "Odanın renkleri taramadan alındı · Geri al" toast is open question O2.

### 5.2 Never overwrite

The plan writes to a slot only when it is **default-like**:
- the built-in key with no `productId`, no `colorHex`, no per-wall entries (for walls); for the ceiling, an absent
  `scene.ceiling` (the editor's default) or `{key: DEFAULT_CEILING_KEY}`, and toggle-off removes `ceiling` again; or
- a ref whose `productId` is one of `NEW_ROOM_SURFACE_PRODUCT_IDS` with the built-in key and no `colorHex`.

Anything else (a user pick, a template finish, a copied design's finish, a product, a colour, a per-wall override) is left
alone. A design-zone finish (`designZones`) is never touched.

### 5.3 Idempotence, reload and the toggle state

- There is no schema field. The CV2-19 gate (version 1) stops a second automatic run: the first autosave makes it
  version ≥ 2. A reload before the first save re-runs the same deterministic plan and gets the same result. The plan does
  nothing on a slot that already equals it.
- **"Açık" is derived.** The chip is on when every slot the current plan would write already equals the plan's ref (key
  and `colorHex`, compared exactly).
  - After a rules bump the stored refs may differ from the new plan, and the chip reads "Kapalı". Tapping it applies the
    new plan, so nothing changes on its own.
  - The alternative is a `scene.scanColours = { rulesVersion, applied }` marker. It is more robust but needs a scene-schema
    field, and the API, validator and capability have to agree on it. It is left to the schema owner (O4).
- When the plan has no changes at all (the common case, section 9), there is no chip state to show (section 6).

### 5.4 Existing designs, copies, templates, shares

- **Existing scanned designs** (version ≥ 2, e.g. the 6 stored ones): no automatic change. The chip offers "Uygula". It
  writes only default-like slots (5.2), in one commit with one undo.
- **Duplicated designs** (`POST designs/:id/duplicate`) and **share copies**: opened without `?newRoom=1`, so nothing is
  automatic. The chip is available, because the room and its colours are the same.
- **Template and configurator rooms:** no `surfaceColors`, so there is no plan and no chip.
- **Share view** (read-only): renders the stored refs as they are. `colorHex` should already render through the shared shell; this was inferred from
  `RoomShell` and not checked in `SharePage`, and a Playwright test confirms it (section 8). It shows no chip and does
  no work. If a design carries a `colorHex`, a share **copy** is refused while `MATERIAL_COLOR_ENABLED` is off
  (`sharing.service.ts:262`). That is existing behaviour; it only matters for `colour`-class designs.

## 6. UI: "Tarama renkleri" in the finish sheet

- Location: the top of the floor / wall / ceiling finish sheet (`SurfaceCatalog` host), above the catalogue, as one chip
  row. It shows only when the room has `surfaceColors` **and** the plan has ≥ 1 change for that sheet's surface.
  Otherwise it stays hidden. "Tarama renkleri: değişiklik yok" is noise for white rooms.
- Wording follows the editor's *siz* register (e.g. "taramanıza göre yerleştirildi").
  - Chip: **"Tarama renkleri"**, with state text "Açık" / "Kapalı".
  - Helper line, on: "Duvar rengi taramanızdan alındı."
  - Helper line, off: "Taramanızdaki renkleri uygulamak için dokunun."
  - Floor, when unreliable: no line (the chip is not shown for the floor in v1).
  - When a chip application leaves user finishes alone: "Kendi seçtiğiniz kaplamalar değişmedi."
- **Turning it off** restores, in one commit, each slot that still equals the plan's ref to what the CV2-19 step would
  have put there: the default product when it is in `products`, else the built-in key. A slot the user changed since then
  is left alone. One undo step.
- **Turning it on** applies the plan to default-like slots (5.2), in one commit.
- a11y: the chip is a `button` with `aria-pressed`, and the state goes to the sheet's existing live region.

## 7. Gating and compatibility

- **Web:** the whole feature runs only with `VITE_ROOM_MATCH=1`, so it stays on test builds. `colour`-class refs get a
  `colorHex` only while `features.materialColor` is true. Otherwise they degrade to the nearest key with no colour, and
  the save path never sees a 422.
  - An old server that has no `features.materialColor` counts as off.
  - The web already declares `material-color-v1`, so a stored colour never trips `SCENE_CAPABILITY_REQUIRED`.
- **API:** no change. **Mobile:** no change. **Schema:** no change (unless O4 is taken).
- **Home rooms** (`homeUploader` sends no colours; 0 of 9 multi-room home rooms in the DB have `surfaceColors`): no
  plan, no chip, no error. N5(a) only needs to start sending colours.

## 8. Tests

- **Unit, `packages/scene-engine/src/scanSurfaceColours.test.ts`:**
  - the 7 spike rooms as fixtures (section 9): the dominant wall `white`, the ceiling `unreliable` (no change), the floor
    `unreliable`, gain values within ±0.02, and an **empty plan** for every one of them;
  - an all-sage room (#7d8a6e ×4): no white balance, gain 1.3, `colour` (L62 C15.6);
  - a dim white room (#68685f–#707069): gain 2.5, dominant `white`, empty plan;
  - a cream room (#a59878–#aa9c80, raw C* ≥ 10): no white balance, `colour` (L70–72 C15–17).
    Note: the gain cap of 1.3 leaves it darker than a real cream; this is in O3;
  - an accent wall over neutral walls (#7a5040 with three spike-like neutrals): accent `colour` L55 C24.3, dominant
    `white`;
  - one accent wall over neutral walls;
  - coverage < 50 %;
  - a duplicate or out-of-range `wallIndex`, and walls/polygon length mismatch;
  - no `surfaceColors`;
  - determinism (same input, same output);
  - L*/C* clamps.
- **Web mapper, `scanSurfacePlan.test.ts`:**
  - each class × flag on/off;
  - `nearestBuiltinKey` fallback;
  - default-like detection, including `NEW_ROOM_SURFACE_PRODUCT_IDS`;
  - never on a user/template/product/colour/per-wall/design-zone slot.
- **Store, `editor.store` tests:**
  - `applyNewRoomDefaults` with `scan`: one commit, one undo reverts all;
  - scan-only when the product fetch fails;
  - no write at version ≥ 2;
  - chip on/off round trip with undo;
  - toggle-off leaves a user-changed slot;
  - `roomSavePending` skips;
  - `changedMaterialColor` stays false when the flag is off.
- **Playwright** (`apps/web/playwright.match.config.ts`, port 5674; add `scan-colours.spec.ts` to `testMatch`; mocked
  routes as in `match-surface.spec.ts`), desktop and phone:
  - a fresh scanned design with a `colour` room shows the wall in the scanned colour, the chip "Açık", and "Geri al"
    restoring white;
  - a `white` spike room shows no chip and the default products;
  - an existing design (version 2): chip "Kapalı" → tap → applied;
  - flag off: key-only;
  - share view renders the colour without a chip.
- Checks: `pnpm -C packages/scene-engine test`, `pnpm -C apps/web test`, `typecheck`, `lint`, then the Playwright run
  above. No DB writes. E2E only on 5674 with mocked routes.

## 9. Spike (local `keyif_m9`, read-only SELECT, 2026-11-21)

**Population.** Every capture room with colours, excluding 4 test fixtures (`#aabbcc`, `#1122aa`):
- 6 scans of 2026-11-16 on the test account "M9 Detector Test". Each is a single-room scan; every home has 1 space.
- 1 scan of 2026-11-07 on the owner's account.

There is **no kitchen-only scan**. "Salon 1" and "salon 2" hold the hob, oven, dishwasher, refrigerator and 6 wall
cabinets, so the kitchen lies inside the salon scans (open plan). The three "Taranan oda" rooms have ceilings of
4.65 / 5.35 / 3.48 m and stairs, so they are most likely stairwells (inferred).

**Sample counts.** None are stored (section 1). The native rule guarantees ≥ 24 samples over ≥ 3 frames for any value
that exists.

Raw values, then the same values after the section 3 exposure + 0.7 white-balance correction (L* / C*ab, D65):

| Room | Edges / walls coloured | Floor raw → corrected | Ceiling raw → corrected | Walls raw | Walls corrected | Gain |
|---|---|---|---|---|---|---|
| Salon 1 (16.11) | 8 / 5 | #928a7b L58 C9.1 → L81 C7.7 | #9f9c94 L64 C4.6 → L89 C2.3 | L61–66 C2.2–8.6 h84–110 | L85–92 C0.4–7.0 | 2.25 |
| salon 2 (16.11) | 8 / 5 | #8e8474 L56 C10.0 → L74 C7.9 | #96948a L61 C5.7 → L81 C2.5 | L58–69 C3.8–7.8 h93–110 | L77–92 C0.0–4.8 | 2.01 |
| ulas oda 1, bedroom (16.11) | 4 / 4 | #958e82 L59 C7.3 → L68 C5.6 | #a1a09b L66 C2.8 → L76 C0.9 | L58–80 C3.2–8.3 h79–110 | L66–92 C0.9–6.3 | 1.41 |
| Taranan oda, stairwell (16.11) | 8 / 5 | none | #8a8a85 L57 C2.8 → L77 C1.9 | L53–69 C4.0–7.0 h90–115 | L72–92 C1.0–2.3 | 2.03 |
| Taranan oda, stairwell (16.11) | 6 / 4 | #8d8980 L57 C5.4 → L73 C2.9 | #80807a L53 C3.5 → L68 C1.3 | L60–73 C4.5–5.6 h95–110 | L76–92 C1.4–3.1 | 1.80 |
| Taranan oda, stairwell (16.11) | 4 / 2 | none | none | L57–69 C4.4–5.3 h96–110 | L76–92 C1.4–3.0 | 2.03 |
| Scanned room (owner, 07.11) | 8 / 6 | #8a8784 L56 C2.1 → L72 C2.2 | #a8a8a1 L69 C3.8 → L87 C0.2 | L54–72 C5.0–6.0 h92–110 | L69–92 C1.3–2.6 | 1.81 |

Corrected values above use exactly the section 3 rules: gain, white balance at 0.7, C* × 0.85, and the L* clamp.

The median of the corrected walls would be L* 76 in the bedroom and the owner's room, and 80–88 elsewhere. That is why
the dominant wall is the anchor and not the median (section 4).

Reference values for comparison: `floor/oak-light` #d9b98a is L77 C28.5 h80, `floor/white-tile` #e9e6e0 is L91 C3.3, and
a white wall is L ≈ 92–100.

**Plausibility.**
- **Walls:** the raw values are not near white (L 53–80). All are near-neutral with one consistent green-yellow cast
  (h 79–115, C ≤ 8.6). This is consistent with white or off-white walls under auto-exposure. Corrected, the dominant (anchor) wall of every
  room is `white`, and no wall reaches `colour` (C* ≤ 7.0). **Plausible as "white walls", not usable raw.**
- **Ceilings:** darker than the walls in 5 of 6 rooms. Corrected L68–89, C ≤ 2.5. Plausible as white; it confirms the
  ceiling rule.
- **Floors:** salon floors are C 9–10 raw and 7.7–7.9 corrected, against 28.5 for oak. Nearest built-in after correction:
  - salon 1: `carpet-beige` (ΔE00 5.2);
  - salon 2: `carpet-beige` (3.9);
  - bedroom: `concrete` (4.0);
  - owner 07.11: `concrete` (5.7).
  The owner's truth is parquet in the salon and cream ceramic in the kitchen. **Not plausible.** The salon value is a
  blend of both floors and is too grey for either. The cause is a mix of exposure, the cast and the open plan.
- **Coverage** against plan measure 4 ("100 % of single-room scans"):
  - floor: 5/7 rooms;
  - ceiling: 6/7;
  - walls: 31/46 edges (67 %);
  - wall coverage ≥ 50 % of edges: 7/7 rooms. These are edge counts; the helper weights by length.
- The plan's ΔE2000-against-the-owner's-photos check (N3 "spike first") is **not done**: there are no reference
  colours, and images are out of scope here. See O3.

**The correction is an unvalidated heuristic.** It assumes the brightest neutral wall is white, and nothing in this data
can confirm the absolute colours.

## 10. Implementation parts (one reviewable commit each)

1. **M9-8a.** `scanSurfaceColours` + `SCAN_COLOUR_RULES` in scene-engine, with the spike fixtures (pure; unit tests).
2. **M9-8b.** Web: the `scanSurfacePlan` mapper, `applyNewRoomDefaults({scan})`, the fetch-failure path, and
   `applyScanColours` / `clearScanColours` (store tests).
3. **M9-8c.** The finish-sheet chip and copy (tr/en), plus Playwright on 5674.

Reviewers: code, web/editor, interior architect (the key choice), privacy (one line: derived keys and colours copy
consented capture data into a design; a room delete cascades to its designs, and nothing new is retained).

## 11. Open questions for the owner

- **O1 (owner question 2): default.** (a) Automatic, with one "Geri al". (b) A suggestion card, applied on tap.
  **Recommended: (a).** The rules change only surfaces that are clearly not white, never a user's finish and never the
  floor, so an automatic write is low-risk and is undone in one step. On the owner's flat it changes nothing (section 9).
- **O2.** Should a fresh design that did change say so ("Odanın renkleri taramadan alındı · Geri al", a toast), or is the
  finish-sheet chip enough? Recommended: the chip only, until a coloured room is tested.
- **O3. Reference for accuracy.** Without a reference the absolute colours cannot be judged. Options:
  - (a) one test scan with a white A4 sheet taped to a wall, marked with the existing colour mark (native marks already
    sample a disc around the mark), to calibrate gain and white balance;
  - (b) the paint code or colour name of one wall and the floor product of the salon and the kitchen;
  - (c) skip it and accept the heuristic.
  Recommended: (a) + (b) in the next scan session.
- **O4 (schema owner, kot-plan/LV).** Is a derived "Açık" state enough, or do we want a `scene.scanColours` marker (rules
  version + applied) under a capability?
- **O5. Floor.** Accept "the floor stays the default in v1", and move floor fidelity to section 12?

## 12. What contradicts or reshapes the plan

1. **N3 alone will not move "Bu benim odam mı?" on the owner's flat.** Every stored wall and ceiling is white after
   correction, and the CV2-19 default is already white. The visible gain is limited to coloured rooms, which the spike
   contains none of.
2. **The floor is the real fidelity gap, and the current sampler cannot close it.**
   - It produces one floor colour, and an open-plan salon+kitchen has two floors.
   - Exposure and the cast push wood and ceramic into the same grey-beige.
   - Candidates (none of them in N3):
     - per-zone floor sampling (native; ties into P3-4 `zones`);
     - storing `accepted`/`frames` and ARKit `lightEstimate` (`ambientIntensity`, `ambientColorTemperature`, already read
       in `RoomFrameTap`) next to each colour, for a real exposure and white-balance correction. That is a mobile change
       plus a schema change;
     - a floor-material class from the detector or the crops (parquet / tile / carpet). That would pick the floor family
       from appearance rather than mean colour.
3. **Measure of done 4** ("scanned surface colours in 100 % of single-room scans") cannot be met as written. Coverage is
   5/7 floors, 6/7 ceilings and 67 % of wall edges, and colours that are present are mostly correctly not applied.
   Suggested rewording: "every single-room scan with colours gets a correction result and the chip where it changes
   something; 0 user finishes overwritten".
4. **The seam differs from the plan text.** Colours are applied in the CV2-19 first-open commit, not in the match AUTO
   commit (section 5.1).
5. **Gating.** `material-color-v1` is needed only for `colour`-class surfaces. `white`/`tinted` results use plain library
   keys and work with `MATERIAL_COLOR_ENABLED` off.
