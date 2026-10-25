# Delivered visible subagent reports since Claude resumed

Only `SubagentHandback.message` visible final reports are reproduced. Hidden reasoning, tool results and raw transcript records are omitted. All timestamps UTC. Parent context/old task prompts inside a subagent source are not treated as human authority.


## agent-a0b5e3e7a71cc0d19 — L126 — 2026-10-24T09:53:54.640Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-a0b5e3e7a71cc0d19.jsonl`; SHA-256 `61d6cdda7bc162c12937fcf20671954108d9595b1c1fba0ee9dafaedb4cb5168`.

**Verdict:** the code is sound and safe to merge after 3 targeted fixes (findings 1–3). The four items below check out against the spec. Tests: catalog-manifest 69/69 passed, worker 39/39 passed (I ran both).

**Spec rules that hold**
- **Rules:** M1 (max of 5% or 5 mm per axis, no axis swap), M2 (axis mapping and basis kind per source), M3 (origin rules, attestations tied to the handoff file), M4, M9, M10, M11 and the M12 denylist all match the spec.
- **Category roles:** the 96-row table exactly matches the 96 canonical leaves in `seed/catalog.json`. `kirlent` and `eviye` surface as taxonomy blockers.
- **ESLint:** the new `apps/worker/eslint.config.mjs` spreads the whole root config and only adds `no-restricted-imports`, so **no root rules are dropped**. Root-relative globs (`apps/api/**`, `seed/assets/**`) become inert for worker files, which is harmless.
- **Build/exports:** identical to scene-schema (same tsup esm+cjs, same exports map). CI's `--filter './packages/*' build` builds `@keyif/jobs` first.

**Findings**

1. **Medium – CLI exit code.** `apps/worker/src/catalog/cli.ts:443` uses `report.blocked ? 2 : 0`. Thousands of unselected ABO records are always quarantined, so every realistic run exits 2 even when `seedAdmissible` is true. Fix: return `report.seedAdmissible ? 0 : 2`.

2. **Medium – selection is built from the data it checks (M6).** `cli.ts:409` derives the selection from the same manifests with `createSelection`, so `selection_mismatch` can never fire, and a "selection revision" (M8) cannot be supplied. Fix: add a `--selection` input that is hashed and validated. Keep `createSelection` only as a bootstrap or emit mode.

3. **Medium – category roles that look wrong** (`data/category-roles.json`). These would cause systematic origin failures:
   - `beyaz-esya/davlumbaz` is floor; a hood should be wall (or ceiling).
   - `elektronik/guvenlik-dedektor` is floor; should be ceiling or wall.
   - `mutfak/mutfak-dolabi` and `banyo/lavabo-dolabi` are wall, but base cabinets and vanities usually stand on the floor.
   - `elektronik/televizyon` is wall, but ABO TVs mostly have stands.
   - `bahce-balkon/semsiye-tente`: an awning is wall-mounted.
   
   Fix: have the owner review these rows, or split the leaves.

4. **Low – the scale evidence can be faked.** `gate.ts:155` only checks that `evidenceSha256` matches some input file. A SAM `approved_nominal` basis could point at `sam3d-sources.json` and turn `dims_m` back into an approved basis. Fix: approved-nominal and fixture basis must reference a dedicated input that is not a source list.

5. **Low – status vocabulary is guessed** (`adapters.ts:88-97`). `success`, `VALIDATED`, `ADMIN_REVIEW`, `budgetfail` and `failed_budget` are guesses (two are DB enum values), not tokens seen in processed output. `success → ok` could admit records by accident. Fix: keep only confirmed tokens and test each one.

6. **Low – partial outputs.** `cli.ts:428-431` writes the four files one after another. If a later output path already exists, the earlier files stay on disk. Fix: check that all four paths are absent before writing any.

7. **Low – denylist misses descriptions.** `gate.ts:151` checks `nameTr` only. Also check `descriptionTr`.

8. **Low – stricter than spec on images.** `gate.ts:266` fails if *any* image is under 800 px. The spec asks for ≥2 distinct images at ≥800 px. Count only qualifying distinct images, or record the stricter rule in the spec.

9. **Nit:**
   - `evaluateGate` silently uses the role-table keys when `canonicalLeaves` is omitted (`gate.ts:73`). Make it required.
   - The handoff file is identified by filename (`gate.ts:95`). Pass its hash explicitly instead.
   - The package uses `node:crypto` and `Buffer`, so unlike scene-schema it will not run in a browser.

**Missing tests**
- A unit test that `category-roles.json` exactly matches the `seed/catalog.json` leaves; today only the CLI checks this at runtime, so CI won't catch tree drift.
- SAM `review` rows end up with `selectedSeed=false`.
- A selected record in a category mapped to `opening` (e.g. `perde`) blocks the whole bundle.
- Missing `descriptionTr` on its own blocks.
- Shuffled input rows and manifest order still give byte-identical output.
- Negative cases for the `back-bottom` and `opening-bottom-centre` origin rules.
- `scale_evidence_missing`.
- Any test of the `dry-run` CLI path: only `inspect` is covered (`inspect.test.ts:148`). Dry-run was checked only by a throwaway script in `/tmp`.

Files: `/Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/src/gate.ts`, `/Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/src/adapters.ts`, `/Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/data/category-roles.json`, `/Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/catalog/cli.ts`


## agent-a0b5e3e7a71cc0d19 — L169 — 2026-10-24T10:16:12.061Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-a0b5e3e7a71cc0d19.jsonl`; SHA-256 `61d6cdda7bc162c12937fcf20671954108d9595b1c1fba0ee9dafaedb4cb5168`.

**Re-verification of CV2-05a fixes:** all eight items (C1-C5, C7-C9) are verified and the listed missing tests exist and check real behaviour. I found 3 new low-severity issues. I re-ran both suites: catalog-manifest 87/87 passed, worker 5 files / 46 passed.

**Per item**
- **C1 – verified.** `cli.ts:335` returns `seedAdmissible ? 0 : 2`. The synthetic dry-run test checks exit 0 while unselected records sit in quarantine.
- **C2 – verified.** `--selection` is now a required input with kind `selection`, so it is hashed into the artifacts. It is checked with `SelectionSchema`, and the gate compares its artifacts against the manifest artifacts. `emit-selection` is a separate mode (`cli.ts:280`). `review.test.ts:175` covers bootstrap, a changed selection being blocked, and byte-identical repeats.
- **C3 – verified.** The table now uses `{role, mounts, defaultMount, originRules}`, and all six orchestrator mount decisions are in the data. A mount outside `mounts` blocks with `category_role_mismatch` (`gate.ts:148`). The origin rule is looked up per mount and source. The data is internally consistent: every default and rule key is in `mounts`.
- **C4 – verified.** The gate requires the evidence artifact's `kind` to match the basis kind (`gate.ts:160-167`). The CLI also checks each processed basis against a matching record in the dedicated evidence file (`cli.ts:232-246`). Passing a source list as evidence fails parsing or the kind check.
- **C5 – verified.** Only `ok`, `review` and `budget_failed` are accepted (`adapters.ts:89-96`), and there is a test for each token plus near-miss values.
- **C7 – verified.** `gate.ts:151-155` checks `descriptionTr` as well, with a test.
- **C8 – verified.** At least 2 distinct qualifying images are required; small extra images are allowed but not counted (`gate.ts:262-269`), with a test.
- **C9 – verified.** `canonicalLeaves` and `handoffSha256` are now required parameters. A test uses a renamed handoff file and a wrong hash.

**New issues (all low)**
1. `cli.ts:281`: `emit-selection` records every loaded input in the selection's artifact list, including processed facts and evidence files. If the facts file is later re-inspected, the dry-run throws `Selection artifact mismatch`, which ties selection revisions to facts revisions. Record only the `source_list` and `taxonomy` inputs.
2. `schema.ts:42-57`: the schema does not enforce that `defaultMount` is in `mounts` or that `originRules` keys are a subset of `mounts`. The current data is fine, but a future edit could break this silently. Add a refinement.
3. `adapters.ts:76`: ABO records always get the category's default mount (matches C3 as written). Wall-mounted ABO TVs and cabinets will therefore fail the floor origin check. Note this in the validation report as an expected blocker.


## agent-a2b5c1bcf5a665ebf — L115 — 2026-10-24T18:15:50.455Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-a2b5c1bcf5a665ebf.jsonl`; SHA-256 `52a998ef0ad00cb248127351903e74ba60d1cb835bb6de17294311be76788d94`.

**Verdict: changes requested.** One real bug: the public-name derivation lets brand leftovers through on the real curated data. Everything else holds up.

What I verified:
- **Tests pass:** manifest 97, worker 49, api 61.
- **Nominal sizes:** the table matches the spec exactly (29 rows, roller-blind removed). It parses as `approved_nominal` with provenance.
- **Selection over A's real lists:** 215 curated ABO minus 3 perde gives 212. SAM ok 30 minus roller-blind gives 29. Total 241.
- **Mount override:** simulating it on A's SAM list overrides exactly the 8 items in A2 (floor to surface). Every role has an origin for every mount it allows.
- **Frozen inputs:** the 113-row tree, `20261022101000` and A's files are unchanged. A's files have 02:03 mtimes and are untracked.
- **Migration:** it only adds rows, fails closed on a missing parent or a wrong parent, and is safe to re-run. Its timestamp comes after `20261023080000`. sortOrder 9, the room tags and the CV2-02 §9.1 M8-merge line all match.
- **Hardcoded totals:** none in product code.

**Findings**

1. **High: `packages/catalog-manifest/src/names.ts:3-12`. Brand leftovers in public names on 7 selected ABO records (223 across the full list).** I ran the derivation over `abo-mapped.json`. The gate admits names like these:
   - "Amazon Basics Pendant Lamp…" becomes "Basics Pendant Lamp…". `amazon(?:basics|\s+brand)` does not match "Amazon Basics" with a space.
   - "Marque Amazon - Movian - Armoire…" becomes "Marque - - Armoire…". The same happens with "Marca Amazon" and "Marchio Amazon".
   - "Dorffel Bed, King , Gray" keeps a space before the comma.

   Fix:
   - Change the token to `amazon\s*basics`.
   - Add `(?:marque|marca|marchio|marke)\s+amazon`.
   - In `tidy`, collapse runs of separators inside the name and remove spaces before a comma, e.g. `.replace(/\s*([,;:|–—-])(?:\s*[,;:|–—-])+/gu,' $1').replace(/\s+,/gu,',')`.
   - Add these real names to `fixtures/source-name-samples.json`. It has only 6 samples today, all simple prefixes.

2. **Medium: `packages/catalog-manifest/src/selection-policy.ts:8-10`. The exclusion is a category rule, not the 3 reviewed ids.** It matches A's data today, but any curated perde added later would be dropped silently. Spec §2 says "the 3 curated perde ABO ids". Fix: list the 3 modelIds plus `roller-blind` explicitly, or fail if the number of matches differs from the reviewed list.

3. **Low: `apps/api/prisma/migrations/20261024090000_catalog_kirlent_leaf/migration.sql:7-10`. No depth guard.** If `dekorasyon` has drifted away from the root, kirlent gets depth `decor_depth+1` and can break the 0..2 limit (FR-CAT-01). Fix: `IF decor_depth <> 0 THEN RAISE EXCEPTION …` (or check `parent_id IS NOT NULL`), and add a test for it in `catalog-kirlent.test.ts`.

4. **Low: `packages/catalog-manifest/src/schema.ts:128`. `publicName` is saved in the manifest but the gate ignores it.** The gate recomputes the name at `gate.ts:154`, so a hand-edited manifest can show a different name than the one that gets checked. Fix: either drop the stored field, or have the gate fail when the stored and recomputed names differ.

5. **Nit: `apps/worker/src/catalog/cli.ts:332-337`.** `selected` always equals `total` in `taxonomyBlockers` and is always 0 in `taxonomyQuarantine`. Simplify to a plain count.

6. **Missing tests:**
   - The real-data name cases from finding 1.
   - Migration depth guard.
   - A test that the 3-perde policy refuses a 4th curated perde.
   - An end-to-end check that the real SAM list gives exactly the 8 `mount_overridden` items.

Well done: one whole-word matcher shared by the brand check and the stripping (fixes "riveted"), deterministic exclusion ordering, and schema checks that reject an excluded id that is still selected.


## agent-a2b5c1bcf5a665ebf — L150 — 2026-10-24T19:12:24.151Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-a2b5c1bcf5a665ebf.jsonl`; SHA-256 `52a998ef0ad00cb248127351903e74ba60d1cb835bb6de17294311be76788d94`.

CV2-05a2 F1–F6 follow-up: all six fixes are verified. One new issue, low severity. I made no edits and ran no DB or network calls; the package suite passes 106/106.

- **F1: verified.** I reran the new regex and `tidy` (`names.ts:3-15`) over A's real lists. All 215 curated names come out clean: none empty, no brand token, no separator run, no space before a comma. The committed fixtures match A's real data (`curated-abo-names.json`: 215 rows, same ids and source names; `sam3d-sources.json`: same content, only formatting differs). The test at `manifest.test.ts:1112` runs the derivation over all 215.
- **F2: verified.** `selection-policy.ts` lists the 3 perde ids plus `roller-blind`. `validateSelectionPolicyCandidates` (called at `adapters.ts:160`) and `applySelectionPolicy` both throw `selection_exclusion_mismatch` on a 4th curated perde or a changed set. Tests at `manifest.test.ts:1159-1171`.
- **F3: verified.** The migration now stops with an error unless `dekorasyon` is a root (depth 0 and no parent). Covered in `catalog-kirlent.test.ts:38`.
- **F4: verified.** A stored `publicName` that differs from the recomputed one fails with `public_name_mismatch` (`gate.ts:155-156`). Tests at `manifest.test.ts:1176,1184`.
- **F5: done.** `cli.ts`: `selected` now always equals `total`. The field is kept only so the report format stays the same, which is acceptable.
- **F6: verified.** The test at `manifest.test.ts:1186-1223` uses the real SAM list and finds exactly the 8 overridden items (floor to surface), with 29 selected.

**New issue (low):** across all 7,515 ABO names, 4 unselected German names still get through, e.g. "Amazon Marke - Movian Lek Schreibtisch" becomes "Marke - Lek Schreibtisch". The token only covers "Marke Amazon", not the reversed "Amazon Marke". This will matter once the full live import of ~7,500 ABO items runs. Fix at `names.ts:4`: change the token to `amazon(?:\s*basics|\s+brand|\s+marke)?` and add one of these names to `source-name-samples.json`.


## agent-a3501eae7a2d476a0 — L125 — 2026-10-24T09:16:16.532Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-a3501eae7a2d476a0.jsonl`; SHA-256 `89f332787f5c67ac378d0674a61644b1f893607b533063a309c0581e37318de8`.

**Verdict: APPROVE WITH CLARIFICATIONS.** The split is right: a pure `packages/catalog-manifest` plus a read-only inspector in the worker. The scope matches umbrella 05a (`CV2-05-seed-import.md:65`). There is no 05b persistence, 05c variant work or 05d seed rollout in it. Nothing below needs rework. Each point is a must-state before handing to %30.

1. **The "existing 5 %" tolerance does not exist in asset code.** The only asset scale rule is 35 % with width/depth swapped, in `glb.ts:337` and `admin-assets.controller.ts:42`. The 0.05 value at `scene-engine/validation.ts:126` is a wall-placement tolerance. Declare 5 % as a new named catalogue limit: `|measured−basis|/basis` per axis, no swap. Add an absolute floor: rugs have a 6 mm axis (`abo-mapped` hali, e.g. `0.006`), where 5 % is 0.3 mm. Spec line: 05a:56.

2. **What `ext` is.** It is the glTF `[x,y,z]` extent, Y-up, in metres:
   - all 816 hali rows have their smallest value at index 1;
   - all 125 ayna and 608 tablo rows have it at index 2;
   - all 84 lambader rows have their largest value at index 1.
   So x→width, y→height, z→depth is sound and matches `GlbReport.size` (`glb.ts:24`). But `ext` describes the same source mesh, so it proves the GLB was not rescaled. It does not prove real-world size. Name the kind `source_model_extent` and report it as dataset-attested.
   - **SAM:** the only size it has is `dims_m` = final model bounds (handoff:35), which is circular. Mark it `scale_basis_missing` until A supplies approved nominal sizes.
   - **Fixtures:** they need the `gen_fixture.py` parameters from the processed manifest; if those are absent, block.

3. **Origin and front rules contradict the handoff, and front cannot be measured.** ABO wall items are centred on the back face (handoff:31-32). Fixture and SAM wall items have the back face at 0 and the bottom at 0 (handoff:33-34). So the origin rule has to be per source.
   - Ceiling (avize-sarkit, plafonyer, tavan-vantilatoru) and surface mounts have no rule (05a:57).
   - Origin can be checked from bounds with an epsilon.
   - Front +Z and real-world appearance must be recorded as `attested` with a reference to the handoff file's sha256, kept apart from measured facts in the report (architect review §5).

4. **PBR is undefined.** `inspectGlb` has no material facts (`glb.ts:229-264`). Define the measured facts: every primitive has a material, there is no `KHR_materials_unlit`, and the material count. "Genuine photos" means only: ≥2 distinct sha256, measured size, an explicit role and licence. It does not detect near-duplicate images. Say so.

5. **Status and the 53 failures.** The rule at 05a:63 must not become a hardcoded id list. Status comes only from processed facts, mapped through an explicit, tested vocabulary where any unrecognised value becomes `unknown`. "53" is only an observation in the validation report.

6. **Selection and bundle.** The bundle spans three source sets, but the gate takes one manifest (05a:17, 05a:52). Add a hashed `selection` artifact and `evaluateGate(manifests[], selection, …)`.
   - Fixture names are not in any local input, so fixture selection cannot be frozen until the manifest arrives.
   - The 3 SAM review items must be left out of the selection, not selected and then failed.
   - A selected item whose role is not `object` blocks the whole bundle; it is not just "staged" (05a:21 vs umbrella:18, 41).

7. **Mount and role have no source in the repo.** `abo-mapped` has no mount field. `seed/catalog.json` categories carry only slug, name, nameEn, parentSlug, sortOrder and roomTypes. Placement rules exist only in the DB (`schema.prisma:443`). Require a reviewed, hashed category→{role, mount} table as an input.

8. **Expected blockers to tell the owner now:**
   - `kirlent` (222 ABO, 4 curated) and `eviye` are not canonical leaves.
   - The 3 curated `perde` are opening role (CV2-04).
   - SAM source photos are remote URLs that the inspector will not fetch.
   With all-or-nothing, the selected bundle will fail until there is a taxonomy decision or a selection revision.

9. **Family key encoding.** 88 of the 4,779 keys contain non-ASCII or mangled text (e.g. `étagère`, `ch ne`). The longest is 102 characters. Specify NFC, byte-exact keys and a length bound for `abo:family:<key>`, or an opaque id frozen in the registry.

10. **Inspector safety:**
    - Import only `glb.ts`, `sharp` and the pure package. Never `config.ts`, which loads `.env` and requires `DATABASE_URL` and S3 settings at import (`config.ts:4,13-19`), nor `db.ts` or `storage.ts`. Enforce this with an eslint `no-restricted-imports` rule or an import-graph test.
    - Use `lstat` on every path component plus `O_NOFOLLOW`. Hash the same buffer that gets parsed.
    - Cap file size before reading (failed ABO files are over 5 MB) and set sharp `limitInputPixels`.
    - Open the output with `wx` and mode 0600.
    - `maxTextureSize = Infinity` (`glb.ts:247`) becomes `null` in JSON; make it an explicit `unreadableTexture` fact.
    - Say whether manifest paths resolve relative to the root or to the manifest.
    - Keeping the inspector in the worker is fine; a separate tools package would duplicate the gltf and sharp dependencies.

11. **Build and limit sources:**
    - Copy `scene-schema`'s tsup/esm+cjs setup, pin `zod` 4.6.1, add the package to the worker's dependencies; CI already builds `packages/*` (`ci.yml:101`).
    - Primary limits come from `DEFAULT_ASSET_BUDGET` (`packages/jobs/src/index.ts:54`).
    - The mobile 25 000 / 1 024 limits exist only in the env-loading `config.ts:25-26`, so define them as pure constants.
    - Gate the mobile file's bounds against the primary's bounds.

12. **Turkish names.** They are absent from all four inputs. State whether a missing `nameTr` blocks the selected seed (umbrella:31) or is deferred to 05d. If it is gated, add a debranding denylist check (Amazon, AmazonBasics, Rivet, Stone & Beam, Solimo).

This was a read-only review: I made no edits and ran no tests, DB, network or server actions.


## agent-a4304047265a41024 — L71 — 2026-10-24T04:19:09.458Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-a4304047265a41024.jsonl`; SHA-256 `f1656f3a0e8c21d541812f278bb730fa5144dee78748ca0dbe3b15210acb3c4c`.

**Verdict: APPROVE WITH CLARIFICATIONS.** I found no c2 leak: lock order and the product-first helper stay deferred (spec lines 5 and 60–61). §1, §2, §4 and §6 are captured correctly. One issue: rule 3 also says "vendor asset list" gets a query-level filter, which is redundant (see item 10). The items below are hidden decisions the implementer would otherwise have to make.

1. **Name the geometry check for each route** (rule 4 says "as the consumer needs"):
   - Identity only, no geometry check: VendorAssets list, one and makeCurrent; vendor request list, one and create; AdminAssets approve and reject; the status route.
   - `hasRequiredDimensions`:
     - vendor upload (declared size only, vendor-assets.controller.ts:127). Run it after FILE_REQUIRED/ASSET_FORMAT and before count/put (:105-107).
     - admin deliver (admin-model-requests.controller.ts:233), before put (:184).
     - retry when the source is not GENERATED.
   - `hasRequiredGeometry`:
     - parametric, which uses anchorType (:155). Run it before the photo `findFirst` (:146).
     - retry when the source is GENERATED (admin-costs.controller.ts:149).
     - AdminAssets detail, whose payload includes anchorType (admin-assets.controller.ts:155). Run it before presign (:174) and before the versions/modelRequest reads.
2. **Lists get the identity filter only.** width/depth/height/anchorType are NOT NULL (schema.prisma:539-542), so dimension narrowing of list rows is a no-op. Forbid filtering rows after pagination.
3. **Exact errors for wrong kind and malformed geometry.** Each route keeps its existing NOT_FOUND (the 03b3b convention):
   - vendor routes: `NOT_FOUND 'Not found.'` from assertOwned (tenant.service.ts:45)
   - deliver: 'Request not found.' (:181)
   - retry: '3D job not found.' (admin-costs:139)
   - detail and asset claims: 'Asset not found.'
4. **Retry order.** The identity/geometry check must run before `ASSET_NOT_RETRYABLE` (admin-costs:141). Otherwise an unsupported parent leaks as a 409.
5. **Which claims have a captured productId:**
   - **AdminAssets claim:** nothing is captured, because the asset is read after the claim (:118). Use the relation filter only; the fallback becomes `count({id, product:{kind:'OBJECT'}})` (:197).
   - **Status claim:** nothing is captured. The fallback must be `findFirst({id, product:{kind}}, select status)` so the existing message still works (:143-151); a count is not enough.
   - **Retry:** `asset.productId` goes into the claim (:143), the fallback and the compensation (:158).
   - **Deliver:** `request.productId`.
6. **Approve's linked request.** Rule 7 says both "completes only where" and "rejects". Specify that inside the transaction, after the claim, it does `findUnique({deliveredAssetId:id})` (the field is unique, schema:899):
   - If the request exists and its productId ≠ asset.productId, throw 404 'Asset not found.' and roll back.
   - Otherwise run `updateMany({deliveredAssetId, productId: asset.productId, status: IN_PROGRESS})` (:121-124). So yes, productId is required.
7. **Missed path:** the AdminAssets detail `modelRequest` enrichment looks up by deliveredAssetId alone (:169). Give it the same-product read tuple, returning null on a mismatch.
8. **Admin request list enrichment** (:117-123). Query by the (id, productId) pair, or select productId internally and strip it. The `deliveredAsset` shape {id,status,version,rejectionReason} must stay unchanged.
9. **Deliver revalidation inside the transaction:**
   - Add `product_id` to the `FOR UPDATE` select (:189-190) and compare it with `request.productId`. A mismatch returns 404 'Request not found.', not the 409 currently thrown inside the transaction.
   - Kind cannot change (trigger in migration 20261023080000:10-22), so no product re-read is needed.
   - Explicitly forbid any product row lock (FOR UPDATE, FOR SHARE or FOR KEY SHARE): that is c2.
   - The previous-delivery check (:195) selects productId. A mismatch returns 404; a missing previous asset still passes through, as today.
10. **Vendor scoping wording:**
    - Vendor asset routes are already scoped by `owned()` plus the kind check. The list filter in rule 3 is optional and redundant.
    - The vendor request list has no count and no pagination; only its `findMany` where clause changes (vendor-model-requests:80-86).
    - In `one`, select kind internally and strip it before returning.
11. **Order in create:** the kind check goes immediately after assertOwned (:123), before PHOTOS_COUNT (:129). Vendor nested NOT_FOUND and ASSET_NOT_VALIDATED stay reachable only for owned OBJECT roots.
12. **Retry and late-race honesty.** Kind cannot change, so the only late races left in deliver are request status, product_id and the previous delivery. Tests should target those.
13. **OpenAPI/client byte-identical is realistic.** nest-cli.json has no swagger plugin and handlers return Prisma types, so return types never reach the spec. It holds as long as no decorator or DTO changes. Evidence is `openapi:export` diffed against the committed spec, plus the regenerated `packages/api-client` with no diff.

All five controllers' routes are otherwise covered: vendor assets ×5, vendor requests ×3, admin requests ×3, admin assets ×4, costs ×2.


## agent-a471fb7325efadc2d — L342 — 2026-10-25T06:56:56.168Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-a471fb7325efadc2d.jsonl`; SHA-256 `4a318749a5fd0a953d568b821529b3aa948b91e5bc4cfeafc9a18f2ed713ab11`.

CV2-07b is implemented in the worktree on `feature/catalog-v2` and left uncommitted. All five required checks pass. The Playwright spec is written but has not been run, and nothing has been checked in a browser.

**Check results (2026-10-25)**
- `pnpm --filter './packages/*' build` → exit 0
- `pnpm --filter @keyif/web typecheck` → exit 0
- `pnpm --filter @keyif/scene-engine exec vitest run` → 18 files, 266 tests passed
- `pnpm --filter @keyif/web exec vitest run` → 30 files, 254 tests passed (was 27 files, 230 tests)
- `pnpm lint` → exit 0
- The new e2e spec also typechecks on its own (`tsc --strict`).

I made no commits, push, deploy or server changes, and ran no DB, Redis, storage, network or Playwright commands. The untracked `CV2-03-assets-handoff.md` and `assets/` are untouched.

**What was built**
- **Shared wall choice (D3):** new `wallMount.ts` in scene-engine. It picks walls long enough for the item whose inward side holds the item centre, ranks them by distance from the back-face midpoint, and breaks ties within 1 cm by lowest index. The drag snap now uses it too, and the wall-face drag branch reuses the same placement maths.
- **`setItemAnchor(itemId, 'FLOOR' | 'WALL'): boolean`:**
  - One `commit()` per switch.
  - Floor → wall: position on the chosen wall, rotation per D5, height from the category table under the lowest ceiling over centre and corners (D4).
  - Wall → floor: keeps the wall-facing angle, steps 0.02 m in, then runs the extracted floor pipeline (`settleOnFloor`, now also used by `moveItem`). If `wallIndex` is invalid, it keeps the stored angle and skips the step.
  - Refusals return false with no history entry: same anchor, anchor not allowed, item not on floor/wall, unknown item, item with children, drag in progress, no wall long enough.
- **`addItem`:** wall items get their height from `defaultWallMountHeight`. `addBundle` keeps the 1.4 m base (D9). No existing tests needed changing.
- **`replaceItem` (D8):** guard on `allowedAnchors ?? [anchorType]`; wall items are re-projected for the new depth and width; bottom is `min(y, maxY)`. The CatalogSheet prop is now `allowsAnchor` and sends `?allowsAnchor=`; EditorPage passes the item anchor.
- **Toolbar switch (D1/D2):** new `MountSwitch.tsx`, a two-option radio group.
  - Shown when the product allows both FLOOR and WALL, in every mode except walkthrough.
  - Arrow keys move and choose; key events don't reach editor shortcuts.
  - The wall option is disabled with a tooltip and screen-reader reason when no wall is long enough.
- **Chip and badge (D11):** "Montelenebilir" chip in CatalogSheet (add mode only) and DiscoverPage (local state; curated home modules hide while it is on), with an empty-state text. `ProductQuery` gained `mountable`/`allowsAnchor`, `ProductCard` gained `mountable`, and cards show a wall-mount badge.
- **i18n:** tr/en strings for the control, tooltips, chip, badge and empty state.
- **D10:** the proxy glyph and `Lights.tsx` are unchanged. The remaining `product.anchorType` reads are the product default or fallback, not places where the item anchor is meant.

**Tests added:** every D13 case is covered.
- Engine helper: 6 tests.
- Store (`editor.mount.test.ts`): 18 tests, including exact undo, L-shaped room with the short-wall refusal, dropped-ceiling clamp, raised-floor wall → floor, deeper replacement with no WALL_PENETRATION, and floor → wall → floor with no BLOCK.
- Toolbar component: 4 tests (visibility per mode and product, radio behaviour, disabled reason).
- Chip: CatalogSheet asserts `mountable=true` on the real request URL; DiscoverPage has its own test.

**Prepared e2e (`apps/web/e2e/mount-switch.spec.ts`, mobile + desktop)**
- Fixture over HTTP only: vendor registers, admin approves, product created in the `televizyon` leaf, photo uploaded, parametric model generated and polled to VALIDATED, product activated.
- Flow: place the TV → switch to wall → save (expects WALL, wallIndex 0, y ≈ 0.75) → undo/redo → ArrowLeft back to floor → save (FLOOR) → chip filters the catalogue → fixture cleaned up.
- The isolated stack needs the worker running for the parametric model, plus the seeded admin, the CV2-07a placement rules, and MinIO.

**Open points**
1. **Behaviour changes to review:**
   - The drag snap now skips walls shorter than the item.
   - Its inward-side test uses the item's current centre, so in convex rooms dragging past a wall doesn't jump to another wall.
   - In `moveItem`, floor height is now read at the clamped position instead of before clamping.
2. **Nothing checked in a browser**, including how the two text options wrap in the toolbar on a phone. Your isolated e2e run is still needed.
3. **Height of fixed-height wall items:** they use `pinnedHeight`, which only reads the ceiling at the centre. No category that allows both floor and wall is fixed-height today.
4. **Remaining workflow:** independent Code and web/editor reviews, then the local commit.

Files are in /Users/ulasctmac/projects/keyif-catalog-v2:
- New:
  - packages/scene-engine/src/wallMount.ts
  - packages/scene-engine/src/wallMount.test.ts
  - apps/web/src/editor/three/MountSwitch.tsx
  - apps/web/src/editor/three/MountSwitch.test.tsx
  - apps/web/src/editor/editor.mount.test.ts
  - apps/web/src/pages/DiscoverPage.test.tsx
  - apps/web/e2e/mount-switch.spec.ts
  - docs/tasks/catalog/CV2-07b-validation.md
- Modified:
  - packages/scene-engine/src/index.ts
  - apps/web/src/editor/editor.store.ts
  - apps/web/src/editor/three/PlacedItemMesh.tsx
  - apps/web/src/editor/sheets/CatalogSheet.tsx
  - apps/web/src/editor/sheets/CatalogSheet.test.tsx
  - apps/web/src/editor/EditorPage.tsx
  - apps/web/src/catalog/catalog.api.ts
  - apps/web/src/components/catalog/ProductCard.tsx
  - apps/web/src/pages/DiscoverPage.tsx
  - apps/web/src/i18n/locales/tr.json
  - apps/web/src/i18n/locales/en.json


## agent-a471fb7325efadc2d — L432 — 2026-10-25T11:49:49.055Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-a471fb7325efadc2d.jsonl`; SHA-256 `4a318749a5fd0a953d568b821529b3aa948b91e5bc4cfeafc9a18f2ed713ab11`.

All 16 items in CV2-07b-review-fixes.md (U1–U8, C1–C8) are applied with tests, and all five checks pass. Nothing is committed. As before: no DB, network, server or Playwright commands; `apps/worker` and the untracked A files are untouched.

**Check results after the fixes**
- Packages build: exit 0.
- `pnpm --filter @keyif/web typecheck`: exit 0.
- Scene-engine vitest: 18 files, 268 tests passed (was 266).
- Web vitest: 30 files, 263 tests passed (was 254).
- `pnpm lint`: exit 0.
- The e2e spec also typechecks on its own (strict).

**UI fixes (U1–U8)**
- **Keys:** the switch now stops only the arrow keys, so Ctrl/Cmd+Z, Ctrl+S, Escape, Delete and R reach the editor again.
- **Disabled option:** tapping it shows the reason in a `role="status"` line; only the disabled option carries `aria-describedby`, and enabled options have no `title`.
- **Phone layout:** visible labels are "Zemin" / "Duvar" (en "Floor" / "Wall"), with the full phrase as the accessible name. Segments are `h-full min-w-8`, the group has no padding, and the switch now sits just before Replace/Delete.
- **CatalogSheet chip:** the chip state now lives in the navigation state, so a rail branch change resets it.
- **Badge:** sits top-right under the 3D badge in both CatalogSheet and ProductCard.
- **DiscoverPage:** order is "Tümü", "Montelenebilir", a divider, then the categories.
- **Copy:** en chip "Wall-mountable"; tr `carriesItems` updated to the reviewer's text.
- **Dragging:** both options are disabled during a drag, with no reason line.

**Code fixes (C1–C8)**
- **C1:** a wall face under the pointer that is shorter than the item now falls through to the shared wall choice.
- **C2:** new engine helper `clampPointToPolygon` returns the point unchanged inside the room, otherwise the nearest point on the outline (exact for L-shaped rooms). The drag snap's inward-side test uses it. Engine tests cover the pointer just past a wall and the L-room hop in one move.
- **C3:** a store test pins the new `moveItem` order: the floor height is read at the clamped point (0.15 m platform).
- **C4–C6 (e2e):** both saves wait for the PUT response. The test now creates its own floor-only bookcase under `kitaplik` instead of using "Rota Açık Kitaplık". Cleanup also deletes the design and ignores cleanup errors explicitly.
- **C7:** new `lowestCeilingOver` helper (centre plus footprint corners) is used in the switch, the `addItem` wall height and the `replaceItem` max height. Fixed-height items (spots, curtains) keep their ceiling-pinned height so they match load-time pinning. Tests cover the dropped-ceiling corner for both add and replace.
- **C8:** `fromSearchParams` now reads `mountable` and `allowsAnchor`, with a round-trip test.

CV2-07b-validation.md is updated: a review-fixes section crediting the independent Code Reviewer and web/editor reviewer with you as orchestrator, refreshed implementation and test lists, the new counts, and limits.

**Open points**
1. The isolated e2e run (mobile + desktop) is still yours. It needs the worker running for the parametric models, plus the seeded admin, the CV2-07a placement rules and MinIO.
2. No browser or visual check was made, including the phone toolbar layout.
3. Behaviour changes to note:
   - The drag snap skips walls shorter than the item.
   - `moveItem` reads floor height after the room clamp.
   - Add/replace heights can now come out lower next to a dropped-ceiling edge, because corners are sampled.
4. No re-review of these fixes has been done.

Files changed in this round, all under /Users/ulasctmac/projects/keyif-catalog-v2:
- packages/scene-engine/src/wallMount.ts
- packages/scene-engine/src/wallMount.test.ts
- apps/web/src/editor/three/MountSwitch.tsx
- apps/web/src/editor/three/MountSwitch.test.tsx
- apps/web/src/editor/three/PlacedItemMesh.tsx
- apps/web/src/editor/editor.store.ts
- apps/web/src/editor/editor.mount.test.ts
- apps/web/src/editor/sheets/CatalogSheet.tsx
- apps/web/src/editor/sheets/CatalogSheet.test.tsx
- apps/web/src/pages/DiscoverPage.tsx
- apps/web/src/pages/DiscoverPage.test.tsx
- apps/web/src/catalog/catalog.api.ts
- apps/web/src/catalog/catalog.api.test.ts
- apps/web/src/i18n/locales/tr.json
- apps/web/src/i18n/locales/en.json
- apps/web/e2e/mount-switch.spec.ts
- docs/tasks/catalog/CV2-07b-validation.md


## agent-a48f36dfbfcbadf12 — L106 — 2026-10-24T15:02:38.530Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-a48f36dfbfcbadf12.jsonl`; SHA-256 `33b8d365d7aa1f9b73c79d461ae034489c678d3215eee0e07a6f1b59b35fe3c8`.

**Verdict: CHANGES REQUIRED.** I found no problem with what goes into the bundle or how it is built. The fixes below are to the mounts and the host-side commands.

**What I verified:** `vitest run src/catalog` passed, 48/48, including `bundle.test.ts`. A rebuild from the current tree gives the same `0fee20b4…` bundle. The only requires in the bundle are the 5 allowed libraries plus fs, fs/promises, path, url, crypto and child_process. There is no `process.env`, no fetch/net/http, no eval/new Function, and nothing from DB, S3 or .env; the only `http` strings are Zod schema literals. `readBinary` in gltf-transform 4.5.0 rejects external buffers and images. The child re-exec is safe: it needs the flag plus IPC, the path is checked again, its stdout/stderr are ignored and error codes are regex-filtered.

1. **High – runbook §4, mounts (lines 181–183) and summary (line 218).** The `:ro` mount at `/data/control` protects nothing, because `/work` maps the same host directory read-write. A decoder exploit (libvips or meshopt) could then:
   - overwrite the bundle that every later child re-runs, after the single sha check;
   - plant `~/catalog-inspect/node_modules/sharp`, which `require` finds before `NODE_PATH`;
   - tamper with the inputs or earlier facts;
   - plant `json.py` or `hashlib.py`. The host-side `python3 -` runs with cwd `~/catalog-inspect` and loads modules from there, so the code would run on the host as the owner, outside the sandbox.

   Fix:
   ```
   mkdir -m 700 "$HOME/catalog-inspect/out-$INSPECT_RUN"
   -v "$HOME/catalog-inspect/inputs:/data/control/inputs:ro"
   -v "$HOME/catalog-inspect/$INSPECT_BUNDLE_NAME:/opt/catalog-inspector.cjs:ro"
   -v "$HOME/catalog-inspect/out-$INSPECT_RUN:/work"
   ... node /opt/catalog-inspector.cjs inspect ...
   ```
   Run the summary as `python3 -I -` from `$HOME`, reading the out directory. Update the §5 scp paths to match.

2. **Medium – §4, docker run.** Add `--cap-drop ALL --security-opt no-new-privileges`. Also add `test "$(id -u)" -ne 0`, so the owner cannot run this as root.

3. **Medium – §2, line 103.** Pin the image by ID: `INSPECT_IMAGE=$(docker image inspect --format '{{.Id}}' <tag>)`. The worker image is `api:latest`, a tag that a deploy can repoint between the pre-check and the scan. Also print the library versions in the pre-check.

4. **Medium – §4, line 153.** `sha256sum -c` only checks the `.sha256` file that came over in the same scp, and prints just "OK". Add a direct comparison against the hash from the local build:
   ```
   test "$(sha256sum "$INSPECT_BUNDLE_NAME" | cut -d' ' -f1)" = '<local sha256>'
   ```

5. **Medium – build provenance (§3, line 362).** The bundle code is uncommitted, and the doc cites `68bc4c3` while HEAD is now `6b4b0e6`. Commit first, require `git status --porcelain` to be empty before building, and record the commit hash next to the bundle digest.

6. **Low – §4.** `--pids-limit 64` counts threads, and sharp starts one image thread per host CPU (its default). On a server with many cores, children can hit the limit and fail as `inspection_child_failed`. That fails closed but pollutes the facts. Add `--env VIPS_CONCURRENCY=1 --env UV_THREADPOOL_SIZE=2`.

7. **Low – 24h run.** Run it inside tmux. If SSH drops, `docker stop` is never called. Node as PID 1 ignores the forwarded SIGHUP and SIGTERM; only `--rm` cleans up when the run ends. Consider adding `--init`.

8. **Low – local side, §3/§5.** The fixed `/tmp/cv2-05a-bundle-build.json` path and running the bundle from `/tmp` mean `/tmp/node_modules` is on the module lookup path. Use `mktemp -d` under the scratch directory instead. Repeat the `INSPECT_HOST` and `INSPECT_BUNDLE` placeholder guards in §5, and run the merge script with `python3 -I`.

**No change needed:**
- scp only sends the named files, and there is no .env upload.
- The summary is counts-only, and the logs contain only error codes.
- `--pull never` and `--network none` are present, and `docker stop` only targets the container this run named.
- Output writes use O_EXCL|O_NOFOLLOW with mode 0600. Reads reject symlinks and hardlinks, which also blocks hardlinks into `~/renoda-veri`.

Files: `/Users/ulasctmac/projects/keyif-catalog-v2/docs/tasks/catalog/CV2-05a-ai-server-runbook.md`, `/Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/scripts/build-catalog-inspector.mjs`, `/Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/catalog/inspect.ts`


## agent-a4e8dd62a71fa0374 — L151 — 2026-10-25T01:16:18.891Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-a4e8dd62a71fa0374.jsonl`; SHA-256 `5b7aa0b0846664b87922f915e7839d286e4d386949e82f48c9255c74c4d5d2e5`.

**Verdict: approve with suggestions. I found no blockers.**

Tests pass: catalog-manifest 121/121, worker `src/catalog` 123/123, both typechecks clean. Everything on your checklist matches the spec:
- **Precedence:** `overlay(base, overlay(fix@out, fix2@out-fix2))`, and SAM fix > base.
- **Status mapping:** the two exact budget regexes, everything else `unknown`. SAM status comes from the sources file, otherwise `unknown`.
- **Kind table:** island hood → ceiling, hob → surface with `mount_overridden`, kitchen_unit styles, unknown kind fails.
- **Selection:** 26 selected. Both named exclusions and every oven are bound to their kind. The island hood must resolve to ceiling.
- **Provenance:** comes from the hashed handoff (I checked that "1200 px" really is in the handoff). The SAM endpoint is checked.
- **Mobile marker:** emitted only for fixtures/SAM, refused for ABO by both the schema and the gate, and every primary check still runs (tested).
- **Outputs:** written 0600 with `wx`, deterministic, no root paths. Runbook flags and mounts match `cli.ts`.

**On the scale question:** on the `defaults` and outer-size axes the basis is `dims_m`. The handoff says `dims_m` is the finished model's own bounds. So `scale_basis_mismatch` passes automatically on those axes, and `primary_scale_mismatch` is the same check as `primary_dimensions_mismatch`. Comparing measured to declared still catches a wrong or drifted file, but it does not check real-world size. Kinds without size parameters (e.g. combi boiler) have no physical scale check on any axis. The spec accepts this, but the final gate report cannot show it (see 1).

**Findings**

1. **Medium.** `descriptors.ts` ~L412–426 and `cli.ts:240–248`: the `defaults` groups exist only in `generator-params.json`, and the evidence binding compares `values` only. The gate report therefore cannot tell a derived basis from a declared one. **Fix:** copy the declared axes into `sourceMetadata` (e.g. `scaleDeclaredAxes`) and have the gate add an information code, so reviewers see which records were checked against A's own numbers only.

2. **Medium.** `descriptors.ts:296–298`: for radiators the body parameter is validated and then thrown away. **Fix:** check `body width ≤ declared outer width + tolerance` and fail otherwise. The parameter then still constrains the one axis it describes, with no invented allowance.

3. **Low.** `descriptor-provenance.ts:8,116`: SAM accepts any id in `LICENCE_TERMS`, which includes `CC0-1.0`. The agreed SAM allow-list is CC-BY-4.0/2.0. **Fix:** add `SAM_LICENCES = ['CC-BY-4.0','CC-BY-2.0']` plus a test. Also add a test for `unknown_sam_generator`; there is none today.

4. **Low.** `descriptors.ts:340`: `range_hood` does not validate `style` (missing or unknown → wall), while kitchen_unit does. An island hood under any other name would be selected with ceiling and only blocked later by `origin_rule_missing`. **Fix:** allow only known styles, and throw `fixture_selection_mismatch` for any ceiling fixture that is not the named exclusion.

5. **Low.** `descriptors.ts:353`: the `default: mount = 'wall'` branch silently covers any kind added to `FIXTURE_KIND_CATEGORY` later. **Fix:** list the four wall kinds explicitly and throw in `default`.

6. **Low.** `descriptors.ts:287`: `Number(value)` accepts `"600"` and `true` (→ 1 mm). **Fix:** require `typeof value === 'number'`.

7. **Low.** `adapters.ts:54–61`: the audit fires only when the raw mount is outside the role's allowed mounts. A raw `wall` → `ceiling` hood, or a kitchen unit whose manifest mount differs, gets no `mount_overridden`, although the comment says the raw mount is always audited. **Fix:** audit whenever raw ≠ converted (except `opening`), or correct the comment.

8. **Low.** In the gate, worker-marker records add 0 mobile bytes, so `byteTotals` and any aggregate budget understate. **Fix:** report a `mobileDerivationPending` count so 05d re-checks totals after derivation.

9. **Nit, dead code and duplication.**
   - `fixture-policy.ts:60`: `FIXTURE_SELECTION_EXPECTED.named` is never read.
   - `unsafeText` (`descriptor-provenance.ts:26`) and `safeMetadata` (`descriptors.ts:235`) repeat the same regex. Extract one helper.

10. **Nit, test quality.** `descriptor-provenance.test.ts:35`: the real-handoff test silently returns when the untracked handoff is missing, so it gives no coverage in CI. **Fix:** use `it.skipIf` so the skip is visible.

The relevant code is in `/Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/catalog/` and `/Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/src/`.


## agent-a5f951695fc991ba4 — L116 — 2026-10-24T15:00:37.947Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-a5f951695fc991ba4.jsonl`; SHA-256 `208b5439a16be8ac04cceaf88017b42848e62756c68a23147d266dd20bac8141`.

**Verdict: APPROVE WITH CLARIFICATIONS.** The direction is sound. Five gaps need resolving in the 09a/09b specs: the conflict with CV2-08 S4, the mixed-mode `lavabo`/`ocak` leaves, the cut-out technique, transitive delete, and the null origin rules.

**§5 answers**

1. **Placement mode is derived, not stored.** The scene item keeps `anchor: SURFACE` + `parentItemId` (`packages/scene-schema/src/index.ts:186-200`), so there is no schema change, matching CV2-08 S7. A category alone cannot decide the mode: `lavabo` and `ocak` contain both countertop and built-in products, and both are surface-only with no recessed distinction (`category-roles.json:602-612`, `:946-956`). So the item counts as recessed when its resolved `recessDepth > 0`. Category-rule `defaultRecessDepth`: set for `evye`, null for `lavabo`/`ocak`, where the product or asset supplies it.
2. **Rename `rimHeight` to `recessDepth`** (base to the underside of the rim). Store it as a nullable `Asset3D` column next to `heightMap`/bounds (`schema.prisma:715-729`). It is a geometric fact of each GLB, so per-variant assets (CV2-05 §5) carry their own value. Do not put it on `Product`: product dims are "fixed per product" (`:538`). Resolution order: asset → category default. Resolve it on the same key as `heightMap`, which today is the current asset per product (`designs.service.ts:216,224-230`, `editor.store.ts:281-290`), and move it with 05c's tuple keying. Optional cross-check: `heightMap.min` of the outer-ring cells approximates the rim underside (`openingCollision.ts:4`), useful as a warning, not as the source.
3. **Cut-out: shader discard, not stencil, clipping planes or a precomputed hole.**
   - Clipping planes give one convex region per material, so a sink and a hob cannot share one worktop.
   - Stencil is off by default in three r163+, and the `Canvas` sets no `gl` (`Viewport.tsx:173-185`). Stencil also does not mask shadow maps, so the worktop would shadow the bowl, and it misbehaves when viewed from below.
   - A CSG hole is unreliable on arbitrary ABO topology and breaks the plan's "no geometry rewritten" rule.
   - Use `onBeforeCompile` on the per-instance host materials, which are already cloned (`PlacedItemMesh.tsx:598-611`): discard fragments inside up to 4 oriented rectangles (world XZ) and a y band `[top − recessDepth − ε, top + ε]`. Apply the same discard to `customDepthMaterial`/`customDistanceMaterial`. Fixed array size plus a constant `customProgramCacheKey` means one program variant. Mobile WebView cost is a few ALU ops per host fragment, with no extra pass.

**Clarifications**

1. Amend CV2-08 S4 ("host never SURFACE") and §2.3 ("no nested guests") explicitly: depth 2 is allowed only for a tap on a recessed `evye`/`lavabo`. A tap on `kuvet` or `lavabo-dolabi` is an ordinary level-1 guest. Drop "worktop strip behind the bowl with the sink as host"; a tap standing on the worktop has the worktop as host.
2. Delete is one level only (`editor.store.ts:743`). Make delete, move/rotate and `replaceItem` transitive (S6/S7), each one undo step, with cycle detection.
3. Tolerances:
   - `|y − (host.y + h − recessDepth)| ≤ 0.01`.
   - No overhang, and margin ≥ 0.03 m on all four sides in host-local axes.
   - `recessDepth ≤ h − 0.02` and `0 < recessDepth < height`.
   - Single host only; a guest spanning two units is BLOCK.
   - Recessed vs recessed on the same host: BLOCK. Normal guest over a recessed opening: WARNING (S5 style).
4. `acceptsRecessed` and `mountsOn` become `CategoryPlacementRule` columns plus `category-roles.json` fields (S1). Today the rule only has `allowedAnchors` (`schema.prisma:443-453`). `mutfak-dolabi`/`lavabo-dolabi` allow wall mounting (`category-roles.json:857,958`). Specify that a wall-mounted `mutfak-dolabi` is never a recess host.
5. Mask polygon = footprint inset by about 0.015 m, so the rim overlaps the cut edge and rounded rim corners do not show the hole. Also cover the proxy-box host (`PlacedItemMesh.tsx:686-705`), the floor drag (`:1030`) and the ortho remount.
6. Origin rules for `evye`, `ocak`, `lavabo`, `batarya` are null (`category-roles.json:602-612,934-998`), so the gate fails them with `origin_rule_missing` (`gate.ts:200-201`). 09a must set bottom-centre rules.
7. Seed: all eight categories exist in `seed/catalog.json`, but none has a product. e2e needs fixtures for a worktop, sink, hob, vanity, inset basin and tap.
8. Compatibility: no SURFACE item can be saved today (S9). A later change to `recessDepth`/`acceptsRecessed` is a WARNING, and the editor re-levels on load. AI proposals omit recessed items.
9. Tests: engine tests with real heightMaps (two holes on one host, margin edges, a tap over the bowl rejected by S2), server/web parity, and render evidence from above, below and the shadow side on mobile WebView.

09c has no blocking issues.


## agent-a659ba380b0c33488 — L138 — 2026-10-25T06:40:29.436Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-a659ba380b0c33488.jsonl`; SHA-256 `3ad2fcd425414a9b842bc6fc8476aebb4fc3766a8665fb5a75387e5abe9dafea`.

**Verdict: APPROVE WITH CLARIFICATIONS.** The scope is right, but six points in the spec are wrong or undecided (1, 2, 6, 8, 9, 10), and leaving them would produce bugs.

1. **Eligibility.** Gate the control on `allowedAnchors ⊇ {FLOOR, WALL}`, not on `mountable`. `isMountable` (anchors.ts:35-39) also accepts WALL+SURFACE, and FLOOR would then BLOCK. Today only televizyon, mutfak-dolabi, lavabo-dolabi and semsiye-tente qualify (category-roles.json).
2. **Modes.** `SelectedItemToolbar` hides only in WALKTHROUGH (PlacedItemMesh.tsx:113). FLOOR_PLAN and ELEVATION do show it. Show the control wherever the toolbar shows, since the store action doesn't depend on the mode.
3. **Wall choice (deterministic).**
   - Candidates are walls with length ≥ item width whose inward side contains the item's centre.
   - Rank by distance from the item's back-face midpoint to the segment. That picks the wall behind a floor TV, and the inward-side filter keeps L-shaped rooms safe. Ties within 1 cm go to the lowest index.
   - Put this in a pure helper shared with the drag snap (PlacedItemMesh.tsx:1047-1075). The drag snap has no width filter and falls back to `walls[0]`.
   - Say that OPENING_FRAME_COLLISION and STRUCTURE_COLLISION are BLOCKs (validation.ts:399-441), so save stays blocked until the user moves the item.
4. **Height clamp.** Use the minimum `ceilingElevationAt` over the centre and the corners at the new position, as validation does (validation.ts:305-308). Otherwise a dropped-ceiling border near the wall gives VERTICAL_BOUNDARY. Respect `isHeightAdjustable`/`pinnedHeight`.
5. **Rotation.** On FLOOR → WALL, store `rotationY = normalizeAngle(atan2(n.x, n.z))`, the same angle as `placedItemRotationY` (geometry.ts:24-31); don't just clear it. On WALL → FLOOR, use `placedItemRotationY(item)`. If `wallIndex` is invalid, keep the stored angle and skip the inward step.
6. **WALL → FLOOR offset is wrong.** A WALL item's centre already sits `depth/2` off the wall, so its back face is flush (validation.ts:349-351). Stepping `depth/2 + 0.02` leaves a gap of half the depth. Step about 0.02 m, then run the `moveItem` floor pipeline: snap, `clampFootprintToPolygon`, and `y = floorElevationAt(...)` (editor.store.ts:706). Not `y = 0`, because raised floors exist. Extract it as a helper.
7. **Origin.** Say explicitly that CV2-05a4 (`editor_bbox_bottom_center` for every mount, `depth/2`) replaces the bounds-derived offset from B7/B8. Raw M3 assets (ABO back-centre) stay a known gap; 07b adds no render offset.
8. **Replace.**
   - For a WALL item, re-project the centre to the new `depth/2` and clamp it along the wall to the new width. Today the position is kept (editor.store.ts:646-670), so a cabinet replacing a TV gives WALL_PENETRATION.
   - Height keeps the current bottom, clamped (`min(y, maxY)`). "Re-levelled" is ambiguous.
   - Add a store guard: no-op unless `(allowedAnchors ?? [anchorType]).includes(item.anchor)`.
   - Rename the CatalogSheet prop (`anchorType` → `allowsAnchor`). EditorPage.tsx:327 already passes the item's anchor.
9. **addBundle.** Keep the 1.4 base for WALL members. `member.offsetY` is authored relative to it (editor.store.ts:612-621; test :927). The `addItem` change also moves ayna/tablo (centre 1.50); say so and update the affected tests.
10. **Lights/proxy.** `FixtureDims.anchorType` is never read (lighting.ts:14), so Lights.tsx:62 and StyleSheets.tsx:885 need no change. A proxy glyph per item anchor needs the anchor in the cache key (proxyTexture.ts:111); otherwise keep the product glyph. Pick one.
11. **Chip.**
    - Always show it; no count query. CatalogSheet shows it in add mode only, since replace is already narrowed. Add an empty-state text.
    - DiscoverPage holds the chip in local state like `category`. It has one page and no search (DiscoverPage.tsx:25).
    - Say whether SearchPage is in or out of scope.
    - Web `ProductQuery` lacks `mountable`/`allowsAnchor`, and `ProductCard` lacks `mountable` (catalog.api.ts:4-49); add them. The spec's "room-type" doesn't exist on the web side.
12. **Children and drag.** Refusing items with children is fine for now; CV2-08 S7 takes over moving guests, including WALL hosts like duvar-rafi. Plan §2.3 ("dragging onto a wall offers the switch") should be stated as out of scope.
13. **Undo and tests.**
    - One `commit()`. Refuse while dragging. No history entry when the target equals the current anchor.
    - Tests:
      - Undo restores anchor, `wallIndex`, rotation and position exactly.
      - Wall choice in an L-shaped room, including the short-wall refusal.
      - Dropped-ceiling clamp.
      - Raised-floor WALL → FLOOR.
      - A deeper replacement on a wall has no WALL_PENETRATION.
      - The FLOOR → WALL → FLOOR round trip adds no new BLOCK.
      - Toolbar visibility per mode.
      - The chip sends `mountable=true`.
    - Drop the separate API e2e: 07a already covers WALL TV validation, and the web e2e save goes through the server.

Files: /Users/ulasctmac/projects/keyif-catalog-v2/docs/tasks/catalog/CV2-07b-mount-editor.md, /Users/ulasctmac/projects/keyif-catalog-v2/apps/web/src/editor/editor.store.ts, /Users/ulasctmac/projects/keyif-catalog-v2/apps/web/src/editor/three/PlacedItemMesh.tsx, /Users/ulasctmac/projects/keyif-catalog-v2/packages/scene-engine/src/validation.ts


## agent-a672f5879f44b005b — L77 — 2026-10-25T07:02:32.624Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-a672f5879f44b005b.jsonl`; SHA-256 `9bd828459b3a268613f852e61ad9d3435207aa3f91e5170ceefd47e33b99efda`.

Verdict: ship after fixing findings 1 and 2. The rest are minor. All 224 tests pass (`vitest run src/editor src/pages src/components`, 23 files). Replace-mode filtering is fine: EditorPage passes `allowsAnchor` (item anchor), `toSearchParams` serialises it, the API DTO accepts it, and the store guard matches D8.

1. **High: MountSwitch.tsx:111.** `event.stopPropagation()` runs on every key, so the radio swallows Ctrl/Cmd+Z, Ctrl+S and Escape. Chrome focuses a button when you click it. So after switching by click, the obvious next step (undo) does nothing until focus moves. Other ToolbarButtons do not stop keys, so this is a regression. Fix: put the stop after the arrow check:
   `if (!ARROWS.has(event.key)) return; event.preventDefault(); event.stopPropagation();`
   Delete/R then behave like every other toolbar button.

2. **Medium: MountSwitch.tsx:107.** The disabled reason lives only in `title` and an sr-only description. On a phone (the main target is the WebView editor) tapping "Duvara monte et" does nothing and shows nothing. Fix: when a disabled option is clicked, show the reason in a small `role="status"` line under the toolbar, or reuse the editor's notice/toast. Also add `aria-describedby={off ? reasonId : undefined}` to the disabled radio itself, and drop `title` on enabled options: it duplicates the visible label, so screen readers read it twice.

3. **Medium: layout, MountSwitch.tsx:90/121.** At 390px (toolbar max 374px), a FLOOR TV needs about 32 (grip) + ~190 (switch) + 64 (rotate) + ~70 (angle) + 64 + gaps, roughly 450px. It wraps to two rows, and the toolbar is centred, so the switch jumps sideways when WALL hides the rotate controls. Each segment is also only about 26px tall, below the toolbar's 32px (`size-8`) target. Fix: shorter visible copy ("Zemin" / "Duvar", "Floor" / "Wall") with the full phrase in `aria-label`, plus `p-0` on the group with `h-full min-w-8` segments. Or move the switch to the end, before Replace/Delete.

4. **Low: CatalogSheet.tsx:43.** `mountableOnly` survives a rail branch change, while `navigation` resets. Reset both in the same render-time branch check.

5. **Low: badge consistency.** The badge sits bottom-left in CatalogSheet (CatalogSheet.tsx:191) but top-right under 3D on the product card (ProductCard.tsx:187). Pick one position; top-right under 3D avoids the bundle badge in both.

6. **Low: DiscoverPage.tsx:64.** The toggle chip sits at the end of the category row, off-screen on a phone, and sits next to the single-select "Tümü". Move it right after "Tümü" with a divider (`<span className="mx-1 w-px self-stretch bg-ink-200" />`).

7. **Copy.**
   - en `catalog.mountable` "Mountable": unclear what it mounts on. Use "Wall-mountable".
   - tr `editor.mount.carriesItems`: "Üzerinde başka eşya varken yerleşimi değiştirilemez." reads better.
   - The other strings read naturally.

8. **Nit: performance.** MountSwitch is in the DOM overlay, not the R3F tree. Its `carriesItems` selector returns a boolean, so it causes no extra re-renders. The parent already re-renders on every scene change. During a drag it reruns `nearestMountWall` each frame, which is cheap. The switch also looks enabled while `setItemAnchor` refuses during a drag; optionally subscribe to `dragging` and disable it then.

9. **Nit: catalog.api.ts:174.** `fromSearchParams` ignores `mountable` and `allowsAnchor`. That is harmless for now (SearchPage is out of scope under D11), but add them before reusing it.

Files reviewed (uncommitted):
- /Users/ulasctmac/projects/keyif-catalog-v2/apps/web/src/editor/three/MountSwitch.tsx
- /Users/ulasctmac/projects/keyif-catalog-v2/apps/web/src/editor/three/PlacedItemMesh.tsx
- /Users/ulasctmac/projects/keyif-catalog-v2/apps/web/src/editor/sheets/CatalogSheet.tsx
- /Users/ulasctmac/projects/keyif-catalog-v2/apps/web/src/pages/DiscoverPage.tsx
- /Users/ulasctmac/projects/keyif-catalog-v2/apps/web/src/components/catalog/ProductCard.tsx
- /Users/ulasctmac/projects/keyif-catalog-v2/apps/web/src/i18n/locales/tr.json
- /Users/ulasctmac/projects/keyif-catalog-v2/apps/web/src/i18n/locales/en.json


## agent-a6eb7897cbaa870fc — L207 — 2026-10-24T19:37:14.691Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-a6eb7897cbaa870fc.jsonl`; SHA-256 `38a7622882711b88d21175496280d275da18360c86cef8e2a72e59b63edfd039`.

**Verdict: APPROVE WITH CLARIFICATIONS.** The spec follows B1-B8. The items below should go into the spec before implementation starts.

1. **The `previousAnchors` exemption can be abused.** It is keyed by item id only, and the client chooses item ids. A client can keep the id of a stored wall-mounted TV, change its `productId` to a floor-only sofa, and the WALL anchor gets through as a WARNING. Key the exemption on (itemId, productId). The stored design is reliably available: `owned()` loads it at `designs.service.ts:111`, and the scene is already parsed at `:134`, so move that parse before `evaluate` (`:124`). Also:
   - `get()` (`:63-67`) should pass the scene's own anchors.
   - `check()` (`:170-172`) should pass the stored design's anchors.
   - The editor has 8 `validateScene` call sites (`editor.store.ts:366,455,479,1017,1029,1064,1129,1153`). Use one wrapper that keeps the baseline in state and refreshes it after every successful save.

2. **New issue code.** `ANCHOR_NOT_ALLOWED` replaces `ANCHOR_SURFACE` (`validation.ts:239-244`), which `rooms.e2e.ts:434` and `validation.test.ts:493` assert. `issueText` falls back to the English message (`issues.ts:10`). Either keep the old code, or add tr/en `editor.issues.*` keys (BLOCK text and compat-WARNING text) and update those tests.

3. **07b needs a filter 07a does not provide.** `?anchorType` is an exact match (`products.service.ts:93`), so it cannot drive the CatalogSheet replace filter from B3. Add `?allowsAnchor=X` (effective set contains X). The spec should also list what 07b carries over: `replaceItem` `:172`, addItem `:491/:561`, addBundle, `proxyTexture.ts:86`, `Lights.tsx:62`.

4. **Spell out the mountable SQL.**
   - `allowed_anchors` can be NULL (migration `20261003180000:91`): use `coalesce`.
   - Use `EXISTS` on the rule, exclude `is_bundle`, and define what `mountable=false` means.
   - Add a parity test that runs the TS helper and the SQL on the same truth table.
   - Get owner confirmation on the semantics. As defined, `davlumbaz` (wall/ceiling), `guvenlik-dedektor` (ceiling/wall) and a floor mirror in `ayna` all count as mountable. A narrower rule would be "WALL plus FLOOR or SURFACE".

5. **Migration details.**
   - `updated_at` is NOT NULL with no default (`:92`): insert `CURRENT_TIMESTAMP`.
   - Skip the `material` leaves (`boya`, `parke`, `fayans`, `duvar-kagidi`); they belong to CV2-03.
   - For a missing leaf, choose skip with `RAISE NOTICE` (the kirlent migration fails closed instead) and test the inserted count.
   - Also `RAISE NOTICE` when an existing admin row differs from the snapshot.
   - A rule an admin deleted (`admin-placement.controller.ts:146`) looks the same as one never set, so the migration would recreate it. Before deploy, run a read-only check of live rule rows and `placement.rule_delete` audit entries.
   - Name the frozen snapshot file and the generator, following the `genCatalogV2Tree.ts` pattern.
   - Side effect: leaves that have rules are later hidden rather than deleted when retired (`seed/catalog.ts:395`). This is acceptable.

6. **SURFACE conflicts with CV2-08 S10.** S10 adds surface to `televizyon`, `bitki`, `kutu-sepet` and `ses-sistemi`, but the role table still has `televizyon` as floor/wall only. With DO NOTHING, CV2-08 cannot add those anchors later without overwriting rows. Apply S10 to the role table before freezing the snapshot. Separately, until CV2-08 lands, SURFACE plus any overlapping host passes (`validation.ts:246-264`). No UI writes this, so accept it and document it.

7. **Seed.** `apps/api` does not depend on `@keyif/catalog-manifest` (`package.json:28-30`). The spec should say whether the seed reads the JSON by path through `CategoryRolesSchema` or adds the dependency (which brings build-order concerns). Because migrations run first, the seed is mostly a no-op; say so.

8. **Heights.** "No UI change" means `DEFAULT_WALL_MOUNT` is not wired into placement in 07a. addItem and addBundle use `Math.min(1.4, maxY)` today (`editor.store.ts:518-521`), which contradicts "others bottom 1.00".
   - Make the fallback bottom 1.40.
   - For centre references, bottom = height − product height/2, clamped to [0, maxY]; `klima` clamps too.
   - Make `guvenlik-dedektor` relative to the ceiling (top at ceiling − 0.10) instead of centre 2.30.
   - Signature: `isHeightAdjustable({anchor, fixtureType, categorySlug})`. The callers (`PlacedItemMesh.tsx:24`, store `:32`) pass `item.anchor`; this changes no behaviour, since the anchor equals `anchorType` today.
   - The engine type must not import `EditorProduct` (`heightRules.ts:3`).

9. **Loading the rule in one place.** Server: add `placementRule.allowedAnchors` to `catalogFor`'s include (`designs.service.ts:213`). Editor batch: do the same in `toEditorProduct` (`products.service.ts:178`) and `memberInclude`, so bundle members carry the fields. Keep the rule loading in one place so CV2-08 can add `carriesItems` there. The helper takes `rule: {allowedAnchors} | null`.

10. **Minor.** New lighting rules get `defaultFixture` NONE, which is only shown in the admin page (`AdminPlacementPage.tsx:172`), so this is fine. The proposed heights for TV, mirror, painting, shelf, wall cabinet, vanity, hood and awning are reasonable.


## agent-a83c039ffa9d0415d — L94 — 2026-10-24T05:14:03.503Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-a83c039ffa9d0415d.jsonl`; SHA-256 `0e928f7507153294e938f00dff8fad235d0852018499c5e5920d6403e39c2b03`.

Verdict: approve. I found no blockers. The production changes match the spec and K1–K10. The db-check design is sound and cannot pass by luck. I have two low-severity suggestions to make the test stronger and a few nits.

Evidence: `pnpm --filter @keyif/api exec vitest run src/assets src/admin src/vendor` passed (10 files, 144 tests). `tsc --noEmit -p apps/api/tsconfig.json` exited 0; it touches no DB. I did not run the DB check.

**What I checked and found correct**
- **Lock order:**
  - makeCurrent: product, then `SELECT id … VALIDATED FOR UPDATE`, then `findUniqueOrThrow` (camelCase), then `setCurrent`.
  - approve: plain productId read, product lock, claim, `setCurrent` (siblings), then C6 check and request update.
  - deliver: product lock before the `model_requests FOR UPDATE`. c1's product_id revalidation, DELIVERY_OPEN and REQUEST_TRANSITION are unchanged.
  - The worker is untouched, and `promoteAsset` already uses the same order.
- **Transaction use:** every helper runs on `tx`; `this.prisma` is never used inside a transaction.
- **No I/O under the product lock:** `storage.put` runs before the transaction. `storage.delete` runs in the catch, after rollback. `queue.add` runs after commit.
- **Write rules:** `setCurrent` uses `updateMany` and throws unless the target count is 1. The approve claim and its count fallback are both scoped to the captured productId (K6). Error codes, messages and response shapes are unchanged.
- **No lock cycle:** the admin status route, reject, retry and the worker's `updateAsset` each touch one row class and never wait on a product afterwards (K1 holds).
- **Excluded from normal runs:** the default `vitest.config.ts` includes only `src/**/*.spec.ts` and `prisma/**/*.test.ts`. The e2e config includes only `test/**/*.e2e.ts`. Root `pnpm test` uses the default config, so `*.db-check.ts` is never picked up.
- **DB check:**
  - Determinism: each actor starts only after the one before it is proven to be waiting on the gate, using a recursive `pg_blocking_pids` chain. This handles the second waiter being blocked by the first waiter's tuple lock. Postgres tuple-lock queuing makes FIFO deterministic. An actor that never blocks hits the 1400 ms cap and fails the test; it cannot pass silently.
  - Timeouts: lock_timeout is asserted as `3s` with SHOW on all 3 API pools and the worker pool, and checked to be greater than deadlock_timeout. Any error other than the exact expected 409 code fails through `success`/`conflict`, so 40P01, 55P03 and P2028 are covered implicitly.
  - Setup and cleanup: setup follows K9. Cleanup follows K10 (random actor with no user row, SET LOCAL maintenance switch, exact ids plus product/slug guard, 10 table fingerprints plus reference fingerprints). All fingerprinted tables have TEXT `id` columns, so the `ANY($1::text[])` queries are valid.
  - Scenario 5 can only pass if deliver locks the product first. Without that lock, deliver never waits on the gate and the gate cap fails the test.

**Findings**

1. **Low** – `apps/api/test/promotion-locks.db-check.ts:308-310`. Scenario 5's cleanup assertion counts storage events across the whole run. On the deliver-first run, `deleted.length > 0` is already true from the approve-first run. The last delete is matched against any earlier put, not this scenario's.
   - Fix: record `const mark = storageEvents.length` before `overlap`. Then assert `storageEvents.slice(mark)` is exactly `[put k, delete k]` with the same key, and that no queue event was added during the scenario.

2. **Low** – `db-check.ts:283`. Scenario 3 creates the target `a` with `is_current = true`. So "flags unchanged" cannot catch an approve that wrongly made `a` current; only the ADMIN_REVIEW status check would.
   - Fix: create `a` with `isCurrent = false` and add a sibling on `p` with `isCurrent = true`. Assert the sibling is still the current one after both negative calls.

3. **Nit** – `db-check.ts:257-264`. `afterAll` writes an evidence file to `/tmp` even when `beforeAll` stopped at the `CV2_PROMOTION_DB_REVIEWED` check. Only write it when `connected` is true.

4. **Nit, follow-up only** – `object-promotion.ts:5-6`. `lockObjectProduct` ignores `deleted_at`, so a soft-delete landing between `owned()` and the lock still lets makeCurrent succeed. This is pre-existing, and the spec requires the worker's exact SQL. Note it for CV2-05 rather than changing it now.

5. **Nit** – `vendor-assets.controller.ts:200-204`. The makeCurrent response is read before `setCurrent`, so its `updatedAt` is from before the update. This matches previous behaviour and the shape is unchanged.

6. **Limits, not defects:**
   - Scenarios 1 and 5b would pass even without the product lock, because the asset and request row locks serialize them on their own. Scenarios 2 and 5 are the ones that actually depend on the new order.
   - The worker's dynamic import (`./config.js` resolving to `.ts` under vite-node) cannot be confirmed without running the check. If it breaks, the check fails loudly.

Files: `/Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/assets/object-promotion.ts`, `/Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/assets/vendor-assets.controller.ts`, `/Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/admin/admin-assets.controller.ts`, `/Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/admin/admin-model-requests.controller.ts`, `/Users/ulasctmac/projects/keyif-catalog-v2/apps/api/test/promotion-locks.db-check.ts`, `/private/tmp/cv2-03b3c2-runner.cjs`.


## agent-a8d8ebf99248bd7dc — L90 — 2026-10-24T05:13:28.174Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-a8d8ebf99248bd7dc.jsonl`; SHA-256 `4a49cbb52a2fbc91e2068179a87dc2559e823c54e8c4165a3bf37957170f547b`.

