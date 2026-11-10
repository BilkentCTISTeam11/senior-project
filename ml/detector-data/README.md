# renoda-data (M8-18c)

Python 3.12 tooling for consented home/store video labelling, independent of pnpm.
Includes labelling, public metadata preparation and ignore-aware training/test exports.
Detector training and D-FINE remain out of scope.
Spike extraction, inference, fusion, review and additive migration code was refactored from
`/tmp/keyif-spike/scripts/`. No spike data is read by development or tests.

## Install and verify

From this directory:

```sh
uv sync --frozen
uv run pytest -q
uv run ruff check
```

The shared `uv.lock` selects the explicit cu128 Torch index on Linux and PyPI on Mac.
Set `UV_OFFLINE=1` and `UV_PYTHON_DOWNLOADS=never` for cached, offline verification.
Tests use temporary roots, numeric metadata, mocked teachers and the Node DOM simulation.
Video integration tests need ffmpeg and generate `lavfi testsrc` videos with drawn rectangles.
They are skipped when ffmpeg is absent; no tests fetch weights or use real photographs.

## Commands and consent input

The review fixes replace the original spec's `--consent-ref <text>` parameter:

| Command | Updated interface |
| --- | --- |
| `init` | `init <CODE> --site <id> --kind home\|store --role train\|test\|calibration --consent-uses train,test --consent-date YYYY-MM-DD [--consent-ref-file <root>/inbox/<name>.txt]` |
| Consent input | Read the file inside `inbox`, store its contents in meta and leave the file for the owner. If omitted, use an interactive `getpass` prompt. Consent contents never appear in process arguments or output. |

```sh
uv run renoda-data models fetch
uv run renoda-data init E01 --site place_01 --kind home --role train \
  --consent-uses train,test --consent-date 2026-10-12 \
  --consent-ref-file "$HOME/renoda-veri/inbox/consent.txt"
uv run renoda-data ingest E01 "$HOME/renoda-veri/inbox/capture.mov"
uv run renoda-data extract E01 --keyframes 60
uv run renoda-data prelabel E01            # default teachers: dino,owl
uv run renoda-data refuse E01              # rebuild prelabels from teacher files already on disk
uv run renoda-data add-pending M01 --tag era7 --teachers dino,owl --dry-run   # era7 suggestions, see below
uv run renoda-data review E01 --port 8765
uv run renoda-data status --json
uv run renoda-data forget E01 --confirm E01
```

`models fetch` and `public fetch-meta` are the network-enabled commands. The former stores public weights and their
revisions in `~/renoda/models`. Private commands enforce HF offline mode and block outbound
Python sockets and DNS. Video decoding uses an extension-selected demuxer and FFmpeg's
`protocol_whitelist=file`; a playlist renamed as a video is refused.

The committed `classes.json` contains 85 target keys: the original 48 followed by
trash_can, box, vacuum_cleaner, fan, air_cooler, stool, led_panel, robot_vacuum,
small_appliance, smoke_detector, freezer, heater, coat_rack, wall_sconce, linear_light, troffer_light and ceiling_light
(65), then the 20 era7 Tier A classes (see "Tier A extension (era7)").
`wall_sconce` (aplik / duvar lambası) is appended at zero-based index 61; all earlier
class IDs and prompts remain unchanged. `configs/full.yaml` uses all 85;
`configs/pilot-2026-10.yaml` retains the historical 48-class pilot export. `RENODA_CLASSES_CONFIG` can
select a JSON configuration inside the private root. Per-teacher progress reports only the
teacher id, completed frame count, box count and elapsed seconds; library output is suppressed.

## Training exports (Part 2)

```sh
uv run renoda-data public fetch-meta
uv run renoda-data public prepare configs/pilot-2026-10.yaml
uv run renoda-data export pilot-2026-10 --config configs/pilot-2026-10.yaml
uv run renoda-data export-test heldout-2026-10 --config configs/pilot-2026-10.yaml
```

Only `public fetch-meta` downloads metadata. Preparation and export block network access.
The public pool must already have `manifest.jsonl`, images under `images/<source>/<split>/`,
`meta/results/class-map.json`, OI box/image tables, and LVIS metadata under `meta/downloads/`.
Preparation caches public-only records/dHash under `cache/<config-sha>/`. It refuses missing
mapping/annotation/MD5 metadata and unsafe paths. Actual server metadata schema compatibility
must be checked by the orchestrator; development fixtures are synthetic.

