# CV3-01a — Independent architect review

Reviewed: `CV3-01a-contracts.md` rev 1 (2026-10-29) against `main` 5db35a3 (worktree HEAD a8920a0, docs only on top).
Parent plan CV3-00 rev 3 is owner-approved and not reopened here. Prior review: `CV3-00-architect-review.md`.

## Verdict: APPROVE WITH CHANGES

The direction is right: stable edge ids, an item-keyed dims seam and one generic guard close F1, F2 (the identity
part) and F5. I checked the CCW permutation (`reversed edge j = input edge (n-2-j) mod n`) and it is correct. Rule 6
(re-anchor) is correct. Rule 3 (the opening-id rule) is correct.

The spec does not yet meet its own central claim, "ids survive the real edit paths". Today's rectangle resize
silently re-binds them (finding 1). The dims inventory misses every path that sizes items from the product object
rather than from `ProductDims` (finding 2). Fix 1 and 2 before implementation. Findings 3 to 6 need concrete text
in the spec. Findings 7 to 9 are small.

| # | Severity | One line |
|---|---|---|
| 1 | BLOCKING | Rectangle resize rebuilds the polygon from the min corner, so carry-by-index rotates every wall id (and today already moves openings and attached interior walls). |
| 2 | MAJOR | The dims inventory misses the product-object geometry paths (`geometricSize(product)`, `HeightProduct`, `recessRootGeometry`, `heightMap`): the 2D plan, clearance outlines, mesh, wall pinning and surface support would use template sizes. |
| 3 | MAJOR | With `forbidNonWhitelisted: true`, every new request field (`sceneCapabilities`, `wallIds`) gives 400 on an older API. Rollback and deploy order are unaddressed, and the rollback note covers scenes but not room `wallIds`. |
| 4 | MAJOR | Turning the flag off after CV3 content exists makes every save of those designs fail with 422. The flag needs C1-style "unchanged is allowed" semantics. |
| 5 | MAJOR | Several writers bypass `buildDocument`'s "always returns ids" (copy, retype, templates). Minting flips capture rooms to PENDING. The public share drops `wallIds`. `POST /rooms/:id/wall-ids` semantics are underspecified. |
| 6 | MAJOR | Referential rules in the Zod `superRefine` turn every scene filter or stored-scene parse into a hard failure. Example: public share filters items, then `SharePage` re-parses the result. |
| 7 | MINOR | Topology rule "delete edge = delete its end vertex" keeps the deleted edge's id on the merged edge (a silent re-bind). The side A/B definition conflicts with the code's `axis.normal`. |
| 8 | MINOR | Guard inventory: `POST /designs` carries no scene. The web must route the new 409 separately from `VERSION_CONFLICT`. Answers to open points 1 to 3. |
| 9 | MINOR | Payload worst case is the 200-item paid plan, not a "typical" scene. The 15-placement free quota counts every module. P3-0 also changes `buildDocument`. Test-plan additions. |

---

## 1 — BLOCKING — Rectangle resize re-binds wall ids by rotating the vertex order

### Evidence
- **Any 4-vertex axis-aligned polygon counts as a rectangle.** `DimensionsTab.tsx:97-100` (`isAxisAlignedRect`)
  accepts any such polygon, whatever its start vertex.
- **The save always rebuilds it from the min corner.** `DimensionsTab.tsx:157-171` sends
  `[x0,z0],[x0+w,z0],[x0+w,z0+d],[x0,z0+d]`.
- **Not every rectangle is stored in that order.**
  - Captured rooms are made CCW on the device, from RoomPlan's arbitrary start vertex
    (`apps/mobile/src/capture/normalizeCapture.ts:264-268`).
  - Polygon-configurator rooms start at the user's first click (`RoomConfiguratorPage.tsx:123,145`).
  - Only `CONFIGURATOR_RECT` rooms and the seed templates are canonical (`seed/rooms/*.json`, all starting `[0,0]`).
- **What rule 4 then does.** The vertex count is unchanged, so ids carry by index. Every id moves k walls round
  the room, and no error is raised. That is the exact "silent re-bind" the ADR forbids.
- **The same rotation already affects today's data.**
  - The resize PATCH does not re-send `openings` (`DimensionsTab.tsx:226-235`), so `rooms.service.ts:217-219` keeps
    them by `wallIndex` on the rotated walls.
  - `reanchorStructures` maps attached interior walls by index (`structures.ts:236-242`).
