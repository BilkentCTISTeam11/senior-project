# M8-21 verification

Date: 2026-10-18. Branch `feature/mobile-m8`, worktree `/Users/ulasctmac/projects/keyif-mobile-m8`.
Implemented the task with the Architect review and subsequent Owner decisions taking precedence.

## Changes

- Escape cancels owned item/scan moves, restores the original scene and captured-edits references, preserves
  undo/redo and selection/sheet state, runs full validation, and marks a changed scene dirty even after a
  mid-drag save. Gesture hooks release their own pointer capture when the store ends the drag; late
  move/up/cancel events cannot commit it. Unowned opening/handle/slider drags retain their existing behavior.
- Editor links consume `panel`/`focus` once the design loads, preserve other search parameters, and replace
  the URL. Placement takes precedence. Dimensions maps to the room tab; openings and structures map to their
  tabs. Existing room targets receive opening/structure/captured selection; unknown targets are ignored.
  Opening focus scrolls and marks its card with a check and `aria-current`, draws a dashed plan outline and
  a 3D wireframe, and invalidates demand rendering immediately.
- Native and web mobile hosts validate panel/UUID focus and preserve valid intent through login. Fix in editor
  maps the existing check codes to tabs and opening/structure targets, forwarding through the deduplicated
  `openRoom` helper. The final URL validates and encodes the parameters again.
- Geometry PATCH uses optional ISO `baseUpdatedAt` plus an unconditional database timestamp CAS. CAS precedes
  opening-row changes in the transaction; a lost race writes nothing. Name-only updates skip geometry rebuild
  and CAS. All three geometry tabs read the query-cache revision at send time; 409 refreshes cache/store and
  shows translated ROOM_CHANGED text while keeping entered values for retry. A pending opening follows a
  surviving wall; a missing wall cancels it with a translated notice.
- The owner backfill defaults to dry-run and unchecked CAPTURE rooms only. It supports version/limit selection,
  production confirmation, credential-free destination output, deterministic IDs, the sweep's shared fresh-job
  detection, chunks of 50 and lower-priority jobs. It only selects rooms/enqueues jobs, and closes queue/pool in
  `finally`. Unit tests use stubs exclusively; the backfill CLI was never executed.
- Regenerated OpenAPI and api-client types for `UpdateRoomDto.baseUpdatedAt`.

## Checks and evidence

All commands ran from this worktree. Explicit temporary artifacts/logs use `/tmp/keyif-m8-21-*`.

| Check | Result | Log / evidence |
| --- | --- | --- |
| `pnpm -r build` | PASS: packages, API, worker, web | `/tmp/keyif-m8-21-builds.log` |
| Final `pnpm --filter @keyif/api build` | PASS after final revision-guard ordering check | `/tmp/keyif-m8-21-api-build.log` |
| Final `pnpm --filter @keyif/web build` | PASS after the final editor changes | `/tmp/keyif-m8-21-web-build.log` |
| `pnpm lint` | PASS, zero warnings; includes web, mobile, API and worker | `/tmp/keyif-m8-21-root-lint.log` |
| `pnpm typecheck` | PASS for every workspace, including web/mobile/API/worker | `/tmp/keyif-m8-21-root-typecheck.log` |
| `pnpm test` | PASS across workspaces; web 44 files / 387 passed / 1 existing skip; API 9 files / 50 passed in the root run; final API-only rerun 51 passed; worker 97 passed / 2 existing skips; mobile 73 suites / 1,111 passed / 1 existing TODO / 3 snapshots | `/tmp/keyif-m8-21-root-test.log` |
| Full mobile Jest, `--runInBand --cacheDirectory /tmp/keyif-m8-21-jest-cache` | PASS: 73 suites / 1,111 passed / 1 existing TODO / 3 snapshots | `/tmp/keyif-m8-21-mobile-jest.log` |
| Guarded API e2e, `node /tmp/keyif-m8-21-e2e.cjs` | PASS: 29 files / 261 tests; worker stopped, exit 0 | `/tmp/keyif-m8-21-api-e2e.log`, `/tmp/keyif-m8-21-worker.log` |
| `pnpm --filter @keyif/api-client check` | Export/generation pass; command exits 1 at its final `git diff --exit-code -- .` because the required generated changes are uncommitted | `/tmp/keyif-m8-21-api-client-check.log` |
| Second OpenAPI export + api-client generate, SHA-256 before/after | PASS: byte-identical generated files; only the intended DTO property differs from HEAD | `/tmp/keyif-m8-21-client-regenerate.log`, `/tmp/keyif-m8-21-client-hashes.json` |
| Expo web export | PASS | `/tmp/keyif-m8-21-expo-web.log`, `/tmp/keyif-m8-21-expo-web/` |
| Expo iOS export | PASS | `/tmp/keyif-m8-21-expo-ios.log`, `/tmp/keyif-m8-21-expo-ios/` |
| Expo Android export | PASS | `/tmp/keyif-m8-21-expo-android.log`, `/tmp/keyif-m8-21-expo-android/` |
| Expo Doctor (additional mobile AGENTS check) | 20/21 pass; existing SDK patch-version mismatch check fails | `/tmp/keyif-m8-21-expo-doctor.log` |
| Mobile React graph | Only React 19.2.3 in the mobile graph | `/tmp/keyif-m8-21-react-graph.log` |
| Protected files / wrapper / whitespace | PASS | `/tmp/keyif-m8-21-integrity.json`; `git diff --check` |

