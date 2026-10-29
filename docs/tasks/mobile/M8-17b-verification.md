# M8-17b verification — Check your room card

Date: 2026-10-18. Branch `feature/mobile-m8`, worktree `~/projects/keyif-mobile-m8`.
Implemented the complete task with the Architect review and subsequent Owner decisions taking precedence.
No commit, installation, dependency change, migration, or service deployment.

## Delivered

- CAPTURE scan-summary shows the advisory card above the scan hints: null hides it; PENDING shows a spinner;
  VALIDATED has one success sentence; REJECTED has a generic, non-blocking sentence; NEEDS_USER shows unanswered ASK
  rows, collapsed confirmations, and INFO notes. CHECK_ERROR stays hidden. Unknown ASK codes remain confirmable.
- TR/EN sentences use report measurements, rounded centimetres/degrees, locale-formatted wall lengths matching the
  plan, and the furniture list's category names and `#n`. Confirmed counts have `_one`/`_other` strings. With a full
  50-item report, the confirmed summary omits its number because the API has no truncation/total-count flag.
- Selecting/focusing a question marks it selected, shows a text cue, scrolls the plan into view, and highlights its
  opening/object/structure/wall/ceiling area. Corner checks highlight only the vertex dot at the start of the wall.
  Room-level rows have no plan cue or scroll; confirmation, editor and type-change actions never scroll.
  New rows/actions have 44 pt minimum targets and capped text; action accessibility labels include the sentence.
  Status and stale-report notices use polite live regions plus native `announce()` calls.
- Confirmation sends the report's exact `checkedAt` and a path-encoded stable key. Success invalidates the entire
  `roomsKey` prefix, refreshing detail and list badges, without writing the partial response into the room cache.
  409 CAPTURE_REPORT_CHANGED refreshes with a notice; 404 refreshes silently. Actions stay disabled while busy.
- Fix in editor is offered only for ceiling height, door width, opening above ceiling, and wall thickness, with
  Room → Dimensions/Openings/Structures hints. Corners, outside objects, and wall crossings have confirmation plus
  the owner's exact rescan note. No editor deep-link was added.
- OBJECT_ANCHOR offers Looks right and Change type. The shared, extracted picker supplies suggestions, building
  parts, and search; saved-room choices exclude unknown/opening/surface keys, including Restore. Done calls the
  existing captured-object PATCH and invalidates rooms. 409 ROOM_CHANGED refreshes with a notice. The pre-save
  correction flow retains its existing unknown-scan Restore behavior.
- The list and check card share a design-opening helper. A cached room design opens immediately, including when
  offline; only a missing cached design triggers a fresh `fetchQuery` before deciding to create. It filters by room
  and chooses newest `updatedAt`, creating with the room name only when necessary. Concurrent opens share one pending
  operation; explicit New design uses a separate operation and always creates. Quota errors open `/plans`.
- CAPTURE/NEEDS_USER rows have a separate 44 pt Check/Kontrol et button opening scan-summary. The room row continues
  to open the editor and includes the check state in its accessibility label.
- Room polling uses the query's `refetchInterval`: 3 seconds while PENDING for a 30-second window, no background
  intervals, no polling behind the editor, and no interval once VALIDATED. The first focus uses the initial query;
  subsequent focuses refetch. Returning to PENDING after an editor visit starts a new window. Timeout offers Retry without a time promise; Retry refetches and resets the window.

## Required Verify checks

The initial implementation commands below exited 0. Review-fix reruns are recorded in the Review fixes section.
Commands were run from the worktree root; artifacts and logs use `/tmp/keyif-m8-17b-*`.

