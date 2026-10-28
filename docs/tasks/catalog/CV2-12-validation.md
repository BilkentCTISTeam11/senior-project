# CV2-12 validation (12a, 12b-1, 12c-1)

Branch `feature/catalog-v2-next`, nothing committed (the orchestrator cherry-picks). Spec: `CV2-12-mount-placement-ux.md` rev 2
(section 0 now records owner answers Q8-Q12) and `CV2-12-architect-review.md`. Date 2026-10-28.

## What was done

**12a data fix and wall guard**
- Frozen `apps/api/prisma/seed/category-mount-narrowing-v2.json`, generator `prisma/scripts/genCategoryMountNarrowing.ts`, migration
  `20261028150000_catalog_mount_narrowing` (data only, state-guarded and set-compared UPDATEs inside one DO block; inverse documented in the
  header, lines marked `--|`), sync test `prisma/seed/category-mount-narrowing.test.ts`. Frozen v1 widening files untouched.
  - `yatak-basligi` rule `{WALL,FLOOR}`/WALL -> `{FLOOR}`/FLOOR; `televizyon` `{FLOOR,WALL,SURFACE}`/FLOOR -> `{WALL,SURFACE}`/SURFACE.
  - The 5 whole beds (guard: id in list AND currently `yatak-basligi` AND depth > 1.5) move to `yatak`.
- Reviewed runner `apps/api/test/run-mount-narrowing.cjs` (e2e only + scratch DBs; read-only clone of `keyif_catalog`; evidence below).
- Engine: `wallMountRefusal` (rule-granted WALL only; reasons needsVariant / tooDeep (depth >= 0.6) / tooTall (height > ceiling - 0.6) / noWall),
  `WALL_VARIANT_CATEGORIES` = televizyon, monitor (interim list until 12g).
- Editor: `setItemAnchor(WALL)` refuses with a notice (`editor.mount.<reason>`), also a notice when no wall fits; `MountSwitch` hides WALL for a
  TV without a stand-less variant (only "Üstüne koy" remains, so no switch), disables WALL for deep/tall products with the reason, and keeps the
  item's CURRENT anchor when it is no longer allowed: checked, "Artık önerilmiyor", plus a "Zemine indir" button (`standOnFloor`).
- `addItem` WALL path: first wall long enough (or nearest wall that fits for an explicit point), clamped with `wallMountPoint`; none -> `{ok:false, reason:'editor.mount.noWall'}`.

**12b-1 room resize** (`packages/scene-engine/src/wallReproject.ts`)
- `reprojectWallItems(oldRoom, newRoom, scene, dims)`: wall items keep `f = along_old / L_old`; curtains follow the window they overlapped
  (centre ratio kept); wall too short -> centred, kept, never deleted; wall count changed -> `nearestMountWall` re-attach; Y lowered under a shrunk
  ceiling; epsilon 1e-4 and the same scene object when nothing moves (also for an identical polygon).
- Owner Q8 (arrived mid-task, recorded in section 0): a FLOOR item whose back face is within 0.05 m of a wall and faces into the room (about 10 degrees)
  moves with that wall: gap kept, same proportional slide, rotation follows a turned wall. Free-standing floor items keep their place. Same wall count only.
- `repairDetachedWallItems(room, scene, dims)`: load fallback, flush-only, only detached (`d > depth/2 + 0.05`) or index-less items.
- Store: `setRoom` order re-attach -> `pinFixedItems` -> floor relevel -> `carryAndRelevel`, for scene, past and future; `load` repairs before pin, not dirty,
  baseline from the saved scene.
- Validation: `WALL_ITEM_DETACHED` (WARNING, 0.05 band) and `WALL_TOO_SHORT` (WARNING); `ROOM_BOUNDARY` is a WARNING only for an item whose wall is
  shorter than it. tr/en issue texts added.

**12c-1 host pick**
- `surfaceRayHit(..., { body: true })` also tests each host's whole body (oriented box); a side/front hit selects that host and previews at its spot,
  a top hit keeps the exact top point. Only `previewSurface` passes `body` (dragging a placed guest still follows tops only).
- Banner: stops short of the tool rail on phones (`right-[68px]`, full width from md), host navigation row + a full-width Yerleştir/Vazgeç row
  (`data-testid=surface-cancel`); touch copy also for narrow windows (`max-width: 767px`); copy mentions the body.

