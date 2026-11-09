# CV3-00 — Independent architect review

Reviewed: `CV3-00-custom-furniture-plan.md` rev 1 (2026-10-29), against `main` 5db35a3 in worktree
`renoda-custom-furniture` and, read-only, `renoda-roomplan/docs/tasks/mobile/P3-00-vision.md` and `P3-0-home-model.md`.
Owner decisions D1–D7 are treated as fixed. Every fact below was checked in code, not taken from the plan.

## Verdict: APPROVE WITH CHANGES

The direction is sound. It fits the owner decisions: Renoda line first, capability on existing vendors, range then
quote card, structured templates and no code in data, part list as the single source of truth, server-built snapshot,
and no CSG or GPL dependencies. The domain split is also right: configured modules, runs and quote requests are
separate aggregates.

Two contract problems must be fixed in the plan before the CV3-01 spec is written, because CV3-01 freezes them into
stored data:
- per-instance dimensions (F1);
- run wall identity and reflow (F2).

The plan also states several facts as "verified current state" that are only specs on `main`: the capability guard,
`wallRef`, and CV2-04 `effectiveFit`. The remaining findings are model gaps that the phase specs would otherwise
discover late.

Most of the verified facts in §1 hold:
- `PlacedItemSchema` is at `scene-schema/src/index.ts:239-254`, and `CurtainRailSchema` at `:287`.
- `productDimsOf` is at `productDims.ts:45`, and `ProductDims` at `validation.ts:68-91`.
- Also confirmed: `wallsOf` `polygon.ts:146`, `alongWall` `wallMount.ts:14`, `findFreeOffsetOnWall` `openings.ts:54`,
  `snapFootprintToWalls` `snap.ts:33`, `reprojectWallItems` `wallReproject.ts:149`, `wallMountRefusal`
  `wallMount.ts:114`, private `mergeMeshData` `extrude.ts:276` and `baseboardSegment` `:1176`, `toGeometry`
  `RoomShell.tsx:49`, and the bridge messages in `embed/protocol.ts:9-45`.

Exceptions are listed in F5 and F10.

---

## Findings

### F1 — BLOCKING — Per-instance dimensions do not fit the productId-keyed dims contract

**Evidence**
- `ProductDims` is keyed by product (`validation.ts:68-91`, field `productId`).
- The server builds `Map<productId, ProductDims>` (`apps/api/src/rooms/designs.service.ts:340-427`) and passes it to
  `validateScene(roomDoc, scene, dims, …)` (`:436`).
- `reprojectWallItems`/`repairDetachedWallItems` take a `ProductMap` keyed by product id (`wallReproject.ts:31-32`,
  lookup at `:166`).
- `summarizeCost` looks up `products.get(item.productId)` (`cost.ts:72`).
- In total there are 17 `get(<x>.productId)` lookups in `packages/scene-engine/src` and 39 across the engine plus
  `apps/web/src/editor`: `editor.store.ts` `dimsOf`, `recessSelectors.ts`, `three/PlacedItemMesh.tsx`, plus
  `surfacePlacement.ts`, `recessPlacement.ts` and `lighting.ts`.
- CV2-04 §2.4 needed the same thing for curtains ("`ProductDims` is passed an override per item"), but it is a spec
  only. `effectiveFit` does not exist on `main`.
- Plan §5.1 says "`productDimsOf` and footprints read config dims". That is not possible: `productDimsOf` maps one
  product row, and two instances of the same template at 60 cm and 90 cm need two different dims.

**Change**
1. In §4.2/§5.1, define one per-item resolution step, for example
   `itemDims(item, productDims, templateRev) → ProductDims`, as an item-keyed map built once per evaluation
   (`dimsByItem`).
2. Make CV3-01 own the migration of every product-keyed lookup to it. The spec must contain the audited call-site
   list, covering:
   - validation (footprints, overlap, wall too short, door swing, walkway);
   - surface support and recess;
   - wall reprojection;
   - lighting;
   - cost;
   - editor selectors;
   - `PlacedItemMesh`.
