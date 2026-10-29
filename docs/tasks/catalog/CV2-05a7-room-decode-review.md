# CV2-05a7 room-stage meshopt decode fix: independent review

Reviewer: independent code and security reviewer (did not write the change). Date: 2026-10-27.
Scope: uncommitted changes under `tools/catalog-cv2/` (`run-cv2-05a7.py`, `render-room-cv2.py`,
`cv2-05a7-tools.sha256`, `test_render_room_cv2.py`, `test_cv2_05a7.py`, `test_review_runner.py`) and the new
"Room stage meshopt decode fix" section of `CV2-05a7-validation.md`. A's pinned tools were read only.

## Verdict: ACCEPT WITH FIXES

No blocker. The trust chain is sound and fails closed. Two small fixes are recommended before the server re-run
(F1, F2). The rest are low or nit.

## Evidence

- `python3 -I -B -m unittest discover -s tools/catalog-cv2 -p 'test_*.py'` with
  `KEYIF_A_TOOLS=/Users/ulasctmac/projects/keyif-mobile-m8/tools/catalog-assets`: 90 tests, OK (matches the doc claim).
- Recomputed with `shasum -a 256`:
  - `run-cv2-05a7.py` = `7fe811c1…4337` (list row matches)
  - `render-room-cv2.py` = `e4d49c25…d899` (list row matches)
  - A `decode-evidence.mjs` = `db7e2ca4…64c0` = list row = `DECODER_TOOL_SHA256` (`render-room-cv2.py:14`) = runner `TOOLS` pin (`run-cv2-05a7.py:30`)
  - A `render-evidence.py` = `2000ff64…4632` = list row = `EVIDENCE_SHA256`
  - `cv2-05a7-tools.sha256` = `f4e810c3453ef10c237e4c07cbb4f11c56ffbd1f2325e37ff3a06a4cb822be1a` (expected digest matches)
  - Only the two intended rows changed in the list. No remaining `TL=` literal uses the old digest. The old digests
    appear only as history ("superseded by").
- A's tools: the hashes above equal the pinned values, so they are unchanged.

## Verification of the eight points

1. Verified chain. OK. `chain()` (`render-room-cv2.py:168-171`) runs A's `verify_inputs` from the hash-checked
   `render-evidence.py` (`load_evidence` execs the exact bytes after the sha check, no second read). That covers receipt
   hash, receipt contract, source sha/path/bytes, extension chain, worker image and worker sha, triangle and bounds
   chain, decoded file name/parent/hash/bytes, retained-extension chain and output disjointness. The room renderer then
   adds the equality `tool_sha256 == DECODER_TOOL_SHA256`. The runner also re-checks the tools list before and after
   each container, so the decoder that produced the receipt is the pinned one. `verify_inputs` only reads files
   (size-capped `read_file`), `resolve(strict=True)` and compares. It writes nothing and executes nothing from the row
   or receipt. It does not widen the trust boundary. The trust root stays as in A's render stages: the receipt is
   self-attested by the pinned decoder, and the check that decoded geometry matches the source rests on the receipt's
   triangle, bounds and canonical hash (see F3).
2. Binding to the original. OK. `source_sha256`, `row['bounds']`, `verify_integrity(..., source, row)` (re-hashes the
   original) and `receipt()` still use the original primary. Only `import_document` gets `render_file`, and `document`
   and `binary` are the decoded ones, as in A. `verify_integrity` itself is unchanged. Gap: no in-Blender triangle check
   exists (F3).
3. Re-verification. OK, with a small residual. After the render, `verify_integrity` re-hashes the source, `chain()`
   re-runs the whole bridge verification, and `render_file.read_bytes() == render_bytes` is checked. Residual: the
   importer re-reads `render_file` by path after the first verify, so a swap-then-restore between verify and the post
   check would not be seen. This is the same window as A's own `render-evidence.py`, and it needs write access to a
   read-only mount, so it is not exploitable here (F5).
4. Mounts. OK. Decoded dir is a runner-declared input, confined to declared roots (`confined`), mounted `readonly`
   (`container_argv`). It sits under the writable `out` root, and the nested read-only mount overlays it. The existing
   `readonly_input_is_output` guard only rejects the writable root being inside a read-only mount, so this layout
   passes, as it already does for render-pre/final. Network none, read-only rootfs, cap-drop ALL are unchanged.
   `verify_inputs` `disjoint` is satisfied (`out/<sid>` vs `out/<sid>-decoded`, `in`, `tools`). The decoded dir is not
   re-hashed by the runner's `pins` (it only pins files), see F2.
5. `stage_receipt` binding. Holds against a wrong or absent reference (tests cover None and a wrong ref). It is a
   consistency check on a field the in-container renderer writes, so it is not an independent proof that the decoded
   file was used. See F2.
6. Uncompressed sources. Same outputs and receipt shape: no `decoder_receipt` in the row, no decode step, no extra
   receipt keys (`q.get('decoder_receipt') == None`). Two behaviour changes, both fail closed: a meshopt source with no
   bridge now fails early with `MESHOPT_REQUIRES_VERIFIED_BRIDGE` (before: importer error), and the runner now parses
   the primary's JSON chunk for the room stage (F4).
7. Tools-list rows and digest: verified above.
8. Tests: tamper coverage is good (seven bridge failures, no output dir created, no import reached). Weaknesses in F6.

## Findings

### F1 (Low, recommended) `render-room-cv2.py:169`: first `verify_inputs` call gets an un-normalised output path

