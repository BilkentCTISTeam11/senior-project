# CV2-14a review (combined seed re-pin: fixture types, beds to `yatak`, bed prices)

Reviewer: independent code reviewer sub-agent. Date: 2026-10-28. Branch `feature/catalog-v2-next`. Read-only: nothing edited, committed or written to a database
(SELECTs on `keyif_catalog` only; the importer was run offline in `verify` modes only). Inputs: `CV2-14-fixture-light-visibility.md` rev 2 (14a, Owner answers),
`CV2-14-architect-review.md`, the "CV2-14a validation" section of `CV2-14-validation.md`, `git status` / `git diff`.

## Verdict: APPROVE

No blocker. The data is correct, the pin chain is consistent, the invariants hold, and the remap is confined to `deriveSeedMetadata`. Two runbook points should be fixed
before the commit (findings 1 and 2: both are documentation, both fail closed or mislead only an operator, neither changes data). The rest are low or informational.

## What I verified myself

| Check | Result |
|---|---|
| `git diff -U0 seed-v2-metadata.json` | 17 changed lines: 5 `fixtureType` NONE -> PENDANT (lines 113, 3647, 11831, 14528, 15272: the 3 `plafonyer` and 2 `tavan-vantilatoru`), 5 `categorySlug` `yatak-basligi` -> `yatak`, 5 `price`, 2 `derivedFrom` (`defaultsSha256`, `manifestPartSha256`). Zero `recordSha256` lines. |
| `git diff -U0 seed-v2-heightmaps.json` | exactly 1 line (`manifestPartSha256`), equal to the metadata's `ae6c5911...0d0d`. |
| Recomputed sha256 of the data files | defaults `e0b074d6...591c`, metadata `4dc64667...186c5`, heightmaps `5018b532...19493`: equal to `seed-import.ts:91,102,104`, `smoke-fixture.ts`, runbook, and the embedded `seed-data.ts` (`seed-data:check` clean). |
| Embedded `seed-data.ts` | `SEED_DATA.seedImportDefaults`, `SEED_METADATA_BYTES` (`derivedFrom.defaultsSha256`) and `SEED_HEIGHTMAPS_BYTES` (`manifestPartSha256`) carry the new values. |
| Beds | 5 moved beds sit in `yatak` at 10150 / 13800 / 17650 / 24200 / 37950 (band 10,000 to 45,000); `yatak` now has 14 seed records (9 + 5), `yatak-basligi` has 0. The ids/prices in the runbook SQL and the frozen JSON equal the metadata. |
| `catalog-manifest`: typecheck, tests, `seed-data:check` | clean; 8 files, 296 tests. |
| `apps/worker`: typecheck, tests | clean; 25 files, 301 tests (incl. `smoke.test.ts`, which compares the fixture with the generator output). |
| `apps/api`: `vitest run prisma/seed` | 9 files, 42 tests. |
| `verify --self-check` | `ok`, records 267, objects 1068, bytes 711783057, `uploadPlanSha256` `8381f04777faadcdd2c4109ba2db5d1881f7ce0956a34eae61ef05d2adadd818` (unchanged), the three new pins. |
| `verify --scratch ~/catalog-scratch/cv2-05b-3` | `ok`, selected 267, report `7c15cbcd...dde9` (unchanged), bundle `ba21e852...` 1063 files. |
| `verify --smoke` | `ok`, all checks true. |
| Plan key digest | recomputed from the new metadata: 1068 keys, sha256 `200bd88237c28f94b4d33c7098b28652bb44440ca36d1e412b817d6fdc9b8660` (unchanged). |
| Bundle tar | `bundle/seed-export.tar` sha256 `ba21e8523209789517c9180b85741052268a2ac198b98cbda1f32767664731ee` = `.sha256` file = runbook. `in/*.json` shas unchanged. |

## categoryRemap design (checked, correct)

- Applied only in `deriveSeedMetadata` (`seed-import.ts:741-753`); `recordSha256` is untouched (the code path reads `s.record` unchanged), so provenance and NOOP hold. The package test
  pins this (`recordSha256` equals `sha256(stableJson(manifestRecord))`, and `{...rb, categorySlug, price} == ra`).
