# INTEG-NEXT review: `integrate/catalog-next` at b257fd8

Reviewer: independent code reviewer, 2026-10-29. Worktree `wt-next` (scratchpad), branch not modified.
Base compared: `origin/main` f63e42f (fetched, unchanged). Verdict at the end.

## Summary

The merge is clean in substance. Main's 03r surface model is intact, the old 03a/03c code is gone with no dangling references, and everything
the branch adds on top of main in `apps/api`, `apps/worker` and `packages` is additive -next work. The renamed `product_families`
migration is byte-identical to the original, sorts last, is DDL-only and passes the chain runner and the 59-case db-check. The three test edits do
not weaken a real guard. No secrets or personal data beyond what main has. Findings below are suggestions and operational notes; no blocker.

## What I ran (and the results)

| check | result |
|---|---|
| `git diff origin/main HEAD --name-status` | only `A` and `M`; **no deleted and no modified main file outside the list below**; `apps/web` and `packages/api-client` untouched |
| `git grep` for `product_surface_profiles`, `surfaceProfile`, `ProductSurfaceProfile`, `surface-products.service`, `surface-revision`, `surface-world`, `run-surface-admission`, `surface_draft_admission`, `product_kind_foundation`, `vitest.(product-kind\|surface-admission)` over apps, packages, tools, infra, .github | **no hits** |
| `pnpm typecheck` (all workspaces) | exit 0 |
| `pnpm lint` (`--max-warnings 0`) | exit 0 |
| unit tests (`vitest run` in every workspace except mobile, no e2e) | all pass: 13, 137, 622, 292 (+4 skipped), 940 (+1 skipped), 470, worker 377 + 25 (2 files need the worker env: with dummy S3/DB variables they pass) |
| `CHAIN_BASE_REF=origin/main node apps/api/test/run-migration-chain.cjs` (runner's own `chain_<hex>` scratch DBs, dropped by the runner) | S1 empty->head 43 migrations PASS; S3 35 cases PASS; S2 base f63e42ff2 42->43 PASS; S6 207 categories/rules identical PASS; S4 drift PASS; S5 42 base dirs untouched PASS; S2b SKIP (retired) |
| 05v-1 db-check, full chain on scratch DB `keyif_rev_next_fam` | 59 passed. Run through an unmodified copy of the db-check in the scratchpad (only the scratch-name regex and the import paths rewritten) because the original insists on a `cv2_05v1_<32 hex>` name, which the review brief did not allow. One `plan_definitions` row was inserted by hand (the check needs one; a bare chain has none). Database dropped, `pg_database` checked afterwards |
| `node --test tools/catalog-cv2/test_front_features.mjs` | 7 pass |
| 05f Python tests | **not run**: they need A's tools from another worktree (`KEYIF_A_TOOLS`), which I may not touch. Taken from the validation doc only |
| API e2e, `run-product-family.cjs`, `run-fixture-types.cjs`, `run-mount-narrowing.cjs`, mobile export | not run (they target the protected e2e DB or need services); taken from the validation doc only |

I did not touch `keyif_mobile*`, `keyif_editor`, `keyif_catalog*`, the reserved ports or other worktrees.

## 1. Old 03a/03c code and main's 03r model

- Files on main that differ from HEAD are exactly: `.prettierignore`, `apps/api/package.json`, `schema.prisma`, `category-mount-narrowing.test.ts`,
  worker `a09-cli(.test).ts`, `a09-io.ts`, `cli.ts`, `catalog-import.db-check.ts`, `run-catalog-import.cjs`, and in `packages/catalog-manifest`
  `a09-adapter/final/supplement`, `gate`, `index`, `schema`, `seed-import.test`. Every diff is an addition or an adaptation of -next catalogue work:
  - `schema.prisma`: only `FamilyAxis`, `ProductFamily`, `ProductFamilyMember`, and two relation fields (`VendorProfile.families`, `Product.familyMember`).
    Main's `ProductKind`, `ProductSurfaceSpec`, `ProductOpeningSpec` are untouched. Prisma drift (S4) is clean.
  - `package.json`: one added script, nothing removed (main's `test:migration-chain`, `proxy-meshes:*` stay).
- Migration directories: the old `20261023080000_product_kind_foundation` and `20261027213000_surface_draft_admission` are not present; main's
  `20261027213000_surface_integrity_on_specs` and its precheck SQL are. 42 base directories untouched (S5).
- Main's guards still fire on the merged schema (S3, 35 cases, including kind immutability, spec consistency at commit, commercial shape).
- **Verdict: the old code is fully gone and 03r survives intact.**

## 2. `20261029110000_product_families`

- **Order:** last of 43; sorts after `20261029100000_capture_rules_align_v2`. S1/S2/S5 pass, so it is append-only against main. Good call; at the old
  timestamp it would have sorted before three migrations already on live.
- **Content:** byte-identical to `20261028120000_product_families` on 7b9bc8d (`diff` empty). Only the directory name moved. Code references use the new name;
  `git grep 20261028120000` finds it only in history docs under `docs/`.
- **DDL only, additive:** one enum, two tables, indexes, FKs, CHECKs, three functions, five triggers. No `INSERT/UPDATE/DELETE`, no existing column or row touched.
  On live (42 migrations, 267 seed products) the trigger bodies never run until a row changes, and the new tables are empty, so apply time is bounded by the
  brief lock for `ADD FOREIGN KEY` (SHARE ROW EXCLUSIVE on `products`, `vendor_profiles`) and `CREATE TRIGGER` on `products`.
- **Interaction with main's kinds and surface specs:**
  - The object-only trigger rejects `kind <> 'OBJECT'` at commit (constraint `product_family_members_object_only`), and `products_kind_immutable_trg`
    from main keeps a member from ever becoming SURFACE by UPDATE. Both are tested.
  - The adapted test builds a SURFACE product that is **valid under main's model** (1 x 1 x 0.01, TRY, no stock, a real `product_surface_specs` row), so the
    rejection can only come from the family trigger. That is a stronger test than the old one, which used the dropped profile table.
  - A SURFACE product cannot reach `product_family_members` by any route I could find: insert (deferred trigger), kind update (main's trigger), bundle flag
    (`products_surface_not_bundle` plus the family not-bundle trigger).
- **Names do not collide** with main's functions and triggers (S1 passes; `products_vendor_immutable*` vs main's `products_kind_immutable*`).

### Findings

🟡 **1. `products_vendor_immutable_trg` applies to every product, not only family members.**
It refuses any `UPDATE products SET vendor_id = <different>`; the same value is allowed. I found no application path that changes `vendor_id`
(`grep` over api, worker and tools; the seed's `product.upsert` rewrites the same vendor). It is also stated in the migration comment ("also on standalone
products"), so it looks deliberate. It is still a behaviour change for the whole catalogue, bigger than the "families" label suggests: a future admin
"move product to another vendor" feature, or a seed re-run where a slug's `vendorSlug` changed, will fail with 23514. Worth one sentence in the 05v spec and a
confirmation from the owner. Not a blocker.

🟡 **2. Add `SET LOCAL lock_timeout` (and perhaps `statement_timeout`) to the migration?** Main's 03r migration sets `lock_timeout = '10s'`; this one has none. With an
idle importer it is irrelevant, but `ADD FOREIGN KEY ... products` and `CREATE TRIGGER ... ON products` queue behind any long transaction on `products` and then
block every later reader and writer of that table behind them. If the owner wants the migration to stay byte-identical to the one reviewed in 05v-1, record it as
a conscious omission in the runbook (deploy with the importer and admin traffic idle) instead.

🟡 **3. Local databases that carry the old migration name.** `CV2-05v-1-validation.md` (line ~107) says `20261028120000_product_families` was applied to
`keyif_catalog_e2e`; `keyif_catalog` also carries the dropped 03a/03c migrations (the validation says so). On those databases `prisma migrate deploy` will
report the old name as missing locally and then try to create tables that already exist. `run-product-family.cjs --reset-e2e-migration` only knows the new
name, so it cannot repair this. The validation's "No shared database carries it" is true for live and CI, not for the owner's two dev databases. Add to the
validation or runbook: for `keyif_catalog_e2e`, drop the family objects and delete the `20261028120000_product_families` row (the reset SQL with the old
name), or rebuild the database; for `keyif_catalog`, rebuild.

💭 **4.** The migration header says "the exact reverse order is asserted by the db-check"; fine, but the operator reset SQL in `run-product-family.cjs` hard-codes the
new migration name, and nothing tests that the two stay in sync. The runner reads the name from a constant at the top, so a typo would show up on the first run.

## 3. Test edits: do they weaken a real guard?

1. **`category-mount-narrowing.test.ts`, assertion removed** (`'20261028150000_catalog_mount_narrowing' > '20261028120000_product_families'`):
   no. It compared two directory names as strings, one of which no longer exists. The migration has no data dependency on families
   (`grep famil` in the narrowing, fixture-types and capture-rules migrations: none). The remaining `toContain` assertion keeps the file-exists guard, and ordering
   against main is covered by the chain runner (S1, S2, S5). The comment above the `expect` ("after the latest migration that existed when this one was written")
   is now loosely worded but harmless.
2. **`product-family.db-check.ts`, SURFACE case uses `product_surface_specs`:** no, it is stronger (see section 2). All 59 cases pass; the SURFACE case still names
   `product_family_members_object_only` as the required constraint, and I confirmed the other kind-immutable case still names main's `products_kind_immutable`.
3. **`test_front_features.mjs`, runtime pin now pins the fresh build:**
   - The production check in `front-features.mjs` is untouched (`git diff` shows only the test file changed): it still compares receipt, module hash and export
     list with the `PIN` constant and still throws `RUNTIME_PIN_MISMATCH` / `RUNTIME_EXPORTS_MISMATCH`.
   - The test still proves a wrong receipt is refused under the default `PIN` and under a pin that matches the build, and the injected pin goes through the
     same `options.pin` hook that `run()` already had. What it no longer does is assert that the **current repo build equals the production image build**; that
     could only ever hold for a build identical to the image's, so it was an environment coupling, not a guard (it broke as soon as M7 changed `glb.ts`).
   - Residual gap, not new: there is no positive test where hash matches but the export list differs (`RUNTIME_EXPORTS_MISMATCH` is not directly asserted).
     A one-line test would close it.
   - Operational note (already in validation section 8, repeating because it is easy to miss): the `PIN` is the hardened inspection image
     `sha256:84202a62...`, not the live deploy image. If a new inspector bundle is built from the merged commit, `PIN` and the 05f policy digests must be re-pinned
     in the same step, or the real run fails closed on the ai-server. That is correct fail-closed behaviour; just plan it.
4. Related adaptations I checked in passing: `run-catalog-import.cjs` (accepts later migrations, still verifies checksum of 05b-2 when applied, and still refuses
   when 05b-2 is missing) and `catalog-import.db-check.ts` (now expects `unexpected_target` because the real metadata is embedded; the code path exists in
   `cli.ts`/`target.ts`). Neither weakens a check. `seed-import.test.ts` raises the dist size bound from 160 kB to 170 kB with a stated reason; the bound still
   exists and still protects against embedded data.

## 4. Runbook change (`CV2-05h-ops-runbook.md`)

- Removing `umask 077` from the shared shell is right: a shell-wide restrictive umask makes `git checkout`/`deploy.sh` write tracked files as 600, which the
  importer's uid cannot read.
- Protection of private data is kept: every file the runbook writes (`$BK` dumps, live facts, plan keys, precheck SQL, evidence, `$SCRATCH_DIR`) lands in
  `$BK` (`chmod 700` right after `mkdir`) or `$SCRATCH_DIR` (`chmod 700`). I grepped the redirects and `tee` targets; none writes outside those two directories.
  The note tells the operator how to handle an additional private file ( `( umask 077; ... )` or `chmod 600` ).
- 💭 5. Dumps now have mode 644 inside a 700 directory. That is adequate as long as `$HOME` is not shared; if you want belt and braces, add
  `chmod 600 "$DUMP"` after the dump step. Also, `mkdir -p "$BK"; chmod 700 "$BK"` is a two-step with a tiny window on first creation; irrelevant here.

## 5. Secrets, personal data, uncommitted files

- `docs/tasks/catalog/CV2-03-assets-handoff.md` and `docs/tasks/catalog/assets/` are **not** in the tree or in any commit ahead of main
  (`git ls-tree`, `git log origin/main..HEAD --name-only`). No binary media, `.env`, key or archive files in the diff.
- Scanned the whole `origin/main..HEAD` diff for key patterns (AWS, PEM, `sk_`, `ghp_`, `fal_`, JWT, password literals): none. IPs: `127.0.0.1` only.
- Email: `ulascete12@hotmail.com` once, in a spec doc; it is already on main (`INTEG-M7-review.md`, `OPS-01-*`). No other addresses.
- 💭 6. Docs contain local absolute paths (`/Users/ulasctmac/...`) and the strings `renoda-veri` / `~/renoda-veri`. The latter appear only as **forbidden** paths
  in the tools' safety checks and in "nothing under it was read" statements; they are not data. Paths are harmless, but you may prefer repo-relative
  paths in the committed validation docs.
- The golden fixtures `bulk-golden-v1/` are synthetic (ids like `B0000000A1`, "synthetic bulk table a", report says synthetic).
- No ai-server data, hostnames or training-video material is present.

## 6. Other observations

- 💭 7. `pnpm format:check` is not part of CI (no workflow references prettier), but 12 added/modified files would fail it (for example
  `run-catalog-import.cjs`, `test_front_features.mjs`, three JSON policy files). Lint is clean, so this is cosmetic.
- Praise: the 05v-1 migration is well documented, deterministic about lock behaviour (FOR SHARE to avoid the write-skew), and ships with a 59-case
  scratch-DB check and an operator reset script that refuses to destroy family data. The merge resolution rule ("main is authoritative, keep -next additive")
  was applied consistently, and the validation document is accurate on everything I could re-run.

## Verdict

No blocker. Findings 1 to 3 are worth a line each in the 05v spec/validation before the next step (vendor-immutability scope, `lock_timeout` decision, dev-database
cleanup instructions); none requires changing code on this branch.

**APPROVE**
