# CV2-05a3 — Descriptor converter for A's processed manifests

ClickUp z8tj1hpghp. Follows CV2-05a/05a2 and the hardened runbook (`1501784`). The inspector needs
normalized descriptor JSONL; this part converts A's real server manifests into it. Schemas observed
read-only on the ai-server through the owner's pane on 2026-10-25 (counts/fields only).

## 1. Observed server layout (authoritative for the converter)

| Source | Manifest(s) | Files | Fields |
| --- | --- | --- | --- |
| ABO | `~/seed-abo/out/manifest.jsonl` (7,515 rows) | `out/glb/<id>.glb`, `out/mobile/<id>.glb`, `out/img/<file>` | `id`, `status` (`ok` 7,462 / `error` 53), `trianglesBefore`, `texturePxBefore`, `bytesBefore`, `bounds{min,max}` (glTF xyz), `reduced`, `bytesPrimary`, `bytesMobile`, `images[{file, sourceId}]`, `error` (all 53 are budget: "Could not simplify asset to 25000/50000 triangles" or "primary N bytes > budget") |
| Fixtures | `~/seed-fixtures/manifest.jsonl` (36), `manifest-fix.jsonl` (4), `manifest-fix2.jsonl` (3) | base `out/<name>.glb`, `out/<name>-studio.png`, `out/<name>-room.png`; fix2 files in `out-fix2/` | `name`, `kind`, `params` (generator parameters), `triangles`, `dims_m` [w, d, h], `glb_kb`, `mount` (incl. `opening`), `licence` |
| SAM 3D | `~/seed-sam3d/manifest.jsonl` (33), `manifest-fix.jsonl` (7) | `out/<name>.glb`, `out/<name>-studio.png`; `in/` holds raw generated GLBs (not photos) | `name`, `triangles`, `dims_m` [w, d, h], `target_m`, `deviation{width,depth}`, `mount`, `glb_kb`, `slug`, `source` |

No mobile GLB exists for fixtures or SAM; SAM has one local image (studio render) — its source photo
is only a remote URL in `sam3d-sources.json`.

## 2. Converter (`descriptors` subcommand of the existing bundle CLI)

- Runs in the same hardened container (runbook §4 mounts: assets `:ro`, manifests mounted read-only
  under `/data/control/manifests` from the three manifest locations, output to the per-run `/work`).
  Reads only the listed manifests; writes `abo-descriptors.jsonl`, `fixtures-descriptors.jsonl`,
  `sam3d-descriptors.jsonl`, `fixture-sources.json`, `fixture-fixes.json`, `generator-params.json`
  (all 0600, `wx`).
- Precedence: fixtures `fix2` > `fix` > base by `name`; a fix2 row's files resolve to `out-fix2/`. SAM
  `manifest-fix` > base by `name` (files in `out/`). Conflicting duplicates within one file → error.
- Status mapping (explicit, tested): ABO `ok` → `ok`; ABO `error` whose message matches the two
  budget patterns → `budget_failed`, other errors → `unknown`. Fixtures present in the effective
  manifest → `ok`. SAM status from `sam3d-sources.json` (`ok`/`review`) by name; absent → `unknown`.
- Paths: POSIX, relative to `/data` (`abo/glb/<id>.glb`, `abo/mobile/<id>.glb`, `abo/img/<file>`,
  `fixtures/out/…` or `fixtures/out-fix2/…`, `sam3d/out/…`). Missing roles get an explicit
  `missing-mobile/…` path so the record blocks (no substitution).
- Images: ABO all listed `images` (role `catalogue_photo`, licence CC BY 4.0 Amazon.com); fixtures
  studio + room renders (role `studio_render`/`room_render`, CC0 Renoda); SAM studio render only
  (the remote source photo is recorded as provenance, never fetched).
