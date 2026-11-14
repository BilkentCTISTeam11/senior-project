# M9-4 P3: surface items and lights in the scan-to-editor matcher (spec rev 2, 2026-11-14; architect review applied: `M9-4-P3-architect-review.md`)

Branch `feature/m9-5-editor` (head 31f07499, P1a-P1d and P2 committed). Parents: `M9-4-scan-to-editor-matcher-worker.md` (3.4 `detectionSummary`, 3.8 tray, 7 P3 row, 5/6/11), `M9-4-P1c-editor-spec.md` (review sheet, origin MATCH, quota), `M9-4-P2-openings-spec.md` (the additive-array pattern), `M9-1f-B1-carriers-spec.md` (carrier link and placement: the capture half). Paths are repo-relative. Owner answers in force: Q3 (a) lane data to the server for test accounts, Q2 (a) "Yaklasik", Q4 (a) auto-apply only for AUTO (never "Yaklasik"), "never change existing items without approval".
Scope: API (DTO, one column, decisions), worker (surface proposals), web (sheet sections, tray rebuild, light rows). Flags: existing `ROOM_MATCH_ENABLED`, `VITE_ROOM_MATCH`, ROOM_DETECTOR; nothing new, all off by default.

## 0. Rules

1. **The matcher never touches the room or a design.** It reads the summary and the room and proposes; the editor acts only on a user tap. Nothing here auto-applies (`T_auto` null; surface candidates are `approximate` by construction).
2. **Surface guests are `MANUAL` placements** (they replace no scanned object, so `assertMatchBacking` does not apply): counted in the quota, PLACE events logged. Only light and object replacements are `MATCH` (P1c, unchanged).
3. **No invented catalogue field.** Lane items are ranked on width and depth only; section 6 lists the gaps.
4. **Additive, version stays 1.** New top-level array `surface[]` (an older web ignores it; the parser drops a malformed item, never the proposal). Decision keys `s-<clusterId>` (38 chars, `[\w-]{1,64}`). Lights are computed in the web (section 5): no `lights[]`.
5. **A detection never fails a scan.** A malformed, oversized or ungated summary is dropped and counted, never a 400.

## 1. Verified facts (code read on this branch)

| # | Fact | Where |
|---|---|---|
| P1 | `createCapture` strips DETECTOR boxes without consent, then `create` assigns `randomUUID()` per kept object, in order; `buildDocument` shifts positions by `(minX,minZ)`; `update()` only translates and keeps ids; retype keeps id and `rawCategory`; `copyDocument` and design duplicate copy no summary | `rooms.service.ts:298-306,999,1132,1291` |
| P2 | `getRoom` is one SELECT (4 columns + md5) used by every run; a missing grant on any column fails every run | `worker/src/room-match/db.ts:26-36`, `run.ts` |
| P3 | DETECTOR `lighting.*` marks already reach the matcher as `replace` entries (`COMPAT` and the capture-key fallback); `table_lamp` is a lane class | `core/objects.ts:19-47`, `catalog.ts:60-66` |
| P4 | `matchCategoryForCaptureKey` gives the lane slugs (cushion -> kirlent, table_lamp -> masa-lambasi, decoration -> dekorasyon, microwave -> mikrodalga, small_appliance -> kucuk-ev-aleti) | `scene-schema/src/taxonomy/catalog.ts:186` |
| P5 | The catalogue pool carries `boundsOk` (5 % GLB agreement) and the live/approved filters; `axisErr`, `sizeScoreFromErr`, `APPROX_MIN_SIZE`, `FIT_TOL` exist | `catalogue.ts:37-41,118`, `core/score.ts:34-38`, `core/plan.ts` |
| P6 | Proposal arrays follow P2: added in `engine.ts` after `buildProposal`, size-guarded, parsed defensively | `engine.ts:203-224`, `matchTypes.ts:217-228` |
| P7 | `decidableObjects` lists entries, `conflict.members`, opening keys; `answered` is refused when the answer set is empty; the PHOTO purge clears the design's decisions | `room-match-decisions.ts:83-101`, `room-match-enqueuer.ts:105` |
| P8 | `removeDefaultSpots` is a one-tap, one-undo action that removes only unchanged default spots; `DefaultSpotsControls`, `CapturedLightsControls` exist | `editor.store.ts:6218`, `defaultSpotsUi.tsx` |
| P9 | The tray is per-design `localStorage` (not memory-only as parent 3.8 says) | `web/src/editor/pendingPlacements.ts` |
| P10 | `consentState.allows()` is true when enforcement is off; `RoomsService` has no `DetectorAccountGate`; room `remove()` and account deletion soft-delete; ROOM_DETECTOR removal purges crops and runs | `consent-state.service.ts:42-47`, `rooms.service.ts:156-169,941`, `account-deletion.service.ts:169`, `admin-users.controller.ts:311` |
| P11 | Home capture DTO extends the capture DTO and runs the same `createCaptureInTx`; the phone sends no summary there | `home-capture.dto.ts:32`, `home-capture.service.ts:80,132` |

