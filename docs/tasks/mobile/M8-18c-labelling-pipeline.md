# M8-18c — Multi-home labelling and dataset pipeline (ai-server)

Status: Part 1 implemented, reviewed and verified on ai-server (2026-10-12): 48/48 tests pass on Linux, ruff clean, and an end-to-end self-test passed on the encrypted root ([fixes](M8-18c-review-fixes.md)). Spec revised after the architect review.
- **Part 1** (labelling: `init` → `review`, `status`, `forget`) is implemented now.
- **Part 2** (export, public metadata, the D-FINE teacher) follows in a second Codex task.

Context:
- decisions 17 and 18 in [M8-00-plan.md](M8-00-plan.md);
- machine and privacy layout in [M8-18b-training-box.md](M8-18b-training-box.md);
- data, licence and evaluation rules in [M8-18a-results.md](M8-18a-results.md);
- the M8-01a spike tools.

## Goal
One command-line tool, `renoda-data`, turns consented home and store videos into labelled keyframes and exports
YOLOX-ready datasets. It runs on `ai-server`. Private pixels never leave `~/renoda-veri`. Only counts, label JSON and
metrics are printed.

Out of scope:
- training and the YOLOX ignore-mask loss patch (M8-18d);
- phone-side detection (M8-09);
- app code.

## Where the code lives
- A new folder `ml/detector-data/`: a Python 3.12 package with `pyproject.toml` and one `uv.lock` for the Mac and
  Linux.
  - Torch comes from `[[tool.uv.index]] name = "pytorch-cu128"`, `explicit = true`, selected with a
    `sys_platform == 'linux'` marker. The Mac uses default PyPI CPU/MPS wheels.
  - The folder is not part of the pnpm workspace. Add `ml/` to ESLint and Prettier ignores only if they would scan it.
- Base it on the spike tools. Copy from `/tmp/keyif-spike/scripts/` (code only):
  - `extract_frames.py`, `teachers.py`, `fuse_teachers.py`, `review_server.py`, `review.html`, `add_new_classes.py`;
  - the tests.
  Never read `/tmp/keyif-spike` data folders. Refactor the copies into the package and keep their privacy comments.
- **Spike tests:** they hard-code `/tmp/keyif-spike` (`test_review_ui.cjs:26`, `test_review.py:16`). Point them at
  the package and at temporary roots.
- **Keep from the spike:** `Cache-Control: no-store`, the CSP, the Host and Origin checks, the per-run token, and the
  muted `log_message`.
- **Dependencies:** spike lock versions where possible.
  - No AGPL or GPL, and nothing from Ultralytics.
  - Teacher weights are fetched only by `models fetch` into `~/renoda/models` (not private).
  - Every other command sets `HF_HUB_OFFLINE=1` and makes no network calls. A test monkeypatches `socket` to prove it.
- Codex works on the Mac only, with synthetic tests. The orchestrator deploys to `ai-server` with rsync. Codex never
  connects to `ai-server`.

## Privacy guards (all need tests)
1. **Encrypted root.** The default root is `~/renoda-veri`; tests may override it with `RENODA_PRIVATE_ROOT`.
   - Resolve `dev = os.stat(root).st_dev`.
   - Read `/sys/dev/block/{major(dev)}:{minor(dev)}/dm/uuid` and `.../dm/name`.
   - Pass only if the uuid starts with `CRYPT-LUKS` and the name equals `RENODA_CRYPT_NAME` (default `renoda-veri`;
     on ai-server the uuid is `CRYPT-LUKS2-…-renoda-veri`).
   - Refuse with exit 3 otherwise, including when the container is locked and the path is a plain directory on the
     root disk.
   - No `findmnt` and no subprocess. The sysfs base path is injectable for tests.
   - There is no CLI override. Tests set `RENODA_TEST_UNENCRYPTED_ROOT=1`, which is accepted only when the root
     resolves under `tempfile.gettempdir()` and not under `$HOME`.
2. **Path containment.** Every private read or write resolves under the root after `resolve()`; symlinks are
   rejected.
3. **No plaintext spill.** At startup of every private command:
   - set `TMPDIR=<root>/.tmp`;
   - set `RLIMIT_CORE=0`;
   - keep OpenCV, PyAV and HF caches off `/tmp`.
4. **No pixels in output.** stdout and logs carry only counts, ids, scalar metadata and paths. No base64, and no
   thumbnails outside the root. `status` and `forget` never print `consent_ref`.
5. **Review server.** It binds `127.0.0.1` only and is reached with `ssh -L 8765:127.0.0.1:8765 ulas@ai-server`.
   It takes a lock file per code (`homes/<CODE>/.review.lock`), and `forget` refuses while the lock exists.
