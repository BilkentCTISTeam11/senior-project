# Handoff: modular configurator (MOD-*) → Dilara

Written 2026-11-10 by the renoda-modular window (updated the same day: branch synced with origin/main e2de7645), on the owner's decision of the same day. ClickUp:
`z8tj1hu2e3` (parent `z8tj1hpghh` "Katalog v2"). This file contains no secret values; see §8.

## 1. Goal and scope
- **Goal.** The user picks a modular sofa's modules (presets, add/remove at the ends, group or per-module fabric) in
  a configurator, sees the price and dimensions, and places the result in a room. In the editor it behaves as one group.
- **Data model.** A modular system is a vendor's series of fixed-size GLB module products joined by frozen connectors.
  In a design, a composition is one group of ordinary `PlacedItem`s plus a `compositions[]` record (MOD-00 §0).
- **v1 scope** (owner decisions D1–D11, MOD-00 §0a):
  - **Series:** only Stone & Beam **Bagley** (from the live ABO catalogue). Elvas and other series come later.
  - **Quota:** a valid composition counts as 1 placement. Limits are 4 compositions per scene and 8 modules each.
  - **Price:** the sum of the module prices, with no discount. Bagley prices are kept as listed.
  - **Finish:** a module may override the group finish (mixed colours).
  - **Placement:** no placement ghost. The group goes to a free spot and can then be dragged; a ghost comes later
    with CV2-12.
  - **Wardrobes:** not part of MOD. They belong to CV3-09.

## 2. Status per task (verified 2026-11-10)
Live (renoda.app) runs main `37204e23`; `e2de7645`, which only adds CV2-22 room types, was deploying when this was
written. **All MOD code up to MOD-4 is live as code.** `MODULAR_ENABLED` is not set on live, so the feature is off and
no user sees it. Admin pages (MOD-2) are visible to admins in the `catalog` area regardless of the flag.

| Task | Content | Spec / validation | State |
|---|---|---|---|
| MOD-0 | Read-only survey of live modular sofas; gate result: Bagley only | `catalog/MOD-0-survey.md`, `.json`, `MOD-0-renders/` | done |
| MOD-1a | Scene fields, engine layout/validation, `COMPOSITION_*` codes, quota, flag, capability `modular-v1` | `MOD-1a-contracts.md` rev 2.2, `MOD-1a-validation.md` | merged #70, live |
| MOD-1b | Tables, triggers, rollback, admin API, public reads, DB catalogue provider, `published_rev` | `MOD-1b-tables-api.md` rev 2.2, `MOD-1b-validation.md` | merged #71, live (migration `20261104140000_mod_modular_systems`) |
| MOD-2 | Admin authoring: list/new/detail, Modüller (form+JSON), Eşleme matrix, Doğrula 3D preview | `MOD-2-admin-authoring.md` rev 2, `MOD-2-validation.md` | merged #77, live |
| MOD-3a | Configurator (`/configure/:slug`, `/embed/configure/:slug`), `?compose=` codec | `MOD-3-configurator.md` rev 2 (Part 3a, §4a), `MOD-3a-validation.md` | merged #79, live (code) |
| MOD-3b | Editor groups: guard, group toolbar, sheet, free-spot placement, reconfigure, Dağıt | `MOD-3-configurator.md` (Part 3b), `MOD-3b-validation.md` | merged #83, live (code) |
| MOD-4 | Entry points: product page block, "Modüler" badge, catalogue card choice, native configurator screen | `MOD-4-entry-points.md` rev 2, `MOD-4-validation.md` | merged #88, live (code) |
| **MOD-5** | **Next.** Author Bagley on live with the MOD-2 admin page (modules, finishes, presets, Dove + Linen mapping), then validate and publish | MOD-00 §8; MOD-2 §9 "Expected Bagley state" | not started; needs owner go + live backup |
| Flag on | Set `MODULAR_ENABLED=true` on live after MOD-5 and the owner's phone tests | MOD-00 §8 | owner decision |
| Later | Elvas/other series, reorder in the middle, mirror, ottomans, U shapes, series card collapse, 3D connector handles, vendor self-service (MOD-6), composite ghost (CV2-12) | MOD-00 §8 "Later" | backlog |

