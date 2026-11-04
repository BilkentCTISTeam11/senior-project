# CV3-01a — Contracts: wall identity, scene fields, per-item dims, scene-capability guard, feature flag

ClickUp: `z8tj1hrvfb` (parent `z8tj1hrvfa`). Status: **spec rev 2.2, 2026-10-30** — the 01a-2 code and API/security reviews
([CV3-01a-2-code-review.md](CV3-01a-2-code-review.md) C-F1…F12, [CV3-01a-2-api-security-review.md](CV3-01a-2-api-security-review.md)
S-F1…F8), both APPROVE WITH CHANGES, are applied with the orchestrator's decisions (§14); §4, §6, §7, §8 and §9 are
amended. Rev 2.1, 2026-10-29 — roomplan re-check APPROVE (P3-0 at 90d8d1b); its three text
clarifications applied (§3.3 rules 3 and 6, P3 hook). Rev 1 had two independent reviews,
both APPROVE WITH CHANGES: this window's architect ([CV3-01a-architect-review.md](CV3-01a-architect-review.md),
A1–A9) and the roomplan window's P3 architect on Part A (R1–R12, relayed by message). All findings are accepted and
applied (§13). Rev 2 goes back to roomplan for the two Part A blockers. No code yet.
Plan: [CV3-00-custom-furniture-plan.md](CV3-00-custom-furniture-plan.md) §4.2, §5.1, §10 (rev 3, owner-approved).
Source: `main` 5db35a3 (re-checked at a8920a0).

Coordination (2026-10-29):
- **roomplan (P3):** wall identity is not in any P3 spec. P3-0 (branch `feature/p3-0-home-model`, not on `main`)
  adds `scene-schema/src/home.ts`, one export line in `index.ts`, and changes in `rooms.service.ts`
  `buildDocument`; whichever merges second rebases. P3 will record shared-wall links later (§3.9).
- **catalog-v2:** CV2-04 and CV2-10 are spec-only with no branch. CV3-01a builds the one shared guard (Part D);
  CV2-04/CV2-10 will register keys instead of their own 409s, and CV2-10 will use `wallId` instead of exact `wallRef`.

## 1. Scope
In: (A) stable wall ids on `RoomDocument`, including the rectangle-resize fix they depend on; (B) CV3 scene fields;
(C) a per-item effective product (dims) replacing product-keyed size lookups; (D) the generic scene-capability guard;
(E) the `CUSTOM_FURNITURE_ENABLED` flag; (F) payload limits.
Out: Prisma tables, template revisions, admin API (01b); geometry (02); run layout/reflow (03); any CV3 UI.
With the flag off (default) user-visible behaviour is unchanged, except the rectangle-resize fix (§3.2), which also
stops a latent bug where openings and attached interior walls jump to a neighbouring wall.