Exports snapshot finished records without opening/rotating review sessions or modifying labels.
The owner snapshot and final publication are serialized; image processing/public preparation
run outside the pipeline lock. Builds stage under encrypted `.tmp/export-<name>` and publish
by rename into `exports/<name>` (training) or `eval/<name>` (test homes only). Existing build or
export names are refused. `export.json` records revisions, checksums, class-era decisions,
selection/ignore provenance and codes consumed by `forget`. Test positives require registered,
physical IDs and refuse automatic `on_<class>_<n>` / `arka_<class>_<n>` names; semantic identity
consistency still requires human labelling. Related LVIS lists are marked **to be reviewed**.

Run from a Git checkout or set `RENODA_DATA_GIT_COMMIT` to the full 40-character revision of
the deployed source. Missing/invalid source revisions fail closed. Module checksums also
identify the exact implementation, including local changes. No server execution or training
is performed by the synthetic development tests.

### Canonical output order and fold exports

From commit a2229ea4 COCO images and annotations are written in a canonical order (owner rows by
split, code, frame id; then public rows by split, source, key) and ids are assigned in that order.
Exports made before and after that commit are therefore not byte-comparable; only their content is.

Fold exports (`owner.fold`, DETECTOR-FOLDS-01) add `test.json`. The `GroupOverlapAudit` threshold
`audit_max_pairs` is applied per group pair: the export fails when any pair of groups placed in
different splits has more than that many near-duplicate (dHash distance <= 6) frame pairs.

### Lighting extension (era6)

The append-only lighting classes are `linear_light` (index 62), `troffer_light`
(index 63) and `ceiling_light` (index 64). All prior names, prompts and IDs remain
unchanged. These are fixture categories, independent of fluorescent/LED technology,
illumination state or room use:

| Class | Visible fixture boundary |
| --- | --- |
| `linear_light` | Complete elongated batten / linear housing, including visible mounts. Excludes track rails and exposed architectural LED strips. |
| `troffer_light` | Broad square/rectangular fitting with tube banks, louvres or deep reflector cells. Label its whole housing, not each tube. |
| `ceiling_light` | Substantial surface-mounted enclosed diffuse ceiling fitting / plafonnier, round or square. Excludes thin panels and directional spots. |
| `led_panel` (existing) | Broad thin flat diffuse panel, square/rectangular, recessed or surface-mounted. |

A square bathroom light may be a panel, plafonnier or recessed spotlight; shape and
location alone do not select a class. Etanj describes sealing and is only a search
alias for visually recognizable enclosed linear fixtures, not a separate category.
Each physical fixture receives one class and one tight visible box, regardless of
whether switched on. Do not infer waterproof rating or hidden lamp technology.

Era6 has its own unset `served_from` and the 65-class package refuses exports until
coordinated rollout. The preceding era5 hash/count stay intact; isolated 62-class
review services do not establish a global era5 serving timestamp. Do not fabricate
that timestamp to enable an era6 snapshot. First complete the era5 transition using
its reproducible 62-class file, verified era4 source and all-home snapshot. Then use
the 65-class file and `class-era snapshot --tag era6` with every existing code across
all roles, while all review services are saved/closed/stopped. Missing prior era5
serving evidence, source registry/snapshots, partial coverage or any review lock
aborts without label mutation. Restart/verify services before recording era6's
actual global serving timestamp.

Era6 freezes prior 40/48/58/61/62 scopes for reviewed frames and retains smaller
historical scopes even when review flags later change. New lighting positives may
be exported explicitly without turning older reviewed frames into negative evidence
for absent new categories. No public-source class mapping or model metadata is
silently expanded. No training or shared-service rollout is performed by this code.

### Tier A extension (era7, 65 -> 85)

