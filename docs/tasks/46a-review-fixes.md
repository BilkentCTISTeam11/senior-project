# 46a — review fixes

Apply all of these, then re-verify and append a "Review fixes" section to the 46a report. Do not commit.

## Must fix

1. **Seed scope — revert the broad idempotence rewrite.** My brief's "running it twice must not change anything" meant
   *no duplicates, same end state* — not byte-identical rows. Restore the original behaviour of `seed.ts` and
   `seed/catalog.ts` for every pre-existing entity (plans, admin, vendors incl. **re-hashing passwords every run**,
   store locations, products, variants, images, assets, room templates and their openings, bundles) and delete
   `seed/unchanged.ts`. Keep only the additions needed for surfaces/openings (new categories, calling `seedSurfaces`,
   opening specs for the seeded doors/windows).
2. **`seed/surfaces.ts` must really upsert.** `update` sets the same fields as `create` (price, spec, vendor, category,
   status ACTIVE, `deletedAt: null`), same for the opening-spec upsert. Slugs must be stable and not depend on array
   position (no `-${i+1}`): derive them from a fixed `key` per demo entry.
3. **Separate storage keys.** A product image and a surface map must never share an object key (deleting the photo
   would delete the texture of an ACTIVE product). Seeded maps go under `products/<productId>/surface/<slot>.<ext>`
   like vendor uploads; the product image gets its own key.
4. **Seed must not touch vendor-created products.** Re-categorising and attaching opening specs only applies to
   seed-owned slugs from `seed/catalog.json`.
5. **No carve-outs for non-leaf categories.** Instead of moving the wallpaper panel to the `yapi-elemanlari` root,
   add a leaf `duvar-paneli` ("Duvar paneli") under it and move the panel there. Remove the carve-outs in
   `validateCatalog` and `assertLeafCategory`.
6. **Stale surface products must not block saving.** On `PUT /designs/:id`, apply the 422 `SURFACE_PRODUCT_INVALID`
   check only to material refs that are **new or changed** compared with the currently stored scene. A ref that was
   already saved and has since become inactive/deleted is accepted and shows up in the cost's `unpriced`. Ignore
   `walls[]` entries whose `wallIndex` is outside the room polygon (no check, no cost line). Add e2e cases for both.
7. **Float noise in rounding.** `cost.ts`: subtract `1e-9` before `Math.ceil` for both M2 and LITRE quantities. Unit
   test: 1.1 m wall × 3 m height → 3.30 m².
8. **Unknown variant.** A `variantId` that is not one of the product's variants prices at the base price with
   `variantName: null` and groups with the no-variant line. Unit test.
9. **Old texture objects.** When a map is replaced or deleted, delete the previous object from storage (only keys
   under `products/<id>/surface/`).
10. **No-op guard.** Remove the ineffective SURFACE check in the GET handler of `vendor-assets.controller.ts` (keep the
    ones that actually block uploads).
11. **Minimal diffs in pre-existing files.** Revert every formatting-only hunk (prettier re-wrapping) in all
    pre-existing files you changed — especially `vendor-products.controller.ts`, `products.service.ts`,
    `designs.service.ts`, `messaging.service.ts`, the DTO files, `VendorProductEditPage.tsx`, `products.api.ts`,
    `seed.ts`, `seed/catalog.ts`. These files will conflict with `main`; only functional lines may change. Do not run
    prettier on whole existing files. Where the controller's new logic is large (texture upload/delete, surface/opening
    update rules), move it into `catalog/surface-spec.ts` or a new `catalog/vendor-surface-textures.controller.ts` so
    `vendor-products.controller.ts` only gains a few call sites.
12. **Migration file.** Remove the now-empty `-- DropIndex` header lines from the migration SQL (comment-only change).
13. **Report wording.** In the report, the psql index check was done by the reviewer (Claude), not "relayed by the
    user", and the redundant check was skipped at the reviewer's request. Fix those two sentences.

## Leave as is

- ACTIVE LITRE → M2 switch requiring deactivation first (mention it in the manual test steps).
- Inquiry snapshot vendor subtotals including surface totals.

## Verify

Same as the 46a brief: builds, `pnpm lint && pnpm typecheck && pnpm test`, `pnpm --filter @keyif/api test:e2e > /tmp/46a-e2e.log 2>&1`
(start this worktree's worker first, stop it after), `pnpm seed` twice (second run must not create duplicates —
compare product/category counts, not timestamps), smoke on :3001 with the fixed command. Report `git diff --stat` for
the pre-existing files before and after.
