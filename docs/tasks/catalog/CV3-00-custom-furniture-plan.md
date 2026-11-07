# CV3-00 — Made-to-measure furniture and built-in kitchens: plan

Status: plan rev 3, 2026-10-29 — **approved by the owner**, including every §11 recommendation (Q1–Q9). Rev 1 had an independent architect review
([CV3-00-architect-review.md](CV3-00-architect-review.md), APPROVE WITH CHANGES); all findings F1–F12 are accepted
and applied here (§13). The owner decisions in §0 were taken in this window on 2026-10-29. Next step: one spec per
phase, starting with CV3-01a. No code or push yet.
**Rev 3.1 (2026-11-03, CV3-03 ADR-03-1):** the run contract in §4.2/§5.1 is updated to the frame-independent
runs of [CV3-03](CV3-03-run-engine.md) (fixed-end `inset`, member `runOffset`, `corners`, derived poses, no write-back
reflow); wall units on interior walls are in CV3-03 (owner, 2026-11-03). No other change.
**Rev 3.2 (2026-11-04, CV3-04 ADR-04-1):** the run's worktop finish is stored on the run (`KitchenRun.worktop`), not on
each module's `config.worktop`. `config.worktop` stays reserved for a standalone module and is unused by runs, so §3.1
step 5's per-module override does not apply to the worktop. The new field needs the capability `custom-furniture-v2`.
§4.2 and §4.3 are updated; nothing else changes. See [CV3-04](CV3-04-run-parts.md).
Source: `main` 5db35a3 (worktree `renoda-custom-furniture`, branch `feature/custom-furniture-plan`).
Brief: [CV3-HANDOFF-2026-10-29.md](CV3-HANDOFF-2026-10-29.md).

## 0. Owner decisions (2026-10-29)

| # | Question | Decision |
|---|---|---|
| D1 | First target | **Built-in kitchen.** The parametric engine is shared with general made-to-measure furniture, which follows. |
| D2 | Vendor type | **A "made-to-measure production" capability on existing vendors**, approved by admin. No new vendor kind. |
| D3 | Price display | **Indicative range** while configuring. The real price comes only in the vendor's quote. |
| D4 | "Architecture options" | **All four:** an architect / interior-designer role, technical drawings, structural edits (with P3), and architecture services requested through the app. |
| D5 | Module source | **A Renoda standard module line first.** The user designs with it and sends the same design to several capable vendors for quotes. Vendor-own lines come later. |
| D6 | Quote reply | **A structured quote card** inside messaging (amount, validity, lead time, site-survey flag, note). No payment, no order. |
| D7 | Kitchen shapes in v1 | **Straight, L and U** runs on walls. Island and peninsula later. |
| D9 | Placement quota (2026-10-30) | **One kitchen run counts as one placement**; its modules and slotted appliances are free; run limit 8. Implementation of CV3-01a by Claude implementation agents (no Codex pane in this window). |
| D8 | Q1–Q9 (§11) | **All recommendations accepted** by the owner ("hepsini onaylıyorum"): 3 vendors per request; capability + il/ilçe matching; reference rates until ≥ 3 vendor rate cards, then a median band; free plan 3 open requests, capability free at launch; appliance supply toggle; legal text before CV3-07/08; ClickUp parent + subtasks; platform vendor row for the Renoda line; stable wall edge ids decided with the roomplan window. |
| D10 | Faded walls (2026-11-03) | **Modules of a kitchen run fade with the run's wall** when the camera looks through it (today only wall/ceiling-mounted items fade). Implemented in CV3-03. Dark finishes stay dark in unlit rooms (CV3-02 §15). |
| D11 | Interior layout (2026-11-03) | Kitchen v1 keeps today's options (shelf count, drawers, doors, glass, fridge split). Per-shelf heights and inner drawers come to kitchen modules once the CV3-09 interior grid exists, so one interior system serves both. Free-form panel-by-panel furniture is outside the plan; revisit later. |
| D12 | Recess and live deploy (2026-11-04) | Owner approved turning `RECESS_ENABLED` on for CV3-06 (sink/hob recessed into the worktop) and the live deploy of `main` after PR #66 (CV3-01a..03, flag still off), through `infra/deploy.sh` after a manual backup, run by the owner on the ai-server. |
| D13 | Line additions (2026-11-04) | Owner approved adding a full-height **"Boy dolgu"** filler template (3–15 cm wide, 2.00–2.40 m high) to the Renoda line, replacing the 05a interim (tall unit straight to the wall), and giving the **end panel the front colour** (interior review R12). Add-only line revision; dev seed with the owner's existing go, live seed still not covered. |

