# A-09 — gated final A manifest for B (spec)

Worktree `/Users/ulasctmac/projects/keyif-mobile-m8` (feature/mobile-m8). This is the input B's 05a5
adapter consumes (`keyif-catalog-v2/docs/tasks/catalog/CV2-05a4-a04-origin-policy.md`, `CV2-05a*`).
A owns asset production and manifest data; B owns the gate and importer. Nothing is uploaded to R2 or
written live.

## Inputs (all existing, hash-pinned)

| Input | What it provides |
|---|---|
| A-04 cohort v4 (`~/catalog-assets/a04-20261024/pilot-v4`) | origin translation lineage |
| A-08b pilot-v5 | the 2 omitted pilot items |
| A-06 final A-01 (`~/catalog-assets/a06-20261025/results-v1`) + A-08b supplemental A-01 | final primaries and mobiles |
| A-07 (`~/catalog-assets/a07-20261025/render-v1`) + A-03 cohort renders | exact-hash evidence |
| A-08a reconciliation JSON | per-ID facts and conflicts |
| A-05 / A-05b / A-05c | texture modification lineage; A-05c lands first |
| A-08d | experimental vanity glass output |
| Owner decisions | `A-03-root-visual-review-2026-10-24.md` (3 SAM drops); `A-08-owner-decisions-2026-10-26.md` (SAM nominal = A-02 fit, drop abo-B07B4Z9BS4, clock brand removal) |
| A-07 root visual ledger | `A-07-root-visual-review-2026-10-25.json` |
| B snapshots | `assets/sam3d-sources.json`, `abo-mapped.json`, `abo-families.json`, `seed-curated-abo.json` (read only) |

## Part 1 — A-09a: SAM source photos as local files (prerequisite)

B's gate needs ≥2 distinct images with short edge ≥800 px and complete licence data. A SAM item today has
only its studio render locally; the source photo is a remote URL.

- For each admitted SAM item, download the exact public source photo listed in
  `sam3d-sources.json`: an Open Images S3 URL (CC BY 2.0, with author) or the ABO image (CC BY 4.0,
  credit Amazon.com).
  - Write it to a new server directory, `~/catalog-assets/a09-20261026/sam-photos-v1/<name>/source.jpg`,
    and record sha256, width, height, URL, licence, author and retrieval time.
  - Do not edit the photo. Logo-painted model **inputs** are a separate artefact. If the painted input
    still exists locally or on the server, record it too, with `changes: "brand logos painted out"`.
    Otherwise record that it is not retained.
- Images must have a short edge of at least 800 px and two distinct sha256 values (source photo +
  studio render). Report every item that fails; never upscale or substitute.
- Fetch only those public URLs; no other network access. Downloads are read-only from public datasets.

## Part 2 — A-09b: the final manifest

Write `~/catalog-assets/a09-20261026/final-manifest-v1.jsonl` plus `SUMMARY.json` and a hash-pinned
input list. Commit a copy of the JSONL (or a hash) under `docs/tasks/mobile/`. Each record
(`schemaVersion: 1`) has these fields:

- **Identity:** `sourceId`, `source` (`abo | renoda-fixture | renoda-sam3d`), `modelId`, `upstreamItemId`
  (ABO), `familyKey` (ABO from `abo-families.json`; do not re-normalise beyond NFC).
- **Status:** `status: accepted | rejected | quarantined`, with `reasons[]`:
  - `owner_drop_visual_hold` for toaster-2-slot, fan-pedestal, sink-kitchen-steel and abo-B07B4Z9BS4;
  - binding quarantines for doors, windows, the built-in oven and hobs;
  - any unresolved gate stays `quarantined` with its reason, never silently accepted.
- **Classification:**
  - `categorySlug`: rule below.
  - `mount`: FLOOR→`floor`, WALL→`wall`, CEILING→`ceiling`. The SURFACE hint from the A-04 rationale
    becomes `surface` **only** for categories B's `category-roles.json` marks surface. Otherwise use
    the A-04 anchor.
  - `role: object`.
- **Origin:** `originPolicy: editor_bbox_bottom_center`, with the A-04 receipt path and sha256.
- **Primary:** the final primary `{path, sha256, bytes, triangles, maxTexturePx, bounds}`, taken from the
  final A-01 receipt. Re-hash the file at build time.
- **Mobile:** `{…}` or `null` with `mobileMissingReason` (`BOUNDS_DRIFT` for abo-B0857JPHNF,
  `MOBILE_DERIVATIVE_FAILED` for toilet-close-coupled). Never copy the primary into mobile.