Additional individual command logs: `/tmp/keyif-m8-21-api-unit.log`, `/tmp/keyif-m8-21-worker-unit.log`,
`/tmp/keyif-m8-21-web-unit.log`, `/tmp/keyif-m8-21-api-lint.log`, `/tmp/keyif-m8-21-mobile-eslint.log`,
`/tmp/keyif-m8-21-worker-lint.log`, and the `*-typecheck.log` files. The root checks above are the final
cross-workspace lint/typecheck/unit evidence.

Regression coverage includes item/scan cancellation on coarse pointers, reference restoration, mid-drag autosave,
late pointer events, non-owned drags, all panel/focus mappings, opening card/plan highlighting, both mobile login
return paths, check-card mappings, openRoom dedupe, stale client revisions, mocked read/write races before opening
writes, rename fast path, confirmation not changing the geometry revision, all three tabs' conflict/retry paths,
pending-opening preservation/cancellation, and backfill argument/selection/chunk/priority/dedupe/cleanup safety.
The existing worker unit suite verifies report writes never set `updated_at`.

## Isolation and constraints

The wrapper is exactly `/tmp/keyif-m8-17-e2e.cjs` with `keyif-m8-17` renamed to `keyif-m8-21`.
The complete diff was shown before execution and is saved in `/tmp/keyif-m8-21-wrapper.diff`.
Read-only inspect passed (`/tmp/keyif-m8-21-e2e-inspect.log`). Runtime guards restricted the run to
`keyif_mobile_e2e`, Redis db 5, `keyif-m8-21-e2e` bucket/public URL, and `/tmp/keyif-m8-21-worker-tmp`.

The owner clarified that “no migration” prohibits new migration files and dev-DB migration, while the copied
wrapper's `migrate deploy` against `keyif_mobile_e2e` is allowed. That step reported **No pending migrations to
apply**. No migration file was created. No dev DB, shared bucket, seed, shared harness/CI change, browser e2e,
backfill CLI invocation, dependency installation/change, QA-status edit or commit was performed. Only the
wrapper's temporary workers ran alongside its in-process API test applications. Expo export compiled bundles;
no additional development server was started.

## Owner backfill commands — provided only, NOT RUN

First choose and verify the intended owner's DB/Redis environment using the existing worker environment setup.
Review the printed DB host/database and Redis host/db before applying. No bucket access is needed by this
backfill, although the existing worker configuration loader expects the normal worker environment variables.

```sh
# Unchecked captures only; default mode is also dry-run. Always inspect this first.
pnpm --filter @keyif/worker room-capture:backfill --dry-run --limit 200

# After inspecting that dry-run and its destinations:
pnpm --filter @keyif/worker room-capture:backfill --apply --limit 200
```

After review fix 13, a production dry-run prints destinations without `--yes`; only applying requires it:

