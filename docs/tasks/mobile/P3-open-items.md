# P3 — open items

Status: 2026-11-10. Branch `feature/p3-0-home-model` (pushed to origin as a backup on 2026-11-10; no PR). Source: the
2026-11-10 audit of the branch against `origin/main` ([P3-prep-merge-readiness.md](P3-prep-merge-readiness.md)), checked
against the code and the docs listed in each row. Phase status is in [P3-00-vision.md](P3-00-vision.md) §8, decisions in
§9.

Owners: **P3 window** (this RoomPlan window), **LV window** (level capture, `LV-00-plan.md`), **M9 window** (detector and
legal review), **owner decision** (Ulaş decides first), **team** (needs a team call, not only the owner).

The merge steps (migration renames, `validateStructures`, api-client regeneration, native rebuild) are not repeated
here; they are in [P3-prep-merge-readiness.md](P3-prep-merge-readiness.md) under "Deferred to the merge step".

## Acceptance gates (vision §8)

| Item | Why it matters | Owner | Next step |
|---|---|---|---|
| Golden corpus of real multi-room and stair scans | Vision §3.7 makes the corpus a gate "from P3-2 onwards": each phase must pass the whole corpus. The only fixture under `tools/p3/fixtures/` is `apply_fit_parity.json`; run files with the owner's home are never committed (`tools/p3/README.md`). | P3 window, with the owner's scans | Choose which runs become geometry-only fixtures (flat, villa, duplex, open plan, stairs) and write the test that replays them. Run files stay outside the repo. |
| Performance budget check | Vision §4 sets the budget (what you see is what loads). No measurement exists for a large home in the web dollhouse or on the phone. | P3 window | Measure the 4-storey, 17-room home on a mid-range phone and in the web dollhouse; record the numbers against §4. |

## Unbuilt parts

