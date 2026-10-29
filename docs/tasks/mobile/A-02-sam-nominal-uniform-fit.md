# A-02 — Fit generated SAM variants to existing nominal dimensions without distortion

Status: supplemental design for architect review, 2026-10-23. Offline public catalogue assets only.
No new paid call, target relabelling, app change, source overwrite or live import.

Architect conditional GO received; the following three clarifications are mandatory:

1. Use fresh unrounded bounds from the hashed input GLB, never rounded historical dims_m. Preserve
   the original targets and independently enforce all three output-axis errors after serialization.
2. Support one default scene only, wrapping all of its root nodes exactly once. Reject ambiguous
   multiple/shared scenes. Do not recenter: preserve origin, front direction and applicable floor
   or back attachment plane, verified after read-back.
3. Verify mesh/accessor data, image hashes and material properties survive unchanged; bounds alone
   are insufficient. Reject unsupported extensions or any reader/writer loss rather than silently
   dropping source content. Report original and output evidence separately.

Execution may be a single-candidate CLI per invocation, with the root's reviewed batch runner
enforcing one killable container per candidate (180s, 2 CPUs/2 GiB, two concurrent at most), all
source mounts read-only, network none. This retains enforceable per-file limits without modifying
the already-reviewed A-01 runner. Source limit 128 MiB; source hash/runtime pin required.

## Problem and bounded proposal

The historical finalizer uniformly scaled every SAM object to its target height (or width for a
few flat items). This unnecessarily makes another axis miss the existing 10% target tolerance:
e.g. washer-front-white is 0.621×0.611×0.85m against 0.60×0.55×0.85m. Proportions can be preserved
while bringing all three axes within tolerance. Targets are the already agreed nominal generated
variants, **not verified manufacturer SKU dimensions**; keep that distinction in provenance.

For actual named dimensions `a_i` and fixed prior nominal targets `t_i`, let
`q_min=min(a_i/t_i)`, `q_max=max(a_i/t_i)`. The uniform scale minimizing maximum relative axis
error is `s=2/(q_min+q_max)`; the resulting worst error is
`(q_max-q_min)/(q_max+q_min)`. Apply only if the exact measured result remains ≤10% on **all** axes.
Inputs already within tolerance are preserved. Non-finite/zero targets or extents fail closed.
Otherwise leave the candidate quarantined. Never swap axes, stretch axes separately, change
nominal targets or bypass the three prior visual holds merely to increase the count.

## Proposed implementation ownership

Implementation Codex %43, after A-01 R5, may own only
`tools/catalog-assets/fit-nominal.mjs`, focused tests and README/spec verification additions.
Use the same pinned worker image/module hash. Real source metadata is
`/private/tmp/keyif-a01-public-asset-metadata.json`; root constructs authoritative input paths.
Do not run remote jobs or edit apps/packages/lockfiles. Root executes reviewed bounded pilots.

Read immutable finalized SAM GLBs from public `~/seed-sam3d/out`; output in a new sibling run dir.
Only static, unskinned, unanimated models. Preserve source nodes/materials/textures/front/anchor;
apply one uniform transform about the existing origin using a parent scene node and serialize.
Record original/source/output SHA-256, original/target/final named dimensions, units, scale,
maximum relative error and transformation recipe. Read back and verify actual final bounds, finite
positions and all axes; keep any result failing read-back quarantined. Limits/path/resource/atomic
publication rules remain those of A-01. Hashes and pinned runtime are checked before execution.

These transformed GLBs become **new staged inputs** to A-01 budget repair, with full lineage.
A-01's source-preserving bounds check applies against the staged input, not against the pre-scale
source; neither lineage nor transformation is concealed. Accepted photo/render evidence must
refer to the final geometry; generate/inspect final renders before visual approval. This operation
does not itself grant numeric, provenance, visual or import-ready acceptance.

## Verification

- Pure algorithm: exact fit, asymmetric feasible range, no feasible ≤10% scale, zero/NaN/Inf,
  just-under/over tolerance, already-valid preserve, never anisotropic.