**Verdict.** Source: APPROVE. Runner: NOT YET. One small required change (finding 1); after that it is SAFE TO RUN.

I only read files. Nothing was executed, and no database, storage or network was touched.

**A) Source review (K1–K10). Nothing blocking.**
- **Tenant order holds.** In `vendor-assets.controller.ts:193`, `owned()` runs before the transaction and before `lockObjectProduct`. A cross-tenant request still gets the existing 404 plus the TenantAccessLog entry. The new 404 when the lock fails uses the same shape as `owned()` (`NOT_FOUND`, "Not found."). Approve and deliver keep their "Asset not found." and "Request not found." 404s and their 409 shapes.
- **Raw SQL is parameterised.** All raw queries are Prisma tagged templates (`object-promotion.ts:5-6`, `vendor-assets.controller.ts:195-197`, deliver's request lock). There is no `$queryRawUnsafe` and no string-built SQL.
- **Locks stay inside the given tx.** `lockObjectProduct` and `setCurrent` only use the `tx` they are passed, and every caller passes its own interactive tx. Order is product, then target asset, then siblings, then request.
- **No storage or queue I/O while the product is locked.** In deliver, `storage.put` runs before the tx, and `storage.delete` and `queue.add` run after it. Approve and makeCurrent do no I/O inside the tx.
- **c1 guards are intact.** `claim()` still filters `product.kind='OBJECT'` and now also `productId` (K6). Deliver keeps its `isObjectProduct`/`hasRequiredDimensions` checks and adds the `locked.product_id` check.
- **Info only, not new:** makeCurrent's lock does not re-check `deletedAt`. A product soft-deleted between `owned()` and the lock can still be promoted. This behaviour already existed before c2.

**B) Execution gate**