## 3. Branches (the worktree shares refs with the other worktrees)
| Branch | HEAD | vs `origin/main` (e2de7645) | Pushed | Note |
|---|---|---|---|---|
| `docs/mod-handoff-dilara` | (this commit) | 0 behind (origin/main `e2de7645` merged in), ahead only by this doc | **local only** (push waits for the owner) | this handoff doc; the local test env now runs from this branch |
| `test/mod-env` | 37204e23 | 0 ahead, 10 behind | local only | earlier test-env branch, no own commits; superseded by the handoff branch, can be deleted |
| `feature/mod-1a` … `feature/mod-4` | various | 0 ahead (fully merged) | yes | can be deleted after the handoff |
| `docs/modular-configurator`, `docs/mod-2-3` | 93b59d5d, b7a4ab7d | 0 ahead (merged) | `docs/mod-2-3` local only | spec history, merged |

- **Conflicts:** none expected. No MOD branch has unmerged commits.
- **Start point:** start MOD-5 or any follow-up from a fresh branch off `origin/main`.
- **Test-env builder:** `apps/web/e2e/fixtures/modular-testenv.mjs` (§5) is committed on this branch (owner decision,
  2026-11-10). It holds no secrets: credentials come from env or the root `.env`, and the LAN address is a required
  argument.
- **Branches here that are NOT MOD work** (they belong to other worktrees; do not touch): `feat/editor-inspect-mode`
  (worktree `~/projects/wt-ins`) and `feature/p3-0-home-model` (worktree `~/projects/renoda-roomplan`).

## 4. Worktree and environment
- **Worktree:** `~/projects/renoda-modular`, created from the main repo. Run every command from it.
- **Root `.env`:** gitignored. Its points differ from `.env.example`:
  - `DATABASE_URL` points at the local Postgres DB **`keyif_mod_e2e`**;
  - `REDIS_URL` uses **Redis DB 13**;
  - `S3_BUCKET=keyif-mod` on the local rustfs (port 9000).
- **Shared infra:** the docker containers `keyif-postgres-1`, `keyif-valkey-1`, `keyif-s3-1` and `keyif-mailpit-1`.
  Other windows use other DBs and Redis numbers on the same containers.
- **Never use** another window's DB (`keyif`, `keyif_catalog*`, `keyif_cv3*`, `keyif_mobile*`, `keyif_m9*`,
  `keyif_roomplan*`, `keyif_editor*`), its Redis number or its ports.
- **Ports:**
  - this window's isolated stack: **API 3301**, **web 5474**;
  - never use 3000, 3100, 3101, 3210, 5173, 5273, 5274, 5383, 8081 or 3401 (the CI runner).

## 5. Running the stacks
**Unit and API e2e** (no servers needed):
```bash
pnpm install --frozen-lockfile
pnpm --filter @keyif/scene-schema --filter @keyif/scene-engine --filter @keyif/catalog-manifest --filter @keyif/jobs --filter @keyif/api-client build
(cd apps/api && npx prisma generate && npx prisma migrate deploy)      # against keyif_mod_e2e from .env
pnpm -r typecheck
pnpm --filter @keyif/scene-engine exec vitest run
(cd apps/api && npx vitest run)                                        # API unit
(cd apps/api && npx vitest run -c vitest.e2e.config.ts test/modular-systems.e2e.ts test/modular-guard.e2e.ts)
pnpm --filter @keyif/api test:migration-chain                          # disposable chain_<hex> DBs
pnpm --filter @keyif/web exec vitest run
```

**Isolated stack for Playwright and manual tests.** It runs in two terminals, today the tmux panes `renoda:modular`
`%62` (API) and `%61` (web). `LAN` is the Mac's current Wi‑Fi address (`ipconfig getifaddr en0`). It changes between
networks: it was 192.168.1.107, then 139.179.235.17, and is 192.168.31.205 on 2026-11-10 afternoon.
```bash
# API
cd apps/api && API_PORT=3301 MODULAR_ENABLED=true WEB_PUBLIC_URL=http://$LAN:5474 \
  CORS_ORIGINS=http://localhost:5474,http://$LAN:5474 pnpm dev
# web
cd apps/web && WEB_DEV_PORT=5474 WEB_DEV_API_PROXY=http://localhost:3301 \
  __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=$LAN pnpm exec vite --host 0.0.0.0 --port 5474 --strictPort
```
The running test env also has `CUSTOM_FURNITURE_ENABLED=true`. MOD doesn't need it.

