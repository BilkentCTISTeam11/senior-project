# MOD-9 — Modular storage (shelf / bookcase / TV-unit series)

- **Status:** spec rev 2, 2026-11-14 (Dilara's session), docs only. Rev 1 had an independent architect review (APPROVE WITH
  CHANGES); §8 is binding and overrides §1–§7 where they differ. Owner roadmap (2026-11-11, MOD-7 header): "Bagley live →
  Elvas + ottoman → **modular storage (shelves / TV units)**". Wardrobes stay in CV3-09 (MOD-00 D3, §6).
- **Branch:** `feature/mod-9-storage` (on top of `feature/mod-8-series-card-main`; MOD-7 #147 and MOD-8 #148 open).

## 0. Facts
### 0.1 Live catalogue (renoda.app public API, read 2026-11-14)
`depolama` has 288 products (kitaplık 64, duvar rafı 37, TV ünitesi 26, dolap 50, konsol-dresuar 86, ayakkabılık 24, vitrin 1).
Almost all are fixed products. One real modular series, all `Renoda Açık Katalog`, all with a 3D model:

| Module | Live product(s) | W × D × H cm | Finish |
|---|---|---|---|
| CX-1, 1 cube | 2d93b41b, b254e4a4 | 41.5 × 29 × 30.5 | brown, beige |
| CX-2, 2 cubes | f6508a14 | 41.4 × 29 × 59.2 | light oak |
| CX-3, 3 cubes | 6f176f31, d102aa8a | 41.4–41.7 × 29 × 87.6–87.9 | brown (two listings) |
| CX-3C, corner, 3 shelves | c1460ee6 | 29 × 29 × 87.2 | brown |
| UB-9030 slim shelf | 30a1a7ba | 30 × 29 × 90 | light brown / white |
| 2-tier slim shelf | c03dc252 (+ one in `kitaplik` 30 × 29 × 60) | 30 × 29 × 60 | beige / brown-white |
| "Iris Shelf Unit" slim | 8049bfa5, ca967cd4 | 14.7 / 25.3 × 29 × 60 | — |

Iris Ohyama sells these to stand **side by side** (same 29 cm depth, any height) and to **stack** (a CX-1 on a CX-2). The
corner piece turns the run 90°. Corona (Vida Designs) is a *collection* of separate furniture, not joinable modules: out.

### 0.2 Code (survey 2026-11-14, paths from this branch)
- `ModularSystemKind` is `SOFA | WARDROBE` (`apps/api/prisma/schema.prisma:2497`); create always writes `SOFA`
  (`modular-systems.service.ts:300`); `WARDROBE` is reserved for PAX-like systems with interior slots (MOD-00 §6).
- The category is locked to the `moduler-kanepe` subtree (`MODULAR_ROOT_CATEGORY_SLUG`, `assertModularCategory`).
- Module types are sofa types (`modular.ts:42`). Only ARMLESS (both sides) and CONSOLE fit storage by geometry.
- Layout is 2D: footprint `{w, d}`, connectors LEFT/RIGHT/FRONT, members are FLOOR items at floor height, self-overlap is
  2D. **Stacking is not possible without a schema extension.**
- Group placement translates the group to nearby walls; it never turns the back to the wall.
- All copy says "kanepe" / "puf"; the configurator preview draws 0.8 m boxes with a low camera.
- Fine as is: revisions, mapping, pricing, finishes, status, `?compose=`, chain layout, group move/rotate, spot finding,
  room clamp + MOD-7 7a-5 clearance, guests carried on module tops, MOD-8 series card (category-agnostic).

## 1. Scope (v1)
In:
1. **Kind `STORAGE`** for modular systems; each kind has its own category root and allowed module types.
2. **Storage module types:** `UNIT` (joins left and right; any height) and `CORNER_UNIT` (turns the run 90°, like
   `CORNER`). Sofa types are not allowed in a STORAGE system and storage types not in a SOFA system.
3. **Runs on the floor, side by side, mixed heights** (CX-1 next to CX-3). Presets `STRAIGHT`, `L_LEFT`, `L_RIGHT`.
4. **Back to the wall:** a new storage group (and a storage group dropped near a wall) turns so its back faces the nearest
   wall and stands flush (with the 7a-5 clearance).
5. **Kind-aware copy and preview:** "Raf sistemi" instead of "kanepe", no ottoman controls, preview boxes at the mapped
   product's height, camera framing by the tallest module, height in the dimension overlay.
6. **Admin:** kind chosen at create (immutable afterwards), category picker limited to the kind's root, module-type list by
   kind.
7. **Local test data:** the Iris Ohyama CX series authored on the local test env (script like Elvas, outside the repo).

Out (later, owner questions §5): stacking modules on top of each other; wall-mounted (floating) shelf systems; doors and
interior accessories (CV3-09 / `WARDROBE`); free modules for storage; moving the live Iris products into a series (owner).

## 2. Schema and API
- **Migration:** `ALTER TYPE "ModularSystemKind" ADD VALUE 'STORAGE'`.
- **Create DTO:** `kind: 'SOFA' | 'STORAGE'` (default `SOFA`, so existing callers are unchanged). Kind is immutable (no
  update path), like `vendorId`.
- **Category root by kind:** `SOFA → moduler-kanepe`, `STORAGE → depolama` (whole subtree). `assertModularCategory(kind,
  categoryId)`; error copy names the kind's root.
- **Module types by kind** (`packages/scene-schema/src/modular.ts`): `ModularModuleTypeSchema` gains `UNIT` and
  `CORNER_UNIT`; `MODULE_TYPES_BY_KIND` lists the allowed set; the revision validator (API, admin) refuses a type outside
  the system's kind (`MODULAR_PAYLOAD_INVALID` with reason `type-kind`). `free` stays sofa-only (OTTOMAN).
- **`defaultConnectors`:** `UNIT` like `ARMLESS` (LEFT + RIGHT on the back edge), `CORNER_UNIT` like `CORNER`. Profile
  `'storage'` (cosmetic).
- **Open ends:** STORAGE systems default to `rules.openEnd: 'ALLOW'`.
- **Public read / catalogue:** `kind` is already returned by the public system read; the configurator and editor read it.
- **Compatibility:** scenes do not change shape (a storage group is an ordinary composition). Older clients that parse a
  revision with a new module type must not crash: verify how the web/mobile catalogue treats an unparseable revision today
  (MOD-1a: SYSTEM_UNKNOWN → read-only group); if it is not already safe, gate with a new scene capability (`modular-v3`)
  required when a composition's system is STORAGE. *(Architect to decide.)*

## 3. Engine
- **Orient to wall (`orientCompositionToWall`, new, `compositions.ts`):** for a group whose system kind is STORAGE, find the
  nearest wall segment to the group's bounding rectangle (within `STORAGE_WALL_REACH` = 0.6 m of its back edge); rotate the
  group about its centre so its −Z faces that wall (rotation snapped to the wall's direction), then translate it flush
  (padded rectangle, 7a-5). Used by `addComposition` (new group) and the drop of a moved group; not by nudge, rotate or
  remove-module (they keep today's behaviour). Sofas never call it.
- **Limitations (9b, v1):** WALL-anchored items (radiators, wall shelves) are not obstacles for the orient-to-wall search
  (validation then reports `ITEM_OVERLAP` as a WARNING); a wall up to 1° off the axis counts as on the axis, so the group
  loses a few cm at one end of it. Each spot is judged again after the clamp (its wall snap may slide the group into an
  opening frame or a door swing); a refused spot continues the search.
- **Height:** layout stays 2D. The group's vertical checks (ceiling, windows, `TOO_TALL_FOR_ROOM`) already use each member
  item's product height through `validateScene`.
- No change to stacking, connectors sides or self-overlap.

## 4. Web
- **Copy by kind:** i18n keys split under `modular.sofa.*` / `modular.storage.*` where the wording differs (configurator
  title/aria, "Renk (tüm …)", editor sheet, toolbar, delete dialog "Raf sistemini sil", rooms banner "… için bir oda seç").
  A helper `modularCopy(kind)` picks the namespace; sofa strings stay byte-identical.
- **Configurator (`ModularConfigurator`, `ModularPreviewCanvas`):** hide ottoman controls when the revision has no free
  module (true for any STORAGE system); placeholder box height = the mapped product height for the module's current
  finish (fallback 0.8 m); camera distance and target from the composition's bounds incl. the tallest member; overlay
  shows W × D × H for STORAGE.
- **Admin (`AdminModularNewPage`, `ModulesTab`):** kind radio at create (Kanepe / Raf-depolama), category tree filtered to
  the kind's root, module-type select lists the kind's types with Turkish labels ("Ünite", "Köşe ünite").
- **Editor:** `addComposition` and group drop call the orient-to-wall step for STORAGE; sheets and toolbar use the kind
  copy.
- **Mobile:** type-only (new enum values); no storage UI in the app in v1.

## 5. Owner questions (to ask before implementation)
1. **Stacking:** sell CX-1 on top of CX-2 in v1 (needs a schema extension: module height, TOP/BOTTOM joins, y offsets, a new
   scene capability), or side-by-side only first? *Recommendation: side by side first.*
2. **Which series first:** Iris Ohyama CX (+ slim UB shelves as more widths of the same 29 cm depth) — the only modular
   storage series in the live catalogue. Should the owner move/curate these into one vendor series on live later?
3. **Wall-mounted shelf systems** (duvar rafı): later, with a wall anchor for groups?
4. **TV units:** no modular TV series in the live catalogue today; keep the type list generic (`UNIT`) so a future series
   (e.g. a TV base + side towers) fits without new types?

## 5a. Owner answers (Ulaş via Dilara, 2026-11-14)
1. **Stacking:** side by side first; stacking comes later (its own spec).
2. **First series:** Iris Ohyama CX (+ slim shelves of the same depth) — yes.
3. **Wall-mounted shelf systems:** later — yes.
4. **TV units:** none in the catalogue → leave them out (no TV-specific types or copy).

## 6. Parts and order
- **9a** schema + API: kind, migration, category root, module types by kind, validator, defaults, api-client.
- **9b** engine: orient-to-wall, `defaultConnectors` for the new types.
- **9c** web: copy by kind, configurator preview/height/overlay, admin kind + type lists, editor hook-up.
- **9d** local test data (Iris CX) + browser test.

## 7. Tests
- API: create with kind STORAGE in a `depolama` category; refusal in `moduler-kanepe` and vice versa; a sofa type in a
  STORAGE revision is refused and the reverse; default `openEnd ALLOW`; kind immutable; flag off unchanged.
- Engine: `UNIT`/`CORNER_UNIT` connectors and L layout; orient-to-wall (four walls, slanted wall, nothing within reach,
  column in the way → plain clamp); sofas untouched.
- Web: copy by kind (sofa strings unchanged), ottoman controls hidden, preview height/camera, overlay W×D×H, admin kind and
  type lists, editor new storage group stands back-to-wall.
- Browser: Iris CX series in the configurator (mixed heights, corner L), placed in a room against a wall, saved and reloaded.

## 8. Rev 2 — architect review changes (binding)
1. **Compatibility settled: no new scene capability, no payloadVersion bump.** An older client safe-parses revisions
   (`modularCatalogOf`) and drops one with an unknown type: the group opens read-only (`COMPOSITION_SYSTEM_UNKNOWN`, a WARNING
   while unchanged, so the design still saves), the old configurator shows "not available". Same precedent as CONSOLE (7c).
   Mobile does not parse compositions; the series card is server-built.
2. **Migration:** `ALTER TYPE "ModularSystemKind" ADD VALUE IF NOT EXISTS 'STORAGE'` following
   `20261110120000_catalog_cv222_room_types` (`SET LOCAL lock_timeout`, `INVERSE: none` header). Nothing else in the same
   migration uses the value. Rollback rule: no STORAGE row may exist before an older API image is deployed (its Prisma client
   cannot read the value).
3. **Orient-to-wall, new group only:**
   - Order: choose the wall and rotation first, then search the spot along that wall (`findCompositionSpot` with the turned
     group), then clamp.
   - Candidate walls nearest first; a candidate stretch is skipped when the group would hit an opening frame
     (`OPENING_FRAME_COLLISION`) or a door swing (`DOOR_SWING`); when no wall works, today's placement without orientation.
   - v1 orients only to walls within 1° of the room axes (the clamp works on the axis-aligned rectangle); other walls fall back.
   - Rotation uses the same formula as `mountOnWall` (`editor.store.ts` ~1700).
   - L groups: orient to a room corner whose two walls meet at ~90° with the preset's handedness; otherwise orient the head arm.
   - **Not at drop** (a deliberate user turn must survive; MOD-FIX-01 C). A "Duvara yasla" action is later.
4. **The editor knows the kind:** `kind` is added to `ModularCatalogEntry` (engine), `DesignModularSystem` and the design
   catalogue read (API), and the public system read used by the configurator.
5. **Keep `UNIT` / `CORNER_UNIT`** (not relabelled sofa types): storage must not inherit sofa rules; stacking/TV types will
   need their own anyway.
6. **Preview height needs data:** `ModularPublicProductResponse` gains `width`, `depth`, `height` (additive; api-client
   regenerated) in 9a; until then the preview box stays 0.8 m.
7. **Also:** `MODULAR_SYSTEM_KINDS` (DTO / Swagger) gains STORAGE; `assertModularCategory(kind, categoryId)`; kind is
   immutable server-side (no update field; a test proves a PATCH cannot change it); check the MOD-8 series-card copy in
   `depolama` categories; quota unchanged (one group = one placement); tall-item checks already run in `validateScene`;
   wall-mounted shelf systems later with a `WALL`-anchored group (named, not built).
8. **Tests added:** window wall and door wall skipped by orient-to-wall; slanted-wall fallback; L to a matching corner;
   older-bundle behaviour with an unknown type (read-only, saves); migration in the chain test.