`a.output.absolute()` does not resolve `..`. `disjoint()` in A compares the unresolved `out` lexically against resolved
roots. Failure scenario: an `--output` such as `.../out/../in/x` would pass the first overlap check, and `a.output.mkdir()`
would then create the directory inside the input or tools tree. The later `a.output = safe(a.output)` resolves it, and
the post-render `chain()` would then raise `INPUT_OUTPUT_OVERLAP`, but only after a render, with the directory already
created. The runner always passes a canonical path, so this is not reachable today.
Fix: resolve before the first call: `out = safe(a.output.parent) / a.output.name` (or reject `..` parts), and pass
`out` to `verify_inputs`.

### F2 (Low) `run-cv2-05a7.py:472` and `:556-566`: the runner does not independently re-check the decoded artefacts

The room stage binds only `q['decoder_receipt'] == row['decoder_receipt']`. Nothing in the runner re-reads
`decoded/receipt.json` or `evidence-only.glb` after the room container (the `pins` loop skips directories), and it does not
require `q['render_input']` / `q['decoder_comparison_sha256']` when a decoder reference is present. Failure scenario: the
decoded dir is swapped after the container exits (owner-writable host dir), or a renderer bug records a mismatched
`render_input`. The ledger would then carry a room receipt whose provenance no longer matches the files on disk.
Fix, in `stage_receipt` for room, when `row.get('decoder_receipt')`:
`need(checked_json(row['decoder_receipt'])['intermediate']['sha256'] == q['render_input']['sha256'], ...)`,
require `decoder_comparison_sha256 == checked_json(ref)['comparison']['canonical_sha256']`, and re-read the
`evidence-only.glb` against that hash. When the row has no reference, require that `render_input` and
`decoder_comparison_sha256` are absent.

### F3 (Low/Medium, pre-existing gap now more relevant) `render-room-cv2.py:188`: no evaluated triangle check

`bounds, _ = e.evaluated_geometry(bpy)` drops the triangle count. For decoded sources the only triangle assurance is the
bridge's self-reported count (`verify_inputs`, `DECODER_TRIANGLE_CHAIN`). A's `render-evidence.py` additionally checks the
count Blender actually imported (`triangle_count_evidence`). Failure scenario: a decoded GLB whose geometry differs from
the source but has the same bounds and a forged receipt count renders as the original. This is hard to produce (hash
pinned decoder, read-only dirs), so it is not a blocker.
Fix: keep `triangles` and call `e.triangle_count_evidence(document, binary, row['expected_triangle_count'], triangles,
lambda: e.evaluated_triangle_topology(bpy))`, as A does. This needs a re-pin of the list, so best done together with
F1.

### F4 (Nit) `run-cv2-05a7.py:556-557`: malformed primary raises an uncaught exception type

`struct.unpack_from` on a primary shorter than 16 bytes raises `struct.error`, which is not a `ValueError` (checked)
and is not in the `except` tuple at `:665`. The runner would exit with a traceback instead of the JSON failure line, after
`room-v1` was already created, which then needs archiving. A non-dict JSON document would raise `AttributeError` the same
way. The same code already existed for render-pre/final, so this only widens it to room. Fix: add `struct.error` and
`AttributeError` to the except tuple, or wrap the parse in `need(...)`.

### F5 (Nit) `render-room-cv2.py:285-286`: redundant third read

`chain()` already returns the freshly verified `render_bytes` and the source bytes (tuple elements 3 and 1). Compare those
with the first-read values instead of an extra `read_bytes()`. This is cleaner and, like A's flow, also compares the
original source bytes. It is not a TOCTOU hole, because `verify_integrity` and `chain()` hash-check the same files.

### F6 (Nit) tests

- `test_render_room_cv2.py:322` (`test_decoder_receipt_is_recorded_and_integrity_stays_source_bound`) asserts on
  `ast.unparse` text of `main`. It is a string-presence test and would pass if the code were dead or reordered inside a
  branch. It documents intent but proves nothing about behaviour.
- No test drives the post-render path (`DECODED_CHANGED`, post-render `chain()` tamper), so item 3 has no behavioural
  test. The harness stops at `import_document` via `Reached`.
- No test asserts `decoder_receipt` / `render_input` / `decoder_comparison_sha256` in the written receipt, or that the
  runner rejects a meshopt row whose receipt lacks them (ties to F2).
- `test_cv2_05a7.py` room mock: `room_receipt_contract` is covered for the None and wrong-ref cases only.

### F7 (Nit) doc

`CV2-05a7-validation.md:373-374`: "Renderer bytes remain `2aafc15c…`" is now historical, since the renderer is
`e4d49c25…`. The new section does state the supersession, so this is cosmetic. The line "server tools must be re-packed,
re-staged and re-pinned" is correct and necessary. The doc says the real meshopt path is still unproven on the server,
which is accurate: `render-room` has never run against a real decoded GLB in this repo's tests.

## Good

- Reuses A's `verify_inputs` instead of re-implementing the chain, and adds the decoder-tool pin on top.
- `MESHOPT_REQUIRES_VERIFIED_BRIDGE` refuses an unbridged meshopt source before any output directory is created.
- The bridge is only accepted from `--input` file mode (`DECODER_REQUIRES_INPUT_FILE`), so it cannot come from an inline `--row`.
- The tamper table is thorough, with a no-output and no-import assertion per case.
- Good scoping: A's tools, `verify_integrity` body and the uncompressed path are untouched.

## Next steps

Apply F1 (and ideally F3 and F2) together, since each edit to the renderer or runner needs a list re-pin. Then re-pack,
re-stage and re-run the room stage on the real meshopt primary.
