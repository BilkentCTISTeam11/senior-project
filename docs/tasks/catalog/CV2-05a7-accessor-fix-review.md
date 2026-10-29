# CV2-05a7 accessor-order fix: independent code and security review

Reviewer: independent (did not write the change). Date: 2026-10-27.
Scope: uncommitted `tools/catalog-cv2/fit-explicit-scale.mjs` (`canonicalSnapshot`), `test_explicit_scale.mjs`,
`cv2-05a7-tools.sha256`, and the "tv-40-stand accessor-order fix" section of `CV2-05a7-validation.md`.
A's `fit-nominal.mjs` (read only, `/Users/ulasctmac/projects/keyif-mobile-m8/tools/catalog-assets`) is untouched and
still hashes to `4fe5df0f...`.

## Verdict: ACCEPT WITH FIXES

The canonical comparison is a sound content-preservation proof. I found no way to make it accept a real content change.
The two required fixes are a wrong receipt claim (F1) and missing regression tests for properties that are only
protected by the existing strictness (F2). Neither blocks the tv-40-stand re-run on soundness grounds. F1 should be fixed
or the doc claim corrected before the re-pack, because the tool file hash changes again if the code is touched.

## What I ran

- `KEYIF_A_TOOLS=... KEYIF_TV_GLB=.../tvdiag/tv-40-stand.glb node --test tools/catalog-cv2/test_explicit_scale.mjs`: 11/11 pass
  (real tv: staged, 906 x 298 x 554 mm, delta 0/0/0).
- `python3 -I -B -m unittest discover` in `tools/catalog-cv2`: 83/83 OK.
- `npx eslint tools/catalog-cv2`: clean.
- Own adversarial harness (scratchpad `rev/adv.mjs`) on the real 2-primitive tv GLB: mutate the raw JSON, compare
  `canonicalSnapshot(contentSnapshot(...))` with the baseline using `isDeepStrictEqual`. Results:

| Mutation | Accepted? |
|---|---|
| none / full reversal of accessor order with consistent re-pointing | yes (correct) |
| explicit `mode: 4` (the glTF default) | yes (correct, A normalises it) |
| swap `indices` between primitives | no |
| swap `POSITION` between primitives | no |
| swap `POSITION`/`NORMAL` inside one primitive | no |
| reverse primitive order inside the mesh | no |
| swap `material` between primitives | no |
| `mode` 4 -> 5 | no |
| flip accessor `normalized` | no |
| drop an accessor | no |
| add a morph target | no |
| remove `indices` | no |
| point prim1 `TEXCOORD_0` at prim0's accessor | no |
| add mesh `weights` | no |
| rebind node mesh | no |

## Soundness analysis

Accessors are referenced from exactly one kind of place in the supported subset: mesh primitive `attributes`, morph
`targets` and `indices`. `fit.supported()` runs on both source and output and rejects skins, animations, sparse
accessors and all extensions, so no other accessor consumer can exist (animation samplers, skin inverse bind
matrices, KHR_draco, etc. are all out). `canonicalSnapshot` rewrites all three reference kinds. Images and textures
go through bufferViews that are hashed by `image_sha256` in A's snapshot, with strict, positional comparison.

Why each requested property holds:

- Geometry data, normalized flag, min/max, type, count, componentType, extras: all are in the accessor row (A's snapshot
  keeps every accessor property except `bufferView`/`byteOffset`, and adds `data_sha256` over the de-strided element bytes).
  The row is the primitive's reference, so any change shows up in the primitive.
- Attribute semantics and primitive to accessor binding: the key stays, the value becomes the full row. A swap changes
  the row under that key (verified above).
- Primitive to material, mode, targets, mesh order, primitive order, node transforms, scenes, materials, textures,
  samplers, images: untouched by the canonicalisation and compared strictly, positionally.
- Unused accessor dropped or added: the sorted row multiset has a different size, so it fails (tested live and by the
  new unit test). A drop paired with an add of different content differs in the multiset too.
- Multiset collision: swapping two accessors with an identical full row across semantics is accepted, but that is
  not a content change (identical bytes and metadata in the same slots). Different rows cannot collide.
- byteStride: not compared directly (A deletes `bufferViews`), but `data_sha256` is computed after de-striding, so
  stride affects acceptance exactly when it changes element bytes. This is the same as before the fix.
- Row key ordering: rows are built from sorted entries, so they are deterministic. A nested object key-order
  difference (extras) would only cause a false rejection, never a false acceptance.

Residual information loss, all harmless: the canonical form does not distinguish "two primitives share one accessor"
from "two primitives use two accessors with identical content, one of them previously unused". The first would shrink
the multiset by one, so it only matters if an unused identical duplicate existed in the source. It is a storage
detail, not content. Pre-existing and unchanged by this fix: A's snapshot drops `bufferView.target` and `byteLength`,
and it ignores accessor padding bytes.

## Findings

### F1 (medium, receipt correctness): source and output content hashes are NOT equal on real input

