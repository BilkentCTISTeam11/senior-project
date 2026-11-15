# M9-1f B1 carriers spec rev 1: architect review (2026-11-14)

Reviewed: `M9-1f-B1-carriers-spec.md` rev 1, with `M9-4-P3-surface-lights-spec.md` (server half), parents B2 s8/s10, M9-4 s3.4/3.8/7/owner answers, P1c.
I checked every claim against the code on `feature/m9-5-editor` (31f07499). Read-only review; the only file written is this one.

**Verdict: APPROVE WITH CHANGES.** The light path is the right decision. Two BLOCKs (both in the capture save path, both in the joint
B1+P3 contract) must be fixed before implementation. The SHOULDs are local to the spec text.

## Answers in short

1. **Light path: sound.** Hosts must be `PlacedItem`s (`editor.store.ts:2628-2641`, FLOOR/WALL plus `hostAcceptsGuest`). Captured boxes
   never host, and `SurfacePlacement.swift` has no lane ray-cast. What the owner loses: (a) lane crops still never upload, so matching is
   by size only; (b) `beside`/`room` items get no position on the server, although Q3(a) approved room-local x/z; (c) parent 3.4's
   conflict groups and glass_door positions are deferred (P3 S4). (b) is a real capability loss and needs its own owner line (S7).
2. **Index remap: correct in principle, but gaps listed in S5/S6.** Review objects = `state.input.capturedObjects` (`SurfaceSuggestions.tsx:151`).
   The payload is `remaining` (`flow.ts:116-117`): bulkheads stay as hidden objects at their slot, while converted, suggested and level
   objects are removed. The server strips DETECTOR boxes *before* `create` (`rooms.service.ts:301-306`), and `buildDocument` assigns
   `randomUUID()` 1:1 in the stripped order (`:999`). So "resolve against the payload before the strip" holds only if the resolver maps
   the sent index -> the index after the strip -> `document.capturedObjects[k].id`. P3 must say so explicitly (NIT N1). The home flow
   (`homeUploader.ts:731`) passes no rows: fine. MANUAL and DETECTOR objects have no `rawCategory` (`normalizeCapture.ts:578`), so they
   can never be carriers, but they do shift indices. The generic remap handles that.
3. **Frame: consistent.** Forward `lx = dx c - dz s, lz = dx s + dz c` = `footprintDistance` (`surfaceLane.ts:86-91`) = `clampSurfaceGuest`
   (`surfacePlacement.ts:120-138`). The inverse `x = lx c + lz s, z = -lx s + lz c` equals clamp's write-back and `footprintCorners`
   (`geometry.ts:48`). `buildMatchedItem` keeps the yaw (`capturedYawToGlbFront` is the identity, `proxyPicker.ts:31`, `matchPlacement.ts:61`).
   It does **not** always keep the centre (`clampFootprintClear` plus a slide of up to 5 cm, `:71-80`), and it does not keep the size or,
   for WALL hosts, the yaw (`placedItemRotationY` uses the wall normal, `geometry.ts:31-33`). See S3.
4. **Placement: works for a table (`carriesItems`) and a sofa (soft seat plane, `softHost.ts:24-35`, `surfacePlacement.ts:22-24`).**
   `productDimsOf` copies `categorySlug` and `softHostGuests` (`productDims.ts:92-94`), so a `kirlent` guest matches when the host was
   loaded through the batch, and the slugs must match **exactly** (`includes`): a child slug of kirlent fails. A guest with no pick is
   fine if it goes through `supportGuestDetailed(..., clamp=true)` (`editor.store.ts:2683-2723`). Missing guards: S4.
5. **Protocol: additive is safe.** `z.object` strips unknown keys and there is no `.strict()` in either copy (`protocol.ts:37-43`). The
   parity samples already include `{...view, extra: 1}`. An older web drops `items` and places per product. The ack and the fallback
   are unchanged (`useEditorBridge.ts:92`). 8 x (UUID + key) is far below 32 KB. An invalid `items` array nulls the whole message, so the
   20 s fallback applies (N2).
6. **Tray: see S1/S2.** The deterministic id can exceed the sanitizer's 64-char id limit. `writePendingEntries` drops unknown fields.
   No "already placed" memory exists for P3's rebuild dedupe.
7. **Privacy:** the field list is acceptable for test accounts, but the "less data" claim does not hold (S8). Gate on the phone as well (S8).
8. **Quota/origin: no conflict.** `MANUAL` guests go through `placeDecision(countedPlacements)` (`editor.store.ts:3575-3577`) and the
   hand-off counts one per item (`usePendingPlacements.ts:94-105`). A chip tap is the approval. The guest is a new item and the host is
   not modified. `assertMatchBacking` is not involved.
