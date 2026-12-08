# S1 — Shoot readiness: session state (2026-12-08)

Worktree `.claude/worktrees/s1`, branch `feature/s1-shoot-ready`, rebased on `origin/main` `32e3458b9` (S2 + S3 merged).
HEAD at writing: `c0fd51dc8` "Merge S1-04 render build flag" (+ this state commit). Nothing pushed, no PR, no deploy.
Backups: `s1-backup-before-rebase` (pre-S2 rebase), `s1-backup-before-rebase-s3` (pre-S3 rebase).

## Done (on the branch, reviewed, checks run)

| Part | Spec | Status |
| --- | --- | --- |
| 1 Saved cameras | `S1-01-saved-cameras.md` | done; real API/Postgres check passed; menu polish done; ClickUp v1-7 status comment posted |
| 2 Presentation mode | `S1-02-presentation-mode.md` | done; review fixes in; kitchen-draft refusal (owner option A) |
| 3a Display rig (base, key, tone mapping, casters/fills removed) | `S1-03-display-lighting.md` §6 | done |
| 3b Fixtures visual-only, halos, picker removed | same §7 | done (cherry-picked onto the rebased branch) |
| 4 VITE_RENDER build arg, 2400 px, saved-camera render, time budget | `S1-04-render-build-flag.md` | done (merged `c0fd51dc8`); renoda.app stays off |

## Unfinished

1. **03c night look** (warm normalised night tint, per-window navy sky card, night glow): running in agent worktree
   `.claude/worktrees/agent-aee6568d51cd39c1f`, branch `s1-03c-night` from `8fc79ee8d`. State unknown at writing (no report
   yet); may have uncommitted work there. Next: check that worktree's `git log`/`git status`, finish per spec §4 03c,
   code review, then cherry-pick onto `feature/s1-shoot-ready` (its base predates the S1-04 merge but is in history, so a
   normal merge also works).
2. **Flaky saved-camera e2e (desktop)**: `playwright.saved-cameras.config.ts` failed 2 of 4 runs on the merged branch at
   `e2e/saved-cameras.spec.ts:141` (`moveCameraAway`: the mouse drag did not move the camera; probe unchanged). Passed
   the other runs. Not yet diagnosed. Suspects: the drag starts while controls are disabled after a restore/flight, or the
   restore limits / S1-04 `instant` restore path; check which `moveCameraAway` call fails (trace in
   `apps/web/test-results/`), then fix the test wait or the rig.

## Next steps

1. Diagnose and fix the flaky drag in `saved-cameras.spec.ts` (above).
2. Finish, review and merge 03c; rerun `playwright.display-lighting.config.ts`.
3. Full checks on the final branch: `pnpm typecheck`, `pnpm lint`, web vitest, scene-engine, the five S1 Playwright configs
   (saved-cameras 5351, presentation 5352, display-lighting 5354, render 5355; touch/inspect use their own ports).
4. Real-API e2e specs updated but never run (need a real stack on 3251/5351 with `keyif_s1_e2e`): `lighting.spec.ts`,
   `editor-visible-bugs.spec.ts`, `cv220-*`, `fixture-glow`, `default-spots`, `object-spot-cv216`, `recessed-deep-spot`,
   `cv216-taxonomy`.
5. ClickUp status notes (allowed): Işık-1 (z8tj1j71zf) and the dark-rooms task z8tj1j2w6m, render task z8tj1j2xbc,
   presentation z8tj1j71zq — after 03c.
6. Push/PR only on the owner's go.

## Open decisions / owner follow-ups

- Render on renoda.app: conditions in `S1-04` §2.1 (03 all live; real-GPU test on RTX 4070 Ti + Mac; bundle cost; then
  `VITE_RENDER=true` in the live env + deploy on the owner's go). Render will be for everyone.
- `lighting.fixtureItemId` is hidden state still read by AI proposals (spec S1-03 §7 note).
- Low-end iPhone smoothness check (manual, owner).

## Last test results (merged branch `c0fd51dc8`)

- install, package build, `pnpm typecheck`, `pnpm lint`: exit 0.
- Web vitest (editor, i18n, embed, components, layouts): 5222 passed, 3 skipped.
- Playwright: presentation 2/2, render 1/1, saved-cameras flaky (see above); display-lighting 4/4 on the previous HEAD
  (03b) — not rerun after the S1-04 merge.
- API e2e (`modular-guard`, `custom-furniture-guard`) 28/28 earlier; 6 AI spec failures are pre-existing on the base.

## Environment notes

- `.env` S1 values: API 3201, web 5301, `keyif_s1` (e2e `keyif_s1_e2e`, migrated + seeded), Redis DB 7, bucket `keyif-s1`.
- `/tmp` per-user quota (tmpfs `usrquota`) fills from Vite temp dirs (`/tmp/<21 chars>/{client,ssr}`); run commands with
  `TMPDIR=$HOME/.cache/<name>`. `git fetch` fails in this session (no SSH agent); fetch from the main checkout.