- **Images:** `[{path, sha256, width, height, role, licence, author, sourceUrl, changes}]`:
  - ABO: the catalogue photos from `~/seed-abo/out/img` listed for that model;
  - fixtures: the studio and room renders;
  - SAM: the source photo from A-09a plus the studio render.

  Report records with fewer than 2 distinct sha256 values. B's rehearsal found 43 ABO items with
  duplicate photos; do not hide this.
- **Dimensions:** `dimensions {width, depth, height}` in metres. Axis mapping is x→width, z→depth,
  y→height, from final bounds. `scaleBasis` depends on the source:
  - ABO: `source_model_extent`, from `abo-mapped.json` `ext`;
  - fixtures: `generator_params`;
  - SAM: `approved_nominal` = A-02 `target_dimensions`, per the owner decision of 2026-10-26.
    Record that it is a generated nominal, not a manufacturer measurement.
- **Licence:**
  - model licence id, terms URL, attribution text;
  - ABO: CC BY 4.0, "Amazon.com";
  - fixtures: CC0, Renoda;
  - SAM: endpoint provenance (`fal-ai/sam-3/3d-objects`; Meta SAM licence and fal terms links from
    `A-SAM-provenance-sources-2026-10-26.md`), recorded separately from the photo licence.
- **Modifications:** `[{kind, receipt, note}]` covering A-04 translation, A-05/A-05b/A-05c texture
  edits and A-08d glass blend (vanity only, after promotion).
- **Evidence:** `receipts {a01, a03[], a04, a06}` with paths and sha256; `visual {state, ledger}` from the
  root ledgers (A-03 2026-10-24, A-07 2026-10-25, A-08d).

### Category rule

- Default: A's source-photo-reviewed `category_slug` from the A-01 metadata.
- For the 10 `category_review_vs_sparse_metadata_conflict` IDs, keep A's reviewed category and list the
  B mapped slug alongside it.
- For the 3 IDs B froze as curtains (abo-B073P1RDKL, abo-B075HXBCKQ, abo-B075YLTF7Q), A reviewed them as
  artwork. Keep `tablo` and flag `b_curtain_exclusion_conflict`. The root confirms visually before the
  build.
- Categories missing from B's canonical leaves (e.g. `kirlent` before the B decision) stay as they are
  and are flagged. B approved kirlent.

### Vanity promotion (A-08d)

abo-B07B4SC2KW uses the A-08d experimental primary (sha 0f1c8ba8…), its A-01 mobile and its A-08d
render only after these checks:
- the experiment receipt chain verifies;
- the only raw difference from the A-06 primary is the two materials' `alphaMode` MASK→BLEND plus the
  consumed padding byte;
- the root visual pass is recorded (`A-08d-root-visual-decision.md`).

Otherwise keep the A-06 primary and set status `quarantined` with reason `glass_invisible`.

### Gates the builder enforces (fail closed per record, never globally silent)

Every file is re-hashed. In addition:
- triangles ≤50,000;
- texture ≤2048 px;
- primary ≤5 MiB;
- mobile ≤25,000 triangles / ≤1024 px when present;
- origin residual ≤1e-4 m from the final bounds (preserve tolerance) or ≤1e-6 m (translate);
- dimensions match the final bounds;
- for SAM, scale-basis consistency within B's 5% / 5 mm (A-02 targets vs final bounds);
- licence complete for the model and every image;
- `visual.state == pass` for accepted records.

Each failure moves the record to `quarantined` with a reason code. `SUMMARY.json` reports counts per
source, status and reason, plus input hashes.

## Implementation and run

- A builder `tools/catalog-assets/build-a09-final-manifest.py` with focused tests (synthetic fixtures for
  each gate and each special case).
- A small read-only A-09a fetcher with tests (URL allowlist: Open Images S3 host and ABO image host only).
- Codex prepares both; the root reviews and runs them on the server in new directories only.
- No R2 upload, no live DB, no B worktree edits.

## Binding architect amendments (independent review 2026-10-26: GO with mandatory amendments)

**M1. A's own schema.**
- The record schema is `schema: "keyif.a09-final/1"`, not CatalogManifest v1.
- Ship a field-mapping table for B's 05a5 covering:
  - status vocabulary: A accepted/rejected/quarantined vs B ok/review/budget_failed/unknown;
  - `familyKey` raw → B's opaque `abo:family:<32hex>` (B derives it);
  - `originPolicy`, `mobileMissingReason` and `selectedSeed`.
- Licence ids are SPDX (`CC-BY-4.0`, `CC-BY-2.0`, `CC0-1.0`). The licence object carries `changes`,
  `author` and `sourceUrl`.
- `scaleBasis` carries `values` and `evidenceSha256`; the evidence file is listed in `sourceArtifacts`
  with its `kind`.
