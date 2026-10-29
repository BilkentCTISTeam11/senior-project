# A-08b — Complete the three omitted pilot records without repeating the cohort

Status: DONE for the bounded implementation and actual supplemental evidence run,2026-10-26.
Code4cfd8aa, independent R1 re-review GO. See `A-08b-pilot-completion-results.md` for actual
2preserved/2mobile/2placement-pass/1opening-quarantine evidence; no import acceptance.
Implementation base `83ceab9`; current HEAD5018e2a adds only diagnostic/recovery docs. Worktree `keyif-mobile-m8`,
branch `feature/mobile-m8`. Implementation owner: right-upper Codex pane78 (verify live first).
Root owns task/approval records, source selection, server execution and visual decisions.

## Problem and bounded goal

A08a proves effective numeric266 = A04contracts263 plus three original A03 pilots. Those pilots
were omitted when the main A03 cohort became A04 input. Two are ordinary products and one is an
opening. Preserve this distinction; do not call these the three owner-rejected SAM items.

| ID | Current intent | Expected supplemental A04 result |
|---|---|---|
| abo-B00BBDF500 | console, FLOOR | staged, preserve_bytes (residual below1e-4m) |
| washer-front-white | generated nominal washer, FLOOR | staged, preserve_bytes |
| fixture-door-flat-oak-900x2100 | procedural opening | quarantined, no staged GLB |

Root re-viewed the original3model pilot sheet on2026-10-25. Ordinary products' +Z fronts and
full assemblies are visible. This grants appearance/front/placement contract evidence only, not
complete source provenance, B nominal-scale approval or import acceptance. Use the latest fixed
door A01/receipt (fix3) and its matching render, not the superseded original door bytes.

Ordinary current source references:

- Console: `~/catalog-assets/a01-20261023/curated-inspection-results-v1/run-01/abo-B00BBDF500/primary.glb`,
  SHA256 `d4091dfd0d188d8bc6626b52775eff4b0be437295a31d91c5567e31b8229ee6e`.
- Washer: `~/catalog-assets/a01-20261023/sam17-results-e1/run-01/washer-front-white/primary.glb`,
  SHA256 `96981a1146a6e503dfd4a4e152521a608f7ebe785bd7492ef55ae77beb9ad9cd`.
- Their exact-hash A03 receipts are under `a03-20261023/render-pilot-v1/<id>/receipt.json`.

## Deliverable and file ownership

Prefer reuse of existing reviewed tools. Do not modify frozen A01/A03/A04/A06 scripts or applications.
You may add only:

- `tools/catalog-assets/build-a08b-pilot-contracts.py`: read-only builder producing a fresh pending
  contract JSONL for exactly the three IDs, compatible with existing A04 `--cohort` contract schema.
- `tools/catalog-assets/run-a08b-final-a01.py`: bounded supplemental A01 wrapper for the two staged
  outputs only; reuse existing `prepare.mjs`. Importing either script has no side effects.
- focused `test_a08b_completion.py` (synthetic temp metadata/files and subprocess command capture;
  no real execution/network), a bounded README section, and a separate verification report.

You are not alone in the codebase. Preserve others' files and WIP; root is editing orchestration
and A08a reports. No commit/push, remote command, download, DB/R2, service operation or paid call.

## Contract preparation

The builder takes explicit public catalogue root, output file and pinned input artifact references.
Only the three IDs are allowed; duplicate/missing/extra IDs fail. Resolve every path without symlinks
outside the public trees; no arbitrary glob selecting a newest file. Source/A01 receipt/render
must agree by source ID, primary SHA, actual bytes and dimensions. Use explicit source references
above and the explicit latest fix3 door receipt. Missing input fails before output creation.

Retain all A04 evidence requirements, expected source generator from raw GLB JSON, exact bounds,
named dimensions, cited receipt hashes and `editor_bbox_bottom_center`. Ordinary root_approval
starts pending, evidence approved flags stay as required by the existing wrapper's activation step.
Only root may turn pending into approved after inspection; never invent a new reviewer or approval.
The opening has binding_class opening and expected quarantine, with rationale. All import flags false.

Root will run existing `run-a04-pilot.py --cohort --run-label v5` after independent review,
with exact wrapper/tool/runtime/contract hashes. Preflight must refuse existing directories. Do not
change its accepted labels, trusted roots, invariants, epsilon or recorded normalisation policy.

## Supplemental final A01

The wrapper takes the explicit supplemental A04 run path and a fresh output root under
`~/catalog-assets/a08b-20261025/`. Fixed expected ID set is the two ordinary products; require one
opening quarantine without output GLB. Do not accept an arbitrary253-item input or overwrite A06.

- Verify summary and every observation/receipt digest, pinned tool/runtime hashes, exact IDs,
  terminal statuses/actions and current source/output hashes. Check original A01 receipt and
  contract ties as A06 does. Preserve original source and supplementary A04 bytes.
