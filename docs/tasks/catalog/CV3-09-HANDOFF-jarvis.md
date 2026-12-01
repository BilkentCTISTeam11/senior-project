# Handoff — CV3-09 "Dolap sistemleri" (and Dilara's Senior Project tracks) → Jarvis

Date: 2026-11-23. From: Dilara (owner of CV3 + MOD since the 2026-11-10 handoff). To: Jarvis (Company OS),
working on Dilara's Mac through her personal runner. Talk to Dilara in Turkish; specs and docs stay in English
(`AGENTS.md`).

## 1. Where things stand (one paragraph)

The CV3-09 storage track (made-to-measure wardrobe / bookcase / TV unit / vestiyer, spec
`docs/tasks/catalog/CV3-09-storage-systems.md`) is built and reviewed through part **09i**. Parts 09a–09i live on a
stack of **local-only** branches (nothing pushed, no PR). The newest is `feature/cv3-09i` (this worktree), which
contains every earlier part. A local test server runs 09i on **http://localhost:5374**; Dilara was about to test it by
hand (desktop + phone, checklist in §6). **Next:** collect her test findings and fix them, then 09j (pricing), 09k
(end-to-end + phone performance gate), optional 09l (arched fronts). The MOD track is fully merged; nothing open there.

## 2. Ownership and hard rules

- Dilara owns **CV3** (custom furniture / fitted kitchen + storage) and **MOD** (modular configurator). She follows
  Ulaş's directives. Current direction from Ulaş: custom storage (wardrobe + bookcase, interior with doors / drawers /
  books that open), **then wall treatments**.
