# CV2-05f3a validation: live placement rules widened for the bulk ABO anchors

Spec: `CV2-05f3a-live-placement-roles.md` (rev 2 plus the review changes recorded in section 7.2/7.3). Branch `feature/cv2-05f3a`, merged as PR #45.
The sections up to "Section 7.0" ran on this machine against scratch databases `keyif_cv2_05f3a_scratch_*` (all dropped) and the catalogue e2e Redis DB 6; no live, `keyif_catalog` or other named database was touched.

## Pins

| item | sha256 |
|---|---|
| `packages/catalog-manifest/data/category-roles.json` (frozen, not edited) | `2eb2704c4fe0034d3fdfdc045b5fbd83af5c1a390a3560d6dd557d0b2dff6fd9` |
| `packages/catalog-manifest/data/category-roles-bulk-r1.json` (`BULK_ROLES_SHA256`, byte-equal to the Python `widen_roles` output) | `4adf8758c9bf4598471f80da20c5c4302bb80523ccaacd55f13a14964149bb54` |
| `tools/catalog-cv2/category-mount-widening.json` (provenance pin `TOOLS_WIDENING_SHA256`) | `93e323259f00d685dda87fe3aa5addb7e50e5df3348dc8b1e508ba8cd64a3b54` |
| `apps/api/prisma/seed/category-mount-widening-v3.json` | `a33cee378a9e4610450e1d7007e5940867327952ea471995526788d8c5274e6f` |
| `apps/api/prisma/migrations/20261031090000_catalog_mount_widening_bulk/migration.sql` (after the review header change) | `93cfcb66b0cb6edae351f47a60ce79b551d108aa51066d52e10f6962263c99a1` |
| `apps/api/test/mount-widening-bulk-fingerprints.sql` | `6fa27feb23946bb51b9063e07168596f005cc25e7ff3c217b4c9abfeff249c88` |

The migration checksum changed once after the first implementation (`b409f3bb...`): only `--` header comments (the inverse SCOPE note). The statement body is unchanged.

## What the runner does (as built, differs from the spec text in places)

- Scratch A: an empty database taken to main's 45-migration chain with the real `prisma migrate deploy` (the new directory left out), plus 16 fixture products (the ten live seed products of spec 3.10, two bulk-like, four control). Not a clone of `keyif_catalog_e2e`: that database is on a different chain (35 migrations, three of them not on main), so it is only read, never migrated.
- Scratch B: an empty database taken to head in one `migrate deploy`.
- Counting in the migration uses `INSERT ... RETURNING (xmax = 0) INTO was_inserted` per row, **not** `GET DIAGNOSTICS ROW_COUNT` (deviation from the spec): `ROW_COUNT` cannot tell an inserted rule from an appended anchor.
- A NO-GO line `F2c ... allowed=-` means the category or its rule row is absent on the copy: investigate, do not proceed.
- Fingerprints are pure SELECTs, each row hashed before aggregation (bounded memory); every capture command and every runner client pins `TimeZone=UTC`, `DateStyle=ISO,MDY`, `extra_float_digits=1`, and all three files must come from the same client setup (works in a `PGOPTIONS='-c default_transaction_read_only=on ...'` session; `--set=default_transaction_read_only=on` is only a psql variable). F9 needs the one-session sequence and its NOTICE file (spec 7.2).

## Results

| check | command | result |
|---|---|---|
| migration, 2 databases | `node apps/api/test/run-mount-widening-bulk.cjs` (with the e2e env) | exit 0, **G-M GO, 110 fingerprint checks** (F0, F1, F2a/b/c, F3-F7, F8a/b, FX catch-all over 62 public tables, F9 second run and its NOTICE); 8 seed products became mountable (klima 2, dolap 3, vazo-obje 3; vantilator stays false); second run NOTICE `0 anchor(s) appended, 0 rule(s) inserted`; guard cases, guarded inverse and idempotence as in 7.3; scratch B rules equal the widened sets, 46 history rows, no history problems, all 93 live rules equal `expectedLiveRules()`; both scratch databases dropped |
| real psql sequence | PGOPTIONS read-only BEFORE/AFTER captures, one-session `BEGIN; \i migration.sql; \o second.txt; \i fingerprints.sql; \o; ROLLBACK;` on a scratch database through `docker exec ... psql`, then `compare before after second second-notices` | G-M GO (F9 notice matched through psql's `psql:...: NOTICE:` prefix; the session's `current_database()` guard quits before `BEGIN` on any other database, checked with a negative run); without the notices file `compare` prints `FAIL F9 notice` |
| CI chain | `CHAIN_BASE_REF=origin/main node apps/api/test/run-migration-chain.cjs` | S1 (46 migrations), S3 (35), S2 base `023a85522` 45 -> 46, S6 (207 categories and rules identical), S4, S5 pass; S2b skipped (retired) |
| API e2e | `NODE_ENV=test pnpm exec vitest run --config vitest.e2e.config.ts test/catalog-placement.e2e.ts` on a scratch database (`migrate deploy` + dev seed), Redis DB 6 | 10/10 passed (6 existing + 4 new: migrated rules, effective anchors and `mountable` before/after per widened category via TS helper, SQL twin and API, mountable listing) |
| API unit | `cd apps/api && pnpm exec vitest run` | 53 files, 631 tests passed (incl. `category-mount-widening-bulk.test.ts` 20 and `mount-widening-bulk-compare.spec.ts` 24) |
| catalog-manifest | `cd packages/catalog-manifest && pnpm exec vitest run` | 14 files, 488 passed, 4 skipped |
| typecheck / lint | `pnpm --filter @keyif/api typecheck`, catalog-manifest and worker typecheck, `pnpm lint` | all clean |
| Python | `KEYIF_A_TOOLS=<empty dir> python3 -I -B -m unittest discover -p 'test_cv2_05f_categories.py'` | the new byte-equality test and the `Rules`/`RulesV2`/`SecondRound`/`FamilyDetachment` classes pass; 15 `Flow`/`Safety` tests need A's tools, which are not on this machine |