1. **Medium, must change.** `apps/api/test/promotion-locks.db-check.ts:197-206`: the three API Prisma pools never assert `current_database()`. Only the observer (l.183) and the worker pool (l.212) do, so the gate requirement "asserted on every pool" is not met. Add this to the existing settings transaction: `db: await tx.$queryRawUnsafe("SELECT current_database() AS db, current_schema() AS schema")`, then `expect(settings.db).toEqual([{ db: 'keyif_catalog_e2e', schema: 'public' }])`. That keeps the check before any write.
2. **Low, recommended.** Runner l.11-14 and test l.172: the port is not pinned and the URL hash is not cleared. A local SSH tunnel on another localhost port would pass the check (the db-name and `current_database` checks still protect). Fix: require `url.port === '5432'` (it is 5432 in the root .env) and set `url.hash = ''`; in the test, also reject a non-empty `url.hash`.
3. **Low, recommended.** Runner l.20: `...process.env` passes everything dotenv loaded from the root .env to the child: JWT secrets, `ADMIN_PASSWORD`, `RESEND_API_KEY`, S3 keys. The child never uses or prints them. Better: pass only an allowlist (`PATH`, `HOME`, pnpm/node variables, `CV2_PROMOTION_DB_REVIEWED`) plus the forced values.
4. **Info, optional.** `tenant_access_logs` is not in the `preserved` fingerprint list (l.30). It is not written today because every makeCurrent call uses the matching `vendorId`. Adding it would catch a future regression.