## Changed files
Engine: `packages/scene-engine/src/{wallReproject.ts,wallReproject.test.ts,wallMount.ts,wallMount.test.ts,validation.ts,surfacePlacement.ts,surfacePlacement.test.ts,recessGateOff.test.ts,index.ts}`.
Web: `apps/web/src/editor/{editor.store.ts,three/MountSwitch.tsx,SurfacePlacementUI.tsx,editor.cv212.test.ts,three/MountSwitch.test.tsx,SurfacePlacementUI.test.tsx,editor.mount.test.ts,editor.recess.store.test.ts}`, `apps/web/src/i18n/locales/{tr,en}.json`.
API/data: `apps/api/prisma/seed/{category-mount-narrowing-v2.json,category-mount-narrowing.test.ts}`, `apps/api/prisma/scripts/genCategoryMountNarrowing.ts`,
`apps/api/prisma/migrations/20261028150000_catalog_mount_narrowing/migration.sql`, `apps/api/test/run-mount-narrowing.cjs`.
Docs: `docs/tasks/catalog/CV2-12-mount-placement-ux.md` (section 0 items 8-12), this file.
Test fixtures adjusted on purpose: `editor.mount.test.ts` (`tv` is now a wall product), `MountSwitch.test.tsx` (category `ayna` instead of `televizyon`),
`editor.recess.store.test.ts` (wall kitchen unit depth 0.35), `recessGateOff.test.ts` digest re-pinned (see below).
Added by the review fixes: `apps/web/e2e/room-resize-host-pick.spec.ts`, `apps/web/src/lib/useMediaQuery.ts`, `apps/web/src/styles.css`, `apps/web/src/editor/chrome/ToolRail.tsx` (comment), `packages/catalog-manifest/src/{seed-import.ts,seed-import.test.ts}`, `docs/tasks/catalog/CV2-05b-seed-import-plan.md` (one sentence).
Build side effect: `pnpm --filter @keyif/scene-engine build` refreshed the git-ignored `packages/scene-engine/dist` (web and API read the engine from it).

## Checks

Typecheck (`pnpm --filter <pkg> typecheck`):
```
== typecheck @keyif/scene-engine
$ tsc --noEmit -p tsconfig.json
== typecheck @keyif/api
$ tsc --noEmit -p tsconfig.json
== typecheck @keyif/web
$ tsc -b --noEmit && tsc -p tsconfig.e2e.json --noEmit
== typecheck @keyif/catalog-manifest
$ tsc --noEmit -p tsconfig.json
```
Lint (`pnpm lint`):
```
$ eslint . --max-warnings 0
exit 0
```
Unit tests (`vitest run`, e2e excluded):
```
== test @keyif/scene-engine
 Test Files  27 passed (27)
      Tests  461 passed (461)
== test @keyif/catalog-manifest
 Test Files  8 passed (8)
      Tests  291 passed (291)
== test @keyif/api
 Test Files  38 passed (38)
      Tests  556 passed (556)
== test @keyif/web
 Test Files  61 passed (61)
      Tests  642 passed (642)
```

Digest note: `recessGateOff.test.ts` pins sha256 of the ordinary validation output of a random population. It changed only because the two new WARNING codes
appear; with those two codes filtered out the old digest `e0b80461...71b6` is reproduced exactly (checked), the test now pins `61d7b73c...e142`.