- `assertMetadataDerivations` (`seed-import.ts:~1183`) re-derives `fixtureType` and `price` from the committed (remapped) `categorySlug`, so the committed file is self-consistent; the bundle path
  additionally rebuilds the metadata from the manifests plus the remap (`assertStageBoundToMetadata`) and compares bytes with the pin.
- Verify refusals (`seed-import.ts:522-537`): `category_remap_leaf_missing` (leaf not in `defaults.leaves` or not in the role table) and `category_remap_mount_mismatch` (leaf's role does not list the record's mount)
  are correct for the five real keys (all `floor`; `yatak` is floor-only). `Object.hasOwn` is used on both lookups, so no prototype keys. The defaults schema stays strict and `categoryRemap` is optional.
- Plan admission (`seed-import.ts:1400-1415`): `yatak` is a leaf with a `{FLOOR}` placement rule (checked in `keyif_catalog`; created by migration `20261024100000`, so it exists on live at step 2), the record's anchor is
  FLOOR, so the CV2-12 F4 rule admits via the DB rule; the role-table fallback (`roles['yatak'].mounts = ['floor']`) agrees. `yatak-basligi` (still `{FLOOR}` after 12a) would also admit them, so the remap does not
  create a new admission risk.
- Apply (`apply.ts:296`) resolves the category id from the remapped slug, and `catalog_source_models.category_slug` (`apply.ts:402`) is also `yatak`; that column has no reader other than a test fixture, `report`/`verify`/`rollback`
  do not read it, so the provenance row agrees with the product row. `record_sha256` still hashes the manifest record (which says `yatak-basligi`): documented, intended.
- Rollback/deactivate/reactivate select by provenance, not by category or fixture, so remapped records behave as before.
- Defaults `note` and revision are updated; `note` mentions the remap.

## Migration `20261028160000_catalog_fixture_types` (checked)

- Frozen ids = the five PENDANT ids and five bed ids; the unit test derives both lists from the pinned metadata and regenerates the SQL byte for byte.
- Guards: fixture update needs `fixture_type = 'NONE'` AND the product in the named category; price update needs `price = old` AND category `yatak`. Admin edits are not overwritten. `p.id = v.id` is text = text (`products.id` is text).
- Moderation rule is the same expression as 12a; the trigger `products_content_touch` (read from `pg_proc`) bumps `content_version` once per row when `fixture_type`, `price` or `category_id` change, and SET sees OLD values, so
  moderated rows stay moderated and unmoderated ones keep their value (NULL stays NULL). Two separate UPDATEs touch different rows, so no double bump.