6. **Drop frame (person or private item).** A reviewer shortcut deletes the frame file at once and removes the
   frame from the keyframe manifest and from the labels. The spike's fixed allowlist (`review_server.py:27`) and
   validation (`review_server.py:53`) must update in place. A tombstone row (frame id, reason) stays. Dropped ids
   are never re-created.

## Data layout (under the private root)
```
inbox/                          # owner copies new videos here first (never outside the root)
homes/<CODE>/meta.json          # code, site_id, kind, role, consent, created_at, video sha256 list
homes/<CODE>/videos/*.mov
homes/<CODE>/frames/*.jpg        # selected keyframes only
homes/<CODE>/prelabels.json      # teacher boxes (training homes only)
homes/<CODE>/labels.json         # reviewed boxes and frames, revisioned (spike format + fields below)
homes/<CODE>/backups/
exports/<name>/                  # training datasets (Part 2)
eval/<name>/                     # test datasets (Part 2)
ledger/forgotten.jsonl           # tombstones: code, site_id, video sha256 list, date, counts; no content
ledger/runs.jsonl                # training runs: run_id, export, export_sha, codes per split, tainted
.tmp/
```

### Codes and roles
- Codes are `E\d{2,3}` for homes and `M\d{2,3}` for stores.
- `meta.json` requires a `site_id`: a pseudonym for the physical place, never an address. A place filmed twice keeps
  the same `site_id`.
- **Role rules:**
  - a store must be `train`;
  - `test` and `calibration` require `test` in the consent uses;
  - `train` requires `train`.
- The role is immutable once any label exists.
- `init` and `ingest` refuse the `test` or `calibration` role for any `site_id` or video hash that appears in the
  tombstones or in a run of `ledger/runs.jsonl`.

### Labels
Keep the spike field names (`box`, not `bbox`):
- boxes: `id`, `instance_id`, `class`, `box`, `ignore`, `accepted`;
- `teachers` and `teacher_revisions` for fused boxes, as in `fuse_teachers.py:37`.

**`origin`** is one of `teacher`, `teacher-corrected`, `owner`. **The server computes `origin` and `provenance`** by
comparing each POST with the stored revision:
- a new box id → `owner`;
- an existing teacher box whose `box` or `class` changed → `teacher-corrected`;
- origin never moves back toward `owner`.

A POST that changes `origin` or `provenance` is rejected with 400. Provenance entries are
`{at, from_origin, action, prev_box, prev_class}`.

**Frames:**
- `reviewed` (as in the spike);
- `exhaustive: bool`, which requires `reviewed` and resets when the frame is edited, like `changed()` in
  `review.html`;
- `exhaustive_classes`: the class list frozen when the toggle is set, so classes added later are not treated as
  negatives;
- `ignore_regions: [box]`.

**Inventory:** keep one copy, the spike's `labels.objects`. There is no separate `inventory.json`.

## Part 1 commands (implement now)
| Command | Does |
|---|---|
| `init <CODE> --site <id> --kind home\|store --role train\|test\|calibration --consent-uses train,test --consent-date YYYY-MM-DD [--consent-ref-file <root>/inbox/<name>.txt]` (no file → hidden prompt; review fix 15) | Creates `meta.json` and enforces the role rules. |
| `ingest <CODE> <files…>` | Sources must already be inside `<root>/inbox/`; refuses anything outside the root. Moves the files into `videos/`, records sha256, and refuses a hash already used by another code or by a tombstone. |
| `extract <CODE> [--keyframes 60]` | Time-stratified keyframes as in the spike (default 60, `extract_frames.py:85`), with sharpness (variance of Laplacian) and near-duplicate (dHash) filters, rotation and the HDR note. Frames that are not keyframes are deleted after selection. Refuses once labels exist. |
| `models fetch` | Downloads teacher weights to `~/renoda/models` and records revisions. It is the only networked command in Part 1. |
| `prelabel <CODE> [--teachers dino,owl,florence]` | Spike teachers and fusion. The device is CUDA → MPS → CPU; the spike was MPS-only (`teachers.py:115`). Fusion takes the teacher list as a parameter (the spike hard-codes three, `fuse_teachers.py:48`). **Refuses `test` and `calibration` homes** (decision 18 allows teachers on training frames only). |
| `review <CODE> [--port 8765]` | The spike review UI for one home. A missing `prelabels.json` means no boxes. Additions: the class list from a config file, the `exhaustive` toggle, ignore regions, the drop-frame shortcut and a progress bar. Remove the hard-coded spike texts ("24 classes", "stays on this Mac", the radiator notice). Instance-id assignment already exists. |
| `status [--json]` | Per class: physical instances (`instance_id`) and reviewed frames, by role and by home; the G3 check (≥ 20 instances, ≥ 3 homes, test and calibration excluded from training counts); teacher / corrected / owner shares. **This is the only output shared with Claude.** |
| `forget <CODE> --confirm <CODE>` | See below. |