**Confirmed safe**
- **Database target.** The runner reads credentials only from a localhost/127.0.0.1 `keyif_catalog(_e2e)` URL and allows only the `schema=public` parameter (so no `?host=` or `options` tricks). It then forces the path to `/keyif_catalog_e2e` and resets the query. The test re-checks this (l.171-173) and asserts `current_database` on the observer before anything else.
- **Worker env.** The env is forced (l.175-180) before `await import()` of `worker/src/db.ts` (l.209). The worker's dotenv call does not override existing variables, and its pool is checked at l.212. No module-level side effects were found in the API imports (Prisma, Storage, AppConfig and Audit services, controllers).
- **No Redis, R2 or mail.** Storage and queue are plain recording stubs, with no AppModule and no globalSetup.
- **Fixture rows only.** Every insert uses a fresh UUID checked as absent before it is pushed, and products have unique slugs. Cleanup runs in one transaction with `SET LOCAL keyif.audit_maintenance`. It deletes audit rows only by fake actor AND fixture target ids, and requests, assets and products only by exact ids AND fixture product or slug. Leftover delivery assets are found only under fixture products.
- **Partial failure.** Empty id arrays turn into `ANY('{}')` and delete nothing; an undefined id becomes NULL and matches nothing. Cleanup only runs when `setupAttempted` is set, and setup does no writes.
- **No seed, reset, migration or gate disable.** The admission constraint is asserted before and after the run.
- **Evidence files.** The evidence file and the runner log are both opened `wx` with mode 0600 (`O_EXCL` also blocks a pre-planted symlink). Neither contains credentials.
- **Guard.** The `CV2_PROMOTION_DB_REVIEWED` check runs in both the runner (l.7) and the test (l.170).

**Files reviewed**
- `/Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/assets/object-promotion.ts`
- `/Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/assets/vendor-assets.controller.ts`
- `/Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/admin/admin-assets.controller.ts`
- `/Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/admin/admin-model-requests.controller.ts`
- `/Users/ulasctmac/projects/keyif-catalog-v2/apps/api/test/promotion-locks.db-check.ts`
- `/Users/ulasctmac/projects/keyif-catalog-v2/apps/api/vitest.promotion-locks.config.ts`
- `/private/tmp/cv2-03b3c2-runner.cjs`


