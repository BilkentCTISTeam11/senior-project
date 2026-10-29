# M8-18c — Visible labelling action and save feedback

Status: withdrawn and rolled back at the owner's request; original Auto ID UI retained (2026-10-15).

## Problem and verified facts

The teammate reports that clicking Accept and Frame fully labelled on M11 has
no visible effect. Do not assume a filesystem permission failure or claim an
unconfirmed root cause.

- The running M11 service serves an older page without Auto ID; the current repo
  and deployed HTML file contain Auto ID. A service restart is not authorized yet.
- The legacy Accept handler rejects a non-ignored box without an instance ID.
  Completion rejects unaccepted boxes. Both put the explanation only in
  `#saveStatus` above the potentially long inventory, away from the controls.
- `save()` reports non-OK HTTP replies, but fetch/JSON rejection can bypass its
  error message. This can make failures appear silent.
- M11 has saved human edits, but no accepted boxes or reviewed frames. The
  service user `ulas` can write its labels and backups; the filesystem is
  writable with space available. Valid cookie GET returns 200; no cookie 403.
  This does not establish the teammate's browser POST status.

## Implementation ownership and scope

Implementation Codex owns only:

- `ml/detector-data/src/renoda_data/review.html`
- `ml/detector-data/tests/test_review_ui.cjs` and focused related UI test files
- this document's implementation/verification section

Preserve other agents' changes. Do not edit AGENTS.md, server code, private data,
class lists, unrelated app code, or deployment settings. No dependencies, remote
writes, service restarts, commits, pushes, or private images.

## Required behavior

1. Put action feedback beside the labelling controls, visible in desktop and
   narrow layouts, separate from persistent save status. Use appropriate live
   regions and text; action success means a local change, not a completed save.
2. Explain a missing-ID rejection next to Accept. For blocked completion, show
   how many boxes still need acceptance and how many need IDs. Preserve pending
   class review requirements and existing validation. Never auto-accept boxes.
3. Provide visible local Accept/Complete feedback. Keep Save failed visible until
   a successful save; later local actions must not conceal persistence failure.
4. Catch HTTP, fetch, and invalid-response failures. Explain 403 as an
   authentication/session problem, 409 as a concurrent/stale revision problem,
   and retain edits in the tab. Do not retry conflicts automatically, reload the
   page, expose payloads/tokens, or report saved when no save succeeded.
5. Keep existing Auto ID, manual ID, selection, provenance, timing, keyboard,
   and finish behavior. Do not change human labels or mark existing frames done.

## Architect review

Read-only architect review completed in `review_labeller_fix_spec`:
separate action and persistence status; cover network/JSON failures as well as
HTTP errors; count completion blockers; explicitly initialize Auto ID states in
the synthetic DOM harness, which does not parse HTML checked/disabled defaults.

## Verification

Use synthetic data only. Cover manual-ID and Auto-ID acceptance, missing-ID
rejection, blocked/successful completion, HTTP 403/409 failures, network/invalid
response failure, retained edits, and save error visibility after another action.
Run the focused UI tests and relevant detector-data tests if available. Do not
use real frames, browser access to review pages, or private label payloads.

## Deployment constraints

Local verification does not fix the running M11 page. Before any deployment,
coordinate with the active labeller to preserve tab changes and pause work.
M11 has more than 1,400 backups; current server code prunes to 60 on subsequent
writes. Do not restart into that code or delete/prune backups without an explicit
preservation plan authorized by the owner. Do not broaden filesystem permissions
or give root access as a workaround.

## Implementation and verification — 2026-10-15

Only `review.html`, `test_review_ui.cjs`, and this verification section were
changed on `feature/mobile-m7`. Existing untracked `AGENTS.md` was left intact.

- Accept and Complete have separate adjacent, atomic polite live regions with
  `aria-describedby` on their controls. Nonempty feedback scrolls into view with
  `block: 'nearest'` / `inline: 'nearest'`, including the missing-ID error.
- Completion reports unaccepted-box and missing-ID counts independently, keeps
  the added-class review requirement, and never accepts a box automatically.
  Success messages explicitly describe local changes and separate saving.
- Save errors persist in the original save status and a sticky banner above the
  working area until a successful save. Further local actions cannot hide them.
- HTTP 403 identifies authentication/session trouble; 409 identifies concurrent
  edits/stale revision and pauses automatic saves, including already queued
  saves. Only Save now or Ctrl/Cmd+S explicitly retries a conflict. No automatic
  revision refresh, reload, or conflict resolution was added.
- Fetch, JSON decoding, and invalid-response failures retain local edits and
  revision. Save success requires `saved: true`, a newer integer revision, and
  the expected labels structure and manifest frame coverage. Response details
  and tokens are not shown. Reconciliation preserves edits made during a save.
- Manual IDs, Auto ID, ignore, acceptance, completion, provenance reconciliation,
  selection, keyboard save, drawing, deletion, exhaustive flags, added classes,
  finish and synthetic drop behavior remain covered. Timing logic is unchanged.

### Exact local results

`node ml/detector-data/tests/test_review_ui.cjs` — exit 0:

```text
synthetic_review_ui_action_feedback_save_errors_retained_edits_conflict_pause_passed (20 failure cases)
synthetic_review_ui_accept_delete_relabel_draw_ids_ignore_exhaustive_regions_drop_finish_passed
```

The 20 failure cases include 403/409/500, network rejection, malformed JSON,
invalid save envelopes, and malformed label structures with no selected box.
The harness explicitly initializes HTML checkbox/disabled/hidden defaults,
records scroll requests, and checks the persistent banner. It does not render
layout or decode images.