- Images carry `bytes`. Roles are exactly `catalogue_photo | source_photo | studio_render | room_render`.
- Front `+Z` and appearance are attestations with the evidence sha.
- **All paths are relative to declared roots;** no absolute paths.

**M2. Universe and selection.**
- Emit all 285 A-08a IDs exactly once, each with a status and reason. This includes the SAM items
  without an A-02 fit, the replaced B0754KHKCX and the legacy failure.
- Emit a selection diff against B's 267 (212 ABO, 29 SAM, 26 fixtures): the SAM items A doesn't
  produce, the 2 hobs A quarantines, and the island hood and B0754K96NT that A adds. A reports this;
  B and the owner revise the selection.

**M3. Curtain conflict.** abo-B073P1RDKL, abo-B075HXBCKQ and abo-B075YLTF7Q are `quarantined` with
`b_curtain_exclusion_conflict` until B changes its policy. B's `validateSelectionPolicyCandidates`
would otherwise fail the whole ABO set.

**M4. SAM photos.**
- **Pending owner decision.** The source photos had brand logos painted out before generation, and the
  painted inputs are not retained. Publishing unedited photos would reintroduce brand marks.
- Until decided, SAM image sets are not built from fetched photos, and SAM records are `quarantined`
  with `sam_image_set_pending`.
- If fetching is approved later:
  - https only;
  - exact hosts only: `open-images-dataset.s3.amazonaws.com`, `amazon-berkeley-objects.s3.amazonaws.com`;
  - no redirects outside the allowlist;
  - a size cap, a JPEG magic check and a pixel limit;
  - exclusive writes;
  - licence and author copied verbatim from the hashed `sam3d-sources.json` and verified against
    official Open Images metadata;
  - a root check for people and brands.

**M5. Fail closed explicitly.**
- abo-B0857JPHNF and toilet-close-coupled are `quarantined` with `mobile_missing`.
- washer-front-white has no A-02 target, so it is `quarantined` with `scale_basis_missing`.
- **Clock:** accepted only with an A-05c new primary + new mobile + new render + visual pass at the
  new hash. Otherwise it is `quarantined` with `visible_brand_mark`.
- **Vanity:** also verify that the A-08d mobile is BLEND.
- Derive the category-conflict IDs from the A-08a JSON (9), not from a count in the text.
- A visual pass counts only if the ledger entry's hash equals the final primary sha256. Report the
  expected `visual_not_checked` quarantine count up front (A-08a: 76).
- `surface` mount applies only when that category's role `mounts` include `surface`.

**M6. Scale evidence.**
- **SAM:** emit the A-02 values file in B's `ScaleEvidenceInputSchema` (`approved_nominal`) shape for B
  to adopt in place of the old market averages in `sam3d-nominal-dimensions.json`.
- **Fixtures:** `params` precedence is fix2 > fix > base, with B's rules for defaulted and outer-size
  axes.

**Notes.**
- Turkish names don't block: the owner relaxed M12, and B derives names.
- **Duplicate ABO photos:** A-08a shows 214 ABO items with ≥2 distinct photos at ≥800 px, while B's
  rehearsal found 43 failures. Produce a per-ID crosswalk to B's list and state the exact photo-list rule.

## Owner directives (2026-10-26 14:50) — override M3, M4 and the quarantine-by-policy parts of M5

1. **SAM image sets.**
   - Each admitted SAM item gets a second image: a Renoda-generated **room render** (`room_render`,
     CC0-1.0, Renoda), produced like the fixture room renders. It is made by a separate task, A-09c,
     with the headless Blender image and no paid calls.
   - The original source photo is **not** published. It stays in provenance only (URL, licence and
     author verbatim from `sam3d-sources.json`, `changes: "brand logos painted out of the model input"`,
     painted input not retained).
   - Until A-09c lands, the builder takes the room render path/hash from the A-09c output when it is
     present. Otherwise the record is flagged `sam_room_render_pending`.
2. **Do not drop products for policy or metadata conflicts.** Validation runs and every conflict is
   **reported**, but a record is not moved out of `accepted` because of:
   - the B curtain exclusion (the 3 tablo IDs);
   - category-metadata conflicts;
   - selection differences;
   - a missing mobile, where the record carries `mobile: null` + reason and B decides;
   - `visual not_checked` where an earlier root visual review covered the same final sha. The A-03 root
     review of 2026-10-24 covered all rendered candidates. Bind it by hash where it matches; otherwise
     flag the record for root review and don't drop it.

   Each such record carries `flags[]` with a code and detail.

   `quarantined` is reserved for genuine asset or legal failures: a gate breach (triangles, texture,
   bytes, origin, dimensions/scale outside tolerance), a broken hash or lineage, a missing licence,
   a visible brand mark, an excluded binding (openings and built-ins). Owner drops are `rejected`.