**Playwright** (CI does not run it; `ci.yml` runs only the API e2e):
```bash
cd apps/web && E2E_BASE_URL=http://localhost:5474 E2E_REQUIRE_MODULAR=1 \
  pnpm exec playwright test e2e/admin-modular.spec.ts e2e/modular-configurator.spec.ts
```
- **Fixture:** `e2e/fixtures/modular-bagley.sql`. It is guarded to `_e2e` DBs and idempotent; `-v purge_only=1`
  cleans up.
- **Rate limits:** login is rate-limited. The helper `e2e/modularAuth.ts` retries on 429 and never skips silently when
  `E2E_REQUIRE_MODULAR=1` is set.
- **Flag-off run:** set `E2E_MODULAR_OFF=1` with an API started without `MODULAR_ENABLED`.

**Manual-test data**, for the owner's phone tests, with the isolated stack running:
```bash
TESTENV_USER_PASSWORD=<choose> TESTENV_ANALYST_PASSWORD=<choose> \
  node apps/web/e2e/fixtures/modular-testenv.mjs <glb-dir> http://localhost:3301 http://$(ipconfig getifaddr en0)
```
- **Arguments:** all three are required. The third is **this machine's** LAN address: machine- and network-specific,
  never a fixed value.
- **Admin login:** `ADMIN_EMAIL` and `ADMIN_PASSWORD` come from the env, or else from the root `.env` (the local dev
  seed admin).
- **Test passwords:** when either `TESTENV_*_PASSWORD` is unset, a random password is generated and printed at the
  end. Put the passwords you use on the test page.
- **Database guard:** the script refuses to run unless `.env` `DATABASE_URL` points at `keyif_mod_e2e`.
- It builds the vendor "Stone & Beam (test)", 19 Bagley products (13 Dove, 6 Linen) with real GLBs in the
  `keyif-mod` bucket, the ACTIVE system `bagley`, test accounts, and one room with a design.
- Re-run it whenever `LAN` changes, because the asset URLs contain it.
- `<glb-dir>` is a folder of the Bagley mobile GLBs plus an `index.json`. They are downloaded read-only with `curl`
  from the public `assets.renoda.app`; the URLs are in the catalogue window's product list. Python `urllib` gets a
  Cloudflare 403. Treat the files as untrusted and keep them outside the repo.

## 6. Test artifact and what's pending
- **Owner test page:** https://claude.ai/artifact/Uys7SWkCSSGQD9XhFukbsf. It has a status table plus phone and desktop
  steps for MOD-2, MOD-4, MOD-3a, MOD-3b and the app. Results are stored in the page's db collection `results`.
- **Results so far:** none recorded as of 2026-11-10. The owner's phone and desktop test run is pending.
- **App steps (n1, n2):** these need a dev build of the mobile app pointed at the test env.

## 7. Specs and docs index (`docs/tasks/catalog/`)
- **`MOD-00-modular-configurator.md` rev 2.6:** the master spec. Covers decisions D1–D11 (§0a), the data model
  (§3), engine and validation (§4), UX (§5), phasing (§8) and the review dispositions.
- **`MOD-00-architect-review.md`:** the original architect review.
- **MOD-0:** `MOD-0-survey.md` / `.json` / `MOD-0-renders/`, and the tools in `tools/modular-survey/` (Blender
  inspect/sheet and the `joins.py` reference solver).
- **Per task:** `MOD-1a-contracts.md`, `MOD-1b-tables-api.md`, `MOD-2-admin-authoring.md`, `MOD-3-configurator.md`
  and `MOD-4-entry-points.md`, each with its `*-validation.md` (commands, counts, review results).
- **Related elsewhere:** CV3 specs `CV3-01a-contracts.md` and `CV3-01b-config-tables.md`, whose patterns MOD reuses;
  `AGENTS.md` (working agreement).

