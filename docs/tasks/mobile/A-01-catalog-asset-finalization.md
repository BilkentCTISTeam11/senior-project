# A-01 — Finalize catalogue assets without changing application behaviour

Status: SPEC for architect review, 2026-10-23. Owner asked to continue A -> C -> D while B runs
separately. This task owns offline public catalogue preparation only. No deployment, DB/import,
training data, new paid call or application worker change is in scope.

## Architect review resolutions (2026-10-23)

The first review required six clarifications. These are mandatory implementation requirements:

1. **Runtime pin:** execute in the already-built `renoda/api:e1190a9fed86` image by immutable image
   id recorded in the pilot receipt, importing `/app/worker/dist/glb.js`. Record the module SHA-256
   and available exports and compare with the preflight receipt before every run. Use only exports
   present there. Local M8 source is explanatory; runtime bytes/behaviour and actual integration
   tests are authoritative. Do not rebuild/replace the live image or assume identical revisions.
2. **States:** `prepared_unverified`, `numeric_pass`, `provenance_pass`, `visual_pass` are separate
   facts; `import_ready` requires all applicable gates. All legacy 7,462 ABO successes start
   `prepared_unverified` until their actual current files pass the new checks. Fully verify every
   curated selection. Bulk unverified rows are a preparation inventory, never final accepted rows;
   B must validate them before importing. A source contact-sheet review is not a repaired-GLB render.
3. **Mobile:** independently re-read/check serialized geometry, finite POSITION values, positive
   extents, scene/normals, bounds, ≤25k triangles, ≤1024 texture px, **≤5 MiB**. A failure produces
   null plus warning while preserving a valid primary. Scan every POSITION element explicitly:
   finite aggregate bounds alone do not reject all NaNs.
4. **Identity/precedence:** identity = source id + input SHA-256 + recipe version + runtime hashes.
   Immutable attempt records, one authoritative current result per identity, latest terminal
   failure invalidates that identity's earlier eligibility. Different input hashes never reuse an
   old success. Resume verifies terminal completeness and actual output hashes. One parent manifest
   writer; temp output committed only after complete validation. Reject canonical input/output
   ancestor overlap in either direction, including symlink-resolved paths, not only equal strings.
5. **Dimensions:** use named `{width,depth,height}` in contracts. Historical SAM/fixture `dims_m`
   is `[width,depth,height]`; worker glTF extents are X width, Y height, Z depth. Keep nominal variant,
   measured outer box, functional opening dimensions and unit evidence separate. Door frame outer
   width 1.04m must never silently replace a 0.9m functional opening. Unresolved mount/front/origin
   remains quarantined. No guessing an axis permutation purely to pass a target gate.
6. **Limits:** streamed download ≤128 MiB, 90s per download, ≤3 attempts; redirects limited to
   validated relative paths on the same ABO HTTPS origin. Per-file worker is a killable child,
   180s hard timeout and Node heap ≤768 MiB; parent manifest writer ≤4 children. Remote container
   limits: ≤4 CPUs, ≤4 GiB RAM, ≤128 PIDs, no restart policy, no private-root mount. Read-only source
   mounts, dedicated writable output mount; no credentials/env files inside. Distinct download
   failures, decode timeout/OOM and validation failures remain explicit terminal states.

## Evidence and problem

- `AI-SERVER-STATUS-2026-10-23.md`: ABO run 7,515 entries, 7,462 successful and 53 failures;
  36 triangle simplification errors and 17 files over 5 MiB. 19 of the topology messages are for
  25k mobile budget; 17 for the 50k primary budget (verify stage while retrying).
- Original script is scratchpad `abo-pipeline/process_abo.mjs`. It builds the optional mobile
  derivative before writing the primary and marks any failure as a whole-product error. Its
  resume set includes failed ids, so blindly rerunning it would skip all 53 failures.
- Existing `apps/worker/src/glb.ts:78` clones a source document, indexes/repairs normals,
  simplifies with locked borders, converts textures to WebP and meshopt-compresses. Do not alter
  this shipped path or silently relax its limits. `pipeline.ts:38` treats mobile derivative as
  optional; retaining a valid primary when mobile fails matches existing application behaviour.