## agent-a9493b96f681d5db1 — L70 — 2026-10-24T21:23:25.051Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-a9493b96f681d5db1.jsonl`; SHA-256 `72796885b2b81483731cbeaa138e9843c0ceb12f97912e1e04056e571a083344`.

**Verdict: source APPROVE. Runner NOT YET: three lines need changes before `--execute` (R1–R3).**

Nothing was edited or run. I read the spec §6, the runner, global-setup, the e2e file, the diffs, the migration and the seed.

**Source: confirmed safe**
- **Compat exemption (C1):** the baseline is always built from the design stored on the server (`designs.service.ts:71,127-129,179-180`). The client cannot send its own baseline. The exemption needs the same item id, the same productId and the same anchor (`validation.ts` change around line 245). If the product changes, it is still a BLOCK with code `ANCHOR_SURFACE`. Update keeps the `baseVersion` check, so a stale save is still refused.
- **Query params:** `allowsAnchor` is checked against the enum with `@IsEnum`. `mountable` is a strict boolean. The SQL in `placement.ts` uses only `Prisma.sql` with bound values. No injection.
- **Response fields:** only the derived `allowedAnchors` and `mountable` go out. The `category` field is rebuilt by hand, so `placementRule` never leaks (`products.service.ts:181,433`).
- **Migration:** insert only, `ON CONFLICT DO NOTHING`, messages via `RAISE NOTICE` only. It does not update or delete anything. Every row's default anchor is in its allowed list, so the database CHECK holds. The live pre-deploy check of `placement.rule_delete` audit rows (C5) is still required.
- **Seed:** create-only via `createMany skipDuplicates`, validated with `CategoryRolesSchema`. A missing role throws and rolls back the transaction, so it fails safe.

**Source: low notes, no change needed now**
1. **Info, `designs.service.ts:71`:** `get()` uses the scene as its own baseline. When a design is opened, every anchor mismatch shows only as a WARNING. Saving still BLOCKs any changed item. This is accepted under C1.
2. **Low:** I could not confirm that the scene schema forbids duplicate item ids. If it allows them, two items with the same id would both get the exemption (same product only). Worth a unit test.

**Runner (`docs/tasks/catalog/CV2-07a-e2e-runner.mjs`): must change**
- **R1, Medium, lines 21-28:** the database port is not checked. Add `['', '5432'].includes(db.port)`. Do the same for Redis at lines 35-36 (`['', '6379']`).
- **R2, Medium, before line 87:** nothing checks which database it actually connected to. Before `prisma:deploy`, connect with `pg` (`require('pg')`), run `SELECT current_database()` and stop unless the answer is `keyif_catalog_e2e`.
- **R3, Medium, line 13:** `{ ...process.env }` passes the whole shell environment to the child processes, plus every key from `.env`. That includes `RESEND_API_KEY`, `MAPTILER_API_KEY`, `SMTP_*`, any `PG*`, `NODE_OPTIONS`, and anything else in the shell, such as a fal key. Replace it with an allowlist:
  - `PATH`, `HOME`, `TMPDIR`
  - `JWT_*`
  - `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`
  - `ADMIN_EMAIL`, `ADMIN_PASSWORD`
  - `PLAN_*`, `ASSET_MAX_*`
  - the forced overrides
  - whatever `validateEnv` requires (check `src/config`)

**Runner: should change**
- **R4, Low, lines 87-88:** no log files are written (output goes straight to the terminal). If the orchestrator saves the output to a file, use `umask 077` or `chmod 600`. Optionally set `process.umask(0o077)` in the runner.
- **R5, Low, `test/catalog-placement.e2e.ts:23-25`:** the test guard rejects `[::1]` while the runner accepts it. This fails safe, but the two should match. Ports should be added to the test guard as well.
- **R6, Info, lines 82-86:** on macOS, binding 127.0.0.1 can succeed even when another process holds the port on 0.0.0.0. The impact is minor.

Confirmed correct in the runner:
- The database name is forced to `keyif_catalog_e2e` and the query string is cleared. Only `schema=public` is accepted, so `?host=` tricks fail.
- Redis is forced to DB 6, the bucket to `keyif-catalog`, the API to port 3101, and mail to `noop`.
- Env values from the shell take precedence over `.env` in dotenv, Nest config and `prisma.config.ts`. A shell `DATABASE_URL` pointing at another DB is rejected by the name check.
- It runs only deploy, seed and the one e2e file. There is no reset, and it never targets `keyif_catalog`, `keyif_mobile*` or `keyif_editor`.
- `--execute` is required to do anything.
- The test app closes in `afterAll`, and the fixtures are scoped to the test's own records.

Once R1–R3 are fixed, the runner is safe to run.


## agent-a9507eabafe8690c9 — L121 — 2026-10-24T21:24:13.148Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-a9507eabafe8690c9.jsonl`; SHA-256 `46df841aa9ed09a6f79adb82d3322949aa369e1bb9928681c7722125006114e6`.

**Verdict:** the change does what C1–C10 ask, but one blocker needs fixing before commit: as written, CI's API e2e job will fail. Once that is fixed it is fine to commit.

**Checked and correct:**
- **Shared helper:** `packages/scene-engine/src/anchors.ts` holds the one shared definition. Mountable means WALL plus FLOOR or SURFACE. Bundles and non-OBJECT products are excluded, and `rule?.allowedAnchors ?? []` covers a NULL column.
- **SQL side:** the SQL twins use bound parameters and `coalesce`. `NOT mountableSql()` is safe because no term in it can be NULL.
- **API responses:** the DTO fields are additive and the rule is never leaked, because `category` is rebuilt explicitly.
- **Migration:** generated byte for byte from the frozen snapshot, which is identical to the live role table (97 roles, 93 rules). It sets `updated_at`, skips material leaves, raises NOTICEs, uses ON CONFLICT DO NOTHING, and the default anchor is always in the allowed set.
- **Role table and seed:** the S10 surface additions are in. The seed goes through `CategoryRolesSchema`.
- **Compat check:** BLOCK and WARNING are keyed on (itemId, productId, anchor). The server wires `get`/`check`/`save`. The editor sends every `validateScene` call through one wrapper whose baseline is refreshed by `markSaved(result.scene)`.
- **mountRules and rule loading:** mountRules moved to the engine without importing `EditorProduct`. Bundle members load their rules through `PLACEMENT_CATEGORY_SELECT`.
- **Test runs:** unit tests pass (scene-engine 259, api 244, web editor 185) and `tsc --noEmit` is clean for all three packages. I did not run the e2e suite or `api-client check`.

**Findings**

1. **Blocker:** `apps/api/test/catalog-placement.e2e.ts:20-31`. The file matches `vitest.e2e.config.ts` (`test/**/*.e2e.ts`), so CI runs it (`.github/workflows/ci.yml:179`, `test:e2e`). Its `beforeAll` throws unless the DB is `/keyif_catalog_e2e`, Redis is DB `/6`, `API_PORT=3101` and the bucket is `keyif-catalog`. CI goes red, and so does any ordinary local `test:e2e`.
   - **Fix (preferred):** remove the stack guard and `createTestApp(3101)`, and revert the `port` parameter in `test/helpers/app.ts`. The TS/SQL parity, migration and filter tests then run in CI on its throwaway database.
   - **Alternative:** rename the file to `test/catalog-placement.db-check.ts` and give it its own `vitest.catalog-placement.config.ts` plus a `test:catalog-placement:reviewed` script, as promotion-locks does. The cost is that the parity test never runs in CI.

2. **Suggestion:** `docs/tasks/catalog/CV2-07a-e2e-runner.mjs` should not be committed. It is a one-off script tied to this worktree's ports, and no other runner is tracked under `docs/tasks`. With fix 1a it is no longer needed. With 1b, put the command into the package script and record it in `CV2-07a-validation.md`.

3. **Suggestion:** `packages/scene-engine/src/validation.ts:245-249`. Item ids are not unique in the schema, so a client can save several copies of a grandfathered item (same id, product and anchor) and each gets only a WARNING. **Fix:** exempt only the first occurrence of an id (track them in a `Set`), or BLOCK duplicate item ids.

4. **Suggestion:** `catalog-placement.e2e.ts`, `ruleSets`. `null` there means "no rule row", so the C4 case of a rule row whose `allowed_anchors` is NULL is never tested. Add that row to the CTE. Also make the migration probe's temp table allow NULL in `allowed_anchors`, as the real column does.

5. **Nit:** `apps/api/src/catalog/placement.ts:27-30`. The extra `EXISTS rule` in `mountableSql` adds nothing, since without a rule a product has at most one anchor, and the full expression runs four correlated subqueries. Either add a comment or collapse it into one `EXISTS`.

6. **Nit:** the `apps/web/src/editor/heightRules.ts` re-export shim is leftover WIP. Import from `@keyif/scene-engine` in `editor.store.ts:35` and `three/PlacedItemMesh.tsx:24`, then delete the shim.

7. **Nit:** the locale texts use jargon ("anchor", "kategori kuralı"). Suggested wording:
   - tr: "Bu eşyanın kayıtlı yerleşimi artık kategorisinde sunulmuyor; kalabilir ama yeni eşyalar böyle yerleştirilemez."
   - en: "This item's saved placement is no longer offered for its category; it can stay, but new items can't be placed this way."

8. **Nit:** the new imports were added out of alphabetical order (`designs.service.ts:17-23`, `editor.store.ts:27-32`). The mount→anchor mapping is duplicated in `prisma/seed/catalog.ts` and `genCategoryPlacement.ts`; that is acceptable because the generator is meant to stay pure and frozen. Separately, `enumName: 'AnchorType'` turns the existing `anchorType` response fields into a `$ref`. TS types are unchanged, but the `anchorType` query parameter is still inline, which is inconsistent.

Files: `/Users/ulasctmac/projects/keyif-catalog-v2/apps/api/test/catalog-placement.e2e.ts`, `/Users/ulasctmac/projects/keyif-catalog-v2/apps/api/test/helpers/app.ts`, `/Users/ulasctmac/projects/keyif-catalog-v2/docs/tasks/catalog/CV2-07a-e2e-runner.mjs`, `/Users/ulasctmac/projects/keyif-catalog-v2/packages/scene-engine/src/validation.ts`, `/Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/catalog/placement.ts`, `/Users/ulasctmac/projects/keyif-catalog-v2/apps/web/src/editor/heightRules.ts`.


## agent-aa39f4147b5a7aa63 — L70 — 2026-10-24T04:29:35.196Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-aa39f4147b5a7aa63.jsonl`; SHA-256 `e9f021d19dda7d54888d2e7b6535bcdc5e41abe9e2da2049e4780b41574bef91`.

**Verdict: APPROVE. No blockers, no majors.** All five production diffs match rules 1-10 and C1-C13. I found nothing that leaks into c2 work: no lock was reordered, no product row is locked or re-read, transaction length is unchanged and version allocation is unchanged. I ran `pnpm --filter @keyif/api exec vitest run src/assets src/admin src/vendor`: 9 files, 131/131 tests passed.

**What I checked against each rule:**
- **C1/C4/C11, geometry per route:** vendor `owned()` checks kind after tenant `assertOwned` for all five vendor routes. Upload checks dimensions after FILE_REQUIRED/ASSET_FORMAT and before count/put (`vendor-assets.controller.ts:107`). Parametric checks geometry before count/photo (:148). Request create checks kind before PHOTOS_COUNT (`vendor-model-requests.controller.ts:133`). Retry runs the GENERATED-dependent geometry/dimensions check before ASSET_NOT_RETRYABLE (`admin-costs.controller.ts:140-144`). Detail checks geometry before versions/request reads and presign (`admin-assets.controller.ts:166`). Deliver checks dimensions before put.
- **Rule 3/C2, filters before limits:** the admin asset and request lists and counts share one `where` that includes `product.kind`. The costs `failed` query filters before `take: 20`. Usage and quota counts stay all-commercial.
- **C3, not-found contracts:** every route keeps its existing not-found message.
- **C5, claims and fallbacks:** each claim and its fallback use the same parent scope minus only the state predicate. Retry adds `asset.productId` to the claim, the fallback and the compensation.
- **C6, approve:** the check runs after the claim. A mismatch throws inside the transaction, which rolls it back. Completion requires the triple deliveredAssetId + productId + IN_PROGRESS.
- **C7/C8/C10, enrichments:** they match on the same parent, internal kind/productId are stripped, and response shapes are unchanged.
- **C9/C12, deliver:** the existing `FOR UPDATE` select now includes `product_id` and compares it with `request.productId`. The previous-delivery parent is checked both before the put and inside the transaction. A missing previous asset still passes. On a late race, only the exact new key is deleted.
- The 03a trigger makes kind immutable, and the schema has width/depth/height/anchorType as NOT NULL. So the geometry checks are defensive only and cannot hide live rows.

**Test quality:** good. The tests call the real controllers and the real TenantService through filter-aware in-memory adapters. They check for zero side effects (put, newKey, presign, queue, photo, quota, writes, audit). They cover filtering before take/skip (21 SURFACE FAILED rows ahead of the OBJECT row; limit-1 lists), 404 vs 409 claim fallbacks, a moved productId during retry, and late-race cleanup of only `new/staged-key`. These are behaviour tests, not shape snapshots.

**Findings**
1. **Minor**, `asset-object-boundaries.spec.ts:85`. The `$queryRaw` mock ignores the SQL. If `product_id` were dropped from the select, real Postgres would return `undefined`, every deliver would answer 404, and the tests would still pass. The mock also cannot catch a product lock being added, which is c2 work. Fix: assert on `prisma.$queryRaw.mock.calls[0][0].join('')`, matching `/SELECT status, product_id, delivered_asset_id FROM model_requests WHERE id = .*FOR UPDATE/` and `not.toMatch(/products|FOR (SHARE|KEY SHARE|NO KEY UPDATE)/)`.
2. **Minor**, spec :141, :143, :191, :194, :206, :226, :230, :242, :267. These 404 tests don't check the C3 message. Fix: pass the message argument to `error()`: 'Not found.', 'Asset not found.', 'Request not found.', '3D job not found.'.
3. **Minor**, spec :143. The owned-SURFACE `vendorRequests.one` case doesn't assert `tenantLogs` is empty or that there were no effects. Fix: add `expect(f.tenantLogs).toHaveLength(0)` and `pristine(f)`.
4. **Minor**, spec :302 and :198. These rely on the adapter's snapshot rollback, so they can't prove that the check runs before `isCurrent` is cleared. Fix: in the late-race cases, assert the request row is unchanged (`status`, `deliveredAssetId: null`). In the approve case, add a second asset of the same product with `isCurrent: true` and assert it stays true after the 404.
5. **Nit**, spec :193, :225, :266. The "late unsupported kind" races model a state the 03a trigger forbids. They are harmless as defensive tests, but a comment should say so. The late races that can really happen (productId, state) are covered for retry only. No real Prisma 7 relation-filter `updateMany` is exercised, and the validation doc already says so.
6. **Nit**, all five controllers, line 1. The `../catalog/object-product` import sits above the `@nestjs` imports. Lint passes, so this is cosmetic.

**Files:** /Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/assets/asset-object-boundaries.spec.ts, /Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/admin/admin-model-requests.controller.ts, /Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/admin/admin-assets.controller.ts, /Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/admin/admin-costs.controller.ts, /Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/assets/vendor-assets.controller.ts, /Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/vendor/vendor-model-requests.controller.ts

**Next step:** findings 1 and 2 are cheap test-only fixes and worth doing before the commit. The rest are optional.


## agent-aa8db5c86ea7569b4 — L101 — 2026-10-24T04:29:09.729Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-aa8db5c86ea7569b4.jsonl`; SHA-256 `2c243eb1c4c977cd97d742270c5f520dc761308748a580ed95e4379a6fe1807b`.

**Verdict: APPROVE.** I found nothing that must be fixed before merge. The three items below are low or info and none is a regression. All checks were read-only. `packages/api-client` has no diff. I did not run tests or the parity script, so test results come from the validation doc only.

**Requirements checked against the code:**
1. **Tenant isolation.** In `vendor-assets.controller.ts:216-221`, the request-detail handler `one` (`vendor-model-requests.controller.ts:95-102`) and `create` (:128-133), the order is: unscoped fetch, then `assertOwned` (the cross-tenant log is kept), then `isObjectProduct`. Not-found, foreign and wrong-kind rows all return `404 NOT_FOUND 'Not found.'`, and wrong-kind adds no extra write, so the client cannot tell them apart. `kind` is removed from the vendor request `one` response, and the admin detail response gets the same treatment (`admin-assets:177`). The admin list enrichment drops `productId` (`admin-model-requests:123`). The admin list selects do not include `kind`.
2. **Atomic claims.**
   - The AdminAssets claim and its fallback both carry `product:{kind:'OBJECT'}` (:201-203).
   - The status claim uses the same filter, with a `findFirst` fallback (:141,145).
   - Retry scopes the claim, the fallback and the compensation with `productId` plus kind (admin-costs :146-148, :164).
   - `kind` is immutable by trigger (`20261023080000_product_kind_foundation`). No code reassigns `Asset3D.productId` or `ModelRequest.productId`, so the gap between the pre-read and the claim cannot change who owns a row.
   - Deliver: the identity, dimensions and previous-association checks (:182-188) all run before `newKey`/`put`. The locked row now selects `product_id`, which maps to `product_id` in the schema, and compares it inside the transaction (:196-198). The previous-delivery check reads `productId` (:203-204).
   - No product row is locked. The compensation deletes only the freshly generated random key (`storage.service.ts:83-85`).
3. **Approve completion.** If the linked request belongs to another product, approve throws 404 inside the transaction and the claim rolls back. The `updateMany` now filters on `deliveredAssetId`, `productId` and `IN_PROGRESS` (:120-126). This cannot race, because `deliveredAssetId` is unique and is only ever set to a newly created asset.
4. **Retry.** The identity and geometry check comes before `ASSET_NOT_RETRYABLE`, the claim, the audit and the queue (:140-144).
5. **Public contract.** No decorator or DTO changed. Quota stays all-commercial (`vendor-model-requests:180-189`). The admin-costs counts, groupBy, average and usage stay all-commercial. Only the `failed` list is filtered, and the filter is applied before `take:20`.
6. **Remaining paths that could reach storage, queue, current flags or audit.** None in these five files. Every write is on a row already narrowed to an OBJECT product: the enqueue-failure compensation, `makeCurrent`, the approve `isCurrent` reset, and the deliver queue-failure handling.

**Findings:**

1. **Low (existing, hardening): deliver cleanup failure is silent.** At `admin-model-requests.controller.ts:229`, `storage.delete(rawKey).catch(() => undefined)` swallows a failed delete, which leaves an orphaned private object with no trace. The validation doc reports this honestly, so the spec is met. Fix, in this part or later: `.catch((err) => this.log.error({ err, key: rawKey }, 'staged delivery key cleanup failed'))`. The response stays the same.

2. **Info (existing contract): a deleted request returns 409, not 404.** At `admin-model-requests.controller.ts:199-200`, if the request disappears between the pre-read and the lock, the client gets `409 REQUEST_TRANSITION 'A missing request…'`. This can happen because `ModelRequest.product` has `onDelete: Cascade`. The pre-read returns 404 for the same situation. C9 only requires a mismatch to return 404, so this is acceptable. If you want them consistent, map `!locked` to `404 'Request not found.'`, but that changes the existing contract, so it would need the owner's approval.