## 2. API: `detectionSummary` and its column

- **Shared schema** `packages/scene-schema/src/detectionSummary.ts` (zod, used by API, worker and a mobile parity test): `{version: 1, lane: LaneRow[<=12]}`; `LaneRow = {cls, key, count 0..99, approx, items}`; `cls` in the lane allowlist with its **class limit** (decoration 6, cushion 6, table_lamp 4, small_appliance 3, microwave 1, hob 1, trash_can 2, box 3, security_camera 2, smoke_detector 2; mirrors `DETECTOR_SURFACE_LANE_CLASSES`, parity-tested), `key` equal to the class's key, at most 30 items in total; `LaneItem = {id UUID, size [w,d] 0 < n <= 10, carrierIndex? int 0..149, local? [x,z] |n| <= 5}`; unknown properties refused by the schema; `JSON.stringify` length <= 16 384. The stored (resolved) form has `carrierId` (string, 1..64) instead of `carrierIndex`.
- **DTO:** `@Allow() detectionSummary?: unknown` (the `raisedAreas`/`structures` pattern, `room.dto.ts:565-583`); `createCapture` parses it with the schema. **Any failure, an unmet gate or an oversized result drops the summary and counts `detection_summary_dropped`; the capture saves.** Gates (all must hold): `ROOM_MATCH_ENABLED`, ROOM_DETECTOR (inject `DetectorAccountGate`, or ask the enqueuer; no enqueuer means drop), an **active** DETECTOR consent (`isCurrent`, not `allows`, which is true when enforcement is off), a CAPTURE room. Home rooms may carry it (same path); the phone sends none there (S5 gap).
- **Resolution:** after `create`, item `carrierIndex i` maps to `created.room.document.capturedObjects[i].id` (order kept; assert the lengths equal the payload; with the DETECTOR strip the summary is dropped anyway). The carrier is kept only if that object is visible, has `rawCategory` in the class's carrier set (cushion: bed, sofa, chair; decoration, table_lamp, small_appliance, microwave: table, storage) and `local` lies within half its footprint + 0.15 m; else the item stays without link.
- **Column** `rooms.detection_summary jsonb NULL`, additive migration `20261114160000_room_detection_summary`, `CHECK (detection_summary IS NULL OR octet_length(detection_summary::text) <= 16384)` (the pattern of `room_match_runs`), and `detectionSummary Json? @map("detection_summary")` in `schema.prisma` (migration-drift check). It is not in `document` (so not in `docHash`, any response, `toPublicRoom`, a copy or a design). No update path writes it; offsets are carrier-local, so re-anchoring never invalidates them. **Retention:** set to NULL in `remove()`, in the account-deletion soft delete and in the ROOM_DETECTOR-removal purge; a DETECTOR withdrawal alone leaves it, like the boxes (owner answer 2026-11-14, L7); a test pins that `copyDocument` leaves it NULL.
- **Matcher role:** `GRANT SELECT (detection_summary) ON rooms TO keyif_matcher` in `infra/matcher-db-role.sql` (after the column exists). OpenAPI and `packages/api-client` are regenerated.
- **Deploy order:** API with the migration (room-match flag off), then the role SQL, then the worker, then the web, then the app. A run made between the API and the worker finishes without `surface[]` and is not re-run (run key and `p1b.0` unchanged, as P2): acceptable, the summary cannot change for a given docHash.

