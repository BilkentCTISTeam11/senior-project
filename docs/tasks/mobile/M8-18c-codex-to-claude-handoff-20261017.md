# Codex → Claude owner-orchestrator handoff — 2026-10-17

This is the entry point for resuming the owner's Claude session after Codex
temporarily orchestrated labelling/server work. Read this file, `AGENTS.md`, and
the linked task records before acting. This is the owner's session, not the
teammate's restricted helper session. No private pixels, tokens, consent values
or per-box labels are included here.

## Current facts and freshness

The last successful server check in this chat established:

| Area | Last verified result |
|---|---|
| New batch | M21–M60: **40/40 ready**, 2730 keyframes, zero failures |
| Preparation process | All stages ready; preparation tmux session exited normally |
| Human reviews finished | M01 59/59, M02 60/60, M11 60/60 |
| Human review in progress | M12 9/60 reviewed |
| Other M records | No human review progress detected in that snapshot |
| Detector training | No YOLOX training was started by Codex in this chat |

**Do not present this as a fresh 2026-10-17 server inspection.** During handoff,
`ssh ulas@ai-server` failed DNS resolution; the known Tailscale IP
`100.124.194.94` also timed out on port22 (strict host-key verification retained).
Connectivity, mount, GPU and service health could not be reverified today. This
does not establish that the server or services stopped. Reconnect and refresh
numeric state before further operations; never unlock the container as an agent.

## Working agreement and local workspace

- Speak Turkish to Ulaş, briefly. Technical task docs remain English.
- Workflow: concrete spec → architect review → implementation in the adjacent
  Codex pane → independent review/tests → local commit. Surface critical changes;
  do routine already-authorized work without repeatedly asking permission.
- User strongly rejected unrelated UI improvements during a version rollout.
  Deploy only the requested existing version; no surprise action messages,
  scrolling, save-flow changes or automatic acceptance.
- Worktree `/Users/ulasctmac/projects/keyif-mobile`, branch `feature/mobile-m7`.
  Before this handoff's documentation commit, HEAD was `6beeaa5`; branch was
  ahead59 of its remote. No push or PR was performed. Check git live before edits.
- Parallel worktree `keyif-mobile-m8` and sessions in `renoda:3` belong to other
  work. Do not interfere or launch Metro8081 there. Do not run migrations/e2e
  against the development database.
- Local tmux verified on 2026-10-17: `renoda:2` left `%1` is this orchestrating
  Codex; upper-right `%29` is implementation Codex; lower-right `%20` is now a
  **zsh shell**, no longer an established SSH connection. `%12` is a spare shell
  in `renoda:4`. `renoda:1` `%0` is a Claude process in the different `keyif`
  worktree; do not assume it is the intended destination or interrupt it.
- Validate actual pane IDs/task before sending work. Send literal task text and
  Enter separately; retain the Codex session/worktree rather than `/new`.
- `AGENTS.md` was created to persist this agreement. The withdrawn UI spec and
  labeller-handoff edits also came from this chat; they are intentional records.
- Older Claude memories may still mention only M01–M20 or deny Utku folder
  access. The owner-authorized changes below supersede those historical details.

## Privacy and retention — preserve the existing decision

- Real training videos/frames/thumbnails belong only on the owner's encrypted
  `ai-server:~/renoda-veri` disk. Never view, decode for agent inspection, print,
  download, screenshot, embed, or upload their pixels to Claude/cloud/repo.
  Existing local pipeline processing on ai-server is authorized; agent image
  inspection is not. Return counts, class names and aggregate metrics only.
- Never print review tokens, consent references or label payloads. Never put
  tokens in handoff docs. A review URL contains a bearer credential; obtain a
  current one privately only when the owner requests it. Prefer metadata checks
  over opening the actual labelling page with agent browser/screenshot tools.
- Agents never sudo or unlock LUKS. Only owner unlocks it after reboot.
- Stores are train-only; hold out test/calibration homes by site. Auto IDs are
  acceptable for training, but evaluation needs consistent physical-object IDs.
