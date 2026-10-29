# CV2-08a1 implementation validation

Implementation: Codex. Base: `52a3c820cad11db26f7d10092bf88dff729d4971`,
`feature/catalog-v2`. Phase 1 on 2026-10-25; Phase 2 explicitly authorised on 2026-10-26 after root
reported independent Phase 1 Code/API-security approval and reviewed local migration execution.
Binding: `CV2-08a1-support-capability.md` and architect A1–A7. No commit by this implementer.

## Data definition (Phase 1)

- Prisma `CategoryPlacementRule.carriesItems` maps to `carries_items`, NOT NULL/default false.
- Strict optional Boolean role input preserves legacy omission; all 97 live roles explicitly flag
  the exact 19 approved object hosts true and the remaining 78 false.
- Separate `category-support-v1.json`, pure `genCategorySupport.ts` and generated
  `20261025190000_catalog_support_capability/migration.sql`. Exact marker separates ALTER and DML.
  Only object-role true rows are assigned; canonical missing/nonleaf categories raise NOTICE and
  skip. Existing conflicts update only capability/timestamp; missing rules insert frozen anchors
  with fixture NONE. No host list is used at runtime.
- Seed remains createMany/skipDuplicates; includes `role.carriesItems ?? false`. Mock-delegate
  regressions cover true/false/omitted, material/parent exclusion and preserving admin-disabled rows.
- Old placement v1 snapshot, SQL and generator are byte-identical; its regeneration test passed.

Phase 1 execution by this implementer: manifest build/typecheck/lint, 131 manifest tests and 13 pure
migration/seed tests passed. Logs: `/private/tmp/catalog-cv2-08a1/phase1-*.log`; handback:
`phase1-handback.md`. Initial tsx CLI sandbox failure was its IPC socket; the identical pure SQL
file generator succeeded with approved escalation. No migration or seed was executed here.

Root-owned real database evidence is recorded separately in `CV2-08a1-db-validation.md` and
`CV2-08a1-review-fixes.md`. The owner's Phase 2 continuation reports rollback probe success,
28 migrations/19 true hosts/93 existing rule fields preserved on both catalogue DBs and owned process
groups absent. Those are root's results, not a new DB check by this implementer.

## Metadata and admin behavior (Phase 2)

- `productPlacement` is the shared resolved capability: OBJECT, non-bundle and rule true. Missing,
  legacy, disabled, non-object and bundle cases resolve false; existing anchors/mountability remain
  unchanged. `AnchorRule`/`ProductDims` accept optional capability without new validation behavior.
- Shared category selection loads the field. Public cards/detail and editor batch roots/members
  receive it through the helper; explicit `toEditorProduct` rule input includes it. Tests assert
  both returned values and query selections (including nested editor members).
- Server design ProductDims uses the resolved helper, including bundle=false semantics; web
  EditorProduct is backward-compatible/optional and dimsOf maps omission to false. Web catalogue
  interfaces mirror the additive response metadata. No new filter, validation issue, height-map
  geometry, host highlighting or guest interaction was introduced.
- Admin overview returns the stored flag and keeps mismatch SQL/counts unchanged. RuleDto restores
  raw JSON input before validation under implicit conversion: literal booleans accepted; null,
  strings, numbers, arrays and objects rejected. Omitted upsert input is excluded from both branches;
  DB default/preserved result is audited inside the same transaction. Literal false is written.
  Existing ADMIN/catalog-area guards are unchanged.
- Admin checkbox has visible TR/EN capability wording and native label inside real AdminWrite.
  Checkbox/save/delete are disabled during either mutation. Draft is keyed to category and requests
  capture submitted values. Independent web finding W1 was fixed: successful delete clears only
  the submitted category's draft; other category drafts and failed-delete edits survive. Tests cover
  loaded true/false/new rule, full old payload fields, category switching, both pending states,
  read-only fieldsets and deletion success/failure/other-category completion.
- Prisma generated locally after migration authorisation. OpenAPI and api-client types regenerated:
  required Boolean on all three product response schemas, optional strict Boolean on RuleDto.
  Mobile changes only pass the additive field through cardFromDetail and add a false fixture field;
  no mobile UI feature.

## Executed Phase 2 checks

All final commands below exited 0. Log paths share `/private/tmp/catalog-cv2-08a1/`.
Only pure/mock tests ran; none of these tests connect to PostgreSQL or start services.