`PYTHONPATH=ml/detector-data/src:ml/detector-data/tests python3 -m unittest -v test_review_ui test_review test_class_addition`
— exit 0 after the permitted sandbox-external retry for temporary loopback test
servers (the first sandboxed attempt could not bind 127.0.0.1):

```text
Ran 10 tests in 4.462s

OK
```

`PYTHONPATH=ml/detector-data/src:ml/detector-data/tests python3 -m unittest discover -s ml/detector-data/tests -v`
— exit 1; 46 passed, 2 errors, 3 skipped:

```text
Ran 51 tests in 4.735s

FAILED (errors=2, skipped=3)
```

Both errors are `ModuleNotFoundError: No module named 'av'`:

- `test_pipeline.FusionTests.test_disguised_playlist_refused_with_no_sockets`
- `test_review_fixes.ReviewFixTests.test_filtered_candidates_timestamp_ids_and_secure_images`

The skipped tests are
`test_lifecycle.LifecycleTests.test_cli_private_commands_never_open_sockets`
(`ffmpeg required for lavfi no-network command test`) and both
`test_pipeline.ExtractionTests` tests (`PyAV/OpenCV/Pillow/NumPy and ffmpeg required`).
No dependencies were installed. This broader run preceded the final response
structure hardening; the focused Node and 10-test group above ran after it.

`git diff --check` — exit 0, no output.

### Independent review and browser evidence

The read-only reviewer found that an incomplete response could replace local
inventory when no box was selected. Structural response checks and ten focused
regression cases resolved this. Re-review reported no further findings and
independently reproduced the two successful Node output lines above.

The orchestrator reported independent synthetic Chromium verification using
`/tmp/keyif-m11-browser-check.cjs` at **1280×800** and **390×844**:

- Missing-ID feedback is inside the viewport.
- Manual-ID Accept, Complete, and Save pass.
- 403 feedback remains visible after further actions.
- No page errors.

This browser evidence is the orchestrator's reported result. The implementation
session's initial Chromium launch was blocked by the macOS sandbox; its duplicate
approval was cancelled once independent verification was available. The browser
script was not edited or rerun. The later response-structure hardening did not
change layout; its verification used the synthetic DOM tests and code review.

### Remaining limits

The broader detector-data suite is not fully green until the existing vision
dependencies are available. No private frames or labels, remote services, live
labeller tabs, actual authentication/session recovery, or real conflict recovery
were tested. Synthetic HTTP tests use disposable local fixtures only.

The implementation session did not deploy, restart services, change dependencies,
commit, push, or edit AGENTS.md. The orchestrator subsequently completed the authorized rollout below.

## Authorized rollout (2026-10-15)

The owner explicitly requested upgrading every outdated M service. Active labellers confirmed saving and
pausing M11 and M02 before those restarts. M01, M02, M09, M10 and M11–M20 now serve the reviewed UI, SHA-256
`e19ffe69071e333a2363c504684a4bc4275e5c75db326a2dd996c6d49234f0d7`, including Auto ID and visible action/save feedback.
M03–M08 have no active review server; their next start uses the shared updated HTML. E01 was outside the M rollout
and retains its existing Auto ID service.

- Backend source bytes were unchanged and matched local `review_server.py` before rollout.
- Each existing label payload passed backend validation without Store initialization before its restart.
- Only each intended service PID was stopped, as `ulas`, without sudo; replacement sessions are `updated-<CODE>`.
- The process-local `BACKUP_KEEP = sys.maxsize` launcher preserves historical backups rather than applying the
  ordinary 60-file cleanup. Every existing backup's content hash was compared after restart and preserved.
- Served and stored label payload hashes were unchanged for all upgraded records. No production test save,
  image decoding, frame transfer, class changes, or automatic acceptance was performed.
- M11 preserved all 1,467 historical backups. M02 preserved 40 backups and its one reviewed frame. M01 retained
  59 reviewed frames and all 60 previous backups; replay of its already-applied historical drop added one new
  backup/revision without changing its label payload.
- Public rollback package: `~/renoda/tools/review-ui-20261015/previous-package/`. Deployment and preserve-backups
  scripts are under `~/renoda/tools/`. Private snapshots and hash comparisons remain only at
  `~/renoda-veri/.tmp/review-ui-20261015/<CODE>/`. No tokens are recorded in this document.

Authenticated HTML/metadata GETs verified feature markers and preservation. Real labeller interaction remains
the next manual check. Updated links were delivered directly to the owner; old tokens for restarted services expired.

## Owner-requested rollback (2026-10-15)

The owner reported that pressing A scrolled the page down. The added `scrollIntoView` in actionMessage caused
that behavior. The owner requested reverting all extra UI/save changes and deploying only the existing Auto ID
version. `review.html` and its synthetic test were restored byte-for-byte to the original repository version;
the original synthetic UI test passed. No feedback or save-flow patch remains in the code.

All 14 active M services now serve original Auto ID HTML SHA-256
`8bf5e0f65df371dd6cc245d447a9bce8841de87c81d0726477b8bd73f68d5319`, with no automatic scrolling or added action
messages. M11/M02 were restarted after the owner confirmed both labellers saved and paused. All stored/served
label payloads and historical backup hashes were preserved. M11 retained 1,507 backups; M02 retained 46 and its
one reviewed frame. M01's historical drop replay added a revision/backup without altering its label payload.

Replacement sessions are `restored-<CODE>`. Baselines/comparisons stay encrypted under
`~/renoda-veri/.tmp/review-ui-rollback-20261015/<CODE>/`. The preserve-backups launcher remains active so no
historical backups are pruned. New M11/M02 links are delivered directly to the owner, never recorded here.