## 1. Verified current state (what we build on)

Code on `main` unless marked **spec only**.

| Area | Fact | Source |
|---|---|---|
| Placed item | No per-instance size or config. "Scale is always 1 (FR-VND-07)". Zod strips unknown keys, so every new field must be declared. | `packages/scene-schema/src/index.ts:236-254` |
| Dims lookup | `ProductDims` and the server's catalogue map are keyed by **productId**; ~39 engine/editor call sites do `get(item.productId)`. Two placed items of one product cannot have different sizes today. | `scene-engine/src/validation.ts:68-91`, `productDims.ts:45`; `apps/api/src/rooms/designs.service.ts:340-436` |
| Stretch precedent | CV2-04 `effectiveFit` — **spec only**. | `CV2-04-openings-and-legacy-products.md` §2.4 |
| Product row | `Product.vendorId` and `Product.price` are required. `summarizeCost` prices each item at `price + variant delta` and groups by vendor; design screens and inquiries consume those subtotals. | `schema.prisma:588`, `:593`; `cost.ts:66-80`; `designs.service.ts:124-132`; `messaging.service.ts:358-389` |
| Sizes and variants | Sizes are sibling products in a `ProductFamily`; `ProductVariant` is colour/material/finish with `priceDelta`. No min/max size, no price formula. | `schema.prisma` |
| Anchors | Effective anchors = `Product.anchorType` ∪ the category's `allowedAnchors`. | `scene-engine/src/anchors.ts:30-35` |
| Vendors, users | No vendor kind; `Role {END_USER, VENDOR_USER, ADMIN}`; `VendorProfile.deliveryRegions` is free text; `StoreLocation.city` exists; users have no location field; `UserConsent` exists. | `schema.prisma:21`, `:168`, `:272`, `:339` |
| Inquiries | `InquiryThread` (no `source` column) + `Message` with `attachedDesignId` (points at the **live** design, `onDelete: SetNull`) and a frozen `attachedSummary` filtered to the receiving vendor. Vendors never see a scene today. No quote model. | `schema.prisma:1229-1275`; `messaging.service.ts:11-22`, `:358` |
| Designs | `Design.scene` JSON, optimistic `version`, no history. Rooms are shared by several designs; a room edit reprojects only the open design (`reprojectWallItems`), others get load-time `repairDetachedWallItems`. | `schema.prisma:1136-1222`; `apps/web/src/editor/editor.store.ts:1535`, `:2917-2925` |
| Wall maths | `wallsOf` (`polygon.ts:146`), `alongWall` (`wallMount.ts:14`), `findFreeOffsetOnWall` (`openings.ts:54`), `snapFootprintToWalls` (perpendicular only, `snap.ts:33`), `reprojectWallItems` (proportional; also carries floor items against a wall, `wallReproject.ts:149`), `wallMountRefusal` (`wallMount.ts:114`). | `packages/scene-engine/src` |
| Surface hosting / recess | A CV2-08 host or CV2-09 recess host must be a FLOOR/WALL `PlacedItem`. CV2-09 already models sinks/hobs as recess guests of `tezgah`/`mutfak-dolabi`; recess is behind `RECESS_ENABLED` (off). Slots for front built-ins (09c) are planned, not authorised. | `surfaceBindings.ts:11-35`, `recessPlacement.ts:306`; `apps/api/src/config/env.schema.ts:18`; `CV2-09-recessed-items.md` |
| Surface products | `SurfaceTarget` FLOOR/WALL/CEILING, `SurfacePriceUnit` M2/LITRE (shared enums). | `schema.prisma:543-551` |
| Procedural geometry | `MeshData`, `extrudeRoom`, `baseboardStrips`; unexported `mergeMeshData` (`extrude.ts:276`), `baseboardSegment` (`:1176`); web `toGeometry` (`RoomShell.tsx:49`); panel-built `OpeningMesh.tsx`. Each `PlacedItem` is its own selectable mesh. No instancing, no CSG library. | `scene-engine/src/extrude.ts`; `apps/web/src/editor/three` |
| Compatibility guard | **Not in code.** CV2-04 (stored `features` + 409 `CLIENT_OUTDATED`) and CV2-10 (request flag + 409 `SCENE_CAPABILITY_REQUIRED`, `wallRef` exact-match resolution) are **specs only** and differ. | `CV2-04` §2.3; `CV2-10-skirting-presets.md` §3 |
| Mobile | The editor is the server-served web page in a WebView (bridge: `ready`, `share/image`, `auth/refresh`, `nav`, `editor/state`, `perf`, `error`). Messaging and the vendor area are **native** screens. | `apps/web/src/embed/protocol.ts:24-45`; `apps/mobile/src/messaging/*`, `apps/mobile/src/app/(vendor)` |
| Worker | Headless Blender for conversion only (`BLENDER_MODE` default off). | `apps/worker/src/convert.ts` |
| Deploy | `main` deploys to the live test env (renoda.app). | `AGENTS.md` |
| P3 | P3-0 (roomplan window) adds `Design.homeId`, rooms with transforms, `SceneDocument` unchanged; P3-7 home-wide designs; P3-4 partitions are interior walls; P3 §6 is the architect path (PDF/DXF/IFC). | `renoda-roomplan: docs/tasks/mobile/P3-00-vision.md`, `P3-0-home-model.md` |

