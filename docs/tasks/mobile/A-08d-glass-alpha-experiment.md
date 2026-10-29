# A08d — Two pinned glass-alpha experiments, without changing geometry or image pixels

Status: independent architect GO, ready for right-upper implementation. Worktree `keyif-mobile-m8`, feature/mobile-m8,
implementation base4cfd8aa (HEAD3a053f3 adds only results/task docs). Right-upper pane78 implements;
root owns task decisions, real execution, numeric/render review and any future promotion.

## Problem and exact scope

A08c finds glass geometry present in two final primaries. Both use one MASK material with
effective cutoff0.5; mapped glass alpha is25/255 or2/255, so the shells are discarded. Root independently
checked raw material modes/factors and image-alpha histograms. Geometry reconstruction and a global
renderer change are unjustified. The source exporter history and actual browser display remain
unchecked; no physical-optics claim is made.

Experiment only: change **materials[0].alphaMode from MASK to BLEND** in exactly these two
root-pinned final A06 primaries. Keep alpha factors, cutoff, image bytes, materials' other properties,
UVs, nodes, mesh/accessors, compressed payloads and every extension unchanged. Do not add transmission,
increase opacity, use OPAQUE or change application shaders. Clock branding is a separate future task.

Authoritative local input snapshot:
`/private/tmp/keyif-a08c-visual-holds/inputs.json`, SHA256
`6366d6280ee7bc64a96ff26ea8bf9c5e535efdc33f83c2b1a8706d3b8ffe9b6b`.
Allowed IDs: abo-B07B4SC2KW and abo-B07B4Z9BS4. Their full exact primary hashes/bytes and server paths
are in this root-verified snapshot/A06 records. Clock must be rejected by this tool.

## Ownership and deliverable

Only add `tools/catalog-assets/experiment-glass-alpha.py`, focused `test_glass_alpha.py`, a bounded
README appendix and separate English `A-08d-implementation-verification.md`. Do not edit frozen
A01/A03/A04/A06/A08b tools, applications, lockfiles, assets, root handoff/task docs or other WIP.
You are sharing the codebase: preserve others' edits. No SSH/network, actual server/Docker run,
dependencies, paid model, image edits, commit/push. Temporary synthetic unit inputs only.

## Required tool behavior

- CLI accepts explicit input snapshot + expected snapshot digest, public input root and fresh output
  root. Exactly the two allowed IDs and literal A06 primary hashes may be selected; extra/duplicate/
  missing IDs or wrong hashes fail. No directory discovery, arbitrary URL or "latest" selection.
  The existing3-row snapshot may be read as an authenticated source, but only the exact2-ID subset is
  processed and the excluded clock is explicitly recorded as outside scope.
- Read bounded GLB bytes once (hard5MiB cap); hash those bytes against authoritative expected digest.
  Reject unsafe/symlink/overlapping input/output paths and existing/interrupted output directories.
  Validate the entire batch before output creation. No import-time I/O or subprocesses.
- Strict GLBv2: exact header/total length, aligned chunks, one JSON followed by one embedded BIN;
  reject unknown/duplicate chunks, external buffers, malformed/ambiguous JSON or trailing data.
  Preserve **the entire BIN chunk including padding byte-for-byte**. No SDK re-export/decompression.
- The pinned sources have one material. Require that material's alphaMode MASK, effective cutoff0.5,
  baseColorFactor alpha1 and the expected texture association. Reject unexpected layout/semantics.
- Prefer an exact lexical JSON-token substitution of the sole `"alphaMode":"MASK"` occurrence with
  `"alphaMode":"BLEND"`; reject unexpected formatting/token counts instead of building a general
  parser/writer. Check parsed path materials[0].alphaMode matches that token. Preserve every other
  JSON token/literal. Both pinned inputs have spare trailing JSON spaces: the first1byte, the
  second3bytes. The replacement adds1byte; consume exactly one final padding space. **Entire file
  length, GLB header, JSON chunk length, BIN offset/header and BIN payload stay byte-identical.**
  No general re-packer or length/header update is in scope.
