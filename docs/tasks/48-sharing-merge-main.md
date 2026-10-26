# 48 — Bring feature/sharing up to date with main

Status: done
Branch: `feature/sharing` (worktree `~/Desktop/Senior Project-worktrees/sharing`)
ClickUp: z8tj1hg5ry (Oda ve tasarım paylaşımı)

## Goal

`feature/editor` was merged to main (PR #19), so the hold on this branch is lifted.
Merge `origin/main` into `feature/sharing` so it can go up as a PR. No new features.

## Steps

1. Work only inside this worktree. `git fetch origin && git merge --no-commit --no-ff origin/main`.
2. Resolve the conflicts. Expected ones:
   - `apps/api/prisma/schema.prisma`, `apps/api/src/entitlements/entitlements.service.ts`,
     `apps/web/src/editor/EditorPage.tsx`, `apps/web/src/router.tsx`: keep **both** sides —
     main's editor/admin changes and this branch's sharing changes (47a–47c). Do not drop
     anything from main.
   - `apps/web/src/i18n/locales/{en,tr}.json`: union of keys; both files must stay valid JSON
     with the same key set.
   - `packages/api-client/openapi.json` and `src/schema.d.ts`: do not hand-merge. Take
     main's version, then regenerate: `pnpm --filter @keyif/api openapi:export`, then
     `pnpm --filter @keyif/api-client generate` (check the real package name).
3. Migrations: this branch adds `20261011173407_design_sharing`, which sorts after all of
   main's migrations. Run `pnpm db:deploy` against this worktree's own DB (`keyif_sharing`,
   from `.env`). Then verify there is no drift:
   `prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema.prisma`
   (with the shadow DB flag it needs) must print an empty diff. If it isn't empty, fix the
   schema merge. Do not create a new migration without saying why in the report.
4. Do **not** commit and do **not** push. Leave the merge staged for review.

## Checks (all must pass, report output)

- `pnpm lint && pnpm typecheck && pnpm test`
- `pnpm build`
- API smoke: start the API with `API_PORT=3002`, then curl the share endpoints from 47a
  (create a share link, fetch it unauthenticated, confirm an unpublished product is not
  exposed). Also curl one editor/catalog endpoint from main to confirm it still works.
- Playwright: run only the sharing specs, `--workers=1`. Known baseline failures:
  editor.spec:60, walkthrough:80/:131.

## Don't

- Touch other worktrees, other databases, or the main checkout.
- Kill processes you didn't start.
- Change behaviour beyond what conflict resolution needs.

## Report

Write `docs/tasks/48-sharing-merge-main.report.md`: how each conflict was resolved, command
outputs (trimmed), manual test steps for a human, anything left open. Then print
`REPORT READY: 48`.