## Migration check (reviewed runner) - `node apps/api/test/run-mount-narrowing.cjs`
(First run, before the review fixes; the migration text changed in place for F5 and was re-run, see "Review fixes" for the current sha256 and evidence.)
Exit 0. Evidence directory (private): `/var/folders/km/m2n5sdw57ng459j40qfmgvtm0000gn/T/cv2-12a-mount-narrowing-64af9814-342d-464a-952b-e7e16b131056`. Migration sha256 `4d40d39b8216f6fdc3000cb3b4a19b7dd2a50e05413b5554b4a80ffe39d3066c` equals the checksum Prisma recorded on e2e.
`keyif_catalog` (local) was only read: `localKeyifCatalogHasMigration: false`, its two rules and its 5 headboard-category beds are unchanged afterwards.
```json
{
 "dir": "/var/folders/km/m2n5sdw57ng459j40qfmgvtm0000gn/T/cv2-12a-mount-narrowing-64af9814-342d-464a-952b-e7e16b131056",
 "scratchA": {
  "template": "01a16553-dea8-7447-982a-267ce0e1c7b4",
  "rulesBefore": [
   {
    "slug": "televizyon",
    "allowed": "{FLOOR,WALL,SURFACE}",
    "default": "FLOOR"
   },
   {
    "slug": "yatak",
    "allowed": "{FLOOR}",
    "default": "FLOOR"
   },
   {
    "slug": "yatak-basligi",
    "allowed": "{WALL,FLOOR}",
    "default": "WALL"
   }
  ],
  "countsBefore": [
   {
    "slug": "ranza",
    "products": 0
   },
   {
    "slug": "televizyon",
    "products": 0
   },
   {
    "slug": "yatak",
    "products": 2
   },
   {
    "slug": "yatak-basligi",
    "products": 6
   }
  ],
  "bedCategoryProductsWithWallBefore": 6,
  "guardCases": {
   "adminEditedRuleUntouched": {
    "slug": "yatak-basligi",
    "allowed": "{FLOOR,WALL,CEILING}",
    "default": "WALL"
   },
   "adminEditedDefaultUntouched": {
    "slug": "yatak-basligi",
    "allowed": "{WALL,FLOOR}",
    "default": "FLOOR"
   },
   "reorderedRuleStillMatches": {
    "slug": "yatak-basligi",
    "allowed": "{FLOOR}",
    "default": "FLOOR"
   },
   "shallowProductStays": {
    "slug": "yatak-basligi",
    "in_yatak": 6
   },
   "productInOtherCategoryStays": {
    "slug": "televizyon"
   },
   "wallPanelStays": {
    "slug": "yatak-basligi",
    "depth": 0.04
   }
  },
  "afterFirstApply": {
   "changedTables": [
    "category_placement_rules",
    "products"
   ],
   "rules": [
    {
     "slug": "televizyon",
     "allowed": "{WALL,SURFACE}",
     "default": "SURFACE"
    },
    {
     "slug": "yatak",
     "allowed": "{FLOOR}",
     "default": "FLOOR"
    },
    {
     "slug": "yatak-basligi",
     "allowed": "{FLOOR}",
     "default": "FLOOR"
    }
   ],
   "counts": [
    {
     "slug": "ranza",
     "products": 0
    },
    {
     "slug": "televizyon",
     "products": 0
    },
    {
     "slug": "yatak",
     "products": 7
    },
    {
     "slug": "yatak-basligi",
     "products": 1
    }
   ],
   "bedRows": [
    {
     "id": "58be37f2-1c62-5883-ba67-cf058362a6df",
     "slug": "yatak"
    },
    {
     "id": "596bd265-a81a-593a-816f-57b3b61a7186",
     "slug": "yatak"
    },
    {
     "id": "8bef46dc-5c1b-55bd-b3be-804e0f33e0ed",
     "slug": "yatak"
    },
    {
     "id": "ba16a3e2-bf14-57d1-be92-0129c68612f9",
     "slug": "yatak"
    },
    {
     "id": "cea79442-ed31-59b2-84a7-b8be97f27cdc",
     "slug": "yatak"
    }
   ],
   "bedCategoryProductsWithWall": 0,
   "mountableAfter": 0,
   "wallPanelCategory": "yatak-basligi"
  },
  "idempotent": true,
  "inverseRestoresState": true,
  "rulesAfterInverse": [
   {
    "slug": "televizyon",
    "allowed": "{FLOOR,WALL,SURFACE}",
    "default": "FLOOR"
   },
   {
    "slug": "yatak",
    "allowed": "{FLOOR}",
    "default": "FLOOR"
   },
   {
    "slug": "yatak-basligi",
    "allowed": "{WALL,FLOOR}",
    "default": "WALL"
   }
  ],
  "inverseDiffTables": [],
  "inverseRowDiff": [
   [
    "content_version: 4 -> 6",
    "content_updated_at: \"2026-10-24T21:31:26.124\" -> \"2026-10-28T18:41:17.994\""
   ],
   [
    "content_version: 4 -> 6",
    "content_updated_at: \"2026-10-24T21:31:26.124\" -> \"2026-10-28T18:41:17.994\""
   ],
   [
    "content_version: 4 -> 6",
    "content_updated_at: \"2026-10-24T21:31:26.124\" -> \"2026-10-28T18:41:17.994\""
   ],
   [
    "content_version: 4 -> 6",
    "content_updated_at: \"2026-10-24T21:31:26.124\" -> \"2026-10-28T18:41:17.994\""
   ],
   [
    "content_version: 4 -> 6",
    "content_updated_at: \"2026-10-24T21:31:26.124\" -> \"2026-10-28T18:41:17.994\""
   ]
  ],
  "reapplyAfterInverse": true
 },
 "scratchB": {
  "pre": {
   "rules": [
    {
     "slug": "televizyon",
     "allowed": "{FLOOR,WALL,SURFACE}",
     "default": "FLOOR"
    },
    {
     "slug": "yatak",
     "allowed": "{FLOOR}",
     "default": "FLOOR"
    },
    {
     "slug": "yatak-basligi",
     "allowed": "{WALL,FLOOR}",
     "default": "WALL"
    }
   ],
   "counts": [
    {
     "slug": "ranza",
     "products": 2
    },
    {
     "slug": "televizyon",
     "products": 1
    },
    {
     "slug": "yatak",
     "products": 11
    },
    {
     "slug": "yatak-basligi",
     "products": 5
    }
   ],
   "mountable": 19,
   "bedWall": 5,
   "activeProducts": 312,
   "mountableNames": [
    "ayakkabilik-portmanto: Alkove - Hayes Riva - Étagère suspendue pour entrée, Chêne sauvage",
    "ayakkabilik-portmanto: Idro 4-Door Shoe Cabinet/Cupboard/Organizer, 25 x 52 x 163cm, White",
    "ayakkabilik-portmanto: Inari 3-door Shoe Cabinet/Cupboard/Organizer, 25 x 75 x 128 cm, Light Brown Oak-Effect",
    "ayakkabilik-portmanto: Indre 1-Door Shoe Cabinet/Cupboard/Organizer with Mirror, 23 x 50 x 179cm, Dark Grey",
    "ayakkabilik-portmanto: Sobaski Wood Shoe Storage Rack Organizer, 48\"W",
    "lavabo-dolabi: Argenton - Colonna da bagno, 30 x 27 x 140 cm, colore bianco",
    "lavabo-dolabi: Basin Pedestal",
    "mutfak-dolabi: Kitchen Base Oak 800",
    "mutfak-dolabi: Kitchen Base White 600",
    "mutfak-dolabi: Kitchen Tall Anthracite 600",
    "mutfak-dolabi: Kitchen Tall White 600",
    "mutfak-dolabi: Kitchen Wall Gloss 800",
    "mutfak-dolabi: Kitchen Wall White 600",
    "televizyon: Tv 40 Stand",
    "yatak-basligi: Bridgewater Curved Queen Headboard, 66\"W, Curious Charcoal",
    "yatak-basligi: Canton Twin Button-Tufted Headboard, 42\"W, Charcoal",
    "yatak-basligi: Glenwilde Queen Headboard, 75\"W, Cream",
    "yatak-basligi: Katama Slipcover Queen Headboard, 66\"W, Curious Indigo",
    "yatak-basligi: Wolcott Adjustable Height Arched Tufted Headboard, Full / Queen Size Bed, Ocean Blue"
   ]
  },
  "post": {
   "rules": [
    {
     "slug": "televizyon",
     "allowed": "{WALL,SURFACE}",
     "default": "SURFACE"
    },
    {
     "slug": "yatak",
     "allowed": "{FLOOR}",
     "default": "FLOOR"
    },
    {
     "slug": "yatak-basligi",
     "allowed": "{FLOOR}",
     "default": "FLOOR"
    }
   ],
   "counts": [
    {
     "slug": "ranza",
     "products": 2
    },
    {
     "slug": "televizyon",
     "products": 1
    },
    {
     "slug": "yatak",
     "products": 16
    },
    {
     "slug": "yatak-basligi",
     "products": 0
    }
   ],
   "mountable": 14,
   "bedWall": 0,
   "beds": [
    {
     "id": "58be37f2-1c62-5883-ba67-cf058362a6df",
     "slug": "yatak",
     "depth": 2.1417763233184814
    },
    {
     "id": "596bd265-a81a-593a-816f-57b3b61a7186",
     "slug": "yatak",
     "depth": 2.2753440141677856
    },
    {
     "id": "8bef46dc-5c1b-55bd-b3be-804e0f33e0ed",
     "slug": "yatak",
     "depth": 2.5065929889678955
    },
    {
     "id": "ba16a3e2-bf14-57d1-be92-0129c68612f9",
     "slug": "yatak",
     "depth": 1.9967410564422607
    },
    {
     "id": "cea79442-ed31-59b2-84a7-b8be97f27cdc",
     "slug": "yatak",
     "depth": 2.154817223548889
    }
   ],
   "mountableNames": [
    "ayakkabilik-portmanto: Alkove - Hayes Riva - Étagère suspendue pour entrée, Chêne sauvage",
    "ayakkabilik-portmanto: Idro 4-Door Shoe Cabinet/Cupboard/Organizer, 25 x 52 x 163cm, White",
    "ayakkabilik-portmanto: Inari 3-door Shoe Cabinet/Cupboard/Organizer, 25 x 75 x 128 cm, Light Brown Oak-Effect",
    "ayakkabilik-portmanto: Indre 1-Door Shoe Cabinet/Cupboard/Organizer with Mirror, 23 x 50 x 179cm, Dark Grey",
    "ayakkabilik-portmanto: Sobaski Wood Shoe Storage Rack Organizer, 48\"W",
    "lavabo-dolabi: Argenton - Colonna da bagno, 30 x 27 x 140 cm, colore bianco",
    "lavabo-dolabi: Basin Pedestal",
    "mutfak-dolabi: Kitchen Base Oak 800",
    "mutfak-dolabi: Kitchen Base White 600",
    "mutfak-dolabi: Kitchen Tall Anthracite 600",
    "mutfak-dolabi: Kitchen Tall White 600",
    "mutfak-dolabi: Kitchen Wall Gloss 800",
    "mutfak-dolabi: Kitchen Wall White 600",
    "televizyon: Tv 40 Stand"
   ]
  },
  "bedsStillMountableAfter": 0
 },
 "before": {
  "api3100": [
   42577
  ],
  "web5273": [
   89088
  ]
 },
 "migrationSha256": "4d40d39b8216f6fdc3000cb3b4a19b7dd2a50e05413b5554b4a80ffe39d3066c",
 "scratchDropped": [
  "cv2_12a_a_5a8561202ecdb86b",
  "cv2_12a_b_5a8561202ecdb86b"
 ],
 "preflight": {
  "database": "keyif_catalog_e2e",
  "priorMigrationsVerified": 33,
  "newMigrationAlreadyApplied": false
 },
 "e2eRulesBefore": [
  {
   "slug": "televizyon",
   "allowed": "{FLOOR,WALL,SURFACE}",
   "default": "FLOOR"
  },
  {
   "slug": "yatak",
   "allowed": "{FLOOR}",
   "default": "FLOOR"
  },
  {
   "slug": "yatak-basligi",
   "allowed": "{WALL,FLOOR}",
   "default": "WALL"
  }
 ],
 "e2eCategoryCountsBefore": [
  {
   "slug": "ranza",
   "products": 0
  },
  {
   "slug": "televizyon",
   "products": 0
  },
  {
   "slug": "yatak",
   "products": 2
  },
  {
   "slug": "yatak-basligi",
   "products": 0
  }
 ],
 "localKeyifCatalogHasMigration": false,
 "e2eMigrateDeployExit": 0,
 "e2e": {
  "changedTables": [
   "category_placement_rules"
  ],
  "rulesAfter": [
   {
    "slug": "televizyon",
    "allowed": "{WALL,SURFACE}",
    "default": "SURFACE"
   },
   {
    "slug": "yatak",
    "allowed": "{FLOOR}",
    "default": "FLOOR"
   },
   {
    "slug": "yatak-basligi",
    "allowed": "{FLOOR}",
    "default": "FLOOR"
   }
  ],
  "countsAfter": [
   {
    "slug": "ranza",
    "products": 0
   },
   {
    "slug": "televizyon",
    "products": 0
   },
   {
    "slug": "yatak",
    "products": 2
   },
   {
    "slug": "yatak-basligi",
    "products": 0
   }
  ],
  "bedCategoryProductsWithWall": 0
 },
 "e2eHistoryAfter": {
  "problems": [],
  "newMigrationApplied": true
 },
 "after": {
  "api3100": [
   42577
  ],
  "web5273": [
   89088
  ]
 },
 "devListenersUnchanged": true
}
```
Reading guide: scratch A (e2e clone + 5 bed fixtures + 1 real wall panel): only `category_placement_rules` and `products` change; each guard case
(admin-edited rule, edited default, shallow product, product already elsewhere, wall panel) leaves its row alone, the reordered rule `{FLOOR,WALL}`/WALL is
still narrowed; a rolled-back guard run leaves no trace; second apply is a no-op; the inverse restores the pre-migration state (business columns; the
`content_version`/`content_updated_at`/search vector that the products triggers re-derive on a category change are excluded). Scratch B (read-only clone of the
real local catalogue): yatak 11 -> 16, yatak-basligi 5 -> 0, mountable products 19 -> 14, none of the five beds mountable, "bed-category products with WALL in the effective set" 5 -> 0.
e2e: `prisma migrate deploy` applied it (exit 0), only `category_placement_rules` changed (e2e holds no beds/TV), rules `yatak-basligi {FLOOR}/FLOOR`, `televizyon {WALL,SURFACE}/SURFACE`.

