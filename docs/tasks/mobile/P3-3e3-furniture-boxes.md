# P3-3e-3 — furniture boxes in the home views

Status: spec, rev 1 (2026-11-15), for architect review.

The home overview (`HomeOverview.tsx`) and the classic home 3D (`HomeDollhouse.tsx`; the phone shows both in a WebView
through `EmbedHomeView.tsx`) draw room shells and stairs only. The owner wants each room's contents as simple boxes. This
slice is the captured-box half of P3-3e §8.4 items C5/C9 and of the row "Home 3B: contents" in P3-open-items.md. It does
not replace §8.4: the placed items of a design (C5, product sizes from the catalogue) stay a later slice (S4 below).
Vision §4 binds it: level view = walls with items as proxies, building view loads no interiors, phone floor 30 fps.

## 1. What exists today (verified in the code)

| Source | Shape | Reaches the home views today? |
|---|---|---|
| `RoomDocument.capturedObjects` (scene-schema `CapturedObjectSchema`) | `id`, `category` (taxonomy key), `rawCategory?`, `anchor?`, `source?` (ROOMPLAN, DETECTOR, MANUAL), `width`, `depth`, `height`, `position {x,y,z}` in the room frame, `rotationY`, `visible`, `userCorrected`, `colorHex?`, `generatedModel?` | No. Only a stair-box slice. |
| Home read `GET /homes/:id` (`HomesService.get`, `roomGeometries`) | A JSON subquery keeps captured objects whose category contains "stair" and returns `stairObjects` (category, size, position, rotation; no id). The rest of the document is never loaded. | Stairs only. |
| M9 proposal v1 (`apps/worker/src/room-match/proposal.ts`, `RoomMatchRun.proposal`) | `{version, roomId, docHash, pass, entries[]}`; entry: `capturedId`, `tier`, `candidates[<=3]` (`productId`, `score`, `sizeDeltaCm`, `fits`), `generic?`, `reasonCode`. No product name, size or colour. | No. See §5. |
| Design scene (`Design.scene`) | `items[]` (id, `productId`, `position`, `rotationY`, `anchor`, `origin`, `params`, `config`), `capturedEdits[]` (`capturedId`, `hidden`, `colorHex`, `move`, `replacedByItemId`) | No. |

Details that shape the design:

- `position.y` is the box BOTTOM (`capturedObjectBox` adds `height / 2`; M9-4 §11.7 confirms it). Size is bounded by the
  room DTO: 0.05..10 m per side, category at most 40 characters.
- The cap of 150 objects exists only as `@ArrayMaxSize(150)` on the room input DTO. The zod array has no maximum, so the
  read path needs its own cap.
- `effectiveCapturedObjects(room, scene)` (scene-engine `capturedEdits.ts`) is what the editor draws: a hidden object
  disappears, a moved one moves, an object with a live `replacedByItemId` is dropped. Raw `capturedObjects` would bring
  back boxes the owner hid or replaced.
- The M9 proposal is a suggestion. On branch `feature/m9-5-editor` (not merged) an applied match becomes a design item
  with `origin: 'MATCH'` plus `capturedEdits[].replacedByItemId`. The server route `POST .../match/apply` only claims the
  apply; the editor writes the items. PR #152 (`feature/m9-5-matcher`) merged `GET /rooms/:roomId/match`.
- `GET /rooms/:roomId/match` is per room, 404 `MATCH_DISABLED` unless `ROOM_MATCH_ENABLED` and the ROOM_DETECTOR feature,
  `no-store`, throttled, and `stale` when `md5(document)` moved. The proposal can be 235 KB. It is the wrong feed for a
  17-room overview.
- Placed items carry a `productId` only. Their box size comes from the catalogue (`itemDims`, `effectiveProduct`).
  Without loading a GLB the bounds are `Product.width/depth/height` or asset bounds, joined on the server.
- Version keys: `lockRoomHome` bumps `home.updatedAt` on room update and remove (its two call sites in `rooms.service`). The captured-object
  retype path writes the room with `tx.room.updateMany` and never calls it. `home.updatedAt` is therefore NOT a valid
  version of the contents; `rooms.updated_at` is (the purge in `generated-models-purge.ts` sets it by hand).
