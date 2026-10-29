# CV2-05a3 implementation validation

Date: 2026-10-25. Worktree: `/Users/ulasctmac/projects/keyif-catalog-v2`.
Branch: `feature/catalog-v2`; starting HEAD: `7b80802`.
Binding specification: `CV2-05a3-descriptor-converter.md` §1–§6, with `CV2-05a-manifest-gate.md`
M1–M12 and `CV2-05a2-owner-decisions.md` A1–A7.

Implementation: Codex (%30) wrote most of it and stopped when its weekly quota ran out. A Claude
implementation agent then reviewed the uncommitted work, kept what was correct, finished the open
§5 items listed below and ran the checks. A second pass by the same Claude agent applied the
orchestrator decisions of 2026-10-25 on the first report's open points (radiator outer width,
provenance/attestations from the handoff, documentation of the `dims_m` defaults reading). A third
pass applied the follow-up decisions: the provenance URL/terms constants are accepted, and the island
hood is excluded from the selection by name. The work was then reviewed by an independent Code Reviewer
and an independent security reviewer (orchestrator: Claude); a fourth pass by the same Claude agent
applied `CV2-05a3-review-fixes.md` S1–S6 and C1–C10 exactly (section "Review fixes" below). No commit, push, PR, deploy, network, SSH, DB, Redis or
storage operation. A's untracked `CV2-03-assets-handoff.md` and `assets/` were only read. Their
SHA-256 values still match the ones recorded in CV2-05/CV2-05a.

## What is implemented

- `descriptors` subcommand (`apps/worker/src/catalog/{descriptor,descriptor-input,descriptor-io,descriptors}.ts`,
  wired into `cli.ts` and the single-file bundle). It reads only the six listed manifests under
  `--manifests` plus `--mapped`, `--sam`, `--roles`, `--nominal-evidence` and `--handoff`, all through `readUnderRoot`
  with a 32 MiB cap and lstat/symlink refusal. The only asset operation is a lstat existence check
  for `abo/mobile/<id>.glb`. It writes the six outputs with `writeOutputs` (0600, `wx`, all-or-nothing)
  and prints `{counts per source/status, generatorDefaultRecords, generatorOuterSizeRecords,
  handoffSha256}`, never names or paths.
- Precedence: fixtures fix2 > fix > base by exact name. Fix2 files resolve to `fixtures/out-fix2/`,
  all other fixture files to `fixtures/out/`. SAM fix > base (`sam3d/out/`). A conflicting duplicate
  inside one file is an error (`conflicting_manifest_duplicate`). Identical duplicates collapse.
- Status: ABO `ok` maps to `ok`. ABO `error` maps to `budget_failed` only for the exact
  `Could not simplify asset to 25000|50000 triangles` or `primary N bytes > budget` messages, and to
  `unknown` for anything else. Fixtures in the effective manifest map to `ok`. SAM status comes from
  `sam3d-sources.json` `ok`/`review`, and is `unknown` when absent or any other value. Error text is
  never copied into an output.
- Paths are POSIX and relative to `/data`. File tokens are single safe components. A missing ABO
  mobile file gets `abo/missing-mobile/<id>.glb`, so the record blocks.
- Images: ABO gets every listed image (`catalogue_photo`, CC BY 4.0, Amazon.com). Fixtures get
  studio and room renders (`studio_render`/`room_render`, CC0, Renoda). SAM gets the studio render
  only. Its remote photo is recorded as `sourcePhotos` provenance and is never fetched.
- Scale bases:
  - ABO uses `source_model_extent` from `abo-mapped.json` `ext` (x→width, y→height, z→depth),
    with the evidence set to the mapped file hash.
  - SAM uses `approved_nominal` from the exact bytes of `sam3d-nominal-dimensions.json`. A's
    `target_m` is kept only as `sourceMetadata.targetM`.
  - Fixtures use `generator_params` in `generator-params.json`. The descriptors reference the hash
    of those exact bytes.
- Fixture generator evidence (completed by Claude, §5): an axis comes from `params` when a size
  parameter exists. Metre parameters are `width`/`depth`/`height`. Millimetre parameters are
  `width_mm`/`length_mm`/`w_mm`, `depth_mm`/`d_mm` and `height_mm`/`h_mm`. An axis without a size
  parameter uses gen_fixture.py's fixed nominal size as declared in `dims_m`. Examples are the
  radiator depth and every axis of a size-less kind such as the combi boiler. Such records carry
  `defaults: [{provenance: "gen_fixture.py defaults", axes: [...]}]`. Radiators (second pass): for
  `panel_radiator`/`towel_radiator` the width parameter is the panel body, so the width basis is the
  declared `dims_m` width with provenance "gen_fixture.py outer size (body param excludes fittings)"
  (the body parameter is still validated and kept in `params`; no allowance is added). Raw `params` and
  `declaredDimensions` are kept in the evidence and in the source/fix files.
  `ScaleEvidenceInputSchema` accepts `defaults` (at most one group per provenance, each axis in at
  most one group) only for `generator_params` evidence, and only when those values equal the declared
  dimensions. The converter stops on conflicting,
  non-numeric or implausible (>10 m) values, and on unmapped size-like keys such as `thickness_mm`,
  `size` or `length` (`unknown_generator_size_param`).