## 2. Goals and non-goals

**Goals**
1. A user designs a fitted kitchen (straight, L, U) on the walls of a scanned or drawn room.
2. Modules are configured to size within the template's ranges; geometry is generated, never stretched.
3. Plinth, cornice, end panels and the worktop look follow the run automatically.
4. Built-in appliances: sink and hob through the CV2-09 recess model; oven, dishwasher, fridge, microwave in module
   slots (CV2-09c).
5. An indicative price range is shown while designing.
6. The user sends a frozen, minimised copy of the kitchen to up to N capable vendors and compares quote cards.
7. The same engine later serves bookcases, TV units and wardrobes, and feeds drawings and cut lists.

**Non-goals (v1)**
- Selling, payment, orders, contracts. Renoda never sells (CON-02).
- Production-grade CAD/CAM (machining, hardware drilling, nesting).
- Islands and peninsulas (D7), vendor-own lines and template editors (D5).
- The professional role and architecture services themselves; v1 only leaves hooks (§7).
- Changing how fixed-size catalogue products work.

## 3. Flows

### 3.1 User
1. In the editor, **Mutfak** tool → tap one wall (straight), two adjacent walls (L) or three (U). Interior walls
   (including P3-4 partitions) by structure side, with base and wall units (CV3-03).
2. A run is created per wall. Optional **auto-fill** proposes standard widths and fillers for the free span,
   avoiding doors.
3. Add modules from the Renoda line palette; drag along the run (snaps to neighbours and run ends; insert ripples
   neighbours or is refused).
4. Configure a module in a sheet: width chips (standard widths) plus a custom width in range, height/depth where the
   template allows, door/drawer layout, shelves.
5. Run-wide choices: front finish, handle, carcass colour, worktop finish, plinth. Per-module override allowed.
6. Drop a sink or hob on a base module (recess), and an oven/dishwasher/fridge into a matching slot.
7. The cost panel shows the server-computed range ("tahmini, bağlayıcı değildir"); configured items never show a
   unit price or a vendor subtotal.
8. **Teklif iste** (from the WebView via the existing `nav` message): summary (modules, sizes, appliances with
   "ben temin ederim / satıcı temin etsin", room sizes) → il/ilçe → consent (versioned text) → choose up to N
   capable vendors serving that area → send.
9. **Tekliflerim:** quote cards side by side; mark "ilgileniyorum" or "vazgeçtim"; continue in messaging. Editing
   after sending creates a new request revision.

### 3.2 Vendor
1. Apply for the made-to-measure capability (structured service regions, documents if needed) → admin approves.
2. Fill a **rate card** for the Renoda line (§5.2); admin moderates it.
3. Inbox filter **Teklif istekleri** → the frozen, minimised 3D copy and line list of that request (§6).
4. Send a quote card (amount, currency, valid until, lead time, site survey required, note) or decline. A revised
   quote supersedes the previous card. Web vendor panel and native mobile vendor screens.

### 3.3 Admin
1. Author and version the Renoda module line (structured forms + 3D preview).
2. Approve, suspend or revoke capabilities; moderate rate cards; maintain reference rates.
3. Moderate reported quotes and requests.
4. Populate appliance profiles and recess metadata for appliance products (admin/importer only).

## 4. Data model sketch