```sh
pnpm --filter @keyif/worker room-capture:backfill --dry-run --limit 200
pnpm --filter @keyif/worker room-capture:backfill --apply --limit 200 --yes
```

For a future rule upgrade, after deploying a worker that supports the target version, substitute its positive
integer version in these commands (`CAPTURE_RULES_VERSION` is currently 1):

```sh
pnpm --filter @keyif/worker room-capture:backfill --rules-version "$TARGET_RULES_VERSION" --dry-run --limit 200
pnpm --filter @keyif/worker room-capture:backfill --rules-version "$TARGET_RULES_VERSION" --apply --limit 200
# Add --yes to the apply command in production; dry-run does not require it.
```

Re-running is safe: deterministic `room-capture-backfill-${roomId}` IDs deduplicate queued/running jobs, and fresh
live/backfill jobs are skipped. Review fix 9 removes an existing completed/failed deterministic job before re-adding
it on apply; dry-run inspects it without removing it. Each invocation examines at most 200 candidates by default in ID order, so run
another dry-run after processed rooms leave the selection. Version mode excludes PENDING and selects reports
below the requested version. The worker owns document/report CAS and does not change the room timestamp.
Rooms left NULL by a lost job are **not** recovered by the PENDING sweep; revisit the dry-run/backfill. A retained
completed/failed job is now replaceable immediately on apply. Enqueued counts come from addBulk's returned jobs;
existing non-terminal deterministic jobs and jobs not added are reported as skipped. In version mode, missing or
non-integer rulesVersion values are treated as 0 by a regex-guarded cast.

## Browser steps — still to run

Use an already-running owner-approved environment with this API/worker/web build. No browser automation was run.

1. Move a placed item; press Escape before releasing. Its exact original pose returns, selection and open sheet
   stay, and undo/redo gain no entry. Release/move the pointer afterward: nothing changes. Repeat for a selected
   movable scan and in top-down view; repeat on a coarse pointer with a hardware keyboard. Cancel after a
   mid-drag save and verify the restored scene remains unsaved until saved again. Opening drags/sliders retain
   their prior Escape behavior.
2. Load `/editor/<designId>?panel=dimensions`, then `panel=openings&focus=<openingId>`, and
   `panel=structures&focus=<structureId>`. Verify the tab, scroll/selection, opening checkmark, 3D wireframe and
   dashed plan outline. Test a captured-object focus. Verify panel/focus disappear without replaying on reload;
   unrelated search parameters survive. Unknown panel/target values do nothing. With a valid `place`, placement
   wins over panel/focus.
3. In two tabs, edit the same room. Save geometry in one, then submit dimensions/opening/structure edits in the
   stale tab. Verify translated “room changed” notice, refreshed saved geometry, preserved entered values, and a
   successful deliberate retry using the refreshed revision. Keep a pending opening while another tab edits the
   room: it survives on a surviving wall; removal of its wall cancels it with the notice. Rename separately and
   confirm it preserves geometry and works without a client revision.

## Phone steps — still to run

1. In English and Turkish, open a CAPTURE room's Check card. Fix in editor must open Dimensions for ceiling height,
   Openings with the target selected for door width/opening above ceiling, and Structures with the target selected
   for wall thickness. Test both an existing design and creation when none exists; rapid taps must not duplicate
   the design. Verify the opening's selected card and 3D/plan highlights in the WebView.
2. Sign out, follow a valid editor panel/focus link, sign in and verify the intent survives. Repeat in the Expo web
   host. Invalid panels/UUIDs must not appear in the editor URL or login returnTo.
3. With a hardware keyboard, exercise item/scan drag Escape and late release in the WebView. Without one, verify
   touch drags still move/release/undo normally. Repeat the stale-room conflict/retry flow with a second client.

## Remaining verification limits

- Browser interaction, rendered 3D appearance and physical-phone/WebView behavior still need the steps above.
- The real backfill CLI, shared-environment execution, production flag path against a real queue, and actual
  low-priority scheduling were intentionally not exercised; safety/selection/queue options are tested with stubs.
- The api-client check's Git-clean assertion cannot pass while retaining the requested uncommitted generated
  artifacts. Regeneration stability passed separately; no index/commit workaround was used.
