# New Erkanlar store batch — 2026-10-16

Status: all 40 records ready in the last successful server check before the
2026-10-17 handoff; 2730 keyframes, zero preparation failures. Human review is
separate. Server connectivity failed during the handoff, so refresh after reconnect.

## Authorization

Owner requested uploading today's Downloads videos from 10:24 onward to ai-server,
then starting labelling, with more than 90 keyframes when appropriate. Owner also
explicitly included the three 10:19–10:23 Andora clips. The 40 MOV files total
3,071,153,741 bytes. Assign fresh M21–M60 in arrival order; do not modify M01–M20/E01.
All are Erkanlar store training clips under the existing same-store consent scope.
Private source names/mapping and hashes stay outside repository; videos and derived
pixels remain on the encrypted server root. Never display pixels or tokens.

## Operational implementation scope

Create one standalone batch runner in ml/detector-data/tools/prepare_store_batch.py
and focused synthetic tests if meaningful. No application, UI, pipeline algorithm,
class configuration or privacy-policy changes. Delegate implementation to tmux
pane29 after architect review; independently review before remote execution.

Root orchestrator owns transfer/deployment. Runner executes as ulas in existing
server detector-data venv, offline pipeline APIs, on already uploaded files under
inbox/batch-20261016. Use PrivateRoot/startup and pipeline_lock. Validate explicit
manifest exactly M21–M60, existing same-store M01 consent/template, source regular
files beneath inbox, size/SHA256 against local manifest, and no duplicate hashes
in existing metadata/tombstones before any init. No consent values/pathnames in
stdout. Clone same-site consent through data.init, never fabricate consent.

Probe duration from PyAV container metadata only. Select 60 keyframes for <=90s,
90 for <=180s, 120 for <=240s, otherwise ceil(duration/2) rounded up to 30 (e.g.
330s ->180). This is an initial time-stratified sampling budget, not a claim of
visual completeness. Allow exact extraction count or safe failure; do not alter
filter thresholds or re-extract after labels exist.

Process serially; no parallel GPU jobs. Pipeline: init/ingest/extract/prelabel
(dino,owl only), then launch new loopback review tmux session on 8780+(M-21).
Run each pipeline command with existing offline context and lock and release lock
before review startup; no changes/restarts of existing review services. Use
existing Auto ID UI and preserve-backups launcher, extending only its M code
validation to admit M21–M60 at deployment. Review launch must be verified by live
HTTP GET /api/state metadata using token internally, never print token or body.

State/progress JSON and numeric log live on encrypted .tmp/batch-20261016. Pipeline
errors are per-code safe failures with stage/type only, continue other codes;
never silently mark a failed code ready. Resume only own records, no existing
labels overwrite, no re-extraction/prelabelling with human edits. Before launch,
verify output frame count and both teacher outputs/prelabels. Keep source
Downloads until upload/hash verification; the owner then removes Mac/phone copies
under the existing encrypted-server-only retention decision. Runner must persist
in a dedicated server tmux session and record
current stage, per-code counts, failures, review readiness for later monitoring.

## Architect corrections (required)

Readiness GET endpoint is `/api/state` (not POST-only `/api/labels`). Preflight
all unique incoming hashes plus existing/tombstone hashes under pipeline lock.
Durably record batch ownership/source hash mapping before first init; refuse any
pre-existing unowned code. Recover completed init/ingest stages after crash by
verifying metadata/hash; never blindly re-ingest. Validate finite positive duration
and fps; cap requested count at 360 and fail invalid metadata. Preflight every
port/tmux session; don't affect conflicts. Verify exact frame-ID set equality
between manifest, both teacher files and fused prelabels before launch. Suppress
probe/library traceback/path output. Existing GPU was idle (0%,1MiB) at preflight.

## Verification and deployment

- 40/40 MOV files uploaded (3,071,153,741 bytes); all server size/SHA-256 values
  matched the local sources, and all incoming hashes were unique.
- Metadata-only probe: 44.63 total minutes, longest 327.11 seconds. Planned 2730
  keyframes: 33 clips x60, five x90, M47 x120 (222.07s), M49 x180 (327.11s).
- Standalone runner: 14 synthetic tests passed; independent reviewer found no
  deployment blocker. No pixels were viewed or returned to agents. No application,
  pipeline, privacy, class or UI code changed.
- Deployed `/home/ulas/renoda/tools/prepare_store_batch.py`. Existing operational
  preserve-backups launcher code validation alone was widened from M01–M20 to
  M01–M60; no existing service was restarted.
- Started server tmux `batch-20261016-prep` from detector-data using its existing
  venv, with private manifest `.tmp/batch-20261016/manifest.json`. First runtime
  verification: M21 reached extraction with requested60, 39 queued, zero failures.
  This is started preparation, not completed human labelling or YOLOX training.
- Private progress/events/logs are under encrypted `.tmp/batch-20261016`.
  New review sessions: `batch-20261016-M21` etc.; loopback ports8780–8819.
  Continue via same CLI after a stopped run; it validates ownership before resume.
  A crash exactly between ingest rename and metadata persistence requires explicit
  recovery; the runner fails closed instead of guessing. Existing labels prevent
  extraction/prediction overwrites. Source Downloads were retained.

Final successful chat check: all M21–M60 ready, 2730 frames, zero failures,
no active preparation stage and no preparation tmux session (normal completed
exit). Owner was told Mac/phone source copies may be deleted after the verified
upload, including their trash/recently-deleted copies, under the established
privacy policy. Codex did not delete those copies or verify phone deletion.