### 4.1 API (Prisma; forward-only migrations with `lock_timeout`; new enums only on new tables)
```text
ConfigLine                  id, ownerKind PLATFORM|VENDOR, vendorId?, name, kind KITCHEN|STORAGE,
                            carcassDefaults {panelT, backT, plinthH, worktopT, toeRecess, wallUnitBottom},
                            frontOptions[], handleOptions[], carcassColours[], worktopOptions[]  (ids + labels),
                            status, contentVersion, moderatedVersion
ProductConfigTemplate       1:1 Product (kind OBJECT): productId, lineId, moduleType, currentRev
ProductConfigTemplateRev    immutable: productId, rev, params {width{min,max,step,standard[]}, height, depth},
                            layout {doors[], drawers[], shelves{min,max}, interior?}, slots[{key, kind, frame}],
                            options schema (declared keys/values), createdAt
ApplianceProfile            1:1 Product: slotKind (OVEN_TALL|OVEN_UNDER|DISHWASHER|FRIDGE_INT|MICRO), niche
                            {w,h,d min/max}  — front built-ins only; sinks/hobs use CV2-09 recess metadata
VendorCapability            vendorId, capability CUSTOM_PRODUCTION (later ARCHITECTURE_SERVICE), status,
                            serviceRegions [{il, ilce?}], decidedById, decidedAt, reason
VendorRateCard              vendorId × lineId, rates (§5.2), currency, spreadPct, status (admin-moderated)
ReferenceRateCard           lineId × region?, rates — admin-maintained
QuoteRequest                id, number, requesterUserId, onBehalfOf? (reserved), designId, designVersion,
                            subjectRoomId (later spaceId), revision, subjectKind KITCHEN|CONFIGURED_ITEM (later
                            SERVICE), region {il, ilce}, frozen {scene subset, room shell, resolved template
                            revisions, line list}, userEstimate {min,max,source}, consentId → UserConsent,
                            idempotencyKey, status, createdAt
QuoteRequestRecipient       requestId, vendorId, threadId (one InquiryThread per vendor), status
                            SENT|SEEN|QUOTED|DECLINED|REVOKED
Quote                       recipientId, revision, amount, currency, validUntil, leadTimeDays, siteSurveyRequired,
                            note, status SENT|SUPERSEDED|WITHDRAWN, userResponse INTERESTED|DECLINED|null, audit
Message                     + quoteId? ; body always carries a readable text fallback
PlanDefinition              + quote-request entitlement (new column/key)
```
- `moduleType`: BASE, BASE_SINK, BASE_DRAWER, BASE_CORNER_L, BASE_CORNER_BLIND, WALL, WALL_CORNER, TALL,
  TALL_APPLIANCE, FILLER, END_PANEL (STORAGE later: BOOKCASE, TV_UNIT, WARDROBE).
- Module anchors: set `Product.anchorType` from `moduleType` and use module categories with no extra
  `allowedAnchors`. No CV2-12 12d override needed.
- **Renoda line ownership (owner question Q8):** recommended — template products stay `Product` rows (search,
  category, favourites keep working) owned by a non-selling **platform vendor row** (`contactPrefs.inquiry=false`,
  no store page, reviews off); `Product.price = 0` and never summed; cards show "ölçüye göre — tahmini aralık".
  Alternative: keep templates outside `Product` and lose search/favourites.

### 4.2 Scene (additive, optional; no `SCHEMA_VERSION` bump)
```ts
PlacedItem += {
  config?: { templateRev: int, width: m, height: m, depth: m,
             options: Record<string, string | number | boolean>,  // ≤ 32 keys, key ≤ 32 chars, string ≤ 64
             frontFinish?: OptionId, handle?: OptionId, carcass?: OptionId,
             worktop?: OptionId },              // reserved for standalone modules; runs use KitchenRun.worktop (rev 3.2)
  runId?: string,                       // run-owned; pose and wallIndex derive from the run (CV3-03)
  runOffset?: m,                        // fixed end of the run → module's near edge (CV3-03 ADR-03-1)
  slot?: { hostItemId: string, key: string },   // front built-in in a module slot
}
SceneDocument += {
  kitchenRuns?: Array<{
    id, kind: 'BASE' | 'WALL',
    wall: { edgeRef: WallIdentity }          // contract fixed by the CV3-01a wall-identity ADR (§5.1)
        | { structureId, side: 'A' | 'B' },  // interior wall / P3-4 partition face
    fixedEnd: 'START' | 'END', inset: m,     // fixed wall end → run's fixed end; the span follows the members (CV3-03)
    corners?: { start?: runId, end?: runId },// by wall vertex; reciprocal, checked in validateScene
    plinth?: { height, recess, finish: OptionId }, cornice?: { height, finish: OptionId },
    worktop?: { finish: OptionId } }>          // BASE runs; rev 3.2, CV3-04 ADR-04-1, capability custom-furniture-v2
}
```
- **FR-VND-07 exception, declared and bounded:** config dims regenerate geometry, never a scale.
- **Server validation:** each item is validated against its **pinned** template revision. Values outside the range,
  undeclared option keys or values, and unknown `OptionId`s are **rejected, never clamped**. An unchanged item on a
  retired revision is a WARNING (C1-style, like `PreviousAnchors`); a changed config must use the current revision.