- The public share view (`sharing.views.ts`, `toPublicRoom`) is an allow-list that omits `capturedObjects`. Homes are
  `@CustomerOnly` and owner-scoped.
- `HOME_LIMITS` (homes.rules): 20 levels, 200 spaces. The 100 kB limit (`body-parsers.ts`) caps REQUEST bodies only.
  Responses are not capped; Caddy applies `encode zstd gzip` (infra/Caddyfile).

## 2. Data source and API

| Option | For | Against |
|---|---|---|
| A. Scan boxes with the latest design's edits applied (recommended) | Works for every captured room today; edits keep the view true to the editor; one cheap query | Placed products are not shown until S4 |
| B. Raw scan boxes | Simplest | Shows hidden and replaced objects; contradicts the editor |
| C. Matched products (proposal) | Looks like the finished room | Flag-gated, per room, unconfirmed suggestions, stale by docHash |
| D. Placed items of the design (§8.4 C5) | Final truth after M9 apply | Needs catalogue size joins; later |

Recommendation: A for v1, D as S4. C is not used (§5). Boxes are the stand-in for objects that have no product yet.

**Endpoint, not a bigger home read.** Add `GET /homes/:id/contents?levelId=<uuid>`, modelled on
`GET /buildings/:id/footprints` (`ETag`, `Cache-Control: private, no-cache`, 304 on `If-None-Match`, reuse `etagMatches`).

| Reason | Detail |
|---|---|
| Vision §4 | Fetched per level, only in the level and room stages; the outside stage never asks |
| Home read stays small | `GET /homes/:id` is read by every page and keeps `staleTime` 60 s; contents would ride along on each refetch |
| Correct version key | ETag = hash of `homeId`, `levelId`, each placed live space's `rooms.updated_at`, and the latest live design's id, `version` and `updated_at` per room. Computed from a light query first, as `footprints` does |
| Refresh | Key `['homes', id, 'contents', levelId]` with `staleTime: 0`: the home and room mutations in `homes.api.ts` invalidate `['homes']`, but a design save in the editor does not (checked: only tests invalidate it), and that is where a hide is recorded. Every entry into the level or room stage refetches; a 304 costs nothing |

Response (metres rounded to 1 cm, radians to 3 decimals, short keys):
`{ levelId, truncated, rooms: [{ spaceId, objects: [{ i, c, x, y, z, w, d, h, r, k? }] }] }` with `i` = captured id,
`c` = category key, `x y z` room frame, `y` = bottom, `k` = `colorHex`. `y` is the bottom, not the centre, because that is the schema's and M9's convention (M9-4 §11.7).

Server steps: placed live spaces of the level of the caller's home (404 as `homes.get`) → JSON operators for
`document->'capturedObjects'` (no full parse, as `roomGeometries`) → latest live design per room by `updated_at` desc
(`useOpenRoom`'s rule: newest `updatedAt`; `DISTINCT ON (room_id)`) with `scene->'capturedEdits'` and the ids of `scene->'items'` (for the
stale-replacement rule) → the shared pure function `homeContentsOf` (§3) → cap. Items are not returned in S2.

Size: about 130 B per object with short keys (about 165 B at full precision, measured on a sample), so 17 rooms x 150
objects is about 330 kB raw in the worst case and about 100 kB for one 5-room level. Realistic rooms hold 20 to 40
objects. Per-level cap: 400 boxes, largest volume first (ties by id), `truncated` counts the rest; at most about 52 kB raw
per level. Compression ratio is not measured.

**Privacy.** Categories describe a person's home. Owner-only (`@CustomerOnly`, `userId` in the query), `private` cache,
never added to `toPublicRoom` (a test pins the allow-list), no categories in logs or analytics, the ETag hashes ids and
timestamps only. Objects the view never draws (ceiling lights, structure, openings) are dropped on the server, so they
never leave it. DETECTOR boxes are already stripped at save without the DETECTOR consent (`rooms.service`).

## 3. Engine (`packages/scene-engine/src/homeBoxes.ts`, pure, no three.js)