- Synthetic GLB with non-centred wall-like anchor: scaling preserves origin planes and front,
  all source hashes unchanged, metadata matches serialized output in named glTF axes.
- Reject animation/skin; interrupted/duplicate output cannot appear complete.
- Root pilot on washer-front-white plus an impossible candidate; independent review before batch.

Root data QA still owns product categories, provenance, opening dimensions and prior visual holds.
The fit cannot be described as recovering actual physical dimensions from a single photo.

## Implementation verification (2026-10-23)

Implemented the standalone one-candidate `tools/catalog-assets/fit-nominal.mjs`
and new `test_fit_nominal.mjs`; appended its contract/CLI/pinned-container usage
to the tool README. The frozen A-01 prepare/manifest files and tests were not
modified. No application, source asset, server/DB/R2, lockfile or other WIP change;
no dependency install, paid call, commit/push or real-data processing.

Local checks: `node --test tools/catalog-assets/test_fit_nominal.mjs` — 13/13
passed; `node --check tools/catalog-assets/fit-nominal.mjs` and `git diff --check`
passed. Tests cover minimax/boundary/invalid/infeasible cases, named glTF axes,
byte-preserved valid input, uniform parent and nested rotated hierarchy,
non-centred wall attachment with multiple roots, material/texture/accessor
preservation and injected losses, independent readback dimension failure,
scene ambiguity/skin/animation/extensions rejection, source/runtime hash failures,
canonical/symlink overlap, existing/partial output refusal, receipt integrity,
quarantine without GLB and one-candidate CLI execution. All geometry is synthetic.

The supported subset rejects all extensions conservatively, external assets,
sparse/padded-matrix accessors, opaque buffer-view metadata and unreachable/shared
nodes. Any serialized semantic normalization the strict comparison cannot prove
safe remains quarantined. Floor min-Y or exactly one wall min/max-Z attachment
plane must already lie at origin within 1e-4m; otherwise attachment is unresolved.
No semantic front is invented: local transforms and coordinate basis are retained.
Receipt verification is mandatory before consuming a completed staged output.

The provided Docker command pins the existing image and checks module/export
receipt. Root must impose the actual container's 180s kill deadline and max-two
concurrency; local synthetic tests do not prove pinned-runtime compatibility.
Next external step is independent code review, then root's washer-front-white
plus impossible-candidate pilot in fresh disjoint output directories. Existing
nominal targets and visual holds remain unchanged; outputs still require A-01
budget/provenance/visual gates and are never automatically import-ready.

## E1 verification — omitted glTF semantic defaults (2026-10-23)

Applied `A-02-review-fixes.md` E1 only within the A-02 snapshot comparison and
focused tests. Missing primitive.mode is canonicalized to 4; missing sampler
wrapS/wrapT to 10497, symmetrically. Explicit values are retained exactly, including
non-default and invalid/null values. Fixed placement of only these three keys
keeps equivalent content hashes consistent without mutating source/output JSON.
No other default, sampler, topology, indices, image or min/max field is ignored.

`node --test tools/catalog-assets/test_fit_nominal.mjs`: 17/17 passed (13 existing
and four E1 regressions). Real local-worker roundtrip of an embedded-texture,
Blender-like GLB omitting exactly those fields now passes uniform fit and serialized
readback, while already-valid input preserves original bytes. CLAMP/MIRROR wrap
mutations and explicit primitive mode changes fail preservation. Tests additionally
verify explicit non-default wraps survive when unchanged, null/zero/string fields
are not treated as omitted, unrelated defaults/min/max still differ, and snapshots
do not mutate raw input. Node syntax and `git diff --check` passed.

The frozen A-01 prepare/manifest files and their tests were not changed. Existing
material/accessor/image/source/anchor gates and prior holds remain unchanged.
No server/DB/app operation, real-data processing, commit or push. Independent
re-review is required before root's new versioned-directory pilot; first-pilot
quarantine receipts remain evidence and are not rewritten or promoted.