| Check | Command | Result | Evidence |
| --- | --- | --- | --- |
| Mobile ESLint | `pnpm --filter @keyif/mobile exec eslint . --max-warnings 0` | PASS, zero warnings | `/tmp/keyif-m8-17b-eslint-final.log` |
| Mobile typecheck | `pnpm --filter @keyif/mobile typecheck` | PASS | `/tmp/keyif-m8-17b-typecheck-final.log` |
| Full mobile Jest | `pnpm --filter @keyif/mobile test --runInBand --cacheDirectory /tmp/keyif-m8-17b-jest-cache` | PASS: 72 suites, 1,083 tests, 3 snapshots; 1 existing TODO | `/tmp/keyif-m8-17b-jest-full.log` |
| Expo export | `CI=1 EXPO_OFFLINE=1 TMPDIR=/tmp/keyif-m8-17b-tmp pnpm --filter @keyif/mobile exec expo export --platform all --output-dir /tmp/keyif-m8-17b-export` | PASS: iOS, Android and web | `/tmp/keyif-m8-17b-export.log`, `/tmp/keyif-m8-17b-export/` |
| Scope / protected files / whitespace | Scripted Git/content audit and `git diff --check` | PASS | `/tmp/keyif-m8-17b-integrity.json`, `/tmp/keyif-m8-17b-integrity.log` |

Export emitted only the Node NO_COLOR/FORCE_COLOR warning. Expo export invokes Metro for offline compilation (the
CLI prints “Starting Metro Bundler”); no Metro development server, API, worker, or other server was launched.

Jest covers all card states, ASK/INFO/confirmed/capped reports, hidden CHECK_ERROR, unknown confirmation, sentence
and measurement formatting for every code in both languages, effective ceiling/wall anchors, selected-row cues,
all target highlights and plan scrolling, pending button guards, sequential confirmations using the same revision,
success invalidation without `setQueryData`, changed-report 409 and missing-key 404, the encoded corner request URL,
retype success/409 and picker exclusions, allowed/hidden editor actions, latest/no-design/pending-design cases,
concurrent-open deduplication, fresh reads despite an empty cached list, quota routing, polling timeout/retry/focus/
background/VALIDATED stop, the separate list badge, and the existing pre-save picker regressions.

Dependencies and required executables were present. No install command was run. No API, worker, schema, shared
package, web editor, manifest, lockfile, `.gitignore`, or QA-status changes were made. `.expo` remains a directory;
no symlink was made. Only mobile code/tests and this report changed. No browser/device/e2e tests were run.

## Phone steps — still to run

Prerequisites: an existing phone build with this mobile change; M8 API and room-capture worker already running and
reachable from the phone; their DB has `20261017120000_room_capture_validation` applied by the owner. This task did
not apply it or start those services. Existing capture rooms can have null status until separately rechecked; use a
new saved capture or prepared checked-room fixture. Include fixtures with the measurements below so each code is
actually exercised. Do not rely on a normal room producing REJECTED: v1 has no reachable REJECT rule.

1. Set English. Open My Rooms with a CAPTURE room in NEEDS_USER. Tap its Check button: scan-summary opens with the
   card above hints. Back out and tap the room name: its latest design opens. Confirm configurator/null/PENDING/
   VALIDATED rows have no Check badge. Repeat the badge and card checks in Turkish.
2. Save/open a new capture while its check is PENDING. Confirm the spinner and transition when the worker finishes.
   With an intentionally delayed check in the prepared test environment, keep the screen open beyond 30 seconds:
   the spinner becomes “Couldn't check yet.” / “Henüz kontrol edilemedi.” and Retry appears. Retry and verify a fresh
   polling window. Background the phone and check that interval requests stop. Return/focus and verify a refetch.
3. Review prepared ceiling, nearly-square corner, narrow/wide door, high window sill, opening-above-ceiling, and thin
   interior-wall cases. Compare the wall lengths and rounded measurements with the plan. For furniture checks,
   compare names and `#n` with the furniture list. Check both ceiling-anchored and wall-anchored fixtures.
