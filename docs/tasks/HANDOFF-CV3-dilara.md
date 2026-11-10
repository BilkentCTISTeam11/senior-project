# Handoff — CV3 custom furniture / built-in kitchen → Dilara (2026-11-10)

Owner decision of 2026-11-10: the CV3 work moves from the Claude orchestrator window to Dilara. This document is the
single starting point. It holds **no secret values**; §6 lists the variable names only, and the owner sends the
values through a secure channel.

## 1. Goal and scope

Renoda gets **made-to-measure ("Özel tasarım") furniture**. The first type is a **fitted kitchen**:
- a parametric Renoda standard module line (base, wall, tall, corner and filler modules);
- modules sit on wall "runs" (straight, L, U), with a worktop, plinth and cornice;
- fronts, handles, carcass and worktop are chosen in catalogue-style pickers;
- an indicative price range ("Renoda tahmini, bağlayıcı değildir") comes from a rate card.

Later phases add:
- quote requests to vendors with an admin-approved "made-to-measure production" capability. The vendor answers with a
  structured quote card; there is no payment in the app;
- further custom types: wardrobes, wall panels and others.

The master plan is `docs/tasks/catalog/CV3-00-custom-furniture-plan.md`: goals, flows, data model and phases CV3-01…10.
The beyond-kitchen research and the owner's decisions are in `docs/tasks/catalog/CV3-CD-00-custom-design-research.md`.

## 2. Status per task