3. **Low (test gap): the unit tests do not check the locked-row SQL.** The `$queryRaw` mock (`asset-object-boundaries.spec.ts:84`) returns a fixed row and ignores the SQL text. So the unit tests do not prove that the `product_id` column is actually selected. If it were wrong, delivery would fail closed: every delivery would return 404, and nothing would leak. I checked the column mapping by hand and it is correct. Real-DB evidence is optional for c1. If c2 adds a DB suite, include one delivery happy path.

Files reviewed: `/Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/{assets/vendor-assets,vendor/vendor-model-requests,admin/admin-model-requests,admin/admin-assets,admin/admin-costs}.controller.ts`, `/Users/ulasctmac/projects/keyif-catalog-v2/apps/api/src/assets/asset-object-boundaries.spec.ts`, `/Users/ulasctmac/projects/keyif-catalog-v2/docs/tasks/catalog/CV2-03b3c1-validation.md`.


## agent-aaab74b65822502c3 — L312 — 2026-10-25T01:02:15.932Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-aaab74b65822502c3.jsonl`; SHA-256 `be112fa14216f1a953a08b1577117b1f3b36872e138abd1463ca49d64a2dfad6`.

CV2-05a3 is finished in the worktree and all required checks pass. I kept most of Codex's uncommitted work because it was correct, completed the gaps below and ran the checks. No commit, push, server, network, SSH, DB or storage action. I did not touch AGENTS.md (it already had a change from outside, Codex quota note), `CV2-03-assets-handoff.md` or `docs/tasks/catalog/assets/`; I only read A's files, and their SHA-256 values still match the ones recorded in CV2-05/05a.

**Kept from Codex (checked against the spec):**
- The `descriptors` subcommand: the six manifests are read through `readUnderRoot` (32 MiB cap, no symlinks).
- Outputs: written 0600/`wx`, all-or-nothing, deterministic, counts only, no host paths. No asset reads beyond a lstat existence check for ABO mobile files.
- Precedence: fix2 > fix > base; fix2 files go to `out-fix2/`; SAM fix > base.
- Status: ABO `ok` / the two budget messages / `unknown`; fixtures `ok`; SAM status from `sam3d-sources.json`.
- Paths, image roles/licences, `abo/missing-mobile/` paths.
- Scale bases: ABO `source_model_extent`; SAM `approved_nominal` from the committed file, with `target_m` stored only as `sourceMetadata.targetM`.
- §6: the `{derivation:'worker'}` marker for fixtures/SAM; the inspector passes it through; the gate accepts it only for `renoda-fixture`/`renoda-sam3d` and still enforces every primary check (tests included).
- The runbook's descriptors step and read-only mounts.

**What I added or fixed:**
1. **"gen_fixture.py defaults" (§5).** Codex had refused to give size-less fixtures a basis. Now each axis comes from `params` (metres, or explicit mm fields). An axis with no size parameter takes the declared `dims_m` value, and the evidence record notes which axes with `defaults:{provenance:"gen_fixture.py defaults",axes:[...]}`.
   - The schema accepts `defaults` only in `generator_params` evidence, and only when the values equal the declared dimensions.
   - Conversion stops on conflicting or implausible values and on unknown size-like keys (`unknown_generator_size_param`).
   - The printed counter `missingGeneratorDefaults` is now `generatorDefaultRecords`.
2. **Strict fixture selection.** Codex's version skipped the 36/8/1/27 check on inputs without exclusions. The converter now always requires `requireObservedSet` (`FIXTURE_SELECTION_EXPECTED`). Unknown kinds in base, fix or fix2 are rejected before the selection check.
3. **Mount fix in `finalizeRecord`.** A reviewed converter mount (island hood → ceiling) is no longer replaced by the role default just because the raw mount isn't allowed. The raw mount is recorded as `mount_overridden` instead. The hob still gets floor → surface; SAM behaviour is unchanged.
4. **Descriptor schema:** it also rejects the worker marker for ABO.
5. **Tests:** fixture tests rebuilt around the observed 36-row set and the real `category-roles.json` (kind table, all mount rules, island audit, opening role, six selection-mismatch cases, precedence/dirs, generator defaults, determinism). The CLI and bundle smoke tests now use the 36-row set. Added an ABO marker test.
6. **Runbook and validation doc:** runbook §1 updated (kind/mount table, generator-defaults rule, counter name); validation doc written.

**Results (all pass):**
- catalog-manifest build.
- catalog-manifest vitest: 121/121.
- worker vitest: 137/137 in 12 files, including the bundle rebuild and the `descriptors` smoke test.
- Both typechecks.
- eslint with `--max-warnings 0`; prettier check.

**Extra local checks:**
- `convertSam` on the real `sam3d-sources.json`: 30 ok / 3 review; 29 with a nominal basis; 9 mount overrides.
- `convertAbo` on all 7,515 ids from `abo-mapped.json`: no errors.
- A synthetic end-to-end run (descriptors → emit-selection → dry-run): the selection is 268 (212 ABO + 29 SAM + 27 fixtures, 9 exclusions with reasons), and the generator evidence passes the dry-run hash binding.

**Changed files:**
- Modified:
  - `/Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/catalog/cli.ts`
  - `/Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/catalog/bundle.test.ts`
  - `/Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/src/adapters.ts`
  - `/Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/src/gate.ts`
  - `/Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/src/index.ts`
  - `/Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/src/schema.ts`
  - `/Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/src/manifest.test.ts`
  - `/Users/ulasctmac/projects/keyif-catalog-v2/docs/tasks/catalog/CV2-05a-ai-server-runbook.md`
- New, in `/Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/catalog/`:
  - `descriptor.ts`
  - `descriptor-input.ts`
  - `descriptor-io.ts`
  - `descriptors.ts`
  - `descriptors.test.ts`
  - `descriptor-input.test.ts`
  - `descriptor-cli.test.ts`
  - `fixture-descriptors.test.ts`
- New elsewhere:
  - `/Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/src/fixture-policy.ts`
  - `/Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/src/descriptor-evidence.test.ts`
  - `/Users/ulasctmac/projects/keyif-catalog-v2/docs/tasks/catalog/CV2-05a3-validation.md`

**Open points:**
- **Radiator scale (decision needed):** the observed panel row has `length_mm` 600 but `dims_m` width 0.68, a 13% gap. With length as the width basis, every panel radiator will be blocked by `scale_basis_mismatch` / `primary_scale_mismatch`. Either `length_mm` means the panel body and fittings extend the bounds, or A should change the generator manifest.
- **Defaults come from `dims_m`:** the gen_fixture.py default values are taken from the manifest's declared `dims_m`, not from reading gen_fixture.py, so on those axes the basis equals the declared size. The gate still compares measured bounds against both, but an architect should confirm this reading of §5.
- **Missing attestations block everything:** the converter doesn't produce model provenance (licence/generator), appearance/front +Z attestations or a SAM render licence, so every record still blocks on `model_provenance_missing` / attestations. That needs a follow-up, for example a `--handoff` input to the converter.
- **Real manifests unseen:** only the T22 panel row shape was observed. Other kinds' parameter names are unknown, so an unexpected size key will stop the owner run (fail-closed) and the mapping will need extending.
- **Door/window names:** the excluded door/window names are derived by kind with exact counts enforced; the literal names need review after the owner run.
- **Bundle rebuild:** a new committed-tree bundle and provenance are required before owner execution. The 2026-10-24 digest has no `descriptors` subcommand.
- **Next steps:** the reviewer passes (code + security on path handling) and the commit are still to do.


## agent-aaab74b65822502c3 — L471 — 2026-10-25T01:09:25.544Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-aaab74b65822502c3.jsonl`; SHA-256 `be112fa14216f1a953a08b1577117b1f3b36872e138abd1463ca49d64a2dfad6`.

All three orchestrator decisions are implemented in the worktree and every required check passes. No commit, network, SSH, DB or storage action. A's `assets/` and `CV2-03-assets-handoff.md` were only read, and their hashes are unchanged.

**1. Radiator width.** For `panel_radiator` and `towel_radiator`, the width basis is now the declared `dims_m` width. Its provenance is "gen_fixture.py outer size (body param excludes fittings)".
- The body value (`length_mm`/`width_mm`) is still validated and kept in `params`. Height and the other parameters stay as parameters. No allowance is added.
- The evidence `defaults` field is now a list of groups, one per provenance: "gen_fixture.py defaults" or the outer-size one. The schema enforces one group per provenance, each axis in at most one group, values equal to the declared dimensions, and `generator_params` evidence only.
- The converter now prints `generatorOuterSizeRecords` next to `generatorDefaultRecords`.

**2. Provenance and attestations.** `descriptors` takes a required `--handoff`. New module: `apps/worker/src/catalog/descriptor-provenance.ts`.
- **Handoff check:** the "Conventions verified" section must contain the "ABO GLBs:" bullet and the "Fixtures and SAM 3D:" bullet, each exactly once, with "front +Z" and no private path. Otherwise conversion stops. The real handoff parses.
- **Front attestation:** every model role the converter emits gets `front +Z` with the handoff sha256 (ABO primary and mobile; fixture and SAM primary).
- **Appearance attestation:** `appearance` quotes the matching bullet word for word (front +Z and mount-origin conventions) with the same hash.
- **ABO model:** CC BY 4.0, attribution "Amazon.com — Amazon Berkeley Objects, CC BY 4.0, düzenlendi", changes "optimised; mobile derivative".
- **Fixture model:** CC0-1.0; the attribution is the manifest `licence` string (only the observed value is accepted); generator `gen_fixture.py (renoda/blender:4.2.3)`.
- **SAM model:** licence id, author and source URL come from the input photo in `sam3d-sources.json`. Only CC-BY-4.0 and CC-BY-2.0 are accepted; anything else stops. Changes are the source note plus "3D model generated with fal-ai/sam-3/3d-objects". The generator endpoint must be `fal-ai/sam-3/3d-objects`. SAM rows without a source row get no provenance, so they block.
- **Image licences:** ABO photos CC BY 4.0 Amazon.com (changes "catalogue photo resized to 1200 px", from the handoff); fixture and SAM renders CC0 Renoda.
- The output now includes `handoffSha256`. The runbook command passes `--handoff control/inputs/CV2-03-assets-handoff.md`, and the runbook says the same handoff bytes must later go to `dry-run --handoff`.

**3. The `dims_m` reading is documented** in `CV2-05a3-validation.md` for reviewers. gen_fixture.py was not read. On axes taken from `dims_m` the basis equals the declared size, so `scale_basis_mismatch` cannot fail there. The real check on those axes is measured bounds against the declared size (`primary_dimensions_mismatch` / `primary_scale_mismatch`). Every such axis is listed in `defaults` and counted in the printed output.

**Results:**
- catalog-manifest build: pass.
- catalog-manifest vitest: 121/121.
- worker vitest: 151/151 in 13 files, including the bundle rebuild and `descriptors` smoke test.
- Both typechecks, eslint (`--max-warnings 0`) and the prettier check on code: pass.

I re-ran the local end-to-end check (scratch only): descriptors → emit-selection → dry-run, with the real handoff, lists and data plus synthetic measured facts for the fixtures.
- No record is blocked on provenance, appearance or front attestation anymore.
- 27 fixtures pass every check, including the panel radiators.
- The selection is 268 (212 ABO + 29 SAM + 27 fixtures).
- ABO and SAM rows show only measurement blockers.

**Changed files in this pass:**
- New:
  - `/Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/catalog/descriptor-provenance.ts`
  - `/Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/catalog/descriptor-provenance.test.ts`
- Updated code (`/Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/catalog/`):
  - `descriptors.ts`
  - `descriptor-io.ts`
  - `cli.ts`
- Updated tests (same folder):
  - `descriptors.test.ts`
  - `fixture-descriptors.test.ts`
  - `descriptor-cli.test.ts`
  - `bundle.test.ts`
- Updated schema: `/Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/src/schema.ts`
- Updated docs:
  - `/Users/ulasctmac/projects/keyif-catalog-v2/docs/tasks/catalog/CV2-05a-ai-server-runbook.md`
  - `/Users/ulasctmac/projects/keyif-catalog-v2/docs/tasks/catalog/CV2-05a3-descriptor-converter.md` (§5/§6 implementation notes added)
  - `/Users/ulasctmac/projects/keyif-catalog-v2/docs/tasks/catalog/CV2-05a3-validation.md`
- Everything from the first pass is still in the tree, uncommitted.

**Remaining open points:**
- **URL values you need to confirm.** The schema requires these URL fields and the inputs don't contain them, so I set reviewed constants in one table in `descriptor-provenance.ts`:
  - the Creative Commons deed URL per licence id;
  - the ABO dataset page as ABO `sourceUrl`;
  - `https://renoda.app/` as `sourceUrl` for Renoda CC0 items;
  - the CC0 deed as the fixture generator `termsUrl`;
  - `https://fal.ai/models/fal-ai/sam-3/3d-objects` as the SAM generator `termsUrl` (the sources file only says "Meta SAM License, fal commercial use");
  - the fixture licence `changes` text "Generated geometry; no third-party assets.", which paraphrases the manifest licence.
- **Island hood blocks the seed.** It is in the 27-selection but blocks on `origin_rule_missing`: there is no ceiling origin rule for fixtures. As long as it stays selected, the seed stays not admissible. This needs a decision: add a ceiling origin rule or exclude it.
- **Other blockers, unchanged:** SAM source photos (only one local render), SAM rows missing from `sam3d-sources.json`, opening fixtures (CV2-04), the 53 ABO budget failures, and the worker mobile derivation in 05d.
- **Same as before:**
  - other fixture kinds' parameter names are unknown, so an unexpected size key will stop the owner run;
  - the excluded door/window names need review after that run;
  - a new committed-tree bundle and provenance are needed before owner execution;
  - reviewer passes (code + security) and the commit are still to do.
- The spec file was already not prettier-formatted at HEAD; I didn't reformat it.


## agent-aaab74b65822502c3 — L537 — 2026-10-25T01:12:03.430Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-aaab74b65822502c3.jsonl`; SHA-256 `be112fa14216f1a953a08b1577117b1f3b36872e138abd1463ca49d64a2dfad6`.

The island hood `range-hood-island-steel-900` is now excluded from the fixture selection by explicit name. Fixtures selected are 26 and the seed selection is 267; all checks pass. No commit, network, SSH or DB action; A's files were not touched.

**What changed:**
- **`fixture-policy.ts`:**
  - New exclusion value `ceiling_origin_unattested` and a reason table. The reason text is "orchestrator 2026-10-25: ceiling origin convention not attested in A's handoff; revisit when confirmed".
  - A named-exclusion table holds `builtin-oven-60` (oven) and `range-hood-island-steel-900` (range_hood).
  - Expected counts are now 36 rows, 8 openings, 2 named exclusions, 26 selected.
- **Mismatch rules** (all fail with `fixture_selection_mismatch`):
  - a named row is missing;
  - a named row has another kind;
  - a door/window carries one of the named names;
  - there is any other oven;
  - the named hood does not resolve to ceiling (converter check).
- **Schema and adapter:** both use the shared exclusion list; the adapter takes the reason from the table.
- **Island hood record:** the island → ceiling mount is kept, so the record still appears in the report as quarantine with `selectedSeed: false`.
- **Tests:** fixture, CLI and bundle tests now include the named hood. New cases cover a missing hood, the hood with the wrong kind, and the hood not on the ceiling; the island's exclusion reason, ceiling mount and quarantine are asserted. Count assertions are updated.
- **Docs:** added the §5 note in `CV2-05a3-descriptor-converter.md` (island exclusion, 26/267, URL constants accepted). The runbook selection text and `CV2-05a3-validation.md` are updated, including the third-pass e2e results.

**Results:**
- catalog-manifest build: pass.
- catalog-manifest vitest: 121/121.
- worker vitest: 154/154 in 13 files, including the bundle rebuild and smoke test.
- Both typechecks, eslint (`--max-warnings 0`) and the prettier check on code: pass.
- The local synthetic end-to-end run gives 267 selected, 26 fixtures selected with 10 excluded. The island hood lands in quarantine, and no selected fixture blocks the seed.

**Files touched in this pass:**
- `/Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/src/fixture-policy.ts`
- `/Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/src/schema.ts`
- `/Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/src/adapters.ts`
- `/Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/catalog/descriptors.ts`
- `/Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/catalog/fixture-descriptors.test.ts`
- `/Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/catalog/descriptor-cli.test.ts`
- `/Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/catalog/bundle.test.ts`
- `/Users/ulasctmac/projects/keyif-catalog-v2/docs/tasks/catalog/CV2-05a3-descriptor-converter.md`
- `/Users/ulasctmac/projects/keyif-catalog-v2/docs/tasks/catalog/CV2-05a-ai-server-runbook.md`
- `/Users/ulasctmac/projects/keyif-catalog-v2/docs/tasks/catalog/CV2-05a3-validation.md`

**Remaining open points:**
- The literal hood name is only known from your decision, not from a manifest. If the real manifest spells it differently, the owner run stops with `fixture_selection_mismatch`.
- Unchanged from before:
  - SAM source photos;
  - opening fixtures (CV2-04);
  - the 53 ABO budget failures;
  - the 05d mobile derivation;
  - unknown parameter names in other fixture kinds;
  - review of the door/window names after the owner run;
  - a new committed-tree bundle and provenance;
  - reviewer passes and the commit.


## agent-aaab74b65822502c3 — L675 — 2026-10-25T01:22:24.435Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-aaab74b65822502c3.jsonl`; SHA-256 `be112fa14216f1a953a08b1577117b1f3b36872e138abd1463ca49d64a2dfad6`.

All 16 review fixes (S1–S6 runbook/security, C1–C10 code) are applied exactly as listed in `CV2-05a3-review-fixes.md`, and every required check passes. No commit, network, SSH or DB action. A's files were only read and their hashes are unchanged.

**Results:**
- catalog-manifest build: pass.
- catalog-manifest vitest: 122/122.
- worker vitest: 156/156 in 13 files, none skipped (includes the bundle rebuild and the `descriptors` smoke test).
- Both typechecks, eslint (`--max-warnings 0`) and the prettier check on code: pass.
- The local synthetic end-to-end run still gives 267 selected and 26 fixtures; the island hood stays in quarantine and no selected fixture blocks the seed.

**Runbook fixes:**
- **S1 (input hashes):** all control inputs are now hashed locally into `inputs.sha256`. The local terminal prints every input digest, the digest of that file and the handoff digest.
  - On the server, the uploaded list must match the hand-copied digest, then `sha256sum -c` runs and the handoff line is confirmed before `descriptors`.
  - After the run, the logged `handoffSha256` is compared with the trusted handoff digest by command.
- **S2 (descriptors block checks):** the block re-checks `INSPECT_IMAGE`, `INSPECT_BUNDLE_NAME` and the trusted digests, recomputes the bundle hash and runs `test -f` on the six manifests. Every mount is now `--mount type=bind,…,readonly` (`/work` writable), so a missing source fails instead of being created.
- **S3 (fewer mounts):** the descriptors container mounts only the six manifests, the inputs, the bundle, `/data/abo` and `/work`.
- **S4 (output checks):** all six outputs are checked with `test -s`, mode `600` and the 32 MiB cap.

**Code-side security fixes:**
- **S5:** `FileToken` now uses the new regex. All 7,515 ABO ids and 33 SAM names match. The earlier test that kept non-ASCII names was replaced.
- **S6:** one shared helper (`unsafeLocalText` / `assertSafeMetadata`) screens fixture params, SAM source fields and handoff bullets. The SAM `photo` URL also goes through `assertSafeSourceUrl` (http(s) only, no credentials, no localhost, `.local` or IP-literal hosts).

