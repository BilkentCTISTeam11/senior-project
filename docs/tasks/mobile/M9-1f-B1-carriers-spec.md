# M9-1f B1: surface marks placed on their carriers (spec rev 2, 2026-11-14; architect review applied: `M9-1f-B1-architect-review.md`)

Branch `feature/m9-5-editor` (head 31f07499). Parents: `M9-1f-surface-suggestions-b2.md` (B2 done: lane rows, tray, rev 3 positions; section 8 is the B1 outline this spec replaces), `M9-4-scan-to-editor-matcher-worker.md` (3.4 `detectionSummary`, 3.8 tray, owner answers), `M9-4-P1c-editor-spec.md` (origin MATCH, quota, "never change existing items"). Companion: `M9-4-P3-surface-lights-spec.md` (server and review-sheet half; this spec is the capture and placement half). Paths are repo-relative.
Scope: mobile (JS only), web editor (tray and placement). No Swift change, no scene-schema change to the scene; the DTO, column and shared summary schema are P3 section 2.

## 0. Decision: the light path, not the section 8 heavy path

Section 8 of M9-1f proposed: native ray-casts lane clusters onto carrier tops, emits SURFACE `RoomMark`s with the same `clusterId`, captured carriers become editor hosts. Not done:
- A captured object needs a pose, a height and a server box (`CapturedObjectSchema`); a lane item has only an x/z and w x d, so a mark would invent a height and put tabletop items into the room document, the 150-object cap, the visibility PATCH and Q-O1.
- An editor host must be a `PlacedItem` (`hostEligible`, `editor.store.ts:2628`). A RoomPlan box never hosts. The scene already has the guest mechanism: `anchor 'SURFACE'` + `parentItemId`, a table with `carriesItems`, a sofa or bed with `softHostGuests`/`softHostSeatFraction` (kirlent), `itemSurfaceSupport` (`scene-engine/src/surfacePlacement.ts:15`, `softHost.ts`). It needs the carrier to be a product in the scene (placed by the user or by the P1c matcher).
- `SurfacePlacement.swift` was read: wall/floor/ceiling hit helpers for marks only; no lane ray-cast to extend.
Consequences (section 7): no `det:<clusterId>` saved object, so **lane crops still never upload**, and lane items are matched on size only (P3).

## 1. Verified facts (code read on this branch)

| # | Fact | Where |
|---|---|---|
| B1 | A lane item has `id` (cluster UUID), `size [w,d]`, optional room-local `at [x,z]`; no height | `apps/mobile/src/capture/surfaceLane.ts:27-60` |
| B2 | `surfaceItemPlaces(row, objects)` finds the nearest visible RoomPlan object per item (`on` <= 10 cm, `beside` <= 60 cm, a cushion only beds/sofas/chairs within 30 cm); no index, no offset; the review objects are `state.input.capturedObjects` | `surfaceLane.ts:96-118`, `SurfaceSuggestions.tsx:151` |
| B3 | `buildCapturePayload` removes converted, suggested and level objects (`remaining`; bulkheads stay as hidden objects at their slot); the server strips DETECTOR boxes without consent, then assigns `randomUUID()` in order | `flow.ts:106-125`, `rooms.service.ts:301-306,999` |
| B4 | Hand-off = one deduplicated `productIds` list (<= 8), memory-only on the phone; the web keeps `{id, productId, source}` chips in per-design `localStorage` (`PENDING_TRAY_MAX` 16; `sanitize` drops ids over 64 chars and unknown fields; `writePendingEntries` rebuilds the entry) | `apps/mobile/src/editor/pendingPlacements.ts`, `apps/web/src/editor/pendingPlacements.ts:44,96` |
| B5 | `placePendingPlacement(id)` calls `addItem`; a SURFACE product enters `pickSurface`; the chip goes when the guest is placed (`placeSurface`, `:3663`) | `editor.store.ts:3564-3700` |
| B6 | A matcher replacement is a scene item plus `capturedEdits[].replacedByItemId`; `capturedEdits` is an **array**; a design can carry a per-box `move`/`dRotationY`; `buildMatchedItem` keeps the yaw but may slide or clamp the centre (<= 5 cm) and does not keep the size | `scene-schema/src/index.ts:823-838`, `match/matchPlacement.ts:61-80` |
| B7 | `clampSurfaceGuest` uses theta = `placedItemRotationY(host, polygon)`, `x_l = dx c - dz s`, `z_l = dx s + dz c`: the frame of `footprintDistance` on the phone and of `footprintCorners` | `surfacePlacement.ts:115-138`, `surfaceLane.ts:86-91` |
| B8 | `ValidationPipe({whitelist, forbidNonWhitelisted})` answers 400 for an unknown body property; the save only retries structure rejections (`isInteriorWallRejection`) | `apps/api/src/main.ts:33-34`, `flow.ts:158-172` |
| B9 | `placePending` is in both protocol copies (`z.object`, non-strict) with a parity test; raw messages over 32 KB are ignored | `apps/web/src/embed/protocol.ts:38`, `apps/mobile/src/editor/protocol.ts:38` |
| B10 | `catalogCategoryForCaptureKey('textiles.cushion')` is undefined (kirlent is match-only), so the card hides cushion rows today; `appliances.small` has `kucuk-ev-aleti` | `surfaceLane.ts:63-66`, `catalog.ts:112-142` |