- **Rules 4 and 5 are ambiguous in order.** Suppose an old client re-sends the same room CW, without ids:
  - carrying by *input* index, then permuting, gives wrong ids;
  - the input edge k of the reversed polygon is not the stored edge k.

### Change
1. Add to 01a's web scope: the rectangle path in `DimensionsTab` must keep the stored vertex order. Scale each
   vertex about the min corner (`x' = x0 + (x − x0)·w/W`, same for z) instead of rebuilding. This also fixes the
   opening and interior-wall hop. Say so in the spec, since it changes current behaviour.
2. Rule 4 carries by index on the **normalised** polygon (after `ensureCounterClockwise`), compared with the stored
   CCW polygon. Rule 5's permutation applies only to ids the client sent (rule 3). State the order of operations in
   `normaliseRoomPolygon`.
3. Optional, cheap and not heuristic: in rule 4, when the count changed, keep the id of any edge whose two endpoints
   are unchanged within 1e-6 m in the input frame. That frame is before the re-anchor shift; old clients edit the
   stored coordinates. This keeps untouched walls through a vertex insert by an old client.
4. Correct the "Why ids survive" paragraph. Add tests:
   - resize a captured rectangle stored in non-canonical order: ids, openings and attached walls stay on the same
     physical walls;
   - re-send a CW polygon without ids.

## 2 — MAJOR — The item-dims inventory misses the product-object geometry paths (F1 not fully closed)

### Evidence
§2 counts `Map<productId, ProductDims>` lookups. Many sizes, however, come from the product **object** through
`geometricSize(product)` or a `HeightProduct`. Those bypass `ProductDims` entirely. The table below lists the sites
§2 does not mention.

| Site | Use |
|---|---|
| `apps/web/src/editor/FloorPlanView.tsx:247-256` | The 2D plan footprint (`geometricSize(p)`) |
| `apps/web/src/editor/three/MeasurementOverlay.tsx:192-195` | Clearance outlines |
| `apps/web/src/editor/three/Viewport.tsx:146` | Passes the product to `PlacedItemMesh`. §2 names only one lookup in the mesh; it has more (`:205`, `:284`). |
| `packages/scene-engine/src/mountRules.ts:105-115` (`pinFixedItems`, keyed `products[item.productId]`) and `:57`, `:90`, `:95` | Wall and rail height pinning from `geometricSize(product).height`. It runs at load (`editor.store.ts:1536`) and after a room edit (`:2925`). |
| `buildPlacedItem.ts:24`, `three/MountSwitch.tsx:82`, `three/fixtureLights.ts:25` | `geometricSize(product)` |
| `validateScene(..., { recessRootGeometry })` (`validation.ts:184`, `:388`) | A second productId-keyed map, built by `recessRootGeometryMapOf` (`editor.store.ts:575-579`) from `recessRootGeometryOf` (`productDims.ts:80`) |

There is also a correctness gap in `heightMap`. `productDimsOf` copies the asset's `heightMap`
(`productDims.ts:66`), and surface support reads it (`surfaceSupport.ts`, `snap.ts:15,58`). A template's map
describes its default size. A configured module at another height would therefore report the wrong top to CV2-08
guests. The spec mentions "measured-bounds fields" but not `heightMap`.

### Change
1. Define the seam as an **effective product per item**, not only per-item `ProductDims`:
   `itemProduct(item, product)` returns the product with `width/depth/height` from `config`, asset bounds cleared,
   and `heightMap: null`. Then derive `itemDims = productDimsOf(itemProduct(...))` and
   `itemRootGeometry = recessRootGeometryOf(itemProduct(...))`. Every listed site uses one of these three. The
   engine signatures then take a lookup `(item) => ProductDims`, or a map keyed by item id built once per evaluation.
2. Add a repo test that fails on `products[<x>.productId]`, `.get(<x>.productId)` or `geometricSize(` in
   `packages/scene-engine/src` and `apps/web/src/editor` outside an allowlist. The allowlist covers name, price,
   category and anchors. This keeps the inventory true after 01a.
3. Extend the parity test:
   - the 2D plan footprint;
   - `pinFixedItems` height for a WALL-anchored configured item;
   - surface-support height on a configured host (no stale `heightMap`).
4. Optional and cheap now: F2 change 2 excludes run-owned items from `reprojectWallItems`, `repairDetachedWallItems`
   and `pinFixedItems`. `runId` lands in this schema, so add the three `if (item.runId) return item` guards here.
   The movers then never see a half-state.

## 3 — MAJOR — Forward compatibility: new request fields are rejected by an older API