| Item | Why it matters | Owner | Next step |
|---|---|---|---|
| P3-3d: manual placement | Rooms the capture could not place (`placed: false`) are drawn in a "Yerleşmedi" strip beside the plan and cannot be moved (`P3-3-home-view.md` §3, "Unplaced detection"). Two placed rooms that overlap are also only marked. | P3 window | Write the P3-3d spec (move and rotate a room on the plan, snap a door to a door), architect review, build. |
| ~~P3-3e: plan-based onboarding~~ | Decided 2026-11-10 (owner's reference video): the home overview, outside → level → room → editor. Built: C1–C4, C6–C8 ([P3-3e-home-overview.md](P3-3e-home-overview.md)); furniture boxes (C5, C9) not built; device test E27 pending. | P3 window | E27, then e3. |
| P3-4: open plan, zones, partitions | Open kitchens and corners behind short partitions are not recognised as separate or joined spaces (vision §1, room boundaries). Not started. | P3 window | Spec after P3-3d. |
| P3-5: resume later | Wanted in the first release unless it makes the work much harder (vision §9, decision 4). The ARWorldMap may be stored on the device (decided 2026-10-30). Not started. | P3 window | Spec: relocalisation or snap at a shared door. |
| P3-2g-d: home door matching | Doors kept on interior walls (P3-2g-b/c) are not yet read as sources for door matching between rooms: §6.5 extends `DoorOpening` in `homeDoors.ts` to structure hosts (`P3-2g-interior-wall-openings.md` §6.5, status line). | P3 window | Build per §6.5. |
| P3-2g-e: web plan, kind label, extrude test | Per §7 the web floor plan (`FloorPlanView.tsx`) should draw structure openings, the style sheet should show their kind label, and a scene-engine extrusion test and a Playwright case are listed. Not built (status line of the spec). | P3 window | Build per §7. |
| P3-2d: validation doc | `P3-2-validation.md` (the phone protocol for home capture) was never written (`P3-2-multi-room-capture.md` §9). | P3 window | Write it from the E13–E20 results and the device checks still open. |

## Decisions and policy

| Item | Why it matters | Owner | Next step |
|---|---|---|---|
| ~~Room quota (Q-A): 10 rooms vs a 17-room home~~ Decided and built 2026-11-10: a home is one unit, 30 rooms per home ([P3-quota-home.md](P3-quota-home.md), `7fa8a20f`, `ebadda3c`). | Every scanned room counts as one room (`RoomsService.create`, `apps/api/src/rooms/rooms.service.ts:514` calls `assertUser(..., 'room.create')`; check at `apps/api/src/entitlements/entitlements.service.ts:93-94,175-177`; home capture goes through it at `apps/api/src/homes/capture/home-capture.service.ts:111`). Premium plans allow 10 rooms (`apps/api/src/bootstrap/plans.ts:53,68`), the free plan 1 (`plans.ts:38`). The owner's home has 17 rooms, so the uploader pauses at the 11th (`QUOTA_EXCEEDED`, `apps/mobile/src/capture/homeUploader.ts:224`). Interim rule D1 in `P3-2-multi-room-capture.md` §10. | Owner decision | Decide what the quota counts: homes, rooms, or spaces up to a cap per home (`P3-0-home-model.md` §8, Q-A). |
| ~~Raw-scan share in Release builds~~ | **Decided 2026-11-10 and implemented:** sharing a raw scan (it carries the room geometry) exists in test builds only. The share button and handler in Settings, Raw scans (`apps/mobile/src/app/settings/raw-scans.tsx`) and in the capture review (`apps/mobile/src/app/rooms/capture-review.tsx`) are behind `__DEV__`; the list and delete stay in Release. Static check in `apps/mobile/src/__tests__/devGates.test.ts`. | Done | None. |
| Image models (SAM 3D) wait for M9's legal review | Vision §9, question 6. CON-12 applies. | Owner decision, M9 window | Wait for the M9 legal review; no work here before it. |
| Server-side retention of soft-deleted room geometry | `RoomsService.remove` sets `deleted_at` on the room and its designs, hard-deletes the room's home connections and soft-deletes the home when it was the last space (`homes.afterRoomDeleted`); the room document itself is kept (`apps/api/src/rooms/rooms.service.ts:476-488`). No job in `apps/api/src` or `apps/worker/src` hard-deletes rooms, so the geometry of a deleted room stays in the database. Matters for KVKK and the privacy text. | Team | Decide the retention period; then add a purge job and update the consent text if needed. |

## Data model and API gaps

| Item | Why it matters | Owner | Next step |
|---|---|---|---|
| `RoomType.STORAGE` | The enum has no storage type (`apps/api/prisma/schema.prisma:370-384`: LIVING to RETAIL). The "Depo" chip maps to `OTHER` (P3-2 §10, D2); `P3-2f6-review-ux.md:48` deferred a `STORAGE` type to a later task. | P3 window | Migration and DTO change after the merge step; map the chip to it. |
| Room rename does not bump `homes.updated_at` | A home with `name = null` shows its primary room's name (`schema.prisma:1236`). A room-only rename (`apps/api/src/rooms/rooms.service.ts:244-255`) does not take the home lock, so `homes.updated_at` stays the same although the displayed home name changes; a client holding the old `baseUpdatedAt` or a cached home does not see a change. Renaming the home itself does bump it (`apps/api/src/homes/homes.service.ts:404-409`, via `lock` at `:243-247`). | P3 window | Take the home lock (`lockRoomHome`) in the name-only branch of `RoomsService.update`; add an e2e case. |
| Stair seeding from the scan | Stairs are drawn from user input only; a comment in `homeStairs` says they are a representation, not a survey, until the scan seeds them (`P3-6-stairs.md` §b5). LV-6 (stairs evidence) is not started (`LV-00-plan.md, row LV-6`). | LV window, with P3 window for the hand-off to `StairParams` | LV window specifies LV-6; agree the hand-off with the P3 window first (`LV-00-plan.md:79-80`). |
| Stair hall floor elevation from the scan | The captured floor of a stair hall can sit at the bottom of a descending stair (dev home "Evim": `elevation = -1.001`, `P3-6h-stair-feedback.md` R1), so the stair starts below the ground. P3-6h only warns (`STAIR_FLOOR_MISMATCH`) and offers "Align to floor". LV-7 (suggest `HomeSpace.elevation` from the shared session) is not started (`LV-00-plan.md, row LV-7`). | LV window | LV-7 spec and build. |
| P3-1c exterior probe: no recorded run result | The probe is built (`32854541`) and its Mac script exists (`tools/p3/exterior_analysis.py`), but no run of it is recorded in the repo docs. The exterior method and P3-9 depend on it (vision §9, "Order of work"). | P3 window, owner for the walk | Run it on the owner's home with the tape checks from the spec; record the numbers in a results file; or drop the exterior track. |
| Phone editor ignores `share/image` | The web editor posts a `share/image` message with the rendered PNG (`apps/web/src/editor/share/image.ts`); the phone's protocol copy (`apps/mobile/src/editor/protocol.ts`) has no schema for it, so the embedded editor's "share image" does nothing on the phone. It predates this branch. Related to the owner's request for link, image and copy sharing. | Editor team / owner decision | Decide the sharing scope first; then add the message to the phone copy with a size cap and a native share sheet. |
| Stair from scan: reading of three boxes where the middle box is a long flight | The owner's hall (an L with 3-4 winders, about 1.00 m wide, turn at riser 4-7) is not recovered by the first / turn / last reading: it takes the middle box for the turn, so it reads a 1.31 m wide stair with a 0.15 m tread and the turn at riser 9. Since the usability gate (`STAIR_SCAN_MIN_TREAD` 0.20 m, `STAIR_SCAN_MAX_WIDTH` 1.20 m in `stairFromScan.ts`) such a reading is refused (`TREAD_TOO_SHORT`, button shows "tanınmadı") instead of offered; the owner's hall therefore gets no suggestion yet. | Owner P3 window, with LV-6 evidence later | A reading that treats the middle box as a flight and the turn as winders between boxes A and B (`stairFromScan.ts`, step 5); check it on the owner's hall read-only; LV-6 measured risers will pin the turn position. |
| Overview: the stair hall must not render as a closed room block (owner E29-b, 2026-11-12) | In the owner's real home the first-floor stair hall has two separate openings (one stair down, one up), and in the middle a closed cupboard/shelf behind a sliding door with a glass floor. The overview draws the 'Stairs' space as a full enclosure. Expected: passages stay open, the middle part reads as a wall or shelf. Related to the nested Stairs/Corridor scan error and to openings in the hall outline (E22c). Room contents (furniture as boxes) are not in the overview in this version. | Owner P3 window | Spec: per-hall opening edges from the stair connections and the scan's openings, a 'solid middle' rule for a hall polygon with two openings; decide with the owner whether the cupboard is modelled (room editor) or inferred. |
| Overview 'From outside': thin gap between the floors on the facade (owner E29-c, 2026-11-12, minor) | On the phone, Evim copy: a light strip at the floor boundary at the middle-right of the facade (left of the stair-hall block), and the right-hand first-floor block overhangs with its underside visible. Likely the gap prisms / ground plate of `homeShell.ts` between rooms of different outlines (the upper floor over the car-park side is wider than the ground floor). Screenshot kept by the owner. | Owner P3 window | Reproduce on Evim in the web overview; check `homeShell` gap prisms and caps at the floor boundary; close the strip, leave the true overhang as is. |

## Tests on a device or in a browser

| Item | Why it matters | Owner | Next step |
|---|---|---|---|
| Device test E25 (P3-6h Rev 3) | Pending ([P3-6h-stair-feedback.md](P3-6h-stair-feedback.md), "Device test"). About 20 commits of the branch have not been seen on a device. | Owner | Run E25 on the phone and the web editor; record the result in the test page and here. |
| Browser and device e2e for homes and stairs | API e2e exists (`apps/api/test/homes.e2e.ts`, `homes-capture.e2e.ts`). There is no Playwright spec for homes or stairs in `apps/web/e2e/` and no Maestro flow in `apps/mobile/e2e/maestro/`. Home page, dollhouse, stair editor and the embed bridge are covered by unit and component tests only. | P3 window | Add a Playwright spec for the home page and stair editor (e2e DB and ports of this worktree only); decide whether a Maestro flow for the phone is worth it. |
