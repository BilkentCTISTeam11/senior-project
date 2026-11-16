# P3 review of M9-2 (detector, marks and crops in home capture), 2026-11-10

Reviewed: `renoda-m9/docs/tasks/mobile/M9-2-home-capture-detector-spec.md` rev 2, against P3's home capture code on
`feature/p3-0-home-model` (merged with main). Code reading only; M9's code and device behaviour were not checked.

## Answers to the spec's questions

1. Frame verdict: accept "room-local, reset per room". The run-2 verdict is in `P3-1c-exterior-probe.md` (lines
   196–206): `sharedFrame:false`, 18 of 23 rooms `sessionReset`. `P3-1-results.md` only has run 1.
2. Host hooks, sidecar, folder rule: accept with changes (S1–S3, S6).
3. Uploader order, `unpaired`, hidden detections: accept with changes (B1, B2, S3, S4).
4. `buildCapturePayload`: P3 owns the merged function; the seam is B1.
5. Throwaway probe branch and baseline: accept with conditions (S7).

## Blockers

- **B1 Detections must not go through `normalizeCapture`.** Merged marks become `source:'MANUAL', visible:true`
  (`normalizeCapture.ts:523-526`), door/window marks create openings (`:474-507`), they enter the 150 slice and feed
  `deriveRoomStructure` (`flow.ts:69-75`), so a detected cabinet can become a bulkhead or column. Build DETECTOR
  objects separately, project them with `meta.frame`, append them after `remaining` (`flow.ts:74-87`), cap them at
  150 minus the RoomPlan count, omit null fields (the DTO rejects null), clamp to the DTO bounds.
- **B2 A detection must never fail a room POST.** Today a 400 marks the room `failed` and the scan is lost
  (`homeUploader.ts:713-737` only retries for interior walls). First fallback: retry without detections.
- **B3 Crops must live under the session folder** (`<session>/crops/<i>/…`), not `home-object-crops/`: otherwise
  `prune`, `delete`, `deleteAll` (`HomeCaptureStore.swift:335-398`) and backup exclusion do not reach them, and the
  guard forbids `Home*` files from naming `RoomCrop*`.

## Should fix

- **S1 Sidecar.** Host commit and the bridge's pairs write would both edit `detector-<i>.json`: use a locked
  read-modify-write like `updateRoom` (`:261`) or a separate `…pairs.json`. Adding the name to
  `isHomeCaptureFileName` lets JS read the whole file, poses included: keep a native-only file and a small
  JS-readable marks/pairs file.
- **S2 `final` vs commit.** `final` is set in `finalizeLastRoom` (`HomeCaptureHost.swift:651-662`) and the uploader
  posts final rooms; `commitRoom` is async, so marks would often miss the POST. Write
  `detector: pending|ready|none` into the room file and set `final` only when it is terminal. Keep the `finishEnd`
  order asserted by the guard.
- **S3 Hook points.** Rooms also end through thermal critical, tracking failure, background, the stop watchdog and
  `restartTimeout`; all pass the `.stopSession` action (`:433-434`): hook there. Use the machine's `roomGeneration`,
  make `roomStarted` idempotent, run commit and sidecar writes off the main actor.
- **S4 Uploader.** `unpaired` goes inside the `saved && scan && !uploaded` block (`homeUploader.ts:658-664`), before
  the mark. `sent` is the list after `buildCapturePayload`. Record "detections included, count n" in the ledger
  before the POST. Replay ignores bodies (`home-capture.service.ts:80-93`). `HOME_NOT_FOUND` reset flips rooms to
  `deleted`: crops go off. `roomTerminal` and the final delete must include crop state. No race with the layout PUT
  (it touches placements, connections, levels and stair seeds only). Start the crop job only after the session ends.
- **S5 Review state.** `capturedObjectVisibility` is capped at 50 per PATCH (`room.dto.ts:418`); the visibility
  PATCH does not set `userCorrected` (`rooms.service.ts:1616`), so "unreviewed" must live in the sidecar/ledger or
  a new field.
- **S6 Anchor.** `RoomView` has no `captureAnchor`; use the ledger's `room.origin` (`homeUploader.ts:686-689`).
- **S7 Guards and thermal run.** `HOME_FILES` becomes a `Home*.swift` glob; new bridge functions join
  `BRIDGE_FUNCTIONS`; `writeSidecar` reuses the private `write`; P3-2 §3.3 is amended. The real control is the
  frame-reader allowlist. The throwaway branch must be cut from a committed head and will replace P3's dev client
  on the owner's phone: schedule it. The probe A/B leaves out the uploader, layout persistence and preview: measure
  again briefly on the production host at the end of Phase 1.

## Privacy

- Images cannot leave the phone for a non-flagged account except by client trust; crop endpoints are server-gated,
  DETECTOR geometry is not.
- Phase 2's server side needs its own security spec: flag re-check on every call, crop retention versus room
  retention, purge when the flag is removed.
- Camera poses in the sidecar stay on the phone for 14 days: needs the §3.3 amendment.
- Open decision: P3 gates the detector on `__DEV__` and the release guard rejects the model in Release. If flagged
  test accounts use Release builds, that needs an owner decision.