## 3. Worker

- A **separate** `getDetectionSummary(db, roomId)`, called only from `run.ts` (never part of `getRoom`); only 42501/42703 degrade (no summary, `partialReasons`, run PARTIAL); a start-up probe logs `detectionSummaryGrantMissing` like `openingSpecGrantMissing`. The result is re-validated with the shared schema (invalid = no summary, counted) and goes into `MatchInput.detection`. Version stays `p1b.0`.
- **`core/surface.ts` -> `proposal.surface[]`**: one entry per lane item of a **candidate class** (cushion, table_lamp, decoration, small_appliance, microwave); other classes (box, trash_can, cameras, detectors: Q4 b placeholders; hob: built in) and count-only rows produce no entry (counted `surfaceSkipped`). Entry: `{key 's-'+id, itemId, cls, captureKey, slug, carrierId?, carrierCategory?, local?, sizeCm [w,d], candidates[<=3], reasonCode}` (one `reasonCode`, the web owns the text). At most 30 entries.
- `slug = matchCategoryForCaptureKey(captureKey)`; the catalogue `load` callback adds the lane slugs and descendants. Pool = the plan's: live, approved, `boundsOk`, a SURFACE or FLOOR guest product, with a model. **Candidates (size only, `basis 'size'`)**: `err = min(max(axisErr(w), axisErr(d)))` over both orientations, `fits` on 2 axes with `FIT_TOL`/`FIT_ABS`, score `sizeScoreFromErr` >= `APPROX_MIN_SIZE`, order score desc then product id, top 3: `{productId, score, sizeDeltaCm {w,d}, fits}`; `approximate: true` always. No product: no candidates, `reasonCode NO_PRODUCT`.
- **Carrier re-check:** `carrierId` must be a captured object of the room, `visible`, with `rawCategory` (not `category`) in the class's carrier set and not retyped into a structure; else the link is dropped.
- **Size guard order:** objects, then openings (guarded as P2), then `surface` against `OPENINGS_PROPOSAL_MAX_BYTES`; surface is dropped first (`partialReasons`).

## 4. API decisions
`decidableObjects` lists each `surface[].key` (skip when already present) with its candidate product ids. States for `s-` keys: `accepted` (the item was chipped-then-placed or placed with a candidate, no productId), `swapped` + one of that item's candidate ids, `kept` ("Gerek yok"), `reverted`; `answered` refused. Caps, merge, throttle unchanged; the PHOTO purge also clears `s-` decisions (so "kept" rows return; noted). A test pins that the web's `decide()` run id works when the newest run is PHOTO (both passes carry `surface[]`).

## 5. Web
Files in `apps/web/src/editor/match/`: `matchTypes.ts` (`MatchSurfaceItem`, defensive `parseSurface`), `surfaceRows.ts`, `lightRows.ts` (pure), `surfaceActions.ts`, `MatchSurfaceSection.tsx`, `MatchLightsSection.tsx`, strings in `tr.json`/`en.json`. The B1 `carrierPlacement.ts` is reused.
- **"Masa/raf ustu"** (after the openings section): one row per class ("Kirlent x 6"), per item a line from the carrier category ("kanepenin ustunde" / "yeri belirsiz"), up to 3 candidates of the first item (name, thumbnail, size and delta, chip **Yaklasik**, reason text from the code). **Yerlestirilecekler'e ekle** adds keyed chips (B1 section 3: `pend-s-<uuid>`, `source 'b1'`, product = the chosen candidate) for items that have **no decision, no chip and no key in `placedKeys`**, and dedupes unkeyed hand-off chips of the same product and class; when the tray is full (16) it adds the free slots and says "N eklenemedi". This is the tray rebuild: one tap, never automatic. **Gerek yok** records `kept` (no scene change); kept rows collapse with "Yeniden goster" (`reverted`). A keyed chip placed on a carrier or through the host pick posts `accepted` for its key (B1).
- **"Isiklar"** computed in the web from `room.capturedObjects` (visible DETECTOR `lighting.*`, grouped: spot, ceiling, chandelier/pendant, track, sconce, floor lamp), `proposal.entries` and `scene.capturedEdits[].replacedByItemId`: "Spot: taramada {{n}} · tavana yerlestirilen {{m}}" (`m` = MATCH items replacing members), the note "Algilama gercek sayidan az bulabilir; eksik isiklari Isik aracindan ekleyebilirsin", and, when `m > 0` and default spots exist, **Varsayilan spotlari kaldir** (the existing `removeDefaultSpots`: an explicit tap, one undo step, only unchanged default spots; a default spot the user never chose is not an "existing item" of the owner rule). The bulk "Tumunu yerlestir" of P1c already places light rows. Table lamps are lane items.
- Read-only while `stale`; focus returns to the row heading; buttons carry the row name; 44 px targets; same code in the phone WebView. The banner and open-work counts include surface rows without a decision. The hook gate widens: a room with no objects but a `surface[]` still shows the sheet.