### Evidence
- **Unknown request fields are rejected.** The global `ValidationPipe` has `whitelist: true, forbidNonWhitelisted:
  true` (`apps/api/src/main.ts:29-32`). An unknown body property is a 400.
- **New clients against an API below 01a get 400 on every call.** This covers:
  - a web bundle sending `sceneCapabilities` on `PUT /designs/:id` and `POST /designs/:id/check`;
  - the editor sending `wallIds` on `PATCH /rooms/:id`;
  - a mobile build sending `wallIds` on capture.

  Two cases hit this:
  - an API rollback while a newer bundle is cached, which is the very case the guard exists for;
  - a client deployed before the API.
- **§6 says the editor sends `SUPPORTED_SCENE_CAPABILITIES` on every write, empty in 01a.** If it sends `[]`, every
  save on a rolled-back API fails. Native mobile builds cannot be recalled.
- **The rollback note covers scenes only.** An older API's `RoomDocumentSchema.parse` strips `wallIds`
  (`rooms.service.ts:216`, `:342`). The next room write then stores the room without ids. After re-deploy, rule 8
  mints new ids, and every `wallId` reference in every design of that room detaches. Share copy on an older API
  also strips `config` (`sharing.service.ts:234`). `duplicate` copies raw JSON and is safe (`designs.service.ts:319`).

### Change
1. Choose one and write it down:
   - (a) The web omits `sceneCapabilities` while its list is empty, and omits `wallIds` when it has none.
     Deploy order is API → web → mobile, and the deploy runbook states it.
   - (b) Carry capabilities in a header, `X-Scene-Capabilities`. It is not subject to DTO whitelisting, works the
     same on every scene endpoint (including the future AI-apply), and an older API ignores it.

   I recommend (b) for capabilities and (a) for `wallIds`.
2. Extend the rollback note: "no API rollback below CV3-01a once any room has `wallIds` or any design has a gated
   key". Give the reason (room ids are stripped and re-minted, and references detach).
3. Mobile: `wallIds` on capture is sent only by builds released after 01a is live (P3-2). Record this as a P3-2
   precondition.

## 4 — MAJOR — Flag-off semantics would make designs with CV3 content unsaveable

### Evidence
- §7 rejects **any** submitted scene that uses CV3 fields with 422 while the flag is off.
- The plan uses the flag as the kill switch: "Live deploy of half-built features: flag off" (CV3-00 risks table).
  It will therefore be switched off after users have kitchens.
- From that moment every save of those designs fails. That includes autosave of unrelated edits, the dry-run
  `check` (used before an inquiry), and the share flows that call `evaluate`.
- The codebase already has the right precedent:
  - C1 "an item kept with its stored product and anchor stays saveable after a rule narrowed"
    (`designs.service.ts:249-250`);
  - surfaces and opening products check only changed references (`:186-192`, `:220-224`).

### Change
1. While the flag is off, reject only **new or changed** CV3 content. Allowed:
   - an item whose `config`/`runId`/`slot` deep-equals the stored item with the same id;
   - runs that deep-equal stored runs;
   - removals.
2. `check` never returns 422 for unchanged stored content.
3. The editor keeps declaring the capability whatever the flag. It hides the CV3 UI when off, but keeps and saves
   the fields.
4. Add a test: the flag was on, a kitchen was saved, the flag goes off, an unrelated edit autosaves and returns 200,
   and a resize of a module returns 422.

## 5 — MAJOR — Minting and room-write paths are not all covered, and the "ensure ids" endpoint needs exact semantics

### Evidence
- **"`buildDocument` always returns ids" misses three writers.**
  - `copyDocument` spreads `...document` (`rooms.service.ts:469-479`). Once `wallIds` is in the schema it **copies**
    the ids, contrary to rule 1, unless code is added.
  - `retypeCapturedObject` re-parses without `buildDocument` (`:342`). That is fine, but it does not lazily mint.
  - Bootstrap templates are upserted from `seed/rooms/*.json` with a canonical comparison
    (`bootstrap/roomTemplates.ts:65-75`). A backfilled template is rewritten on the next boot.
- **Minting changes the capture fingerprint.** It is computed over the whole document
  (`captureChecks.ts:62`, compared at `rooms.service.ts:281-285`). Lazy minting on a capture room, or
  `POST /rooms/:id/wall-ids` implemented through `update`, sets `captureStatus = PENDING` and enqueues a capture
  check. The user then sees a "check" badge for a change they did not make.
- **The public share drops the ids.** `toPublicRoom` is an allowlist (`sharing/sharing.views.ts:28-36`) and does not
  include `wallIds`. Shared kitchens (03/05) could not resolve their runs.