- SAM finalisation script exports scaled/oriented GLBs without the worker's final budget checks.
  33 candidates: two exceed 50k triangles, max GLB 7,383 KiB. Some dimensions are also suspect.
- Fixtures have 36 GLBs + two renders each; four corrected products have a separate manifest
  but the original manifest still contains their stale metrics.
- Current curated selection is 215 ABO +36 fixture +33 SAM candidates; three SAM products are
  already visually held (`toaster-2-slot`, `fan-pedestal`, `sink-kitchen-steel`). No accepted
  266-product seed manifest exists yet.

## Ownership and files

Implementation Codex in `renoda:etiketleme-codex %43` owns:

- `tools/catalog-assets/prepare.mjs`: offline repair/inspection runner using existing worker APIs.
- `tools/catalog-assets/manifest.py`: deterministic accepted/rejected/curated data assembly.
- Focused tests next to these tools, fixtures synthetic and tiny; README if needed.
- Verification additions to this spec, not unrelated handoff/status documents.

Do not edit apps, packages, lockfiles, root manifests or existing WIP. No dependency installation.
Use packages already available through the worker's module resolution and stdlib Python.
The root orchestrator owns local/remote execution, source metadata preparation, visual QA,
architect/code review coordination and the final B handoff. Implementation must not run remote
commands, touch live DB/R2, download full data or start an unattended job.

## Output isolation and provenance

Use a **new run directory**, e.g. ai-server `~/catalog-assets/a01-20261023/`, independent of
`~/seed-abo/out`, `~/seed-fixtures/out`, `~/seed-sam3d/out` and `~/renoda-veri`. No input deletion,
in-place overwrite or manifest mutation. Sources are public catalogue assets, not training data.
Reject output directories equal to/inside input roots, unsafe relative paths, duplicate source ids,
non-finite dimensions, missing licence/image evidence or missing files. Stable output ids only
from the explicit input manifest; reject traversal/separators/control characters.

Every result records source path/id, input SHA-256, actual output stats/SHA-256, transformation
recipe, retained licence/author/source URLs, source dimensions, mounting/origin convention,
declared dimensions, photo paths/dimensions, derivative warnings and explicit rejection reasons.
Do not log secret/signed URLs or env values. Local source provenance can be assembled separately
but no entry is accepted with fabricated/assumed attribution. Keep branded source titles in
provenance only; do not manufacture visible brand endorsements.

## Part 1 — Budget repair pilot and bounded run

Input JSONL explicitly describes local primary source files (or an allowed public ABO path for
the 53 retries), source metadata and desired mount/dimensions. Existing successful ABO files are
read-only reused, not reprocessed by default. URLs are limited to the public ABO HTTPS base and
validated source relative paths; no arbitrary URL fetch or shell interpolation. Bound download
size/time, concurrency (max 2 pilot, max 4 accepted batch), attempts and per-file resources.

1. Inspect original with existing worker APIs. Preserve primary bytes if valid (nonempty finite
   geometry, scene/normals, ≤50,000 triangles, ≤2048px, ≤5*1024^2 bytes, source bounds unchanged).
   Repair missing scene/normals only when needed. Preserve origin/front/mount; never blindly
   bottom-centre wall/opening items or use metadata-only dimensions to hide geometry mismatch.
2. For over-budget input, use `buildMobileDerivative` with primary budget 50k/2048. For byte-only
   failure, bounded retries at 1536 then 1024 texture resolution, each from a fresh source clone.
   Accept first passing output; report recipe and bounds differences. No threshold relaxation.
3. If primary topology cannot meet 50k with existing safe simplifier, **quarantine it** with reason.
   Do not unlock borders, erase parts, use a new decimator or regenerate paid models in this
   task. A separate reviewed fallback may follow if coverage requires it. This bounded task must
   not silently damage geometry to reach 100%.
4. Build optional mobile derivative at 25k/1024 from the accepted primary. A mobile simplification
   failure retains the accepted primary with `mobile=null` plus structured warning; never copy a
   50k primary into a path claiming 25k compliance. Try smaller textures for mobile byte issues
   if a mobile byte budget is imposed. B must consume this nullable contract explicitly.