| Task | What | Status |
|---|---|---|
| CV3-00 | Plan + architect review | done |
| CV3-01a/01b | Scene contracts (`config`, `runId`, `kitchenRuns`, capability guard), config-line/template tables | done, **on main** (PR #66) |
| CV3-02 | Carcass geometry, `ConfiguredItemMesh`, Renoda line seed | done, on main (#66) |
| CV3-03 | Run engine (layout, snap-along-run, corners, validation) | done, on main (#66) |
| CV3-04 | Run parts (worktop, plinth, cornice), worktop finishes, linear cost lines | done, **on main + live** (PR #67) |
| CV3-05a1–05a3 | Editor kitchen UX: Mutfak tool, run editing, module sheet, phone fixes (rounds 1–2) | done, branch only |
| CV3-05a5 | Catalogue pickers: module cards, front/handle/carcass/worktop pickers (16/9/5/10 options), rate card `RENODA_REFERENCE_CARD_V1`, client-only estimate chip + CostSheet "Mutfak (tahmini)" | done, branch only; phone round 3 passed |
| CV3-05a6 | Phone round 3 fixes: "Özel tasarım" menu entry, X on the kitchen toolbar, "Değiştir" = in-place replace, no "Bitti", desktop toolbar stays left of the side sheet | done, branch only; **phone round 4 not yet tested by the owner** |
| CV3-05a4 | Run settings, corner chips, warnings tab, room-edit warning, plan outline, onboarding | **next** (some look controls already moved into 05a5) |
| CV3-05b | WebView / mobile app pass of the kitchen editor | not started |
| CV3-06 | Appliance slots + cutouts (`RECESS_ENABLED` approved) | not started |
| CV3-07 | Vendor capability (one capability + type tags), vendor rate cards, server estimate endpoint, guard extension | not started |
| CV3-08 | Quote flow (needs a security review) | not started |
| CV3-09 | "Dolap sistemleri": wardrobe, TV unit, vestiyer, sliding doors (first type after the kitchen) | not started |
| CV3-10 | Later: slat panels → boiserie → vanity → small pieces; architect drawings; vendor-own lines; islands | not started |

Deferred follow-ups noted during review:
- obstacle (door/window) edges as magnets;
- push-open and profile handle geometry (they render as a bar handle today);
- "Türünü değiştir" in the module sheet reusing the replace picker;
- project-wide `:focus-visible`;
- VoiceOver/NVDA passes;
- legal sign-off of the disclaimer text before production;
- text resize not reaching the editor (ClickUp z8tj1hw55h).

## 3. Branch, worktree, relation to main

- Worktree: `/Users/ulasctmac/projects/renoda-custom-furniture` (on the owner's Mac). Dilara normally works in her own clone.
- Branch: `feature/cv3-01a`. **Local only, not pushed**; the branch does not exist on origin.
- **Up to date with main:** `origin/main` e2de7645 was merged in as 4412d35a on 2026-11-10. `git rev-list --left-right --count origin/main...HEAD` now gives **0 behind**, 50 ahead (51 with this update). Fetch and merge again if main has moved.
- The merge resolved 14 conflicts in:
  - `apps/web/src/editor/`: EditorPage, EditorShell, FloatingSelectionToolbar, ShellSelectionToolbar, editor.store, editorShortcuts, sheets/CatalogSheet, sheets/Sheet, three/PlacedItemMesh, three/Viewport, three/touchGesture;
  - the en/tr locales;
  - scene-engine `cost.ts`.

  Both sides were kept, and the merge commit body has a one-line note per file. Notable points:
  - main's `three/ToolbarButton.tsx` was folded into `editor/ToolbarButton.tsx`;
  - main's touch arbitration replaced the branch's `lockedTap`;
  - main's multi-listener `onSecondFinger` replaced the branch's one-shot handler.
- **Checked after the merge:**
  - typecheck clean in all packages;
  - eslint clean on the conflicted files;
  - 57 web vitest files (858 tests), the scene-engine cost tests (23) and the api `cost-estimate.guard` spec (10) pass.
- **Not yet run after the merge** (deferred to keep the Mac cool, owner's request):
  - the full web vitest suite;
  - API e2e;
  - CV3 Playwright (kitchen-editor, kitchen-runs, shell-selection).

  Run these before the phone test.
- **Check on the phone after the merge:**
  - a third finger during a run drag (listener is now persistent);
  - the top-right total pill and estimate chip at 390 px (main's `max-w` now on the outer wrapper);
  - kitchen run removal plus undo (now through main's `withoutItems`).
- After any merge, rebuild the gitignored package `dist/` folders (scene-schema, scene-engine, catalog-manifest via tsup) and run `prisma generate`, or typecheck fails on stale output.

## 4. Running the dev stack (local)

All ports, databases and buckets below belong to this worktree only. Other windows and worktrees use other ones; do not
reuse those (§8).

| What | Value |
|---|---|
| API | port **3400**. Build first: `pnpm --filter @keyif/api build`. Then `cd apps/api && CUSTOM_FURNITURE_ENABLED=true node --enable-source-maps dist/main` |
| Web | port **5473**: `cd apps/web && WEB_DEV_PORT=5473 WEB_DEV_API_PROXY=http://localhost:3400 pnpm exec vite --host` (phone on the same Wi-Fi: `http://<mac-ip>:5473`) |
| Health | `http://localhost:3400/api/v1/health` → 200 |
| Dev DB | Postgres `keyif_cv3` (localhost:5432) |
| e2e DB | Postgres `keyif_cv3_e2e` |
| Redis | DB **10** (dev and e2e) |
| Object storage | MinIO `http://localhost:9000`, bucket `keyif-cv3` |
| Env file | repo-root `.env` (copy of `.env.example` with local values); no per-app env files |
| Feature flags | `CUSTOM_FURNITURE_ENABLED=true` (kitchen tool); `RECESS_ENABLED` for CV3-06 |
| Test design | `/editor/01a18dcb-0356-7303-9ee3-e5ab2e32d730?perf=1` in `keyif_cv3`, local test account `perf@keyif.local` (password from the owner) |
| Renoda line seed | `node dist/config-lines/seed/cli.js --actor-email admin@keyif.local --expect-database keyif_cv3`: dry run first, then `--apply` (§7 rule). Runbook: `docs/tasks/catalog/CV3-02c-seed-runbook.md` |

**Checks:**
- `pnpm --filter @keyif/web typecheck`;
- eslint on changed files: `pnpm exec eslint --max-warnings 0 <files>` (web has no lint script);
- web unit/UI tests: `pnpm --filter @keyif/web exec vitest run`. Last run: 198 files, 2338 passed, 1 skipped;
- scene-engine and api unit tests;
- API e2e: `pnpm --filter @keyif/api test:e2e` against `keyif_cv3_e2e` / Redis 10 with `RATE_LIMIT_ENABLED=false`;
- Playwright: from `apps/web`, run
  `E2E_BASE_URL=http://localhost:5473 WEB_DEV_PORT=5473 pnpm exec playwright test e2e/kitchen-editor.spec.ts e2e/kitchen-runs.spec.ts e2e/shell-selection.spec.ts --workers=1`
  with the dev stack running. Last run: 27 passed, 3 skipped.
  - `shell-selection.spec` rewrites `docs/tasks/58-evidence/*.png`; restore them with `git checkout --` before committing.
  - About 23 older Playwright failures elsewhere in the suite are environment/seed related and identical at baseline 2835caeb.

## 5. Test artifact (owner's phone/desktop test)

**Link:** https://claude.ai/artifact/EBGUNCZMSvaN4D8A1sanJk, version 13, round 4. It is owned by the owner's Claude account; ask the owner for
access or a copy.

**What it contains:**
- what changed and where it lives;
- the two server start commands;
- 9 iPhone Safari checks and 4 Mac Chrome checks, each with steps and the expected result;
- pass/fail plus a note per check, saved in the artifact's database (collection `results`).

**Pending:** the whole round 4. All CV3-05a6 checks are untested, plus the sheet-handle drag and the fresh-load
"Değiştir" catalogue.

Phone gate from earlier rounds:
- normal mode while dragging: p10 ≥ 45 fps;
- Low Power mode: p50 ≥ 29, p10 ≥ 25.

## 6. Secrets and credentials — NAMES ONLY

All of these are read from the repo-root `.env` (template: `.env.example`). The owner sends the values.

| Variable | Kind |
|---|---|
| `DATABASE_URL` | dev-only (local Postgres user + `keyif_cv3`) |
| `REDIS_URL` | dev-only (local, DB 10) |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | dev-only locally (any random value). The **live** values are shared server secrets, and Dilara never needs them |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (+ `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`) | dev-only for local MinIO. Live R2 keys are shared/server-only and not needed |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | dev-only seed admin (`admin@keyif.local`) |
| `RESEND_API_KEY`, `SMTP_*`, `MAIL_*` | not needed for CV3 (mail can stay on the dev provider). If used, Resend is a shared account key |
| `MAPTILER_API_KEY`, `VITE_MAPTILER_KEY` | shared account key; optional for CV3 |
| `ANTHROPIC_API_KEY` (+ `AI_*`) | shared, paid; **not needed for CV3** |
| fal.ai key in `~/.config/renoda/fal.env` | shared, paid; **not used by CV3**, never put it in chat, logs or commits |
| Local test accounts (`perf@keyif.local`, `admin@keyif.local`) | dev-only passwords, from the owner |

CV3 needs no EAS/Apple credentials (web editor only; the mobile WebView pass in CV3-05b uses the existing app build).

## 7. Workflow rules (unchanged)

1. Each substantive change follows the same steps:
   1. a concrete spec in `docs/tasks/catalog/` (English);
   2. an **independent architect review**;
   3. the implementation, split into reviewable parts;
   4. **independent reviews**: code, web/editor, a11y, and API/security when the API is touched;
   5. fixes and an "As fixed" section in the review doc;
   6. tests: typecheck, lint, unit, e2e, Playwright;
   7. a **local commit**.
2. The owner tests on the iPhone through the test artifact. Findings are fixed on the branch only when they relate to the branch; otherwise they become ClickUp tasks.
3. **No push or PR without the owner's approval.** Live (renoda.app) changes only go through PRs merged to `main` and `infra/deploy.sh origin/main`, after a manual backup when data is touched, and only on the owner's go.
4. No server or live actions: no live DB, no R2, no ai-server. Inspect every script before it writes to a database or storage. A dev seed into `keyif_cv3` is always a dry run first, and `--apply` only after the plan is reviewed. Ask the owner before re-seeding the perf test design.
5. Git: no stash, no force push. Stage files explicitly. No GPL/AGPL dependencies in the shipped app.
6. Prices: rate-card values are owner-approved (the 2026-11-07 table; spread 1500 bp; kuruş excl. KDV; shown ×1.20 "KDV dahil"). The estimate is client-only and never enters save, share or inquiry payloads; an AST guard and e2e tests enforce this.
7. When CV3-05+ reaches main, tell the modular configurator team; MOD work depends on the CV3 contracts.

## 8. Do not touch

- Other worktrees, their branches and servers: `keyif`, `keyif-editor`, `keyif-mobile` (M7), `keyif-mobile-m8` (M8), `keyif-catalog-v2`, `renoda-modular`, the M9/roomplan/AI/detector worktrees.
- Their ports: 3000/3100/3200/3210/3301/5173/5273/5373/5383/5474/8081/8083 and others.
- Their databases: never run migrations, seeds or e2e against `keyif_mobile`, `keyif_mobile_e2e`, `keyif_editor`, `keyif_catalog*` or `keyif_mod*`.
- Other Redis DBs and buckets.
- The ai-server and the encrypted container; training videos and frames under `~/renoda-veri`.
- Live renoda.app, the live DB and R2.
- Paid endpoints (fal.ai, Anthropic) without the owner's approval.

## 9. Open owner decisions and known risks

**Open decisions:**
- The round 4 phone test result.
- Whether the "bağlayıcı değildir" text should also sit next to the "+ Mutfak ~₺X–Y" chip; today it is in Özet only.
- The legal wording of the disclaimer and consent texts, before CV3-07/08.
- Reference rates for each new custom type, proposed and then approved by the owner (Q9 in CV3-CD-00).
- Vendor interviews before the CV3-CD order is locked (optional, recommended).

**Known risks:**
- The large main divergence (§3); merge early.
- iPhone fps after the merge (gate in §5).
- The client-only estimate being read as an offer; the legal text is pending.
- Few capable vendors at the start.
- Schema contention in `packages/scene-schema` with other tracks (CV2, M9, P3 home designs).
- Commit f217f0cf is not bisect-safe (noted).

## 10. Docs index

All under `docs/tasks/catalog/`:

| Area | Files |
|---|---|
| Plan | `CV3-00-custom-furniture-plan.md`, `CV3-00-architect-review.md`, `CV3-HANDOFF-2026-10-29.md` (original brief) |
| Contracts and tables | `CV3-01a-contracts.md`, `CV3-01b-config-tables.md`, with their reviews |
| Geometry and seed | `CV3-02-carcass-geometry.md`, `CV3-02-validation.md`, `CV3-02c-seed-runbook.md` |
| Run engine | `CV3-03-run-engine.md`, `CV3-03-validation.md` |
| Run parts | `CV3-04-run-parts.md`, `CV3-04-validation.md`, `CV3-04-cornice-returns-review.md` |
| Editor UX | `CV3-05a-kitchen-editor-ux.md` (+ `-architect-review`, `-interior-review`, `-validation`), `CV3-05a1*/05a2/05a3*` reviews |
| Pickers and pricing | `CV3-05a5-catalog-picker.md`, `CV3-05a5-market-options.md` (option sets and rate table), `CV3-05a5*` reviews |
| Round 3 fixes | `CV3-05a6-phone-round3-fixes.md`, `CV3-05a6-architect-review.md`, `CV3-05a6-review.md` |
| Beyond the kitchen | `CV3-CD-00-custom-design-research.md` (§6 has the owner decisions of 2026-11-10) |