3. Make CV2-04's `effectiveFit` override use the same hook, so the code has one exception mechanism, not two.
4. Acceptance criterion: an editor-vs-server parity test on one scene with two instances of the same template at
   different widths.

### F2 — BLOCKING — Run wall identity and reflow do not survive the way rooms are actually edited

**Evidence**
- Rooms are shared. `Room` 1:N `Design` (`schema.prisma:1136-1163`, `:1196-1220`), and `RoomView.designCount`
  (`rooms.service.ts:62`).
- A room edit reprojects only the scene open in the editor: `setRoom` → `reprojectWallItems(s.room, room, …)` at
  `editor.store.ts:2917-2925`.
- Other designs of the room get only the load-time `repairDetachedWallItems(room, saved, …)` (`editor.store.ts:1535`).
  It has no old room.
- CV2-10's `wallRef` rule is an exact edge match (1e-6 m). A moved, split or deleted edge becomes an orphan and is
  "never silently attached to a different wall" (`CV2-10-skirting-presets.md` §3, lines 64-68). Applied to runs, every
  wall move orphans every run in every design that was not open at the time.
- The plan's "runs reflow per CV2-12b semantics" is the wrong semantics:
  - `reprojectWallItems` is proportional (`f = along_old / L_old`, `wallReproject.ts:5-9`).
  - It also carries a FLOOR item "standing against a wall" proportionally along the wall (`:166-186`).
  - Base modules are such items, so the existing code would spread a packed run apart or push its modules together.
- `wallRef` itself is not on `main`. A search finds no `wallRef` in `packages/*/src` or `apps/*/src`.
- Scanned rooms are rarely exactly 90°. The plan's blind and L corner blocks assume square corners.

**Change**
1. §5.1 must specify a run reflow algorithm:
   - Keep the module widths and anchor the run to its fixed end: a corner, else the run start.
   - Repack and re-clamp `start`/`end` to the new wall.
   - Report `RUN_OVERFLOW` and never delete.
   - Write back the new `wallRef`.
2. Run-owned items (`runId` set) are excluded from `reprojectWallItems`, `repairDetachedWallItems` and
   `pinFixedItems`. Run reflow is their only mover.
3. For run-owned wall units, `item.wallIndex` is derived from the run, never stored as a second truth.
4. Decide how designs that were not open recover after a room edit. Pick one and record it as an ADR in CV3-01:
   - (a) **Preferred:** stable edge ids on `RoomDocument`, coordinated with P3-0. P3's connections at shared doors and
     its wall edits need stable wall identity anyway.
   - (b) A server-side fan-out of run reflow when a room is saved.
   - (c) A load-time geometric reattach (nearest parallel edge within a tolerance), plus a `RUN_DETACHED` warning and a
     repair action.
5. Define a corner tolerance, for example 90° ± 5°. Outside it there is no corner block: the runs end with fillers and
   `CORNER_MISMATCH`.
6. The corner link must be reciprocal: both runs reference each other, validated in the schema `superRefine`.
7. The wall reference resolver is shared with CV2-10 and lands with whichever ships first. CV3-01 must not depend on an
   unbuilt CV2-10.

### F3 — MAJOR — Renoda-line modules as ordinary `Product` rows collide with cost, inquiry and catalogue behaviour

**Evidence**
- `Product.vendorId` and `Product.price` are required (`schema.prisma:588`, `:593`). A platform line therefore needs a
  vendor row and a fixed price.
- `summarizeCost` prices every item at `Product.price + variant delta` and groups by vendor (`cost.ts:66-80`).
- The design screens and the inquiry flow consume these vendor subtotals:
  - `withInquiryFlags` (`designs.service.ts:124-132`);
  - `designAttachment` (`messaging.service.ts:358-389`);
  - mobile `DesignInquiry.tsx`.