- Scale basis: ABO `source_model_extent` from `abo-mapped.json` `ext`; fixtures `generator_params`
  from `params` (+ `dims_m` as declared dimensions) written to `generator-params.json`; SAM
  `approved_nominal` from `packages/catalog-manifest/data/sam3d-nominal-dimensions.json` (A's
  `target_m` is recorded as A's target, not as the approved basis).
- Mount: from the manifest (`opening` → role check blocks unless CV2-04), SAM via 05a2 override rule.
- No network, no asset reads beyond existence (the inspector measures files later), deterministic
  ordering, counts printed (records per source/status), no raw absolute paths in output.

## 3. Expected blockers to report (not fixed here)

SAM: only one local image (needs A to place licensed source photos next to the renders) and no
mobile GLB; fixtures: no mobile GLB; opening-mount fixtures (doors/windows) are CV2-04; 53 ABO budget
failures are quarantined. The seed stays not admissible until A supplies SAM photos and the mobile
question is decided (A produces mobile derivatives, or the importer builds them with the worker's
`buildMobileDerivative` in 05d).

## 4. Tests and runbook

Unit tests with synthetic manifest rows copied from the observed shapes (precedence, status mapping,
paths, missing roles, scale bases); bundle rebuild + smoke; runbook §1/§4 updated with the exact
`descriptors` command and mounts (read-only manifests), then the existing `inspect` steps. No server
action by Codex.

## 5. Fixture kind → category mapping and selection (orchestrator decision, 2026-10-25)

Observed 36 base fixtures (+ fix/fix2 overrides). Mapping by `kind` (and `params.style` where noted):

| kind | category | mount used |
| --- | --- | --- |
| panel_radiator | petek | wall |
| towel_radiator | havlupan | wall |
| combi_boiler | kombi | wall |
| water_heater | termosifon | wall |
| shower | dusakabin | floor |
| range_hood | davlumbaz | wall; `style: island` → ceiling |
| hob | ocak | manifest `floor` → role default `surface` (05a2 A2, `mount_overridden`) |
| kitchen_unit | mutfak-dolabi | `style: base`/`tall` → floor, `style: wall` → wall |
| door | kapi | opening (CV2-04) |
| window | pencere | opening (CV2-04) |
| oven (builtin-oven-60) | firin | front built-in (CV2-09c) |

Fixture selection = all effective fixtures **except** the 8 door/window fixtures (opening role, CV2-04,
consistent with the owner's perde decision) and `builtin-oven-60` (front built-in, CV2-09c): 27
selected, recorded in the selection with these reasons (explicit names; mismatch fails). Unknown kind →
error. Declared dimensions come from `dims_m` [w, d, h]; the scale basis is `generator_params` from
`params` (lengths in mm where present; kinds without size params, e.g. combi boiler, use the generator's
fixed nominal size recorded with provenance "gen_fixture.py defaults").

Implementation notes (orchestrator decisions, 2026-10-25, after the first implementation pass):

- Size-less axes: an axis without a size parameter takes the declared `dims_m` value, recorded per
  record as `defaults: [{provenance: "gen_fixture.py defaults", axes}]` (gen_fixture.py itself is not
  read; reviewers should treat these axes as declared, not independently derived).
- Radiators: for `panel_radiator` and `towel_radiator`, `length_mm`/`width_mm` describe the panel body,
  not the outer bounds (valves/brackets extend them). The width basis is the declared `dims_m` width
  with provenance "gen_fixture.py outer size (body param excludes fittings)"; height and other params
  stay params. No allowance is invented.
- Provenance: `descriptors --handoff <CV2-03-assets-handoff.md>` hashes the handoff and emits, for every
  record, model provenance/licence (ABO CC BY 4.0 "Amazon.com — Amazon Berkeley Objects, CC BY 4.0,
  düzenlendi", changes "optimised; mobile derivative"; fixtures the manifest `licence`, generator
  gen_fixture.py / renoda/blender:4.2.3; SAM the input photo licence/author/URL from
  `sam3d-sources.json`, generator fal-ai/sam-3/3d-objects), front +Z and an appearance/mount-origin
  attestation quoting the handoff "Conventions verified" bullets, all referencing the handoff sha256.
  Image licences: ABO photos CC BY 4.0 Amazon.com; fixture/SAM renders CC0 Renoda.

- Island hood: `range-hood-island-steel-900` is excluded from the selection by explicit name (reason
  "ceiling origin convention not attested in A's handoff; revisit when confirmed"). Its island →
  ceiling mount is kept so the record is reported (quarantine), not selected. Fixture selection is
  therefore **26** (36 − 8 openings − `builtin-oven-60` − island hood) and the seed selection 267
  (212 ABO + 29 SAM + 26 fixtures). A missing name, a different kind for a named row, or the named hood
  not resolving to ceiling fails with `fixture_selection_mismatch`.
- Provenance URL/terms constants in `descriptor-provenance.ts` accepted by the orchestrator.

## 6. Mobile derivatives (owner decision, 2026-10-25)

Fixtures and SAM have no mobile GLB: the **worker builds them** during seed rollout (05d) with its
existing `buildMobileDerivative` (same code that produced ABO's mobile files). The converter marks such
records `mobile: { derivation: 'worker' }` instead of a missing path; the gate accepts that marker only
for `renoda-fixture` and `renoda-sam3d` (never ABO, whose mobile files exist) and still enforces every
primary check. 05d must run the derivation, measure the result against the mobile limits and block the
seed write if any derivation fails. A mobile file that exists is still measured and gated normally.

Implementation note: the marker is emitted only for fixtures/SAM; the descriptor schema and the gate
both reject it for ABO, whose mobile role keeps its own front +Z attestation and is measured normally.