- **Per-item dims:** one resolver `itemDims(item, catalogue)` (config dims when present, else the product row)
  replaces every `get(item.productId)` dims lookup in engine, editor and API; CV2-04 `effectiveFit` will use the
  same seam. Parity test: two instances of one template at different widths.
- **Compatibility guard (generic, built in CV3-01a):** request field `sceneCapabilities: string[]` on save, check and
  AI-apply paths; pure registry `requiredSceneCapabilities(scene)` over stored ∪ submitted; 409
  `SCENE_CAPABILITY_REQUIRED`, no write. CV2-04 and CV2-10 register their keys in the same registry (coordinate with
  the catalog-v2 window; whichever lands first builds it). Protects stale web tabs, cached bundles and API rollbacks.
- **Share and copy:** the public share normalises run poses, then filters run-owned and slotted items together;
  copies keep wall, run and item ids (wall ids are room-scoped and kept by the room copy).

### 4.3 Worktop decision (replaces rev 1)
- **Base modules stay the hosts.** Their top is at worktop height; CV2-08 guests and CV2-09 recess guests (sink,
  hob) bind to the module under them, as today. No new host type.
- The run **renders** a continuous worktop over its base modules (visual only, derived, not stored as an item).
- The worktop finish is a **line option**, priced by the rate card. No SURFACE product, no change to shared enums.
  Rev 3.2: it is chosen per run and stored as `KitchenRun.worktop.finish` (CV3-04 ADR-04-1), not per module.
- Standalone fixed-size `tezgah` products stay valid outside runs. The worktop item of z8tj1hpgxy is satisfied by the
  CV3 run worktop; radiators, curtains, blinds and LED strips stay in z8tj1hpgxy.
- CV2-08/CV2-09 owners (catalog-v2 window) review this in the CV3-04/06 specs.
- Owner approved 2026-10-30: the worktop part of z8tj1hpgxy belongs to CV3 (note added in ClickUp by the catalog-v2 window).

## 5. Engine and editor approach

### 5.1 Engine (pure TypeScript in `packages/scene-engine`, shared by API and web)
- `resolveConfig(revision, config)` → resolved config or rejection issues; `itemDims` (§4.2).
- `carcassParts(revision, config, line)` → **Part list** (role SIDE/BOTTOM/TOP/RAIL/BACK/SHELF/PLINTH/DOOR/DRAWER/
  HANDLE/FILLER, size, local transform, material slot, grain). One source of truth: geometry now, cut list and
  drawings later. `partsToMeshData` merges per material slot inside a module (export `mergeMeshData`).
- **Wall identity ADR (CV3-01a, before CV3-03):** decide with the roomplan (P3) and catalog-v2 (CV2-10) windows.
  Preferred: **stable edge ids on `RoomDocument`**, which P3 needs anyway for shared doors and wall edits. Fallbacks:
  server fan-out of run reflow on room save, or load-time geometric reattach (nearest parallel edge within a
  tolerance) with `RUN_DETACHED` and a repair action. One wall identity for CV2-10, CV3 and P3.
- **Run reflow = re-derivation (CV3-03 ADR-03-1):** runs store only room-independent fields (wall id, fixed end, inset,
  member offsets and widths); every member pose is derived from the current room (`applyRunPoses`) in the editor and
  normalised on the server. A room edit writes nothing to runs, never deletes, and reports `RUN_OVERFLOW`/`RUN_GAP`/
  `RUN_DETACHED`; run members and slot guests are excluded from `reprojectWallItems`, `repairDetachedWallItems`,
  `pinFixedItems` and the floor relevel.
- **Runs:** `runFrame` (room walls via wall ids, interior walls via `interiorWallFaces`; base and wall runs on both),
  `layoutRuns` (order, gaps, filler suggestions), `snapAlongRun`, `insertIntoRun` (ripple or refuse), corner resolution.
  Corner modules only within **90° ± 5°**; outside, the runs butt as plain runs (fillers) and a corner module there is
  `CORNER_MISMATCH`.
- **Run parts:** plinth, cornice, end panels and the rendered worktop, built like `baseboardSegment`.
- **Validation** (in `validateScene`): `RUN_OVERFLOW`, `RUN_GAP` (filler suggested), `RUN_DETACHED`,
  `RUN_OPENING_CONFLICT` (no run across a door; window vs wall/tall units), `CORNER_MISMATCH`, `SLOT_MISFIT`,
  `WALL_UNIT_OVER_WINDOW`, `HOB_CLEARANCE`. Run neighbours that touch, and slot guests inside their host, are not
  `ITEM_OVERLAP` (explicit tolerance/exemption). Full code list and severities: CV3-03 §6.