- So a kitchen would show a fixed "Renoda" subtotal and offer "ask this vendor" to the platform. This contradicts D3
  (range only) and reads like Renoda selling (CON-02).
- Catalogue cards, reviews and favourites would also show a fixed price. Plan §4.1 chose "kind OBJECT so search,
  category, favourites, reviews keep working".

**Change**
1. Add an owner question and a data rule.
2. The Renoda line is owned by a platform vendor row that:
   - has `contactPrefs.inquiry=false`;
   - is hidden from store pages;
   - has reviews off.
3. Configured items (`config` set) are excluded from `CostSummary.lines`/`vendors` and appear in a new
   `configuredLines` section, with a range and no unit price.
4. Product cards show "ölçüye göre — tahmini aralık" instead of `price`.
5. Fix what `Product.price` means for these rows: 0, or a "from" figure that is never summed.
6. State the alternative in the plan: keep templates out of `Product` entirely and lose search/favourites. Let the
   owner choose.

### F4 — MAJOR — Template revisions are not modelled; "clamp on every save" breaks saved designs and snapshots

**Evidence**
- §4.1 has `ProductConfigTemplate` 1:1 `Product` with a `templateRev` column, which allows one live revision only.
  §4.2 pins `config.templateRev` per item, and §4.3 freezes "template, rev".
- Precedents:
  - assets are pinned per version (FR-AST-07; `products.service.ts:319-320` serves every validated version);
  - a narrowed rule must not block a design that kept its stored state ("C1", `designs.service.ts:249-250`, and
    `PreviousAnchors` in `anchors.ts:62-74`).
- §4.2 says both "clamps" and "rejected, not silently fixed".
- `options: Record<string, string | number | boolean>` is unbounded. `FinishRef` and `HandleRef` are undefined.

**Change**
1. Add an immutable `ProductConfigTemplateRevision (productId, rev, params, layout, slots, createdAt)`. The template
   row points to the current revision.
2. Validate items against their pinned revision.
3. An unchanged item on a retired revision gives a WARNING (C1-style). A changed config must use the current revision.
4. Snapshots store the resolved revision payload, not just its number.
5. Wording: reject, never clamp.
6. Bound `options` in Zod: at most about 32 keys, keys ≤ 32 chars, strings ≤ 64.
7. The server rejects option keys and values that the pinned revision does not declare.
8. Define `FinishRef`/`HandleRef` as ids into the line's option lists, never free text or URLs.

### F5 — MAJOR — The old-client guard is presented as existing; it is not, and three incompatible designs are in flight

**Evidence**
- No `SCENE_CAPABILITY_REQUIRED`, `CLIENT_OUTDATED` or scene-capability check exists in `apps/api/src`.
  `health/capabilities.ts` is an API-image capability list for the importer, not a scene guard.
- CV2-04 §2.3 proposes a stored `features` marker with 409 `CLIENT_OUTDATED`.
- CV2-10 §3 proposes a request flag `skirtingPresetV1` with 409 `SCENE_CAPABILITY_REQUIRED`. It already says to
  "reuse an existing capability mechanism if another reviewed task introduces one".
- Both specs note that the mobile editor is the server-served web page (CV2-04 §2.3; CV2-10 §1, mobile row). The
  real risks are stale browser tabs, cached bundles and an API rollback, not "old app builds" (plan §8).
- Stripping `config` silently would turn every module into a default-size box. That loss is worse than losing a
  skirting preset.

**Change**
1. Correct §1. Specify one generic mechanism:
   - a request field `sceneCapabilities: string[]` on save, check and any AI-apply path;
   - a pure registry `requiredSceneCapabilities(scene)` evaluated over stored ∪ submitted;
   - 409 `SCENE_CAPABILITY_REQUIRED` with no write.
2. The first of CV2-04, CV2-10 and CV3-01 to land builds the mechanism; the others register their keys. Coordinate
   this with the catalog-v2 window.