9. **Existing tests** look at projections of `surfaceItemPlaces` (`captureSurfaceLane.test.ts:355,372`), so the added fields do not break
   them. Test gaps: S9.

## BLOCK

**B1. The capture fails on an API without P3 (or with an older P3).** `ValidationPipe({whitelist, forbidNonWhitelisted})`
(`apps/api/src/main.ts:33-34`) answers 400 "property detectionSummary should not exist". `isInteriorWallRejection` (`flow.ts:158-172`)
retries only for structure errors, so the save throws. The app and the API ship independently (TestFlight vs `deploy.sh`), so this
will happen. Fix (both specs): send `detectionSummary` only when the API advertises support (a `Me.features`/capability flag that the
P3 API sets), **and** on a 400 that names `detectionSummary`, retry once without it (a mirror of `isInteriorWallRejection`, with a test).

**B2. A valid scan is refused by P3's own bounds, and a bad summary fails the scan.** P3 s2 caps `items` at 4 per row, but the class
limits are decoration 6 and cushion 6 (`detectorClasses.ts:103-106`). P3 also answers 400 `VALIDATION_FAILED` for any bad summary.
That breaks the principle the code states at `rooms.service.ts:298`: "a detection never fails a scan". Fix: (a) align the bounds with
the class table: per row <= 6 (better: the class limit), total <= the sum of the limits (30), `cls` in the lane allowlist; (b) declare the
DTO field as `@IsOptional() @IsObject()` only, validate it with zod in `createCapture`, and **drop and count**
(`detection_summary_dropped`) on any failure, never 400. Do the same for a resolved summary over 16 KB, so the CHECK constraint can
never roll back a capture.

## SHOULD

**S1. Chip id length and persistence.** The key regex `^s-[\w-]{1,62}$` allows 64 chars, so `pend-`+key is up to 69 chars, and `sanitize`
drops ids over 64 (`apps/web/src/editor/pendingPlacements.ts:44`). The chip then vanishes on reload. Fix: key = `s-<uuid>` exactly (it
is always the cluster UUID; 38 chars), with the same regex in the protocol, the tray and P3 decisions. Also update `writePendingEntries`
(`:96`), which rebuilds `{id, productId, source}` and would strip `key`. Add a round-trip test.

**S2. Placed keys are forgotten, so P3's tray rebuild duplicates guests.** A keyed chip is removed when its guest is placed
(`editor.store.ts:3692-3696`). Later, "Yerlestirilecekler'e ekle" (P3 s5) re-adds the same key. P3 says "placed items are skipped" but
nothing records that. Fix: when a keyed chip is placed by either path (carrier or host pick), post the `s-` decision `accepted` if a run
exists. Also keep a capped `placedKeys` list in the tray record (same TTL as `handled`), and let the rebuild skip both.

**S3. Use the captured box as the frame, then carry to the host.** The spec adds `local` to `host.position` with the host's yaw. That
is wrong when (a) the matcher slid or clamped the replacement (`matchPlacement.ts:71-80`), (b) the host is WALL-anchored (yaw comes from
the wall normal, `geometry.ts:31-33`), or (c) the user moved or rotated the box per design (`CapturedEdit.move`, `scene-schema/src/index.ts:823-835`).
Fix: `p = capturedPose(box) + R(box.rotationY + move.dRotationY) * local`, then move `p` rigidly from the box pose to the host pose with
the `carryGuests` delta (`surfacePlacement.ts:47-60`); or restrict carriers to FLOOR hosts and say so. Optionally scale `local` by
`hostDims/boxDims` per axis, so a cushion at the end of a 2.2 m scanned sofa lands at the end of a 1.8 m product, not past it. Also
write `capturedEdits.find(e => e.capturedId === carrierId)` (the field is an array, not a map, `index.ts:838`).

**S4. The carrier path must keep the guards of the paths it bypasses.** It skips `addItem` and `pickSurface`. Spell out:
`hostEligible` (not only `hostAcceptsGuest`: no nested host, FLOOR/WALL, `host.id !== guest.id`), `surfaceItemIndex` identity,
`isRunLocked` (`editor.store.ts:4441`), `dragging`/WALKTHROUGH, `ceilingRecessProductRefusal`, and the `addProducts` re-hydrate
(`:4636-4650`). A product that is not `anchorType 'SURFACE'`, or a recessed guest, takes the existing `addItem` path. Set the guest's
`rotationY = placedItemRotationY(host, polygon)` (as `spotGuest`/`surfaceSpot`; the spec gives the guest no rotation) and pass the
polygon to `placedItemRotationY` (the spec omits it). Cancel any open `surfacePick`/`pendingPick` first. Implement step 3 as one
`supportGuestDetailed(room, items, products, guest, true)` call (it clamps, supports and handles recess), then the `surfaceSpot` fallback.