| Command | Result | Log |
| --- | --- | --- |
| `pnpm --filter @keyif/api prisma:generate` | Generated local Prisma client | `phase2-prisma-generate.log` |
| `pnpm --filter @keyif/scene-engine build` | Pass | `phase2-engine-build.log` |
| `pnpm --filter @keyif/api openapi:export` | API build + preview-mode OpenAPI export, no listening server | `phase2-openapi-export.log` |
| `pnpm --filter @keyif/api-client generate` | Pass | `phase2-client-generate.log` |
| `pnpm --filter @keyif/api-client build` | Pass | `phase2-client-build.log` |
| `pnpm --filter @keyif/api build` | Final API source build passes | `phase2-api-build.log` |
| `pnpm --filter @keyif/web build` | TypeScript + Vite pass | `phase2-web-build.log` |
| `pnpm --filter @keyif/scene-engine exec vitest run` | 18 files / 275 tests | `phase2-engine-tests.log` |
| `pnpm --filter @keyif/api exec vitest run src/admin/admin-placement-support.spec.ts src/catalog/placement.spec.ts src/rooms/designs-placement.spec.ts` | 3 files / 41 tests | `phase2-api-tests.log` |
| `pnpm --filter @keyif/web exec vitest run src/pages/admin/AdminPlacementPage.test.tsx src/editor/editor.support.test.ts src/editor/editor.store.test.ts src/editor/editor.mount.test.ts src/editor/three/MountSwitch.test.tsx` | 5 files / 119 tests | `phase2-web-tests.log` |
| `pnpm --filter @keyif/api-client exec vitest run` | 1 file / 13 tests | `phase2-client-tests.log` |
| `pnpm --filter @keyif/mobile exec jest src/__tests__/product3d.test.tsx src/__tests__/searchState.test.ts --runInBand` | 2 suites / 8 tests | `phase2-mobile-tests.log` |
| `pnpm --filter @keyif/api typecheck` | Pass | `phase2-api-typecheck.log` |
| `pnpm --filter @keyif/web typecheck` | Pass | `phase2-web-typecheck.log` |
| `pnpm --filter @keyif/mobile typecheck` | Pass after generated client build | `phase2-mobile-typecheck.log` |
| `pnpm --filter @keyif/api-client typecheck` | Pass | `phase2-client-typecheck.log` |
| `pnpm --filter @keyif/web exec tsc --noEmit --strict --skipLibCheck --module esnext --moduleResolution bundler --target ES2022 --lib ES2023,DOM e2e/admin-support.spec.ts` | Draft browser spec typechecks; NOT executed | `phase2-e2e-typecheck.log` |
| `pnpm exec eslint <all changed/new TS/TSX except generated schema.d.ts> --max-warnings 0` | Pass; exact file list in log | `phase2-lint.log` |
| `pnpm --filter @keyif/api-client exec openapi-typescript openapi.json -o /private/tmp/catalog-cv2-08a1/phase2-expected-schema.d.ts` then `cmp packages/api-client/src/schema.d.ts /private/tmp/catalog-cv2-08a1/phase2-expected-schema.d.ts` | Generated schema byte-identical | `phase2-openapi-parity.log` |
| `git diff --check` | Pass | `phase2-diffcheck.log` |

Implementation-stage UI mock initialization and type-import lint issues were corrected; mobile's
first typecheck ran before the generated client build completed and passed after that dependency
was built. Table records final successful checks, not those initial attempts.

## Implementation handback before browser acceptance (historical)

`apps/web/e2e/admin-support.spec.ts` is prepared, not executed. It creates only its own unique
`e2e-support-…` leaf and rule, starts from omitted/default false with custom WALL/SCONCE fields,
saves true then reloads, saves false then reloads, asserts actual request/response Boolean and old
fields, and captures successful true/false screenshots via testInfo.outputPath in both configured
mobile/desktop projects. Finally checks owned rule deletion and ensures category deletion is
attempted even if rule cleanup fails. Successful rule creation requires a 204 cleanup; partial
setup permits the supported 404 absent-rule result. No product/model/worker/storage fixture.
Normal Playwright config is inherited; root must review/enforce isolated runner before execution.
Empty owned categories are hard-deleted by the supported API; audit records remain by design.

