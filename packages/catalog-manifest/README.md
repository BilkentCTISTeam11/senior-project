# Catalogue manifest v1 (CV2-05a)

Pure Zod contract, source adapters, stable identity planning and admission report. No file/network/DB
I/O, UUID assignment, conversion or apply operation. `@keyif/jobs` supplies the existing primary budget.
Build follows scene-schema's ESM+CJS tsup layout. The worker CLI is the explicit local file boundary.

`createAboRegistry(parsedFamilies, revision, artifact)` performs the initial opaque family-key
assignment. Persist its output; `adaptAbo` consumes that frozen registry, validates membership and
curated family associations, and rejects unknown members. It does not move existing identities or
silently append families. Only NFC is used, with a 128-byte UTF-8 limit; original keys and aliases are
retained. `adaptFixtures` applies one deterministic same-name override and rejects conflicting
same-layer duplicates. Model status comes exclusively from processed facts: only `ok`, `review` and `budget_failed` are
recognized; every other token is `unknown`. The last token denotes the handoff budget-failure class;
an unrecognized producer spelling stays unknown until explicitly reviewed.

`createSelection` is used by explicit `emit-selection` bootstrap mode. Dry-run consumes an existing
`--selection` input, records its exact-byte hash, and includes its canonical SHA-256 in the report. Fixtures are added only once their manifest exists; the CLI does not invent their ids.
`evaluateGate(manifests, selection, limits, categoryRoles, canonicalLeaves, handoffSha256)` requires
canonical leaves and explicit handoff identity; filenames do not establish attestations. It never
removes a selected failure. The CLI additionally requires role keys to equal the canonical leaf set.

Owner selection policy revision 2 explicitly excludes the three reviewed ABO curtain model IDs and SAM roller-blind
(openings, CV2-04), records the reason and excluded identities in `selection.policy`, and leaves every
other selected failure blocking. Candidate-set drift raises selection_exclusion_mismatch; an extra
curated curtain is never silently excluded. Source lists are not edited. ABO/SAM source alias eviye→evye changes
only category mapping; frozen family keys remain unchanged. `taxonomyBlockers` contains selected
category/role failures; `taxonomyQuarantine` keeps the unselected equivalents visible.

`data/category-roles.json` is the reviewable mapping for all CV2-02 leaves. Opening/material roles
stay staged. Surface origins are bottom-centre for every source (owner decision A2); ceiling rules
without a handed-over convention remain null and fail closed. Kirlent is floor/surface with default
floor until editor surface hosting exists. Floor and wall
conventions are source-specific. Each entry has `role`, `mounts`, `defaultMount` and mount-indexed
`originRules`. SAM/fixture source facts can supply an allowed mount; otherwise the category default
applies. When a source mount is disallowed but the default is allowed, adapters use the default and
record `information: [{code:"mount_overridden",from,to}]`; this is informational, not an admission
failure. ABO keeps its category default. Editor hosting is outside this package.

Scale comparisons are axis-preserving, using max(5% of basis, 5mm), not the worker's legacy 35%
validation tolerance. ABO source extents are dataset attestations about unchanged scale, not proof of
real-world dimensions. SAM bounds cannot supply their own approved nominal basis; fixture basis must
come from generator parameters. Dedicated `--nominal-evidence` / `--generator-evidence` files use
`{schemaVersion:1,kind,provenance?,records:[{source,modelId,values:{width,height,depth}}]}`. Their kind, exact-byte
hash, identity and values must match the processed basis. Source lists cannot stand in for these inputs. Front/appearance attestations reference the handoff artifact hash,
while origins, geometry and file/image metrics are measured. The 29-row owner-approved SAM nominal
evidence lives in `data/sam3d-nominal-dimensions.json`; processed scaleBasis must reference its exact
byte hash and matching identity/values via --nominal-evidence. The CLI does not invent missing basis
attestations. A should scale uniformly and regenerate rather than stretch when proportions differ by
more than 10%; the gate never rescales geometry. Near-duplicate images are not detected.
Turkish copy is optional. `derivePublicName` uses present nameTr without stripping brand tokens;
otherwise it debrands the private source name and humanises SAM/fixture slugs. One Unicode whole-word
brand matcher handles stripping and blocking, preserving words such as "riveted". A present branded
name or description blocks; unusable fallback yields public_name_unusable. Description may be empty.
The gate recomputes publicName rather than trusting a supplied derived value. Image provenance and SAM model endpoint terms are separate.

## Explicit worker CLI

`pnpm --filter @keyif/worker catalog:inspect inspect --root /absolute/root --input processed.jsonl --out /tmp/facts.json`

