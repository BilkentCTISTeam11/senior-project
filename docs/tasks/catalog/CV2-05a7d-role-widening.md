# CV2-05a7d — Owner-approved category mount widening

Date: 2026-10-27. Scope: the six S blockers and the owner's decision in
`CV2-05a7d-validation.md`. No commit, stash, server, DB or storage operation in this task.

## Contract and files

- Change only `yatak-basligi` to mounts [wall,floor], default wall, and
  `ayakkabilik-portmanto` to [floor,wall], default floor in
  `packages/catalog-manifest/data/category-roles.json`. Added floor origins are bottom-centre for
  all three sources; added wall origins are back-centre for ABO, back-bottom for Renoda sources.
  Preserve roles/carriesItems and every unrelated row.
- `category-placement-v1.json` and `category-support-v1.json` under `apps/api/prisma/seed/` are
  historical migration snapshots, not live seed inputs. Keep their bytes, generators and SQL frozen,
  as CV2-07a/08a1 require. Current `seedPlacementRules` reads the live role table and createMany
  skipDuplicates, so new DB/absent rules get widened anchors but existing rules require new DML.
- Add `apps/api/prisma/seed/category-mount-widening-v1.json` (two full role rows) and pure generator
  `apps/api/prisma/scripts/genCategoryMountWidening.ts`, producing new migration
  `20261027200000_catalog_mount_widening/migration.sql`. Recheck timestamp before implementation.
  Target canonical leaves only; missing/non-leaf emits NOTICE. Insert missing rule using snapshot
  default/capability, or append only the newly approved missing anchor to existing allowedAnchors.
  Preserve existing defaultAnchor/defaultFixture/carriesItems/recess fields and extra anchors.
  Do not touch timestamps on a no-op repeat. No implicit admin-rule reset.
- Add generator/snapshot/SQL/seed regression tests under
  `apps/api/prisma/seed/category-mount-widening.test.ts`, and six-ID role-gate/origin tests in
  `packages/catalog-manifest/src/manifest.test.ts`. Historical generators must still regenerate
  byte-identical SQL. Existing web editor mount-switch regressions must pass.
- Check A09_REVIEWED_PINS/a09-inputs/runbook 6.5: frozen r2 citations and selection-r3/overrides
  stay unchanged. Current role table is a newly hashed runtime input, not A's historical pin.
  Clarify `categoryRolesMatchesA == false` in runbook/spec; rebuild bundle/staging checksum list
  for next S, never modify A input pack or claim new authoritative acceptance locally.

## Acceptance and boundaries

The six report IDs pass the actual gate's role check with their existing source mount, including
correct added origins on all sources. Both roles keep their original defaults. Pure tests verify
new migration regeneration, precise target/append semantics and unchanged historical snapshots.
Run pnpm build/typecheck/lint/test and record exact outcomes and changed-file SHA-256 values in a
Role widening section of CV2-05a7d-validation.md. SQL is prepared only, not applied: existing local
catalogue DBs need the new migration later; live requires manual backup and owner deployment go.

Out of scope: selection/r2 citations, asset admission/production, protected CV2-03 files/assets,
other panes, migration execution, server rerun, commit/stash/push/deploy. Independent architect before
implementation and code/API/web review after implementation; fix any findings within this scope.