### `forget`
1. Refuse while a review lock exists for the code.
2. Delete `homes/<CODE>/` entirely: videos, frames, prelabels, `teacher-*.json`, labels, `backups/`, the review token
   and the lock.
3. **Delete** every export or eval folder whose `export.json` lists the code. Do not edit exports.
4. Mark matching runs in `ledger/runs.jsonl` as `tainted` and print their ids.
5. Write a tombstone with the code, `site_id`, video sha256 list, date and counts.

## Part 2 (next task, specified here for the shape)
- **`public fetch-meta`:** downloads:
  - `openimages/v5/{train,validation,test}-annotations-human-imagelabels-boxable.csv`;
  - `bbox_labels_600_hierarchy.json`.
  Never the `*machine-imagelabels*` files.
- **`export <name> --config <yaml>`** (train and val) and **`export-test <name> --config <yaml>`** (test homes into
  `eval/<name>/`, never readable by a training job's config):
  - **Config:** the class list, the public selection (manifest, per-class caps, total cap 40,000, seed) and
    `exclude_origins: [...]`. The legal fallback is `[teacher, teacher-corrected]`.
  - **Splits:**
    - `train` = train homes + stores + the public train selection;
    - `val` = calibration homes + the public validation selection;
    - `test` = test homes only.
  - **Leak assertions:** no code, `site_id`, frame hash or video hash in two splits. Cross-split near-duplicates
    (dHash distance ≤ 6) are rejected.
  - **What is exported:** only `accepted` boxes from `reviewed` frames. Boxes removed by `exclude_origins` become
    ignore regions, and the frame keeps `exhaustive`.
  - **Image paths:** absolute `file_name` paths, with no copies or symlinks.
  - **`export.json`:** config sha, class-map sha, git commit, seed and codes per split.
  - **`ATTRIBUTION.csv`:** id, source, licence, author and URL for every public image used.
- **Public data:**
  - Read `~/renoda/data/public/manifest.jsonl` and images at `data/public/images/<source>/<split>/<id>.jpg`.
  - Boxes come from `data/public/meta/downloads` (OI box CSVs, LVIS JSON), with the M8-18a usable filters and
    `data/public/meta/results/class-map.json`.
- **Flickr grouping:** union-find over the Flickr photo id (OI `OriginalURL`, LVIS `flickr_url`) plus OI
  `OriginalMD5`. When a group spans source splits, drop its train members; never move images between splits.
- **`exhaustive_classes` per image:**
  - **OI:** a class is exhaustive only if every mapped LabelName has a human image-level row (Confidence 1 =
    positive, 0 = negative).
  - **LVIS:** a class is exhaustive only if, for every LVIS category mapped to it, the category is in
    `neg_category_ids`, or it has annotations and is not in `not_exhaustive_category_ids`.
  - **Homes:** the frame's frozen `exhaustive_classes`.
  - **Ignore regions:** boxes dropped by the usable filter (IsGroupOf / IsDepiction / IsInside, LVIS crowd) and
    boxes of hierarchy children or proxy labels not mapped to the class.
- **D-FINE teacher:** needs a new Objects365 → class map; not in the spike.

## Part 1 tests (Mac, synthetic only)
- Synthetic videos come from `ffmpeg -f lavfi testsrc` with drawn rectangles. No real photos in the repo.
- Required cases:
  - the encrypted-root guard: a fake sysfs with a CRYPT uuid and the wrong name, with a non-crypt uuid, and a plain
    directory under `$HOME` with the test variable set;
  - path containment and symlink rejection;
  - `TMPDIR` and `RLIMIT_CORE` set;
  - role and consent rules, the immutable role, and test refusal for a tombstoned or trained site or hash;
  - ingest refusing sources outside `inbox/` and duplicate hashes;
  - extract refusing once labels exist;
  - prelabel refusing test and calibration homes;
  - server-computed provenance, and a 400 when a POST changes `origin` or `provenance`;
  - `exhaustive` resetting on edit, and the frozen `exhaustive_classes`;
  - drop frame updating the manifest, the labels and the tombstone;
  - `forget` deleting the home and the exports that list it, tainting runs, writing the tombstone and refusing
    under a review lock;
  - `status` printing no frame paths, no `consent_ref` and no pixel data;
  - the socket monkeypatch proving no network calls outside `models fetch`.
- The review UI keeps the spike `test_review_ui.cjs` approach.

## Verification
1. In `ml/detector-data`: `uv run pytest` and `uv run ruff check`.
2. The repo's existing lint and typecheck stay unchanged.
3. The orchestrator then deploys to `ai-server` and runs, in order:
   - `status` on the empty root;
   - `init` + `ingest` + `extract` on a synthetic video placed in `~/renoda-veri/inbox/`;
   - `forget`.
   Only counts are reported back.

## Report back
Files changed, test results, and any deviation from this spec with the reason. Do not commit.