## Playwright (http://localhost:5273, API 3100, demo@renoda.local, throwaway rooms/designs `ZZ-CV212 ...`, all soft-deleted afterwards)
Scripts and screenshots: `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/scratchpad/cv212/` (`resize.mjs`, `hostpick.mjs`, `bed.mjs`, `*.png`).

1. Room resize 5x4 -> 8x6 (Özelleştir > Odayı özelleştir > Ölçüler), mirror in the middle of wall 2, saved by the editor (server `ok: true`, no issues):
```json
{ "before": {"x": 2.5, "y": 0.65, "z": 3.975}, "after": {"x": 4, "y": 0.65, "z": 5.974999999627471}, "wallIndex": 2, "issues": [], "ok": true }
```
   (centre of the new 8 m wall, back face flush on z = 6). Screenshots `resize-before.png`, `resize-after.png`.
2. Too-short wall: a 1.62 m curtain on wall 1, room 5x4 -> 5x1. Editor pills (client engine, new build):
   `"Bu eşyanın bir kısmı odanın dışında."` and `"Bu eşya (1.62 m) bulunduğu duvardan (1 m) geniş. Eşya silinmedi; duvarı uzatın veya eşyayı başka bir duvara taşıyın."` (`resize-short.png`).
   The item was kept. Saving was refused because the running dev API still loads the OLD scene-engine and reports `BLOCK:ROOM_BOUNDARY`; the saved
   design therefore kept the pre-resize pose. The new behaviour (WARNING only) needs an API restart to be seen server side; engine and store unit tests cover it
   (`wallReproject.test.ts` "keeps an item that is wider than the new wall", `editor.cv212.test.ts` "keeps a wall item that no longer fits ...").