## 2. Verified current state
| Fact | Source |
|---|---|
| Walls are implicit: wall *i* = `floorPolygon[i] → [i+1]`; no wall id. wallIndex-keyed data: `RoomOpening` (`:71`), `surfaceColors.walls` (`:98`), `PlacedItem` (`:249`), `WallFinish` (`:265`), `CurtainRail` (`:289`). | `packages/scene-schema/src/index.ts` |
| Captured rooms start at the lexicographic-minimum vertex, then `ensureCounterClockwise` may reverse the ring; drawn rooms keep their drawn start. | `apps/mobile/src/capture/normalizeCapture.ts:98-103`, `:264`; `scene-engine/src/polygon.ts:31-34`; `RoomConfiguratorPage.tsx:123` |
| The "Ölçüler" rectangle resize rebuilds the polygon from (minX, minZ), discarding the stored start vertex; per-wall length edits keep the order. The vertex count never changes in the editor. | `apps/web/src/editor/sheets/DimensionsTab.tsx:157-181` |
| `PATCH /rooms/:id` keeps existing openings' `wallIndex` when only the polygon changes (`rooms.service.ts:216-218`) and re-anchors attached interior walls by index (`reanchorStructures`, `structures.ts:236`); combined with the rebuild above, they can land on the next wall today. `buildDocument` reverses CW input without remapping wall-keyed data (`:523-525`) and re-anchors to (0,0) (`:534-537`). | `apps/api/src/rooms/rooms.service.ts` |
| Opening ids are kept only when they name an existing opening (`:700-711`); structure ids are taken from the client (`:244-249`, zod `min(1)`). | same |
| Other room writers: `copyDocument` bypasses `buildDocument` (`:469-481`); captured-object retype; template bootstrap; public share view `toPublicRoom` (`sharing.views.ts:20`). Capture status uses `captureFingerprint` (`captureChecks.ts:62`). | `apps/api/src` |
| The API rejects unknown body fields (`whitelist` + `forbidNonWhitelisted`). | `apps/api/src/main.ts:28-33` |
| Product-keyed size reads: `ProductDims` map lookups (`editor.store.ts` 18, `recessPlacement.ts` 4, `wallReproject.ts` 2, `validation.ts`, `surfacePlacement.ts`, `lighting.ts`, `cost.ts`, `PlacedItemMesh.tsx`, `recessSelectors.ts`), plus product-object paths: `geometricSize(product)` in `FloorPlanView.tsx:247` and `MeasurementOverlay.tsx:192`, the product passed via `Viewport.tsx:146`, `pinFixedItems` (`mountRules.ts:105`), `buildPlacedItem`, `MountSwitch`, `fixtureLights`, `recessRootGeometry` (`validation.ts:184`), and `heightMap` for surface support. | grep on `main`; review A2 |
| Scene writes from clients: `PUT /designs/:id`, `POST /designs/:id/check` (`check` uses `parse`). `POST /designs` carries no scene; `duplicate` and share copy copy raw JSON server-side. Public share filters items (`sharing.service.ts:124`) and `SharePage.tsx:52` re-parses. Every design GET re-parses the stored scene. Unchanged stored state stays saveable (`designs.service.ts:249`). Web handles only `VERSION_CONFLICT` 409 (`EditorPage.tsx:80`). | `apps/api/src/rooms`, `apps/api/src/sharing`, `apps/web` |
| Placement quota: free 15, paid 200 (`PLAN_FREE_USER_PLACEMENTS`). | `apps/api/src/bootstrap/plans.ts:40-70` |
| Body limit: Express JSON default 100 kB. | `apps/api/src/main.ts` |

## 3. Part A — Stable wall ids (ADR, shared with P3 and CV2-10)

### 3.1 Decision
`RoomDocument` gains `walls?: Array<{ id: string }>`, parallel to the polygon edges: `walls[i]` describes edge
`floorPolygon[i] → floorPolygon[i+1]`. An object per wall leaves room for P3 (thickness, provenance) and finishes.
- **Ids are always minted UUIDs** by the server. RoomPlan wall identifiers are not edge identities (one RoomPlan
  wall can become several edges, or several rooms' edges); P3-2 adds provenance separately (e.g.
  `walls[i].sources?: string[]`), used for linking only.
- **Scope:** ids are unique **per room**. External references use `(roomId, wallId)`; within a design the room is
  implicit. Room copies keep their ids (no remap needed).
- `wallIndex` stays the primary key for all existing data (no migration). New references (CV3 runs, CV2-10, P3) use
  the id and derive the index. Additive and optional; no `SCHEMA_VERSION` bump. Template seeds never contain ids.
- Schema (`RoomDocumentSchema` refinement): when present, `walls.length === floorPolygon.length`; ids unique;
  each 1–64 chars of `[A-Za-z0-9_-]`.

### 3.2 Prerequisite fix: rectangle resize keeps the vertex order
`DimensionsTab` scales the stored polygon in place (each vertex moves to the new min/max box, order unchanged)
instead of rebuilding from (minX, minZ). Regression test: a captured rectangle stored from a non-min corner and
reversed, resized, keeps every opening, attached interior wall and wall id on its wall. This also fixes the latent
opening/structure jump today; it ships in 01a independent of the flag.

### 3.3 Server rules (pure helpers in `scene-engine/src/wallIds.ts`; applied in `rooms.service.ts`)
`reconcileWallIds(oldPolygon, oldWalls, newPolygon, sentIds?) → { walls, minted, retired }`. **P3 hook** (once P3-0
is on `main`): it runs inside the room-update transaction after `lockRoomHome`, and `retired` is added to the
`afterRoomDocument(tx, space, originShift, document)` input; P3 ignores it until shared-wall links exist. The ensure
endpoint and backfill change no geometry and need no home hook.
1. **Create** (rect, polygon, template, capture): mint one UUID per edge after normalisation.
2. **Update with `wallIds`** (`UpdateRoomDto.wallIds?`, only together with `floorPolygon`, same length, else 400
   `WALL_IDS_INVALID`): a sent id is kept only if it names a wall of this room and is not repeated (the opening-id
   rule); anything else is minted.
