# CV2-05f — Bulk automated ABO catalogue pipeline (numeric gates only)

ClickUp z8tj1hpghp (subtask 4). Date 2026-10-27, base `5795212`. Status: **spec revised after the independent architect
review (`CV2-05f-architect-review.md`, APPROVE WITH CLARIFICATIONS); F1–F19 are folded in (table at the end) and the owner
answers of 2026-10-27 are recorded. Nothing here has run, nothing is committed, no code was changed.** Docs only. It does not
touch `apps/api/src/products`/catalog code (CV2-03c is in progress there), `CV2-05b-seed-import-plan.md`,
`CV2-05v-product-variants.md`, `CV2-03-assets-handoff.md` or `docs/tasks/catalog/assets/`. A's tools in
`keyif-mobile-m8/tools/catalog-assets` were read only.

**Owner decision (2026-10-27, "evet, bu planla ilerle", recorded at the end of CV2-05b):** run A's reviewed pipeline in
bulk and automated on the ai-server for the remaining ABO catalogue (~7,500). Numeric gates only; passing items are
admitted, uploaded to Cloudflare R2 and published ACTIVE; failing items stay quarantined and are reported; a random
sample goes on a private phone contact sheet; no paid API, server time only.

Reads (all verified on 2026-10-27): `CV2-05-seed-import.md`, `CV2-05-source-inventory.md`, `CV2-05a-manifest-gate.md`,
`CV2-05a3-descriptor-converter.md`, `CV2-05a4-a04-origin-policy.md`, `CV2-05a5-final-manifest-adapter.md`,
`CV2-05a7-sam-hob-completion.md` (+ validation), `CV2-05b-seed-import-plan.md`, `CV2-05v-product-variants.md`,
`CV2-05f-architect-review.md`, `tools/catalog-cv2/*`,
`packages/catalog-manifest/src/{a09-final,a09-adapter,a09-supplement,gate,schema,selection-r3,selection-policy}.ts` and
`data/*`, A's `README.md`, `prepare.mjs`, `normalize-origin.mjs`, `run-a04-pilot.py`, `run-a06-final-a01.py`,
`build-a04-cohort-contracts.py`, `build-a09-final-manifest.py`, and A's task docs (`A-01`, `A-01-progress`, `A-03-root-visual-review`,
`A-04-cohort-task`, `A-04-cohort-v4-results`, `A-04-editor-origin-compatibility`, `A-09-final-manifest-mapping`,
`A-to-B-final-manifest-handoff`, `A-to-B-origin-convention-note`).

> **Note (2026-10-29, server run): replacement worker image.** The pinned worker image `sha256:84202a62…` (commit e1190a9 build) was pruned from the ai-server by a later deploy. The runs use a rebuild of e1190a9
> (`renoda/cv2-05f-runtime:e1190a9-rebuild`, id `sha256:a1b959f9…`, label `org.opencontainers.image.revision=e1190a9fed86`) whose `/app/worker/dist/glb.js` is byte-equal to the pinned `0efd1ec8…b5a9`. A's receipt and tools
> still name the old id (they hard-code it), so it is only a lineage label; `run-cv2-05f.py` runs containers by the new full id and `preflight` fails closed on the id, the revision label, the in-container `glb.js` sha256 and the export list.
> Not pinned by id any more: the rest of the image (base-image patch level, dependencies other than `glb.js`). Details and tests: `CV2-05f2-server-run.md`.

## 0. Summary of the design and the three things that are not obvious

1. **Reuse A's pinned tools unchanged; replace only the human gates with numeric ones; new runners with one driver.** A's
   wrappers cannot be reused: `run-a04-pilot.py` has `COHORT_MAX = 300`, a hard-coded source-tree allowlist and a
   hand-approved contract file; `prepare.mjs` writes `results.jsonl` only at the very end of a run and refuses an
   existing output directory, so a run is not resumable inside itself; `build-a09-final-manifest.py` pins a 285/267
   universe. We therefore do what 05a7 did: B-owned runner and builder in `tools/catalog-cv2/`, calling the pinned
   CLIs directly in hardened containers, in **shards**, driven by a **single `drive` command** that verifies the SUMMARY
   chain itself (§3.3, F9) instead of about 150 hand-pasted blocks.
2. **The only A gate that has no numeric equivalent is the visual front/appearance review (G1/G2 in A and in 05a7).** It is
   replaced by (a) a numeric front screen with a consensus-sign policy, (b) category-relative scale and mount screens applied
   at S5, and (c) a **post-run owner sample** with blocking/soft defect classes and pre-computed decision rules. The strict
   gate is **not** loosened: `evaluateGate` gets a `profile` option, default `'strict'`, and `'bulk-abo-1'` applies only to
   the additions bundle's records; the acceptance proof is that the strict run over final-v1 + supplement + selection-r3
   still yields `report.json` with the pinned sha `7c15cbcd…dde9` (§6, 05f1b, F1).
