# CV2-05a — Versioned catalogue manifest, admission gate and no-write dry-run

ClickUp z8tj1hpghp (subtask 4). Concrete part 1 of `CV2-05-seed-import.md` (umbrella, architect-approved;
`CV2-05-architect-review.md`, `CV2-05-source-inventory.md` binding). Base `ac0f521`.
**No DB, storage, R2, network, seed-entrypoint or schema change.** No SSH; running the inspector on the
ai-server is a later, owner-approved step through the owner's pane. A's files stay uncommitted inputs.

## Why two pieces

The gate needs the real GLBs/photos (≈22 GB on the ai-server); the repo only has A's four JSON lists. So
05a delivers (1) a pure, deterministic contract + gate that runs anywhere, and (2) a read-only file
inspector that can later run next to the files and emit facts the pure gate consumes. Both are tested
here only on small synthetic fixtures.

## 1. Pure contract package `packages/catalog-manifest` (new, no I/O)

- Zod schemas + types for **CatalogManifest v1**: `schemaVersion: 1`, `sourceSet`
  (`abo | renoda-fixture | renoda-sam3d`), `revision`, `sourceArtifacts[{ path, sha256 }]`, `records[]`.
- Record identity: `source`, `familyKey` (frozen registry key, see §3), `modelId`, `upstreamItemId`
  (ABO `item_id`, kept separate), `selectedSeed: boolean`, `status` (`ok | review | budget_failed |
  unknown`), `categorySlug`, `role` (`object` only admissible; `opening`/`material`/other → staged),
  `mount` (`floor | wall | ceiling | surface`).
- Content: private source name; public `nameTr`/`descriptionTr` optional in v1 (missing → reported,
  not generated here); `indicativePrice` optional (05d decides).
- Geometry: `dimensions { width, depth, height }` in metres with **explicit axis mapping** from glTF
  (x→width, z→depth, y→height) and `scaleBasis { kind: 'source_extent' | 'generator_params' |
  'approved_nominal', values, axisOrder }`. Never copy measured bounds into the basis.
- Assets: `primary` and `mobile` each `{ path, sha256, bytes, triangles, maxTexturePx, pbr, bounds,
  origin, front }` (facts from the inspector).
- Images: `[{ path, sha256, width, height, role: 'source_photo' | 'catalogue_photo' | 'studio_render' |
  'room_render', licence, author, sourceUrl, changes }]`.
- Model provenance + licence: licence id, terms URL, attribution text, changes, generator/endpoint
  provenance (SAM endpoint terms separate from photo licences; fixtures CC0; ABO CC BY 4.0 credit
  "Amazon.com"; Open Images photos CC BY 2.0 with author).

## 2. Adapters (pure functions over parsed inputs)

- `adaptAbo(mapped, families, curated, processedFacts?)`, `adaptFixtures(manifest, fixOverrides,
  processedFacts?)` (fix rows override the same name deterministically; conflicting duplicates are
  errors), `adaptSam(sources, processedFacts?)`. Inputs are already-parsed JSON objects; the CLI does
  file reading. Without processed facts every record is emitted with `facts: missing` and is blocked.
- Deterministic output ordering (by source, familyKey, modelId) and stable JSON serialisation so the
  same inputs give byte-identical manifests.

## 3. Identity planning (no DB)

- Family registry: `{ source, familyKey, members[] }` frozen from `abo-families.json` at a recorded
  revision/hash; aliases explicit. A model appearing in two families, or an unknown family, is an error.
- Planned stable keys only (strings such as `abo:family:<key>`, `abo:model:<id>`, `abo:image:<id>`);
  **no UUIDs, no DB lookups** — 05b maps them to rows.

## 4. Admission gate `evaluateGate(manifest, limits, canonicalLeaves) → GateReport`

- Limits default from the existing config values: ≤50 000 triangles, ≤2048 px texture, ≤5 MiB
  (`5 * 1024 * 1024`) primary file, ≥2 distinct images by sha256 with short edge ≥800 px, measured
  bounds within 5 % of `dimensions` per axis, scale-basis consistency within 5 %, PBR present, origin/
  front per mount convention (floor: bottom-centre, front +Z; wall: back face at 0, bottom at 0).
  Mobile role-specific limits (25 000 triangles / 1024 px) checked separately; mobile never substitutes
  for a failed primary.
- Category must be an existing canonical leaf (from `seed/catalog.json`, passed in); role must be
  `object`; licence/provenance complete for the model and every image; safe relative paths (no `..`,
  absolute or URL paths).
- `status != ok`, the 53 ABO budget failures and SAM `toaster-2-slot`, `fan-pedestal`,
  `sink-kitchen-steel` (review) are rejected with reasons.
- **Selected seed bundle is all-or-nothing:** if any `selectedSeed` record fails, the report's
  `seedAdmissible` is false and lists every blocking record; it never shrinks the bundle. Unselected
  failures are reported as quarantine.
- Report: counts per source/category/status, admitted vs blocked with reason codes per record, byte
  totals, exact limits used, input artifact hashes. Pure function; no writes.

## 5. Read-only file inspector `apps/worker/src/catalog/inspect.ts` (+ CLI script)

- Input: an explicit root directory and processed manifest JSONL paths; output: one explicit output
  file (refuses to overwrite, 0600) containing per-file facts: sha256, bytes, GLB triangles, max texture
  size, PBR presence, bounds/origin/front (reuse `readGlb`, `inspectGlb`, `computeBounds` from
  `apps/worker/src/glb.ts`; no normalisation/write-back), image width/height/sha256 via `sharp`
  metadata. Opens only files under the root (realpath check), never follows symlinks out of it, no
  network, no conversion, no deletion, no env-based DB/S3 client.