- **Cost:** configured items leave `CostSummary.lines`/`vendors` and appear in a new `configuredLines` section with
  no unit price; the range comes from the server (§5.2).

### 5.2 Templates and pricing
- Templates are **structured data**, never code or formula strings.
- **Renoda line v1** (admin seed, own work): base 30–120, sink base, drawer base, L and blind corner base, wall
  30–120, wall corner, tall 60, oven/fridge tall housing, fillers, end panels (~15 templates).
- **Rate card:** `base + perMetreWidth·w + perM2Front·frontArea + perDrawer·n + perShelf·n + finishTier·k +
  slotFee + worktop per m + plinth per m`, then `±spreadPct`. One pure function, **evaluated on the server only**
  (`GET /designs/:id/estimate`); rate cards never reach clients.
  > **Amended by CV3-05a5 (2026-11-07).** (1) The card is one Zod-validated `RateCardV1` shared by the Renoda reference
  > card and vendor cards; `finishTier·k` becomes per-kind tier tables (front per m², handle per piece or metre, carcass per
  > metre, worktop per metre); `perDrawer`, `perShelf` and `slotFee` stay. (2) Integer mm and integer kuruş, per-line
  > rounding, spread in basis points. (3) The **Renoda reference card** (public Renoda data) ships to the client so the UI
  > shows instant estimates and deltas; **vendor cards stay server-only**, the 0.5-2x bound stays server-side, and a median
  > band needs at least 3 vendor cards. See [CV3-05a5](CV3-05a5-catalog-picker.md) §5.
- **Range source:** admin reference rates ("Renoda tahmini") until **≥ 3** approved vendor rate cards cover the
  user's region; then a median band over them. Vendor rate cards are moderated and bounded to 0.5–2× the reference.

### 5.3 Web editor and mobile
- `ConfiguredItemMesh`: procedural, no GLB, memo key = config hash + template revision + finishes. Each module stays
  its own selectable mesh (≤ 4 draws: carcass, fronts, handles, plus shared run parts).
- Mutfak tool, module palette, configure sheet and run toolbar; placement via the CV2-12 `requestPlacement` layer
  (spec) so web, `?place=` and the WebView behave the same. Configure sheet works at phone width (44 px targets).
- No new bridge messages for the editor; "Teklif iste" uses `nav`.
- Native mobile (M6 hybrid parity): request summary/consent, Tekliflerim, quote cards in threads, vendor quote
  composer.
- Everything user-facing sits behind `CUSTOM_FURNITURE_ENABLED` (server + web, default off) until the owner's go,
  because `main` deploys live.

## 6. Quote flow
1. **Request:** user confirms summary, il/ilçe and consent (`UserConsent`, versioned text). The server rebuilds
   everything from the saved design and re-validates each recipient: APPROVED vendor, ACTIVE capability, region
   match, `contactPrefs.inquiry`, not restricted. Quota, rate limit, idempotency key.
2. **Freeze and minimise:** `QuoteRequest.frozen` holds run-owned items, slotted appliances, the room shell and
   openings, and the resolved template revisions. No captured raw scans, no future M9 textures, other vendors'
   products dropped or neutral boxes, room/design names only if the user opts in. The vendor copy never contains the
   indicative range or its source.
3. **Fan-out:** one recipient per vendor (≤ N), each with its own `InquiryThread` linked from
   `QuoteRequestRecipient.threadId` and a first message whose `body` summarises the request. Vendors never see each
   other.
4. **Vendor read:** a recipient-scoped endpoint (vendor membership, recipient not revoked) serves the frozen copy;
   it never touches the live design.
5. **Quote:** only the recipient vendor, only for the current revision, bounded amount; supersede and withdraw are
   audited. The message `body` carries a text fallback ("Teklif: 85.000 TRY · 30 gün geçerli · keşif gerekli") for
   old native builds.
6. **User:** compares cards; responds interested/declined; messaging continues. No payment or order. Quotes past
   `validUntil` show as expired. A design edit never changes a sent request; "Teklifi güncelle" sends revision 2 to
   the same recipients.
7. **Safety:** reporting as today; vendors see room sizes only, no address until the user shares it.

