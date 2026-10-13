# M8-20 — Review fixes

One read-only Code Reviewer pass found no MUST-FIX defects. Apply all items; the M8-20 rules still apply (isolated
e2e only through `/tmp/keyif-m8-20-e2e.cjs`, never `keyif_mobile`, no seed, `/tmp/keyif-m8-20-*`, no servers, do not
edit `M8-qa-status.md`, no commit). The migration has not been applied to any shared environment yet (only to
`keyif_mobile_e2e`), so its SQL may still change.

## Migration (`20261013150000_capture_categories/migration.sql`)
1. **Never turn a leaf that holds products into a parent.** Every child `INSERT … SELECT … FROM categories p` also
   requires `NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = p.id)`. On the dev DB nothing changes (every
   parent that gains children is already a parent).
2. **Rules only for categories without products.** Every placement-rule insert also requires
   `NOT EXISTS (SELECT 1 FROM products x WHERE x.category_id = c.id)`, so an admin-made same-slug category that already
   holds products keeps its moderation result.
3. `keyif_mobile_e2e` already recorded the old checksum. In the wrapper, before `migrate deploy`, delete only this
   migration's row from `_prisma_migrations` **in `keyif_mobile_e2e`** (guarded, `migration_name =
   '20261013150000_capture_categories'`), so the edited SQL is re-applied there; the SQL is idempotent. Show the
   wrapper change before running it.

## Tests
4. e2e: a leaf parent with a product gets no children and no rule (create a temporary leaf with the same slug as a
   mapped parent inside a rolled-back transaction, or an equivalent setup); a same-slug category with products gets no
   rule.
5. Parity test (`capture-categories.spec.ts`): also compare the UPDATE `VALUES` list with the spec/seed EN names;
   assert root inserts with `VALUES (gen_random_uuid()::text, NULL,`.
6. scene-schema: one deprecated key resolves through `replacedBy` to a slug.
7. The `TRUNCATE categories CASCADE` test runs only when `current_database()` is `keyif_mobile_e2e`; otherwise it
   is skipped with a clear message (CI's `keyif` DB is disposable, but keep the lock footprint off any developer DB).

## Verification doc
8. Note that the EN-name fill also fills a NULL that an admin cleared (accepted, spec §3).
9. Note that the e2e suite needs a seeded e2e DB (`docs/ops/mobile.md` ≈ 96–98); this run reused one that was seeded
   earlier.
10. Add a "## Review fixes" section with the reruns: scene-schema test, API unit, API lint/typecheck, the whole
    isolated e2e, `api-client check`.