The input JSONL is a **normalized inspection descriptor**, not a guess at an unavailable server-file
format. Each line contains `source`, `modelId`, raw processed `status`, `metadata` (optional public
content, dimensions, independent scale basis and model provenance), `primary: {path, front?}`,
`mobile: {path, front?}`, and `images: [{path, role, licence?}]`. Paths are relative POSIX paths under
root. `front` is an attestation, never inferred from pixels. Missing metadata remains missing.
Output `{schemaVersion:1,inputArtifact,records}` supplies `--facts` to dry-run. Hashes and metrics are
always replaced by measurements of the same bounded buffer that is parsed.

The inspector rejects URI-backed GLB resources before NodeIO reads them, validates every path component
with lstat, uses realpath checks, O_NOFOLLOW and O_NONBLOCK, rejects non-regular files and hardlinks, and reads at
most the configured cap. Paths recorded in artifacts/facts/console are normalized root-relative POSIX
paths; backslashes are rejected, never converted. Per-file failures become `{path,error:code}` facts
and block that record, while subsequent files remain inspectable. Native errors and JSON diagnostics
are sanitized without retaining path-bearing causes. Default asset
cap is 5MiB + 1MiB inspection margin; `--hard-read-cap` may explicitly raise it up to 256MiB. Metadata
inputs have a separate 32MiB cap. Sharp uses 40 million input pixels by default, optionally lowered with
`--max-input-pixels`. Oversized-but-readable models are still rejected by the independent pure gate.
Before GLB decoding, an iterative/depth-bounded JSON walk rejects external resources and unknown
extensions. Accessors require bounded bufferViews; sparse accessors are rejected. Decoded bufferView/
accessor/meshopt allocations are capped at 64MiB and referenced vertices at 150,000. Each model/image
runs in a child with a 256MiB V8 old-space limit and a 10s deadline (these are not an OS total-RSS cap).
Images and embedded textures must pass JPEG/PNG/WebP byte-signature checks before sharp; declared
texture MIME cannot bypass that check.

Outputs preflight every target for absence, stage all content in 0600 temp files, exclusively reserve
all targets, then rename. Failures clean up files owned by that invocation; existing outputs are never
overwritten. This is not an atomic multi-file filesystem transaction. Input assets are never rewritten, normalized or deleted.
The path checks are not an OS-level filesystem sandbox against an adversary concurrently replacing
ancestor directories; run on a stable, owner-controlled input root.

Dry-run flags: `--root`, `--mapped`, `--families`, `--curated`, `--sam`, `--categories`, `--roles`,
`--handoff`, `--revision`, `--selection`, and three explicit output paths `--manifest-out`,
`--report-out`, `--registry-out`. `emit-selection` uses the same source flags and
`--selection-out` instead of selection input and report outputs. Optional `--facts`, `--fixtures`,
`--fixture-fixes`, `--nominal-evidence`, `--generator-evidence` consume local inputs only. Every input,
including selection and dedicated evidence, must resolve under the explicit root; copy exact input
bytes into a private temporary root when generated selection must stay under `/tmp`. No dotenv or worker runtime/config/storage/database/queue import is allowed. ESLint and a transitive import-graph test also guard
`pg`, net/http(s), undici and global fetch; the isolated child entrypoint is included in that graph. Read-only
input does not mean zero local output: only the explicitly requested new artifacts
are created. No existing output is overwritten. Dry-run exit is `seedAdmissible ? 0 : 2`; unselected quarantine does not fail an otherwise valid
selected bundle. Inspect returns 2 for captured per-file failures; exit 1 is an input/output error. Re-running an identical plan to different output files is byte-identical.

## Variant labels (CV2-05v-5)

`@keyif/catalog-manifest/variant-labels` (own entry, like `seed-import`: its dictionaries stay out of the API/web bundle) holds the
pure option rules of family variants: `deriveFamilyOptions` / `deriveFamilyOptionSet` (label, axis, swatch colour, facet token,
material keys, photo-chip and hold flags per member), `deriveFamilyPrice`, `deriveSiblingName`, `deriveSiblingSlug`, the colour
dictionary (`src/data/colour-dictionary-tr.json`) and the material dictionary (`src/data/material-dictionary.json`). Labels show only
the dimensions that vary inside the family (colour · material · size, plus a mount phrase for a sibling with another mount); a member
no word label separates becomes a photo chip (`Seçenek <n>`, n = position in the whole frozen family); only a photo chip whose first image
equals an earlier member's is held. Inputs are private (ABO names and the eight listing facts of `tools/catalog-cv2/extract-abo-listing-facts.py`),
outputs contain no source text. `tools/catalog-cv2/report-variant-labels.mjs` measures the rules over the real families.