- Source copies may temporarily wait in Downloads during collection. Owner's
  recorded transfer rule requires hash verification before deleting the Mac
  copy. After verified upload, Mac/phone copies and their trash/recently-deleted
  copies should be removed under the encrypted-server-only retention policy.
- Codex initially suggested keeping phone copies as a general backup; this was
  corrected after reading the policy. **Do not repeat that suggestion.** Any
  backup design must preserve the established encryption/location rules.
- During this handoff, 0/40 selected source files remained at their mapped
  Downloads paths. This does not verify Trash, phone, Photos or cloud deletion.
  Codex did not perform a local or phone deletion.
- No private server data deletion or direct label edits were performed. Preserve
  every human accepted/ignored box and backup. Do not restart active reviewers
  without saved/paused coordination; restart rotates their tokens.

## UI incident, version rollout and complete rollback

The teammate initially could not Accept/complete M11 and later reported no
Auto ID. An older running page required manual IDs. Permission failure was a
user hypothesis, not a proven application-write diagnosis. Eventually the owner
authorized upgrading every outdated M page; M11/M02 saved/paused before restart.

Codex also added visible action/save feedback and `scrollIntoView`. Owner reported
that pressing A jumped the page and explicitly requested reverting those extras:
**the existing Auto ID version alone was wanted**. Both `review.html` and
`test_review_ui.cjs` were restored byte-for-byte to the repository baseline; the
original synthetic UI test passed. No added feedback/save/scroll patch remains.

- Final original Auto ID HTML SHA256:
  `8bf5e0f65df371dd6cc245d447a9bce8841de87c81d0726477b8bd73f68d5319`.
- Withdrawn feedback HTML SHA256 `e19ffe69071e333a2363c504684a4bc4275e5c75db326a2dd996c6d49234f0d7`
  is historical only. **Do not redeploy it.**
- All14 previously active M services were rolled back; E01 retained its existing
  Auto ID service. M03–M08 had no running review server. Future starts read the
  shared original Auto ID HTML. New M21–M60 used this existing UI.
- Backend source was unchanged; last verified SHA256:
  `1d60ec8cf9e5c653f81402cca5cb35c2de290f045588ba8fd06574b32ff85f49`.
- Restart checks validated labels without constructing `Store`, compared stored
  and served payloads, and preserved every historical backup hash. No real POST
  test saves were made. M01's existing drop replay added a revision/backup without
  changing its label payload.
- Normal backend prunes backups to60; the operational launcher overrides
  `review_server.BACKUP_KEEP = sys.maxsize` per process. Keep that preservation
  override. Do not silently prune historical backups.
- Public operational files on server: `~/renoda/tools/review-preserve-backups.py`,
  `review-ui-deploy-20261015.py`, `review-ui-rollback-20261015.py` and their saved
  packages. Private baselines remain inside encrypted `.tmp/review-ui-20261015`
  and `.tmp/review-ui-rollback-20261015`. Do not rerun these scripts casually.
- [Withdrawn action-feedback record](M8-18c-action-feedback-fix.md) includes old
  implementation/test details; its final rollback section is the operative state.

## Utku's full read access (new, deployed)

Owner explicitly authorized Unix user `utku` to read the **whole encrypted root**
and every M, including obtaining tokens himself. No longer tell him the folder
is intentionally inaccessible. File-system read-only does not make the existing
review app read-only: bearer tokens still permit normal page editing.

- SSH account `ulas` uid1000 owns data; `utku` uid1002 is the recipient. No group,
  ownership, sudo-policy or application-write changes were made.
- Standalone helper: `ml/detector-data/tools/share_private_readonly.py`.
  Commit **`350b5cc`** (`Add owner-managed read access for labeller`).
- Server helper and rollback journal: `/home/ulas/.utku-read-access` (0700).
  Deployed helper file is `share_private_readonly.py`; `watch.log` is numeric.