- Fresh DB (live): the VALUES rows match no product, 0 rows each; nothing else is read or written. No schema change. `catalog_import_batches` untouched.
- Ordering: `20261028160000` sorts after `20261028150000_catalog_mount_narrowing` and after every existing migration; the bed price guard needs the beds already in `yatak`, which 12a ensures.
- Inverse: present as `--|` lines, uses the swapped values; the bed inverse restores the price only (the category move is 12a's own inverse), which the header makes clear.
- Postgres FTS only (`products_search_vector_trg` fires on name/description/category, not on price or fixture), so no external index needs a refresh.
- Local state: `keyif_catalog` still has the old values (plafonyer/fans NONE; beds 2550 to 10100) and is not migrated yet, as the validation says.

## Runbook (checked)

- Updated shas: `:192` metadata pin, `:195` confirmation line, `:300` self-check expectation (`e0b074d6e5`, `4dc64667`, `5018b532`), G-A1 defaults sha. Upload-plan sha and key digest lines are unchanged and correct.
- Step-5 DB check: both queries run as written on `keyif_catalog` (today they show the old state: NONE, NONE, 14 and the old prices, as expected before the migration). Expected live result (PENDANT 3 / 2, `yatak` 14,
  no `yatak-basligi` row, prices 10150 to 37950) matches the metadata. `GROUP BY 1,2 ORDER BY 1,2` is valid. Postgres prints numeric prices as `10150.00`; the text says `10150`, trivial.
- Historical docs got dated addenda, not rewrites. No other file in the repo quotes an old pin except historical review documents.

## Findings

### 1. MEDIUM (documentation, operational) - the scratch `out/` on the ai-server is stale, the runbook does not say so and gives no sha for it

`docs/tasks/catalog/CV2-05h-ops-runbook.md:302-312` (section 3.3). The bundle tar is unchanged (`ba21e852...`, verified), so the 0.7 GB upload need not be repeated. But `stage` was re-run and `out/stage.json`
now carries the new `inputs.defaultsSha256` (`e0b074d6...`). I diffed the old and new stage: `stage.json` differs only in that field, and `out/derived/` is byte-identical (old `out` is kept as `out.pre-cv2-14a`). The owner already
copied the first `out/` to the server (AGENTS.md, 2026-10-27), so that copy still carries `b4d34935...`; `loadStage` (`stage.ts:97`) then throws `stage_inputs_mismatch` at step 3.4 `verify`. It fails closed (no data risk), but the
runbook currently tells the operator that `out/` "is the one the stage was bound to" and lists a sha only for `in/*.json` and the tar.
Fix: in 3.3 state that `out/stage.json` must be re-copied after CV2-14a (only `stage.json`; `derived/` is unchanged), add its sha256 `23dbc210d548f73078cb167edb252cfe52a2f2523c5972f6a28cd8e03a405320` to the sha-verified list and to the
`sha256sum` command, and mention `stage_inputs_mismatch` as the symptom of an old copy. Make sure `out.pre-cv2-14a` is not scp'd (the documented `scp -r ~/catalog-scratch/cv2-05b-3/{in,out,bundle}` does not include it; keep it that way).

### 2. LOW-MEDIUM (documentation) - the "local operation's planSha256" quoted in the runbook is stale

`CV2-05h-ops-runbook.md:327` (3.4 `plan`): "The local operation's `planSha256` was `a710030f...`; the live value should match when the live snapshot classifies identically". The plan body contains `inputs` (defaults sha),
and every record's `fixtureType` and `price`, so after CV2-14a the live CREATE plan cannot equal `a710030f...` (the implementer's local NOOP plan is `778f1e9c...`, which is not comparable either). An operator comparing to the old value would
see a mismatch and could stop for no reason, or learn to ignore the comparison.
Fix: delete that sentence, or replace it with "no earlier value is comparable (the CV2-14a re-pin changed the plan inputs); the owner approves the live value".

### 3. LOW - brittle assertion in the new migration test

`apps/api/prisma/seed/catalog-fixture-types.test.ts:87`: `expect(migrations.filter((m) => m > '20261028160000_catalog_fixture_types')).toEqual([])` fails as soon as anyone adds the next migration, forcing an unrelated edit of a frozen test.
The "ordered after 12a" assertion on the line above is the useful one. Fix: drop line 87 (or assert only that nothing sorts between the two names).

### 4. LOW (latent) - the remap validation checks the mount but not the origin rule of the target leaf

`seed-import.ts:522-537`. `derive-mobile.ts:48` and `gate.ts:401` look up `originRules[mount][source]` by the MANIFEST record's `categorySlug` (`yatak-basligi`), not the remapped leaf. For these five beds it is harmless: both leaves say
`floor: abo: bottom-centre`. A future remap into a leaf whose origin rule differs would derive the mobile file and gate the origin with the old leaf's rule and ship it under the new one.
Fix (cheap, same pin-free file area but changes importer code, so only worth doing together with the next re-pin): in the remap loop also require `roles[leaf].originRules[mount]?.[source]` to equal the manifest category's; or add a comment
at `seed-import.ts:522` stating the constraint. Not needed for this commit.

### 5. LOW - a remap key that matches no selected product is silently inert

`seed-import.ts:~527` comment documents it, and the package test "applied to the committed metadata" covers the five real keys, plus the byte pin would reject a metadata that lacks the move. So there is no live risk today. A typo in a future
remap on an unrelated defaults revision would only be caught by that test. Optional: make `verifySeedInputs` throw `category_remap_key_unselected` when the manifest set is the real one (the synthetic test sets can pass an allow flag).

### 6. LOW (follow-up, not for this commit) - `category_placement_rules.default_fixture` remains NONE for the retyped leaves