## 6. Gaps (listed, nothing invented)

| # | Gap | Effect |
|---|---|---|
| L1 | Light recall: the detector found 5 of 24 salon spots; unmarked clusters never reach the room or the summary | counts are marks only; the note and the default-spot button are the answer |
| L2 | Spot products carry no spacing/grid data | scanned positions only, never a grid |
| S1 | Lane items have no height, photo or colour | size-only "Yaklasik" candidates |
| S2 | `yastik` slug absent | cushions on a bed list `kirlent` |
| S3 | Small decor/appliance slugs may hold few or no GLB products | `NO_PRODUCT` rows |
| S4 | Conflict groups and `glass_door`/window positions of parent 3.4 are not in this DTO | a version 2 adds them |
| S5 | Home capture sends no summary (the API would accept it) | no surface rows there |
| S6 | Placeholder classes (box, trash_can, cameras, detectors) and `hob` get no candidates | not proposed |

## 7. Tests
- Shared schema: bounds per class limit (6 cushions valid), unknown keys, class-table parity with mobile. API unit: DTO accepts anything (`@Allow`), drop-and-count paths (malformed, oversized, no consent, enforcement off but no DETECTOR row, flag off, no ROOM_DETECTOR, non-capture room), index remap and carrier checks, `remove()`/account deletion/flag removal null the column, `copyDocument` leaves NULL, `decidableObjects` with `s-` keys. API e2e (`room-match.e2e.ts`, `keyif_m9_e2e`, 3501, Redis 12; needs Postgres/Redis, report if unavailable): capture with a summary stores the column and exposes nothing in the room response; a malformed one still saves the room.
- Worker: `core/surface.ts` (orientation swap, threshold, order, no slug, placeholder class, count-only, dangling or hidden carrier, cap), engine integration (summary present or absent: proposal otherwise byte-identical; size guard order; failed summary read = PARTIAL; a run with the grant missing on a room with no summary still ends READY), role-check log.
- Web vitest: parser, rows, tray rebuild (deterministic ids, no duplicate with a placed key, tray full), `kept`/`reverted`, light rows and the default-spot button (never automatic), stale read-only. Playwright `match-surface.spec.ts` (free port, mocked API; phone and desktop): rows, add to tray, chip places a cushion on a replaced sofa.
- `pnpm lint`, `pnpm typecheck` on api, worker, web, mobile, scene-schema; the suites of each.

## 8. Owner decisions to confirm
1. Stored lane data is carrier id + carrier-local offset (equivalent to a room-local position for linked items, none for others), not the room-local x/z of every item (Q3 a): less coverage, shift-proof.
2. Surface guests are `MANUAL`, counted in the quota; quota-free guests need a new earned rule.
3. Light rows are counts and taps; a spot grid (24 spots) needs spacing data from the catalogue and a better detector.
4. ROOM_DETECTOR test accounts only until the M9-3 legal review; the column holds item sizes and carrier offsets (confirm with the consent text; withdrawal leaves it like the boxes).