3. It must land in CV3-01 before any CV3 field can be stored.
4. In §8, reword "old app builds" as "stale web tabs and API rollback". Native old builds matter for messaging (F8).

### F6 — MAJOR — The worktop as a scene-level run part breaks CV2-08/09 hosting and double-prices the worktop

**Evidence**
- A CV2-08 surface host must be a placed item: `surfaceHostOf` requires `parentItemId` → a FLOOR/WALL `PlacedItem`
  with no parent (`surfaceBindings.ts:11-35`). The recess code has the same rule (`recessPlacement.ts:306-307`).
- A run worktop is not an item, so §4.4's "keeping CV2-08/09 hosting on run worktops" cannot work as written.
- CV2-09 already models sinks and hobs as recess guests of `tezgah`/`mutfak-dolabi` hosts, and taps as CV2-08 guests
  on worktop roots (`CV2-09-recessed-items.md` lines 57, 90). It leaves slots only for front built-ins (09c, lines
  18-20).
- The plan adds a second cutout path ("SINK_TOP/HOB_TOP slot, cutout by construction").
- `SurfaceTarget` is FLOOR|WALL|CEILING and `SurfacePriceUnit` is M2|LITRE (`schema.prisma:543-551`). A "worktop
  SURFACE product priced per running metre" therefore needs `ALTER TYPE` on shared enums, which §4.1 forbids.
- §5.2 also prices "worktop per m/m²" on the rate card, so the worktop would be priced twice.

**Change**
1. Choose one host model in the plan:
   - Either the run worktop becomes a host with a synthetic id (for example `run:<id>:worktop`), and
     `surfaceHostOf`/recess are extended for it;
   - or base modules stay the hosts, with their top at worktop height, and the worktop is only rendered.
2. Have the CV2-08/09 owners review the choice.
3. Sinks and hobs reuse the CV2-09 recess metadata and cutout pipeline. CV3 slots are only for front built-ins (oven,
   dishwasher, fridge, microwave), matching CV2-09c.
4. This puts CV3-06 behind the `RECESS_ENABLED` go. Say so.
5. The worktop finish is a line option priced by the rate card. A SURFACE product is at most a visual reference.
   Otherwise add a new `ProductWorktopSpec` table rather than altering the shared enums.
6. Slot guests need an explicit overlap exemption with their host.

### F7 — MAJOR — Quote flow: the vendor's 3D view reads a live design; minimisation and rate confidentiality are missing

**Evidence**
- `Message.attachedDesignId` points at the live `Design`, with `onDelete: SetNull` (`schema.prisma:1262`, `:1270`).
- `Design` has no history (`:1196-1220`).
- Today vendors never see a scene, only `attachedSummary` filtered to their own lines (`messaging.service.ts:367-368`;
  `vendor-inbox.service.ts:236-270`).
- The plan's "read-only 3D design" for the vendor (§3.2.3, §6.3) is therefore a new access path to a user's home
  geometry. As written, it would show later edits, not the frozen request.
- The plan's snapshot (§4.3) contains the range "and its source (vendor rates)".
- Rate cards are "evaluated … on web and API" (§5.2). With min–max over two vendors, either vendor, or any user, can
  infer the other vendor's rates.
- The user has no location field (`User`, `schema.prisma:27-70`), so "vendors serving the region" has no input.

**Change**
1. `QuoteRequest` stores a frozen, minimised `scene` plus `room` copy and the resolved template revisions. The copy
   contains:
   - run-owned items, slotted appliances, the room shell and openings;
   - no captured raw scans and no future M9 photo textures;
   - other vendors' products dropped, or shown as neutral boxes;
   - the room and design name only if the user opts in.
2. Add a recipient-scoped read endpoint that:
   - checks vendor membership;
   - checks that the recipient is not revoked;
   - never touches the live design.
