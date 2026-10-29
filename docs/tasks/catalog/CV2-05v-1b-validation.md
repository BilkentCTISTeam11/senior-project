# CV2-05v-1b validation: material axis values

Date 2026-10-29. Branch `feature/cv2-05v-5` (from `origin/main` 3306836). Spec: `CV2-05v-2-6-wave2-spec.md` rev 3, section 3.0.

## What changed

- `apps/api/prisma/migrations/20261030100000_family_axis_material/migration.sql` (forward only; sorts after `20261029110000_product_families` and after
  `20261030090000_catalog_family_provenance` of the unmerged 05v-6a branch): `SET LOCAL lock_timeout = '10s'`, four `ALTER TYPE "FamilyAxis" ADD VALUE IF NOT EXISTS`
  (`MATERIAL`, `COLOUR_MATERIAL`, `MATERIAL_SIZE`, `COLOUR_MATERIAL_SIZE`), and the colour CHECK replaced by one that compares `axis::text` (an enum value added in the
  same transaction cannot be used). No row is read or written.
- `apps/api/prisma/schema.prisma`: enum `FamilyAxis` has the eight values.
- `apps/api/src/catalog/product-families.ts`: `FAMILY_AXES` (8), `familyAxisFlags`, `familyAxisFromFlags`, `familyAxisAllowsColour` via the flags, the picker allow-list
  (`FAMILY_PICKER_AXES`, `isPickerMember`; it did not exist before, so this is where it is created: an explicit eight-value list, never `!== 'MOUNT'`),
  `familyUnionAxis`, `familyAxisHeading`, `isOrdinalLabel`.
- `apps/api/test/product-family.db-check.ts`, `apps/api/test/run-product-family.cjs`: extended expectations (below).

## Commands and results

All against scratch resources only (`keyif_v5`, `keyif_v5_e2e`, runner scratch databases, Redis DB 6, bucket `keyif-v5`); no `keyif_catalog*` / `keyif_mobile*` / `keyif_editor`
database was opened.

| check | command | result |
|---|---|---|
| prisma | `pnpm --filter @keyif/api exec prisma validate` | schema valid |
| apply | `pnpm db:deploy` on a fresh `keyif_v5` | all 44 migrations applied; enum labels in order `COLOUR SIZE COLOUR_SIZE OTHER MATERIAL COLOUR_MATERIAL MATERIAL_SIZE COLOUR_MATERIAL_SIZE`; CHECK text is `(axis)::text = ANY (ARRAY['COLOUR','COLOUR_SIZE','COLOUR_MATERIAL','COLOUR_MATERIAL_SIZE'])` |
| unit | `pnpm --filter @keyif/api exec vitest run src/catalog/product-families.spec.ts` | 18 passed (flag round trip for all eight values, allow-list incl. `MOUNT`/garbage, union, heading, ordinal label) |
| reviewed runner | `test/run-product-family.cjs` with its database names pointed at `keyif_v5_e2e` / `keyif_v5_s_<hex>` (the committed runner is hard-wired to the catalogue e2e database, which this task may not touch; the substitution was a temporary local patch and was reverted; stand-in e2e = `origin/main` migrations + `pnpm seed`) | scratch db-check 71 passed; stand-in e2e db-check 70 passed, 1 skipped; `scratchDropped: true` |
| 1b on a populated table | runner phase 2 | 2 families / 3 members written before, byte-identical after (`populatedRowsEqual: true`); all other tables' fingerprints equal; schema delta is exactly the four enum labels and the replaced `product_family_members_colour_axis` CHECK |
| 1b operator reset | runner phase 2 | refused with `material axis rows exist` while a `MATERIAL` row exists (state unchanged); after removing the row it restores the 05v-1 CHECK, the four labels stay, history row removed; re-apply snapshot equals the first apply |
| 05v-1 reset after 1b | runner phase 2 | still refuses with family data, and with none restores the exact pre-migration snapshot and fingerprints; re-apply of both equals the first final snapshot |
| e2e path | runner phase 3 on the stand-in at the `origin/main` migration set | `migrate deploy` applied only 1b (exit 0); existing tables unchanged; history clean |
| chain | `CHAIN_BASE_REF=origin/main pnpm --filter @keyif/api test:migration-chain` | S1 (44 migrations), S3, S2 (43 -> 44, fixtures unchanged), S6, S4 drift, S5 immutability PASS; S2b retired (skip) |

db-check additions: the eight enum labels in order; the CHECK compares as text and lists exactly the four colour-bearing axes; every axis value is accepted and a swatch colour
is accepted only on `COLOUR`, `COLOUR_SIZE`, `COLOUR_MATERIAL`, `COLOUR_MATERIAL_SIZE` (refused with `product_family_members_colour_axis` on `SIZE`, `OTHER`, `MATERIAL`,
`MATERIAL_SIZE`); UPDATE paths between colour-bearing axes; the 1b history row (e2e only).

Whole-repo lint, typecheck, unit, build and API e2e results are in `CV2-05v-5-validation.md` (same branch, run once for both parts).