## 2. Mobile: the carrier link (JS)

- **Rows by suggestion slug.** `surfaceRowSlug` uses `matchCategoryForCaptureKey` (lane rows are suggestion-only), so a cushion row becomes visible with "Benzerini bul" on `kirlent` (without this the main example of B1 never reaches the phone hand-off). Hidden-row rules (no slug, 0 products) stay. The card records which classes it shows (`surfaceShown` in the capture store).
- **Carrier classes** (`SURFACE_CARRIER_CATEGORIES`, RoomPlan `rawCategory`): `cushion` -> bed, sofa, chair; `decoration`, `table_lamp`, `small_appliance`, `microwave` -> table, storage. Every other lane class (box, trash_can, hob, cameras, detectors) gets no link. `rawCategory` is read as saved (it survives a user retype).
- **Candidates are the objects that survive into the payload:** visible, not converted, not suggested, not a bulkhead, of a carrier class; then the nearest by footprint distance <= 10 cm (ties: smaller area). `beside` and `room` items get no carrier.
- `surfaceItemPlaces` returns, for a linked item, `link: { index, category, local: [lx, lz] }` (index into the review `capturedObjects`; `local` = the item in the carrier's own frame, metres rounded to 1 cm, `lx = dx c - dz s`, `lz = dx s + dz c`, `c,s = cos/sin(rotationY)`). The cushion `carrier: 'bed'|'seat'` field keeps its name.
- **`detectionSummary` (built here, stored by P3 section 2).** Built only when the account has ROOM_DETECTOR **and** an active DETECTOR consent (the `objectPhotosGranted` style check) and lane rows exist. `buildCapturePayload` takes an optional `surfaceRows` and adds `{version: 1, lane: [{cls, key, count, approx, items: [{id, size, carrierIndex?, local?}]}]}`: only rows the card shows and the user did not dismiss; `carrierIndex` is the carrier's index **in the payload `capturedObjects`** (review index -> `remaining` position; a carrier converted or removed drops the link, the item stays). Keys and numbers only, at most the class limits.
- **Older API.** The global pipe rejects an unknown property (B8): on a 400 that names `detectionSummary` the save retries once without it (a mirror of `isInteriorWallRejection`; the rest of the save logic is unchanged). Deploy order is API first, app after.
- **Hand-off per item.** `surfaceHandoffItems(state, objects)` expands each class pick into `{productId, key?}`: one entry per linked item (key `s-<clusterId>`, at most 3 per class), else one unkeyed entry (the B2 rule). Cap 8 in total, the incoming `place` product first. Keys are exactly `s-` + the cluster UUID (38 chars).
- **Protocol (both copies, parity test).** `placePending` gains optional `items: [{productId, key?}]` (1..8, `key` matches `^s-[0-9a-f-]{36}$`, every `productId` must be in `productIds`; an invalid `items` fails the message and the 20 s fallback applies). `productIds` stays, so an older web places one chip per product. The mobile entry keeps `items`; the ack and fallback are unchanged.

## 3. Web: carrier-aware tray and placement

- **Chip.** `PendingPlacement` gains optional `key`; keyed chips have the deterministic id `pend-` + key (43 chars; unkeyed chips keep random ids); `sanitize`, `writePendingEntries` and the hand-off keep `key`; `addPendingPlacements` dedupes on the id; the record version stays `v1`. The tray record also keeps a capped `placedKeys` list (same 30-day TTL as `handled`): a keyed chip placed by either path (carrier or host pick) records its key, posts the decision `accepted` (P3 section 4) when a run exists, and is never re-added by the P3 rebuild.
- **Carrier source.** At tap time the chip's key is looked up in the current proposal's `surface[]` (P3: `carrierId`, `carrierCategory`, `local`). No proposal, item or `carrierId`: the chip behaves as today (host pick) and says why when the proposal is still pending ("Konum hazirlaniyor; simdi yerlestirirsen yeri sen secersin", `editor.pending.carrierPending`).
- **`placePendingPlacement(id)` for a keyed chip with a carrier** (pure core `planCarrierGuest` in `apps/web/src/editor/match/carrierPlacement.ts`, no store access):
  1. Guards of the paths it bypasses: read-only, `dragging`, WALKTHROUGH, an open `surfacePick`/`pendingPick` (cancelled first), a product that is not `anchorType 'SURFACE'` or is a recessed guest (takes the existing `addItem` path), `ceilingRecessProductRefusal`, `isRunLocked`, quota/no3d/`placementLimit` as today, the `addProducts` re-hydrate of the guest product.
  2. Host = the item with `id === capturedEdits.find(e => e.capturedId === carrierId)?.replacedByItemId`, FLOOR-anchored only (a WALL host's yaw comes from its wall normal). None: the chip stays with "Once {{carrier}} yerine bir urun yerlestir" (`editor.pending.carrierNotReplaced`); a second tap opens the normal host pick (no dead end).
  3. `hostEligible(host, hostDims, guest, guestDims)` (not nested, FLOOR/WALL, `host.id !== guest.id`) with `hostAcceptsGuest`: else "Bu urun {{carrier}} uzerine konamaz" (`editor.pending.carrierCannotCarry`) and the host pick on the next tap.
  4. **Frame:** start from the scanned box: `p = boxPose + R(box.rotationY + move.dRotationY) * local` using the effective captured pose (the design's `move`), scale `local` per axis by `hostDims / boxDims` (clamped after), then carry `p` rigidly from the box pose to the host pose (the `carryGuests` delta: rotate by `hostRot - boxRot`, translate to the host centre). This survives a slid or clamped replacement and a moved or rotated box.
  5. One `supportGuestDetailed(room, items, products, guest, true)` call (clamp, support, soft seat plane, recess), `rotationY = placedItemRotationY(host, room.floorPolygon)`; unsupported falls back to `surfaceSpot(host, ...)` (centre first); still unsupported: the step 3 line with the reason `editor.surface.<reason>`.
  6. One `commit` adds the guest (`anchor 'SURFACE'`, `parentItemId`, origin `MATCH` or `MANUAL` per the rule below, no `wallIndex`); the chip goes, the key is recorded, selection moves to the guest.
- **Origin and quota (rule; owner decision 2026-11-15 replaces the earlier all-`MANUAL` rule).** A surface guest placed on the carrier of a run's `surface[]` entry is `MATCH` under the earned/kept rule (`assertMatchBacking`, P1c section 12; guest rules in P3 section 8): the guest product is one of THAT entry's candidates and the host is the MATCH item that replaced the carrier. It takes no plan quota and logs no PLACE event; it counts toward the 64 matcher cap, and the no-3D rule still applies. Every other placement stays `MANUAL` (a product outside the entry, a host the user placed, a host-pick placement without a carrier, a design already at the cap): counted in the quota, PLACE events logged. The server judges the guest through its parent (the carrier it replaces) and the entry with that `carrierId`; a 422 `MATCH_ORIGIN_INVALID` demotes it like any matcher item.
- **Revert-all.** "Tumunu geri al" keeps a MATCH carrier that has guests (P1c 3.4), the guests (`MATCH` or `MANUAL`) being the user's own taps: neither revert removes a surface guest; "Kutuya don" refuses a carrier with guests as today.
- A11y: the notes reuse the tray live region; chip buttons unchanged.

## 4. Privacy

- The summary holds class keys, counts, sizes, and for linked items a carrier id plus carrier-local offset. That pair **equals** a room-local x/z for those items (carrier pose + offset); items with no carrier have no position on the server. No photo, no session-frame or absolute coordinate, no cluster pose. Q3 (a) (room-local positions stored with the room for test accounts) covers it. Lane crops stay phone-only (no `det:` object, B2 section 4 unchanged); rows the user dismissed or never saw are not uploaded.
- Gated on the phone (ROOM_DETECTOR + DETECTOR consent) and on the server (P3). No consent text change; legal-review line kept (M9-3 / L7: item sizes and carrier offsets derive from the same detections as boxes).
- `M9-1f-surface-suggestions-b2.md` section 10 gets the Q3 update (done with the P3 spec).

## 5. Tests

- Jest (mobile): row visibility by match slug (cushion shown, others as before); carrier classes (cushion on bed/sofa/chair; lamp, decoration, appliance on table/storage; box, trash can, hob, camera, detector none); `beside`/`room` none; suggested, converted, bulkhead and hidden nearest objects lose to the real carrier; `local` for a rotated carrier; review-to-payload index remap and the dropped link; `detectionSummary` bounds, absence (no rows, dismissed, hidden rows, no consent/flag); 400 naming `detectionSummary` retries once without it; hand-off expansion (keys, cap 3 per class and 8 total, unkeyed fallback, `items` subset of `productIds`); protocol parity (both copies, 32 KB); `cropFiles` privacy pin.
- Vitest (web): `planCarrierGuest` (table, sofa seat plane with a seeded kirlent leaf slug, rotated host, slid/clamped host, user-moved box, scaled host, WALL host refused, too small, host not replaced, cannot carry, run-locked); store action (one undo step, quota, chip and key recorded, origin MATCH or MANUAL, MATCH guest quota-free and capped, open pick cancelled, no proposal -> hint then host pick); chip sanitize/round trip with `key` and `placedKeys`; `placePending` with `items`; repeated hand-off id ignored; remount places nothing twice.
- `pnpm lint`, `pnpm typecheck` on mobile, web, scene-engine. Playwright: P3's `match-surface.spec.ts` (chip -> guest on the carrier).

## 6. Gaps (nothing invented)

| # | Gap | Effect |
|---|---|---|
| G1 | Lane items have no height or photo | size-only candidates (P3); the guest rests at the carrier top |
| G2 | `yastik` slug absent (`CUSHION_BED_SLUG` null) | cushions on a bed list `kirlent` |
| G3 | A carrier replaced by a product without `carriesItems` or soft-host data refuses the guest | tray note, user picks a host |
| G4 | WALL hosts, kitchen worktops and wall shelves seen only as detector marks have no carrier link | host pick |
| G5 | A per-category GLB yaw offset (parent risk, abc plan O7) would rotate the guest around the carrier centre | the clamp keeps it on the top |
| G6 | Count-only rows ("≈N") have no items | row only |
| G7 | `beside` and `room` items have no server position (Q3 (a) allowed it) | tray host pick |
| G8 | Two linked items near the same end of a replacement that is shorter than the scanned carrier: each guest is clamped on its own after the per-axis scaling (ratio clamped to [0.5, 2]), with no sibling nudge, so they can end up stacked at the same x | valid supported guests; the user moves one (the host pick path does avoid siblings through `onTopSpot`; B1 code review S7, known limitation) |

## 7. Owner decisions needed

1. Chips per linked item (up to 3 per class) instead of the B2 rule "one pick, one item": built as proposed.
2. Lane crops stay phone-only (no saved `det:` object): uploading tabletop photos needs the B2 section 10 privacy review; not built.
3. Decided 2026-11-15: guests on the carrier of a `surface[]` entry are `MATCH` (earned/kept, quota-free, no PLACE event); all other guests are `MANUAL` (counted, PLACE events).
4. `beside`/`room` items carry no position to the server (G7): the owner approved positions in Q3 (a); this stores less.
5. Cushion rows become visible on the phone (match slug); owner may prefer to keep them server-side only.