3. The vendor-facing snapshot omits the indicative range and its source.
4. Rate cards never reach clients. The server computes the range from the saved design (for example
   `GET /designs/:id/estimate`).
5. Rate cards are admin-moderated and bounded against the reference rates (for example 0.5–2×).
6. Raise the vendor threshold to ≥ 3, or show a median band.
7. The user enters il/ilçe for each request. It is stored on the request and matched against structured regions
   (`StoreLocation.city` exists at `:339`).
8. Record consent in `UserConsent` (`:168`) with a text version.
9. The server re-validates every recipient: APPROVED vendor, ACTIVE capability, region, inquiry preference, not
   restricted.
10. Sending uses an idempotency key.
11. A quote can be sent only by the recipient vendor, for the current revision, with a bounded amount. Supersede and
    withdraw are audited.

### F8 — MAJOR — Native mobile messaging and vendor screens are out of scope as written

**Evidence**
- Mobile messaging and the vendor area are native. See `apps/mobile/src/messaging/DesignSnapshotCard.tsx`,
  `DesignInquiry.tsx` and `InquiryList.tsx`, and `apps/mobile/src/app/(vendor)`.
- The WebView bridge carries only `ready`, `share/image`, `auth/refresh`, `nav`, `editor/state`, `perf` and `error`
  (`protocol.ts:24-45`).
- §5.3's "no new bridge messages needed" holds for the editor only.
- Old native builds rendering a `Message` with `quoteId` would show only `body`.

**Change**
1. CV3-08 names the mobile surfaces: request summary and consent, Tekliflerim, quote cards in threads, and the vendor
   quote composer. Each is native or a WebView panel, following the M6 hybrid parity decision.
2. Split CV3-08 into 08a (API and web) and 08b (mobile).
3. Every quote message has a readable `body` fallback, for example "Teklif: 85.000 TRY · 30 gün geçerli · keşif
   gerekli". Old builds then degrade gracefully.
4. "Teklif iste" from the WebView editor uses the existing `nav` message.

### F9 — MAJOR — Phase ordering and splitting

**Evidence**
- §10 calls 01–05 the "first useful release (design a kitchen with a Renoda estimate)". But:
  - `indicativeRange` and the reference rates are in CV3-07;
  - appliances, sink and hob are in CV3-06;
  - CV3-04 already contains hob and sink cutouts, which need the CV3-06 appliance profiles (and F6).
- `main` deploys live (renoda.app), and CV2-09 shipped inert behind `RECESS_ENABLED` (`apps/api/src/config/env.schema.ts:18`).
  The plan has no feature gate.
- CV3-01 bundles the schema, guard, engine, Prisma tables and admin API.

**Change**
1. Split CV3-01 into two parts:
   - 01a: schema fields, per-item dims (F1), the generic guard (F5) and the wall-reference contract (F2), with no DB;
   - 01b: tables including template revisions (F4), the platform owner row (F3) and the admin API.
2. Move the reference-rate estimate (admin reference rates only, computed on the server) into CV3-05, or a new 05b.
   Vendor rate cards stay in 07.
3. Move the cutouts to 06.
4. The first useful release is 01–06.
5. Gate all user-facing parts behind a server and web flag, `CUSTOM_FURNITURE_ENABLED` (default off), until the owner
   gives the go.
6. Start CV3-03 only after the F2 wall-identity ADR is agreed with the P3/roomplan and catalog-v2 windows.
7. CV3-07 can run in parallel once 01b lands.

### F10 — MINOR — Smaller factual corrections

- `InquiryThread` has no `source` field (`schema.prisma:1229-1253`). "Source gains QUOTE" means a new column or enum
  on a new table. Prefer linking from `QuoteRequestRecipient.threadId`.
- Anchors are `Product.anchorType` ∪ the category's `allowedAnchors` (`anchors.ts:30-35`), not "per category". A
  module's anchor is fixed by setting `Product.anchorType` and using a module category with no extra anchors. No
  12d override is needed.