**S5. Carrier candidates = objects that survive into the payload.** Today the nearest object is picked among all visible review
objects (`surfaceLane.ts:103`). These include suggested DETECTOR boxes, converted objects and bulkheads (still visible in the review,
hidden in the payload, `flow.ts:116`). Fix: filter first to visible, not converted, not suggested, not bulkhead, carrier-class objects,
then take the nearest within 10 cm. Otherwise a closer object that gets removed steals the link, while a valid carrier next to it is
skipped. On the server, also refuse a carrier with `visible === false`.

**S6. The carrier class table is too broad.** "Every other lane class -> table, storage" also covers `smoke_detector`,
`security_camera`, `trash_can` and `hob` (`detectorClasses.ts:104-105`). Allowlist only `decoration`, `table_lamp`, `small_appliance`,
`microwave` and `box` (-> table, storage), and `cushion` (-> bed, sofa, chair). `rawCategory` survives a user retype (`store.ts:119`);
state that this is intended or use the corrected category family.

**S7. The cushion hand-off from the phone does not exist.** Cushion and small_appliance rows are hidden on the phone:
`catalogCategoryForCaptureKey('textiles.cushion')` is undefined (kirlent is match-only, `catalog.ts:142`, `surfaceLane.ts:63-66`,
`SurfaceSuggestions.tsx:156`), so they never get a pick or a hand-off chip. The spec's main example (kirlent on a sofa) only works
through P3's proposal chips. Say so in s2 and s5. Also, `surfaceRows` includes these hidden rows, so the summary would upload rows the
user never saw and could not dismiss. Decide: send only rows that were shown, or disclose this in s4 (owner line). Add the
owner-decision line for (1b): `beside`/`room` items get no server position.

**S8. Privacy text.** "Less data than approved" (s4, P3 s8.1) is not accurate. Carrier id + offset gives the room-local position
back exactly (carrier pose + R*local). For linked items it is equivalent to Q3(a); unlinked items have none. Reword it this way.
Data minimisation: do not build `detectionSummary` on the phone unless `ROOM_DETECTOR` is set and an active DETECTOR consent exists
(the `objectPhotosGranted`-style check, `surfaceLane.ts:157-164`). Keep the server drop as the tripwire (it is "not a server
guarantee", `rooms.service.ts:298-300`). Keep the legal-review line (L7/M9-3).

**S9. Test gaps.** Add: older-API 400 -> retry without the summary (B1); 6-item cushion row accepted and a malformed summary dropped
with the capture saved (B2); key/chip-id length and `writePendingEntries` round trip (S1); placed key not re-added by the rebuild (S2);
slid, WALL-anchored and user-moved host (S3); run-locked host, non-SURFACE product and open surfacePick (S4); a suggested or bulkhead
nearest object loses to the real carrier (S5); excluded classes (S6); no summary without consent/flag on the phone (S8); proposal not
yet loaded -> host pick with a hint, not silence (S10).

**S10. The chip is tapped before the proposal exists.** The match run is asynchronous. A chip tapped before `surface[]` arrives, or
before the AUTO apply has replaced the carrier, silently opens the plain host pick. Show the reason (`editor.pending.carrierPending`:
"Konum hazirlaniyor; simdi yerlestirirsen yeri sen secersin"), so a user who waits gets the carrier placement.

## NIT

- N1. P3 s2: write out the index chain `sentIndex -> keptIndex (after the DETECTOR strip) -> document.capturedObjects[keptIndex].id`.
- N2. The web should validate `items[].productId` as a subset of `productIds`. Document that an invalid `items` nulls the whole message (fallback path).
- N3. s2 names the new field both `carrier: {index, category}` and `link`; pick one (`link`).
- N4. Line cites: `surfaceItemPlaces` is `surfaceLane.ts:96-118` (not 80-132), `footprintDistance` is `:86-91` (not 99), `placeSurface` is `editor.store.ts:3663`.
- N5. Exact-slug `softHostGuests.includes` (`softHost.ts:32`): add a test with the seeded kirlent leaf slug of a real product.
- N6. Flags: nothing new and everything off by default is correct. B1's mobile change has no flag of its own; it is gated only by having lane rows (ROOM_DETECTOR). With B1, that is enough.