Spec: `docs/tasks/mobile/DETECTOR-ERA7-TIER-A-SPEC.md` (section 7 amendments are binding). The 20 appended
classes (indices 65-84) are window, roller_blind, desk, office_chair, monitor, computer_case, printer,
whiteboard, filing_cabinet, nightstand, side_table, sideboard, worktop, faucet, towel_radiator, socket_switch,
vase, piano, musical_instrument and speaker. The first 65 names and prompts are byte-identical (the 65-class file
hash is still `d31849...`). Era7 has `served_from: None`: `latest_classes()` and every export refuse the 85-class
file until the coordinated snapshot and serving transition (`class-era snapshot --tag era7`, all codes, all
review services stopped, era6 served first).

**Split parents.** Era7 also narrows nine existing classes (`SPLIT_PARENTS`: decoration, table, cabinet,
chair, armchair, television, small_appliance, curtain, radiator). A reviewed frame is *rescoped* only when its
explicit `exhaustive_classes` names all 85 classes; every other reviewed frame is *stale*. On a stale frame the
parents leave the exhaustive set (they are never negatives there), accepted parent boxes become ignore regions
carrying the parent category, and the new classes count only where the explicit scope names them. The export
decision records `stale_frames` and `rescoped_frames` per home next to the pre-subtraction size buckets, and
`stats.json` gains `new_class_positives` (per new class and source, zeros included). Rescoping a frame needs the
usual two saves in the review tool (reviewed, then exhaustive false -> true), which writes the 85-name scope.

**`strict_scope`.** Export config flag (default false). When true, the export raises `StaleScopeFrames` if any
reviewed frame is stale. The final era7 retrain must set it: see `configs/final-2026-11-era7-all60.yaml`
(`configs/full.yaml` keeps it off; historical configs and `final-2026-11-all60.yaml` are unchanged). Evaluate era7
runs with `--classes-subset 65` and note that shared-65 is not like-for-like (nine parents are narrower).

**Teacher suggestions: `add-pending`.**

```sh
uv run renoda-data add-pending M01 --tag era7 --teachers dino,owl --dry-run   # counts only, no teacher run
uv run renoda-data add-pending M01 --tag era7 --teachers dino,owl
```