- CV2-04 (`CLIENT_OUTDATED`, `effectiveFit`), CV2-10 (`wallRef`, `SCENE_CAPABILITY_REQUIRED`) and CV2-12 12d are
  specs, not code. Label them as such in §1.
- A public share drops items whose product is not published (`sharing.service.ts:124`). This would orphan slot guests
  and run modules. Run-owned and slotted items must be filtered together.
- A design copy (`sharing.service.ts:226-247`) remaps opening ids. Any new cross-reference in runs (for example to
  openings) must be remapped too.
- The free-plan quota needs a new `PlanDefinition` column or entitlement key (`schema.prisma:196-226`).

### F11 — MINOR — The draw-call budget conflicts with per-item interaction

**Evidence**
- "≤ ~10 draw calls per run" means merging geometry across modules.
- The editor selects, drags, outlines (`Edges`) and hovers each `PlacedItem` as its own mesh
  (`PlacedItemMesh.tsx:3`, `:98-153`).

**Change**
1. Budget per module instead: ≤ 4 draws (carcass, fronts, handles; the worktop, plinth and cornice are per run).
   A U kitchen is about 100 draws plus the shadow pass.
2. Measure this in CV3-02 on the reference iPhone.
3. Merging static, unselected modules per run is a later optimisation.
4. The memo key is the config hash + template revision + finishes.

### F12 — MINOR — P3 alignment

**Evidence**
- P3-0 adds `Design.homeId` and keeps `SceneDocument` unchanged (`P3-0-home-model.md` lines 138-139, 285).
- P3-7 will make designs span rooms.
- P3-4 partitions are interior walls.

**Change**
1. `QuoteRequest` carries the subject `roomId` now (and `spaceId` once P3-0 lands), so a home-level design can quote
   "the kitchen" alone.
2. Run frames, snapshots and future elevations stay room-local.
3. State that a run on a P3-4 partition uses the same `{structureId, side}` reference and follows F2 identity.
4. Route the F2 stable-edge-id ADR through the roomplan window, so P3 and CV3 do not invent two wall identities.

---

## Summary for the orchestrator

| # | Severity | One line |
|---|---|---|
| F1 | BLOCKING | Config dims need an item-keyed dims resolver; today all ~39 engine/editor lookups are by productId |
| F2 | BLOCKING | Run wall identity: rooms are shared, `wallRef` orphans on moves, CV2-12b is proportional; define reflow, exclusions, recovery ADR, corner tolerance |
| F3 | MAJOR | Renoda-line Products need a vendor and a price, which leak into cost subtotals, inquiries and cards; exclude configured items, owner question |
| F4 | MAJOR | Add immutable template revisions, C1-style compatibility, bounded `options`; reject, never clamp |
| F5 | MAJOR | The capability guard is not in code and CV2-04/CV2-10 diverge; build one generic `sceneCapabilities` mechanism in CV3-01 |
| F6 | MAJOR | The run worktop cannot host CV2-08/09 guests, duplicates CV2-09 sink/hob recess, needs shared enum changes and is double-priced |
| F7 | MAJOR | The vendor 3D view must use a frozen, minimised, recipient-scoped copy; rate cards stay server-side and moderated; user region and consent inputs needed |
| F8 | MAJOR | Native mobile messaging and vendor screens are missing from CV3-08; split 08a/08b, add a `body` fallback |
| F9 | MAJOR | Phase fixes: split 01a/01b, estimate before 07, cutouts in 06, release = 01–06, feature flag, 03 after the wall ADR |
| F10 | MINOR | Fact fixes: no `InquiryThread.source`, anchors are per product, specs labelled as specs, share/copy/quota details |
| F11 | MINOR | The draw-call budget conflicts with per-item selection; budget per module and measure |
| F12 | MINOR | P3: quote carries `roomId`/`spaceId`, room-local frames, shared wall identity ADR with roomplan |
