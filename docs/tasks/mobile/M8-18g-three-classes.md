# M8-18g — Three new detector classes (58 → 61) with a fourth class era

Status: spec, 2026-10-20. Owner decision: add the round-2 list now (`M8-18e-pending-classes.md`
#11–#13) and restart the review services. Same procedure and safety model as `M8-18e-ten-classes.md`
(read it first; its "Class era 3" section is the model for era 4).

## Scope

New classes appended after `smoke_detector` (ids are positional, ids 0–57 must not change):

| key | Turkish UI name | teacher prompt (English; no commas) |
|---|---|---|
| freezer | dondurucu | chest freezer or upright freezer |
| heater | ısıtıcı | portable electric space heater |
| coat_rack | askılık | standing coat rack or clothes rack |

Labelling rules for the owner handoff: `freezer` is a standalone freezer only (a fridge-freezer is
one `refrigerator` box); `heater` is a portable electric/fan/oil-filled heater only (`radiator`,
`combi_boiler`, `water_heater` are separate); `coat_rack` is a free-standing or wall coat/clothes
rack (`wardrobe` is separate). The prompts must not normalise to the same text as any existing
prompt or class (canonical matching in `teachers.py` rejects ambiguity) — check and adjust if needed.

Touch points (same list as M8-18e, verify with grep): `classes.json` (classes + prompts),
`review.html` (**only** the Turkish `TR` name map — the page was just redeployed as M8-18f; no
other change), `configs/full.yaml` (61 classes), `configs/pilot-2026-10.yaml` stays 48
(historical), README/handoff class table, tests asserting 58, detector-train only where it claims a
committed config size (class count is read from the export).

## Class era 4 (the real work)

Today the era code is hard-wired to era 3 (`snapshot_class_era` accepts only `era3`,
`era_decision` reads only `era3-homes.json`/`class-era-era3.json`, `latest_classes` checks a
48-class prefix, `exhaustive()` returns 58 for non-frozen frames). Generalise it:

1. **`CLASS_ERAS`** gets a third entry: 61 classes, `classes_sha256` of the new file (committed now),
   `served_from` placeholder `None` (fail closed until deployment), `class_count` 61. Every entry
   records `prefix_sha256` for the first `prior_count` classes/prompts of the previous era
   (compact JSON of `classes` then `prompts`, each sliced); tests assert the previous lists are
   exact prefixes (ids stable) for both 48→58 and 58→61. `latest_classes` checks the prefix of the
   latest era against its predecessor, and keeps accepting only the latest era's hash when
   `require_served`.
2. **Era-4 snapshot** `renoda-data class-era snapshot --tag era4 --config configs/full.yaml CODES…`
   (same preconditions as era 3: offline, pipeline lock, refuse any `.review.lock`, every home
   across all roles, refuse existing artifacts, atomic no-replace publish, registry last,
   numbers-only output). For every home write `<home>/class-era-era4.json` =
   `{tag, snapshot_at, frozen: {frame_id: size}}` and the registry
   `class-eras/era4-homes.json` with each snapshot's SHA-256.
   - `size` is the class count of the frame's **era-3 decision** (40, 48 or 58), obtained by running
     the existing era-3 `era_decision` (era3 registry + its snapshot, hash-verified, never re-reading
     backups).
   - A frame is frozen iff it is reviewed at snapshot time, or its era-3 size is below 58 (frames
     frozen at 40/48 stay frozen even if currently unreviewed). All other frames are not in
     `frozen` and get 61.
   - A home with no `labels.json` gets `frozen: {}`; frame ids are validated against label frames
     plus `dropped.json`.
3. **`era_decision`** (shared by `export` and `export-test`; test homes such as E01 included) becomes
   latest-era aware:
   - latest era 4: code in the era-4 registry → hash-check its snapshot, use `frozen` (set =
     `all_classes[:size]`), every other frame = all 61. Code not in the registry → era 4 only if
     `meta.json` `created_at` ≥ era-4 `served_from`, else `EraSnapshotMissing`.
   - A snapshot frame edited/unreviewed/re-reviewed after the restart stays at its frozen size
     (deliberate, conservative, as in era 3).
   - The era-3 path stays reachable as the input of the era-4 snapshot only; era-3 logic keeps its
     own tests. No code path may return `set(all_classes)` except for non-frozen frames of the
     latest era and homes created in it.
4. **Ledger:** record era tag, registry SHA-256, rule name and counts of frames per set size
   (40/48/58/61); no label content.
5. **Unchanged:** per-frame `exhaustive` flags, no `add_pending`/`pending_classes` for era 4 (no
   forced re-review), pilot export config, human labels.
6. **Training code** already derives the class count from the export; add 61 to the parametrised
   tests (48, 58, 61).
7. **Teachers:** check the DINO group token bound (< 256) and canonical matching with the new
   prompts.

## Deployment (orchestrator, owner authorized "şimdi"; no active labellers besides the owner)

Same steps as M8-18e: owner closes his page; stop all 61 review services (team ACL watcher keeps
running); take the era-4 snapshot for every home while stopped (always with `--config
configs/full.yaml`); install the committed `classes.json`/`review.html` and code on the server;
restart every service sequentially (same ports, tokens change); record the install time as era-4
`served_from`, commit, install; verify numerically (61 services, 61 classes served, labels validate,
served state equals disk, backups intact, snapshot count = home count, export era check). Back up
code and inventory first, as before.

## Out of scope

Re-labelling or re-prelabelling for the new classes (owner: no), retraining, Core ML, UI changes
beyond the Turkish names.

## Verification

`cd ml/detector-data && UV_OFFLINE=1 uv run pytest -q` (or the working unittest/pytest commands used
for M8-18e), detector-train tests, ruff on changed files, `git diff --check`. Report counts. Do not
commit; no server access.

## Architect review fixes (2026-10-20) — binding, override the sections above

1. **Pin the era-3 decision to era 3.** `era_decision` currently reads `CLASS_ERAS[-1]` for the
   `served_from` check, the `created_in_era3` cutoff and the class-count slice, and has a literal 58.
   Split it: an era-indexed core (e.g. `era_decision(..., era_index)`) or a separate
   `era3_decision` that uses `CLASS_ERAS[1]` for `served_from`, cutoff and `class_count`, and never
   requires era 4 to be served. Homes created in era 3 stay at 58. The era-4 snapshot calls the
   era-3 decision; the public era decision for exports uses era 4.
2. **Snapshot requires the era-4 file and the deployment order changes.** The era-4 snapshot must
   require the installed `classes.json` digest to equal `CLASS_ERAS[-1]['classes_sha256']` exactly
   (not `require_served=False`'s any-era acceptance). Restrict CLI `--tag` choices to `era4`
   (era-3 creation stays a function for era-3 tests). Deployment order: stop all services → install
   package (code + `classes.json` + `review.html`, `served_from=None`) → snapshot → restart → verify
   every port serves 61 classes → commit `served_from`. Verify `RENODA_CLASSES_CONFIG` is not set by
   the launcher/services.
3. **Ledger:** replace the `(40, 48, 58)` size counts with `(40, 48, 58, 61)` and assert the counts
   sum to the number of label frames (an unexpected size fails). Update `test_export.py` accordingly.
4. **Validate the era-4 snapshot on read:** `tag == 'era4'` (file and registry); `frozen` is a dict
   with str keys and values `type(v) is int` in `{40, 48, 58}`; keys ⊆ label frames ∪ `dropped.json`
   frame ids; hash mismatch → `EraSnapshotHashMismatch`; a registry code whose snapshot file is
   missing → `EraSnapshotMissing` (not a raw `FileNotFoundError`).
5. **Plan before any write:** run the era-3 decision for every home in the planning phase. A home
   with neither an era-3 registry entry nor `created_at ≥ era-3 served_from` aborts the whole
   snapshot (`EraSnapshotMissing`, counts only). Read `labels.json` once per home and pass that read's
   frame ids both to the era-3 call (`label_frame_ids`) and to the reviewed set. `frozen: {}` for a
   home without `labels.json` only after that check.
6. **Hard-coded counts to update:** `test_class_eras.py` (`[48, 58]` assertion; fixtures that patch
   `eras[-1]['served_from']` must patch by index: era 3 for era-3 tests, era 4 for new ones),
   `test_export.py` fixtures, `test_ten_classes.py` (`== 58`, `classes[48:]` → `[48:58]`, add 61-class
   and Turkish-name tests), `test_public_meta.py` (`('full', 58, 40000)` → 61), detector-train
   `test_head.py`, `test_train.py`, `test_data.py` (parametrise 48/58/61), `README.md`,
   `detector-train/README.md`, `M8-18c-labeller-handoff.md` ("58 classes").
7. **Prefix chain:** each `CLASS_ERAS` entry carries `prior_count` (48 for era 3, 58 for era 4); era 4's
   `prefix_sha256` is the hash of the first 58 classes then first 58 prompts (compact JSON).
   `latest_classes` checks the prefix of the era whose hash matches the file digest (not always the
   latest), so a legitimate 48- or 58-class file is judged against its own era.
8. Optional (do them, they are cheap): write the era-3 registry SHA-256 into the era-4 registry and
   each era-4 snapshot as `source_registry_sha256` and into the ledger; ledger rule names
   `frozen_era3_sizes_plus_era4` / `created_in_era4`; check whether `related-classes.json` or the public
   class map should mention the new classes (report only; do not change public data); note in the
   labeller handoff that typing "heater" matches both `heater` and `water_heater`.

Verification commands that worked for M8-18e apply (server tests need `RENODA_DATA_GIT_COMMIT`
only on the server). Reply in Turkish with counts.

## Implementation and verification

Implemented locally on 2026-10-20 in `feature/mobile-m7`; no commit, push or server
operation was performed.

- Appended `freezer`, `heater`, `coat_rack` at positions 58–60 (61 total). All first
  58 class names/prompts and all non-list class settings match the prior file exactly.
  Full export configuration has 61 classes; historical pilot configuration remains
  byte-for-byte unchanged at 48. The only `review.html` change is the Turkish TR map;
  toolbar, zoom, keys and save behavior are unchanged.
- Era 3 now has an explicit decision function pinned to its own timestamp/count.
  Era 4 plans every home's historical decision before staging snapshot artifacts,
  reads labels once per home, freezes reviewed frames at 40/48/58 and retains
  sub-58 frozen frames even when unreviewed. Remaining frames receive 61. Empty
  label records are accepted only after the historical decision passes.
- Snapshot publication retains pipeline locking, all-role coverage, refusal of any
  review lock or existing artifact, mode 600, atomic no-replace links, registry-last
  publication and rollback of this transaction on ordinary failure. The CLI accepts
  only `--tag era4`; era-3 creation remains a historical Python API for tests.
- Snapshot reads check registry/file tags, digest, exact integer frozen sizes and
  frame IDs against label frames plus tombstones. Registered missing files raise
  `EraSnapshotMissing`. Latest export reads only era-4 artifacts, independent of
  historical backup/registry retention. Ledger records era/rule/registry provenance
  hashes and 40/48/58/61 aggregate counts; unexpected sizes fail closed and the
  count sum must equal every label frame, including currently unreviewed frames.
- Era-4 `served_from` remains `None`, so exports deliberately refuse before rollout.
  The installed class file must match the era-4 digest for snapshot creation. Prefix
  validation uses the era matched by the file digest, including historical files.
- Committed-code constants prepared (no Git commit made): `classes_sha256` =
  `15526bcf8b80e4ca6f6acc1842ad1851e226f20a0b45b52514705baa51e5802d`;
  first-58 compact classes/prompts `prefix_sha256` =
  `5c9fc907bcdafbaf4a872118477933229b7611fc87e7003637b58abe944676a8`.
- Offline teacher checks confirm canonical matching across the vocabulary and each
  group. The longest conservative DINO group bound is 206, below 256; no model,
  tokenizer download or inference was used. Training tests cover 48, 58 and 61.
- `related-classes.json` remains unchanged: it is a provisional related-LVIS ignore
  map, and no verified new correspondence was established. The public class map
  is not in this checkout; missing rows are treated as unmapped. Human mapping
  review would be needed before using mapped public examples for these classes;
  no public data/map was changed or accessed.
- Architect review preceded implementation. Independent code and safety/catalog
  reviews found no unresolved concrete findings. New regressions cover mixed
  40/48/58/61 scopes, later review edits, missing/modified/tag-invalid snapshots,
  strict frozen sizes, dropped IDs, no-write planning failures, one labels read,
  lock/coverage/orphan/publication failures, historical prefix selection, CLI
  restrictions, and train/test ledger parity including invalid-size refusal.

Verification results:

- PASS — detector-data: `UV_OFFLINE=1 UV_PYTHON_DOWNLOADS=never uv run pytest -q`
  — **237 passed, 13 skipped, 132 subtests passed** (19.42s).
- PASS — detector-train existing venv: `.venv/bin/python -m pytest -q`
  — **171 passed, 3 skipped, 21 warnings** (2.04s); warnings concern pinned memory
  without an available accelerator. No dependency download was performed.
- PASS — Ruff on all 11 changed Python files.
- PASS — `node ml/detector-data/tests/test_review_ui.cjs`.
- PASS — `git diff --check` and exact old-prefix/pilot/non-TR HTML comparisons.
- Independent targeted runs: code review **76 passed, 6 subtests passed**;
  safety/catalog review **28 passed**.

Deployment, live launcher/environment checks, real-home snapshot creation, service
restarts and server verification remain for the orchestrator. No private data,
server, labels or review session was accessed or modified by this implementation.

## Deployment result (2026-10-20, owner-authorized "şu an ekleyebilirsin")

- Only the owner was active (last save 14 min earlier, no teammate sessions or tunnels). Backups before
  the change: code `~/renoda-veri/.tmp/code-before-era4/`, service inventory
  `services-before-era4.txt`, per-home label hashes and backup counts `labels-before-era4.txt`.
- Order (architect fix 2): stop 61 services → install package (`classes.json` sha256 `15526bcf…`) →
  era-4 snapshot for all 61 homes (641 reviewed frames frozen at their era-3 size; registry
  `class-eras/era4-homes.json`) → restart all 61 sequentially (same ports/sessions, tokens changed).
- Era 4 `served_from` = 2026-10-20T09:17:09Z (`~/renoda-veri/.tmp/era4-served-from.txt`), committed
  in `export.py`; the era-3 placeholder test now also clears the era-4 placeholder.
- Verified numerically: 61/61 services up and serving the installed HTML, 61 classes served, served
  state equals disk, 61/61 labels validate, no backup lost. 58 labels files byte-identical; M01, M10
  and M13 each got one new revision at startup (existing drop-tombstone re-application), no content loss.
