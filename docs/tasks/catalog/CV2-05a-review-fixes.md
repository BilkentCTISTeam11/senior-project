# CV2-05a — review fixes (2026-10-24)

Independent Code Reviewer: approve after fixes (69/69 + 39/39 re-run). Independent security: approve
with fixes; S1/S2 required before the inspector ever runs on the shared ai-server. Orchestrator re-ran
build/lint/typecheck/tests: pass. Root ESLint rules are preserved by the worker config (verified).

## Security (inspector/CLI)

S1. Pre-parse GLB budget in `requireEmbeddedGlb` before `readGlb`: every accessor needs a bufferView
    with `count*elemSize*compSize ≤ bufferView.byteLength`; reject `sparse`; allow-list
    `extensionsUsed` (if meshopt allowed, cap Σ count*byteStride, e.g. 64 MiB); cap total vertices
    (3 × maxTriangles). Second layer: inspect each file in a child process with
    `--max-old-space-size` and a timeout.
S2. Last path component must be a regular file (lstat) and open with `O_NONBLOCK` (FIFO hang).
S3. Record the normalised root-relative path actually read in sourceArtifacts/manifest/selection/
    facts/console, never the raw CLI argument or absolute host paths.
S4. Drop the backslash conversion; let `safeRelativePath` reject such input.
S5. Per-record error capture `{ path, error: code }` (gate blocks that record), fs errors mapped to
    codes without absolute paths, JSON errors without input snippets, iterative/depth-limited `walk`.
S6. Reject (or flag as blocking) `nlink > 1`.
S7. Images: only `jpeg|png|webp` (`meta.format`); GLB texture MIME allow-list the same.
S8. Import guards also cover `pg`, `node:net`, `node:http(s)`, `undici`, and a `no-restricted-globals`
    rule for `fetch` (eslint + import-graph test).
S9. CLI rejects flag values starting with `--`.
S10/C6. Outputs: verify all output paths absent before writing any; write temp names and rename after
    all succeed.

## Code

C1. CLI exit code `report.seedAdmissible ? 0 : 2` (quarantine of unselected records is normal).
C2. `--selection <file>` input, hashed and validated; `createSelection` only as an explicit
    `emit-selection` bootstrap mode, so `selection_mismatch` and selection revisions work.
C3. `category-roles.json`: entries become `{ role, mounts: [...], defaultMount, originRules }`.
    Orchestrator decisions: `davlumbaz` wall (ceiling allowed); `guvenlik-dedektor` ceiling (wall
    allowed); `mutfak-dolabi`, `lavabo-dolabi`, `televizyon`, `semsiye-tente` default floor with wall
    allowed. A record's mount comes from source facts when present (fixtures/SAM), else the default;
    a mount not in `mounts` blocks.
C4. `approved_nominal` and fixture `generator_params` bases must reference a dedicated evidence input
    kind (not a source list such as sam3d-sources.json).
C5. Status vocabulary: keep only tokens confirmed in A's handoff/lists (`ok`, `review`, budget-failure
    token as documented); everything else `unknown`; test each token.
C7. Debranding denylist also checks `descriptionTr`.
C8. Images per spec: ≥2 distinct qualifying images (≥800 px short edge); smaller extra images are
    allowed but not counted.
C9. `canonicalLeaves` required in `evaluateGate`; handoff identified by explicit sha256 input, not
    filename.

## Missing tests to add

category-roles.json equals seed/catalog.json leaves (CI); SAM review rows not selected; selected
opening-role record blocks bundle; missing descriptionTr alone blocks; shuffled inputs give
byte-identical output; negative back-bottom and opening-bottom-centre origins; scale_evidence_missing;
a dry-run CLI test on synthetic inputs; S1 budget rejections; S2 FIFO; S6 hardlink; S7 SVG rejection.

## Re-verification (2026-10-24) and follow-up F1-F6

Both reviewers re-checked their items: S1-S10 and C1-C9 verified (package 87/87, worker 46/46,
eslint/tsc clean; orchestrator re-ran the same). New low findings, fixed in a follow-up commit before
the inspector runs on the ai-server:

F1. Check image/texture magic bytes (jpeg/png/webp) before sharp parses them; texture check on bytes,
    not declared MIME.
F2. A malformed JSONL descriptor is captured with its line index (error code only) instead of aborting.
F3. ESLint rule + import-graph also block `node:http2`, `node:tls`, `node:dgram`, `node:dns` and
    `globalThis.fetch`.
F4. `emit-selection` records only `source_list` and `taxonomy` inputs (selection independent of facts
    revisions).
F5. Schema refinement: `defaultMount ∈ mounts`, `originRules` keys ⊆ `mounts`.
F6. Validation report notes the expected blocker: ABO records use the category default mount, so
    wall-mounted ABO TVs/cabinets fail the floor origin until a mount source exists.