- **The endpoint requires `baseUpdatedAt`**, "concurrency like PATCH". That produces needless 409s for an idempotent
  operation. The spec also does not say:
  - that a room which already has ids must not be written;
  - that the editor must refresh `['room', id]` and the store from the response. Otherwise the next
    `DimensionsTab` save, which sends the cached `updatedAt` (`DimensionsTab.tsx:229`), gets `ROOM_CHANGED`.

### Change
1. **Decide that wall ids are room-scoped and that copy preserves them.** Ids are not database rows (opening ids
   are, hence their remap). Every reference is scoped through `design.roomId`. P3 would use `(spaceId, wallId)`.
   Preserving them removes a remap step for every wall-ref field (kitchen runs, CV2-10, future) in share copy.
   If minting on copy is kept instead, `copyDocument` and the 01b share-copy remap must both be listed.
2. **Define `POST /rooms/:id/wall-ids` as "ensure":**
   - if ids exist, return 200 with no write and no `updatedAt` change;
   - otherwise mint, and write with the usual `updatedAt` compare-and-set (`rooms.service.ts:287-288`);
   - on CAS failure, re-read once and return the ids if they are now present, else 409;
   - `baseUpdatedAt` is not required;
   - no capture re-check is triggered;
   - the web applies the response exactly as `useRetypeCapturedObject.apply` does (`editor.api.ts:204-208`).
3. **Exclude `wallIds` from `captureFingerprint`'s room comparison**, or compare the fingerprint of the document
   without `wallIds`. Test that minting does not set PENDING.
4. **Templates:**
   - the backfill CLI skips `isTemplate` rows; templates get ids only when copied into a user room through
     `create`;
   - the CLI writes with the same `updatedAt` compare-and-set, never blind;
   - its dry-run reports skipped templates.
5. **Add `wallIds` to `toPublicRoom`**, and to P3's `GET /homes/:id` room payload (coordinate with roomplan).

## 6 — MAJOR — Referential rules in Zod make filters and stored-scene parses fail hard

### Evidence
- **Stored scenes are re-parsed on every read.** This happens in `designs.service.ts:458` (`view`, every GET and
  list), `:248`, `:302`, and `sharing.views.ts:14`.
- **The public share builds a subset scene.** `publicShare` filters items by published product
  (`sharing.service.ts:124`). `SharePage` then re-parses the subset with `SceneDocumentSchema.parse`
  (`apps/web/src/pages/SharePage.tsx:52`).
- **The new rules can fail on a subset.** "Every `item.runId` names a run", "`slot.hostItemId` names an item that has
  `config`" and reciprocal corners are cross-item rules. Two cases:
  - a host module whose product is taken down is filtered out while its slotted oven is not, so the share page
    throws;
  - any future tightening of these rules turns every GET of an older design into a 500.
- **Today's code treats dangling references as validation issues, not parse errors.** `parentItemId` has no
  schema-level existence check; `surfaceHostOf` and `validateScene` report it.
- **`superRefine` breaks an existing test.** It turns `SceneDocumentSchema` into a `ZodEffects`, and
  `capturedEdits.test.ts:9` reads `SceneDocumentSchema.shape.items`.

### Change
Keep intra-object rules in Zod: `start < end`, unique run ids, `.strict()`, bounds, and "no item has both `slot` and
`parentItemId`". Then choose one of:
- **(a) Recommended.** Move the cross-item rules to `validateScene` as BLOCK issues. These are run existence, slot
  host, reciprocal corners and the 60-item cap. Apply the C1 baseline to stored content. This matches how
  `parentItemId` works.
- **(b)** Keep them in `superRefine`, and add in 01a a pure `filterSceneItems(scene, keep)`. It drops dependants
  (slotted items of removed hosts, and the run-owned items and runs that become inconsistent). `publicShare` and
  every future subset path must use it.

Either way, export `SceneDocumentBaseSchema` (the plain object) for `.shape` users, and fix
`capturedEdits.test.ts`.

## 7 — MINOR — Topology "delete edge" re-binds, and side A/B is ambiguous

### Evidence
- **"Delete edge = delete its end vertex"** removes `v[i+1]`, merging edges i and i+1. Rule 7 then keeps edge i's id
  on the merged edge. So the id of the edge the user deleted survives on a different, longer wall. That is a
  silent re-bind.