## 7. Architecture options and P3 (D4)
| Option | What v1 leaves in place | When |
|---|---|---|
| Architect / interior-designer role | `QuoteRequest.requesterUserId` + reserved `onBehalfOf`; self-contained frozen requests; the capability table can grow (ARCHITECTURE_SERVICE). The role and client collaboration are a separate plan with P3-8. | CV3-10 / P3-8 |
| Technical drawings | Part list + runs → kitchen elevations per run, dimensioned plan, cut list; SVG in the engine, PDF in the worker; P3 §6 conventions; own DXF writer; IFC follows P3. All room-local. | CV3-10 |
| Structural edits | The shared wall-identity ADR (§5.1) and run reflow; interior walls and P3-4 partitions by structure side. No design-level wall overrides (CV2-04 §2.5). | CV3-01a, 03 |
| Multi-room / storey (P3) | Runs never span rooms and stay in their room's frame; `QuoteRequest.subjectRoomId` now, `spaceId` after P3-0, so a home-level design (P3-7) can quote "the kitchen" alone. | with P3-0/P3-7 |
| Architecture service | `QuoteRequest.subjectKind` is open-ended; a SERVICE subject reuses the quote card. | CV3-10 |

All three windows touch `packages/scene-schema/src/index.ts` (CV2-10, z8tj1hpgxy, P3, CV3): sequence schema specs and
rebase; route the wall-identity ADR through the roomplan window.

## 8. Constraints
- **Licences:** own TypeScript on three/R3F/drei (MIT). No CSG library (sink/hob cutouts reuse CV2-09; manifold-3d
  Apache-2.0 only after a licence review). PDF later with an MIT library; own DXF writer; IFC per P3. Blender stays
  worker tooling. No GPL/AGPL in the shipped app.
- **Cost:** no paid services or models. Image-to-3D for one-off pieces stays on z8tj1hpghr with the owner-approved
  fal model only.
- **Performance:** ≤ ~600 triangles and ≤ 4 draws per module; a 25-module U kitchen ≈ 15k triangles and ~100 draws
  plus shadows. Gate in CV3-02: 30 fps in the WebView in Low Power Mode on the reference iPhone, measured with the
  existing `perf` message. Merging static modules per run is a later optimisation.
- **Payload:** ~200 B config per module; confirm the API's design body limit in CV3-01a.
- **Privacy (KVKK):** per-request consent, minimised frozen copy, region instead of address; legal text before
  CV3-08.
- **Recess dependency:** sink/hob placement needs `RECESS_ENABLED` on; that go is part of CV3-06.

## 9. Risks
| Risk | Mitigation |
|---|---|
| Scope creep | Small module set, fixed validation codes, islands and vendor lines deferred. |
| Scan measurement error | Every quote says "subject to site survey"; `siteSurveyRequired` on the card. |
| Few capable vendors at launch | Renoda line and reference estimate do not depend on vendors; ops onboarding; reminders. |
| Range read as an offer / Renoda seen as selling | Server-only range labelled "tahmini, bağlayıcı değildir"; no unit price or vendor subtotal for configured items; platform vendor row cannot receive inquiries; legal wording before CV3-07. |
| Stale clients stripping CV3 fields | Generic capability guard in CV3-01a, API first, no rollback below it. |
| Wall identity across shared rooms | Wall-identity ADR before CV3-03; run reflow owns run items; `RUN_DETACHED` + repair. |
| Non-square scanned corners | 90° ± 5° corner tolerance, fillers outside it. |
| Template changes break saved designs | Immutable revisions, pinned per item, C1-style warnings. |
| Competitors inferring rates | Rates server-only, ≥ 3 vendors and a median band, moderation bounds. |
| Vendor access to a user's home | Frozen minimised copy, recipient-scoped endpoint, consent. |
| Live deploy of half-built features | `CUSTOM_FURNITURE_ENABLED` off by default. |
| Old native builds and quote messages | Text `body` fallback. |
| P3 changes design scope | Room-local runs; `subjectRoomId`/`spaceId`. |
| Schema file contention | Sequenced schema specs across windows (§7). |

## 10. Phases
Each phase: spec → independent architect review → implement (Codex pane) → code/web/API/security reviewers →
checks → local commit. Large phases split further in their spec.