**Code fixes:**
- **C1:** fixture descriptors carry `sourceMetadata.scaleDeclaredAxes`. The gate adds an informational `scale_basis_declared_only` entry per record and a `scaleBasisDeclaredOnly` count.
- **C2:** conversion stops with `radiator_body_exceeds_outer` when a radiator's body parameter is larger than the declared outer width plus max(5 %, 5 mm). That is the existing scale tolerance, not a new allowance.
- **C3:** SAM licences are limited to `SAM_LICENCES` (CC-BY-4.0, CC-BY-2.0); there are tests for that and for `unknown_sam_generator`.
- **C4:**
  - `range_hood` accepts only `island` → ceiling, `chimney` → wall and `wall` → wall; anything else is `unknown_fixture_style`.
  - Any ceiling fixture other than the named island hood fails with `fixture_selection_mismatch`, and so does the named hood when it is not on the ceiling.
- **C5:** wall kinds are listed explicitly; the default branch throws.
- **C6:** size parameters must be numbers or plain decimal strings; booleans, exponents, signs and units are rejected.
- **C7:** `mount_overridden` is recorded whenever the raw mount differs from the converted mount (openings excepted), even when the raw mount is allowed.
- **C8:** the gate report has a `mobileDerivationPending` count.
- **C9:** `FIXTURE_SELECTION_EXPECTED.named` is now enforced.
- **C10:** the real-handoff test uses `it.skipIf`.

`CV2-05a3-validation.md` is updated: it records the review by the independent Code Reviewer and security reviewer (orchestrator Claude) and lists each fix.

**Files touched in this pass:**
- In `/Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/catalog/`:
  - `descriptor-input.ts`
  - `descriptor-input.test.ts`
  - `descriptor-provenance.ts`
  - `descriptor-provenance.test.ts`
  - `descriptors.ts`
  - `fixture-descriptors.test.ts`
- In `/Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/src/`:
  - `adapters.ts`
  - `gate.ts`
  - `schema.ts`
  - `fixture-policy.ts`
  - `manifest.test.ts`
- Docs:
  - `/Users/ulasctmac/projects/keyif-catalog-v2/docs/tasks/catalog/CV2-05a-ai-server-runbook.md`
  - `/Users/ulasctmac/projects/keyif-catalog-v2/docs/tasks/catalog/CV2-05a3-validation.md`

**Open points:**
- I picked the range hood styles (`island`/`chimney`/`wall`) because no real manifest was available. If the real data uses another style, the owner run stops until the mapping is extended.
- The updated runbook command blocks have not been run, since there is no server access in this task.
- Unchanged from before:
  - SAM source photos;
  - opening fixtures (CV2-04);
  - the island hood stays in quarantine until a ceiling origin convention is attested;
  - the 53 ABO budget failures;
  - the 05d mobile derivation;
  - a new committed-tree bundle and provenance;
  - the commit itself.


## agent-ab1607ad81bd1c070 — L124 — 2026-10-25T01:15:30.444Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-ab1607ad81bd1c070.jsonl`; SHA-256 `629230a13d3cd1941b1002e323e56985f6625f8a97020d59425f1e4d3b15deac`.

**Verdict: CHANGES REQUIRED.** Only the runbook needs changes. The converter code is safe to run once it is committed.

**What I checked and found OK**
- **Tests and lint:** `vitest run src/catalog` passed, 123/123. ESLint passes on the new files. The no-fetch, no-config/db/storage and no-net guards apply to `src/catalog/**`, so they cover the new files.
- **Reads:** All reads go through `normalizedPath` and `readUnderRoot`. Each file is capped at 32 MiB, every path segment is checked with lstat, symlinks and hardlinks are refused, `..`, backslash and escapes outside the root are rejected, and absolute paths are converted to paths inside the root.
- **Names from manifests:** Every manifest name or id that ends up in a path is a single `FileToken` component, so it cannot add a directory level. NUL and other control characters below 0x20, `:`, `#`, `?` are all rejected.
- **Prototype pollution:** I tested zod 4.6.1 with `__proto__` in both the passthrough rows and `params`. The key is dropped and nothing is polluted. Role lookups use `Object.hasOwn` or a Map.
- **Outputs:** Files are created with O_EXCL and O_NOFOLLOW, mode 0600, written to temp files and then renamed. The console prints only counts and `handoffSha256`, and errors are short codes only. Handoff bullets and params are screened for absolute paths.
- **Runbook container:** `--network none`, read-only root, `--cap-drop ALL`, no-new-privileges, runs as the owner's uid (not root), image pinned by `sha256:` ID, `--pull never`. Each of the six manifests is mounted read-only on its own. `~/catalog-inspect` is not mounted read-write; only `descriptors-$RUN` is writable. Section 3 enforces the rebuild from a committed tree, and the old digest is clearly marked historical.

**Findings**

1. **Medium – Runbook §3/§4, the input scp lines.** `abo-mapped.json`, `sam3d-sources.json` and `CV2-03-assets-handoff.md` are untracked. The `--untracked-files=no` check skips them, so whatever bytes happen to be in the working tree get uploaded, and the handoff hash becomes the provenance attestation for every record. Fix:
   - Locally, write `shasum -a 256` of all five inputs into an `inputs.sha256` file and print the hashes.
   - On the server, run `sha256sum -c` against values copied from the local terminal before the descriptors step.
   - Add a command that compares the logged `handoffSha256` with that hash. Today it is only a prose instruction.
   - Alternatively, commit the inputs.

2. **Low-Medium – the descriptors block in §4.** The bundle digest, `INSPECT_IMAGE`/`INSPECT_BUNDLE_NAME` and the manifests are only checked in earlier blocks, which may have run in a different shell. Also, `-v` creates a missing host path as a root-owned directory. Fix:
   - Add `test -n` checks for both variables.
   - Recompute the bundle sha256 and compare it, and re-check the six manifests with `test -f`, inside the same block.
   - Better: switch to `--mount type=bind,src=…,dst=…,readonly`, which fails instead of creating the path.

3. **Low – descriptors docker run.** The `fixtures/out`, `fixtures/out-fix2` and `sam3d/out` asset mounts are not needed; only `/data/abo` is used, for the mobile lstat. Remove them (least privilege).

4. **Low – `descriptor-input.ts:6-9`.** `FileToken` accepts DEL, C1 controls, bidi characters and a leading dot. Traversal is still impossible, but these characters could reach output files the owner later opens with cat. Fix: `/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/`.

5. **Low – `descriptors.ts:235-248` and `descriptor-provenance.ts:245-247`.** The path screening misses forms like `x:/home/u` or `,/home`, and the SAM `photo` URL is not screened at all. This is defense in depth only; tighten if you want.

6. **Info – the post-descriptor check.** It uses `test -r`. Use `test -s` and also check that all six outputs are mode 0600.

Process note: by mistake I copied a probe script to `apps/worker/.proto-tmp.mjs`. I deleted it right away; `git status` shows no trace, and no repository file was changed.


## agent-ab428f58b2caa5b9a — L127 — 2026-10-24T14:47:01.860Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-ab428f58b2caa5b9a.jsonl`; SHA-256 `d1d561c8605b4fa52c8b4aa90bbed82e5dc11f9b7cde5c623cb7b3929f96d613`.

## A) CV2-05a2: APPROVE WITH CLARIFICATIONS

The migration approach is safe for live and works with the frozen generator. `catalog-v2-tree.test.ts:17-19` only checks that the frozen set is a subset of the seed, and the frozen migration is never regenerated. The real problems are elsewhere: as written, the seed bundle can never pass the gate.

1. **The roller blind still blocks the seed.** Its role is `stor` = `opening`. `gate.ts:147` (`role_unsupported`) blocks the whole all-or-nothing bundle, and `CV2-05a-validation.md:98` already reports "opening stor 1 (1 selected)". Decision (3) has to drop it too, for the same CV2-04 reason. That gives 241 = 212 ABO + 29 SAM, and the nominal-size table loses one row.
2. **"Reported" means "blocking".**
   - Eight selected SAM items carry `mount: floor` from A's file (`adapters.ts:198`), but their roles only allow `surface`: microwave ×2, toaster oven, coffee ×2, both `ocak` hobs (including hob-ceramic-77), and the faucet. Result: `category_role_mismatch` (`gate.ts:148`).
   - Even with the mount corrected, every `surface` origin rule in `category-roles.json` is `null`, so `origin_rule_missing` follows (`gate.ts:200-201`).
   - The spec must pick one fix: an adapter override to the role's default mount, plus defined surface origin rules; or remove these 8 items from the selection.
3. **`kirlent` with default `surface` has the same problem.** ABO records take `defaultMount` (`adapters.ts:115`), so all 4 curated cushions fail `origin_rule_missing`. Worse, the editor never sets `parentItemId`; it is only read at `editor.store.ts:743`. A SURFACE product therefore always gets a BLOCK from `ANCHOR_SURFACE` (`validation.ts:239-260`). Recommendation: default `floor` until surface placement exists. This is a hidden decision for the owner.
4. **Sort order.** `hali` has sortOrder 0 and the other `dekorasyon` children use 1–8. "Sort after `hali`" with "no other row touched" is not possible. State an explicit value (append as 9, or tie on 0) and use the same value in the seed and the migration.
5. **Migration.**
   - Its timestamp must come after `20261023080000`.
   - Fail closed instead of skipping, matching `genCatalogV2Tree.ts:82-84`: raise an exception if `dekorasyon` is missing or an existing `kirlent` has a different parent.
   - Add a line to CV2-02 §9.1 for the M8 merge.
   - Name the test update: `catalog-seed.spec.ts:23` expects 113 and must become 114.
6. **Nominal-size evidence file.** `ScaleEvidenceInputSchema` (`schema.ts:191`) is strict and has no provenance field. Specify the field and whether `schemaVersion` changes. Also state that matching every axis within 5% means A is allowed to scale axes non-uniformly; that is an owner decision.
7. **Public names.**
   - `nameTr`, when present, must still block on brand tokens, never be stripped.
   - The `brands` regex (`gate.ts:67`) is not whole-word ("riveted" matches). Unify it with the stripping rule.
   - Tidy leftover "– " separators.
   - Copy the samples into committed fixtures, because `docs/tasks/catalog/assets/` is untracked.

## B) CV2-07: APPROVE WITH CLARIFICATIONS

1. **One current-state claim is wrong.** `designs.service.ts` does not check the anchor itself. It passes `anchorType` into the dims (`:228`), and the shared engine does the check at `validation.ts:239` with a BLOCK. The editor feeds the same check (`editor.store.ts:287`). The fix belongs in `ProductDims` (add `allowedAnchors`) and both callers.
2. **Split:** the engine and dims change goes into 07a, together with the API. That is safe because no UI writes a non-default anchor yet. 07b stays as planned.
3. **§4 answers.**
   - No per-product override now. The effective set is the category rule ∪ {`anchorType`}; with no rule it is {`anchorType`}. A nullable column can be added later, so the decision is reversible.
   - Mounting heights belong in a constant table in scene-engine, shared by web and server. Move the logic from `heightRules.ts` there; do not add a database column.
   - Other places that assume `anchorType` must follow the item's actual anchor: the rug rule (`validation.ts:65`), `heightRules.ts:20-32`, the replace filter in `CatalogSheet.tsx:22/58`, the `replaceItem` contract (`:172`), `proxyTexture.ts:86`, and `Lights.tsx:62`.
   - Exclusions: CV2-03 surface products are excluded by `kind` (`catalogFor` reads only `OBJECT`), and CV2-04 products by role `opening`. Compute "mountable" only for OBJECT products with role `object`, and keep SURFACE out of the switch.
4. **Placement rules are never seeded.** They are only written by admins (`admin-placement.controller.ts:135`). Live needs a data migration with `ON CONFLICT DO NOTHING` that respects the CHECK constraint (default anchor must be allowed, `20261003180000:95`).
5. **Narrowing a rule later would break saved designs** with a BLOCK. Decide whether a stored anchor that is no longer allowed becomes a warning or is kept for existing items.
6. **Re-anchoring rules for the spec:**
   - set or clear `wallIndex` and `rotationY` (WALL ignores rotation, `:725/:734`);
   - handle hosted children (`:743`);
   - make the switch one undo step.
7. **Geometry.** Only bounds sizes are stored (`schema.prisma:471-473`); there is no bounds minimum or pivot. The spec must define the stored item position as a fixed reference point that does not depend on the model's origin. The pivot offset is applied in rendering only, so server collision checks stay valid.
8. **Gate vs editor.** The gate checks an origin only for the record's single mount, but `televizyon` has both a floor and a wall origin rule. State that the editor derives the other mount's offset at runtime.


## agent-ad1114e2e2ea89887 — L161 — 2026-10-24T14:54:24.923Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-ad1114e2e2ea89887.jsonl`; SHA-256 `9253a0b45a5389315ce28b11c3c07bc465deda1b0b5c72532e686a7500c1c216`.

**Verdict: APPROVE WITH CLARIFICATIONS.** The §1 current-state claims check out against the code. The engine requires an exact anchor at `validation.ts:239`. The SURFACE check at `:246-264` only requires the guest to overlap some host. `addItem` never sets `parentItemId` (`editor.store.ts:483-535`). `removeItem` deletes children without asking (`:741-745`). All 21 host leaves exist as leaves in `seed/catalog.json` and in `category-roles.json`. `kirlent` exists in neither, and no leaf allows both floor and surface.

**Answers to the §4 questions**
- **`carriesItems`:** make it a column on `CategoryPlacementRule` (admins can edit it, and the server needs it at runtime). Also add it to `category-roles.json` so the seed, import and migration all read one source.
- **heightMap (`glb.ts:177-221`):** it is reliable for the top surface only. Models are normalised to rest on y=0 (`:268-287`), so `max` is height above the base. Inner shelves of `kitaplik`/`vitrin`/`dolap` cannot be seen. v1 supports top surfaces only and declares no top height.
- **Guest transform:** store the world position plus `parentItemId`; do not store a local offset. The server, mobile, cost code and validation all read world positions already, so the schema stays as it is.
- **Exclusions:** surface-kind products (CV2-03) and openings (CV2-04) are neither hosts nor guests.

**What 08a/08b must define**
1. **Support height.** Map the guest footprint into the host's local grid; the code in `openingCollision.ts:26-40` shows the convention. Support height h = the highest `max` among the cells it covers. Every covered cell must be non-null and have `max ≥ h − 0.02 m`, so a raised back rail or backsplash rejects the guest. If the heightMap is missing or invalid, use the host's bounds height over the whole host footprint, with the same validity guard as `openingCollision.ts:23`.
2. **Tolerances.** Guest footprint inside the host footprint, with at most 0.02 m overhang. `|guest.y − (host.y + h)| ≤ 0.01 m`. `host.y` is the item's bottom for both FLOOR and WALL hosts (`validation.ts:286`), so a wall-mounted `duvar-rafi` works too. Guests must be bottom-centred: the surface `originRules` in `category-roles.json` are all null today.
3. **Host rules.** Host anchor is FLOOR or WALL, never SURFACE. A self-reference, a cycle or a missing host is a BLOCK. A host whose `carriesItems` was turned off later is a WARNING (§2.5). Add `carriesItems` and the effective anchor set (CV2-07 B1/B3) to `ProductDims`, in both callers (`designs.service.ts:224-230` with `category.placementRule`, and `editor.store.ts:281-290`).
4. **Collisions.** Pairwise overlap, door swing, walkway and clearances already look at FLOOR items only (`validation.ts:423, 456, 506, 522`), so the plan's "host exemption" is already true today. Add guest-vs-guest overlap on the same host as a WARNING. Skip `STEP_STRADDLE` for guests (`:300`); the host is checked. Keep the opening-frame, structure and ceiling checks. Checks between a guest and a wall cabinet above it are explicitly out of scope.
5. **Places that put SURFACE on the floor.** These must use the host top instead: `moveItem` (`:668-670`), `setRoom` relevel (`:1040-1050`), `replaceItem` y (`:620`) and the floor-plane drag (`PlacedItemMesh.tsx:1030`). `replaceItem` on a host must check the new product carries items and its guests still fit. `addBundle` (`:557-596`) gives SURFACE members no host, so it must set the host to a fellow member. AI proposals (FR-AIX-04) must set `parentItemId` or leave guests out.
6. **Guests follow the host.** On host move, rotate or wall change, guests' world positions update in the same transient drag update and the same final commit (one undo step). On rotate, guests turn around the host centre and get the same rotation delta. CV2-07 B6 re-anchoring moves guests too. Deleting a host asks once and removes its guests; there is no "drop" option, because a SURFACE-only guest cannot go to the floor. One undo step restores everything.
7. **Data migration.** CV2-07 B4's `ON CONFLICT DO NOTHING` would leave `carries_items` false on rule rows that already exist. Use a targeted `DO UPDATE SET carries_items = true` for the listed leaves only. New rows must match the role table, keep the CHECK constraint, and not change the admin moderation "mismatched" counts (`admin-product-moderation.service.ts:100`). The editor batch DTO must expose the flag.
8. **Compat.** The editor never set a parent, so every stored SURFACE item is already blocked from saving (`designs.service.ts:124`). Stricter rules cannot break any design that saves today. When a host's asset changes, the editor re-snaps guest y on load.

**Owner decisions to raise**
- **Recessed items.** `evye` and `ocak` are recessed into the worktop, and a built-in `lavabo` sits partly below it, so "base = host top" fails for them. A `batarya` on a sink is a guest of a guest, which the plan's v1 forbids. Leave them out of v1, or add an inset offset?
- **Role table.** `televizyon` is floor|wall, and `bitki`, `kutu-sepet` and `ses-sistemi` are floor only. A TV on a TV unit needs surface added to those mounts.
- **Tall units.** Should `dolap` and `vitrin` (top surface only) be hosts at all?
- **Wording.** Replace the `kirlent` example in §2.1.

**e2e fixtures.** The seed has one SURFACE product (`masa-lambasi`) and hosts `komodin`, `sehpa`, `yemek-masasi` and `kitaplik`. It has no `mikrodalga` and no `mutfak-dolabi`, so the planned "microwave on a kitchen unit" e2e needs a fixture.

Files: `/Users/ulasctmac/projects/keyif-catalog-v2/docs/tasks/catalog/CV2-08-surface-placement.md`, `/Users/ulasctmac/projects/keyif-catalog-v2/packages/scene-engine/src/validation.ts`, `/Users/ulasctmac/projects/keyif-catalog-v2/apps/web/src/editor/editor.store.ts`, `/Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/glb.ts`, `/Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/data/category-roles.json`.


## agent-ad2c15240db58c5b3 — L151 — 2026-10-25T07:04:10.705Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-ad2c15240db58c5b3.jsonl`; SHA-256 `500995a7f57779749f7f456d96b49a6575b60b7f5a07edc48f2800c736e80b5c`.

**Verdict: approve with small fixes.** No blockers. Both suites pass: scene-engine 266/266, web src/editor + src/pages 224/224 (`tsc` was not run). D1, D2, D4–D13 are implemented as the spec says. D3 is implemented in the shared helper and the mount switch, but the drag snap only partly follows it (findings 1 and 2). The 18 store tests in `editor.mount.test.ts` check real geometry: wall index, flush z, category y, the dropped-ceiling corner clamp, the raised-floor y, an exact `toEqual(before)` after undo, scene identity and an empty `past` on refusal, and no WALL_PENETRATION on a deeper replacement. The drag code reuses the new helpers (`wallMountPoint`, `alongWall`), which removes copied code. `settleOnFloor` is a clean extraction. No dead code.

**Findings**