3. `SUMMARY.json` and a human-readable `A-09-final-manifest-report.md` list every flag and quarantine
   by code with IDs, so the root can report them to the owner and to B.

## Independent code review (2026-10-26 15:20): GO for the builder; scale basis decision pending

- **Real-input probe.** The builder assembled all 285 records; every lineage chain verifies. 44/44 tests
  pass.
- **SAM scale (needs an owner decision).** A-02 targets cannot be met on every axis by a uniform fit:
  10 of the 15 SAM finals miss 5% / 5 mm.
- **Fixture scale.** 9 fixtures miss 5% / 5 mm, because the generator params exclude brackets, valves
  and frames: T11 radiators, towel radiators, shower corners, water heaters, the combi boiler.
- **Fixes for Codex %2 (do now):**
  1. Catch `AttributeError` per record in `attempt` and `main`, so a malformed object quarantines that
     record instead of crashing the run.
  2. A texture-modification receipt must also be `status`-ok and `terminal`, with
     `raw_comparison.pass` and `typed_data.pass`.
  3. Assert that the mobile sha256 differs from the primary sha256.
  4. The clock lineage uses a root-prefix check (`a05c-20261026/…`), not a substring test. A-05c v2
     has landed: final primary `81b1649b…` at `~/catalog-assets/a05c-20261026/inspection-v2/…`. Take
     the exact paths from `~/catalog-assets/a05c-20261026/render-v2/final-manifest-v2.jsonl`. Wire it
     in as the clock's final primary/mobile/render, with the root visual pass from
     `A-05c-clock-brand-task.md` "Root run v2".

## Owner decision on scale basis (2026-10-26 15:25) — implement now (Codex %2)

For `renoda-sam3d` and `renoda-fixture` records:
- `dimensions` = the final primary's measured bounds from its final A-01 receipt, rounded to 1 mm
  (x→width, z→depth, y→height).
- `scaleBasis = {kind: "approved_nominal", values: <same mm values>, evidenceSha256: <final A-01 receipt
  sha256>, basisNote: "owner-approved 2026-10-26: product dimensions = final model measured size"}`.
- Record A-02 `target_dimensions` (SAM) as `referenceDimensions.a02Target`, and the generator params
  (fixtures) as `referenceDimensions.generatorParams`.
- The 5% / 5 mm check then compares the final bounds with the basis. Keep it; it must pass for these
  records unless a real mismatch exists.
- washer-front-white no longer needs an A-02 target. It gets the same measured basis, so remove the
  `scale_basis_missing` quarantine when its final receipt exists.
- ABO stays `source_model_extent` as before.
- Report the SAM and fixture changes in the report as information.

## Root run (2026-10-26 16:05)

- **Inputs:** pack `control-v1/build-inputs.json` (sha256 60b2e0c1…; generated by
  `tools/catalog-assets/build-a09-inputs.py`), builder f51e3819… staged in `tools-reviewed-v1`. A-09c room
  renders: 16/16, root visual pass. A-05c v2 clock: visual pass.
- **Output:** `~/catalog-assets/a09-20261026/final-v1` (COMPLETED marker; manifest sha256 0ae2cb32…).
  The committed report and hashes are in `docs/tasks/mobile/A-09-final-v1/`.
- **Status:** 285 records; **accepted 254**, quarantined 27, rejected 4.
  - Quarantined: 11 excluded bindings (doors, windows, built-in oven, hobs), 14 SAM items whose A-02 fit
    failed (never prepared), the replaced predecessor abo-B0754KHKCX and the legacy failure
    abo-B07WBYQQ8F.
  - Rejected: the owner drops (toaster-2-slot, fan-pedestal, sink-kitchen-steel, abo-B07B4Z9BS4).
- **Flags (reported, not dropped):**

  | Flag | Count | Note |
  |---|---:|---|
  | category_missing_from_b | 42 | SAM and fixture slugs not in B's canonical leaves; B maps kinds to categories |
  | b_mapped_category_difference | 31 | |
  | selection_difference | 23 | |
  | sam_room_render_pending | 17 | all on non-accepted SAM |
  | image_set_pending | 14 | |
  | category_review_vs_sparse_metadata_conflict | 10 | |
  | mount_policy_conflict | 6 | |
  | b_curtain_exclusion_conflict | 3 | |
  | mobile_missing | 2 | |

- **Visual:** no accepted record is `visual_not_checked`.