5. Re-read every output and re-measure actual stats after final serialization, including max
   texture size, bounds, scene/normals and SHA-256. Original bounds must remain within a small
   numerical tolerance (absolute 1e-4m or relative 0.1%, whichever larger), not 5% geometry drift.
   Use exclusive/atomic output and terminal per-id records so interruption/resume cannot accept
   half-written files. Failures must remain retryable via an explicit failures-only invocation.
6. Pilot: one ABO byte failure, one ABO mobile-only failure, one ABO primary-topology failure,
   and SAM `toaster-oven` (non-visual-held oversized item). Verify source checksums unchanged,
   correct terminal states and output checks. Orchestrator reviews this before the bounded batch.

Run all 53 failures after pilot review, plus at most 33 SAM and 36 fixtures as needed for inspection
and final derivative preparation. It is acceptable and required to report true quarantines;
neither product count nor completion percentage overrides the gate.

## Part 2 — Accepted asset manifest and curated selection

- Read original ABO results and the new repair overlay; overlay only explicit terminal success
  records. Preserve original failures/history. An inspection failure cannot become success by
  retaining a stale earlier accepted record.
- Fixtures: merge four correction records **by name**, verify matching final files; never treat
  the four corrections as four additional products. Verify local current GLB hashes/stats against
  manifest, two ≥800px-short-side images and source licence evidence. No blanket fictional mount:
  island hood/oven/hob placement must be explicitly correct or quarantined as contract unresolved.
- SAM: require actual dimensions vs target. Scale tolerance is per-axis ≤10% to the chosen
  standard target; this is the older generation gate, not proof those dimensions are a known
  real manufacturer's SKU. Record measured dimensions for listing (5% box consistency gate).
  Also test height, not only the old width/depth deviation fields. Do not anisotropically distort
  geometry or relabel targets after seeing measurements merely to pass. Wrong target/orientation
  requires an explicit evidence-based correction. Keep the three prior visual holds until root
  review explicitly clears them.
- Sources/photos: licensed source photo + final studio render is allowed for SAM; fixtures use
  studio + room render. Source photo must belong to the same candidate; do not reuse a random
  same-class image. ABO ≥2 actual downloaded images; record dimensions/author/licence URLs.
- Include source and final asset paths/hashes, family/variant ids and category source slug in a
  versioned JSON/JSONL contract. Do not bind prematurely to B's new ids/category/schema.
- Seed selection target is the approved ≈266 P0/P1 products, chosen by variant/category coverage,
  not truncating first 266 or counting 53 failed ids. Report original selected-id failures,
  substitutes from the same approved family/category and final category coverage/gaps. Keep full
  accepted catalogue separate from curated seed. A precise 266 set is delivered only if it passes
  all gates and coverage; otherwise report the exact shortfall rather than inventing products.
- Human visual acceptance is a separate status from numeric budget pass. Root inspects existing
  public-product render sheets and corrected fixtures; new transformations needing visual QA
  remain `needs_visual_review` until reviewed. Do not claim 7,500 products individually viewed.

## Verification and delivery

Meaningful focused tests: byte boundary and null-mobile contract; duplicate/traversal protection;
correction overlay replaces rather than duplicates; no silent drop of rejected curated ids;
non-finite/zero/all-three-axis dimensional mismatch; photo provenance/size gate; atomic partial
output refusal/resume. Test orchestration/manifest semantics without copying implementation.
Use tiny synthetic GLB for worker integration; no real/training data in tests/repo.

Architect review before implementation; code review after. Local checks plus four-item server
pilot, then bounded batch, outputs verified by counts/hashes/actual GLB read-back. No need to
re-run unrelated app/e2e suites since no application code changes.

Final deliverables: verified tool code, immutable asset/result overlay, accepted/rejected and
curated manifests, exact counts/gaps, source/licence register, B handoff with nullable mobile and
category/mount contracts. These are preparation artifacts only; no DB/R2 import/deployment.

## Implementation local verification (2026-10-23)