## Section 7.0 pure check (proxy, r4 not frozen yet)

`node apps/api/test/run-mount-widening-bulk.cjs anchors-check <additions manifest> [selection-r4-bulk.json]` over the pinned bundle-v3 additions manifest (`6a3f7b82...8958`, 6,840 accepted records, a superset of the future anchors): **0 outside** the expected post-05f3a live rules. Widened mounts used: klima FLOOR 8, dolap WALL 2, vantilator SURFACE 3, vazo-obje WALL 4, vazo-obje FLOOR 0. The same records against the unwidened table: 17 outside, all in those four categories. Still to do before G-M0: run it with `selection-r4-bulk.json` once the r4 freeze (05f2d) exists.

## Owner gates (done 2026-10-30)

Merged as PR #45 (`3aee643d`). The owner gave the go for the preflight, rehearsal and deploy ("kur", 2026-10-30). These steps ran on the ai-server through the owner's SSH pane, and their output is in `~/cv2-05f3a-20261030T185028Z`.

- **SQL inputs:** both files were taken from `origin/main` `3aee643d` with `git show`: `migration.sql` `93cfcb66...99a1` and `fingerprints.sql` `6fa27feb...9c88`. Both equal the pins above.
- **Migrate step:** the server checkout was at `5db35a3c`. Only this step used a temporary detached checkout of `3aee643d`, and the script restored `5db35a3c` afterwards.
- **Deploy:** run with `infra/deploy.sh origin/main`.

### 7.1 live read-only preflight

A session with `default_transaction_read_only=on` checked 97 slugs: the canonical leaves, the bulk and r3 override targets, the four widened categories and `makyaj-masasi`.

- missing 0, non-leaf 0, not active 0.
- Four have no placement rule: `boya`, `duvar-kagidi`, `fayans` and `parke`.
  - This deviates from the expectation in spec 7.1, which says every slug has a rule.
  - It is harmless: these are the surface finish categories, the migration only touches the four rules listed below, and create-only surface rules are planned separately (`CV2-03r-surface-rebase-on-main.md`).
- `televizyon` and `yatak-basligi` were also queried. Both are unchanged and outside this migration.
- The four target rules matched the spec pre-state: klima `WALL {WALL}`, dolap `FLOOR {FLOOR}`, vantilator `FLOOR {FLOOR}`, vazo-obje `SURFACE {SURFACE}`.
- Their products: klima WALL 2, dolap FLOOR 3, vantilator FLOOR 2, vazo-obje SURFACE 3.
- Live migrations: 45.

### 7.2 restored-dump rehearsal

| step | result |
|---|---|
| dump | `~/backups/pre-05f3a-rehearsal-20261030T185031Z.dump`, 580,387 bytes, sha256 `747bf1754538c5584ae798f07e0f3457e3ad8ce77fe1eccf36a08dedea9786c4` |
| restore | into the scratch database `keyif_restore_rehearsal`, exit 0 |
| migrate | `prisma migrate deploy` from the `origin/main` api image against the scratch database only (URL guard); 46 / 46 applied |
| fingerprints | BEFORE / AFTER (109 lines each) in read-only sessions |
| F9 | one session with the `current_database()` guard: `BEGIN`, migration, fingerprints, `ROLLBACK`; exit 0; NOTICE `catalog_mount_widening_bulk: 0 anchor(s) appended, 0 rule(s) inserted` |
| compare | `node apps/api/test/run-mount-widening-bulk.cjs compare before after second second-notices`, run locally on the files copied from the output directory: 108 `ok`, 0 other, **G-M GO** (108 against the local runner's 110, because the FX catch-all covers the tables of the live copy); 8 products became mountable (klima 2, dolap 3, vazo-obje 3; the two vantilator products have anchors FLOOR,SURFACE and stay `mountable false`) |
| live untouched | live migration history unchanged (45, last finished 2026-10-29 15:22:06 UTC); every live session was read-only. This is not a full-data comparison. |
| cleanup | scratch database dropped |

### Deploy

| step | result |
|---|---|
| backup | `~/backups/pre-05f3a-20261030T185239Z.dump`, 580,387 bytes, sha256 `1200def245acff98c9ab405569b56dcb1050cfc6383721e0259f026e2941be4d` |
| deploy | `infra/deploy.sh origin/main` (`3aee643d859f`), exit 0 |
| migrations | 46, 0 unfinished, `20261031090000_catalog_mount_widening_bulk` applied once |
| rules | klima `WALL {WALL,FLOOR}`, dolap `FLOOR {FLOOR,WALL}`, vantilator `FLOOR {FLOOR,SURFACE}`, vazo-obje `SURFACE {SURFACE,FLOOR,WALL}` (all `updated_at` 2026-10-30 18:53:47.171) |
| products | 267 rows in `products`, counting soft-deleted rows; no pre-deploy total was captured. The live counts per category (`deleted_at IS NULL`) are unchanged: klima 2, dolap 3, vantilator 2, vazo-obje 3. The effect "8 products became mountable" is evidenced by the rehearsal only and was not re-measured on live. |
| HTTP | `https://renoda.app/` and `/api/health` return 302. The status code only was captured, not the redirect target; this is consistent with the Cloudflare Access gate. `keyif-prod-api-1` was reported Healthy. |

## Still open

Nothing. The section 7.0 anchors check on the frozen r4 (`selection-r4-bulk.json`, main 8323225) passed: 4,306 checked, 0 outside
(`CV2-05f3-gd1-validation.md` section 5).