- Fixture kind mapping and mounts follow §5:
  - `FIXTURE_KIND_CATEGORY` maps the 11 kinds. An unknown kind in base, fix or fix2 stops conversion
    (`unknown_fixture_kind`).
  - Island hood → ceiling. Kitchen unit `base`/`tall` → floor and `wall` → wall. Any other style
    stops conversion (`unknown_fixture_style`).
  - Hob: the manifest's `floor` becomes the role default `surface`, and the adapter records
    `mount_overridden`.
  - Door/window must be manifest `opening` with an opening role. They are stored as wall records
    with `sourceMetadata.mount = opening`.
  - Oven is floor.
  - Adapter fix (Claude): a reviewed converter mount (such as island → ceiling) is no longer
    replaced by the role default because of the raw mount. The raw mount is audited as
    `mount_overridden` instead. SAM's override behaviour is unchanged.
- Fixture selection: the converter always requires the observed set (`requireObservedSet`, completed
  by Claude, so there is no silent bypass for small inputs). That set is 36 effective rows,
  8 door/window openings (by kind) and two exclusions by explicit name (`FIXTURE_NAMED_EXCLUSIONS`):
  `builtin-oven-60` (oven) and, third pass, `range-hood-island-steel-900` (range_hood), leaving
  **26** selected. Any other composition, a missing named row, a named row of another kind, any other
  oven, or the named hood not resolving to ceiling fails with `fixture_selection_mismatch`. The
  selection policy lists every excluded name with its reason: "owner 2026-10-25: openings (CV2-04)",
  "owner 2026-10-25: front built-in (CV2-09c)" or "orchestrator 2026-10-25: ceiling origin convention
  not attested in A's handoff; revisit when confirmed". The island hood keeps its ceiling mount and is
  reported as quarantine. The adapter binds kind/exclusion to the processed facts.
- §6: fixtures and SAM descriptors carry `mobile: {derivation: 'worker'}`. The inspector passes the
  marker through without opening a file. The gate accepts it only for `renoda-fixture` and
  `renoda-sam3d` (`mobile_derivation_not_allowed` otherwise). The descriptor schema also refuses
  the marker for ABO (Claude). Every primary, image, provenance, status and scale check still
  applies. A supplied mobile file is measured and gated as before.
- Provenance and attestations (second pass, `descriptor-provenance.ts`): `--handoff` is parsed for
  the "Conventions verified" section; the ABO bullet and the "Fixtures and SAM 3D" bullet must each
  exist exactly once, contain "front +Z" and no private path, otherwise conversion stops. Every
  emitted model role gets `front: {value: '+Z', artifactSha256: <handoff sha256>}` (ABO primary and
  mobile; fixture/SAM primary). `modelProvenance` per record:
  - ABO: CC-BY-4.0, attribution "Amazon.com — Amazon Berkeley Objects, CC BY 4.0, düzenlendi",
    changes "optimised; mobile derivative", author Amazon.com.
  - Fixtures: id CC0-1.0, attribution = the manifest `licence` string (only the observed value is
    accepted), author Renoda, generator `gen_fixture.py (renoda/blender:4.2.3)`.
  - SAM (only when the row exists in `sam3d-sources.json`): the input photo licence id (CC-BY-4.0 or
    CC-BY-2.0, anything else stops), author, photo URL as `sourceUrl`, the source note plus
    "3D model generated with fal-ai/sam-3/3d-objects" as changes; generator = the sources `generator`
    text, endpoint `fal-ai/sam-3/3d-objects` (any other generator stops).
  - `appearance` quotes the matching handoff bullet (front +Z, units and mount origin conventions)
    with the handoff sha256.
  - Images: ABO photos CC BY 4.0 Amazon.com (changes "catalogue photo resized to 1200 px", from the
    handoff); fixture and SAM renders CC0 Renoda.
- Runbook §1/§4: the `descriptors` step runs in the hardened container (`--network none`,
  read-only rootfs, caps dropped). Assets are mounted `:ro` (including `out-fix2`). Each of the six
  manifests has its own `:ro` mount under `/data/control/manifests`, and control inputs are `:ro`.
  A fresh per-run `descriptors-$INSPECT_RUN` directory is the only writable `/work`, and it becomes
  a read-only input of the later `inspect` containers. The runbook also covers the review stop, the
  kind/mount table and the generator-defaults rule.

