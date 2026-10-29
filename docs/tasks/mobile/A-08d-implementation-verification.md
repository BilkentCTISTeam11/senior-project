# A08d implementation verification — 2026-10-26

Implementation is complete for independent root review. No real input snapshot or catalogue GLB was processed, patched or rendered in this implementation task. No execution or visual acceptance is claimed. Both A08c holds remain pending root decision.

## Owned changes

- Added `tools/catalog-assets/experiment-glass-alpha.py`.
- Added synthetic-only `tools/catalog-assets/test_glass_alpha.py`.
- Appended the bounded A08d section to `tools/catalog-assets/README.md`.
- Added this separate English verification document.

The root-owned A08d spec/handoff and all other WIP were preserved. Frozen A01/A03/A04/A06/A08b tools, applications, lockfiles, assets and images were not changed. No SSH, network, Docker/server/service, paid calls, dependency installation, commit or push occurred.

The implementation follows the final binding architect closure. The earlier quota-error turn was not treated as approval.

## Exact input boundary

The CLI requires explicit `--snapshot`, `--snapshot-sha256`, `--input-root` and a fresh `--output-root`. The caller-supplied snapshot digest must equal the literal fixed digest:

`6366d6280ee7bc64a96ff26ea8bf9c5e535efdc33f83c2b1a8706d3b8ffe9b6b`.

Only the following literal sources are eligible:

| Source ID | Primary SHA256 | Bytes | BaseColor binding | Source JSON padding |
|---|---|---:|---|---:|
| abo-B07B4SC2KW | `cd276df0389715e79a8590b65268076f757164bb2e780637eb1a5d6ffdf4d9c3` | 2394784 | material0 → texture0 → image2 | 1 space |
| abo-B07B4Z9BS4 | `be9150d160f2b8505932685abe0e49c6c27f93b63a62a14f2d5e329097d99d30` | 1195636 | material0 → texture0 → image3 | 3 spaces |

Both allowed IDs must occur exactly once. Unknown, duplicate or missing IDs fail. An authenticated snapshot may also contain the original excluded clock row; that row is recorded as outside scope and never opened. A clock-only selection fails. There is no arbitrary selection/discovery/latest-file option.

Each selected source is resolved from the authenticated row's `primary.path`, beneath the declared input root. `local_path` and source-photo paths are ignored; tests deliberately point them and the clock's primary to forbidden/unavailable locations. Symlink components, traversal, control characters, overlapping input/output ancestors, existing output roots and interrupted attempts are rejected. The output parent must already exist. A narrow input root such as the A06 `run-01` directory allows a separate new public experiment tree.

Snapshot reads are capped at 1 MiB; each GLB is capped at 5 MiB. A source is initially read into one bounded byte snapshot, authenticated against the literal size/hash, and patched entirely in memory. Subsequent reads are authoritative-pin rechecks, never a new baseline. The tool's initial byte hash is also retained and rechecked; root separately reviews/stages those tool bytes.

## Exact patch and proof

The stdlib parser requires GLB v2, exact total length, aligned chunks, exactly one JSON chunk followed by one embedded BIN, bounded embedded buffer/image ranges and valid BIN padding. Unknown/repeated/reordered chunks, trailing data, external buffers/images, duplicate JSON keys, nonfinite JSON values and ambiguous token layouts fail closed.

The source must have one material, `alphaMode:MASK`, effective cutoff 0.5, baseColor alpha 1, and the exact baseColor association above. Every primitive must remain bound to material0 with TEXCOORD_0. The sole exact lexical token `"alphaMode":"MASK"` becomes `"alphaMode":"BLEND"`. The added byte consumes exactly one final JSON padding space. No parse/stringify of source JSON occurs.

The candidate is independently parsed. Its full JSON must equal a source copy with only `materials[0].alphaMode` changed. Prefix/token/suffix comparisons prove the lexical change boundary. Entire file length, GLB/JSON/BIN headers, JSON chunk length, BIN offset, and the complete BIN payload including padding are unchanged. Image bufferView offsets/lengths/hashes and mesh/accessor/node/scene/extension/texture/sampler structures are verified identical. Unrelated literal forms such as `1.2300e+02` and `-0` remain byte-identical in synthetic tests. No SDK exporter, decompressor, image codec or subprocess is used.

## Publication boundary and A08b-R1 protection

The complete two-case batch, receipts, summary and marker are validated and serialized before output creation. Every source expectation comes from the original literal pins; snapshot expectations come from the fixed snapshot digest. Later observed source bytes never replace them.

Publication order:

1. Recheck all retained expectations and exclusively create a new output root and per-ID directories.
2. Exclusively write both `staged.glb` files; reread/hash/parse the actual written bytes, including the recorded BIN/image-range proofs. Recheck original sources/snapshot/tool before terminal receipts are published.
3. Exclusively write both terminal experimental receipts and `SUMMARY.json`.
4. Prepare an exclusive temporary marker file. Reread both GLBs, both receipts and summary and verify their expected serialized hashes. Verify the temporary marker bytes as well.
5. Recheck both original sources against the original pins, plus snapshot/tool expectations, immediately before atomically hard-linking the prepared marker to exclusive `COMPLETED.json`. Remove the temporary link afterward.

The marker binds the hashes of both GLBs, both receipts and the summary. A partial directory, summary or terminal per-item receipt without that valid marker is not a completed experiment. Existing/failed attempts cannot resume. Simulated source mutation, written-byte corruption, marker corruption, link interruption and marker collision all prevent successful publication or preserve the pre-existing marker without overwriting it. Original-pin rechecks occur at preflight completion, before creation, before receipts and at the final publication boundary; no late directory scan adopts changed originals.

Receipts, summary, marker and CLI outcomes retain `experimental:true`, `numeric_pass:false`, `visual_pass:false`, `provenance_pass:false`, `import_ready:false`. Applicable A04 lineage, A01 numeric/mobile, new exact-hash A03 renders, source-photo comparison, placement, licence-change evidence and root visual decisions are explicitly pending. Completion means only completion of this byte experiment, never admission or a cleared hold.

## Actual local verification

Executed:

```sh
python3 -B -m unittest discover -s tools/catalog-assets -p test_glass_alpha.py -v
```

Result: **25 tests passed, 0 failures/errors/skips**. All asset inputs were synthetic temporary fixtures. Production literal constants were asserted without opening real inputs. Tests cover:

- One-token/path-only substitution; both padding cases; exact file/chunk/header/BIN/image preservation; unrelated numeric/metadata literal preservation.
- Fixed snapshot digest, per-ID hash/size pins, exact ID sets, excluded clock, authenticated primary.path use and forbidden alternate paths.
- Material count/mode/cutoff/alpha/texture/UV mismatches, duplicate/multiple/escaped/unexpected tokens, duplicate keys, nonfinite/trailing JSON, malformed/reordered/unknown/duplicate chunks, external data and invalid image ranges.
- Hard byte cap, symlinks, ancestor overlap, fresh/partial/completed root immutability, full-batch preflight before output creation, no import-time I/O or subprocesses.
- Late preflight mutation and retained source/snapshot/tool expectations; mutation before receipts and before marker; corrupt written GLBs/receipts/summary/marker; atomic publication failure/collision; marker/receipt/summary binding and false admission flags.

Also executed stdlib `ast.parse` for both new Python files, SHA256 hashing of delivered files, `git diff --check`, and `git diff --no-index --check /dev/null <new-file>` for each new Python file and this report. AST and whitespace checks passed. No broad application tests or real catalogue runs were performed.

## Review package hashes

| File | SHA256 |
|---|---|
| experiment-glass-alpha.py | `7a70dc6dc1f04844e28a279728a5f003f9cd6d5eb44c6ba5ec106d646e36625f` |
| test_glass_alpha.py | `7d8caa10b2586532752e1b028a408895b98280cafa218a94ceb316a225494c32` |
| README.md, including the bounded A08d appendix | `97385b0ec90553d85c5f448e7fd490341b4e9b48d516aeae7756fa5c94c84727` |

## Root-only execution example — prepared, not run

After independent package review, root can stage the exact reviewed tool and unchanged authenticated snapshot under a new public A08d tree. The parent directory must exist; `experiment-v1` must not exist. The snapshot's existing three rows can be staged byte-identically because only each eligible `primary.path` is used.

```sh
python3 -B /home/ulas/catalog-assets/a08d-20261026/tools-reviewed-v1/experiment-glass-alpha.py \
  --snapshot /home/ulas/catalog-assets/a08d-20261026/inputs.json \
  --snapshot-sha256 6366d6280ee7bc64a96ff26ea8bf9c5e535efdc33f83c2b1a8706d3b8ffe9b6b \
  --input-root /home/ulas/catalog-assets/a06-20261025/results-v1/run-01 \
  --output-root /home/ulas/catalog-assets/a08d-20261026/experiment-v1
```

The real pinned inputs and their JSON padding/semantics remain execution preflight gates, not claims made from a local real-asset trial. BLEND appearance at alpha 25/255 or 2/255 is unproven and may still be inadequate. Root owns real execution and subsequent numeric/render review; any further opacity/material recipe requires a separate decision/spec. This tool does not alter the existing prepared inventory, clock branding, B selection or source evidence approvals.