Added isolated tools and usage under `tools/catalog-assets/`. Local checks:
`node --test tools/catalog-assets/test_*.mjs` (5 passing),
`python3 -m unittest discover -s tools/catalog-assets -p 'test_*.py'` (5 passing),
`node --check tools/catalog-assets/prepare.mjs`, `git diff --check`.
Tests include synthetic-box compiled-worker child integration, nullable mobile
failure, exact 5 MiB boundary, NaN positions, exclusive publication, id/ancestor
protection, three-axis scale gates, photo evidence gates, correction replacement,
legacy failure and missing curated-id reporting. Local worker has an extra export
compared with pinned server receipt; synthetic integration is not server proof.
No real assets downloaded, server pilot, DB/R2 operation, commit or push performed.
README contains exact pinned-image four-row pilot command and JSONL contracts.
Root still owns source/provenance and actual image-dimension evidence, visual QA,
selection and pinned-server pilot. Image dimensions in candidate evidence are
checked as declared metadata plus file hashes, not independently image-decoded
by manifest.py; this remains a verification limitation before asset acceptance.

## Independent review fixes R1–R4 — local verification (2026-10-23)

Applied the findings from `A-01-review-fixes.md` within the existing tool ownership:

- R1: once-only child settlement covers failed spawn, IPC send errors, timeout,
  exit/close; clears timers and kills only live children. Actual nonexistent
  executable regression, hanging-child timeout and cyclic IPC-send regression pass.
- R2: mode is recorded in receipts/runtime, identity and reuse gates. Synthetic
  inspect -> repair failures-only generates mobile and a distinct identity;
  subsequent same-mode reuse still works.
- R3: serialize all five deliverables before creating output; publish atomic
  exclusive `COMPLETE.json` with SHA-256/byte counts only after flushed file writes.
  `manifest.py --verify-bundle DIR` and `verify_bundle()` reject incomplete or
  tampered bundles. Consumers must use this completion gate before handoff and
  consume the verified snapshot. Interrupted directories cannot be reused.
- R4: selected category mismatch explicitly excludes/reports the id independently
  of category coverage, while retaining the full accepted catalogue entry.

Checks: `node --test tools/catalog-assets/test_*.mjs` — 9/9 passed;
`python3 -B -m unittest discover -s tools/catalog-assets -p 'test_*.py'` — 11/11
passed; `node --check tools/catalog-assets/prepare.mjs` and `git diff --check`
passed. Publication regressions include late non-finite metadata, interrupted
writes, missing marker/file, every deliverable's tamper detection and invalid
completion file sets; category regression exercises CLI report publication even
when another curated item covers the old category. No remote/server operation,
real asset processing, application/DB write, dependency install, commit or push.
Pinned four-item pilot command remains in the tool README; root runs it following
R1 re-review. Existing image-dimension evidence limitation remains unchanged.

## R5 — pinned inspector report compatibility (2026-10-23)

Root's first server pilot exposed missing optional scene/normal report fields in
its pinned worker; this session performed no remote operation. `measure()` now
reads actual default-scene presence and primitive NORMAL presence directly from
the decoded Document. Missing legacy report keys do not imply missing geometry
metadata, and optimistic inspector flags cannot hide real missing scene/normals.
All mandatory numeric report fields (counts, texture maximum, named extents and
three-element bounds) are structurally/finite-checked before access; malformed
reports fail closed with `INVALID_INSPECT_REPORT`. Numeric budgets are unchanged.
`source_stats` preserves original scene/normal facts before the existing
inspection-only scene fallback, while primary/mobile stats come from independent
serialized readback. Existing tool-hash identity prevents stale reuse.

Local checks: Node focused suite 14/14 passed; Python focused suite 11/11 passed;
Node syntax and `git diff --check` passed. Five new R5 regressions cover the real
local worker wrapped to omit exactly the two legacy fields, child primary/mobile
readback and source hash preservation, serialized GLBs actually missing scene,
normals or both, incorrect optional inspector flags in both directions, malformed
mandatory numeric structures/values, and truthful source-vs-repaired evidence.
No worker/image/application/data changes, remote commands, commit or push. Root
reruns the same four inputs after review into a fresh output directory using the
README pilot invocation; retain the first pilot directory/receipts as evidence.