3. Host pick by body, desktop 1280x800 and Pixel 7 at 390x844 (Westly TV unit at the room centre, then Add > "Tv 40 Stand"):
   desktop `hp-desktop.json`, phone `hp-mobile.json`:
```json
{
 "bannerText": "Ürünün üstüne konacağı mobilyayı seçin: üstüne veya gövdesine tıklayın. Ok tuşlarıyla gezin, Enter ile yerleştirin, Escape ile iptal edin. |  | ← | Westly Corner Glass Storage TV Media Entertainment Cabinet Stand, 52\"W, Dark Espresso · 1 / 1 | → | Yerleştir | Vazgeç",
 "bannerBox": {
  "x": 384,
  "y": 80,
  "width": 512,
  "height": 168
 },
 "railButtonBox": {
  "x": 1192,
  "y": 104,
  "width": 56,
  "height": 56
 },
 "overlapsRail": false,
 "cancelVisible": true,
 "taps": [
  {
   "x": 640,
   "y": 410,
   "text": "Bir mobilyanın üstüne veya gövdesine dokunun |  | ← | Westly Corner Glass Storage TV Media",
   "placeEnabled": false
  },
  {
   "x": 640,
   "y": 425,
   "text": "Eşya yüzeye sığmıyor |  | ← | Westly Corner Glass Storage TV Media Entertainment Cabinet S",
   "placeEnabled": false
  },
  {
   "x": 640,
   "y": 440,
   "text": "Eşya yüzeye sığmıyor |  | ← | Westly Corner Glass Storage TV Media Entertainment Cabinet S",
   "placeEnabled": false
  },
  {
   "x": 640,
   "y": 455,
   "text": "Ürünün üstüne konacağı mobilyayı seçin: üstüne veya gövdesine tıklayın. Ok tuşlarıyla gezi",
   "placeEnabled": true
  }
 ],
 "tapPoint": [
  640,
  455
 ],
 "placed": true,
 "saved": [
  {
   "id": "unit",
   "productId": "0bada97f",
   "anchor": "FLOOR",
   "pos": {
    "x": 2.5,
    "y": 0,
    "z": 2
   }
  },
  {
   "id": "ef93ef",
   "productId": "7800c1ca",
   "anchor": "SURFACE",
   "parent": "unit",
   "pos": {
    "x": 2.5,
    "y": 0.614,
    "z": 2
   }
  }
 ],
 "validation": {
  "ok": true,
  "issues": []
 }
}

```
```json
{
 "bannerText": "Üstüne koymak istediğiniz mobilyaya dokunun, ardından Yerleştir’e basın. Vazgeçmek için Vazgeç’e basın. |  | ← | Westly Corner Glass Storage TV Media Entertainment Cabinet Stand, 52\"W, Dark Espresso · 1 / 1 | → | Yerleştir | Vazgeç",
 "bannerBox": {
  "x": 12,
  "y": 80,
  "width": 310,
  "height": 188
 },
 "railButtonBox": {
  "x": 330,
  "y": 76,
  "width": 48,
  "height": 48
 },
 "overlapsRail": false,
 "cancelVisible": true,
 "taps": [
  {
   "x": 195,
   "y": 432,
   "text": "Bir mobilyanın üstüne veya gövdesine dokunun |  | ← | Westly Corner Glass Storage TV Media",
   "placeEnabled": false
  },
  {
   "x": 195,
   "y": 447,
   "text": "Eşya yüzeye sığmıyor |  | ← | Westly Corner Glass Storage TV Media Entertainment Cabinet S",
   "placeEnabled": false
  },
  {
   "x": 195,
   "y": 462,
   "text": "Eşya yüzeye sığmıyor |  | ← | Westly Corner Glass Storage TV Media Entertainment Cabinet S",
   "placeEnabled": false
  },
  {
   "x": 195,
   "y": 477,
   "text": "Üstüne koymak istediğiniz mobilyaya dokunun, ardından Yerleştir’e basın. Vazgeçmek için Va",
   "placeEnabled": true
  }
 ],
 "tapPoint": [
  195,
  477
 ],
 "placed": true,
 "saved": [
  {
   "id": "unit",
   "productId": "0bada97f",
   "anchor": "FLOOR",
   "pos": {
    "x": 2.5,
    "y": 0,
    "z": 2
   }
  },
  {
   "id": "6e35b4",
   "productId": "7800c1ca",
   "anchor": "SURFACE",
   "parent": "unit",
   "pos": {
    "x": 2.5,
    "y": 0.614,
    "z": 2
   }
  }
 ],
 "validation": {
  "ok": true,
  "issues": []
 }
}

```
   Tapping the front of the unit (not its top) selects it, the TV is placed on top (`parent: unit`, y = 0.614 = the unit's height) and the server validation is ok.
   At 390 px the banner (x 12..322) does not overlap the rail button (x 330..378) and Vazgeç is visible (`hostpick-mobile-banner.png`).
4. Wall guard, Wolcott bed (local DB still has it under Montelenebilir because the migration is not applied there): the toolbar's "Duvar" is `aria-disabled`
   with the title "Bu ürün duvara monte edilemeyecek kadar derin; zeminde durmalı."; tapping it shows that reason; the saved bed stays `FLOOR`, y 0 (`bed-wall-refused.png`).
5. "Beds are no longer under Montelenebilir": proven at the data level on the clone of the real local catalogue (scratch B: SQL twin of the API's `mountableSql`,
   19 -> 14 products, 0 beds), not in the UI, because the migration must not be applied to `keyif_catalog` by this task. After the orchestrator applies it, the chip
   list loses the five Wolcott/Bridgewater/Canton/Glenwilde/Katama products (and the TV stays, with WALL hidden in the editor).

## Review fixes (CV2-12-review.md, CHANGES REQUIRED small)

F1 is handled by the combined seed re-pin in CV2-14 14a; nothing was re-pinned here.

| Finding | Fix |
|---|---|
| F2 dead "Zemine indir" | `floorTarget` requires `item.anchor !== 'FLOOR'`. A TV saved on the floor shows only "Artık önerilmiyor" (and "Üstüne koy" as the way out). Test `a TV saved on the floor ... no dead button` in `MountSwitch.test.tsx`. |
| F3 `tooTall` | The guard reads the LOCAL ceiling at the item (`ceilingElevationAt`, drop ceilings included) and an absolute cap: refused when `height > min(local ceiling, 2.7) - 0.6` (inclusive within a 1 mm margin, `WALL_GUARD_HEIGHT_MARGIN`, i.e. more than 0.6 m clearance is required). A 2.10 m unit is refused in 2.7, 3.0 and 4.0 m rooms; a 1.7 m unit under a 2.2 m drop ceiling is refused (`wallMount.test.ts`); the margin is 1 mm (`WALL_GUARD_HEIGHT_MARGIN = 1e-3`), tested at 2.0995 m (refused) and 2.098 m (allowed). Spec 3.5 wording updated. `WALL_GUARD_CEILING_CAP` exported. |
| F4 importer admission (final rule) | `seed-import.ts`: a record is admitted when the DB rule lists its anchor OR the reviewed role table allows the record's mount for its category (`input.verified.roles`, or the pinned embedded role table on the committed-metadata path); otherwise `BLOCK placement_anchor_not_allowed`. So a real wall headboard (role `yatak-basligi` lists `wall`) passes under the narrowed rule `{FLOOR}`, a sofa with WALL (role `floor` only) is refused, an empty rule still admits what the role table allows, and a missing rule row still blocks. Tests (`seed-import.test.ts`): wall headboard admitted, sofa+WALL refused, floor record admitted by the rule alone. Byte-neutral for the 267: catalog-manifest 292 tests incl. every pin pass, `seed-data:check` clean, `dist/index.cjs` 160,955 bytes (cap 170,000), worker `catalog-import` 106 pass. The earlier "always admitted" version was replaced by this one. |
| F5 moderation | The bed move (and its inverse) sets `moderated_version = CASE WHEN p.moderated_version = p.content_version THEN p.content_version + 1 ELSE p.moderated_version END`. `products_content_touch_trg` is BEFORE UPDATE FOR EACH ROW and sets `content_version := OLD.content_version + 1` once per row when any watched column (here `category_id`) changes, however many change, so +1 is exact. Migration edited in place (unreleased): sha256 `778ace7204d14319ca3838f6b39f276e4290241bdc01ce2aff8e8e30b3468322`. e2e re-cut with the runner flag `--reset-e2e-migration` (guarded inverse + delete of the `_prisma_migrations` row, e2e only): `e2eReset {"inverseApplied": true, "deletedRows": 1}`, then `migrate deploy` exit 0, checksum on e2e equals the file. Runner fixtures now cover beds moderated on the current version, on an older version, and never moderated; the runner asserts the outcome (below). |
| F6 | `addItem` with a drop point: `nearestMountWall` else the first wall long enough (`wallForNewItem`); `addBundle` WALL members use the same helper, clamp with `wallMountPoint`, and the whole bundle is refused with `editor.mount.noWall` when no wall fits. Tests for a point outside the room, a bundle on wall 1 of a 3 x 6 room, a bundle with no wall. |
| F7 | `clampUnderCeiling` uses `ensureCounterClockwise`; `wallItemPoint` uses the shared `WALL_LENGTH_EPSILON` (exported from `validation.ts`). Spacing after a shrink is a known consequence of Q6/Q8 (validation reports an overlap; not auto-resolved): note for the owner's retest. |
| F8 | A near-edge top tap (and a body tap) is clamped into the support range (`clampSurfaceGuest`) before the support check, so it no longer says "does not fit" when the product fits further in (store test). `matchMedia` is read through the new `useMediaQuery` hook (`useSyncExternalStore`, guarded, follows window resizes). The rail offset is the CSS variable `--tool-rail-clearance` (`styles.css`, referenced from `ToolRail.tsx` and the banner `right-[var(--tool-rail-clearance)]`). Occlusion by a non-host item stays out of scope (v1). |
| F9 | Added: stale-FLOOR TV (F2); Q8 for walls 0, 1, 3 and a wall that turns (rotation + gap + guest follows); a scaled rotated 4-gon (non-identity) with a wall item on walls 0 and 2; a window resized in the same edit (ratio branch); past/future with a Q8 floor item; tr copy "uzun" -> "yüksek". Committed e2e `apps/web/e2e/room-resize-host-pick.spec.ts` (resize keeps the mirror centred; body tap of the TV unit places the TV on top; banner clear of the rail, Vazgeç visible), both projects. |

Run results after the fixes
```
== typecheck @keyif/scene-engine
$ tsc --noEmit -p tsconfig.json
== typecheck @keyif/api
$ tsc --noEmit -p tsconfig.json
== typecheck @keyif/web
$ tsc -b --noEmit && tsc -p tsconfig.e2e.json --noEmit
== typecheck @keyif/catalog-manifest
$ tsc --noEmit -p tsconfig.json
== typecheck @keyif/worker
$ tsc --noEmit -p tsconfig.json
```
`pnpm lint`: exit 0.
```
== test @keyif/scene-engine
 Test Files  27 passed (27)
      Tests  466 passed (466)
== test @keyif/catalog-manifest
 Test Files  8 passed (8)
      Tests  291 passed (291)
== test @keyif/api
 Test Files  38 passed (38)
      Tests  556 passed (556)
== test @keyif/web
 Test Files  61 passed (61)
      Tests  647 passed (647)
== test @keyif/worker
 Test Files  24 passed (24)
      Tests  298 passed (298)
```
Scene-engine 466 (+5), web 647 (+5), catalog-manifest 292 (after the final F4 rule), api 556, worker 298 (includes the 106 `catalog-import` tests).

Runner (`node apps/api/test/run-mount-narrowing.cjs --reset-e2e-migration`, exit 0; evidence dir `/var/folders/km/m2n5sdw57ng459j40qfmgvtm0000gn/T/cv2-12a-mount-narrowing-bb757b30-e5a4-4f1f-b393-14dc6daabdd3`): all earlier assertions again (guard cases, one changed-tables set, idempotent, inverse restores, scratch B 19 -> 14 mountable, 0 beds, `keyif_catalog` untouched, `localKeyifCatalogHasMigration: false`) plus the moderation check. Bed fixtures: moderated on the current version (3), moderated on an older version (2), never moderated (null). Before/after the migration:
```json
{
 "before": [
  {
   "id": "58be37f2-1c62-5883-ba67-cf058362a6df",
   "content_version": 3,
   "moderated_version": null
  },
  {
   "id": "596bd265-a81a-593a-816f-57b3b61a7186",
   "content_version": 3,
   "moderated_version": 2
  },
  {
   "id": "8bef46dc-5c1b-55bd-b3be-804e0f33e0ed",
   "content_version": 3,
   "moderated_version": 3
  },
  {
   "id": "ba16a3e2-bf14-57d1-be92-0129c68612f9",
   "content_version": 3,
   "moderated_version": 3
  },
  {
   "id": "cea79442-ed31-59b2-84a7-b8be97f27cdc",
   "content_version": 3,
   "moderated_version": null
  }
 ],
 "after": [
  {
   "id": "58be37f2-1c62-5883-ba67-cf058362a6df",
   "content_version": 4,
   "moderated_version": null
  },
  {
   "id": "596bd265-a81a-593a-816f-57b3b61a7186",
   "content_version": 4,
   "moderated_version": 2
  },
  {
   "id": "8bef46dc-5c1b-55bd-b3be-804e0f33e0ed",
   "content_version": 4,
   "moderated_version": 4
  },
  {
   "id": "ba16a3e2-bf14-57d1-be92-0129c68612f9",
   "content_version": 4,
   "moderated_version": 4
  },
  {
   "id": "cea79442-ed31-59b2-84a7-b8be97f27cdc",
   "content_version": 4,
   "moderated_version": null
  }
 ]
}
```
(`content_version` 3 -> 4 once per row; the two beds moderated on 3 are now moderated on 4, the older one stays 2, the never-moderated ones stay null.)

E2E spec run: `E2E_BASE_URL=http://localhost:5273 E2E_EMAIL=demo@renoda.local E2E_PASSWORD=... npx playwright test e2e/room-resize-host-pick.spec.ts` -> 4 passed (desktop and mobile projects, 24.9 s). It was run against the local dev web (used as a browser client only; its throwaway rooms/designs were soft-deleted by the spec). It was NOT run on the isolated e2e ports 3101/5274: nothing listens there and `keyif_catalog_e2e` has no seeded catalogue, so on that stack the spec skips itself (`test.skip` when the seed products are absent). The dev API still carries the old scene-engine, so the too-short-wall save path is not part of the spec.

## Deviations and decisions
1. **`category-roles.json` and the seed metadata were NOT edited** (spec 3 asked for it). `category-roles.json` is byte-pinned (`SEED_IMPORT_PINS.categoryRolesSha256`
   and `...StableSha256`, embedded in `seed-data.ts`) and `seed-v2-metadata.json` is pinned too; changing either means re-pinning, which I was told not to do.
   Consequences: (a) existing DBs get the narrowed rules from the migration; (b) a FRESH seed import into a DB would still create the 5 beds in
   `yatak-basligi` (the migration runs before the import; the importer accepts them because the narrowed headboard rule still allows FLOOR) - they would be
   non-mountable but wrongly categorised until the migration's move is repeated; (c) `catalog_source_models.category_slug` (import provenance) keeps the original slug.
   No pin or metadata check conflicts (verified by the new sync test and the unchanged catalog-manifest suite). The live import (05b-05e) has not run, so the
   re-pin decision (put the beds into `yatak` in the seed metadata and role table in one controlled re-freeze) belongs to the seed owner; STOP point reached for that part only.
2. Consequence of 1: the sync test asserts against the frozen v2 JSON and the pinned metadata/role table instead of "role table: yatak-basligi has no wall mount".
3. Wall guard scope: `needsVariant` hides the wall option in `MountSwitch` (not disabled with a reason); deep/tall are disabled with a reason. `noWall` in
   `wallMountRefusal` is computed only when walls are passed in (width filter), the switch keeps its own positional `nearestMountWall` check.
4. `tooTall` is `height > ceiling - 0.6` with the comparison made inclusive of float noise (a 2.10 m unit under 2.70 m is refused).
5. `setRoom` still returns a new scene object every time (unchanged existing behaviour: `dirty: true`, relevel always rebuilds); the identity guarantee is
   `reprojectWallItems`/`repairDetachedWallItems` themselves.
6. Bundles (`addBundle`) keep their own WALL placement code (spec only named the `addItem` path).
7. `docs/tasks/catalog/CV2-12-mount-placement-ux.md` section 8 and 12 were adjusted for the Q8-Q12 answers.
8. Not done (as instructed): rows 7-19 of the audit (12d), chooser (12c-2), server fan-out (12b-2), faces (12e), stand-less TV swap (12g).
9. No `prisma generate` was needed or run.

## Open questions
- Re-pin of the seed metadata/role table so that a fresh import also creates the beds in `yatak` (deviation 1): who and when?
- The running dev API (3100) must be restarted to load the rebuilt scene-engine before the owner retests the resize warning path (BLOCK vs WARNING for a too-short wall).
- `WALL_VARIANT_CATEGORIES` (televizyon, monitor): is `monitor` meant to hide wall mount too? (Monitors have the same stand problem; kept for consistency.)