3. **Update without `wallIds`** (old clients): compare in the **stored frame**, i.e. the old stored polygon against
   the new input after CCW check and mm rounding but before re-anchoring (`reanchoredNew + originShift`, as P3-0's
   `buildDocument` returns `originShift`). Carry ids by index only if the vertex count is equal, the
   minimum-displacement cyclic shift is 0, and every edge direction is within 45° of its old direction. Otherwise
   keep the ids of edges whose both endpoints are unchanged (±1 mm) and mint the rest. No other geometric matching.
   (Comparing after re-anchoring would mint every id when, say, the west wall moves outward.)
4. **Winding:** an update whose polygon is clockwise returns 400 `POLYGON_WINDING` when the room has wall ids or
   wall-keyed data (openings, structures attached to walls, surface colours); clients send CCW. Create and capture
   still normalise silently (ids are minted after).
5. **Re-anchor** to (0,0) and mm rounding do not touch ids. Any future server-side simplification must go through
   `reconcileWallIds`.
6. **Topology edits** (not in today's editor; one pure helper module used by web and mobile, with property tests):
   split edge *i* → the part containing the original start keeps the id, the other gets a new one; insert vertex =
   split; delete vertex between edges *i* and *i+1* → the merged edge keeps edge *i*'s id, edge *i+1*'s is retired;
   delete (collapse) an edge → its id is retired, neighbours keep theirs. **Every topology edit must send
   `wallIds`**: an old client that deletes one vertex and inserts another (same count, directions within 45°) could
   otherwise pass rule 3's position carry.
7. **Other writers:** `copyDocument` keeps ids (room-scoped); captured-object retype preserves `walls`; template
   bootstrap never writes ids (templates are skipped); `toPublicRoom` includes `walls`. `captureFingerprint`
   excludes `walls`, so minting never flips a capture room to PENDING.
8. **Ensure endpoint and backfill:** `POST /rooms/:id/wall-ids` is an idempotent ensure: owner-only; if ids exist,
   200 with no write; otherwise mint under the same `updatedAt` compare-and-set as `update` (retry once on a lost
   race, then 409 `ROOM_CHANGED`). It bumps `updatedAt`, so an open Ölçüler tab gets `ROOM_CHANGED` and the client
   refreshes its room cache. Every other write that rebuilds the document (update through `buildDocument`) also
   mints missing ids; the rename-only update and captured-object retype do not rebuild it and do not mint (a legacy
   document must still rename; the ensure endpoint and backfill cover those rooms). A one-off, idempotent worker CLI
   (`backfill-wall-ids`, dry-run by default, skips templates and deleted rooms, same compare-and-set) can fill the
   rest; a live run needs the owner's go and a backup.
9. **Interior walls:** referenced as `{structureId, side}`. Structure ids get the opening-id rule on update (kept
   only if they name an existing structure of this room, else minted). `side: 'A'` is `interiorWallFaces(s)[0]`,
   `'B'` is `[1]` (`structureOpenings.ts:50`). A rotation edit that swaps the faces swaps the sides; references then
   resolve to the other face, so 03 re-validates them (test included).
10. **Resolver:** `resolveWall(room, ref) → {index, segment} | null` for `ref = {wallId} | {structureId, side}`;
    `null` → `RUN_DETACHED` in 03. For an interior face `index` is the negative, positional face index of
    `validation.ts` and is valid only for that room snapshot: callers store `{structureId, side}`, never the index.
11. **DTOs:** `@IsOptional() @IsArray() @ArrayMaxSize(40) @Matches(ID, {each: true})` on `UpdateRoomDto.wallIds`;
    capture takes no ids. Regenerate OpenAPI and the API client.
12. **Old/rolled-back API safety:** the web sends `wallIds` only when the room it loaded has `walls`; an API that
    does not know the field never returns it, so a newer client never gets a 400 from it.

### 3.4 Recorded for P3 (not built here)
A home-level shared-wall link `{homeId, roomA, wallIdA, roomB, wallIdB, intervalA, intervalB, source, stale}` with
intervals (partial sharing); door connections able to reference a wall id; P3-4 partitions reuse `{structureId, side}`.

## 4. Part B — Scene fields
```ts
const OptionId = z.string().regex(/^[a-z0-9_-]{1,40}$/);
const OptionKey = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/)
  .refine((k) => !['__proto__', 'constructor', 'prototype'].includes(k));
const ConfigOptions = z.record(OptionKey, z.union([z.string().max(64), z.number().finite(), z.boolean()]))
  .refine((o) => Object.keys(o).length <= 32);

PlacedItemConfigSchema = z.object({
  templateRev: z.number().int().positive(),
  width: z.number().positive().max(6), height: z.number().positive().max(3.2), depth: z.number().positive().max(1.2),
  options: ConfigOptions.default({}),
  frontFinish: OptionId.optional(), handle: OptionId.optional(),
  carcass: OptionId.optional(), worktop: OptionId.optional(),
}).strict();
PlacedItemSchema += { config?: PlacedItemConfigSchema, runId?: z.string().min(1).max(64),
                      slot?: z.object({ hostItemId: z.string().min(1).max(64), key: OptionId }).strict() }

KitchenRunWallRef = z.union([ z.object({ wallId: z.string().min(1).max(64) }).strict(),
                              z.object({ structureId: z.string().min(1).max(64), side: z.enum(['A', 'B']) }).strict() ]);
KitchenRunSchema = z.object({
  id: z.string().min(1).max(64), kind: z.enum(['BASE', 'WALL']), wall: KitchenRunWallRef,
  start: z.number().nonnegative(), end: z.number().positive(), fixedEnd: z.enum(['START', 'END']).default('START'),
  corner: z.object({ runId: z.string().min(1).max(64), at: z.enum(['START', 'END']) }).strict().optional(),
  plinth: z.object({ height: z.number().min(0.05).max(0.2), recess: z.number().min(0).max(0.1), finish: OptionId }).strict().optional(),
  cornice: z.object({ height: z.number().min(0.02).max(0.2), finish: OptionId }).strict().optional(),
}).strict().refine((r) => r.start < r.end);
SceneDocumentSchema += { kitchenRuns?: z.array(KitchenRunSchema).max(8) }
```
- **The schema stays per-field only**; no `superRefine` on `SceneDocumentSchema` (stored and filtered scenes must
  always parse, and `capturedEdits.test.ts:9` relies on `.shape`).
- **Cross-item rules become `validateScene` BLOCK issues** (new codes): `RUN_UNKNOWN` (item `runId` names no run),
  `RUN_ITEM_UNCONFIGURED`, `SLOT_HOST_INVALID` (host missing, unconfigured or itself slotted; slot plus
  `parentItemId`), `CORNER_NOT_RECIPROCAL`, `RUN_DUPLICATE_ID`, `RUN_ITEM_LIMIT` (> 60 run-owned items). New or
  changed content with a BLOCK is refused like other BLOCKs; unchanged stored content follows the existing rule.
- **Rev 2.2 (S-F7):** `slot.hostItemId`, `corner.runId` and `structureId` are `.min(1).max(64)`. More BLOCK codes
  (decision 3): `SLOT_DUPLICATE` (a second guest in one `(hostItemId, key)`), `SLOT_LIMIT` (more than 4 guests in one
  host, or more than 60 in the scene) and `ITEM_DUPLICATE_ID` (two items with one id). A count limit (run items, slot
  guests, a duplicated id) stays a WARNING only while the count is not above the stored one.
- `filterSceneItems(scene, keep)` (scene-engine) removes items together with their slot guests and run membership,
  drops empty runs and removes a corner that joined a dropped run; the public share uses it instead of a raw filter.
- For run-owned items `wallIndex` is not authoritative (derived from the run in 03).
- Template ranges and declared options need revisions and land in 01b through `resolveConfig` (Part C).

## 5. Part C — Effective product per item, and `resolveConfig`
- `effectiveProduct(item, product)` and `itemDims(item, catalogue)` in `scene-engine/src/itemDims.ts`: with
  `item.config`, width/depth/height come from the config, measured asset bounds are cleared, `heightMap` is null
  (surface support falls back to the box top), recess root geometry is recomputed per item. Without config, both
  return the product's values unchanged.
- **Every size read goes through them**, including the product-object paths listed in §2 (`geometricSize` callers,
  `Viewport` → `PlacedItemMesh`, `pinFixedItems`, `buildPlacedItem`, `MountSwitch`, `fixtureLights`,
  `recessRootGeometry`). Reads of non-size facts (price, category, anchors, recess metadata) keep `productId`.
- **Guard test:** a repo test fails on new product-keyed size lookups outside `itemDims.ts` (allow-list of the
  remaining non-size uses).
- Cost: `summarizeCost` excludes items with `config` from `lines`/`vendors` (01b adds `configuredLines`).
- `resolveConfig(revision, config)` (pure, `scene-engine/src/config.ts`) against a `ConfigRevisionPayload` type
  defined here; **rejects, never clamps**; 01a tests use fixtures.
- **Parity test:** two items of one product at 0.6 m and 0.9 m width differ in `validateScene` footprints,
  `wallMountPoint`, the 2D plan footprint, measurement overlay and editor selectors, consistently.

## 6. Part D — Generic scene-capability guard
- **Registry** (pure, `scene-schema/src/capabilities.ts`): `SCENE_CAPABILITIES = ['custom-furniture-v1']`;
  `requiredSceneCapabilities(scene)` returns `custom-furniture-v1` when any item has `config`, `runId` or `slot`, or
  `kitchenRuns` is non-empty. CV2-04 and CV2-10 add keys later.
- **Transport: request header** `X-Scene-Capabilities: k1,k2` (not a body field, so an older API with
  `forbidNonWhitelisted` never rejects it). Header absent = `[]`.
- **Endpoints:** `PUT /designs/:id` and `POST /designs/:id/check` (and the AI-apply path when it reaches `main`).
  `POST /designs` (no scene), `duplicate` and share copy (server-side raw copies) are out of scope.
- **Order in save and check:** `safeParse` (check switches from `parse`) → capability guard over
  `req(stored) ∪ req(submitted)`; a missing key → **409 `SCENE_CAPABILITY_REQUIRED`** `{details: {missing}}`, no
  write → flag rule (Part E) → `validateScene` and the existing unchanged-stays-saveable rule → write.
- **Rev 2.2 (decision 4, S-F3):** the save writes compare-and-set on the version (`updateMany where {id, version:
  baseVersion}`); no row updated → 409 `VERSION_CONFLICT`. Two tabs (an old build and a new one) can no longer both
  save from one base version, so the guard cannot be raced.
- **Old clients:** no header, so writes succeed whenever neither stored nor submitted scene uses a gated feature
  (today's mobile app and all existing designs unaffected). Unknown declared keys are ignored.
- **Web:** `SUPPORTED_SCENE_CAPABILITIES` is empty in 01a and gains `custom-furniture-v1` in 03. `EditorPage` gets an
  explicit `SCENE_CAPABILITY_REQUIRED` path: stop autosave, show "Uygulama güncellendi, sayfayı yenileyin".
- **Deploy and rollback:** API before web, always. Once any design uses a key or any room has `walls`, no rollback
  below 01a: an older API strips scene fields and room `walls` on its next write, and a re-deploy would mint new ids
  that detach every reference. Recorded in the deploy notes of 01a.

## 7. Part E — Feature flag
- `CUSTOM_FURNITURE_ENABLED: bool.default(false)` in `env.schema.ts`.
- While off, the API refuses **new or changed** CV3 content with 422 `FEATURE_DISABLED`; unchanged stored CV3
  content stays saveable (same rule as `designs.service.ts:249`), so switching the flag off after launch never
  blocks autosave or `check`.
- The wall-id ensure endpoint and §3.2 work regardless of the flag.
- The design GET response gains `features: { customFurniture: boolean }` (used from 05a). In 01a no templates exist,
  so CV3 content fails with 422 `CONFIG_TEMPLATE_UNKNOWN` even with the flag on.
- "New or changed" compares each item by id, product, variant and CV3 fields, and counts per id: a product swap or a
  repeated stored id is a change (S-F1).
- **Rev 2.2 (decision 5, S-F5):** while the flag is off, accepting a copy invite of a design with CV3 content is
  refused with 422 `FEATURE_DISABLED`. The owner's own `duplicate` stays as it is (a raw copy in the same account).

## 8. Part F — Payload
Worst case: paid plan (200 placements) with 150 captured edits, 60 run-owned items × ~350 B config and 8 runs ×
~250 B. Test that the serialised scene stays under 90 kB of the 100 kB limit; if not, 01a lowers the run-item cap
or raises the body limit for the design route only, with a reviewed number.

**Rev 2.2 (decision 1, C-F1/S-F4):** measured 126,119 B (85,211 B without CV3 content), so the cap cannot fix it.
`DESIGN_BODY_LIMIT` = **192 kB**, only for exactly `PUT /designs/:id` and `POST /designs/:id/check` (method and exact
path); every other route keeps 100 kB. One shared `configureBodyParsers` (`main.ts` and the e2e app) creates the app
with `bodyParser: false`, adds the scoped parser (a named wrapper, so Nest's `jsonParser` check never sees it) and the
explicit global JSON/urlencoded parsers at 100 kB. Oversize bodies get a JSON 413 `PAYLOAD_TOO_LARGE`; the web stops
autosave on 413. The payload test (now with the 60 slotted appliances the slot cap allows: 149,759 B) asserts < 90 %
of 192 kB.

## 9. Owner decision (2026-10-30): one kitchen run = one placement
**Placement quota for kitchens — decided: one run counts as one placement.** The free plan allows 15 placements and every module counts today; one kitchen can
use 20–40 modules. Recommendation: one kitchen run counts as one placement (its modules and slotted appliances are
free), so a free user can design a full kitchen; run limits (8) still apply.

**Rev 2.2 (decision 3, C-F2/S-F2):** an item is quota-free only when it is structurally valid: a run-owned item with
`config` in an existing run, or a slot guest with a single configured, unslotted host and a unique `(hostItemId, key)`
(the first guest in it). Every other item counts as one placement. Slot guests are capped at 4 per host and 60 per
scene (`SLOT_LIMIT`); a second guest in one slot is `SLOT_DUPLICATE`. Save and check refuse more than **400 items**
with 422 `SCENE_ITEM_LIMIT` before the quota and validation (service only, not the schema, so stored scenes always
parse). **For 01b:** restrict which products may be run modules (template products) or slot guests (appliance/sink
categories the slot accepts), and check each slot `key` against the host's template revision.

## 9a. Open items (rev 2.2)
- **Rollback floor (S-F8):** `infra/deploy.sh` does not enforce it in 01a. The deploy doc adds a manual pre-deploy
  check (`git merge-base --is-ancestor <CV3-01a merge commit> <ref>`); enforcing it in the script is a later task.
- **Copies:** the owner's `duplicate` still copies CV3 content raw while the flag is off (decision 5).
- **Cost (C-F12):** configured items are left out of `lines`, `vendors` and `unpriced`; 01b adds `configuredLines`.

## 10. Files (expected)
`packages/scene-schema/src/index.ts`, `src/capabilities.ts` (new); `packages/scene-engine/src/wallIds.ts`,
`itemDims.ts`, `config.ts`, `sceneFilter.ts` (new), changes in `validation.ts`, `wallReproject.ts`,
`recessPlacement.ts`, `surfacePlacement.ts`, `lighting.ts`, `cost.ts`, `wallMount.ts`, `mountRules.ts`,
`geometricSize.ts` callers, `captureChecks.ts`; `apps/api/src/rooms/rooms.service.ts`, `rooms.controller.ts`,
`dto/room.dto.ts`, `designs.service.ts`, `designs.controller.ts`, `apps/api/src/sharing/*`,
`apps/api/src/config/env.schema.ts`; `apps/worker` backfill CLI; `apps/web/src/editor` (`editor.store.ts`,
`sheets/DimensionsTab.tsx`, `three/PlacedItemMesh.tsx`, `Viewport.tsx`, `FloorPlanView.tsx`,
`MeasurementOverlay.tsx`, `recessSelectors.ts`, `EditorPage.tsx`), the API client, `SharePage.tsx`.
Expected conflicts with P3-0: `index.ts` export block and `rooms.service.ts` `buildDocument`; second to merge rebases.

## 11. Tests and acceptance
- Schema: `walls` rules; CV3 fields and limits; option keys incl. `__proto__`; `.strict()` rejections; stored scenes
  with dangling run/slot references still parse.
- Wall ids: create/capture mint; update with sent ids (valid, foreign, duplicate, length mismatch, without polygon);
  update without ids (same order, cyclic shift, reversed, direction change, count change with unchanged edges);
  CW update → 400; §3.2 regression; split/merge/collapse property tests; copy keeps ids; retype preserves; capture
  status unchanged by minting; ensure endpoint idempotent and safe under two concurrent calls; backfill dry-run, CAS,
  templates skipped (e2e DB only); structure id rule and face swap.
- Dims: parity test (§5), guard test against new product-keyed size reads; existing suites green.
- Guard: 409 for stored-only, submitted-only and both; no write on 409; header absent saves ordinary scenes; check
  uses `safeParse`; web 409 path.
- Flag: new/changed CV3 content → 422 when off; unchanged stays saveable; `features.customFurniture` false by default.
- `validateScene` cross-item codes; `filterSceneItems` with the public share; `SharePage` renders.
- Payload test (§8). `pnpm -r typecheck`, lint, touched suites. Local stack only (DB `keyif_cv3`, Redis DB 10,
  ports 3400/5473).

## 12. Review routing
roomplan re-check of the Part A blockers → implement (Codex; 01a may split into 01a-1 wall ids + §3.2 and 01a-2
fields, dims, guard, flag) → code, API, web and security reviewers → checks → local commit.

## 13. Review disposition (rev 1 → rev 2)
| Finding | Change |
|---|---|
| A1 / R1 (BLOCKING) carry-by-index rotates ids | §3.2 resize keeps order; §3.3 rule 3 shift/direction guard and unchanged-edge rule |
| R2 (BLOCKING) RoomPlan ids are not edge ids | §3.1 always minted; provenance later in P3-2 |
| R3 / A1 CW update and rule order | §3.3 rule 4 (400 `POLYGON_WINDING`) |
| R4 rounding / simplify | §3.3 rule 5 |
| R5 / A7 structure ids and side | §3.3 rule 9 (`interiorWallFaces(s)[0]`) |
| R6 / A5 copy path, uniqueness scope | §3.1 room-scoped ids kept on copy; §3.3 rule 7 |
| R7 / A5 ensure endpoint and backfill | §3.3 rule 8 |
| R8 DTO validation | §3.3 rules 2 and 11 |
| R9 `{ids, minted, retired}` | §3.3 `reconcileWallIds` |
| R10 `walls: {id}[]` | §3.1 |
| R11 shared topology helper | §3.3 rule 6 |
| R12 template seeds | §3.1, §3.3 rule 7 |
| A2 dims inventory | §2, §5 effective product, guard test |
| A3 `forbidNonWhitelisted` and rollback | §3.3 rule 12, §6 header transport and deploy notes |
| A4 flag-off breaks existing kitchens | §7 new-or-changed only |
| A5 other writers, capture fingerprint, public view | §3.3 rule 7 |
| A6 cross-item rules break parsing | §4 moved to `validateScene`, `filterSceneItems` |
| A7 delete-edge rebinding, side definition | §3.3 rules 6 and 9 |
| A8 guard inventory and order, web 409 | §6 |
| A9 payload, quota, P3-0 conflict, tests | §8, §9, §10, §11 |
| P3 later (shared-wall links) | §3.4, recorded only |

## 14. Review disposition (rev 2.1 → rev 2.2, 01a-2 code)
| Finding | Change |
|---|---|
| C-F1 / S-F4 body limit | §8: 192 kB on exactly the two design routes, JSON 413, web stops autosave |
| C-F2 / S-F2 quota bypass | §9: structurally valid items only, `SLOT_DUPLICATE`, `SLOT_LIMIT` 4/60, 400-item cap, 01b note |
| C-F3 / S-F1 change detection | §7: product, variant and per-id counts; `ITEM_DUPLICATE_ID`; the editor refuses replace, family swap and remount for CV3 items |
| S-F3 version race | §6: compare-and-set save |
| C-F4 `features` after save | save returns `features`; the web merges into the cache |
| C-F5 editor baseline | the editor validates with the stored custom-furniture baseline |
| C-F6 dangling corners | §4: `filterSceneItems` removes them; lighting references stay |
| C-F7 template model | configured items draw the proxy box until 02 |
| C-F8 guard strength | line-text allow-list, wider patterns, `apps/api/src` scanned |
| C-F9 parity coverage | spacing-line outline and recess preview selector added |
| C-F10 outdated build | a design needing an unsupported capability opens read-only with the reload message |
| C-F11 `resolveConfig` | standard sizes inside `[min, max]`, required options, `productId` checked, epsilon comment |
| C-F12 cost | no change; 01b `configuredLines` (§9a) |
| S-F5 copies | §7: invite accept refused while the flag is off; owner duplicate unchanged |
| S-F6 OpenAPI | 400/409/413/422 declared, header format documented, client regenerated |
| S-F7 id lengths | §4 |
| S-F8 rollback floor | §9a and the deploy doc; `deploy.sh` unchanged |
