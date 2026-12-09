# S1 — Shoot readiness: session state (2026-12-08)

Status: **completed (tamamlandı)** — ready for owner push / PR.

Worktree `.claude/worktrees/s1`, branch `feature/s1-shoot-ready`, rebased on `origin/main` `b47b96c47` (S2, S3 and S5 merged).
Nothing pushed, no PR, no deploy (owner runs the push).
Backups: `s1-backup-before-rebase` (pre-S2 rebase), `s1-backup-before-rebase-s3` (pre-S3 rebase), `s1-backup-before-rebase-s5` (pre-S5 rebase).

## Done (on the branch, reviewed, checks run)

| Part | Spec | Status |
| --- | --- | --- |
| 1 Saved cameras | `S1-01-saved-cameras.md` | done; real API/Postgres check passed; menu polish done; ClickUp v1-7 status comment posted; flaky desktop e2e fixed (`PUT /designs/d1` returns 200 in mock, 10/10 desktop + 10/10 mobile passed) |
| 2 Presentation mode | `S1-02-presentation-mode.md` | done; review fixes in; kitchen-draft refusal (owner option A) |
| 3a Display rig (base, key, tone mapping, casters/fills removed) | `S1-03-display-lighting.md` §6 | done |
| 3b Fixtures visual-only, halos, picker removed | `S1-03-display-lighting.md` §7 | done |
| 3c Night look (warm normalised night tint, per-window navy sky card) | `S1-03-display-lighting.md` §8 | done; independent review blocking fix (`OPENING` pass-throughs excluded) applied and verified |
| 4 VITE_RENDER build arg, 2400 px, saved-camera render, time budget | `S1-04-render-build-flag.md` | done; renoda.app stays off |

## Final checks (rebased on `origin/main` `b47b96c47`, 2026-12-08)

All run with `flock /tmp/renoda-heavy.lock`, `NODE_OPTIONS=--max-old-space-size=3072`, `TMPDIR=$HOME/.cache/s1-tmp`:

- `pnpm --filter @keyif/web typecheck`: exit 0 (`tsc -b --noEmit && tsc -p tsconfig.e2e.json --noEmit`).
- `pnpm exec eslint apps/web --max-warnings 0`: exit 0.
- Full web Vitest (`--maxWorkers=2 --exclude 'e2e/**'`): **623 passed | 1 skipped (624 files), 7613 passed | 3 skipped (7616 tests)**.
- Playwright (`--workers=1`):
  - `playwright.display-lighting.config.ts`: **6 passed** (desktop + mobile across 03a, 03b, 03c).
  - `playwright.saved-cameras.config.ts`: **2 passed, 2 skipped** (plus **20/20** on `--repeat-each=10`).
  - `playwright.presentation.config.ts`: **2 passed, 2 skipped**.
  - `playwright.render.config.ts`: **1 passed**.

## Follow-ups / Sonraki iş

Optional reviewer observations (non-blocking, deferred):
- `apps/web/src/editor/three/WindowNightSky.mount.test.tsx`: add a mounted test covering a fitted door (`fitted: true`) with `useOpeningGlass` reporting `bounds !== null`, `bounds === null`, and `undefined` (loading).
- `apps/web/e2e/display-lighting.spec.ts`: assert night wall RGB warmth (`R > G > B`, not orange) in addition to Rec. 709 luma, and assert `window-night-sky` hides in `DOLLHOUSE` / `TOP_3D` in the live browser (currently covered in jsdom).
- `apps/web/src/editor/three/displayRig.ts:107`: minor cleanup — `new Color().setRGB(NIGHT_GROUND.r, NIGHT_GROUND.g, NIGHT_GROUND.b, LinearSRGBColorSpace).getHexString()` can be simplified to `NIGHT_GROUND.getHexString()`.

Operational follow-ups:
- Real-API e2e specs updated but not run against a live stack (need 3251/5351 with `keyif_s1_e2e`): `lighting.spec.ts`, `editor-visible-bugs.spec.ts`, `cv220-*`, `fixture-glow`, `default-spots`, `object-spot-cv216`, `recessed-deep-spot`, `cv216-taxonomy`.
- ClickUp status notes (allowed): Işık-1 (`z8tj1j71zf`), dark-rooms task (`z8tj1j2w6m`), render task (`z8tj1j2xbc`), presentation (`z8tj1j71zq`).
- Render on `renoda.app`: conditions in `S1-04` §2.1 (03 all live; real-GPU test on RTX 4070 Ti + Mac; bundle cost; then `VITE_RENDER=true` in live env + deploy on owner's go).
- `lighting.fixtureItemId` is hidden state still read/written by AI proposals (`S1-03` §7 note).
- Low-end iPhone smoothness check (manual, owner).

## Environment notes

- `.env` S1 values: API 3201, web 5301, `keyif_s1` (e2e `keyif_s1_e2e`, migrated + seeded), Redis DB 7, bucket `keyif-s1`.
- `/tmp` per-user quota (tmpfs `usrquota`) fills from Vite temp dirs (`/tmp/<21 chars>/{client,ssr}`); run commands with `TMPDIR=$HOME/.cache/<name>`. `git fetch` fails in this session (no SSH agent); fetch from the main checkout.