- Wardrobes are **CV3-09**, not MOD.
- The AI design assistant belongs to **Utku**: no AI hooks in plans or specs.
- **Never touch live:** renoda.app, the live DB, R2, ai-server. MOD-5 and turning flags on live are Ulaş's side.
- **No push to `main`, no force-push.** No push or PR without Dilara's explicit OK. Dilara allows merging her own PRs,
  but a PR that carries a **migration** must be announced to Ulaş before deploy (this stack has two, §4).
  Merge `origin/main` into the branch before opening a PR (the editor window's work collides easily).
- Work style Dilara asked for: spec/plan by the strongest model, implementation by a cheaper model **followed by a
  reviewer pass** on every part; **many small commits**, one per logical step (schema, engine, tests, web, docs, each
  review fix). Each part ends with typecheck, eslint on changed files, its tests, and a local commit.
- Secrets: names only, never values, in any doc or message.

## 3. Branches and worktrees

All worktrees are under `/Users/dilara/Developer/Senior Project-worktrees/`; all are clean (no uncommitted work).

| Branch | Worktree | Contains | vs `origin/main` |
|---|---|---|---|
| `docs/cv3-09-spec` | `cv3-09-spec` | spec rev 2 + architect review | stale (behind 249), superseded by the stack |
| `feature/cv3-09a` | `cv3-09a` | contracts, flag, enum migration | +12 / −47 |
| `feature/cv3-09b1` | `cv3-09b1` | engine builder refactor, interior resolution, Part format | +17 |
| `feature/cv3-09b2` | `cv3-09b2` | `storage` generator, filler, end panel | +20 |
| `feature/cv3-09c` | `cv3-09c` | sliding, corner, motion groups | +34 |
| `feature/cv3-09d` | `cv3-09d` | runs on walls, ceiling fit, validation, auto plan | +50 |
| `feature/cv3-09e` | `cv3-09e` | interior fill (books, folded clothes, hangers); branched from 09c, merged into 09f | +42 |
| `feature/cv3-09f` | `cv3-09f` | API, admin, seed (Renoda storage line, 10 templates), API/security review | +72 |
| `feature/cv3-09g` | `cv3-09g` | web rendering, animated open/close, fill rendering | +86 |
| `feature/cv3-09h` | `cv3-09h` | "Özel tasarım" hub, storage tool, storage sheet | +106 |
| `feature/cv3-09i` | `cv3-09i` | module sheet + interior editor (newest) | **+121 / −47** |

- Ancestry: 09a ⊂ 09b1 ⊂ 09b2 ⊂ 09c ⊂ {09d, 09e} ⊂ 09f ⊂ 09g ⊂ 09h ⊂ 09i. `feature/cv3-01a` (kitchen editor) is in 09a and
  is already on `main` (PR #164).
- **Continue on `feature/cv3-09i`** or a new `feature/cv3-09j` branched from it. The stack is 47 commits behind
  `origin/main`; merge `origin/main` in before any PR.
- The main checkout `/Users/dilara/Developer/Senior Project` is on `feature/cv3-01a` (merged); leave it alone.

## 4. Migrations on the stack (tell Ulaş before any deploy)

- `apps/api/prisma/migrations/20261202120000_cv3_storage_module_types/migration.sql` (09a: enum values only)
- `apps/api/prisma/migrations/20261202120100_cv3_storage_module_leaf/migration.sql`

Stack size: 197 files, +18 648 / −800.

## 5. What each part delivered (as built; details in the spec's "As built" notes per part)

| Part | Delivered |
|---|---|
| 09a | Storage module types `STORAGE`, `STORAGE_SLIDING`, `STORAGE_CORNER`, `STORAGE_FILLER`, `STORAGE_END_PANEL`; `config.interior`; payload v2; capability `custom-furniture-v3`; flag `CUSTOM_STORAGE_ENABLED`; enum migration; `KitchenModuleTypeSchema` for the rate card |
| 09b1 | Shared carcass builder with the kitchen; interior resolution (bays, zones, mm precision); Part format additions |
| 09b2 | Hinged storage: shelves, hanging rail, drawers, glass and open bays, top box; front styles flat / fluted / shaker / cane |
| 09c | Sliding wardrobe (2–4 panels), L corner (two independent leaves, open L only); motion API |
| 09d | Runs on walls: corners, doors/windows, fit to ceiling, `STORAGE_FRONT_BLOCKED` warning, `planStorage` |
| 09e | Decorative interior fill: books, folded clothes, hanging clothes (`storageFill`) |
| 09f | DB + admin + seed: Renoda storage line with 10 templates; API/security review approved (no blocker/major) |
| 09g | Editor rendering, **animated open/close**, fill rendering, per-item budgets |
| 09h | "Özel tasarım" hub (Mutfak; Gardırop, Kitaplık, TV ünitesi, Vestiyer; wall treatments as "yakında"), storage tool, sheet; `custom-furniture-v3` declared so designs with storage open and save |
| 09i | `StorageModuleSheet` + `StorageInteriorEditor`: per-zone kind/count/front, add/split/remove bays and zones, presets, desktop divider drag (1 cm snap, one undo step, Escape cancels), phone steppers with 44 px targets, zone select opens the front and flies the camera there, tr/en refusal texts |

Last test run (09i, after review): web 6729 pass / 3 skipped, scene-engine 8151 pass, api 3969 pass, scene-schema 518
pass. Known flaky: `areas.performance.test.ts` (load-dependent). Kitchen behaviour unchanged in every part.

The 09i review fixed two MAJOR issues: a 40 cm top box was wrongly refused on 1.8–2.0 m wardrobes (`fitInteriorOf` now
keeps the unscaled interior when the scaled fit fails), and Escape during a divider drag closed the whole sheet.

## 6. Waiting on Dilara: the manual test of 09a–09i

Test server: **http://localhost:5374** (web) → API on 3201, DB `keyif_cv3_try`, Redis DB 9, MinIO bucket
`keyif-cv3try`, both flags on. Launch scripts (kept outside the repo so a reboot does not lose them):
`/Users/dilara/Developer/.claude/cv3try/{env,api,web}.sh` — build the API (`dist/main`) first when the code changed.

Checklist Dilara was given:
1. Sign in (or create an account), create a room from a template if there is none.
2. Editor menu → **"Özel tasarım"**: three groups of cards look right, also at 390 px.
3. **Gardırop** → pick a long wall → setup (Kapaklı / Sürgülü / Açık, height or "Tavana kadar", look) → ghost preview →
   Oluştur. It sits back to the wall with plinth and end panels, no worktop; no clash with doors/windows.
4. Open/close: tap a door or press `O`; sliding panels and drawers; animation and the fill inside.
5. Interior editor: select a module, change zones, drag dividers; selecting a zone opens its front and turns the camera.
6. "Tavana kadar" and the top box on a 2 m hinged wardrobe (must be offered now).
7. Phone view (390 px): elevation ≤ 40 % of the viewport, steppers, horizontal scroll with many narrow bays.
8. Save, reload: the storage run is still there.

Also flagged by the 09i builder as **needs a visual check in a browser** (never looked at in a real browser): the
elevation's proportions/hatch/glyphs/top-box band, drag feel and cursor, 3D opening + camera flight per front type
(hinged, drawer, sliding, corner), sheet close closing the doors, the phone detent.

Turn each finding into a small fix commit on `feature/cv3-09i` (with a reviewer pass), then re-run the affected tests.

## 7. Next parts (spec §12)

- **09j — Pricing.** `referencePrice` storage lines (§5), card schema + proposed reference card (values marked pending
  until owner question Q1), chip, CostSheet section, option deltas. Files: `packages/scene-schema/src/rateCard.ts`,
  `packages/scene-engine/src/runs/referencePrice.ts`, `apps/web/src/editor/{kitchenPrice,KitchenEstimateChip}.ts(x)`,
  CostSheet, tests. Done when: unit tests per §5 line, §7.7 sanity examples as tests, the estimate never enters a
  save/share/inquiry payload (extend the AST guard and e2e), card version `-draft` until the owner approves.
- **09k — End-to-end, performance gate, validation.** Playwright spec (§9), `storage-perf` fixture, phone test artifact
  for the owner (iPhone Safari + desktop Chrome), `CV3-09-validation.md` with draw calls / triangles / fps per state.
  Done when Playwright passes on desktop and mobile projects and the §10 phone frame-rate gate is met (or a listed
  fallback applied and re-measured).
- **09l — Optional arched fronts** (after wall treatments per the recommendation on Q6).
- After CV3-09: **wall treatments** (Duvar paneli, Lambri — "yakında" cards already in the hub).

## 8. Open owner questions (spec §13) — not yet answered

Q1 storage reference rates (blocks 09j's final numbers), Q2 launch cards (all four vs wardrobe + bookcase), Q3 walls
only in v1, Q4 tap-to-open + toolbar button, Q5 decorative fill default, Q6 arched fronts timing, Q7 `STORAGE_*` type
names, Q8 run limit 8, Q9 separate go-live flag, Q11 design body size limit (accept a 413 at the extreme for v1).
Recommendations are in the spec; the decisions are Ulaş's / the owner's.

## 9. Environment on Dilara's Mac

- Run pnpm as `corepack pnpm` (pnpm is not on PATH; root scripts call `pnpm`, so put a `pnpm` wrapper that execs
  `corepack pnpm` on PATH first).
- After switching branches rebuild packages: `pnpm --filter './packages/*' build` (apps consume `dist`).
- The repo folder name has a space: ~27 worker tests and catalog-manifest `tr-fold.test.ts` fail with
  `Senior%20Project` ENOENT. Environmental, not a regression.
- `pnpm test` stops at the first failing package: use `pnpm -r --no-bail ... exec vitest run`; run `apps/api` and
  `apps/worker` separately.
- CV3 dev stack per `docs/tasks/HANDOFF-CV3-dilara.md` §4 (API 3400, web 5473, DB `keyif_cv3`, e2e `keyif_cv3_e2e`,
  Redis 10, MinIO bucket `keyif-cv3`). The 09i try-out stack (§6) is separate.
- **Own-PR CI:** private mirror `dlrztrk00/senior-project-ci` (remote `ci-mirror-dlrztrk00-senior-project-ci`),
  GitHub-hosted Linux, Dilara's Actions minutes (~42 min/run). Run from inside the checkout:
  `CI_MIRROR=dlrztrk00/senior-project-ci ~/Developer/ci-mirror-run.sh <branch>` (branch must contain `origin/main`).
  A `main` push there starts a run: cancel it. Green on the PR head sha may be merged without org CI, but the merge
  still needs Ulaş's go. 0 steps in every job = minutes used up. Do not unset `CI_RUNS_ON`.

## 10. Docs index

- Spec: `docs/tasks/catalog/CV3-09-storage-systems.md` (rev 2 + as-built notes per part)
- Architect review: `docs/tasks/catalog/CV3-09-architect-review.md`
- 09f API/security review: `docs/tasks/catalog/CV3-09f-api-security-review.md`
- CV3 handoff from Ulaş: `docs/tasks/HANDOFF-CV3-dilara.md`
- Project rules: `AGENTS.md`