1. `homeContentsOf(objects, scene?)`: applies `effectiveCapturedObjects` when a scene slice is given, then the skip rules.
   Shared by the API (slimming) and the web (defence in depth).
2. `homeBoxes(ctx: DollhouseRooms, contents, { maxBoxes = 400 })` → per room `{ spaceId, levelId, count, centres,
   sizes, yaws, colours (Float32Array), ids }` in the HOME frame. `ctx.rooms[i]` and `ctx.spaces[i]` are index-aligned, so the
   floor polygon and the dollhouse transform come from the same memoised `overviewRooms(home)`.
3. Frame: centre = `spaceToHome({ ...room.transform, elevation: 0 }, room.transform.y, [x, z])`, then
   `y = room.transform.y + position.y + height / 2`. Yaw = `room.transform.rotationY + object.rotationY` (the `rotateY`
   convention is three's Y rotation). A corner test pins this against `spaceToHome`, with a rotated room.
4. Skipped, each counted in `skipped`: `visible: false`; role `structure`, `opening` or `surface` from
   `getCaptureKeyDef(toCaptureKey(category, undefined, rawCategory))` (stairs, columns, doors and windows are drawn
   elsewhere); anchor `CEILING` via `effectiveAnchor` (lights, ducts); non-finite or zero size; footprint under 0.1 m on both
   sides; centre outside the floor polygon by more than 0.5 m (`pointInPolygon` plus edge distance); a box with
   `position.y` above the ceiling. Kept: `fixture` role (kitchen runs, built-in wardrobe), WALL anchors (they float, as
   scanned), `unknown` (neutral tone). Height is clamped to the room's ceiling height.
5. Colour: `colorHex` when valid, else a tone by the top-level taxonomy parent. No category tone exists today
   (`floorToneHex`/`HOME_BAKE_COLORS` and `roomTone`/`TONE_HEX` are per room kind). Add `HOME_BOX_COLORS` beside
   `HOME_BAKE_COLORS`: seating and beds textile blue-grey, tables and storage wood, kitchen/appliances/bathroom light grey,
   electronics dark grey, decor and plants green, other warm grey. All must contrast with the floor tones; values are tuned
   on the phone.
6. Cut height: no clipping in v1 (open question 2). `options.clipTop?: (spaceId) => number | undefined` stays in the
   signature so the answer can flip without an API change.
7. Determinism and cost: sorted by volume then id; 17 x 150 objects in under 5 ms on a desktop (asserted loosely).

## 4. Web

**Overview.** Per drawn room, one `InstancedMesh` of a shared unit box, mounted inside that room's `room:${spaceId}`
group (the group has no transform of its own, so home-frame matrices are right). Reasons: `look()` already applies the
room's dim, alpha and render order to everything under `room:${spaceId}`, and the rooms of a level are drawn one by one only
in the level and room stages (stage `out` bakes whole levels), so "no boxes outside" follows from the structure.

| Topic | Rule |
|---|---|
| Material | One `MeshStandardMaterial` per room (white, `instanceColor` carries the tone); `look()` mutates colour and emissive per material, so a shared one would dim every room alike |
| Dim | The other rooms dim in the room stage; to be checked on the device that `instanceColor` dims like the walls |
| Cut | `look()` gets a small change: `userData.noCut` skips only the room's cut plane and keeps the level band (`noClip` would drop both). Tested in `HomeOverview.test.tsx` beside the `look()` tests |
| Picking | `raycast={() => null}` as `CapturedBox` does; no pointer handlers; no fade registration. Without it R3F still raycasts every instance and boxes would mask the floor pick |
| Shadows, culling | `castShadow=false`; `frustumCulled={false}` (the instance bounds are not the unit box) |
| Stage | A new stage fraction `contents` on `StageTarget` (1 in level and room, 0 in out), mixed in `lerpStageTarget` and multiplied into the box alpha as `closing` is for the shell: the level alpha stays 1 in `out`, so it cannot fade them. Asserted in `overviewStage.test.ts`. Only the chosen level (and a departing one while it slides) |
| Memo | `useMemo(homeBoxes(overviewRooms(home), contents))`, keyed on the rooms, the query data (react-query structural sharing keeps its identity on a 304) and the level. Dispose each `InstancedMesh` and material on key change and unmount |
| Kill switch | `?boxes=0` turns them off (for the A/B fps check) |

**Classic dollhouse.** New optional prop `contents`. Only the web page's 3D tab (`HomeDetailPage`) passes it; the stair editor (`StairEditorPanel`) and the embed's `editor=1` path pass none. Its fetch follows the page's chosen level, not the overview stages. In `Scene`, per shown room of the
chosen level only, the same instanced mesh as a sibling of `RoomMesh`, outside `WallGroup`, so it never fades or clips. Boxes
stand full height. Lower levels of `upTo` get none.

**Data hook.** `useHomeContents(homeId, levelId, enabled)` in `homes.api.ts`; `enabled` only when the stage is level or
room. Browser HTTP caching plus `no-cache` gives the conditional GET. Failure shows no boxes and nothing else.

**fps budget.** At most 400 boxes per level, 12 triangles each (4 800 triangles, the size of the §3 shell budget), one draw
call per room with boxes, `frameloop="demand"` unchanged. Measure: today no home view has a meter (`PerfMeter` is mounted
only by `EmbedHost`, `RendererInfoProbe` only in the editor `Viewport`). The app opens `/embed/home/:id?v=<updatedAt>` with a
fixed path (`homes/[id]/3d.tsx`), and the browser fallback redirects and drops the query, so `?perf=1` cannot reach the embed.
S3 therefore mounts both on `HomeDetailPage` under `?perf=1` and the owner measures in Safari on the phone (the overview is
there too); an in-app measurement needs a dev passthrough in the app (not in this slice). Gate as CV3-02: Low Power Mode p50 >= 29 and p10 >= 25; normal mode p10 >= 45; three 20 s windows while
orbiting the level stage of the 17 x 150 stress data; record calls and triangles. Compare `?boxes=0`. Playwright (WebGL,
as `cv220-20b.spec.ts`) asserts calls +1 per room and triangles <= 12 x cap.

## 5. Interface to M9 (a proposal M9 can accept or change)

Key: `CapturedObject.id` (= `capturedId` in the proposal and in `capturedEdits`). Nothing in this slice writes M9 data.

| Need of the home view | Where it would read it | Status |
|---|---|---|
| Is the scanned box still there? | design `capturedEdits[capturedId]`: `hidden`, `replacedByItemId`, `move`, `colorHex` | Read in S2 (A) |
| Which product replaced it? | design item `replacedByItemId`: `productId`, `position`, `rotationY`, `origin` ('MATCH') | S4 |
| Box size of that product | `Product.width/depth/height` (stretch from `params`) | S4, server join |
| Box colour of that product | a hex per product. None exists for objects: `Product.colours` is a string list, variants have `colourHex`; `product_image_vectors.lab` is matcher-only | Ask M9 whether the API may expose one |
| Suggestion not yet applied | proposal `tier` (v1: CHOOSE, GENERIC, KEEP; branch adds AUTO with `autoBasis` 'size' or 'photo', `autoAmbiguous`, `autoLoose`, set by `ROOM_MATCH_SIZE_AUTO_MODE`), `candidates[0].productId` | Not read: unconfirmed suggestions are not shown in the home |

Question for M9: once the editor applies a match, is the design the only place that records it? This spec assumes yes.

## 6. Slices (each testable alone)

| # | Content | Tests |
|---|---|---|
| S1 | `homeBoxes.ts`, `homeContentsOf`, `HOME_BOX_COLORS`, barrel export | Vitest: frame and yaw against `spaceToHome` (room rotated 90 and 37 degrees, elevation > 0); skip table, one case per rule; edits (hidden, replaced, stale replacement, move); cap order; `clipTop`; determinism |
| S2 | API `GET /homes/:id/contents`, DTOs, OpenAPI, ETag. OpenAPI and api-client regeneration run outside this shared worktree (§8.4 rule) | Vitest with a mock db as `homes.service.spec.ts`; e2e on this worktree's own e2e DB, never a shared or live one: 404 foreign home and foreign level, 304, ETag moves on retype (no home bump), on a design edit, not on another level; `toPublicRoom` pin; size test for 17 x 150 under cap |
| S3 | Web: hook, overview and dollhouse meshes, `look()` noCut, `?boxes`, perf mounts, strings if any | Component tests with the mocked canvas (as `HomeOverview.test.tsx`): mesh count, names, no pointer props, `raycast` null, disposal; stage test in `overviewStage.test.ts`; Playwright WebGL calls/triangles |
| S4 | Design items: server joins catalogue size, items as product boxes; later tone from product | After M9 apply is on main; own spec |

Fixtures: `evimStairHome.json` has 9 rooms on 2 levels and NO captured objects or stair objects, so S1 needs
`__fixtures__/homeContentsFixture.ts`: deterministic synthetic objects (seeded, labelled synthetic, no owner data) placed in
`evimStairHome` rooms, plus a 17 x 150 stress builder. `evimStairBoxes.json` (real stair boxes, `structure.stairs`) is the
"must be skipped" case. The mobile salon scan is a raw CaptureResult (needs `normalizeCapture` from `apps/mobile`) and is not
pulled into scene-engine.

Owner device steps (Turkish), after S3:

1. Telefonda eve girin, "3B"ye dokunun. Dışarıdan görünümde hiç eşya kutusu olmamalı.
2. Bir kata dokunun. Odaların içinde gri, ahşap ve mavimsi kutular görünmeli; duvarlar alçak kalmalı.
3. Bir odaya dokunun. Diğer odaların kutuları soluklaşmalı; kutulara dokununca oda seçimi bozulmamalı.
4. Düzenleyicide bir eşyayı gizleyip kaydedin; 3B ekranını kapatıp yeniden açın: o kutu görünmemeli.
5. Bir eşyanın türünü değiştirin (ör. koltuk), 3B'yi yeniden açın: renk tonu güncellenmeli.
6. Kaydırarak döndürün (orbit), 30 saniye: akıcı mı? Düşük Güç Modu açıkken tekrarlayın.
7. Safari'de `/homes/<id>?perf=1` açın (uygulama içi WebView'da yapılamaz); p50 ve p10'u, sonra `&boxes=0` ile aynısını not edin.
8. Paylaşım bağlantısıyla açılan odada eşya türleri görünmemeli.

