# CV3-09f — API and security review (storage leaf, admin write path, seed)

Reviewer: Claude Opus 5.5 (advisor for the Sonnet implementer). Date: 2026-11-22.
Branch: `feature/cv3-09f` (8fd1f016 … 4f6d2811) on `feature/cv3-09d`; the first commit merges `feature/cv3-09e`.
Status: **APPROVE**. No BLOCKER or MAJOR finding; no fix commit was needed.

## Scope

Migration `20261123120000_cv3_storage_module_leaf`, `config-lines.service.ts` (createTemplate, palette, `assertModuleTypeFitsLine`,
`storageEnabled`), the reserved-category callers (vendor create, vendor CSV import, worker importer, admin category and placement
routes, revision slot categories), `@keyif/scene-schema` helpers (`CONFIG_MODULE_CATEGORY_SLUGS`, `isConfigModuleCategorySlug`,
`lineKindOfModuleType`), the seed CLI (`--line renoda-dolap`) and the storage line data, the 09d+09e merge (`storage/shell.ts`).

## Findings

### Migration (old vs new SQL read side by side)

- `config_module_category_guard`: the only changes are `reserved` becoming an array (`= ANY`) and the "another row takes the slug"
  test written as `OLD.slug IS DISTINCT FROM NEW.slug` instead of `OLD.slug IS DISTINCT FROM reserved`. In that branch OLD.slug is
  never reserved (reserved OLD rows take the UPDATE branch) and NEW.slug is reserved, so both forms are equal. Kitchen behaviour is
  identical; only the exception message text changed (constraint name and SQLSTATE unchanged; the API maps by constraint, not text).
- `config_template_consistency`: for a KITCHEN line `expected_leaf = 'mutfak-modulu'`, so the shape, vendor-match and category checks
  run in the same order with the same constraint names as 20261030120000. The exclusive-leaf rule now covers both leaves. An unknown
  line kind maps to NULL and is refused (`config_template_category`), fail-closed.
- Leaf creation precedes the function replacement; the preflight is read-only and fail-closed; triggers are not recreated.
- Ordering: sorts after the newest migration on `origin/main` (20261121120000_area_types) and after 20261122120000.
- INVERSE note is honest (forward-only leaf; re-run the 20261030 functions after removing storage templates).
- Chain: `s3StorageLeaf` adds 25 meaningful cases (both directions of the leaf rule, exclusivity on both leaves, every guard path of
  the new leaf, the kitchen leaf still fixed); S2 delta accounts for +1 category/+1 rule. Existing kitchen cases now run against the
  new functions and still pass.

### Authorization and gating

- `AdminConfigLinesController` is `@Roles(Role.ADMIN)` at class level; template create and revise routes are unchanged in authz. A
  vendor has no route that writes a template or files a product under `dolap-modulu`.
- **seedKey flag bypass is not reachable from HTTP.** The controller calls `createTemplate(id, dto, admin)` with no options object;
  `seedKey` is not a DTO field (the global ValidationPipe whitelists anyway). Only the seed CLI passes it. Not a BLOCKER.
- Flag gate: storage module types on HTTP create need `CUSTOM_STORAGE_ENABLED` and `CUSTOM_FURNITURE_ENABLED` (409
  `FEATURE_DISABLED`); the public palette of a STORAGE line 404s with the flag off. Verified by e2e.
- Reserved callers: vendor create (`CATEGORY_RESERVED`), CSV import category list (`notIn` both slugs), worker
  `assertImportableCategory`, admin category/placement routes (`isReservedCategorySlug`), revision slot categories
  (`category-reserved`) all use the shared helper, and the deferred DB trigger refuses any ordinary product in either leaf. No
  remaining caller compares against the single kitchen slug.
- `CONFIG_MODULE_TYPE_LINE_MISMATCH` (400) is raised before any write and its details hold only the module type and line kind.

### Input validation

- v2 payloads and interiors are zod-strict with caps (32 kB payload, 1536 B interior, bay/zone counts, mm ranges); option keys refuse
  `__proto__`/`constructor`/`prototype` on the raw input. Seed data goes through the same schema per payload version, and the seed
  refuses a template whose module type does not belong to the line kind.
- Error responses carry codes and short messages only (no SQL, ids of other tenants or stack traces).

## Minor / notes (no fix required)

- m1: `config_lines.kind` has no immutability trigger. The API offers no way to change it (not in `UpdateConfigLineDto`), and a raw
  change would not re-run the template consistency check. Suggest a `config_lines_kind_immutable` trigger in a later migration.
- m2: with the flag off, an admin can still append revisions to an existing (seeded) storage template, and the flag-independent
  `GET config-templates/revisions` serves a pinned revision of a non-DRAFT line by exact `productId:rev`. Both are by design (stored
  designs keep rendering) and expose nothing beyond template geometry; the seed leaves the line DRAFT unless `--activate`.
- m3: `carcass.walnut` is a flat colour while `front.walnut` has wood grain; visual only.
- The one changed kitchen data assertion (`carcass.test.ts`) moved from equality to "kitchen keys are the leading entries"; kitchen keys
  and their order are unchanged, so this is still a real check.

## Evidence

- Goldens and `kitchen-digest.txt` identical to `feature/cv3-09e`; vs 09d only the two 09e fill goldens are added.
- `CHAIN_BASE_REF=origin/main pnpm --filter @keyif/api test:migration-chain`: all scenarios PASS (S2b retired SKIP).
- lint, typecheck clean; scene-schema 518, scene-engine 8150, web 6574 (+3 skipped), api unit 3969 tests pass; api-client check
  regenerates with no diff.
- e2e on scratch DB `keyif_cv3_e2e`: `config-lines-storage.e2e.ts` + `config-templates.e2e.ts`, 20 tests pass.