Needs the era7 `classes.json` and a `train` role home with labels. It holds the pipeline lock, refuses while
`.review.lock` exists (never cleans it), runs the teachers only for indices 65-84 in their own prompt groups (scratch
output, the home's `teacher-*.json` and `prelabels.json` are untouched), then re-checks the revision, writes a
byte-identical backup `backups/pre-era7-add-pending-<time>-rev<N>.json` and atomically saves `revision + 1`. New
boxes are `pending_boxes` (origin teacher, not accepted); existing boxes, `reviewed`, `exhaustive` and
`exhaustive_classes` are never touched, `finished` becomes false. It is idempotent per frame through
`applied_class_additions`. Output is counts only (no frame ids, paths or pixels). Back up every `labels.json` and
`meta.json` and keep a label-hash ledger before the first run. Fold manifest `folds-2026-11-v1` stays frozen
65-class evidence; era7 fold runs need a new manifest built after the reinspection.

Public maps: `class-map.json` and the live related classes are updated on ai-server, see
`docs/tasks/mobile/DETECTOR-ERA7-public-map-proposal.md`. Nothing here changes them.

### Wall-sconce rollout (era5)

Era5 adds `wall_sconce` as class 62. Its `served_from` is intentionally unset: the
historical 62-class exporter refuses exports until the coordinated rollout is verified.
A private M07-only `RENODA_CLASSES_CONFIG` may expose 62 classes without changing
shared review services or their source. That service's timestamp is **not** the global
rollout timestamp. The historical era4 exporter cannot export a wall-sconce positive;
unknown-class boxes become ignore regions until the era5 exporter is installed.

For the coordinated rollout, save/close review pages, stop all review services (retain
the team ACL watcher), install this package, and run the existing snapshot command
with `--tag era5` and **every existing code across all roles**. Its source is the
hash-verified era4 registry/snapshots. Missing snapshots, source mismatches, partial
coverage and any review lock abort the transition. Snapshot publication remains
atomic and no-replace; no label records, pending reviews or backups are rewritten.
Restart services with 62 classes, verify every port, then record and commit the actual
global `served_from` timestamp. Do not train/export during the unset interval.

Era5 freezes reviewed frames at their old 40/48/58/61-class scope. Older frozen
scopes remain frozen even when unreviewed; remaining frames receive 62 classes.
Editing/reviewing old frames never silently adds wall-sconce negatives. Explicit
wall-sconce positives are eligible after era5 rollout even in a frozen 61-class frame.
A separately verified exhaustive recheck is required to widen that frame's negative
scope. Export ledgers distinguish all five class counts. Public wall-sconce mappings
require review; no Open Images or LVIS mapping is guessed by this change.

The prior era4 rollout below remains historical evidence; do not rerun it with the
62- or 65-class file. Its original 61-class bytes and digest remain reproducible by slicing
`classes` and `prompts` to 61 and retaining the original JSON formatting.

### Class-era snapshots (M8-18g)

Era 3 (58 classes) remains the historical input to era 4 (61 classes). The owner
coordinates this rollout with all review pages saved and closed:

1. Stop every review service; the team ACL watcher keeps running.
2. Install the committed package (code, `classes.json`, `review.html`) with era-4
   `served_from=None`. Check that launchers/services do not set `RENODA_CLASSES_CONFIG`.
3. While every review service remains stopped, snapshot every existing record code
   across all roles, using the same full export configuration:

   ```sh
   uv run renoda-data class-era snapshot --tag era4 --config configs/full.yaml M01 M02 E01 # include every existing code
   ```

4. Restart each review service and verify that every port serves 61 classes; tokens change.
5. Record the verified era-4 service timestamp as `served_from`, commit and install it.
   Exports fail closed until that timestamp is recorded and the class-file hash matches.

`--config` reads the historical `owner.m01_all_frames_rechecked` override. Without
it the override defaults to false; no recheck is inferred. The snapshot requires the
installed file to match the committed era-4 digest, even while its timestamp is unset.

The command takes the pipeline lock, plans every home's era-3 decision before any
write, and refuses any `.review.lock` (including stale locks) or existing artifacts.
It creates mode-600 `class-era-era4.json` snapshots and `class-eras/era4-homes.json`,
returning counts only. Files publish by atomic no-replace hard links, with the registry
last. Ordinary failures roll back this transaction; interrupted orphan snapshots cause
a safe refusal and require owner inspection before retrying.

Era 4 freezes each reviewed frame at its era-3 size (40, 48 or 58 classes), plus all
frames already frozen below 58 even if currently unreviewed. Other frames receive all
61 classes. Frozen frames retain their size after editing, unreviewing or re-reviewing.
The era-3 decision uses its own timestamp, registry and hash-verified snapshots; it
never re-reads old label backups or depends on the era-4 timestamp. A home without
labels receives an empty frozen map only after its era-3 decision passes. A home
outside the era-4 registry must have `created_at` at or after era-4 `served_from`.
Snapshot IDs may include frames in `dropped.json`; invalid IDs, frozen sizes and hashes
fail closed. Source era-3 registry hashes are recorded for provenance. Training and
held-out exports share these rules and ledger counts for 40/48/58/61-class frames.

The class-era prefix chain uses compact JSON (`separators=(',', ':')`) of `classes`
then `prompts`, sliced to the prior era's count: 48 for era 3 and 58 for era 4. IDs and
prompts in both historical prefixes remain unchanged. No pending reviews, human
labels or per-frame exhaustiveness flags are changed.

Teacher prompts remain in groups of six. The longest group has a conservative BERT
WordPiece upper bound of 206 tokens including special tokens (ASCII characters bound
WordPiece pieces), below DINO's 256-token limit; no model/tokenizer download is required.
New prompts have unambiguous canonical matches against all prompts and class names.
Related LVIS mappings remain marked for human review; no speculative mapping or public
class-map change is included for freezer, heater or coat_rack.

## Private root and file safety

The default root is `~/renoda-veri`. The mount must have a `CRYPT-LUKS…` dm uuid and the fixed
dm name `renoda-veri`; missing/locked/wrong devices and unsafe paths exit with code 3.
There is no CLI encryption bypass. Test roots may use `RENODA_PRIVATE_ROOT` and
`RENODA_TEST_UNENCRYPTED_ROOT=1`, but only under the OS temporary base and outside the account's
real home. The temporary base comes from `/tmp` on Linux or `CS_DARWIN_USER_TEMP_DIR` on macOS,
and the real home comes from `pwd.getpwuid`; TMPDIR/HOME cannot widen the bypass.
`RENODA_CRYPT_NAME` is read only in this test mode.

Private commands redirect temporary files and caches into the root, disable core dumps and,
on Linux, call `prctl(PR_SET_DUMPABLE, 0)`. Paths reject symlinks and other mounted devices.
Private files are created exclusively with no-follow semantics and mode 600; JSON and image
writes use a temporary file and atomic replacement. Directories use mode 700.

Extraction scratch files live in `.tmp/extract-<CODE>/` and are cleared at extraction start,
on failure/interrupt, on successful completion and by forget. All filtered candidates from
all clips participate in one global time-stratified selection; non-keyframes are deleted.
Frame ids derive from video index and milliseconds. Drop tombstones carry the video SHA256
and timestamp, and re-extraction skips candidates within one sampling stride of those times.
Extraction refuses once labels exist. Any labels, prelabels or teacher predictions freeze a
home's role, and review seeds teacher boxes only for training homes.

## Review

Review binds only to `127.0.0.1`. Open the URL printed by the review command:

```text
http://127.0.0.1:8765/?t=<token>
```

The token is printed only for review. Bootstrap sets an `HttpOnly; SameSite=Strict` cookie
and redirects to `/` so the token leaves the address bar. The page, state API and frame reads
require the cookie. The server accepts exact `127.0.0.1:<port>` and `localhost:<port>` Host
headers, rejects cross-site fetch metadata and retains Origin checks, POST tokens, CSP,
`Cache-Control: no-store`, `Cross-Origin-Resource-Policy: same-origin` and muted request logs.

The sole inventory remains `labels.objects`. The server computes origin and provenance,
resets exhaustive flags on edits and freezes `exhaustive_classes` when enabled. Box-id history
prevents deleted teacher ids being reintroduced as owner boxes. Drop immediately deletes the
frame and prunes the manifest, labels, prelabels, teacher files, history and all label backups.

Each review holds `homes/<CODE>/.review.lock` with its PID. Ctrl-C, SIGHUP and SIGTERM run
cleanup and exit successfully. Dead-PID locks and tokens are removed under the pipeline lock;
live, malformed or inaccessible PIDs fail closed with `ReviewLocked`.

## Status and forgetting

`status` is read-only and does not acquire the pipeline lock. It reports counts by home/role,
G3 thresholds and origin shares, with no consent references, frame paths or pixels. Instances
and homes are grouped by site pseudonym so repeat visits do not inflate G3. Other mutations
use a nonblocking exclusive pipeline lock and report `PipelineBusy` if it is occupied.

Forget refuses a live review, taints matching runs, durably records a tombstone and deletes
the extraction scratch, entire home and any matching export/eval folders. It refuses
`UnreadableExport` before deletion if an export/eval directory lacks readable `export.json`
with a valid `codes` field. After a tombstone has been written, retries skip the ledger and
tombstone steps and finish deletions; completed forget operations can be repeated.
Counts and tainted run ids are the only forget output.

Deployment and private execution on ai-server belong to the orchestrator. Development makes
no remote connection, creates no commit and changes no files outside this package.

## Local verification after review fixes (2026-10-12)

All commands ran offline on the Mac with Python 3.12:

| Check | Result |
| --- | --- |
| `uv sync --frozen` | Passed; 37 packages checked |
| `uv run pytest -q` | 45 passed, 3 skipped, 7 subtests passed |
| `uv run ruff check` | All checks passed |

The three skipped tests require ffmpeg: the two video integration tests and the lavfi
extraction/prelabelling command test with socket creation blocked. ffmpeg is not installed
on this Mac. Training prelabelling with fake teachers and blocked sockets, disguised-playlist
rejection, synthetic decoder/image writing and timestamp/drop exclusion tests did run.
Linux-specific dumpable control is mocked here; the orchestrator verifies it on ai-server.

There are no implementation deviations from the review-fixes document. For compatibility
with this CPython build's incomplete `confstr_names` mapping, macOS uses the SDK-defined
numeric constant 65537 for the same `CS_DARWIN_USER_TEMP_DIR` query. No remote hosts or real
photos were used, no commit was made and all source/document changes stay in this package.