4. Tap/focus each question with a plan target. Verify selected text/state, automatic scrolling to the plan, and the
   corresponding target highlight; a corner should have only a larger dot at the shared vertex, without highlighting
   one wall. Room-level questions must stay in view without a “Shown in the plan” cue. Use large text, VoiceOver/TalkBack,
   and keyboard/switch focus where available: full sentence labels, selected state, 44 pt targets, readable wrapped
   text, and polite status/notice announcements. Check the type sheet with the keyboard open and Done/Cancel visible.
5. Tap Looks right. Confirm the card stays in view, the question collapses, the confirmed summary updates, and
   buttons cannot double-submit.
   Confirm another question immediately using the same report revision. Confirm all remaining questions: status
   becomes VALIDATED and the list badge disappears after returning. A prepared 50-item report must not imply an exact
   confirmed total; subsequent unconfirmed questions should appear after confirming the visible page.
6. Change the room from a second authorized client after the phone loaded its report, then confirm the stale row.
   Expect the changed-check notice and refreshed report. Exercise a removed-key 404 fixture: refresh with no toast.
   These races require coordinated fixtures; ordinary taps alone do not reliably produce them.
7. Use Fix in editor on each supported code. Verify the named Room tab hint, opening of the newest room design,
   creation with the room name when no design exists, and Plans navigation when creation exceeds quota. During a
   slow design-list fetch, repeated taps must not create duplicates. Save a room edit, return to the summary, and
   verify PENDING polling restarts. Corners/outside/crossing rows must show the rescan note and no Fix action.
8. Use Change type on an OBJECT_ANCHOR row. Check suggestions/building parts/search; unknown, openings and surfaces
   must not be offered. Cancel leaves the room unchanged. Choose a valid new type and Done: the saved room retypes,
   goes PENDING and gets a new report. Exercise a coordinated ROOM_CHANGED 409 and verify its notice/refetch.
9. With prepared fixtures, confirm INFO notes have no confirmation/editor actions, CHECK_ERROR never appears,
   unknown ASK codes have a generic confirmable sentence, REJECTED remains usable with generic copy, and legacy null
   status rooms have no check card.

Not verified on a physical phone: visual layout and touch behavior, native screen-reader announcements, type-picker
keyboard behavior, live API/worker/DB integration, real conflict races, quota navigation against live entitlements,
and editor-save → worker → updated-card behavior. Jest and export establish the logic and compilation checks;
these phone steps remain manual verification.


## Review fixes

Applied all 10 items from `M8-17b-review-fixes.md` on 2026-10-18 to the existing uncommitted work. These changes
supersede the initial implementation's action scrolling, always-fresh design opening, and corner-wall highlight.

| Item | Applied change and Jest evidence |
| --- | --- |
| 1 | Only row press/focus selects and scrolls. Looks right, Fix in editor and Change type do not call selection. Card action tests and the scan-summary confirmation test assert no scroll and a visible card. |
| 2 | Cached room designs open synchronously without a GET, including a rejected-network fixture. With no cached match, await the fresh designs list before creating. Open and New design have separate operation keys; a concurrent explicit New design creates while the original open is still awaiting its list. Existing deduplication, fresh-empty-cache, latest-design and quota tests still pass. |
| 3 | Status text transitions (including timeout) and notices call native `announce()` alongside Android live regions. Tests cover status changes, stale report/room notices and localized retype errors. |
| 4 | `captureCheckHighlight` returns no target for room-level checks; those rows have no plan cue and do not scroll. Ceiling-area ids reach `highlightCeilingAreaId`. Card and scan-summary integration tests cover both cases. |
| 5 | `useIsFocused()` gates the refetch interval. A test keeps AppState foregrounded while the route is blurred, verifies no polling, then verifies focus refresh and resumed polling. |
| 6 | Anchor sentences mirror the server's type-plus-effective-anchor predicates, use `params.wallGap` for wall distance, and describe both distances when both predicates apply. TR/EN tests include explicit anchor overrides. |
| 7 | The confirmed-summary cap uses the existing `CAPTURE_CHECK_THRESHOLDS.maxItems` export; capped/uncapped report tests pass. |
| 8 | Corner checks return only `highlightCorner`, with no `selectedWall`. Exact helper and scan-summary assertions cover this; existing canvas vertex tests pass. |
| 9 | First focus skips the redundant refetch. A test completes the initial GET before delivering first focus, verifies exactly one GET, then verifies a later focus refetches. |
| 10 | MANUAL choices use `effectiveAnchor(original)` even without an explicit anchor; suggestions, structures, search and Restore all respect it. RETYPE_ANCHOR and RETYPE_KEY_INVALID 400 responses display localized copy inside the open picker and announce it. Tests cover inherited/explicit anchors, Restore exclusion, both error codes and both languages. |