- CLI `dry-run`: inspector facts + A's lists + canonical tree → manifest + gate report, written to
  explicit paths. It never imports Prisma, storage or queue modules.

## Architect closure clarifications (2026-10-24, binding; override §1-§5 where more exact)

M1. Scale tolerance is a **new named catalogue limit** (`SCALE_TOLERANCE = 0.05`): per axis
    `|measured − basis| / basis`, no width/depth swap, plus an absolute floor (`SCALE_ABS_FLOOR_M =
    0.005`) so thin rugs (6 mm) are not rejected on sub-millimetre noise. The existing 35 % asset rule
    and the scene wall tolerance are unrelated and unchanged.
M2. ABO `ext` is glTF `[x, y, z]` Y-up metres → width = x, height = y, depth = z. Basis kind
    `source_model_extent` (dataset-attested; proves "not rescaled", not real-world size — report it as
    attested). SAM `dims_m` equals final bounds → `scale_basis_missing` (blocked) until A supplies
    approved nominal sizes. Fixtures need `gen_fixture.py` parameters from the processed manifest;
    absent → blocked.
M3. Origin rule per source and mount, checked from bounds with an epsilon: ABO floor bottom-centre,
    ABO wall centred on the back face; fixture/SAM floor bottom-centre, wall back face at 0 and bottom
    at 0; doors/windows (fixtures) opening bottom-centre on the wall centre plane. Ceiling/surface:
    rule must come from the role/mount table (M7) — no rule → blocked as `origin_rule_missing`. Front
    +Z and real-world appearance are `attested` facts referencing the handoff file sha256, reported
    separately from measured facts.
M4. PBR measured as: every primitive has a material, no `KHR_materials_unlit`, material count. Photo
    "genuineness" = ≥2 distinct sha256, measured size, explicit role and licence; near-duplicates are
    not detected (say so in the report).
M5. Status only from processed facts via an explicit, tested vocabulary; unknown values → `unknown`.
    No hardcoded failed-id list; "53" appears only as an observation in the validation report.
M6. Selection is a separate hashed artifact (`selection.json`: ABO 215 ids + SAM 30 ok names;
    fixtures added when their manifest arrives) and `evaluateGate(manifests[], selection, limits,
    categoryRoles)`. The 3 SAM review items are not in the selection. A selected record whose role is
    not `object` blocks the whole bundle.
M7. New reviewed, hashed input `packages/catalog-manifest/data/category-roles.json`: every canonical
    leaf → `{ role, mount, originRule }`, drafted from the CV2-02 tree and reviewed in this part.
    Categories absent from it are blocked.
M8. Expected blockers the report must surface (not fixed here): `kirlent` (222 ABO, 4 curated) and
    `eviye` are not canonical leaves; the 3 curated `perde` are opening role (CV2-04); SAM source
    photos are remote URLs the inspector never fetches. The selected bundle stays not admissible until
    a taxonomy decision / selection revision.
M9. Family keys: NFC-normalised, byte-exact, ≤128 bytes; registry assigns an opaque stable id
    (`abo:family:<sha256-prefix>`) recorded with the original key. 88 keys contain non-ASCII/mangled
    text; never re-normalise beyond NFC.
M10. Inspector imports only `glb.ts` helpers, `sharp` and the pure package — never worker `config.ts`
    (loads `.env`, needs DATABASE_URL/S3), `db.ts` or `storage.ts`; enforce with eslint
    `no-restricted-imports` or an import-graph test. `lstat` every path component + `O_NOFOLLOW`;
    paths resolve relative to the root; hash the same buffer that is parsed; cap file size before
    reading (primary 5 MiB + margin flagged, hard read cap configurable) and set sharp
    `limitInputPixels`; output `wx` 0600; `maxTextureSize = Infinity` → explicit `unreadableTexture`.
M11. Package: copy `scene-schema`'s tsup esm+cjs build, `zod` 4.6.1, add to worker deps (CI builds
    `packages/*`). Primary limits from `DEFAULT_ASSET_BUDGET` (`packages/jobs/src/index.ts:54`);
    mobile 25 000 / 1 024 as pure constants in the package; mobile bounds gated against primary bounds.
M12. Public content: missing `nameTr`/`descriptionTr` **blocks the selected seed** (`content_missing`);
    present names pass a debranding denylist (Amazon, AmazonBasics, Amazon Brand, Rivet, Stone & Beam,
    Solimo, Ravenna Home, Movian) case-insensitively. Names are not generated in 05a.

## 6. Tests and evidence

- Unit: schema accept/reject, deterministic ordering/serialisation, fixture-fix override and conflicts,
  family registry collisions, every gate rule with boundary values (49 999/50 001 triangles, 799/800 px,
  4.9 %/5.1 % tolerance, 5 MiB±1), all-or-nothing bundle, quarantine reporting, unsafe paths.
- Inspector: synthetic temp files only (a tiny GLB from the existing parametric builder, small
  sharp-generated images, a symlink escaping the root) — facts and refusal cases.
- A local dry-run over the real four JSON lists **without** processed facts must report every record
  as blocked (`facts missing`) and confirm the counts 7 515 / 4 779 / 215 / 33 and artifact hashes from
  the umbrella. No hardcoded expected totals in product code.
- Scoped lint/typecheck/unit for the new package and worker; no API/web/mobile/e2e replay.
  `CV2-05a-validation.md` records runs, results and limits (no real asset verified).

Workflow: architect closure → %30 → independent Code Reviewer + security (path handling) → fixes →
checks → local commit. Running the inspector on the ai-server needs the owner's go and pane.