- Expo Doctor reports eight patch mismatches: @expo/metro-runtime 57.0.16→~57.0.17, expo 57.0.26→~57.0.30,
  expo-constants 57.0.20→~57.0.22, expo-dev-client 57.0.19→~57.0.20, expo-linking 57.0.11→~57.0.13,
  expo-router 57.0.24→~57.0.28, expo-splash-screen 57.0.9→~57.0.10 and jest-expo 57.0.5→~57.0.6.
  Dependencies were present; no install or upgrade was attempted. Existing skipped/TODO tests remain skipped.
- Builds emit the existing Vite chunk-size warning and test/tool deprecation or color-environment warnings.


## Review fixes

Applied all 15 items from `M8-21-review-fixes.md` on 2026-10-18 to the uncommitted M8-21 implementation.
This section supersedes the earlier behavior where noted. No commit was made.

1. Dimensions preserves entered values after 409 only while rectangle/free-form type and wall count match.
   Otherwise all dimension/name/area/frame drafts reset to the refreshed document with the owner's exact
   English/Turkish reset notice. Tests cover rectangle → free-form, free-form → rectangle, changed wall count,
   and the existing same-shape retry path.
2. A pending opening survives refresh only on a surviving wall, within its new length, and without overlapping
   a newly saved opening. Available spans are checked with the existing placement helper; the draft is not
   silently moved to a different span. Wall-shrink and overlap regressions pass.
3. Cancellation calls `cancelOpeningDraft()` before `setRoom`, removing its finish from the current scene,
   undo and redo history. Draft Confirm 409 tests cover kept, shrunk, overlapping and removed-wall cases.
4. Opening focus clears on tab unmount, when a refreshed room loses the target, and when another sheet opens.
   Structure focus clears on missing targets and other sheets even when its tab never mounted.
5. Structures maps `details[0].code` through the specific localized engine issue key (including structure-kind
   size keys), falling back to `toErrorText` only when no specific text exists.
6. A failed room refetch displays `apiErrors.CONFLICT` and a localized reload hint in all three geometry tabs,
   retaining drafts without claiming that a refresh succeeded. Tests cover each tab.
7. Keyboard focus within an opening card selects it through `onFocusCapture`; leaving the tab clears selection.
8. Added the draft Confirm conflict/finish-cleanup cases above and owned item/scan Escape with an input focused;
   cancellation prevents the key's default before the input shortcut guard.
9. Backfill checks deterministic jobs with `getJob` before submitting. Apply removes completed/failed jobs before
   re-adding, keeps non-terminal jobs, counts returned added jobs and reports skipped candidates. Tests cover
   completed and failed retained jobs, dry-run non-removal, partial add results, chunks and priority.
10. Isolated API e2e verifies opening rows remain identical after a stale 409; exactly one parallel PATCH succeeds
    with a shared revision; and capture geometry PATCH → worker report → confirm → next geometry PATCH accepts
    the refreshed timestamp without a false conflict.
11. The shared in-flight room-open operation has a mutable options cell updated on every tap and read at
    navigation time. Different quick-tap panel/focus values share one operation and the latest options win.
12. Rename uses ownership/deletion-filtered `updateMany` and checks its count, returning 404 if deletion won.
    A missing response read also returns 404. It still skips timestamp CAS and geometry rebuild; its normal
    updatedAt bump remains intentional, as the owner was informed.
13. Production dry-run prints safe DB/Redis destinations without --yes. Only production --apply requires --yes.
    Destination output excludes credentials; both safety paths are covered with stubs.
14. Version-mode SQL treats missing/non-integer report rulesVersion as 0 with a guarded integer cast instead of
    raising a query error. The SQL selection contract is unit-tested with a stubbed DB.
15. Fresh-job detection queries queued states and active jobs in two groups, using the requested states directly
    rather than calling `getState()` for every returned job. Queued jobs remain fresh regardless of age; only
    active jobs expire after ten minutes. Existing sweep/startup tests were adjusted for the grouped queries.

### Review verification