- Build explicit A01 rows carrying original metadata plus A04 receipt/digest/action lineage.
- Use pinned existing worker image, read-only source/tools/input mounts and a dedicated new output
  mount, network none, read-only root,2CPU/3GiB/128PIDs,256MiB tmpfs, max2concurrent, child180s
  and bounded overall timeout (20min sufficient for2items). No credentials or private mount.
- Existing prepare repair mode preserves the compliant primary, creates new mobile when possible,
  validates mobile independently and leaves null+warning on derivative failure. Verify both
  primaries equal their supplemental A04 inputs. A non-preserved primary is a failed expectation.
- Require exclusive new dirs/files, reject symlink/ancestor overlap and unsafe paths; validate all
  inputs before creating outputs. Nonzero on command timeout/failure, missing/extra rows, bad hashes,
  unexpected statuses or changed originals. Publish summary only after postflight checks.
- Summary must retain `import_ready:0`, nullable mobile warnings, original/output hash evidence,
  explicit actual counts and failure reason. Interrupted directories are never resumable success.

Do not rerender byte-identical primaries: root can reuse verified exact-hash pilot receipts. If an
unexpected primary changes, stop and require fresh render evidence before further use. Run existing
cohort editor-math check for supplemental outputs where supported; report any tool limitation.

## Acceptance and next boundary

Unit cases: exact set enforcement, fixed door supersession, source/receipt/hash mismatch, pending
approval only, excluded opening no output, immutable dirs and symlink/overlap rejection, mounted RO
sources/resources, timeout/failure/non-preserved primary, nullable-mobile summary and unchanged inputs.
Run focused tests plus relevant existing A04/A01 wrapper tests and `git diff --check`; record commands.
No current253-item rerun, final manifest promotion, B selection change, rescaling or glass/brand repair.
Return the reviewed execution package to root; actual server execution requires root verification.

## Architect closure and concrete input pins — 2026-10-25

Independent Software Architect: GO for this bounded implementation. Binding clarifications:

1. No discovery of "latest" door inputs. Use the literal paths/pins below. Root read-only snapshot:
   `/private/tmp/keyif-a07-takeover/pilot-completion-inputs.json`, SHA256
   `82b2d8658074427e8b3c22aee58c36cda1502cde75611cede818cf90a476ee9c`.
   It contains full metadata and render records for implementation reference; actual server bytes
   must be independently validated at execution.
2. Final-wrapper preflight requires the exact three-ID A04 partition: the two named ordinary
   products staged/preserve_bytes; the named door quarantined for UNRESOLVED_OR_EXCLUDED_BINDING,
   output:null and no staged.glb. Bind summary, observations and approved contracts by explicit
   expected hashes. Counts alone are insufficient.
3. Postflight requires exactly two unique terminal results equal to their individual disk receipts,
   expected input lineage and pinned runtime, actual primary/mobile bytes and hashes. Each recipe
   must be preserve and primary hash must equal supplemental A04 input. Null mobile needs its warning.
   Failure summaries are explicitly unsuccessful; they never look complete because count2 appears.

All paths in the following table are literal absolute server paths under `/home/ulas/catalog-assets/`.
The ordinary primary paths/SHA values are already pinned above.

| ID | A01 receipt relative path | Receipt SHA256 |
|---|---|---|
| abo-B00BBDF500 | a01-20261023/curated-inspection-results-v1/run-01/abo-B00BBDF500/receipt.json | ab97da3ea25775236613fceb7a87855c14a0ae8fd0da1ac9728a9d508ad90a18 |
| washer-front-white | a01-20261023/sam17-results-e1/run-01/washer-front-white/receipt.json | f8c095a1053f569d8022c7dcc928cd6fe40a2a330b09b4f7e2d74488b3f3e302 |
| fixture-door-flat-oak-900x2100 | a01-20261023/fix3-results-v1/run-01/fixture-door-flat-oak-900x2100/receipt.json | 15470f0a8c1917b25fce54f9cba7fa924b92927fd40880994ebef20ae1af50b2 |

Door primary: `/home/ulas/catalog-assets/a01-20261023/fix3-results-v1/run-01/fixture-door-flat-oak-900x2100/primary.glb`,
SHA256 `c39a6eccb64193f0dbc3ec3cdecbf731f74ea15fafe391f6fad985b75f215ac6`.

| ID | Render receipt relative path | Receipt SHA256 |
|---|---|---|
| abo-B00BBDF500 | a03-20261023/render-pilot-v1/abo-B00BBDF500/receipt.json | cf25822683c2e79359c9a8ffeee1b790461f6bc0583544a6279a1c45f6fd22e0 |
| washer-front-white | a03-20261023/render-pilot-v1/washer-front-white/receipt.json | ad404d9e117881132710892629905a9f42c84b537dd3a9f3efe9973a5d6f12d4 |
| fixture-door-flat-oak-900x2100 | a03-20261023/render-fix3-v1/fixture-door-flat-oak-900x2100/receipt.json | cb5c1b05460ea721c01756c4cad69bc8fb7ea71996260e5a49a6c086ede03d82 |