Seed products in `plafonyer` / `tavan-vantilatoru` are PENDANT, but the category rule `default_fixture` (and `category-placement-v1.json`) is still NONE, as are `spot`, `ray-spot`, `led-serit`. The validation records that the optional update was
deliberately skipped. Effect: an admin/vendor creating a new flush mount through the form is offered NONE as the default, so a hand-made flush mount would not emit light until they pick a type. Track as a small follow-up (rule values + seed JSON + migration
together, so fresh and migrated DBs agree).

### 7. NIT - wording in the pinned defaults note

`seed-import-defaults.json` `note`: "ceiling pinning stays category-keyed, CV2-05b F13". The category-keyed flush set is not implemented (`mountRules.ts:25-27`: `FLUSH_FIXTURES` is type-keyed; only `perde` is category-keyed, for the wall).
PENDANT and NONE behave identically for pinning, so nothing changes, but the sentence reads as if it exists. Changing it re-runs the whole pin chain (defaults sha, stage, generate, seed-data, smoke fixture, `out/stage.json` copy), which is not worth it.
Leave it; keep F13 open in the validation doc (it already is).

### 8. NIT - stale header in the already-applied 12a migration

`20261028150000_catalog_mount_narrowing/migration.sql` header still says "Seed metadata (byte-pinned) keeps the original category." It is now untrue, but the file is applied and checksum-fixed; the validation doc already records it. No action.

### 9. NIT - test now couples to "no `yatak-basligi` record in the seed"

`category-mount-narrowing.test.ts:~105` asserts `records.filter(r => r.categorySlug === move.from)` is empty. If the seed ever gains a real wall headboard panel, this test would fail for a legitimate reason. Acceptable now (the owner wants none);
just note it when the seed set is extended.

## Hygiene for the commit

- `git status` also shows `docs/tasks/catalog/CV2-03-assets-handoff.md` and `docs/tasks/catalog/assets/` (untracked, not part of 14a; the validation says they were not touched). Do not `git add -A`.
- The code files `apply.ts`, `cli.ts`, `snapshot.ts` and `apps/api/src/bootstrap` that the validation mentions as being edited by another agent are not in the working-tree diff; the diff is limited to the files listed above.
- `prettier --check packages/catalog-manifest/src/seed-import.ts` warns about `embeddedRoles()` (~line 1366): that line is not in this diff (HEAD has the same warning); ignore.
- Commit message should carry the invariants: metadata diff 5 + 5 + 5 + 2, zero `recordSha256` lines, heightmaps 1 line, `uploadPlanSha256` `8381f047...`, key digest `200bd882...`, report `7c15cbcd...`, tar `ba21e852...`, records 267, objects 1068, bytes 711783057.

## Behaviour change (saved designs with flush mounts or fans start emitting light)

Acceptable as is, with two remarks.

- On live there is nothing to change: the 267 products do not exist until G-A1, so no saved design can reference them at that time; the change applies to designs created afterwards. Locally, 28 rows in `designs` of `keyif_catalog`
  mention one of the five products (checked by text match, read-only); they change when the local migration is applied. No room template or bootstrap file references the five ids.
- Priority: PENDANT ranks 1 (after CHANDELIER), above FLOOR/TABLE/SCONCE, and takes a desktop shadow slot after chandeliers (the 6-slot budget is unchanged). A room with several flush mounts and fans can now push floor/table lamps
  out of the 6 lit slots; they then only glow, and the Lamps list marks them (14b/14d are already in HEAD: `fixtureEmission.ts`, `FIXTURE_GLOW_BY_CATEGORY['tavan-vantilatoru']`). That matches the owner's Q6/Q7 answers. The one open item from
  the spec (14a.8) is the Vitrin before/after screenshots, to be taken when the local migration is applied; it is a manual evidence item, not a code gap.
- Pinning is unchanged (PENDANT and NONE both stay liftable at the ceiling; F13 remains open), so no placement behaviour moves with this commit.

## Cheap checks I did not repeat

`plan` against `keyif_catalog` (my shell has no worker DB environment, `unexpected_target`); I rely on the implementer's output (267 NOOP, `778f1e9c...`) and verified `verify --self-check`, `--scratch` and `--smoke` myself. The migration runner
`run-fixture-types.cjs` was read (scratch/e2e only, `TRUNCATE` only on its own scratch databases) but not run, because it creates databases.