No DB/browser test, migration apply, seed execution, service start/stop, worker, SSH, storage, paid
call, commit/push/PR/deploy was performed in Phase 2. No actual API runtime/browser/visual/mobile
phone/assistive-technology pass is claimed here. Independent final code/API-security/web acceptance
and reviewed isolated browser execution remain root-owned.

Preservation: `/private/tmp/catalog-cv2-08a1/phase2-preservation.log` verifies all five main-owned
asset/handoff inputs, historical placement v1 files and Phase 1 application/data files unchanged.
Migration SHA-256 remains `5c0208b0…`. Parent handoff/review/DB records are owned by root/reviewers;
this implementer did not edit them. New work is Codex-only and is not attributed to Claude.

## Root continuation and final acceptance (2026-10-26)

C1 delayed-refetch race is closed by the targeted delete hook: signal-aware placement GET,
cancel pre-delete requests, remove only the confirmed-deleted rule and await catalogue refresh.
Real QueryClient/page/hooks regressions cover late ignored-abort responses, disabled actions while
GET is pending, false recreation, other-category draft preservation and500/409 failure behavior.
Final fix tests11/11, typecheck/lint/diffcheck pass. Initial two test reference-identity failures
and the correction to full value equality remain documented in review-fix-handback.md/logs.
W2 uses the registered UI route and bounded screenshots. Independent Code and web source APPROVE;
API/security source and runner/fixture execution APPROVE. Root verified all37reviewed source hashes
unchanged after implementer idle (compositefa7c626609478feaace9b3a18cdf4b6c73688725ac08a7592078104bf7dc0f19).

Root full API unit run first reported274passes/1failure in the old exact seed row expectation;
only carriesItems:false was added to that expectation, with all exact assertions retained. Full
repeat25files/275tests passed (root-api-final-repeat.log; failure root-api-final.log retained).
Root full web run33files/282tests passed (root-web-final.log). No API or web behavior test was
relaxed to obtain these outcomes.

Actual reviewed isolated browser run:
`/private/tmp/catalog-cv2-08a1/browser-78de397b-7877-4da6-a8d4-6bc3b6c1847e`.
Playwright mobile+desktop **2/2 passed in9.3s**, exit0, no interrupt. The real API/DB roundtrip proves
default false, true save/reload, false save/reload, literal request/response flag and preservation
of custom WALL/SCONCE/allowed-anchor values. Both owned categories/rules are hard-deleted:
before.categories=[] and after.categories=[]. Audit and login/session records remain by design;
this is not a whole-DB rollback. No product/model/worker/storage fixture was used.

Before/after preflights verify28migrationchecksums, closed OBJECT admission, expected rules/admin,
zero runnable Redis6 jobs and zero blocked consumers. shutdownComplete=true and all3owned process
groups (API61397,web61409,Playwright61428) absent; test3101/5274listeners are free. M8 listener PIDs
25352/19755/19774 remain on3000/5173/8081. Five main asset inputs and historical placement files are
still byte-identical. Raw traces/auth/network evidence remain private temporary files, uncommitted.

Root and independent web reviewer directly viewed four true/false PNGs. Mobile label, control and
both actions are fully visible; desktop checkbox/label/state are clear. Desktop action lower edges
are partially covered by the existing fixed navigation in this capture; reviewer classified this
as screenshot framing with available scroll space, not a new control blocker. No blanket desktop
no-occlusion, native phone, assistive-technology or English-browser pass is claimed.

Final health check found the pre-existing API3100 watch/child no longer running (cause unproven);
web5273 returns200 and M8 listeners are unchanged. Root is restoring only the catalogue API using
the reviewed same-worktree development profile, not restarting shared daemons. Record its actual
health outcome below before delivery. No push/PR/deploy/R2/live write or paid endpoint was used.

Restoration completed after independent API/security execution-safety approval of private
restore-dev-api.cjs SHA8976bd061479307d50f600e913fc510fe9e8c68fcc203669ff372005e7a6f1e5.
Verified empty catalogue%82 shell launched the catalogue dev watch only; no existing/shared service
was killed. Read-only DB/schema/column and free3100 checks passed. Current API listener61816 and
web5273 both returnHTTP200. %82 now hosts that persistent development service; preserve it. Private
log is restored-dev-api.log. This restores the existing local service role; no live deployment.

08a1 is accepted for local commit. Surface host geometry/validation and guest interactions remain
08a2/08b; source capability metadata does not enable new guest placement by itself.