`tools/catalog-cv2/fit-explicit-scale.mjs:170-171` (and the doc claim in `CV2-05a7-validation.md`, "equal when content
is preserved").

Failure scenario: I ran `transform()` on the real tv-40-stand. The result is `status: staged` but
`source_content_sha256 = 5da4a074...648b` and `output_content_sha256 = 32a7bdef...3af8`. They differ. The cause is key
order: the snapshot is hashed with `JSON.stringify`, `isDeepStrictEqual` ignores key order, and the SAM source JSON
orders keys differently from the gltf-transform output (for example `accessors` sits after `asset` in the output and
elsewhere in the source). A plain writer round trip of the same file reproduces it. The pre-fix code behaves the same
way on this file (`JSON.stringify(contentSnapshot(raw)) !== JSON.stringify(contentSnapshot(output))`), so this is not a
regression, but the new text in the doc and the synthetic test (which only passes because gltf-transform wrote both
sides) hide it. Nothing consumes these fields today (checked: `run-cv2-05a7.py`, `build-cv2-05a7-supplement.py`,
`stage-cv2-05a7c.py`, `smoke-cv2-05a7c.py`, `packages/catalog-manifest/src/a09-*.ts`, and the m8 tools; only
`fit-nominal.mjs`, `fit-explicit-scale.mjs` and their tests mention them), so no verifier breaks. A later auditor who
compares the two receipt hashes would see a false mismatch.

Fix: hash a key-sorted serialisation, for example a small recursive `stable()` that sorts object keys, applied to the
canonical snapshot before `sha256` in both fields. Verified in the harness that sorting keys makes the real tv source
and output canonical strings identical. Add the real-tv assertion
`source_content_sha256 === output_content_sha256` to the `KEYIF_TV_GLB` test. Alternatively drop the "equal" wording
from the doc. If the code changes, `fit-explicit-scale.mjs` and the list digest must be recomputed again.

### F2 (low, tests): the strict properties are not pinned by a regression test

`tools/catalog-cv2/test_explicit_scale.mjs:101-141`.

The rejection tests cover texcoord swap, extra accessor, min, max and mutated data. They do not cover primitive order,
material swap, mode change, `normalized` flip, morph target, `indices` removal, or a cross-semantic swap
(POSITION/NORMAL). All of these reject today (verified by hand above), but nothing stops a future edit of
`canonicalSnapshot` (for example sorting primitives "for convenience") from silently accepting them. Fix: add the
cases from my harness table to `accessor-order tolerance still fails on real content changes`, using the existing
`writing(edit)` helper, plus a unit case in `canonicalSnapshot` that reversing the primitive list is not equal.

### F3 (low, robustness): `row()` trusts the index type

`fit-explicit-scale.mjs:53` (`rows[index] ?? index`).

Failure scenario: a malformed value such as `attributes.POSITION = "length"` resolves to `rows.length` (a number), and
`"0"` resolves to row 0, so a string index is treated as the integer. This cannot be exploited to hide a change,
because `fit.geometry()`/the worker reader reject invalid indices on both sides and the output side is produced by our own
writer, and the effect is at most a false accept of two equally malformed files. Fix: use
`Number.isInteger(index) && index >= 0 && index < rows.length ? rows[index] : { unresolved: index }`
(or throw), so an invalid reference is never canonicalised into valid content.

### F4 (nit, doc/hygiene)

- `CV2-05a7-validation.md` line ~372 (earlier section) still records `1e6d39f7...076c09` as "Updated tools list"; the new
  section supersedes it and line 629 is annotated, but 372 is not. Add a one-line "superseded" note. The historical
  review `CV2-05a7c-review.md:38` also quotes the old digest; leave as history.
- The new test imports `console` from `node:console` and logs a line on every run; fine for eslint, but a
  `t.diagnostic()` would keep CI output clean.
- The doc says "the earlier 05a7c server staging used the old list and must be re-packed". Agreed; I confirm the
  pins in `stage-cv2-05a7c.py`/`pack-cv2-05a7c.py` are per-file and the list digest is passed on the command line, so
  there is no other hard-coded copy of the old digest in code (grep over the repo found only docs).

## Tools-list row and digest (recomputed)

- `shasum -a 256 tools/catalog-cv2/fit-explicit-scale.mjs` = `47452c24a01561f68fde1a9515b53d867fb7b4be15b35b379021873ac7dd7e3c`:
  matches the list row.
- `shasum -a 256 tools/catalog-cv2/cv2-05a7-tools.sha256` = `c22a042983be4ac8d44e074df899c27e471f7b62ba7df73f8e24a6ef30fb12d9`:
  matches the four `TL=` edits in the doc. `git show HEAD:` of the old list gives `1e6d39f7...076c09`, as the doc says.
- Every row of the list verified against the actual file bytes (this worktree for the cv2 files, the m8 checkout for
  A's files): all 13 file rows OK, including `fit-nominal.mjs` `4fe5df0f...`. Only the one row changed versus HEAD.
- Note that any change made for F1/F3 changes the `fit-explicit-scale.mjs` hash, the list digest and all `TL=`
  occurrences again, so do those fixes before the re-pack.

## Consumers of the receipt hashes

None compare them against anything. `run-cv2-05a7.py` pins A's tool hash and the A receipt lineage (`tool_sha256`),
not the content hashes. `build-cv2-05a7-supplement.py` and the B adapter in `packages/catalog-manifest/src/` do not read
`preservation`. A's own receipts (a02) keep the old-style hash; nothing cross-compares a02 `source_content_sha256` with
the cv2-05a7 value, and they would not match anyway (canonical form differs). Only the test file asserts source ==
output, and only on writer-produced input (see F1).

## Positive notes

- Putting the row (including the data hash) in place of the index is a neat way to get order independence without
  weakening any field, and keeping the accessor list as a sorted multiset closes the unused-accessor hole that a
  naive "resolve references only" approach would leave.
- The synthetic test builds a genuinely permuted writer (`rewriteJson` keeps the binary chunk untouched), which is a
  good way to reproduce the real bug.
- Scope is minimal: A's pinned tool is untouched, the error code is unchanged and the doc records the re-pack requirement.

## Next steps

1. Fix F1 (stable key-sorted hash and a real-tv equality assertion), F2 (extra rejection cases), optionally F3.
2. Recompute `fit-explicit-scale.mjs` hash, the list digest and the `TL=` literals; rerun node and python suites and eslint.
3. Re-pack and re-stage with the new pin as the doc already says.