3. **Families (owner Q1, answered: variants).** The ~7,300 remaining ABO models fall in 4,559 new families plus 717 non-curtain
   siblings of the 212 seeded families (details §1.2). The owner decided that siblings become **variants of their family**
   through 05v (family-member products; `CV2-05v-product-variants.md`), not one representative only and not ~7,000
   separate cards. Delivery is therefore **anchors first, siblings later**: the 05f import creates one ordinary product per
   family (the *anchor*, 05b's one-model-per-family invariant stays valid) and the siblings are attached by 05v's
   `FAMILY_ATTACH` batches after 05v-1/2/5/6 exist. All 7,299 models run through S1–S6 in the same pass so the siblings are
   ready; only the import is staged (§4.4).

## 1. Source: the exact ABO set

### 1.1 What exists (verified in the repo; server facts from CV2-05a3/05a4/05a7 and A's docs)

| input | value | where verified |
|---|---|---|
| `assets/abo-mapped.json` | 7,515 unique ids, sha256 `0cfd7fb1154101e6a4500e1bae71fdafc9f657ea35c9741bd1f203b5f4492da6`; fields `id`, `item_id`, `slug`, `pt`, `name`, `images` (3–12 ids), `path`, `ext` [x,y,z] m | local file (counted now) |
| `assets/abo-families.json` | 4,779 families, 7,515 members, no model in two families, no family with mixed categories (checked now); sha256 `9c937870a06b6b4514bc6a2fa18e71b3fb62a344c79cf74b2e5228de01e462ec`. Family sizes: 3,437 singletons, max 21 | local file |
| server processed set | `~/seed-abo/out/manifest.jsonl` (7,515 rows: 7,462 `ok`, 53 `error` budget failures), `out/glb/<id>.glb`, `out/mobile/<id>.glb`, `out/img/<id>-1..4.jpg` (1200 px), ~22 GB total | handoff `CV2-03-assets-handoff.md`, 05a3 §1 |
| A's repair of the 53 | `~/catalog-assets/a01-20261023/retry53-results-v1/run-01`: 35 `numeric_pass`, 17 `topology_quarantine`, 1 `validation_failure` (B07Q3WM678, `BOUNDS_DRIFT`); 19 of the valid primaries have `mobile: null` | `A-01-progress.md` |
| A final-v1 | 285 records = 216 ABO + 36 fixtures + 33 SAM (A-09 mapping doc); manifest sha `0ae2cb32…1f0f`, COMPLETED `acd6ee7d…379b` | 05a7 pins, 05b §2.1 |
| frozen seed | `selection-r3.json` sha `7e78ed6c…c9fc`: 267 = abo 212, fixtures 27, SAM 28 | `A09_REVIEWED_PINS` in `selection-r3.ts` |
| role table | `data/category-roles.json` raw sha `2eb2704c…6fd9`, 97 leaves; all 46 ABO slugs present; only ABO slug with a non-`object` role is `perde` (opening; 17 models, 14 outside A's set) | counted now |

**Pre-A-04 caveat that shapes the whole chain.** The server's `~/seed-abo/out/glb` primaries are the pre-A-04 files:
ABO floor items bottom-centre, wall items centred on the back face. The editor and B's gate now require
`editor_bbox_bottom_center` for every mount (CV2-05a4). A therefore ran A-04 (translation only) and A-06 (final A-01
with a new mobile derived from the normalised primary) for its 253 items. The bulk run must do the same.


### 1.2 The candidate set (derived by a pure, pinned script, never typed)

`C = {ids in abo-mapped.json} \ E`, where the **exclusion set** `E` is the union of

- every ABO `sourceId` in A's final-v1 manifest (216 ids, minus the `abo-` prefix; read from the pinned
  `final-manifest-v1.jsonl`, not from a count), and
- every ABO `modelId` in `selection-r3.json` (212 ids; must be a subset of the first set, asserted: a violation stops).

Expected size: 7,515 − 216 = **7,299** (re-verified by the architect). `E` = the 212 seeded models + 4 non-selected ABO records of
final-v1 (B0754KHKCX replaced, B07WBYQQ8F legacy failure, B07B4Z9BS4 owner drop, B0857JPHNF dropped from revision 3 for `tabure`
equivalence); it also covers the three curtain-turned-`tablo` items (they are in r3). The count is printed and compared with the
literal 7,299 only as a tripwire; the authority is the set difference of pinned inputs. Nothing ever re-processes an excluded id, so
the seed's bytes, hashes and URLs stay unchanged.

**Composition of C (computed from the repo files, checked by the architect).** 7,299 = 6,568 non-`perde` models in **4,559 new
families** (3,406 singletons, so 2,009 non-anchor siblings) + 717 non-`perde` siblings of the 212 seeded families + 14 `perde`
models (11 in new families, 3 in seeded families). Under the owner's variants decision all 2,009 + 717 siblings are processed in
the same pass; the anchors are 4,559 minus whatever fails the gates (families are admitted if any member passes).

**Dropped families (F10).** `E` removes ids, not families. B07B4Z9BS4 (owner drop, family of 2), B0857JPHNF (family of 6) and
B07WBYQQ8F (family of 4) are in families with **no seeded model**; their 9 siblings (B07B4VSTG2; B0857JYVBP, B0857JNJ51,
B0857JM2Q3, B0857JXC9D, B0857JNJ57; B07WBYQQ84, B07W6NTK71, B07W4JBRTM) would otherwise become anchors and reintroduce what the
owner dropped. S0 writes `excluded-families.json` (families of every id in `E` that is not seeded); their members are
quarantined `owner_drop_family` (reported; the owner can release them from the report). The count is asserted equal to 9 (tripwire;
authority is the set logic). The family of B0754KHKCX is a seeded family, handled as a sibling of a seeded family.

**Siblings of seeded families.** The 717 are listed in a pinned `sibling_of_seeded.json` (models whose family contains an r3 model).
They run the full chain, are never anchors (the r3 model stays the anchor), and are the only additions allowed to share a
`familyKey` with a base record (`mergeA09Additions`, §4.2).

Per-candidate **source resolution** (explicit, no globbing):

| class | rule | primary / mobile / images |
|---|---|---|
| `ok` in `~/seed-abo/out/manifest.jsonl` | normal | `out/glb/<id>.glb`, `out/mobile/<id>.glb` (kept only as a comparison reference; never imported, because it is pre-A-04), `out/img/<file>` as listed in the manifest row |
| `error` row, and `retry53-results-v1/run-01/<id>/receipt.json` is `numeric_pass` (35 minus those in E) | repaired | primary = that receipt's `primary.path` + sha256 (re-hashed), images from the original manifest row if present |
| `error` row, no passing repair (17 topology + 1 bounds + any not in A's retry) | quarantine `budget_failed` | not processed |
| slug role ≠ `object` (the 14 `perde`) | quarantine `role_unsupported` | not processed |
| family in `excluded-families.json` | quarantine `owner_drop_family` | not processed |

The candidate list is written once as `candidates-v1.jsonl` (sorted by id, one row each: id, item_id, slug, family key,
`ext`, source class, absolute server paths, sha256 of every file, bytes) and **its sha256 is pinned** in every later
command (inputs such as `candidates-v1.jsonl` and `cv2-05f-policy.json` are re-hashed before and after every stage, like the tools; F19).
A row whose file is missing or whose hash differs from the manifest row quarantines with `file_missing` /
`hash_mismatch`; the run does not stop for one item.

Category counts of the new families (non-`perde`; family counts, not models): kanepe 404, sandalye 354, koltuk 337, tablo 335, sehpa 327,
hali 272, puf 266, tabure 221, masa-lambasi 200, yatak-basligi 154, kirlent 146, yatak 143 (45 categories in total).

### 1.3 What is out of scope here

Fixtures and SAM items (done in 05a7), doors/windows/curtains/surface finishes (CV2-04, CV2-03c), stretchable products,
any fal.ai/SAM call, any regeneration of a failed model, any new simplifier (A's rule: locked-border topology failures stay
quarantined).

## 2. Stage chain and gates

All tools are A's pinned bytes (rows from `tools/catalog-cv2/cv2-05a7-tools.sha256`, re-verified on the server before
every stage): `prepare.mjs` `88f293c0…1d90`, `normalize-origin.mjs` `bbb1d7fb…7cc3`, `decode-evidence.mjs` `db7e2ca4…64c0`,
`render-evidence.py` `2000ff64…4632`, `keyif-a01-runtime.json` `5a1d3857…9e84`, `build-a09-final-manifest.py`
`f51e3819…556f` (helpers only, §4.2). Images: worker `sha256:84202a62be24fe36b0a81bcf361b4c3887b420948b411f953fe928d2f5d5d7ac`
(module `/app/worker/dist/glb.js` `0efd1ec8…b5a9`), Blender 4.2.3 `sha256:4747ba54bfa368706eb50f062e91326ad2f4e9e31d1646cd6e0187e36ab8b163`.
New B tools get their own rows in a new `cv2-05f-tools.sha256`.

Every stage reads the previous stage's `SUMMARY.json` (pinned by the driver from `STATE.json`, §3.3), writes a fresh exclusive `*-vN`
directory per shard (05a7 stage contract S4: an item that ends quarantined is an *outcome* and the stage exits 0; only
integrity/infrastructure failures exit non-zero), and never modifies an input. Items that fail a stage carry their reason
forward and skip later stages. `import_ready` stays false in every A receipt; only B's adapter + gate admit.

**Where the screens run (F5 decision).** S1–S4 depend only on files and pinned tools, never on policy. Every **policy** screen (front
verdict, scale outlier, mount defaults/geometry, category caps, perceptual image check, owner-drop families) is applied at **S5**.
Only hard rejects that need no policy happen earlier (missing file, role, budget, A's own proofs). So S3/S4 run for every S1-pass
item (cost: some items that S5 will later quarantine are processed anyway; the pilot measures this, likely 15–25%), a policy change
re-runs only S5/S6/S7, and shards stay pinned.

| # | stage | tool | what it does | numeric gate (fail → quarantine reason) |
|---|---|---|---|---|
| S0 | select + inventory | new `run-cv2-05f.py select` (pure, read-only) | §1.2 set, sources, hashes, `excluded-families.json`, `sibling_of_seeded.json`, shard plan | missing file, hash mismatch, role, no passing repair, dropped family |
| S1 | A-01 inspect | `prepare.mjs --mode inspect` | numeric facts of the existing primary (bytes preserved, mobile null) | ≤50,000 triangles, ≤2048 px texture, ≤5 MiB, finite positions, positive extents, scene + normals present (`INVALID_GEOMETRY`, `TRIANGLES`, `TEXTURE`, `BYTES`, `SCENE_NORMALS`) |
| S1f | front features | new `front-features.mjs` (worker image, pure geometry) | policy-independent feature row per S1 pass (§2.3); no verdict | decode failure only |
| S2 | contracts | new `cv2-05f-contracts.py` | builds an A-04 contract row per S1 pass with **synthetic numeric evidence** (§2.2) and the anchor from `bulk-mount-defaults.json` | none (rows are built for every S1 pass; verdicts are S5) |
| S3 | A-04 normalise origin | `normalize-origin.mjs`, one container per item | translation-only wrapper (or byte-preserve) to `editor_bbox_bottom_center`; front +Z, no rotation | A's own proof (content preservation, residual ≤1e-6 m); any extension A quarantines |
| S4 | final A-01 | `prepare.mjs --mode repair` on the S3 output | preserves the primary bytes, builds a **new** mobile (25k / 1024 px, tries 1024→768→512) | primary preserved (`primary.sha256 == input_sha256`), mobile ≤25,000 tri / ≤1024 px / ≤5 MiB, mobile bounds within A's 1e-4 m / 0.1% of the primary; mobile missing → `mobile_missing` |
| S5 | screens + manifest | new `build-cv2-05f-manifest.py` | applies the pinned policy (`cv2-05f-policy.json`) screens, builds A-shape records, per-shard + merged bundle (§4) | `scale_basis_mismatch`, `scale_outlier`, `front_suspect_flipped`, `mount_default_conflict`, `mount_geometry_suspect`, `category_cap_exceeded`, `images_near_duplicate`, licence/category rules (below) |
| S6 | B gate | existing `a09-descriptors` + inspector + `a09-dry-run` (profile `bulk-abo-1` for the additions only) | B re-measures every byte itself (A's numbers are expectations, never facts), full `evaluateGate` | all 05a/05a3/05a5 gate rules |
| S7 | sample renders | `decode-evidence.mjs` (meshopt only) + `render-evidence.py` | 3 views at 1000 px for the **sheet cards only** (§5: Parts A/B/C, flag list, sibling smoke) | A's own integrity checks (hash chain, bounds, triangles, decoded PNG) |

### 2.1 Normalise scale and origin

- **Scale.** ABO scale is `source_model_extent` from `abo-mapped.json` `ext` [x, y, z] (glTF Y-up metres → width x,
  height y, depth z), dataset-attested, not real-world (CV2-05a M2, recorded as `dataset-attested-not-real-world-size`;
  the report never upgrades it). Gate: per axis within 5% or 5 mm of the final primary bounds (`SCALE_TOLERANCE`,
  `SCALE_ABS_FLOOR_M`). A-01 repair keeps bounds within 1e-4 m / 0.1%, A-04 only translates, so a model whose
  extent disagrees with `ext` is a genuinely different file and quarantines (`scale_basis_mismatch`).
- **Plausibility screen `scale_outlier` (numeric, because `ext` can be consistently wrong).** Computed from `abo-mapped.json`:
  6 models exceed 4 m or are below 3 cm in their largest dimension (two `kanepe` at 221 m, three `hali`, one `sifonyer`), and
  56 models have a largest dimension more than 4× away from their category's median (kirlent 13, bahce-mobilyasi 24, kutu-sepet 7, …).
  Rule: the **largest** dimension is screened for **every** category (a rug's or canvas's longest side is meaningful); it must lie in
  `[median/4, median×4]` of the category's distribution (candidates ∪ seed, pinned) and in the absolute `[0.03 m, 4.5 m]`. The
  **smallest** dimension is never screened (it is legitimately near zero for the thin-by-design categories `hali`, `tablo`,
  `kirlent`). Outliers quarantine and are reported for A/owner; nothing is rescaled (owner rule "never stretch").
- **Origin.** A-04 translation only: bounds XZ centre at 0, min Y at 0. Every record declares
  `originPolicy: editor_bbox_bottom_center` (CV2-05a4). B's gate re-checks from measured bounds (`ORIGIN_EPSILON_M`
  0.005 m). A-04 rejects what it cannot prove (all glTF extensions A's reader does not retain, sparse accessors, skinned/animated
  models); those items quarantine with A's reason code.

### 2.2 Anchor/mount contract and the synthetic A-04 evidence

**Mount defaults (F6).** A's table (verified in `build-a04-cohort-contracts.py`): `CEILING = {avize-sarkit, plafonyer, tavan-vantilatoru}`,
`WALL = {ayna, duvar-aplik, duvar-rafi, duvar-saati, tablo, yazi-tahtasi, klima}`, everything else FLOOR, with a SURFACE hint recorded in
the rationale for `masa-lambasi, vazo-obje, kutu-sepet, kirlent`, and one per-item override (`abo-B07K7NYB8K`, wall-hung coat panels). B's
role table now disagrees with A's in one place: `yatak-basligi` has mounts [wall, floor] with default **wall** (owner widening 2026-10-27,
`CV2-05a7d-role-widening.md`), while A's four reviewed headboards were floor items (the reason they hit `mount_policy_conflict`); 224
candidates are `yatak-basligi`, so "default wall + quarantine on disagreement" would quarantine about 3% of the pool by construction. Therefore:

- a committed, reviewed **`bulk-mount-defaults.json`** (category → A-04 anchor → manifest mount) is the only source of the anchor, reviewed
  against A's table and the role table; default mounts over the architect's 7,289-candidate count are floor 5,756, wall 1,099, surface 318
  (masa-lambasi 255, vazo-obje 63), ceiling 130 (architect's count; recomputed by the test);
- `yatak-basligi` = **FLOOR** (A's four reviewed items and the widening decision; it is an owner-visible default and is printed on the sample
  sheet header, not a question). Surface-hint categories: A-04 anchor FLOOR with the SURFACE hint in the rationale (05a7 hob/microwave
  precedent; the builder emits `mount: surface` when the role allows only surface);
- `mount_default_conflict` therefore fires only on a **genuinely new** disagreement between the table and A's/the role's rules; the 05f1 test
  asserts the expected count is **zero** after the table, so any hit is a real finding;
- the depth screen of the first draft is **dropped** (it passed every item taller than 1.2 m and would not have caught `abo-B07K7NYB8K`).
  Replacement `mount_geometry_suspect`: per category, height and depth each outside `[P1/2, P99×2]` of the candidate distribution
  (like `scale_outlier`), plus a small committed table of category caps in `cv2-05f-policy.json` (`categoryCaps`: e.g. `sehpa` taller than
  1.1 m, `kirlent` thicker than 0.35 m; reviewed before the pilot). Its recall is **unknown**; nothing claims it catches the
  `B07K7NYB8K` class.

**Synthetic evidence (F5).** `normalize-origin.mjs` `contractReason` (verified) returns `null` only if `placement_evidence` and
`front_evidence` have `approved === true`, `source_sha256 === input_sha256`, a non-empty `reviewer`, a valid `view_receipt_sha256` and
`rationale`, `front_basis === '+Z'`, anchor equality (and a `support_parent_reference` for SURFACE). For bulk rows nobody looked at, the
builder writes exactly:

- `approved: true` **only with** `reviewer: 'numeric-gate:cv2-05f-front-features-<12 hex of the S1f tool+calibration receipt sha>'`
  (a pattern; the policy sha is deliberately not in it, so a later policy change does not rewrite S2 rows);
- `view_receipt_sha256` = sha256 of that id's **front-feature row** (S1f output, not a render receipt);
- `rationale` = a fixed text naming the screen and its pinned feature version ("numeric front features v1; no human or render review");
- the 05f1 test asserts the reviewer pattern with a regular expression, that no row can carry a human-looking reviewer, and that the
  rows pass the **pinned** `contractReason` bytes (sha-checked, not a copy). The strict profile refuses such rows (F1: `reviewer` pattern
  `numeric-gate:` is invalid evidence outside `bulk-abo-1`).

### 2.3 Front +Z without a human G1 (F3)

Facts. ABO files are glTF Y-up; the handoff states "front +Z" and A's root review looked at the front/3-4/rear views of every
evidence-rendered ABO model and found no front flip in ~216 ABO models (A-03 review 2026-10-24); A-04 never rotates ("no rotation, no
inferred yaw"), so a wrong front can only be caught, not repaired. **The ABO README contains no orientation statement** (the architect
fetched it read-only: licence, credit and "glTF 2.0" only), so there is no README check; the only evidence is A's 0 flips in ~216 models
(a 95% upper bound on the flip rate of about 1.4%) and the owner sheet. The reference set (212 seeded ABO models) has n ≥ 8 in only 6
of 46 categories (hali 9, kanepe 9, tablo 9, sehpa 8, sandalye 8, yatak 8; 51 models covering ~44% of the candidates), so a
"calibrate per category from references" screen would leave 39 categories (~56% of the candidates, including koltuk, puf, tabure,
moduler-kanepe, masa-lambasi) uncalibrated.

**Policy `numeric_front_screen_v1`** (feature extractor `front-features.mjs` in the pinned worker image; rules applied at S5):

1. **Features** per model (S1f, from the S1 primary; translation in A-04 does not change them): over triangles weighted by area, the
   normalised depth-axis centroid offset `c = (mean z − bbox centre z) / depth`, the same for the height halves (`c_top`, `c_bottom`) and an
   8-bin thickness profile along z. One JSON row per id; its sha256 is the `view_receipt_sha256` of §2.2.
2. **Consensus sign per category** (uses the candidate pool itself, plus the references): compute the signed `c` over all candidates and
   references; the category has a **consensus sign** if ≥ 85% of its models with `|c| ≥ 0.05` agree **and** its reference models
   (any n ≥ 3) agree with it.
3. **Verdicts.** In a consensus category, a model is `front_suspect_flipped` only if its sign opposes the consensus **and** `|c| ≥ 0.05`
   **and** its family siblings (if any) do not share that sign (a family sharing the minority sign is a different design, not a flip).
   Everything else in a consensus category is `front_screened`. Categories without consensus (or with fewer than 3 references and no
   consensus) get **no front verdict**: admitted with information `front_unscreened` (not quarantine). Symmetric models (`|c| < 0.03`) are
   `front_screened` (no decision needed).
4. **Review list, not silent drop.** Flagged models are quarantined (`front_suspect_flipped`) **only if the list has ≤ 150 members**; more
   than 150 means the rule is mis-specified and the run **stops for the architect** instead of choosing. The same list is shown to the
   owner as a separate **flag sheet** (≈10 minutes; a committed `front-flag-decisions-r1.json` records "real flip" / "fine"; "fine" ids
   are released at the next S5 run, no S3/S4 rerun). Counts of `front_screened` / `front_unscreened` / flagged per category are in the
   report so the owner sees how much of the catalogue the front check actually covered.
5. **Acceptance of the screen (testable, replaces the earlier 95/90 bar).** (a) the table of categories with verdict coverage and the
   decidable share of the candidates; (b) the **shuffled-sign control**: flip the sign of `c` for a random 10% of the models in consensus
   categories and require ≥ 90% of them to be flagged — this tests the *rule* on known positives whatever the sample sizes and is
   documented as a rule test, **not** evidence of real flips; (c) on the 212 references the flag rate must be ≤ 5%, with the actual number
   and a Wilson interval printed; (d) the report states that the mirror-image test of the first draft was an identity and was dropped.
6. **What geometry cannot see.** `tablo` (599 models) and `hali` (807) are the biggest classes where front matters visually (a flipped
   canvas shows its stretcher back) and the area-weighted z-centroid hardly separates the faces; they are classified symmetric and pass
   unchecked. The owner sheet therefore includes **≥ 30 `tablo` and ≥ 20 `hali` cards judged from the photo side** (§5).
7. **Order (F9).** The calibration (reference-only features: consensus table, control, reference flag rate) runs and
   `cv2-05f-policy.json` is **committed with its sha before the pilot**; the pilot may not influence thresholds.

The screen is evidence of a **plausible** front, not a proof; the adapter records it as `attestations.front` with basis
`numeric_front_screen_v1` bound to an artifact of kind `front_screen_receipt` (§4.1).

### 2.4 Limits, mobile, images, licences

- **Limits** (all from existing constants, `DEFAULT_LIMITS` in `gate.ts`): primary ≤50,000 triangles, ≤2048 px texture, ≤5 MiB (5×1024²), PBR
  materials, finite positive extents; mobile ≤25,000 triangles / ≤1024 px, bounds equal to the primary within the gate tolerance, never the
  primary substituted. A's A-01 already tries a smaller texture for byte failures.
- **Mobile derivative.** S4 builds it from the normalised primary (never the old pre-A-04 `out/mobile`). ABO is **not** a `WORKER_MOBILE_SOURCES`
  source (owner decision 2026-10-26 dropped `abo-B0857JPHNF` instead of extending the marker), so an item with `mobile: null` quarantines as
  `mobile_missing`. Base rate (F11): A-06 produced 253 numeric passes **251 with mobile (99%)**; the 19-of-35 figure of the first draft came from
  budget-failed items A had to repair and is a biased sample. The report gives the count per reason so the owner can later decide to extend the
  worker-derived marker; it is not decided here.
- **Category.** Category = `abo-mapped.json` slug, which must be a canonical leaf with an `object` role in `category-roles.json` (all 46 ABO slugs are).
  A's reviewed `category-overrides-r3.json` applies only to its own 31 ids. Known mapping quality problem: the source labels are partly wrong (A found 32
  explicit corrections in 214 curated first photos, ~15%; 31 of 216 final-v1 ABO records carry `b_mapped_category_difference`). The bulk set is **not**
  visually corrected, so category errors are the largest expected defect class and are treated as a **soft** class (§5): the numeric screens with real
  power are `scale_outlier` and `mount_geometry_suspect`/`categoryCaps`. The `pt`/slug check is only a cheap **information** flag
  (`category_pt_conflict`); it has 46 `pt` values, `HOME_FURNITURE_AND_DECOR` alone maps to 19 slugs, the slug was partly derived from `pt`, and no effect is
  claimed for it. Unmapped slug or non-leaf → `category_not_canonical_leaf` (existing code); `perde` → `role_unsupported`.
- **Images (F13).** ABO gate = ≥2 distinct images by sha256 with short edge ≥800 px (`minImages`, `minImageShortEdge`); the processed set has up to four 1200 px JPEGs.
  The 2026-10-25 rehearsal found 43 of the 267 selected records failing `images_not_distinct`; that 16% is from the seed **including fixtures and SAM**
  records with `image_set_pending`, the ABO-only rate was not computed, so any attrition figure is a guess the pilot measures. The gate counts distinct **sha256**
  only (`nearDuplicateImagesDetected: false`), so two crops of one photo pass; S5 adds a **perceptual check**: dHash (64 bit, computed with `sharp` in the worker image,
  seconds per item, no network) with a Hamming-distance threshold pinned in the policy; `images_near_duplicate` blocks when the perceptually distinct images fall below 2.
  Acceptance (amended 2026-10-29, `CV2-05f2-server-run.md`, commit 79e2512): the threshold is chosen so that **every reviewed reference record keeps at least `minDistinct` (2) perceptually distinct images** (record level, the semantics S5 applies);
  the pair-level wording of the first draft ("all image pairs stay distinct") is replaced because five of the 212 reference ABO records hold the same photo re-encoded (distance 0), which the pair-level rule could only satisfy by switching the screen off. The calibration receipt lists the dropped duplicate images. The bulk run does **not** download; an optional recovery
  (05f5) needs the ABO image-id → URL metadata whose server location is unknown: R1a discovery (read-only `ls`/`find` under `~/seed-abo`, no network, no download) reports
  whether original images or that metadata exist. Because a family is admitted when **any** member passes, yield is reported **per family** with the S5 failure distribution
  per reason, not as a single model-level guess.
- **Licence and change notice (F12).** Every ABO record gets the model licence `CC-BY-4.0`, credit "Amazon.com", Amazon Berkeley Objects, as for the 212. The
  `changes` text for bulk is **not** the 212's: no manual brand-mark removal and no A-reviewed edit; only A-04 translation, A-01 mobile derivation and texture
  re-encoding. That text is pinned in `cv2-05f-policy.json`. `numeric_gate_only` must stay visible in provenance so a credit view never says "reviewed". Brand
  logos stay inside ABO textures (A removed only four by hand); see R3.
- **Names.** English public name via the existing `derivePublicName` (debranding checked against all 7,515 names in 05a2: 0 brand tokens). No Turkish copy, no price in the
  manifest (05b `seed-import-defaults.json` supplies the deterministic indicative price; bulk needs its rows for all 46 ABO leaves, 05f3). Sibling names/labels/prices follow 05v §3.2/§8.

## 3. Throughput and operations

### 3.1 What is known and what is not

Known from the docs: the ai-server is an Ubuntu box with an RTX 4070 Ti (GPU is not used by any step), 884.8 GiB disk with **229.6 GiB free on 2026-10-23, 225 GB
free on 2026-10-27**, load ≈0.26 when idle; Docker images are present; a 3-model pinned Blender pilot and the 05a7c synthetic smoke ran there (8 scene renders
at 1600×1200 took ≈30 min wall, CPU Blender). A 253-item A-04 cohort and 253-item A-06 run completed there; **the repo records no wall-clock for
them, no CPU-core count and no RAM figure.** The box is also the training/labelling machine (labellers have access).
Every time/throughput figure below is an unmeasured assumption; **R1a (`nproc`, `free -g`, `df -h`) and the pilot replace them**, and no duration is promised
to the owner until the pilot has run (F11).

### 3.2 Concurrency, hardening and shared-box etiquette

- Concurrency per stage = `min(4, floor(nproc/2))`, decided from the `nproc`/`free -g` that the read-only discovery prints; A's earlier cap of 2 containers was a root choice
  for the shared box, not a tool limit (`prepare.mjs` itself allows `--concurrency 1..4`; A-04/A-02 are one container per item). The runner **starts at 2** and raises only after the
  pilot shows load < 70% of `nproc` and no OOM.
- **Container flags** are the 05a7 wrapper's `container_argv` flags, **imported by pinned bytes, not copied** (F17): `docker run --rm --pull=never --name <unique> --user <uid>:<gid>
  --network=none --ipc=none --read-only --cap-drop=ALL --security-opt=no-new-privileges --cpus=2 --memory=2g (3g for A-01) --memory-swap=<same> --pids-limit=128
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=256m --env HOME=/tmp`, tools/inputs/source mounts read-only, only the new shard directory writable, no `--privileged`, no
  `docker.sock`, no env forwarding, host uid nonzero, every input re-hashed before and after. **Added for 05f (F8):** `--cpu-shares=128` and `--blkio-weight=10` (the latter probed at R1a:
  if the cgroup does not support it, the flag is dropped and the reason logged). `nice`/`ionice` on `docker run` only lowers the priority of the docker *client*, not of the containerised
  processes, so the earlier "everything runs under nice/ionice" claim is withdrawn.
- **Load guard (F8).** Between items (never mid-container) the runner pauses while the 1-minute load average > 70% of `nproc` or free disk < 80 GB, never starts a container during a pause,
  and logs each pause in `observations.jsonl`. The runner never touches `~/renoda-veri`; the owner can stop at any time (`tmux kill-session`, resumable §3.3).
- **Watchdog and output cap (F2).** The 05a7 wrapper's fixed 180 s (900 s for Blender) cannot cover a 250-item `prepare.mjs` run, and its 1 MiB `MAX_CONTAINER_OUTPUT` is a per-container
  cap. Decision: per-stage watchdog = `max(180, 60 × ceil(items / concurrency))` seconds, computed by the runner, asserted in the argv test and printed in the pilot report; **S3 (one
  container per item) keeps 180 s**; the output cap is raised to a stated **8 MiB** for the batch stages (`prepare.mjs` prints one JSON line, but the figure is stated and tested). The kill
  path stays `docker stop --time 5` then kill. `prepare.mjs --previous --failures-only` is deliberately **not** used: a failed shard is archived whole as `*-failed-attempt-N` and rerun,
  because A's reuse rule needs matching mode/recipe/runtime/tool hashes and the whole-shard rule is simpler to audit; the cost is at most one shard (≈2–4 h assumed).
- No sudo, no encrypted container, nothing under `~/renoda-veri`; the tools refuse any realpath containing it (05a7 `Store`/`safe` pattern). No paid endpoint, no fal.ai. No network in any container.

### 3.3 Sharding, resumability and the single driver

`prepare.mjs` creates its output directory with a non-recursive `mkdir` and publishes `results.jsonl` only after all rows finish; per-item `receipt.json`
files are atomic. A-04 is per item. A crashed or interrupted shard is therefore *not* resumed in place (A's own rule, and 05a7 §4). Instead:

- Shards of **≤250 items** (≈30 shards), ordered by id, defined once in `candidates-v1.jsonl` plus `shards-v1.json` (sha pinned). One output directory per stage per shard, e.g. `s1-v1/shard-007/`.
- A shard directory is complete only with its `SUMMARY.json`; the driver skips complete shards and refuses to touch an incomplete one. For an incomplete shard the driver moves the **whole**
  directory to `*-failed-attempt-N` (never deletes) and reruns that shard with the same pins. Completed per-item receipts of a failed shard are not trusted, only re-derived.
- Stage barriers: a shard enters S3 only after its S1/S1f/S2 summaries exist. Shards are independent, so S1 of shard N+1 may overlap S3 of shard N within the concurrency budget.
- **`run-cv2-05f.py drive --through s4 --control control-v1/control.json` is the normal mode (F9).** It runs inside the server `tmux` session, verifies the previous-SUMMARY chain itself
  from `STATE.json` (append-only `observations.jsonl` lists every shard × stage with its SUMMARY sha256), and stops at the first integrity failure. The values in `control-v1/` (tools-list sha,
  candidates sha, shards sha, policy sha, image ids) are the **only human-typed pins**. The per-stage subcommands (`s1`, `s3`, …) exist for repair and tests; the orchestrator does not paste
  one block per shard per stage (≈150 blocks) any more.

### 3.4 Disk

Per item (from final-v1: primary ≈1.5 MB, mobile ≈0.29 MB, images ≈0.76 MB, i.e. ≈2.5 MB; consistent with 22 GB / 7,462 and with the architect's ≈19 GB for all 7,299): A-04 writes a staged copy
(≈66% of items are translated, 168 of 253 in A's cohort), S4 writes a primary copy + mobile. Estimate for 7,299 items: S1/S1f ≈ receipts only; S3 ≈ 7 GB; S4 ≈ 13 GB; sample renders ≈ 1 GB; the export
tar for upload covers only admitted **anchors** first (≈12 GB, §4.4) and later the attached siblings. **≈ 40–45 GB total** against 225 GB free. Guard: each stage refuses to start when `df`
free < 80 GB (conservative), and an all-up estimate is printed at S0. No automatic deletion, ever; cleanup of failed attempts is a separate owner-approved `rm` list.

### 3.5 Time (unmeasured assumptions, to be replaced by the pilot)

Assumed per item: S1 ≈2 s, S3 (container start + proof, 1.5 MB) ≈5–15 s, S4 (mobile simplify + WebP, 3g container) ≈10–40 s, S1f <1 s; sample renders ≈4 min per 1600×1200 scene in the 05a7c smoke
(sample renders are the dominant cost: A's `render-evidence.py` always renders 3 views at 1000 px per card, and with the §5 design the sheets hold up to ≈ 500 cards — Part A 160, Part B ≈ 120–180, Part C 40, flag sheet ≤ 150, siblings 30 — so tens of hours of CPU Blender are possible; the pilot measures seconds per card and Part B/flag cards are trimmed or rendered in a later wave if needed. F11's "200 everywhere" referred to the first draft's 160 + 40). Nothing is promised to the owner from these.
If the pilot's projected wall time exceeds the go/no-go bound (§3.6), the options are fewer sample render views (two instead of three), raise concurrency, or split the run by category waves (the report is per category anyway). No tool is changed to go faster.

### 3.6 Exactly what runs in the owner's SSH pane (%31 → ai-server), and what does not

Same rules as 05a7: the orchestrator sends the literal text and Enter separately and captures the output to confirm; each block is a subshell with `set -euo noclobber`, `REPLACE_…` literals guarded, Python as `python3 -I -B`,
commands through functions/arrays, long stages inside `tmux new-session -s cv2-05f`. The pane is the only server access; no `ssh` from the Mac, no sudo. **Order (F9): R0, R1a, R1b, calibration + policy commit, pilot, driver.**

| step | where | what |
|---|---|---|
| R0 | owner's local terminal | `shasum -c` of `cv2-05f-tools.sha256` against a committed tree, scp of the new tools + small JSON inputs into `~/catalog-assets/cv2-05f-incoming-v1/` (scp only; no ssh mkdir) |
| R1a | server, read-only | tool/image digests, `docker image inspect` of the two pinned images, `nproc`, `free -g`, `df -h`, blkio support probe, `~/seed-abo/out/manifest.jsonl` sha256 and row/status counts, retry53 summary sha, final-v1 manifest/COMPLETED shas, **read-only discovery of original ABO images / image-id → URL metadata under `~/seed-abo` (F13)**; STOP on any mismatch |
| R1b | server | stage tools into read-only `tools-reviewed-v1/`, `select` (writes `candidates-v1.jsonl`, `shards-v1.json`, `excluded-families.json`, `sibling_of_seeded.json`; prints counts and shas); the orchestrator reads the counts against §1.2 |
| C | server, tmux | **calibration**: reference-only front features (212 reference models), consensus table, shuffled-sign control, reference flag rate; output is the calibration receipt; `cv2-05f-policy.json` (thresholds, `categoryCaps`, dHash threshold, change-notice text, caps) is then **committed with its sha** (local) and scp'd back as a pin. Candidate results are not looked at |
| P | server, tmux | **pilot**: 100 stratified items (≥1 per non-`perde` category = 45, 10 deliberately risky: scale outliers, flip suspects, mount suspects) through S1–S4 + S1f + S5 screens + 10 sample renders; benchmark per-stage seconds and peak RSS. **Go/no-go with numbers:** S1→S4 numeric pass-through ≥ 70% of the 90 non-risky items; no OOM; container failure rate < 1%; projected wall time ≤ 3 days from the measured per-item times; otherwise stop and report. STOP point: nothing continues until the orchestrator and the architect read the pilot report. **Pilot outputs are discarded, never reused** (so they cannot bias the sample frame) |
| D | server, tmux | `run-cv2-05f.py drive --through s4`, then the barriers: after S4 (counts reconcile), B (bundle), inspection. The orchestrator pastes at five barriers only: R1b counts, pilot, after S4, after B, after inspection |
| B | server | `build-cv2-05f-manifest.py` per shard → merge → bundle with `COMPLETED.json` (§4) |
| scp | owner's pane | bundle (≈100–150 MB, §4.3) and the sample PNGs/receipts to the Mac scratch, `shasum` verified |
| later R2/DB | server pane, one-off container of the deployed image | exactly as 05c/05d (§6, 05f3), never from the Mac |

Everything under a `~/catalog-assets/cv2-05f-YYYYMMDD/` base (root alias `catalog`), stage directories `*-v1`, pins in `control-v1/`. Nothing is written to `~/seed-abo`, `~/catalog-assets/a0*`, `~/seed-fixtures` or `~/seed-sam3d` (all mounted read-only).

## 4. Outputs, manifest shape, gate profile, pins and the selection revision

### 4.1 Record shape and the gate profile (F1)

`keyif.a09-final/1` records (the exact `A09RecordSchema` in `a09-final.ts`), one per candidate, **including quarantined ones**, so that the gate and reports see
every id: `sourceId = abo-<id>`, `source: 'abo'`, `modelId`, `upstreamItemId` (= `item_id`), `familyKey` (A's raw key, NFC; B maps to `abo:family:<hex>` via the registry),
`status` accepted/quarantined (never `rejected`, which is reserved for owner drops), `reasons` from the existing vocabularies, `categorySlug`, `mount`, `role: 'object'`,
`originPolicy: 'editor_bbox_bottom_center'`, `primary`/`mobile` refs with sha256/bytes/triangles/maxTexturePx/bounds from the S4 receipt, `images` (catalogue photos, licence CC-BY-4.0, author "Amazon.com"),
`dimensions` = unrounded final bounds (x→width, z→depth, y→height), `scaleBasis` `source_model_extent` from `ext` + `evidenceSha256` of the pinned `abo-mapped.json`,
`licence`, `receipts` (A-01 inspect, A-04, final A-01), `sourceArtifacts` (pins, §4.3), `distinctEligibleImages`, `selectedSeed: false`.

**Why the profile lives in the gate, not only in the adapter.** `gate.ts` (lines ~220–228 and ~303–311) fails `appearance_attestation_missing` unless
`modelProvenance.appearance` is bound to `receipts.visualLedger`, and `front_attestation_missing` unless `asset.front` is bound to `receipts.frontView` and `receipts.a04`.
A bulk record has no visual ledger and no render receipt. Changing only `A09_FLAG_DISPOSITION` in `a09-adapter.ts` would leave every bulk record blocked and push the implementer to
loosen those two rules for everyone. Required design (05f1b):

1. **`evaluateGate(..., { profile })`** with `profile: 'strict' | 'bulk-abo-1'`, **default `'strict'`**, no env or CLI default change. The profile is a property of the **additions bundle**
   (pinned in `BULK_REVIEWED_PINS` plus a bundle-level `INPUTS.json` entry of kind `bulk_profile`), never of a record, and is applied **only to records whose id is in the additions bundle**.
   Base-bundle records (the 267) are always evaluated strict in the same run. An unknown profile string fails closed.
2. **Bulk rules.** `appearance_attestation_missing` is replaced by "appearance attestation must be **absent** and information `numeric_gate_only` (detail `{profile:'bulk-abo-1', policySha256}`) must be present".
   `front_attestation_missing` requires `asset.front` bound to a **new artifact kind `front_screen_receipt`** (not `render_receipt`) with `basis: 'numeric_front_screen_v1'` (`a09-final.ts`
   `attestations.front` gains an optional strict `basis` field; absent in strict records). A bulk record carrying a visual ledger or a render receipt is an error (`profile_evidence_mixed`), so
   strict and bulk evidence cannot be confused. The synthetic `numeric-gate:` reviewer evidence of §2.2 is refused in the strict profile.
3. **Provenance wording.** Bulk `modelProvenance.appearance` stays absent; import provenance (05b/05f3) records `frontBasis` and `appearanceBasis: 'not_reviewed'` per product; the gate's
   `evidencePolicy.attested` gets a profile-specific variant ("front: numeric screen, not viewed; appearance: not reviewed").
4. **Flags.** `visual_not_checked` → information + `numeric_gate_only` under the bulk profile only; every other A flag keeps its strict disposition; an unlisted flag still blocks (`source_flag_unknown`).
5. **Proof that strict is unchanged.** The existing `manifest.test.ts`, `a09.test.ts`, `r3-freeze.test.ts` pass **untouched**, and the S run (strict: final-v1 + supplement + selection-r3 from the same pinned inputs) is repeated
   after the 05f1b change: its `report.json` bytes must equal the pinned sha `7c15cbcd527a3d01d014ae2b2e13e7e1c50f864bb08304829ee0b8e01d01dde9` (05b §2.1). A mixed run (267 strict + N bulk) must keep the 267 byte-identical in `report.records`.

### 4.2 Builder and the additions merge

`build-cv2-05f-manifest.py` loads A's `build-a09-final-manifest.py` **bytes once, requires sha `f51e3819…556f`**, executes them into a namespace and uses only the pure helpers (`Store`, `encode`, `digest`, `strict`, `bounds_size`,
`measured_mm_dimensions`, `publish`, `need`, `GateError`, constants). It does **not** subclass `Builder`: that class asserts A's 285/267 universe and the A-03 render/visual evidence paths, which would be dead or misleading for
7,299 items (05a7 subclassed because it added 15 records to that universe). Trade-off: no inherited A semantics, so the builder gets its own tests, and drift is contained because only helpers are shared and the interface is checked
(`a_builder_interface_changed`, as in 05a7). The output (files `final-manifest-v1.jsonl`, `SUMMARY.json`, `INPUTS.json`, `sam-approved-nominal.json`/`fixture-approved-nominal.json` as empty valid exports,
`A-09-final-manifest-report.md`, `COMPLETED.json`) is a bundle in A's six-file layout, so `parseA09Final` accepts it. Per-shard bundles are merged by the builder into one bundle (one `COMPLETED.json`); an incomplete shard cannot be merged.

The 05a7 supplement mechanism replaces exactly 15 allowlisted ids (`mergeA09Supplement`), whereas bulk **adds** ~7,300, so 05f1b adds **`mergeA09Additions(base, additions, pins)`** (pure) and a CLI
`--additions DIR --additions-manifest-sha256 SHA`. The supplement's `input_pack` equality has no analogue; it is replaced by:

- the additions' `INPUTS.json` pins are **unioned** with the base's, one path with two digests → `conflicting_hash_pin`;
- additions' ids are **disjoint from base ids**, and from base families via `familyKey` **except** ids in the pinned `sibling_of_seeded.json` (the 717 siblings of seeded families, §1.2), which are never anchors;
- the bundle's `candidatesSha256` and `policySha256` equal `BULK_REVIEWED_PINS`, and the additions count equals the pinned candidate count (7,299);
- tests: collision on id, on a base family without being in `sibling_of_seeded`, on a path pinned to two digests; a sibling-of-seeded record accepted but never selectable as anchor.

**Runs are merged (F7).** Run 1 and run 2 are over `final-v1 + supplement + additions` (7,584 records), the 267 strict, the additions `bulk-abo-1`. Run 2's `seedAdmissible` therefore also covers the 267, which
couples bulk import to the seed's admission (intended: one authority).

**Scale test (F7).** 05f1b includes a local test on a **synthetic 7,300-record bundle** (generated, no real assets): parse + adapt + dry-run wall time, peak RSS and JSON output size (`manifests.json`
extrapolates to ≈136 MB from 5.3 MB / 285 records; today only 285-record fixtures exist). The result and limits are recorded; failure means chunked processing is added before dispatch of 05f2c.

### 4.3 Pins (everything the bundle depends on is cited by sha)

`INPUTS.json` and the adapter report cite: `abo-mapped.json` `0cfd7fb1…92da6`, `abo-families.json` `9c937870…e462ec`, `~/seed-abo/out/manifest.jsonl` (server sha recorded at R1a), `retry53` summary sha, final-v1 manifest/COMPLETED,
`selection-r3.json`, `category-roles.json` raw `2eb2704c…6fd9`, `category-overrides-r3.json` `7729cfe7…2eba`, `bulk-mount-defaults.json`, `candidates-v1.jsonl`, `shards-v1.json`, `excluded-families.json`, `sibling_of_seeded.json`,
`cv2-05f-policy.json` (screen thresholds, consensus table, `categoryCaps`, dHash threshold, change-notice text, calibration set ids), `cv2-05f-tools.sha256`, worker image id and module sha, all S1/S1f/S3/S4 `SUMMARY.json` shas, the front-feature
calibration receipt, and `front-flag-decisions-r1.json` once it exists. The adapter gains `BULK_REVIEWED_PINS` (a frozen object next to `A09_REVIEWED_PINS`, defaulted parameter, tests inject synthetic pins, no CLI flag changes it)
holding the policy, candidates and bundle manifest shas. Server-computed digests are re-computed locally after scp, as in 05b §2.1.

Size note: 285 records produced a 5.3 MB `manifests.json`; 7,299 records will be ≈100–150 MB of manifests/report/registry. Fine for scp; the worker's authoritative **inspection** (`inspect.ts`) re-measures
every file with the mounted `abo`/`catalog` aliases on the server, as at S: ~15–20 GB read, ≈1 h (assumption).

### 4.4 Selection revision 4 (frozen, anchors first, siblings as variants)

The gate's `selectedSeed` semantics are all-or-nothing for the selected bundle (`seedAdmissible`, CV2-05a clarification M6), which is correct for the 267 and wrong for "admit what passes". So:

1. **Run 1 (empty selection):** `a09-dry-run` with the bulk profile over all 7,299 candidates produces per-record `admitted`/`blocked` with reason codes.
2. **Freeze r4 (committed, sha-pinned, produced once and shown to the owner with counts per category and reason).** Composition: **r4 = r3's 267 + the bulk anchors** (base sha = r3). Per family with ≥1 admitted model:
   the anchor is chosen deterministically by **`(admitted desc, no front flag/information first, distinct images desc, triangles desc within limits, id asc)`** — this replaces the first draft's `bytes ascending`, which preferred the least detailed
   model — and the rule text is pinned in the derivation file. For the 212 seeded families the anchor stays the r3 model; a family with no admitted model has no anchor and no product.
3. **File shape (lighter alternative, F7.4).** `selection-r4-bulk.json` uses the existing `SelectionSchema` shape (`records` = the 267 + anchors, a `revision` string, sha pin; **no new `policy.revision` variant**, so the review surface stays small).
   The structure 05v §7 needs lives in a pinned side file **`selection-r4-families.json`**: `families:[{productKey, anchor, members:[…]}]` (every admitted model is a member; siblings of seeded families are members of those families), the
   `staged` section holding only models that failed a gate, the rule text and `derivation: {dryRunReportSha256, candidatesSha256, familiesSha256}` (`familiesSha256` added by 05f3-0c: the amended `abo-families` file the run-1 report names, `adapter.bulk.familiesSha256`; the freeze tool of 05f2d binds all three, see `CV2-05f2d-r4-freeze.md`). (05v §7 describes these two as one file; the split is an adaptation 05v's owner should fold in.)
4. **Run 2 (selection r4):** `seedAdmissible` is true by construction; the report is the import authority. A changed role table, limits, policy or gate logic forces a new run 1 (`gate_recompute_mismatch`, as in 05b §2.1 step 3).
5. **Staged import (owner Q1: variants).** Wave 1 (05f3) creates the **anchors** as ordinary 05b/05f products (`BULK_ABO` batches, no family rows) — the 05b invariant `multi_model_family_unsupported` stays valid because only one model per family is
   selected for this wave. Wave 2 (05f3b) attaches the siblings through 05v's `FAMILY_ATTACH` batches (INSERT only; nothing live is updated) after 05v-1/2/5/6 exist, using the same frozen r4 families file. Processing all 7,299 models in one pass costs about 35% extra S3/S4/S5 time versus anchors only,
   accepted so siblings are ready for 05v (F17 optional ordering not used; the pilot reports the measured cost).

The owner sample (§5) is drawn **from the run-2 admitted anchors** and its ids and PRNG seed are recorded in the same pins; the siblings get their own smoke sheet before attach (§5). A revision after the sample (e.g. a category removed) is selection r4b, a new frozen file.

## 5. The owner sample sheet (F4, F6, F18; owner Q3: sample before upload)

The sheet is produced **before any R2 upload or DB write** (owner answer: "önce"); this is the plan, not a question.

- **Frame.** All **anchors** admitted by run 2 (selection r4). Quarantined items are not on the sheet; they appear as counts per reason/category in the report.
- **Three card groups, never mixed in inference.**
  - **Part A, random (n = 160, the only part used for the rates and bounds).** A plain proportional random draw over the admitted anchors (no per-category minimum), so that exact-binomial bounds apply without weights.
  - **Part B, coverage supplement (not used for the rates).** Tops up so that every category with admitted anchors has ≥ 3 cards, and the sheet has **≥ 10 wall-default** and **≥ 5 ceiling** cards (`ayna`, `duvar-rafi`, `tablo`, `avize-sarkit`, `plafonyer`), **≥ 30 `tablo` and ≥ 20 `hali`** cards (front judged from the photo side, §2.3.6), and the `yatak-basligi` default (FLOOR) is visible on its cards. Typically ≈ 120–180 extra cards.
  - **Part C, edge panel (40, not used for the rates).** 10 each from (i) front features closest to the flag threshold, (ii) scale within 10% of the outlier limit, (iii) mount/height/depth screens within 10% of their limit, (iv) categories with few reference models.
  - **Flag sheet.** The `front_suspect_flipped` review list (≤ 150, §2.3.4), ≈ 10 minutes.
  - **Sibling smoke sheet (before any attach, 05f3b).** 30 random admitted siblings, same questions, to catch variant-specific defects (wrong colour label vs photo etc.); not a rate estimate.
- **Randomness.** `rng = sha256(bundle manifest sha256 ‖ "cv2-05f-sample-v1")` seeding a documented PRNG; ids sorted before drawing; the draw is a pure function in `sample-cv2-05f.py` with a test; the owner can reproduce it. No hand-picking.
- **Statistics (computed now, exact binomial, one-sided 95%).** On Part A, n = 160: 0 defects ⇒ true rate ≤ 1.9%; 1 ⇒ ≤ 2.9%; 2 ⇒ ≤ 3.9%; 3 ⇒ ≤ 4.8%. These hold for the random part only; the edge panel and the coverage supplement are excluded. They say nothing about licence/brand/caption defects the sheet cannot show.
- **Card content (phone, one column).** ABO catalogue photo 1 beside the model's front view (+Z camera) and the 3/4 view (A's 1000 px `render-evidence.py` views, downscaled to ~420 px wide); name, category, mount, dimensions (w × d × h) with a 1 m scale bar baked into the images, a "sits on floor / hangs / ceiling" icon, and the numeric screen scores. Images are scp'd to the Mac, re-hashed against the render receipts and published as a **private** artifact (as in 05a7 G1/G2).
- **Card questions (default = "ok", the owner taps only defects and the class; F4.5).** (1) front: does the model's front view show the front of the product, the same side as the photo? (2) scale: plausible next to the 1 m bar and the stated dimensions? (3) **mount looks right** (floor / wall / ceiling as shown), (4) category: does the product belong in the stated category? (5) model sound: no holes, black/white or missing texture, no obviously broken geometry. (6) brand marks: a legible logo/wordmark on the model? (7) photo matches the model.
- **Defect classes, split before the run.** **Blocking** (publication hold): `front`, `broken`, `scale`, `brand`, and `mount` (a wrong mount is a placement error, not a label error). **Soft** (reported, reversible by editing the category or hiding one product): `category`, `photo`, `other`.
- **Decision rules (stated before the run; Part A only, exact binomial, computed with the same formula as the bounds).**
  - **Blocking class (two-stage rule, as implemented in `sample-cv2-05f.py`):** accept ≤ 2 defects of one class in Part A (upper bound 3.9%); with **exactly 3** one **second draw of 100 fresh anchors** (excluded from Part A and every card already on a sheet) decides, and the class is held if the combined count is **≥ 5 of 260** (upper bound for ≤ 4 of 260: 3.5%); with **≥ 4** in Part A it is held at once. Operating characteristics at true rates of 0.5% / 1% / 2% / 3%: the chance of **a second draw or a hold** (P(X ≥ 3) of 160) is 4.7% / 21.6% / 62.3% / 86.1%; the chance of a **final hold** (≥ 4 at once, or 3 and then ≥ 2 of the 100) is 1.2% / 11.4% / 53.2% / 83.2% (`two_stage_probabilities`). The rule is deliberately sensitive; a hold is a pause plus a policy tune, not a loss. A second round is a second test on the same product, so it uses this stricter threshold and both rounds are reported (F18c).
  - **Soft classes:** expected rate about **10–15%** (A's audit found 15% category corrections in the curated set; 31 of 216 final-v1 ABO records carry `b_mapped_category_difference`). The accepted soft rate is **15% of products**; the rule holds only if the soft count in Part A is **≥ 35 of 160** (false-hold 1.3% at a true 15%, 30.5% at 20%, 84.2% at 25%). A single category with ≥ 3 soft defects among its **≥ 4** cards (Parts A + B) is put on a category review list and held on its own (cheap, reversible; the expected number of such lists by chance alone is a few, stated in the report).
  - **On hold:** the affected category (or everything, if the class is not category-specific) is not uploaded; the orchestrator tunes the policy (new policy sha → S5/S6 rerun + selection r4b; S1–S4 outputs are reused) and draws a **fresh** sample under the same rules. Nothing is published on a hold.
  - **Publish:** defective ids found on any sheet go to a quarantine-after-the-fact list (`INACTIVE`, reversible, never delete), reported. The number to the owner is "about N of M products may sit in a wrong category (soft); fix path = category edit" with N from Part A scaled to the admitted count.
- **Time per sheet.** Plan 60–90 minutes for Parts A + B (≈ 300 cards at "default ok"), 15 minutes for Part C, 10 minutes for the flag sheet, 10 minutes for the sibling sheet.

## 6. Delivery parts, tests and acceptance (F16, F17, F12, F14)

> **Note (CV2-05b-3 review, 2026-10-28): the inspection bundle is rebuilt from the commit that contains CV2-05b-3.** 05b-3 extracted
> `inspectModelBuffer` / `inspectImageBuffer` out of `apps/worker/src/catalog/inspect-core.ts` (behaviour identical, pinned by
> `src/catalog/inspect-equivalence.test.ts`), so the inspector bundle built from that commit has other bytes than the S-run bundle
> `f5c6a8c8…` (still valid, historical evidence for the S run only). Every 05f inspection run builds its bundle from the 05b-3 commit or
> later and records its sha256 in its run evidence; no 05f gate may pin the S-run bundle sha.

Each part: concrete spec, independent architect, implementation (Codex pane; Claude implementation agents after the Codex quota is gone, 2026-10-30), code review (+ API-security where it touches API, web/mobile only if UI), fixes, scoped checks, local commit. No part is permission for the next. Prerequisites outside 05f: 05b, 05b2, 05b3 for the importer; **the 267 seed goes live first** (G-R1/G-A1), then bulk reuses the same gates with its own plan sha. 05f3b additionally needs 05v-1/2/5/6.

**Shared contract first (F16).** Before 05f1 and 05f1b start in parallel, 05f1b commits a **golden fixture of 3 bulk records** (one accepted; one quarantined with each new reason class; one with a flag) plus the field names (`front_screen_receipt`, `basis`, the reason codes). Both implementations consume it; neither may invent names.

**Container code is shared, not copied (F17).** The container functions (`container_argv`, `run_container`, `bounded_execute`) are used from `run-cv2-05a7.py` by pinned bytes (sha-checked, interface-checked) or factored once into `tools/catalog-cv2/cv2_container.py` loaded by both runners with a sha pin. The guard is an argv-equality test: the 05f argv equals 05a7's for the same inputs except `--name` prefix, the §3.2 watchdog, the output cap and the F8 flags.

| part | scope | writes | acceptance |
|---|---|---|---|
| **05f0** | this spec + architect review | none | done: APPROVE WITH CLARIFICATIONS; F1–F19 folded in (table at the end) |
| **05f1 tools** (local, B) | `tools/catalog-cv2/`: `run-cv2-05f.py` (`discover`, `select`, `preflight`, `s1`…`s4`, `drive`, `render-sample`, `verify`), `front-features.mjs`, `cv2-05f-contracts.py`, `build-cv2-05f-manifest.py`, `sample-cv2-05f.py`, `bulk-mount-defaults.json`, `cv2-05f-policy.json` (template), `cv2-05f-tools.sha256`, tests (Python `unittest` + `node --test`, A's tools read read-only via `$KEYIF_A_TOOLS` like 05a7a) | repo only | (a) candidates: set arithmetic against the pinned lists, subset assertion, exclusion of 216 + 212, `retry53` resolution, `excluded-families.json` (9 models) and `sibling_of_seeded.json` (717), counts 7,299 / 4,559 / 3,406 asserted as tripwires; (b) sharding and driver: stage-exit semantics, incomplete shard archived not trusted, previous-SUMMARY chain verified from `STATE.json` (a tampered SUMMARY stops), `df` and load guards pause and log, **computed watchdog for a 250-item shard is not 180 s and the kill path (`docker stop --time 5`, then kill) still runs**, output cap, container argv asserted (no `--privileged`/socket/env, `--network=none`, F8 flags) and equal to 05a7's per F17; (c) contracts: reviewer string matches `^numeric-gate:cv2-05f-front-features-[0-9a-f]{12}$` and no human-looking reviewer is possible, every generated row passes the **pinned** `normalize-origin.mjs` `contractReason` (sha-checked bytes, imported as in the 05a7 G1 test), `bulk-mount-defaults.json` reviewed against A's table with `mount_default_conflict` count zero, `yatak-basligi` = FLOOR; (d) front screen: consensus table, **shuffled-sign control ≥ 90% flagged**, reference flag rate ≤ 5% with Wilson interval, coverage table, review-list cap 150 stops the run, synthetic + real-reference fixture (real values come from the server calibration step C; here synthetic, stated); (e) builder: golden test that the record for an id present in final-v1 matches A's record in every field except the documented ones (visual state, front basis, flag), `parseA09Final` accepts the bundle, COMPLETED tamper, byte-identical rerun, dHash threshold keeps at least `minDistinct` perceptually distinct images in every reference record (record level, amended 2026-10-29, 79e2512), with the dropped duplicates listed; (f) sample: draw determinism, Part A has no per-category minimum, Part B counts (≥10 wall, ≥5 ceiling, ≥30 tablo, ≥20 hali, ≥3 per category), Part C buckets, second-draw exclusion, reproduction from the seed; (g) no real asset, no server, no Docker in tests |
| **05f1b adapter** (local, B, parallel to 05f1 after the golden fixture) | `packages/catalog-manifest`: **gate profile** (`evaluateGate(..., {profile})`, default `'strict'`; §4.1), `front_screen_receipt` artifact kind and strict optional `basis` on the front attestation, `profile_evidence_mixed`, `mergeA09Additions` (§4.2), `BULK_REVIEWED_PINS`, loader for `selection-r4-bulk.json` (existing `SelectionSchema`, no new policy revision) and `selection-r4-families.json`, reason vocabulary additions (`front_suspect_flipped`, `scale_outlier`, `mount_default_conflict`, `mount_geometry_suspect`, `category_cap_exceeded`, `images_near_duplicate`, `owner_drop_family`, `file_missing`, `category_pt_conflict` as information) in the tested C9 vocabularies, per-bundle `numeric_gate_only` report line; worker CLI `--additions`, `--profile bulk-abo-1`, `--selection-r4` | repo only | **strict proof (F1, F16): existing `a09.test.ts` / `manifest.test.ts` / `r3-freeze.test.ts` pass untouched, and the S run (final-v1 + supplement + selection-r3 from the same pinned inputs) after the change yields `report.json` bytes with sha `7c15cbcd…dde9`**; new tests: strict gate rejects a bulk-shaped record (`appearance_attestation_missing`, `source_flag_unknown` for `numeric_gate_only`) and refuses `numeric-gate:` evidence; bulk gate rejects a strict-shaped record in the additions bundle and a record with a visual ledger or render receipt (`profile_evidence_mixed`); a mixed run (267 strict + N bulk) keeps the 267 byte-identical in `report.records`; unknown profile string fails closed; additions collisions (id, family, double-pinned path), sibling-of-seeded accepted but never anchor; **synthetic 7,300-record scale test** (time, RSS, JSON size recorded); every reason code in the report exists in the tested vocabularies (`unrecognisedReasons` empty); package build/typecheck/lint pass |
| **05f2a discovery, select, calibration, pilot** (owner pane) | R0, R1a, R1b, **C calibration** with the policy commit, **P pilot** (§3.6); STOP, the architect reads the pilot report | server scratch only | R1a mismatches stop; counts agree with §1.2; policy sha committed before P; pilot go/no-go numbers met (§3.6): pass-through ≥ 70% of the 90 non-risky items, no OOM, container failures < 1%, projected wall time ≤ 3 days; the pilot report lists per-stage seconds, RSS, outcomes with reasons, the measured doomed-item share of S3/S4, the ABO image/metadata discovery result (F13); pilot outputs discarded |
| **05f2b waves to S4 and bundle** | `drive --through s4`, barriers after S4 and B, `build-cv2-05f-manifest.py` (S5), bundle with `COMPLETED.json` | server scratch only | every shard SUMMARY present and chained; originals unchanged (all sources re-hashed after the run); zero writes outside the base; no `renoda-veri` access; counts reconcile: admitted + quarantined = 7,299 **and per-reason totals sum to the quarantined count**; `parseA09Final` OK locally; yield reported **per family** with the per-reason distribution (F13) |
| **05f2c inspection and run 1** | authoritative inspection with the existing runbook + `a09-descriptors`/`a09-dry-run` (profile `bulk-abo-1` for additions), scp, local recompute; counts to `CV2-05f-validation.md` | server scratch; repo docs | gate recompute equals report; the 267 byte-identical in `report.records`; per-reason/per-category counts committed; expected defect rates and yield reported as measured, not as targets |
| **05f2d freeze, sheets, owner decisions** | run-1 report → `selection-r4-bulk.json` + `selection-r4-families.json` (frozen, committed, pinned) → run 2 → sample draw → S7 renders for the sample cards only → private sheets (Parts A/B/C, flag sheet) → owner decisions JSON (committed, sha recorded) → decision rules of §5 | repo (selection, decisions), private artifact | `seedAdmissible` true on run 2 with the pinned selection (merged with the 267); sample reproducible from the bundle sha; decisions recorded per id; rules applied and written down (publish / hold category / tune + fresh sample) |
| **05f3 importer + R2 + live DB (anchors, wave 1)** (after 05b/05b2/05b3 and the seed's 05c/05d) | extend the 05b importer: `kind BULK_ABO` batches, **transaction per ≤ 500 products** (advisory lock, create-only, NOOP rerun), images 2–4 (distinct sha256), one-model-per-family guard kept, deterministic price rows for the 46 ABO leaves (`seed-import-defaults.json` extension, sha pinned), vendor `renoda-acik-katalog` reused; **upload plan sharded and idempotent** (`If-None-Match: *`, HEAD verify, per-shard report, global request-rate cap) with a **documented rollback**: delete by plan sha, only objects created by that plan, never the seed's 1,068 objects; **object count and bytes are formulae printed at G-R1** from the run-2 report (`objects = Σ(1 + (mobile?1:0) + images)` over selected records, anchors only in wave 1: about 22,000–27,000 objects and 10–13 GB for ≈ 4,500 anchors; the first draft's 25–35k / 15–19 GB was wrong for anchors-only); R2/live approvals (G-R1/G-B1/G-A1 equivalents) with the plan sha, via `main` + `infra/deploy.sh origin/main` (AGENTS) | R2 `renoda-demo`, live Postgres, owner-gated | local `keyif_catalog_e2e` DB-check with a synthetic 1,200-family bundle (3 batches): exact rows, NOOP rerun, a manual edit survives, a conflicting slug is CONFLICT, concurrent applies safe, rollback keeps referenced products; local operation on `keyif_catalog` with the real bundle first; then live per the 05c/05d procedure (manual backup + restore rehearsal, plan sha, owner go); FYI line with the verified R2 figures at G-R1 |
| **05f3b siblings as variants (wave 2)** | after 05v-1/2/5/6: `FAMILY_ATTACH` batches from `selection-r4-families.json` (05v §7), whole families per batch, sibling smoke sheet first (§5), upload of sibling objects under the same sharded/idempotent/rollback rules; anchors' ids and rows are never touched | R2, live Postgres, owner-gated | per 05v-6 acceptance (anchor manual edits survive an attach, anchor withdrawn → siblings `STAGED`, family never split across batches); object count and bytes printed as formulae at G-R1; card count vs family count verified in 05f4 |
| **05f4 verification** | read-only: API counts by vendor/category/status, every image/GLB URL HEAD 200 with expected length (all, in parallel batches), 100-object GET re-hash, admin moderation queue unflooded, list/search/category-page latency with ~6k ACTIVE products (R6), editor smoke (one floor, wall, ceiling, surface item), mobile viewer smoke; **20 product pages show the credit line, the licence link and the change notice, and the credits page lists the dataset credit (F12)**; `CV2-05f-validation.md`; ClickUp status note on z8tj1hpghp | none | evidence for every claim; no unverified "passed" |
| **05f5 (optional, later)** | image recovery for `images_not_distinct`/`images_near_duplicate` quarantines (public free ABO download, A's bounded downloader rules, needs the metadata location from R1a) | per its own spec | not part of this run |

**Attribution surface (F12).** 05b2 (attribution surface, a hard prerequisite of publication) additionally requires: a per-product credit line with licence link and change notice taken from the bulk `changes` text pinned in `cv2-05f-policy.json` (so it never says "reviewed"), and **one global credits page** with the dataset citation and the six named dataset contributors from the ABO README. This spec edits neither 05b nor 05b2; the requirement is handed over here and verified in 05f4.

Checks per part: package/worker unit and lint/typecheck as in 05b §2.13; Python tests with `python3 -I -B -m unittest`; `node --test` for `.mjs`; `git diff --check`. No API/web/mobile/e2e replay unless the part changes them (05f3 touches only worker/importer and data).

## 7. Risks

| # | risk | mitigation |
|---|---|---|
| R1 | **Front flips pass the numeric screen.** A-04 never rotates; no documented orientation exists (README is silent); evidence is A's 0 flips in ~216 reviewed models (95% upper bound ≈ 1.4%); the screen covers only consensus categories and cannot see `tablo`/`hali` faces | consensus-sign policy with coverage table and shuffled-sign control (§2.3), `front_unscreened` is reported not hidden, flag sheet, ≥ 30 `tablo` + ≥ 20 `hali` photo-side cards, blocking class with exact-binomial hold, reversible `INACTIVE` |
| R2 | **Category mislabels are the largest expected defect class** (A found ~15% in the curated set); the `pt` check has almost no power | soft class with an explicit accepted rate (15%) and number shown to the owner (§5, Q2); `scale_outlier` and mount/height/depth screens are the numeric screens with real power; category editable afterwards, re-import never overwrites |
| R3 | **Brand marks stay in textures** (A removed four marks by hand: AC, fan, clock, fridge remnant; `AmazonBasics`/`Solimo` marks remain on ABO-derived assets, licensed and credited). Surfaced as a licence/brand decision for ~5,000 more products (AGENTS) | public names debranded, CC BY credit "Amazon.com" shown (05b2 hard prerequisite, F12); `brand` is a **blocking** sample class; owner confirms in Q2 |
| R4 | Image attrition is structural (sha-only distinctness, 43 of 267 in the seed incl. fixtures/SAM; ABO-only rate unknown), plus mobile, topology, scale and screen quarantines; the admitted count is unknown | the pilot measures it; reported **per family** with per-reason distribution (a family is admitted if any member passes); perceptual dHash check closes the crop/re-encode hole; 05f5 may recover images once the metadata location is known (R1a discovery) |
| R5 | Server contention (shared training/labelling box, unknown CPU/RAM), long wall time | container `--cpu-shares`/`--blkio-weight` (not `nice`), load guard between items, concurrency starts at 2, pilot go/no-go with numbers, resumable shards, owner can stop any time |
| R6 | ~6k ACTIVE products (and 05v's collapse query) may stress list/search/category endpoints and moderation/ranking assumptions made for 267 | 05f4 measures on the local DB first (same row count); index/pagination problems become a separate task before publication; no API change in 05f |
| R7 | A-04 and its proof reject some GLBs (extensions, skinned) → quarantine, by reason | accepted outcome |
| R8 | R2 cost: for anchors only ≈ 22–27k objects and 10–13 GB, so about 0–3 GB above the 10 GB free tier (≈ $0.03–0.14 per month at the published $0.015 per GB-month; not re-verified on the live pricing page); siblings later add objects. Owner approved cost (answers 2026-10-27) | exact formulae printed at G-R1 for each wave; sharded, idempotent, rate-capped upload with rollback by plan sha (§6) |
| R9 | 05b (importer, provenance schema), 05b2 (credit surface) and 05v are still specs; bulk cannot go live before 05b/05b2/05b3 and the seed, siblings not before 05v | order of gates in 05b §3.4 unchanged; local work proceeds in parallel |
| R10 | Licence is a record, not a clearance: CC BY 4.0 for data, images and 3D models with credit to Amazon.com and an indication of changes (README); dataset-construction credit to the six named contributors | same records as the 267; bulk change notice pinned; global credits page (F12) |
| R11 | The reference set (212 seeded models, 6 categories with n ≥ 8) favours "nice" curated products; the bulk tail may differ | consensus uses the candidate pool; edge panel; `front_unscreened` reported |
| R12 | Scale is dataset-attested (`ext`), not real-world; `scale_outlier` catches only gross cases | recorded as `dataset-attested-not-real-world-size`, never upgraded; `scale` is a blocking sample class |
| R13 | A policy change must not re-process 100 GB of stages | decided in §2 (F5): S1–S4 are policy-independent, every policy screen runs at S5; a policy change reruns S5/S6/S7 only and does not touch the pinned shards |
| R14 | The gate profile is the one place bulk could weaken strict | profile is a property of the additions bundle, default `strict`, unknown fails closed, base-bundle records always strict; proof = unchanged strict `report.json` sha (§4.1) |
| R15 | 05v and 05f describe the selection file differently (05v §7: one file with `families`) | r4 is split into `selection-r4-bulk.json` (existing schema) + `selection-r4-families.json`; the 05v owner folds it in |

## 8. Owner questions (two instead of four; F15)

Local work (05f0–05f1b, 05f2a up to the pilot) proceeds now; the live steps (R2/DB) wait for these answers.

- **Q2a Marka logoları.** ABO modellerinin dokularında AmazonBasics/Solimo gibi küçük logolar kalıyor (A yalnızca 4 üründe elle sildi). ~5.000 üründe bunun kalmasını kabul ediyor musun (isimler markasız, CC BY "Amazon.com" kredisi gösterilir, örnek sayfasında "marka logosu" **bloklayıcı** sınıf: örnekte 3 üründe görünürse yayın durur)? [evet] → **Owner answered 2026-10-28: evet, olur** (logos stay; the blocking sample class remains).
- **Q2b Yumuşak hata oranı.** Kategori/foto gibi hatalar yayını durdurmaz, sonradan düzeltilir. Kabul edeceğin oran: **ürünlerin %15'ine kadar** yanlış kategori (A'nın denetimi küratörlü sette %15 buldu). Örnekte 160 üründe ≥35 çıkarsa durur; yoksa yayına gidilir ve yanlış kategoriler kategori düzenlemesiyle düzeltilir. Bu sayı uygun mu? [evet, %15] → **Owner answered 2026-10-28:** evet (%15, hold at ≥35/160).

Already decided and not re-asked: Q1 variants (owner), Q3 sample before upload (owner "önce"), Q4 cost approved (owner), the 267 seed goes first, the bulk import runs under the same G-R1/G-B1/G-A1 gates and `main` + `infra/deploy.sh origin/main`. Image recovery by public download, extending the worker-derived mobile marker to ABO, and price decisions are not asked now.

## Appendix — names verified on 2026-10-27

- A's tools (`keyif-mobile-m8/tools/catalog-assets`): `prepare.mjs` flags `--input --output --worker-module --expected-worker-sha256 --runtime-receipt --mode repair|inspect --concurrency 1..4 [--previous --failures-only true]` (output directory must not exist; `results.jsonl` written at the end; per-item `receipt.json` atomic; children 768 MiB heap, 180 s);
  `normalize-origin.mjs` flags `--input --output --worker-module --runtime-receipt`, exported `contractReason`, `verifyStage`; `decode-evidence.mjs` same four flags; `render-evidence.py` run as `blender --background --factory-startup --disable-autoexec --python-exit-code 1 --python /task/render-evidence.py -- --input … --output …`; `run-a04-pilot.py` (`COHORT_MAX = 300`, `EXTRA_TREES`, `PIN` image/module/exports);
  `run-a06-final-a01.py` (A-04 outputs → repair-mode A-01); `build-a04-cohort-contracts.py` (CEILING/WALL/SURFACE_HINT tables above); `build-a09-final-manifest.py` (`SCHEMA = 'keyif.a09-final/1'`, `Store`, `encode`, `digest`, `publish`, `measured_mm_dimensions`).
- This repo: `tools/catalog-cv2/{run-cv2-05a7.py (container_argv, run_container, bounded_execute, MAX_CONTAINER_OUTPUT, previous_summary, stage_run), build-cv2-05a7-supplement.py, cv2-05a7-tools.sha256, fit-explicit-scale.mjs, render-room-cv2.py, pack/stage/smoke-cv2-05a7c.py}`;
  `packages/catalog-manifest/src/{a09-final.ts (A09RecordSchema, parseA09Final, A09_FINAL_FILES), a09-adapter.ts (A09_FLAG_DISPOSITION, mapA09Status, A09_REVIEW/BUDGET/EVIDENCE_REASONS), a09-supplement.ts (mergeA09Supplement, CV2_05A7_IDS), gate.ts (DEFAULT_LIMITS, SCALE_TOLERANCE 0.05, SCALE_ABS_FLOOR_M 0.005, ORIGIN_EPSILON_M 0.005, WORKER_MOBILE_SOURCES, appearance/front attestation checks), selection-r3.ts (A09_REVIEWED_PINS, loadPinnedSelectionRevision3), schema.ts (SelectionSchema)}`, `data/{category-roles,category-overrides-r3,selection-r3,selection-r2}.json`; `CV2-05v-product-variants.md` §7 (anchors, `FAMILY_ATTACH`).
- Computed locally from `assets/*.json` and the data files, re-checked by the architect: 7,515 ids, 4,779 families, 212 selected ABO, 7,299 candidates = 6,568 non-`perde` in 4,559 new families (3,406 singletons) + 717 siblings of seeded families + 14 `perde`; 9 siblings of dropped non-seeded families; 46 ABO slugs all in the role table; 6 absolute-size outliers, 56 category-relative outliers; binomial bounds and operating characteristics of §5 (recomputed with the exact binomial).
- Not verified: server CPU/RAM, any wall-clock of A's runs, R2 live pricing, the server location of ABO image-id → URL metadata (R1a discovery), whether the cgroup supports `--blkio-weight`.

## Owner answers 2026-10-27

- **Q1 families/variants:** write the variant-support spec (05v) and import sibling models as **variants** of their family (not one representative only, not 7,000 separate cards). 05f's import of siblings depends on 05v. Reflected in §0.3, §4.4 and 05f3/05f3b.
- **Q3 sample timing:** "önce" — the owner reviews the phone sample **before** the R2 upload and live DB. Reflected in §5.
- **Q4 cost:** approved (R2 beyond the free tier; server time free). Reflected in R8.
- **Q2 risk rule:** not answered separately; per F15 it is reduced to Q2a (brand marks) and Q2b (soft accepted rate as a number), which are the only open questions. The default hold rule of "≥ 2 same-class defects" is **replaced** by the exact-binomial rules of §5 (blocking vs soft), per F4.

## Architect findings → section

| finding | resolution | section |
|---|---|---|
| F1 gate profile (strict default; strict report bytes unchanged) | `evaluateGate(..., {profile})`, default `strict`, bundle-level, new `front_screen_receipt`, `profile_evidence_mixed`; proof by unchanged strict `report.json` sha `7c15cbcd…dde9` | §0.2, §4.1, §6 05f1b |
| F2 watchdog and output cap vs shards | computed watchdog `max(180, 60 × ceil(items/concurrency))`, S3 stays 180 s, output cap 8 MiB, `--failures-only` rejected with reason; test | §3.2, §6 05f1 |
| F3 front screen | consensus sign (≥ 85%, references agree), siblings-share-sign exemption, `front_unscreened` not quarantine, review list ≤ 150 + flag sheet, shuffled-sign control ≥ 90%, reference flag rate ≤ 5%, README STOP dropped, ≥ 30 tablo / ≥ 20 hali cards, calibration before pilot | §2.3, §5, §3.6 |
| F4 sample decision rule | blocking (`front`,`broken`,`scale`,`brand` + `mount`) vs soft; second draw at 3 and hold at ≥ 4 of 160 (or ≥ 5 of 260 combined), with both probability series (§5); soft accepted rate 15%, hold ≥ 35; second draw 100 with ≥ 5 of 260; mount/geometry screens with real power, `pt` check information only; "default ok" time plan | §5, §2.4, §7 R2 |
| F5 synthetic A-04 evidence; S1–S4 policy-independent | exact reviewer pattern `numeric-gate:…`, `view_receipt_sha256` = front-feature row sha, pinned `contractReason` test, refused by strict; all policy screens at S5 | §2 intro, §2.2, §7 R13 |
| F6 mount rule | `bulk-mount-defaults.json`, `yatak-basligi` FLOOR (owner-visible default), `mount_default_conflict` count zero, depth screen dropped, category-relative screen + `categoryCaps`, ≥ 10 wall / ≥ 5 ceiling cards and a mount question | §2.2, §5 |
| F7 run structure, r4 | merged runs over final-v1 + supplement + additions; r4 = r3 + anchors; `mergeA09Additions` checks; anchor rule `(admitted, no front flag, images desc, triangles desc, id)`; lighter file shape + families side file; synthetic 7,300 scale test | §4.2, §4.4, §6 05f1b |
| F8 nice/ionice ineffective | `--cpu-shares=128`, `--blkio-weight=10` (probed), load guard between items, claim withdrawn | §3.2 |
| F9 owner-pane choreography; pilot vs calibration | single `drive` mode with `STATE.json` chain, five barriers; order R0, R1a, R1b, C, P, D; pilot go/no-go numbers; pilot outputs discarded | §3.3, §3.6 |
| F10 dropped families re-enter | `excluded-families.json`, `owner_drop_family`, 9 models asserted | §1.2 |
| F11 factual drifts | 6,568 / 4,559 / 3,406; 251 of 253 mobile base rate; one consistent sample-render count (the first draft's 160 + 40 = 200 became ≈ 500 cards once the architect's coverage, flag and sibling sheets were added, so the render estimate is restated and left to the pilot); scale-screen dimension stated; no duration promised | §1.2, §2.1, §2.4, §3.1/3.5 |
| F12 licence/attribution | bulk change notice pinned; global credits page; `numeric_gate_only` visible; 20-page verification in 05f4; `brand` blocking | §2.4, §6, §7 R3/R10 |
| F13 image attrition | ABO-only rate unknown, pilot measures; dHash screen; R1a read-only metadata discovery; per-family yield | §2.4, §3.6, §7 R4 |
| F14 R2 objects/bytes/cost | formulae printed at G-R1 per wave; anchors-only 22–27k objects / 10–13 GB; sharded idempotent upload, rate cap, rollback by plan sha | §6 05f3/05f3b, §7 R8 |
| F15 owner questions | Q1/Q3/Q4 answered by the owner; Q2 reduced to brand marks + soft accepted rate as a number | §8 |
| F16 part split and acceptance | 05f2a–d, 05f3b, golden fixture first, acceptance additions (yield go/no-go, scale test, vocabularies, per-reason sum, strict report sha, pinned `contractReason`) | §6 |
| F17 shared container code | pinned-byte import or `cv2_container.py`, argv-equality test; processing order stated (all models in one pass, cost measured at the pilot) | §6, §4.4 |
| F18 sample statistics wording | bounds for Part A only; coverage and edge parts excluded from rates; second round stricter, both reported; undetectable defects stated | §5 |
| F19 hygiene | policy and candidates re-hashed before/after every stage; anchors-only export ≈ 12 GB; F8/F2 flags in the argv test; shas recomputed locally after scp | §1.2, §3.4, §6 |
