# CV2-05a7a / 05a7a2 — Review fixes

## Security review (independent Claude Sonnet AppSec agent, 2026-10-27): SAFE WITH FIXES

Fix F1–F5 before 05a7c; F6–F10 ride along.

F1 `run-cv2-05a7.py:150` env-forwarding check scans tool args (`node -e` in `contracts approve`) → blocks G1.
   Check only the docker-option slice (before `--entrypoint`); test with `-e` in tool args.
F2 Tool pins are snapshots: add required `--tools-list-sha256` to every stage and compare with
   `check_tools_list()`; re-verify every listed tool hash immediately before each `docker run`; tools dir file set
   must equal list names + list; assert `digest(__file__)` equals its list row.
F3 `--pending-sha256` / `--decisions-sha256` must be required 64-hex pins (`pin_required`) in `contracts approve`
   and `ledger`.
F4 Spec §6 R1b `sha256sum -c` fails on rows living in `control-v1/` → `--ignore-missing` (Python check already
   falls back) or check the two dirs separately.
F5 Spec §6: write explicit guarded G1/G2 paste blocks (`contracts pending|approve`, `ledger`) with `REPLACE_*`
   guards for every sha.
F6 Delete dead `load_local` (exec of unverified sibling code).
F7 Confine all mount sources to the declared roots (BASE/catalog/seed), as A's Store does.
F8 Remove `contracts-pending`, `contracts-approved`, `scale` from top-level `choices` (self-lockout).
F9 uid≠0 guard; explicit `--tmpfs /tmp:rw,noexec,nosuid,nodev,size=256m`; `--memory-swap` = memory; bound captured
   container output; document the stage-dir disk use.
F10 `--make-pack`: validate `--base`/`--out` (no symlinks); write `cv2-05a7-final-a01.jsonl` last (retry-safe).

## Code review (independent Claude Sonnet Code Reviewer, 2026-10-27): ACCEPT WITH FIXES

K1 (BLOCKER) `run-cv2-05a7.py:528-529` `contracts approve`: importing A's `normalize-origin.mjs` with the path at
   `argv[1]` triggers its CLI main → `CLI_ARGUMENTS`. Put a dummy argv[1] (paths at argv[2], argv[3]) or a
   hash-pinned helper `.mjs`; add a test running the exact production script with local node against A's real
   `normalize-origin.mjs`.
K2 (BLOCKER) `:484` `room` stage requires `terminal is True`; A-09c receipts have no such field. Validate the A-09c
   shape for `room` (status rendered_pending_review, source_hash_unchanged, model_unchanged, licence, author, source
   sha = final primary, image_sha256); don't add a field. Add `stage_run` tests for `room` and a real stage.
K3 Blender stages add `--python-exit-code 1` (render, room) and `--disable-autoexec` (room), copying A-09c argv;
   failure JSON includes the container stderr tail.
K4 Failed stage re-run: support an `--attempt` suffix (or documented manual mv); validate before `mkdir`; remove
   contract stages from the generic `choices` (same as F8).
K5 `build-cv2-05a7-supplement.py:112-113`: skip the scale-lineage check when the record already has
   `final_a01_missing` (no false `cv2_05a7_scale_lineage_broken`).
K6 `:126-128`: an item without a G2 decision gets a distinct reason (keep A's `visual_not_checked`; new code added to
   B's vocabulary via the orchestrator), not `visual_asset_failure`.
K7 `run-cv2-05a7.py:251`: owner notes must not flip the mount — reject `SURFACE` in notes for non-SURFACE items or
   keep the hint in a separate field; hob pending rationale cites CV2-05a5 §4.
K8 Pin the full digests: COMPLETED `acd6ee7d81de7fb25fb6a209883c452bcd7368256191c3e42cf724e23f3e379b`, manifest
   `0ae2cb32d36c4c13d545fe93c4d0ad3b6dbcdf42bbe85e955fa74c14427a1f0f` (K9 verified on the server).
K9 Nits: dedupe sourceArtifacts; add IndexError to the caught list; keep measured_mm/delta_mm on
   FINAL_IDENTITY_MISMATCH; git_proof covers render-room-cv2.py; test uses KEYIF_A_TOOLS; `discover` checks pack
   input roots; hob without room_render → JSON error, not StopIteration.

Also (small open item): tighten `RecordSchema.sourcePhotos[].sourceUrl` in packages/catalog-manifest to http/https
(05a3 path) with a test.
