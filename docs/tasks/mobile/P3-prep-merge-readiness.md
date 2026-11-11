# P3-prep — merge-readiness fixes from the 2026-11-10 audit

Status: implemented 2026-11-10 (parts A–G, plus the `validateStructures` optional fields and the bulkhead-link fix, which the LV window handed back). The migration renames and the merge itself stay deferred, see the end. Branch `feature/p3-0-home-model` (pushed to origin as a backup on 2026-11-10 with the
owner's go; no PR yet). Source: the full audit of the branch against `origin/main` (167ab54c) — unit suites,
typechecks, lint, API e2e, a trial merge, and four independent audits (plan vs delivery, API/security,
privacy/licences, merge readiness).

## Audit result in short

- Green: scene-schema 189, scene-engine 1291, API unit 693, web 1394, mobile 2300 tests; typecheck clean in all five
  packages; web production build; API e2e for homes/rooms/capture 146/146 (with a worker on the e2e Redis).
- No critical or high security finding; no CON-12, secret, GPL or model-file violation.
- Not merge-ready: 844 commits behind main, 38 conflicted files in a trial merge (51 against the M9 branch), 22 lint
  problems (main's CI runs `eslint . --max-warnings 0`), one semantic break after the merge (`validateStructures`).
- Plan gates not met: no golden corpus of real multi-room/stair scans, no performance budget check (vision §8).
- Not built: P3-3d, P3-3e (owner decision), P3-4, P3-5, P3-2g-d/e. About 20 commits have not been seen on a device.

## Scope of this part (no behaviour change for users unless stated)

### A. Lint to zero (owner: P3 window)

All problems reported by root `pnpm lint` in files this window owns:
`apps/web/src/embed/EmbedHomeView.tsx`, `apps/web/src/lib/useHoldRepeat.ts`, `apps/web/src/rooms/HomeDollhouse.tsx`,
`apps/web/src/rooms/HomePlanSvg.tsx`, `apps/web/src/rooms/StairEditorScreenNudge.test.tsx`,
`apps/mobile/src/__tests__/{homeFloorPlan,stairEditorScreenNudge,stairEditorV2}.test.tsx`,
`apps/mobile/src/capture/StairEditor.tsx`, `apps/mobile/src/rooms/HomeFloorPlan.tsx`,
`packages/scene-engine/src/{stairCompliance,stairRailings,stairwell}.ts`.

- The react-hooks "refs during render" / "value cannot be modified" errors are fixed by moving the write into an effect
  or an event handler, or by the "latest ref" pattern the repo already uses elsewhere. Look at how code on
  `origin/main` handles the same pattern before choosing; a disable comment is the last resort and needs a reason.
- Reanimated shared-value writes inside gesture worklets follow the convention already used in
  `apps/mobile/src/rooms/FloorPlanCanvas.tsx`.
- `packages/scene-engine/src/extrude.ts:678` is the LV window's file (asked there).

### B. Embed bridge: size limit on page → host messages

`parseWebToHost` in both protocol copies (`apps/web/src/embed/protocol.ts`, `apps/mobile/src/editor/protocol.ts`)
rejects a raw message over the same 32 KB limit before `JSON.parse`, and the unbounded string fields get `.max()`
(`nav.path` 2048, `error.message` 2000, `requestId` 128, any other free string 256). The native `onMessage`
(`apps/mobile/src/panel/PanelWebView.tsx`) and the Expo-web host go through that parser only. Parity test updated.
Also check `apps/mobile/src/panel/PanelWebView.web.tsx`: it must pass through `onHomeRoomSelected`,
`onCameraAzimuth`, `onStairDrag` and `onDraftApplied` like the native file (audit L5); fix if it drops them.

### C. Home DTOs: `null` and coercion give 400

`apps/api/src/homes/dto/home.dto.ts` (and the capture DTOs if they share the pattern): for fields that are optional
but not nullable (`x`, `z`, `rotationY`, `elevation`, `levelId`, `kind`, `name`, `sortOrder`, `baseUpdatedAt`, …),
`null`, `""` and booleans are rejected with 400 instead of reaching Prisma (500) or becoming the epoch (spurious 409).
Fields documented as nullable (`params: null` clears, `customName: null`) keep working. Unit tests for the DTO
validation plus e2e cases in `test/homes.e2e.ts` (run only against `keyif_roomplan_e2e` and Redis DB 13). No
`nest build` or `openapi:export` in this worktree; the OpenAPI output must not change (say so if it would).

### D. Licence record

`apps/web/THIRD_PARTY.md` gains a section for the shared scene-engine bundle (ships in web and in the phone's
WebView and native JS): polygon-clipping 0.15.7 (MIT, with its martinez attribution), earcut 3.0.2 (ISC), splaytree
(MIT), robust-predicates (Unlicense). Versions and licence texts are read from `node_modules`, not from memory.
`docs/tasks/mobile/P3-6-stairs.md` points to it.

### E. Release guards in `pnpm test`

A jest test in `apps/mobile` runs the four Python guards under `apps/mobile/modules/capabilities/tests/`
(`MultiRoomProbeReleaseGuardTests.py`, `RoomProbeReleaseGuardTests.py`, `HomeCaptureReleaseGuardTests.py`,
`DetectorReleaseGuardTests.py`) with `python3 -B` (no bytecode) and fails when one fails. If `python3` is missing the
test fails with a clear message when `CI` is set and is skipped with a console note otherwise. A second jest test
asserts the JS gates: `app/dev/*` routes return null and the `Stack.Protected` guard is `__DEV__`-gated (static check
of the source is enough).

### F. Repository hygiene

`.gitignore`: `__pycache__/` and `*.pyc` anywhere; `tools/p3/**/*.json` except `tools/p3/fixtures/**`.

### G. Documents

- `P3-00-vision.md`: status line; a status column in the §8 phase table (done / partly / not started, with the open
  sub-parts named); §9 split into "still open" (Q6, Q7) and "decided" with dates; the P3-8 sentence says the doc is
  not written yet.
- Verification docs that still say "nothing is committed" get a one-line note with the commit that landed them.
- Status lines of `P3-2-multi-room-capture.md`, `P3-3-home-view.md`, `P3-6-stairs.md`, `P3-6h-stair-feedback.md`,
  `P3-multi-room-draft.md` say what is implemented.
- `P3-6h-stair-feedback.md` gains "Rev 3 — after the owner's first look" (summary row, camera-relative arrows, embed
  refetch, RAILING_IN_WALL + auto wall, wall-aligned plan, 3B drag) and a "Device test" section (E25, pending).
- New `docs/tasks/mobile/P3-open-items.md`: the open items from the audit with an owner each — golden corpus,
  performance budget, P3-3d, P3-3e (owner decision Q7), P3-4, P3-5, P3-2g-d/e, room quota 10 vs a 17-room home (Q-A),
  P3-1c run result, stair seeding from the scan, stair hall elevation (LV-7), `RoomType.STORAGE`, server-side
  retention of soft-deleted room geometry, a room-only rename not bumping `homes.updated_at`, raw-scan share in Release
  (owner decision), browser/device e2e for homes and stairs.

## Deferred to the merge step (after M9 lands on main)

- Renaming the three branch migrations to a date after main's latest and updating `run-migration-chain.cjs`
  (done 2026-11-10: `20261031090000_homes` -> `20261110090000_homes`, `20261031100000_home_capture` -> `20261110090100_home_capture`,
  `20261109120000_home_space_placed` -> `20261110090200_home_space_placed`; needs main's final list; also needs the `_prisma_migrations` rows in the two local DBs updated).
- The merge itself in a separate worktree, api-client regeneration, migration-chain run, native rebuild.
- Migration `20261110090000_homes` (renamed from `20261031090000_homes` in the 2026-11-10 merge) lock duration on live: check `designs` and `rooms` row counts before deploy.

## Checks

Root `pnpm lint` reports 0 problems in the files above; scene-engine, web, mobile and API unit suites; typecheck in
all packages; the homes e2e files on the e2e DB. Mobile files are saved once each (Metro reloads the owner's phone).

## Second merge of `origin/main` (2026-11-11, branch `merge/p3-main-2`)

Main gained `20261110120000_catalog_cv222_room_types`, `..120100_catalog_cv222_tree`, `..120200_catalog_cv222_widening`, so the
home migrations were renamed again, same order, SQL unchanged: `20261110090000_homes` -> `20261111090000_homes`,
`20261110090100_home_capture` -> `20261111090100_home_capture`, `20261110090200_home_space_placed` -> `20261111090200_home_space_placed`,
`20261110100000_home_space_scan_pose` -> `20261111093000_home_space_scan_pose`. A database that applied the old names needs its
`_prisma_migrations.migration_name` rows updated (see the merge report); a fresh database needs nothing.
