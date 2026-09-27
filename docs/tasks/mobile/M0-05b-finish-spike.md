# M0-05b — Finish M0-05 (another agent stopped mid-way)

Status: done (M0-05 commit)

M0-05 (`docs/tasks/mobile/M0-05-editor-webview-spike.md`) is mostly implemented but **uncommitted** in this worktree:
`apps/web/src/embed/*` (host, protocol, bootstrap, EmbedHost, PerfMeter + tests), edits to `apps/web/src/{router,main}.tsx`
and `api/client.ts`, `apps/mobile/src/editor/*`, `apps/mobile/src/app/editor/*`, `DevDesignList` on the My Rooms tab,
`apps/api/prisma/dev/spike-scenes.ts`, and a temporary Playwright spec `apps/web/e2e/tmp-expo-embed.spec.ts`.
Unit tests, lint and typecheck currently pass. The spike script has been run (user `spike@keyif.local` /
`spike12345` has designs "Spike — typical" and "Spike — budget").

**Remaining problem:** on Expo web (http://localhost:8081, the `.web.tsx` iframe variant) opening a spike design shows
an **empty iframe**: the frame at `http://localhost:5173/editor/<id>?…host=app-web…` has an empty body and the console
shows a 404 "Failed to load resource". Run `cd apps/web && npx playwright test e2e/tmp-expo-embed.spec.ts
--project=desktop --reporter=line` to reproduce. Note: `localhost` may resolve to `[::1]:5173` where a **different
checkout's** vite runs (the spec maps localhost→127.0.0.1 for the browser); make sure the mobile config / iframe URL
uses the worktree's web server (`EXPO_PUBLIC_WEB_URL` / `src/config.ts`; `http://127.0.0.1:5173` or the LAN IP from
the repo `.env` `WEB_PUBLIC_URL` are safe choices for dev). Find the root cause and fix it; the editor must render in
the iframe, receive the token via `auth/token`, and post `perf` messages that show up on the mobile screen
(`editor-perf` test id).

Then:
1. Also verify the non-embedded web editor is unchanged: `cd apps/web && npx playwright test e2e/editor.spec.ts
   --project=mobile --reporter=line` (and `--project=desktop`).
2. Keep the Expo-web embed check as a proper, stable spec instead of the tmp file: move it to
   `apps/mobile/e2e/web/editor-embed.spec.ts` only if you can give it a runnable config without adding dependencies to
   apps/mobile; otherwise delete the tmp spec and describe the manual steps in `docs/ops/mobile.md`.
3. Full verify: `pnpm test`, `npx eslint apps/mobile apps/web/src/embed apps/web/src/router.tsx apps/web/src/main.tsx
   apps/web/src/api/client.ts apps/api/prisma/dev --max-warnings 0`, mobile + web typecheck (only the known
   favorites.api.ts errors may remain), `expo export --platform ios` and `--platform web`.

Do not stop or restart the servers in the tmux `servers` window (API, web, worker, Metro); ask me if you need a restart.
Do not commit. Report the root cause, files changed and `git diff --stat apps/web`.
