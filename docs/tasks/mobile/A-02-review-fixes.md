# A-02 — real pilot semantic-default normalization

2026-10-23. Initial independent Code Reviewer GO applied to the bounded two-item pilot. The
pilot preserved both input hashes and correctly quarantined the impossible pedestal fan while
retaining its prior hold. Washer-front-white was conservatively quarantined by content comparison.

Read-only diagnostic against the exact pinned runtime found exactly three JSON differences:

- `meshes[0].primitives[0].mode`: absent -> 4.
- `samplers[0].wrapS`: absent -> 10497.
- `samplers[0].wrapT`: absent -> 10497.

These are glTF 2.0 defaults, not geometry/material changes. Primary normative schemas:
https://raw.githubusercontent.com/KhronosGroup/glTF/main/specification/2.0/schema/mesh.primitive.schema.json
and https://raw.githubusercontent.com/KhronosGroup/glTF/main/specification/2.0/schema/sampler.schema.json

## E1 — narrow semantic equivalence

In `contentSnapshot`, normalize **only omitted** primitive.mode to4 and omitted sampler.wrapS/T
to10497, consistently on both input and output. Explicit non-default values remain compared
exactly. Do not discard samplers, topology, indices, images, min/max or arbitrary defaults.
Keep all existing accessor/material/image/source/anchor checks and prior holds unchanged.

Add a regression for a Blender-like source omitting those three default fields, plus negative
tests where wrap is CLAMP/MIRROR or primitive mode is explicitly different and writer changes it.
Rerun existing A-02 tests. Scope only fit-nominal/test/README/A02 docs, no A01/app/server/commit.
Independent re-review required before a new pilot in a new versioned output directory. Preserve
first pilot's quarantine receipts; no in-place rewriting or false accepted-state promotion.

## Closure and actual execution

Independent Code Reviewer rechecked E1: GO, 17/17 focused tests and syntax check pass.
Root reran all31 Node and11 Python tool tests, all pass. E1 pinned-runtime pilot in
`~/catalog-assets/a02-20261023/pilot-results-e1` staged washer with unchanged source,
preserved content and serialized dimensions0.588074W/0.578915D/0.805313H metres;
max target error5.2573%. Impossible fan remained quarantined and prior hold retained.
Old pilot receipts are preserved.

Bounded33 cohort in `batch33-results-e1`: 9 byte-preserved,8 uniformly fitted,16 nominally
infeasible quarantines. Every original source SHA unchanged; no import-ready flags.
Subsequent A01 R5 repair of17 staged files:16 numeric_pass,1 topology quarantine
(toaster-oven);15 mobile outputs,1 nullable mobile. All remain pending visual/provenance
and category/placement acceptance. No new paid calls, original source or live writes.
