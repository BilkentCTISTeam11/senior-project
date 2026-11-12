# M9 → main merge: migration renames

M9's seven migrations are moved after main's latest migration, keeping their relative order. main's latest migration (after PR
#121, P3+LV, merge commit `77890cf3`) is `20261111120000_search_prefix`; every M9 migration now sorts after it. The SQL is
unchanged (same checksum), only the directory name changes.

| Original M9 name | Interim name (M9 + main `355f69a7`, demo builds) | Final name (PR) |
| --- | --- | --- |
| `20261030120000_user_features` | `20261111100000_user_features` | `20261112130000_user_features` |
| `20261030130000_detector_models` | `20261111101000_detector_models` | `20261112131000_detector_models` |
| `20261108120000_room_object_crops` | `20261111102000_room_object_crops` | `20261112132000_room_object_crops` |
| `20261108210000_room_object_crops_kind` | `20261111103000_room_object_crops_kind` | `20261112133000_room_object_crops_kind` |
| `20261110120000_account_deletion_consent_evidence` | `20261111104000_account_deletion_consent_evidence` | `20261112134000_account_deletion_consent_evidence` |
| `20261110180000_detector_consent_types` | `20261111105000_detector_consent_types` | `20261112135000_detector_consent_types` |
| `20261110200000_detector_models_compute_units` | `20261111106000_detector_models_compute_units` | `20261112136000_detector_models_compute_units` |

The interim names sorted before main's `20261111120000_search_prefix`; Prisma applies migrations in name order, so they were
renamed again for the PR.

## Dev databases that already applied an older name

`keyif_m9` and `keyif_m9_catalog` (original names) and any database built from a demo/merge branch (interim names), as well as
any M9 e2e DB that is reused instead of recreated, hold `_prisma_migrations` rows under an older name. After switching such a DB
to the PR tree, and only with the owner's go, rename the rows so `prisma migrate deploy` does not try to apply the same SQL twice
(the checksum is unchanged, so no other column needs editing). Back up first. The statements below cover both older names; the
ones that match nothing are no-ops.

```sql
BEGIN;
UPDATE _prisma_migrations SET migration_name = '20261112130000_user_features' WHERE migration_name IN ('20261030120000_user_features', '20261111100000_user_features');
UPDATE _prisma_migrations SET migration_name = '20261112131000_detector_models' WHERE migration_name IN ('20261030130000_detector_models', '20261111101000_detector_models');
UPDATE _prisma_migrations SET migration_name = '20261112132000_room_object_crops' WHERE migration_name IN ('20261108120000_room_object_crops', '20261111102000_room_object_crops');
UPDATE _prisma_migrations SET migration_name = '20261112133000_room_object_crops_kind' WHERE migration_name IN ('20261108210000_room_object_crops_kind', '20261111103000_room_object_crops_kind');
UPDATE _prisma_migrations SET migration_name = '20261112134000_account_deletion_consent_evidence' WHERE migration_name IN ('20261110120000_account_deletion_consent_evidence', '20261111104000_account_deletion_consent_evidence');
UPDATE _prisma_migrations SET migration_name = '20261112135000_detector_consent_types' WHERE migration_name IN ('20261110180000_detector_consent_types', '20261111105000_detector_consent_types');
UPDATE _prisma_migrations SET migration_name = '20261112136000_detector_models_compute_units' WHERE migration_name IN ('20261110200000_detector_models_compute_units', '20261111106000_detector_models_compute_units');
COMMIT;
```

Then `prisma migrate deploy` applies only main's migrations the DB lacks. The live DB never saw any of the older names (M9 was
never deployed), so it needs nothing.

> 2026-11-12: main gained `20261112120000_catalog_soft_host_v2`, so the final names moved from `20261111130000…136000` to `20261112130000…136000` (rename the `_prisma_migrations` rows once more where a DB already holds the 20261111 names).