- Uses existing `libacl.so.1` via ctypes, no setfacl package/root installation.
  Named-user rights: files r--, directories r-x, `/home/ulas` traverse-only --x.
  Preserves other users' effective rights, does not follow symlinks, skips
  different-owner `lost+found`, anchors metadata operations with O_PATH and
  verifies the expected mounted LUKS device. Never reads pixel file contents.
- Default ACLs alone cannot overcome new mode600 atomic replacements. A
  singleton server tmux `utku-read-access` repairs needed ACLs every10 seconds
  after a completed pass. The preserve-backups review launcher ensures it starts
  on future review launches. It is not a reboot-time unlock service.
- All23 synthetic tests passed on actual Linux server, no skips. Independent
  review fixes covered absent ACL masks, transient replacement races and safe
  state location. Initial6178 data entries had zero missing reads/target writes;
  follow-up passes had zero changes/errors. This was prior to the larger batch.
- Owner SSH could not authenticate as `utku` (`publickey`); recipient login test
  was not performed. After reconnect, check watcher and ask Utku to verify
  `ls /home/ulas/renoda-veri/homes` without sudo if needed.
- Helper rollback requires stopping watcher then same command with `--restore`;
  it skips conflicting later ACL changes. Do not revoke access unless requested.
- [Full access task/deployment notes](M8-18c-utku-read-access.md).

## Forty new store videos (new, preparation finished)

Owner requested today's Downloads videos from10:24 onward, explicitly added the
three earlier Andora clips, and permitted >90 frames for longer videos. There
were40 MOV files, **3,071,153,741 bytes**, all transferred over SSH into the
encrypted inbox. Every server size/SHA256 matched the local source; hashes were
unique. New codes **M21–M60** follow arrival order. They use the existing same-store
M01 training/consent template internally, never a fabricated consent.

- Total44.63 minutes, longest327.11s. Sampling:33x60,5x90, M47=120 (222.07s),
  M49=180 (327.11s), total2730 keyframes. This is time-stratified sampling, not
  proof of visual completeness. Existing blur/near-duplicate filters unchanged.
- New helper `ml/detector-data/tools/prepare_store_batch.py` and14 passing
  synthetic tests. Commit **`6beeaa5`** (`Add resumable preparation for new store
  video batch`). Architect/independent reviews completed before deployment.
- Server helper `~/renoda/tools/prepare_store_batch.py`, run using
  `~/renoda/detector-data/.venv/bin/python`, cwd detector-data. Serial offline
  pipeline: preflight → init → ingest → probe → extract → DINO+OWLv2 prelabel →
  new review launch. No Florence, new dependencies or GPU training.
- Private manifest/progress/events/logs are in
  `~/renoda-veri/.tmp/batch-20261016/`. Original file names/hash mapping remain
  there, not in the repo. Ingest moved videos into each new code's videos folder.
- Durable ownership precedes init; rejects unowned existing codes, bad hashes and
  duplicate sources/tombstones. Locks serialize pipeline stages. Resume verifies
  completed stages and never re-extracts/prelabels human-labelled records.
  Crash between ingest rename and metadata persistence fails closed and needs
  explicit recovery, not blind retry/hand editing.
- Review readiness checks GET **`/api/state`** with internal cookie (not POST-only
  `/api/labels`), exact frame-ID sets and both teacher/fused outputs. No image
  request is needed. Progress ready means validated service startup at that time,
  not perpetual service health or finished human review.
- Preparation tmux `batch-20261016-prep` exited normally after40/40 ready. Do not
  restart it merely because its session is absent after successful completion.
- New per-code review tmux sessions `batch-20261016-M21` … `-M60` were launched.
  Existing operational launcher code validation was widened to M01–M60 only;
  no old service restarted for this batch.
- [Full batch task and deployment record](M8-18c-new-store-batch-20261016.md).

## Connections, ports and validation patterns

Owner: `ssh ulas@ai-server`; Tailscale IP100.124.194.94. Utku's shared tailnet may
not resolve `ai-server`, so he uses `ssh utku@100.124.194.94`. Retain host-key
verification. No SSH keys or credentials are in this document.