| Phase | Content | Depends on |
|---|---|---|
| CV3-01a | Contracts, no DB: scene fields, `itemDims` resolver + parity test, generic `sceneCapabilities` guard, `resolveConfig` (reject), wall-identity ADR (with roomplan and catalog-v2), body-limit check, feature flag. | — |
| CV3-01b | Tables: lines, templates + immutable revisions, platform vendor row, admin API; cost `configuredLines`. | 01a |
| CV3-02 | Carcass geometry, `ConfiguredItemMesh`, Renoda line seed, perf gate on iPhone. | 01b |
| CV3-03 | Run engine: frame, layout, snapping, ripple, corners (± 5°), opening checks, reflow, exclusions, validation codes. | 01a ADR |
| CV3-04 | Run parts: plinth, cornice, end panels, rendered worktop and its finish option. | 02, 03 |
| CV3-05a | Editor kitchen UX on web and WebView; Playwright mobile + desktop; phone test. | 02–04 |
| CV3-05b | Reference rate cards (admin) and the server-side estimate endpoint; range in the cost panel. | 01b, 04 |
| CV3-06 | Sink/hob via CV2-09 recess (needs `RECESS_ENABLED` go), front built-in slots, appliance profiles, integrated fronts. | 04, 05a |
| — | **First useful release: 01–06** (design a full kitchen with a Renoda estimate), flag on after owner's go. | |
| CV3-07 | Vendor capability, structured service regions, vendor rate cards with moderation, vendor-based band. | 01b |
| CV3-08a | Quote flow API + web: requests, freeze/minimise, recipient endpoint, quote cards, Tekliflerim, consent, quotas, idempotency; security review. | 05, 07 |
| CV3-08b | Native mobile: request summary/consent, Tekliflerim, quote cards, vendor composer. | 08a |
| CV3-09 | General made-to-measure storage (bookcase, TV unit, wardrobe) with an interior grid configurator. | 02, 07, 08 |
| CV3-10 | Gated later: vendor-own lines, islands/peninsulas, drawings + cut list, image-to-3D one-offs, professional role and architecture service (with P3-8). | owner go |

CV3-07 can run in parallel once 01b lands.

ClickUp (owner OK 2026-10-29): parent `z8tj1hrvfa` "Katalog v3"; subtasks 01a `z8tj1hrvfb`, 01b `z8tj1hrvfc`,
02 `z8tj1hrvfd`, 03 `z8tj1hrvfe`, 04 `z8tj1hrvff`, 05a `z8tj1hrvfg`, 05b `z8tj1hrvfh`, 06 `z8tj1hrvfj`,
07 `z8tj1hrvfk`, 08a `z8tj1hrvfm`, 08b `z8tj1hrvfn`, 09 `z8tj1hrvfp`, 10 `z8tj1hrvfq`.

## 11. Owner questions (all recommendations accepted 2026-10-29, D8)
| # | Question | Recommendation |
|---|---|---|
| Q1 | Max vendors per quote request | 3 |
| Q2 | Vendor matching | Approved capability + structured service region against the il/ilçe the user enters; the user picks. |
| Q3 | Range source | Admin reference rates ("Renoda tahmini") until ≥ 3 vendor rate cards cover the region, then a median band. |
| Q4 | Quotas | Free plan: 3 open quote requests; the capability is free for vendors at launch. |
| Q5 | Appliance supply | Per appliance toggle "ben temin ederim / satıcı temin etsin", in the request. |
| Q6 | Legal text | Team/legal approve the range disclaimer and the sharing consent before CV3-07/08. |
| Q7 | ClickUp | One parent "Katalog v3 — ölçüye özel" with one subtask per phase. Needs owner OK. |
| Q8 | Renoda line ownership | Template products as `Product` rows under a non-selling platform vendor row (price 0, never summed, no inquiries, no reviews), so search and favourites work. |
| Q9 | Wall identity | Stable edge ids on `RoomDocument`, decided jointly with the roomplan window (P3). |

## 12. Deliverable checklist (from the handoff)
Goals/non-goals §2 · flows §3 · data model §4 · engine/editor §5.1, §5.3 · authoring and pricing §5.2 · quote
flow §6 · architecture and P3 §7 · licence/performance/mobile §8 · risks §9 · phases §10 · owner questions §11.

## 13. Architect review disposition (rev 1 → rev 2)
| Finding | Applied in |
|---|---|
| F1 per-item dims | §1, §4.2 `itemDims`, CV3-01a |
| F2 wall identity and reflow | §1, §5.1 ADR, reflow, exclusions, ± 5°, Q9 |
| F3 platform products and cost | §4.1, §5.1 `configuredLines`, Q8 |
| F4 template revisions, reject not clamp | §4.1 revisions, §4.2 validation and bounded options |
| F5 generic capability guard | §1, §4.2, CV3-01a |
| F6 worktop and hosting | §4.3 (modules host; worktop rendered; finish as line option), CV3-06 recess |
| F7 quote privacy and rates | §5.2 server-only rates, §6 freeze/minimise/recipient endpoint/region/consent |
| F8 native mobile | §5.3, CV3-08b, text fallback |
| F9 phases | §10 (01a/01b, 05b, release 01–06, flag, 03 after ADR) |
| F10 facts | §1, §4.1 anchors, §4.2 share/copy, `PlanDefinition` entitlement |
| F11 draw calls | §5.3, §8 |
| F12 P3 | §6, §7 `subjectRoomId`/`spaceId`, partitions |