## Review fixes (CV2-05a3-review-fixes.md)

Runbook (security):
- S1: section 3 copies all control inputs (abo-mapped, abo-families, seed-curated-abo, sam3d-sources,
  handoff, category-roles, approved-nominal) into the private build scratch, writes and prints
  `inputs.sha256`, its own digest and the handoff digest, and uploads them. Section 4 checks the
  uploaded `inputs.sha256` against the hand-copied trusted digest, runs `sha256sum -c` and confirms the
  handoff line before `descriptors`; after the run the logged `handoffSha256` is compared with the
  trusted handoff digest by command.
- S2: the descriptors block re-checks `INSPECT_IMAGE`, `INSPECT_BUNDLE_NAME`, the trusted digests,
  recomputes the bundle hash, re-checks the six manifests with `test -f`, and uses
  `--mount type=bind,…,readonly` for every mount (`/work` writable), so a missing source fails.
- S3: the descriptors container mounts only the six manifests, the inputs, the bundle, `/data/abo`
  (mobile lstat) and `/work`; the fixture/SAM asset trees are dropped from that step.
- S4: all six outputs are checked with `test -f`/`test -s`, mode `600` and the 32 MiB cap.
- S5: `FileToken` is `/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/` (all 7,515 ABO ids and 33 SAM names match;
  non-ASCII, leading dot/dash, spaces and `+` are rejected — the earlier byte-preservation test was
  replaced accordingly).
- S6: one helper (`unsafeLocalText` / `assertSafeMetadata` in `descriptor-input.ts`) is used for fixture
  params, SAM source fields and handoff bullets; the SAM `photo` URL is additionally screened
  (`assertSafeSourceUrl`: http(s) only, no credentials, no localhost/`.local`/IP-literal hosts, no
  local-path forms).

Code:
- C1: fixture descriptors carry `sourceMetadata.scaleDeclaredAxes` (axes whose basis is A's declared
  `dims_m`, including size-less kinds); the gate adds a non-blocking
  `{code: 'scale_basis_declared_only', axes}` information entry per record and a report count
  `scaleBasisDeclaredOnly`.
- C2: a radiator body parameter stays a constraint: body > declared outer width + max(5 %, 5 mm) (the
  existing scale tolerance, no new allowance) stops conversion (`radiator_body_exceeds_outer`).
- C3: `SAM_LICENCES = ['CC-BY-4.0', 'CC-BY-2.0']` allow-list (CC0/other ids rejected) with tests;
  `unknown_sam_generator` tests added.
- C4: `range_hood` accepts only the reviewed styles `island` (ceiling), `chimney`, `wall` (wall); a
  missing or other style stops (`unknown_fixture_style`). Any ceiling fixture other than the named
  island hood, or the named hood not on the ceiling, fails with `fixture_selection_mismatch`.
- C5: wall kinds are explicit (panel/towel radiator, combi boiler, water heater); the `default` branch
  throws `unknown_fixture_kind`.
- C6: size parameters must be finite numbers or strings matching `^\d+(\.\d+)?$`; booleans, signs,
  exponents, units, hex, null and arrays are rejected.
- C7: `mount_overridden` is audited whenever the raw source mount differs from the converted mount
  (openings excepted), even when the raw mount is allowed by the role; the comment was corrected.
- C8: the gate report has `mobileDerivationPending` (records carrying the worker marker).
- C9: `FIXTURE_SELECTION_EXPECTED.named` is now enforced (count of named exclusions); one shared
  unsafe-text helper (S6).
- C10: the real-handoff test uses `it.skipIf` (visible skip when the untracked file is absent).

## Commands and results (2026-10-25, local, synthetic data only; rerun after the review fixes)

| Command | Result |
| --- | --- |
| `pnpm --filter @keyif/catalog-manifest build` | PASS (esm + cjs + dts) |
| `pnpm --filter @keyif/catalog-manifest exec vitest run` | PASS, 2 files / 122 tests |
| `pnpm --filter @keyif/worker exec vitest run` | PASS, 13 files / 156 tests, none skipped (includes bundle rebuild + smoke of `descriptors`) |
| `pnpm --filter @keyif/worker typecheck` | PASS |
| `pnpm --filter @keyif/catalog-manifest typecheck` | PASS |
| `pnpm exec eslint apps/worker packages/catalog-manifest --max-warnings 0` | PASS |
| `pnpm exec prettier --check apps/worker/src/catalog packages/catalog-manifest/src` | PASS |