## 7. Open questions for the owner (answer in one word)

1. Recommendation **Evet**: boxes show the scan as you left it in the editor (hidden and replaced objects not shown)?
2. Recommendation **Evet**: boxes stand at their real full height above the low walls (a 2 m wardrobe pokes above a 0.5 m
   wall; Rev 3 asked for the contents to be fully visible, cutting them at wall height contradicts it)?
3. Recommendation **Evet**: boxes only on the chosen level, none on the dimmed levels below?

## 8. Self-critique: what I could not verify

- No fps, size or compression number was measured; the 130 B per object is hand-built from a sample, and captured id
  length is assumed to be at most a UUID.
- Whether `instanceColor` dims correctly under `look()`, and whether an `InstancedMesh` fades without sorting
  artefacts (no `InstancedMesh` exists in `apps/web` today). A spike belongs at the start of S3.
- That `position.y` already includes a raised floor under a raised area; I did not test a scan with one.
- What fraction of captured categories fall in each tone group, and the final colours.
- How `lerpStageTarget` states interact with the room group being drawn only when `renderLevels` says so; the first
  frames of a stage change may pop the boxes in.
- How the phone's 3B screen learns of a design-only change: the app reloads the WebView when `home.updatedAt` moves
  (`?v=`), a design save does not move it, so the owner reopens the screen (steps 4 and 5). Safari fps may differ from the
  in-app WebView. The web `api()` wrapper sets no `cache` option, so the conditional GET should work; not run.
- `feature/m9-5-editor` is unmerged and may still change; §5 reads its tests and DTOs, not a release.
- I did not run any test, query or server; all facts come from reading code and `git grep`.

### Decisions taken by the RoomPlan window (2026-11-15; the owner tests after everything is built and can overrule)
All three recommendations of §7: boxes show the scan as the latest design left it, stand at full height, and only on the chosen level.