1. 🟡 **The drag still mounts on a wall that is too short when the pointer is over the wall face.** `PlacedItemMesh.tsx` ~1008–1027: the `wallUnderRay` branch takes `onWall.wall` without a length check. Only the floor-plane fallback (~1050) uses `nearestMountWall`. So "the drag snap skips short walls" holds only in top views and over the floor. Pointing straight at a short wall still overhangs it, and the two paths disagree. Fix: when `onWall.wall.length < size.width`, keep the current wall (`d.wallIndex`) or fall through to the fallback.

2. 🟡 **In an L-shaped room the fallback can hop through a third wall.** Fallback ~1052–1058: the inward-side test uses `item.position`, the wall the item is on now, not the pointer. In the L room from the tests, take an item on wall 5 (x=0) at z=3 and drag the pointer to (3, 1.9) next to the inner wall 2 (z=2). The item's centre is on the outer side of wall 2's line, so wall 2 is not a candidate. The item first jumps to wall 1 (x=4), and only on the next move to wall 2. Before this change it went to wall 2 directly. Rectangular rooms (all existing tests) are not affected. Fix: run the inward test on the pointer point clamped into the floor polygon (or on its foot point on the candidate wall). Add an engine test for this case.

3. 🟡 **No test covers the changed `moveItem` order.** Before: snap, then y, then clamp. Now `settleOnFloor` snaps, clamps, then reads the floor height at the clamped point (`editor.store.ts` ~808). This is better, but nothing pins it down. Add a store test: move a floor item partly outside the room next to a raised area and assert that `y` is the floor height at the clamped position.

4. 🟡 **The e2e reads the saved design before the save finishes.** `mount-switch.spec.ts:199–201, 226–228`: the button is `disabled={!dirty || save.isPending}` (`EditorPage.tsx:219`), so `toBeDisabled()` passes as soon as the PUT starts. `savedItems` can then read the old scene. `bundle.spec` has the same pattern. Fix: `await page.waitForResponse(r => r.url().includes(`/designs/${designId}`) && r.request().method()==='PUT' && r.ok())` around `save.click()`, or poll `savedItems` with `expect.poll`.

5. 🟡 **The e2e depends on a product that is not in the repo seed.** "Rota Açık Kitaplık" (`mount-switch.spec.ts:237,240`) is not in `apps/api/prisma/seed*` or `catalog.ts`; it only appears in docs. On a fresh e2e DB that step fails. Fix: create a floor-only product in the fixture (same vendor), or look up any product with `has3d` and no mount option through the API.

6. 💭 **The e2e leaves test accounts behind.** The cleanup soft-deletes the TV, but the vendor, customer, room and design stay. This matches the other specs. You could ignore the deactivate/delete responses explicitly, or delete the design too.

7. 💭 **Height checks are not uniform.** `replaceItem`'s `maxY` (`editor.store.ts` ~770) and `addItem`'s wall height read the ceiling at the centre only, while `mountOnWall` uses the lowest ceiling over centre and corners (D4). Consider reusing the corner-min helper in all three.

8. 💭 **The mount badge sits in different places.** The CatalogSheet card puts it bottom-left (`CatalogSheet.tsx:190`); `ProductCard` stacks it top-right under 3D. Pick one.

9. 💭 **The switch's two labels together are wide.** "Zemine koy | Duvara monte et" (`MountSwitch.tsx`, `whitespace-nowrap`) is the widest control in the toolbar on phone widths. Check at 360 px.

The other points in the brief need no change. Eligibility requires both FLOOR and WALL, and SURFACE items get no switch. Rotation conventions, the ≈2 cm WALL→FLOOR step with an invalid-`wallIndex` fallback, one commit, refusal while dragging, the replace guard, the `allowsAnchor` rename, the 1.4 m base in `addBundle` and the i18n keys in en/tr are all correct. The keydown `stopPropagation` matches the other toolbar inputs.

Files: `/Users/ulasctmac/projects/keyif-catalog-v2/apps/web/src/editor/three/PlacedItemMesh.tsx`, `/Users/ulasctmac/projects/keyif-catalog-v2/apps/web/src/editor/editor.store.ts`, `/Users/ulasctmac/projects/keyif-catalog-v2/packages/scene-engine/src/wallMount.ts`, `/Users/ulasctmac/projects/keyif-catalog-v2/apps/web/e2e/mount-switch.spec.ts`, `/Users/ulasctmac/projects/keyif-catalog-v2/apps/web/src/editor/editor.mount.test.ts`.


## agent-af1bd362413644f93 — L123 — 2026-10-24T04:59:19.444Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-af1bd362413644f93.jsonl`; SHA-256 `b2eed4a8818b91ec96fe80f8613f1d9553562d48c8839dc84facb034a92ee72a`.

**Verdict: APPROVE WITH CLARIFICATIONS.** The lock order and its scope are right. The spec should record the points below before %30 starts.

1. **Lock order is complete (spec:21-22, 46-48).** Write it as Product → target asset → sibling assets (the clear step) → request. Then record why no cycle is possible. Reject (admin-assets.controller.ts:186-205), retry (admin-costs.controller.ts:146-164), the status route (admin-model-requests.controller.ts:143), worker `updateAsset` (db.ts:50-73), product edit/soft-delete (vendor-products.controller.ts:319) and the reindex triggers each lock one class of row. None of them waits on a product afterwards. Asset and request UPDATEs never change an FK column, so they take no KEY SHARE. Retry holds its asset lock across `queue.add`. That can stall an approval for a while, but it cannot deadlock.

2. **Keep FOR UPDATE, as the worker does (db.ts:82).** It conflicts with FK KEY SHARE. While P is held, every child INSERT waits: assets, requests, carts, favourites. That is exactly why deliver must take the product first, and why no storage or queue I/O may happen while P is held. FOR NO KEY UPDATE would also serialise promoters. Do not mix the two strengths in c2.

3. **Scenario 5 is honest only if the spec says this (spec:73-74).** DELIVERY_OPEN includes ADMIN_REVIEW (admin-model-requests.controller.ts:80, 205-210). So a deliver on the request linked to the asset being approved always returns 409 before its INSERT. The §5 cycle cannot happen through that pair today, and product-first deliver is a defensive order. Name the expected outcome for each order:
   - Approve first: approve 200, request DELIVERED, deliver 409 REQUEST_TRANSITION.
   - Deliver first: deliver 409 DELIVERY_IN_PROGRESS, then approve 200.
   - Add **5b**: a deliver on a second open request R2 of the same product, overlapping the approval. Both should succeed. This is the case that actually exercises the KEY SHARE vs FOR UPDATE wait.

4. **How to make the overlap deterministic.**
   - A third "gate" connection holds `SELECT … FROM products WHERE id=$P FOR UPDATE`.
   - Start actor 1. Poll `pg_stat_activity` until exactly one row has `wait_event_type='Lock' AND $gatePid = ANY(pg_blocking_pids(pid))`.
   - Start actor 2 and wait for a count of 2.
   - Roll back the gate. Row-lock waiters are served first come, first served, so the commit order is known. In scenario 2, assert that the last current asset is the one whose promoter started last (approve, then makeCurrent, then worker).
   - Time budget: the controllers use Prisma's interactive defaults (5000 ms timeout, 2000 ms maxWait). Hold the gate for about 1.5 s at most.
   - Set `lock_timeout=3000` through `PGOPTIONS` before PrismaPg and the worker pool are created. Assert it with `SHOW` on both pools, and assert that it is greater than `deadlock_timeout`. Otherwise a real deadlock would show up as 55P03 instead of 40P01.
   - Fail the check on 40P01, 55P03, P2028 or any outcome not listed above.

5. **Scenario 3 has to be stated per path (spec:71).** Approve takes only an asset id and reads productId from that asset, so its input cannot be mismatched. The real-PG negatives are:
   - makeCurrent with another product's asset → the existing **400 ASSET_NOT_VALIDATED**, not 404.
   - approve where the linked request belongs to another product → 404 (C6, admin-assets.controller.ts:121).
   - An unsupported kind cannot exist while `products_kind_admission` holds, so test it in unit tests only.

6. **Question (2), approve's plain read before the lock: no harmful race.** Nothing ever reassigns `product_id`, and the claim filters on `productId`. Make the 404/409 fallback lookup filter on productId as well.

7. **Question (3), Prisma 7: `tx.$queryRaw … FOR UPDATE` works inside an interactive transaction.** It is already used at admin-model-requests.controller.ts:199. Two constraints:
   - The helper must run on the `tx` it is given. Calling `this.prisma` inside the transaction would queue behind its own product lock.
   - Keep the default READ COMMITTED. The claim relies on re-reading committed status after it waits.

8. **makeCurrent response and setCurrent.**
   - A raw row comes back in snake_case, which would change the response shape. Lock with `SELECT id … FOR UPDATE`, then build the response from `tx.asset3D.findUniqueOrThrow`.
   - Implement setCurrent with `tx.asset3D.updateMany`, not raw SQL, so `updatedAt` is still bumped as it is today (vendor-assets.controller.ts:194-195). The failed-this-month metric reads `updatedAt` (admin-costs.controller.ts:95). For the target, check that `updateMany({id, productId}).count === 1`.

9. **Question (4), the test setup is feasible with these choices.**
   - The vitest config needs the swc plugin, as in vitest.e2e.config.ts, and no globalSetup.
   - Do not boot AppModule, which brings BullMQ, Redis and mail. Instead:
     - `new PrismaService({get:()=>url,isProduction:false} as AppConfigService)`;
     - real `AuditService` and `TenantService`;
     - recording stubs for storage and queue.
   - Worker: force the environment first, then `await import()` the worker module through a non-literal path, typed with a small local interface. A static or `import type` import of `../../worker/src` falls outside the API's `rootDir` (apps/api/tsconfig.json) and breaks typecheck. Without the forced environment, the worker's config.ts would load the root `.env` and its dev DB.
   - Before cleanup, close the worker pool and call `prisma.$disconnect()`.

10. **Cleanup.**
    - `admin_audit_logs.actor_id` has no FK. Use a made-up admin UUID: create no user row and do not reuse `E2E_ADMIN_EMAIL`.
    - Delete with `actor_id=$1 AND target_id = ANY(fixture ids)` inside a transaction that sets `SET LOCAL keyif.audit_maintenance='on'`.
    - The asset created by deliver gets a server-generated id. Take it from the response. Deleting the fixture products cascades and catches it if the test fails.
    - Prefer reading existing vendor and category ids without writing them, plus fingerprint evidence, as asset-target.db-check.ts:114 does. That avoids new user and vendor rows.

Nothing above needs a decision from the owner.


## agent-aff8e189168d399db — L113 — 2026-10-24T09:53:08.291Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-aff8e189168d399db.jsonl`; SHA-256 `ad52a83093e0b55a5e657dac386074e436db633bfbd93e37661ea3bb379e3225`.

**Verdict: approve with fixes.** Path containment, the symlink and TOCTOU handling, hashing, size caps, exclusive output and import isolation are sound. Nothing found lets a file outside the root be read. Before this runs on the shared ai-server, fix #1 and #2; #3 should go in the same change.

What I verified:
- **Path containment:** `safeRelativePath` rejects `..`, `.`, empty parts, absolute paths, `\`, `:`, `#`, `?` and control characters including NUL.
- **Symlinks and TOCTOU:** every path component is `lstat`ed and the open uses `O_NOFOLLOW`. A directory swapped for a symlink after the checks is caught afterwards by realpath, a "still under root" check and a dev/ino comparison.
- **Hashing:** the hashed buffer is the buffer that gets parsed.
- **Size caps:** the cap is checked with fstat before reading, and reads are bounded to cap+1.
- **sharp:** `limitInputPixels` is set (`metadata()` reads headers only).
- **gltf-transform 4.5.0:** `readBinary` throws on external URIs and never reads them (core `dist/index.js:5317-5328`), and the `uri` walk adds a second layer.
- **zod:** strict objects reject `__proto__`, and `z.record` drops it, so there is no prototype pollution.
- **Output files:** opened with `O_EXCL|O_NOFOLLOW` and mode 0600.
- **Import isolation:** the ESLint rule works from the repo root (probe: config, db, storage, dotenv and prisma all flagged on eslint v10). The import-graph test passes, and 8/8 tests pass.

**Findings**

1. **Medium: a small GLB can allocate gigabytes of memory (inspect.ts:72-101).** The count fields in the GLB's JSON decide how much memory gltf-transform allocates:
   - Sparse or zero-filled accessors allocate `new TypedArray(count*elementSize)` (core `index.js:4345-4441`).
   - `EXT_meshopt_compression` allocates `new Uint8Array(count*stride)` and then decodes into it (extensions `index.js:810`).
   - `computeBounds` then loops over `count` elements.

   A 6 MiB file can therefore exhaust memory on the shared ai-server before the gate ever rejects it. Fix: in `requireEmbeddedGlb`, before calling `readGlb`:
   - Require every accessor to have a `bufferView` with `count*elemSize*compSize ≤ bufferView.byteLength`.
   - Reject `sparse` accessors.
   - Allow only an approved list of `extensionsUsed`; if meshopt is allowed, cap the sum of `count*byteStride` (e.g. 64 MiB).
   - Cap total vertices, e.g. 3× `maxTriangles`.

   As a second layer, run each file in a child process with `--max-old-space-size` and a timeout.

2. **Low-Medium: the CLI can hang on a FIFO (inspect.ts:38,46).** Nothing checks that the last path component is a regular file before `open`. A plain read-only `open` on a FIFO blocks forever, and the race path can also reach a FIFO outside the root. Fix: require the last component's `lstat` to be a regular file, and add `constants.O_NONBLOCK` to the open flags.

3. **Low-Medium: host paths can leak into published files (cli.ts:260, 312, 432-440).** `ArtifactSchema.parse({ path })` records the raw CLI argument. An absolute path such as `/home/.../renoda-veri/...` then ends up in `sourceArtifacts`, the manifest, the selection, the facts file and the console output. Fix: record the normalised root-relative path that was actually read.

4. **Low: backslash handling is inconsistent (cli.ts:257).** `.split('\\').join('/')` turns a POSIX filename containing a literal backslash into a different path, while the recorded path stays the raw one. Fix: drop the conversion and let `safeRelativePath` reject the input.

5. **Low: one bad file aborts the whole run, and errors leak paths (cli.ts:286-309, 451).** A single bad GLB or image (or a stack overflow in the deep JSON `walk`) stops the run and no output is written. fs errors print absolute paths (`ENOENT ... lstat '/abs/...'`), and `JSON.parse` errors include input snippets. Fix:
   - Catch errors per record and emit `{ path: relative, error: code }` so the gate blocks that record.
   - Map fs errors to codes.
   - Make `walk` iterative or depth-limited.

6. **Low: hardlinks are not detected (inspect.ts:48).** A hardlink inside the root to a file elsewhere passes every check. Fix: reject or flag `stat.nlink > 1`.

7. **Low: any image format sharp knows is accepted (inspect.ts:150).** That includes SVG (librsvg XML parsing), TIFF, HEIF and GIF. Fix: allow only `meta.format` in {jpeg, png, webp}, and do the same for GLB texture MIME types.

8. **Low: the import guards have small gaps.** The ESLint pattern and the graph-test regex do not cover `pg`, `node:net`, `node:http`, `undici` or global `fetch`, and the graph test does not follow bare packages other than `@keyif/catalog-manifest` (`@keyif/jobs` is pure today). Fix: add those modules to both lists and add a `no-restricted-globals` rule for `fetch`.

9. **Nit: CLI flag parsing (cli.ts:240-245).** `--root --input` is accepted, with `--input` taken as the value of `--root`. Fix: reject values that start with `--`.

10. **Nit: dry-run can leave partial output (cli.ts:428-431).** The four outputs are written one after another, so a failure partway leaves some files behind. Fix: write them to temporary names and rename them only after all four succeed.

I made no repo changes. I briefly copied a zod probe script into `apps/worker` while testing the `__proto__` case and deleted it in the same command.

Files reviewed:
- /Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/catalog/inspect.ts
- /Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/catalog/cli.ts
- /Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/src/catalog/inspect.test.ts
- /Users/ulasctmac/projects/keyif-catalog-v2/apps/worker/eslint.config.mjs
- /Users/ulasctmac/projects/keyif-catalog-v2/packages/catalog-manifest/src/gate.ts


## agent-aff8e189168d399db — L159 — 2026-10-24T10:16:37.833Z

Source `/Users/ulasctmac/.claude/projects/-Users-ulasctmac-projects-keyif-catalog-v2/d72562cc-63ca-467d-8e5e-ff5ca80a7f45/subagents/agent-aff8e189168d399db.jsonl`; SHA-256 `ad52a83093e0b55a5e657dac386074e436db633bfbd93e37661ea3bb379e3225`.

**Re-check of S1–S10: all verified.** No blocker remains for running on the ai-server. I found three small new issues.

Evidence:
- `vitest run src/catalog`: 15/15 tests pass.
- ESLint on `apps/worker/src/catalog` with zero warnings allowed: clean.
- Worker `tsc --noEmit`: clean.

**Per item**
- **S1 — verified.** `glb-budget.ts:35-140` runs before `readGlb` (`inspect-core.ts:101`). It requires every accessor to have a bufferView, with stride, offset and length checked against it. It rejects sparse accessors and any extension not on the allow-list (`extensionsUsed`, `extensionsRequired` and per-object `extensions`). Meshopt `count*byteStride` must equal the view length, total decoded bytes are capped at 64 MiB, positions at 3 × `maxTriangles`, and the JSON walk is iterative with depth and node limits. I checked against gltf-transform: no remaining allocation comes from a declared count that is not budgeted. Each file is inspected in a child process (`inspect.ts:164-209`) started with `--max-old-space-size=256` and a timeout of at most 10 s; only error codes come back. Tests are at `review.test.ts:44-76` and `:96`.
- **S2 — verified.** The last component must be a regular file (`inspect-core.ts:42`), opened with `O_NONBLOCK` (`:56`). The FIFO case is tested (`review.test.ts:78`).
- **S3 / S4 — verified.** `normalizedPath` (`inspect.ts:156`) is used in `load` and for every record path. Backslashes are rejected. Tests assert the output does not contain the root path (`review.test.ts:111-134`).
- **S5 — verified for file inspection** (`cli.ts:114-127`). An error records either the normalised path or `<invalid-path>`; error messages and the console show codes only (`errors.ts`). The gate blocks those records (`gate.ts:140`).
- **S6 — verified.** `nlink > 1` is checked by `lstat` and again by `fstat` (`inspect-core.ts:44, 61`), and tested.
- **S7 — verified.** Image formats are limited to jpeg/png/webp (`:156`) and texture MIME types to the same three (`:111`), with SVG and GIF tests.
- **S8 — verified.** The ESLint probe flags `fetch`, `node:net`, `pg` and `undici`, and the import-graph test checks the same set.
- **S9 / S10 — verified** (`cli.ts:70`, `inspect-core.ts:169-236`, with tests).

**New issues (all low)**
1. `inspect-core.ts:153-157` and `:111`: the image-format check runs only after sharp has parsed the bytes, so SVG still goes through librsvg before it is rejected. The texture check trusts the declared MIME type rather than the actual bytes. Fix: check the file's magic bytes before calling sharp.
2. `cli.ts:111`: one malformed JSONL descriptor still aborts the whole run, and the error carries no line number. Fix: capture the error for that row along with its line index, then carry on.
3. `eslint.config.mjs`: `node:http2`, `node:tls`, `node:dgram`, `node:dns` and `globalThis.fetch` are not blocked. My probe confirmed they pass lint. Fix: add them to the ESLint rule and to the graph-test regex.

Not a finding, just context: `--max-old-space-size` does not limit ArrayBuffer or native memory. The S1 budgets are what bound those, and they do.