All required review reruns exited 0:

| Check | Command | Result | Log / artifact |
| --- | --- | --- | --- |
| Mobile ESLint | `pnpm --filter @keyif/mobile exec eslint . --max-warnings 0` | PASS, zero warnings | `/tmp/keyif-m8-17b-review-eslint-final.log` |
| Mobile typecheck | `pnpm --filter @keyif/mobile typecheck` | PASS | `/tmp/keyif-m8-17b-review-typecheck-final.log` |
| Full mobile Jest | `pnpm --filter @keyif/mobile test --runInBand --cacheDirectory /tmp/keyif-m8-17b-jest-cache` | PASS: 72 suites, 1,098 tests, 3 snapshots; 1 existing TODO | `/tmp/keyif-m8-17b-review-jest-full.log` |
| Expo export | `CI=1 EXPO_OFFLINE=1 TMPDIR=/tmp/keyif-m8-17b-review-tmp pnpm --filter @keyif/mobile exec expo export --platform all --output-dir /tmp/keyif-m8-17b-review-export` | PASS: iOS, Android and web | `/tmp/keyif-m8-17b-review-export.log`, `/tmp/keyif-m8-17b-review-export/` |
| Scope / protected files / whitespace | Git/content audit and `git diff --check` | PASS | `/tmp/keyif-m8-17b-review-integrity.json`, `/tmp/keyif-m8-17b-review-integrity.log` |

The final Jest run emitted React `act(...)` warnings from asynchronous query notifications in scan-summary and
messaging tests; all assertions passed. Export emitted the NO_COLOR/FORCE_COLOR warning. Its Metro invocation was
for offline compilation only; no development server or other service was started.

Additional phone checks, using the prerequisites above:

- Keep the card visible and tap Looks right, Fix in editor and Change type: none should scroll to the plan before
  performing its action. Tap a row with a target to scroll; a room-level ceiling question must not scroll or show the
  plan cue. A corner selects only its vertex dot; a prepared ceiling-area target selects its dashed footprint.
- With a previously loaded designs list, make the network unavailable and tap the room: navigation should open the
  cached design immediately. With no cached match, verify a delayed designs response does not create duplicates.
  Trigger Open and explicit New design while the former is pending and verify New design still creates separately.
- On iOS with VoiceOver, hear status changes, timeout and report/room notices. Keep a PENDING summary behind the
  editor while the app stays foregrounded: requests must stop until returning. Check only one initial room GET,
  followed by a refetch when returning from the editor.
- For a MANUAL object without an explicit anchor, verify type choices respect its inferred anchor in every picker
  section. Prepared RETYPE_ANCHOR / RETYPE_KEY_INVALID 400 responses must show localized, announced messages while
  leaving the picker usable; repeat in Turkish.

Physical-phone layout, native announcements, live API/worker conflicts, foreground editor navigation, live HTTP
request counts, and real offline-device behavior remain unverified. No install, dependency/lockfile change, API/
worker/schema/web-editor change, `.gitignore` or QA-status edit, `.expo` symlink, or commit was made. The supplied
review-fixes spec was read only. Only mobile implementation/tests/translations and this verification report were
edited during this follow-up.