- **"`A` is the face on the left-hand normal".** With Y-up and positive rotation about +Y, the left of
  `dir = (cos r, −sin r)` is `(−sin r, −cos r)`. That is the **opposite** of `interiorWallAxis().normal = (sin r,
  cos r)` (`structureOpenings.ts:25-26`). The code already names the faces: `interiorWallFaces(s)[0]` is
  `+normal`, `[1]` is `−normal` (`:50-63`).
- **A rotation of the interior wall by π swaps the faces** and reverses the axis start.

### Change
1. Define "delete edge i" as a collapse: `v[i]` and `v[i+1]` merge into one point, edge i's id is retired, and
   edges i−1 and i+1 keep theirs. Keep "delete vertex" as written.
2. Define `A := interiorWallFaces(s)[0]` (the `+axisNormal` face) and `B := [1]`, in code terms.
3. Note for 03: a structure rotation by about π must swap `side` and mirror `start`/`end` in the runs of the open
   design, or report `RUN_DETACHED`.

## 8 — MINOR — Guard inventory and client handling

### Evidence
- **`POST /designs` takes no scene.** Its DTO is `{roomId, name}` and it saves `emptyScene`
  (`designs.controller.ts:10-13`, `designs.service.ts:134-150`).
- **`duplicate` copies raw JSON** (`:319`), so it never strips.
- **`check` does not write.** Today it uses `parse`, not `safeParse` (`:301`), so an invalid scene gives 500, not 400.
- **The web has one 409 path.** `EditorPage.tsx:80` maps `VERSION_CONFLICT` to `editor.conflict`. Any other 409
  falls through to a generic error, and the autosave loop does not stop.

### Change
1. Remove `POST /designs` from §6. List the endpoints as:
   - writers: `PUT /designs/:id` (save);
   - dry-run: `POST /designs/:id/check`;
   - server-internal and exempt: duplicate and share accept;
   - future: AI-apply.
2. Order in `save`, with each step's response:

   | Step | Response |
   |---|---|
   | Version check | 409 `VERSION_CONFLICT` |
   | `safeParse` | 400 |
   | Room mismatch | |
   | Capability guard | 409 `SCENE_CAPABILITY_REQUIRED` |
   | Flag | 422, under the finding 4 semantics |
   | Surface and opening product checks, quota, `validateScene` | |

   In `check`, use the same order and switch to `safeParse`.
3. Web: handle `SCENE_CAPABILITY_REQUIRED` explicitly. It disables autosave, shows the reload prompt, and is not
   retried. Add a test.
4. **Open points.**
   1. Agree: no geometric matching. Do add the exact-endpoint keep from finding 1 change 3.
   2. Agree with the explicit endpoint, using the finding 5 "ensure" semantics.
   3. Yes, CV2-10 should switch to `wallId` now. Its exact-edge `wallRef` orphans on every wall move
      (`CV2-10-skirting-presets.md:53-68`), and the ensure endpoint covers legacy rooms.

## 9 — MINOR — Payload, quota, P3 coupling, test-plan gaps

1. **Payload.**
   - Existing scenes are bounded only by the plan quota: 200 placements on paid plans (`bootstrap/plans.ts:55,70`),
     plus 150 `capturedEdits`. That is roughly 40 + 22 kB before CV3.
   - The 90 kB test should use that worst case with 60 configured items, not a "typical" scene.
   - If the margin is under about 25 %, set an explicit `json({ limit })` for the design routes in 01a and return a
     clear 413 code.
2. **Quota.**
   - The free plan has `placementQuota` 15 (`plans.ts:40`). `assertUser('design.place', scene.items.length)` counts
     every module and slotted appliance (`designs.service.ts:245`), and `newlyPlacedItems` logs a PLACE event per
     module.
   - This is an owner decision needed before 03. Flag it in §12; 01a needs no code for it.
3. **P3-0 coupling.** P3-0 also changes `buildDocument` (it returns the origin shift, P3-0 §5.2) and the
   create/copy paths. Agree one return type, `{document, shift}`, with ids inside `document`. List `rooms.service.ts`
   as a conflict file, not only `index.ts`.
4. **Missing tests**, beyond findings 1 to 8:
   - `retypeCapturedObject` keeps ids;
   - an old-client PATCH (no `wallIds`) carries ids;
   - two concurrent ensure calls return the same ids;
   - a PATCH racing the ensure call ends with one consistent id set, and the loser gets 409;
   - the backfill CLI is idempotent, uses CAS, skips templates, and its dry-run writes nothing;
   - `ConfigOptions` rejects a 33rd key and keys like `__proto__` (allow only `^[a-z][a-zA-Z0-9_]{0,31}$`).
