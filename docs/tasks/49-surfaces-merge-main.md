# 49 — Bring feature/catalog-surfaces up to date with main

Status: done
Branch: `feature/catalog-surfaces` (worktree `~/Desktop/Senior Project-worktrees/catalog-surfaces`)
ClickUp: z8tj1hg5rz (Katalog + editör: yüzey malzemeleri ve kapı/pencere ürün olarak)

## Goal

`feature/editor` is now on main (PR #19). Merge `origin/main` into this branch before the
remaining work (46c and the linked editor tasks) is built on top. No new features.

## Steps

1. Work only inside this worktree. `git fetch origin && git merge --no-commit --no-ff origin/main`.
2. Resolve the conflicts. Expected ones:
   - `apps/api/src/catalog/vendor-products.controller.ts`, `apps/api/src/messaging/messaging.service.ts`,
     `apps/web/src/pages/vendor/VendorProductEditPage.tsx`: keep main's admin/moderation
     changes **and** this branch's surface/opening product fields (46a).
   - `apps/web/src/editor/EditorPage.tsx`: main's editor (PR #19: interior walls, columns,
     openings, lighting, floor/ceiling thickness) is the base. Re-apply this branch's
     surface-product wiring (46b) on top of it. Check `RoomShell.tsx` and `surfaceTextures.ts`
     too even if they auto-merged: 46b's product textures must still reach floor, walls and
     ceiling, and main's new floor/ceiling slabs must not lose their material.
   - `apps/web/src/i18n/locales/{en,tr}.json`: union of keys, valid JSON, same key set in both.
   - `packages/api-client/openapi.json` and `src/schema.d.ts`: do not hand-merge. Take main's
     version, then regenerate with `pnpm --filter @keyif/api openapi:export` and the
     api-client `generate` script.
   - `CategoryPlacementRule` and `CATEGORY_NAME_EN` exist only on main. 46a deferred the
     parts that need them: wire the new surface/door/window categories into them now
     (SURFACE_* anchors or whatever 46a's report proposed) and the seed.
3. Migrations: this branch adds `20261011173430_surface_and_opening_products`. Run
   `pnpm db:deploy` against this worktree's own DB (`keyif_surfaces`). If the placement-rule
   wiring needs a schema change, add one new migration and explain it in the report.
   `prisma migrate diff --from-migrations … --to-schema …` must be empty at the end.
4. Do **not** commit and do **not** push. Leave the merge staged for review.

## Checks (all must pass, report output)

- `pnpm lint && pnpm typecheck && pnpm test`
- `pnpm build`
- API smoke on `API_PORT=3001`: list surface products and door/window products from the
  catalog, fetch one vendor product with surface spec fields.
- Playwright (`--workers=1`): editor and surface specs. Known baseline failures:
  editor.spec:60, walkthrough:80/:131. The sharing worktree may also be running e2e, so do
  not start the web dev server on 5173 while another one is up. Check first, and if it's
  taken, skip e2e and say so.

## Don't

- Touch other worktrees, other databases, or the main checkout.
- Kill processes you didn't start.
- Start 46c or any new feature work.

## Report

Write `docs/tasks/49-surfaces-merge-main.report.md`: how each conflict was resolved
(especially EditorPage/RoomShell), the placement-rule wiring, command outputs (trimmed),
manual test steps, open points. Then print `REPORT READY: 49`.