Extra local checks (scratch scripts outside the repo, read-only use of A's lists):

- `convertSam` over the real `sam3d-sources.json` (33 rows) with the committed nominal file gave
  30 ok and 3 review. 29 rows have an approved basis (`roller-blind` removed per A1). 9 rows had
  their mount overridden: the 8 surface items from A2, plus review `toaster-2-slot`.
- `convertAbo` over all 7,515 `abo-mapped.json` ids parsed without error.
- An end-to-end synthetic run went `descriptors` → `emit-selection` → `dry-run`. It used the real
  lists, catalog, roles and nominal files, with 36 synthetic fixtures of every kind and fix/fix2
  rows. Results:
  - The selection holds 267 records (212 ABO + 29 SAM + 26 fixtures, 10 fixture exclusions; 268/27/9
    before the third pass).
  - Generator evidence passed the dry-run `scale_evidence_record_mismatch` binding.
  - The hob is `mount_overridden` floor → surface.
  - The island hood is blocked by `origin_rule_missing` (ceiling has no rule yet).
  - Openings get `role_unsupported`.
  - Second pass, with the real handoff copied read-only and synthetic measured primary/image facts
    for the fixtures: no fixture is blocked on provenance, appearance or front; 27 fixtures pass
    every check, including the 6 synthetic panel radiators (outer width now matches). Third pass:
    the island hood is quarantined (not selected; still `origin_rule_missing`), so no selected
    fixture blocks the bundle; openings stay `role_unsupported`. ABO/SAM rows without measured facts show only
    measurement blockers (`primary_missing`, `images_not_distinct`, ABO `mobile_missing`, SAM
    `source_photo_uninspected`), not provenance blockers.

## Limits and open points

- No real asset or server manifest was read; tests use synthetic rows copied from the observed shapes
  in §1. Only one real fixture row shape (the T22 panel) was available. The other kinds' parameter
  names are unknown, so an unexpected size-like key stops the owner run, and the mapping then needs
  extending.
- Observed panel row: `length_mm` 600 but `dims_m` width 0.68. Resolved by the orchestrator decision:
  radiator width bases use the declared outer width; the 600 mm body value stays in `params`.
- **Reading of "gen_fixture.py defaults" (for reviewers):** gen_fixture.py was not read. The
  "generator's fixed nominal size" for an axis without a size parameter is taken from the processed
  manifest's declared `dims_m`, and radiator widths likewise. On those axes the scale basis therefore
  equals the declared dimensions, so the gate's `scale_basis_mismatch` check is trivially satisfied
  there; the meaningful check on those axes is `primary_dimensions_mismatch`/`primary_scale_mismatch`
  (inspector-measured bounds against the declared size, 5 % / 5 mm). Every such axis is listed in the
  evidence record's `defaults` with its provenance, and the converter prints how many records use it.
  If gen_fixture.py's constants become available, they should replace these declared values.
- Reviewed constants not present in the inputs but required URL fields of the schema (accepted by
  the orchestrator, third pass): the Creative Commons deed URLs per licence id, the ABO dataset page
  as ABO `sourceUrl`, `https://renoda.app/` as `sourceUrl` of Renoda CC0 items, the CC0 deed as the
  fixture generator `termsUrl`, `https://fal.ai/models/fal-ai/sam-3/3d-objects` as the SAM generator
  `termsUrl`, and the fixture licence `changes` text "Generated geometry; no third-party assets.".
- Remaining blockers after measurement: SAM source photos (one local render only), SAM rows missing from
  `sam3d-sources.json` (no provenance), opening fixtures (CV2-04), the 53 ABO budget failures.
  05d must build and gate the worker mobile derivatives.
- `range_hood` styles other than `island`/`chimney`/`wall` are unknown until the real manifest is
  seen; an unexpected style stops the owner run (fail-closed) and needs a reviewed mapping update.
- The runbook command blocks were updated but not executed (no server access in this task).
- The island hood stays quarantined until a ceiling origin convention is attested by A. The excluded
  door/window names are derived by kind, and the exact counts are enforced. Their
  literal names must be reviewed against the real manifests after the owner run.
- A new committed-tree bundle must be built and its provenance recorded before owner execution. The
  historical 2026-10-24 digest has no `descriptors` subcommand.

## Orchestrator verification (Claude, 2026-10-25)

Added the observed `slim` range hood style (wall) — the reviewed style list missed it (`range-hood-slim-steel-600` exists on the server). `convertFixtures` was then run locally on the real fixture manifests copied read-only from the ai-server (36 base + 4 fix + 3 fix2 rows): converted without error and the enforced 36/8/2/26 selection held. Full checks: catalog-manifest 122, worker 156, typecheck, lint pass; A input hashes unchanged.