- Independently parse output and prove the entire JSON equals a source copy with exactly that one
  property changed. Also prove lexical-diff scope and raw BIN identity, original image-buffer ranges,
  mesh/accessor/node/scene/extension identity and preserved byte budget. Retain source numbers and
  metadata literally; parse/stringify must not normalise unrelated fields.
- Recheck actual source hashes against the original expected values before publication and at the
  end. Never adopt a later observed digest as a new baseline (A08b-R1 lesson).
- New output per ID: experimental staged.glb plus a terminal receipt published only after complete
  verification. Record source/output/tool SHA, original/output JSON and BIN SHA, exact patch path/value,
  unchanged-source proof and modification description. Exclusive writes; incomplete runs cannot be
  consumed as success. Do not rewrite originals or existing attempts.
- The two-case batch needs an exclusive atomic completion marker recording hashes of both GLBs,
  both receipts and the summary, published only after final authoritative source rechecks. A partial
  directory or per-item receipt without that marker is not a completed experiment. Validate and
  serialise the entire batch before creation; fail closed on interrupted publication.
- All receipts remain `experimental:true`, `numeric_pass:false`, `visual_pass:false`,
  `provenance_pass:false`, `import_ready:false`; downstream A01/mobile, exact-hash A03, source-photo
  comparison, placement and licence-change evidence are explicitly pending. Do not reuse an old
  acceptance/render receipt for the new hash or automatically clear A08c holds.

## Root execution and acceptance boundary

After code review, root can stage the reviewed tool in a new public output tree and run this tiny
stdlib-only patch. Root then uses pinned existing A01/E3 tools for a2item numeric/render pilot in new
directories, keeping sources read-only and established bounds/resources. BLEND is an experiment;
very low alpha may still be visually inadequate. A failed visual result remains held; do not keep
raising alpha or changing the recipe without a new root decision/spec.

Any later admitted pipeline needs complete new-hash lineage through the applicable A04/A01/mobile
and render gates. This experiment does not alter the old253/255prepared inventory or B selection.

## Focused checks

Synthetic tiny GLBs test exact token/path-only patch, full JSON/BIN/image-range identity, alignment
and length padding, input hash/ID/layout mismatch, multiple tokens/materials, duplicate JSON keys,
unsupported chunks/external buffers, corrupted bytes, source mutation, symlink/ancestor overlap,
exclusive output and all acceptance flags false. Include at least one unrelated numeric/metadata
literal whose byte representation must stay identical. Run tests and `git diff --check`; record
actual commands/results and tool SHA. No broad application tests or real asset edits by worker.

## Binding architect closure — 2026-10-26

Independent Software Architect returned GO for the exact two-source experiment, after tightening
padding preservation and atomic batch publication. Additional binding details:

1. Use each authenticated snapshot row's `primary.path` under the declared public input root;
   ignore `local_path` and source-photo paths. Require the fixed snapshot digest and literal per-ID
   SHA/byte counts. Never open the excluded clock. Tests use synthetic pinned rows only.
2. Require material0 → baseColorTexture0 → image2 for abo-B07B4SC2KW, image3 for abo-B07B4Z9BS4.
   Preserve every association, embedded image range and BIN byte. Literal original SHA/bytes:
   - abo-B07B4SC2KW: cd276df0389715e79a8590b65268076f757164bb2e780637eb1a5d6ffdf4d9c3,2394784bytes;
   - abo-B07B4Z9BS4: be9150d160f2b8505932685abe0e49c6c27f93b63a62a14f2d5e329097d99d30,1195636bytes.
3. Before completion marker publication, reread written GLBs/receipts and verify their recorded
   hashes; recheck both sources against original pins. Marker publication is exclusive and atomic.

No further architectural expansion. BLEND appearance remains unproven; both holds and all admission
gates remain pending. A quota-error turn before this final verdict was not counted as approval.