| Codes | Loopback ports / sessions at last successful checks |
|---|---|
| M01 / M02 / E01 | 8765 / 8766 / 8767; E01 session `review3` |
| M09 / M10 | 8768 / 8769 |
| M11–M20 | 8770–8779; M01/M02/M09/M10/M11–20 `restored-<CODE>` |
| M03–M08 | 8820–8825 (M03=8820 … M08=8825); sessions `review-<CODE>`; prelabels rebuilt without Florence 2026-10-18 (old file kept as `prelabels.before-no-florence.json`) |
| M21–M60 | port = 8780 + (M number −21), range8780–8819; `batch-20261016-<CODE>` |

Tunnel only the required port(s) with `ssh -N -L PORT:127.0.0.1:PORT ...`.
Token file is `~/renoda-veri/homes/<CODE>/.review-token`; do not persist its value
outside the encrypted root. No two humans should work the same M simultaneously.
Old owner assignment M01–M10/E01, Utku M11–M20; M21–M60 have no new human assignment.

Operational review launcher takes **two positional arguments**, code and port:

```sh
cd /home/ulas/renoda/detector-data
.venv/bin/python /home/ulas/renoda/tools/review-preserve-backups.py M21 8780
```

This is a contract example, **not an instruction to start a duplicate service**.
Check locks/processes and coordinate active reviewers first. Direct normal CLI
launch lacks the operational historical-backup preservation override.

For read-only validation, instantiate a bare `object.__new__(Store)`, assign
`manifest`, `frame_meta`, `classes`, then call `validate(labels)`. **Do not call
the Store constructor**: it creates/rotates tokens and can write state. Actual
class is `Store`, not `ReviewStore`. Compare live `/api/state` to disk internally
and output booleans/counts only.

M02 explicit completion check in this chat: finished/inventory true,60/60,
686 accepted nonignored boxes,120 ignored,0 unaccepted/missing or invalid IDs,
0 pending boxes/classes. Schema valid and live state matched disk. Revision2335,
saved2026-10-16T11:27:07Z (14:27 Turkey). M11 earlier completion check:60/60,
619 accepted, no pending/missing IDs; saved2026-10-15T16:05:46Z. These are historical
verification results, not a visual audit of annotation accuracy.

## What to do next

1. Re-establish server connectivity and verify the encrypted root is mounted
   (only owner unlocks). Refresh current human progress and service health using
   numeric metadata; verify the Utku watcher is alive. Don't rotate tokens just
   to obtain links.
2. Continue owner/Utku labelling with the existing Auto ID UI. At last check owner
   had finished M02 and Utku was on M12. Agree new assignments before parallel
   work on M21–M60. All new records already have local teacher suggestions.
3. User asked about wardrobe/mirror/glass-door overlaps earlier. No automated
   relabelling or taxonomy patch was made here. Do not invent a new class policy
   or bulk-change annotations; reconcile the original Claude decision if needed.
4. Resume planned detector work, not an imagined training job. Last canonical
   plan has **M8-18c Part2 export/public metadata/held-out dataset preparation**
   and then **M8-18d YOLOX training/ignore-mask loss patch** still ahead. Held-out
   test homes remain uncollected in the last plan; stores cannot replace them.
   The user's "train after each M" question did not launch or implement
   incremental training in this chat. Re-read current code/plan before scheduling.
5. Keep privacy and no-surprise-rollout decisions above. No pending task here
   authorizes UI rework, new classes, private-data deletion, push or PR.

## Supporting records

- [Labeller guide](M8-18c-labeller-handoff.md) — updated Auto ID/access/rollback notes.
- [Plan](M8-00-plan.md), [pipeline spec](M8-18c-labelling-pipeline.md),
  [training-box setup](M8-18b-training-box.md).
- The two new operational helpers are committed; existing UI/backend source is
  unchanged by this chat. Historical withdrawn UI tests are not evidence that
  the withdrawn patch is active. Broad earlier tests had missing local PyAV
  dependencies; do not claim the full repository suite was green.
- Only local commits were made. No ClickUp, teammate message, push or PR was sent.