## 8. Secrets and credentials: names only (values come from the owner via a secure channel)
| Name | Read from | Scope |
|---|---|---|
| `DATABASE_URL` | root `.env` | dev-only (local `keyif_mod_e2e`) |
| `REDIS_URL` | root `.env` | dev-only (local Redis DB 13) |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | root `.env` | dev-only (any local value) |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | root `.env` | dev-only (local rustfs) |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | root `.env` (dev seed admin; e2e helpers and `modular-testenv.mjs` read them) | dev-only |
| `TESTENV_USER_PASSWORD`, `TESTENV_ANALYST_PASSWORD` | env when running `modular-testenv.mjs` | dev-only (local test DB accounts; random if unset) |
| `MAPTILER_API_KEY`, `VITE_MAPTILER_KEY` | root `.env` | shared third-party key; not needed for MOD |
| `RESEND_API_KEY` (or `SMTP_*`) | root `.env` | shared; not needed locally (`MAIL_PROVIDER` noop/mailpit) |
| `ANTHROPIC_API_KEY` | root `.env` | shared, paid; not needed for MOD |
| fal.ai key | `~/.config/renoda/fal.env` | shared, paid; not needed for MOD |
| GitHub access (SSH key / `gh auth`) | personal | needed to fetch/push |
| ClickUp access | personal (MCP connector) | status notes on `z8tj1hu2e3` |

- **Test accounts:** the passwords on the test page are local test-DB accounts only (dev-only).
- **Non-secret config:** `API_PORT`, `WEB_PUBLIC_URL`, `CORS_ORIGINS`, `MODULAR_ENABLED`, `CUSTOM_FURNITURE_ENABLED`,
  `S3_ENDPOINT`, `S3_BUCKET`, `ASSET_PUBLIC_URL`, `WEB_DEV_PORT`, `WEB_DEV_API_PROXY`, `E2E_*`.
- **Template:** see `.env.example` for the full list.

## 9. Open owner decisions
1. **MOD-5:** author Bagley on live. Needs a backup first and the owner's go. Writes are made through the admin API by
   an admin. The deploy itself has no migration.
2. **`MODULAR_ENABLED=true` on live:** after MOD-5 and after the owner's phone tests pass. Set by the catalog
   orchestrator on the owner's go.
3. ~~Committing `modular-testenv.mjs`~~ — decided 2026-11-10: committed for the handoff (parametrised, no secrets).
4. **Later:** Elvas (per-module colour is already supported), preset `labelEn`, vendor self-service.

## 10. Known risks and caveats
- **Payload headroom** is ~3.2 kB in the worst case (173,724 B against 176,947 B). New scene fields must re-run
  `packages/scene-schema/src/payload.test.ts`.
- **Editor store:** `apps/web/src/editor/editor.store.ts` is large. Every new mutator must consult the composition
  guard (`compositionOf`); MOD-3 §3.2 has the checklist. The AI apply path must use the same guard when it lands.
- **Bagley data:**
  - 3 products fail the 1 cm footprint check and stay unmapped: Stone armless chair, Linen armless loveseat, Linen
    armless sofa.
  - Product names don't reliably give the arm side. For example, "Left-Facing Sofa Chaise" is arm-right. Module types
    come from the renders (MOD-0).
- **Native app:** MOD-4 added the configurator screen. Phone testing of the app path is still pending.
- **Playwright** is not in CI, so run it locally before every PR that touches MOD web code.
- **Mac LAN IP changes:** the test env must be restarted and the fixture re-run (§5).

## 11. Workflow rules (AGENTS.md)
- **Per change:**
  1. verify the code;
  2. write a spec in English under `docs/tasks/catalog/`;
  3. get an independent architect review and apply it;
  4. implement (Claude sub-agents on Sonnet, medium/low effort);
  5. get independent code, web/editor, API and security reviews and fix the findings;
  6. run the checks above;
  7. commit locally with the trailer
     `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Owner approval is required** for push, PR, merge, deploy and any live/R2/DB write. Merges and deploys are
  sequenced by the catalog-v2 orchestrator (`keyif-catalog-v2-3f`). Send it the PR, the CI status, any migrations and
  the risks.
- **Talking to the owner:** in Turkish, briefly; surface decisions. Status notes go only on ClickUp `z8tj1hu2e3`.
- **Never:**
  - use sudo on the ai-server, or touch the live server directly;
  - touch other worktrees, their servers or their DBs;
  - use `git stash` (the stack is shared across worktrees);
  - use paid model endpoints the owner did not name.
- **At 95 % weekly usage:** only the owner's testing continues, and the orchestrator only takes notes.