| Check | Command | Result | Log |
| --- | --- | --- | --- |
| Web typecheck | `pnpm --filter @keyif/web typecheck` | PASS | `/tmp/keyif-m8-21-review-web-typecheck.log` |
| Web lint | `pnpm --filter @keyif/web exec eslint . --max-warnings 0` | PASS, zero warnings | `/tmp/keyif-m8-21-review-web-lint.log` |
| Web unit | `pnpm --filter @keyif/web test` | PASS: 44 files, 403 passed, 1 existing skip | `/tmp/keyif-m8-21-review-web-unit.log` |
| Mobile eslint | `pnpm --filter @keyif/mobile exec eslint . --max-warnings 0` | PASS, zero warnings | `/tmp/keyif-m8-21-review-mobile-eslint.log` |
| Mobile typecheck | `pnpm --filter @keyif/mobile typecheck` | PASS | `/tmp/keyif-m8-21-review-mobile-typecheck.log` |
| Mobile Jest | `pnpm --filter @keyif/mobile test --runInBand --cacheDirectory /tmp/keyif-m8-21-review-jest-cache` | PASS: 73 suites, 1,112 passed, 1 existing TODO, 3 snapshots | `/tmp/keyif-m8-21-review-mobile-jest.log` |
| API lint | `pnpm --filter @keyif/api exec eslint . --max-warnings 0` | PASS, zero warnings | `/tmp/keyif-m8-21-review-api-lint.log` |
| API typecheck | `pnpm --filter @keyif/api typecheck` | PASS | `/tmp/keyif-m8-21-review-api-typecheck.log` |
| API unit | `pnpm --filter @keyif/api test` | PASS: 9 files, 53 tests | `/tmp/keyif-m8-21-review-api-unit.log` |
| Whole isolated API e2e | `node /tmp/keyif-m8-21-e2e.cjs` | PASS: 29 files, 263 tests; wrapper exit 0 and temporary worker stopped | `/tmp/keyif-m8-21-review-api-e2e.log`, `/tmp/keyif-m8-21-api-e2e.log`, `/tmp/keyif-m8-21-worker.log` |
| api-client check | `pnpm --filter @keyif/api-client check` | Export/generation PASS; exits 1 only at the Git-clean assertion for the intended uncommitted generated DTO changes | `/tmp/keyif-m8-21-review-api-client-check.log` |
| api-client byte stability | SHA-256 against the previously verified M8-21 generated contract | PASS, regenerated OpenAPI and schema bytes unchanged | `/tmp/keyif-m8-21-review-client-stability.log` |
| Worker tests | `pnpm --filter @keyif/worker test` | PASS: 101 passed, 2 existing skips | `/tmp/keyif-m8-21-review-worker-tests.log` |
| Worker typecheck/lint (additional) | `pnpm --filter @keyif/worker typecheck`; `pnpm --filter @keyif/worker exec eslint . --max-warnings 0` | PASS | `/tmp/keyif-m8-21-review-worker-typecheck.log`, `/tmp/keyif-m8-21-review-worker-lint.log` |
| Integrity/whitespace | SHA-256 audit and `git diff --check` | PASS | `/tmp/keyif-m8-21-review-integrity.json`, `/tmp/keyif-m8-21-review-whitespace.log` |

The unchanged wrapper SHA-256 is `e34c0bb415ad61a384098fcbe606c008a23495055c4d6b843c06cfb24e02cef0`.
Its guards again allowed only keyif_mobile_e2e, Redis db 5 and the M8-21 isolated bucket. The permitted copied
migration deployment step reported “No pending migrations to apply.” The dev DB and shared bucket were not used.
No install, dependency change, new migration file, seed, shared harness/CI change, browser e2e, QA-status edit,
backfill CLI execution or commit was performed. All backfill tests used DB/queue stubs.

Browser/phone steps above remain manual. Add: exercise both shape-type transitions and a changed wall count during
409 recovery, keyboard focus between opening cards, a shrinking/occupied draft wall during Confirm, a failed
refetch's reload hint, and two quick Fix taps with different targets while design loading is pending. Real backfill
execution and actual queue priority scheduling remain intentionally unverified. Expo exports/Doctor were not
rerun for this review's check list; their prior results and existing patch-version mismatches remain recorded above.
