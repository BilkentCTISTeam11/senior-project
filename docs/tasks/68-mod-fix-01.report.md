## Part A

Implemented MOD-FIX-01 rev 2 section A only.

### Files changed

- `apps/web/src/admin/modular/ModularPresetCanvas.tsx`: exported pure `topViewFrame`; shared target/zoom between top camera and controls; memoized target on centre scalars so rerenders and viewport resizing do not reset a pan. Keyed the mode subtree, including controls and Stage, for perspective Bounds refitting. Top mode now uses city Environment and ambient 0.2 without Stage or directional light.
- `apps/web/src/admin/modular/ModularPresetCanvas.test.tsx`: Environment mock plus helper tests for offset centre (3,0,2), null origin, width-limited and height-limited zoom. No assertions inside the mocked-null Canvas.

### Checks (sequential)

1. `pnpm --filter @keyif/web exec vitest run src/admin/modular --maxWorkers=1` — **8 files passed; 167 tests passed; 0 failed** (27.93 s).
2. `pnpm exec eslint --max-warnings 0 apps/web/src/admin/modular/ModularPresetCanvas.tsx apps/web/src/admin/modular/ModularPresetCanvas.test.tsx` — exit 0; no diagnostics.
3. `git diff --check` — exit 0.

Independent architect review and subsequent code/web diff review: no blockers. No full suites, engine builds, database operations, server restarts, or commits. The package-manager invocation automatically added an @pnpm/exe lockfile entry; that isolated generated diff was reversed to retain the initially clean lockfile.

### Open questions / acceptance limits

No spec ambiguities. Actual Bagley Dove/Linen rendering, grey boxes, orange outline/size label and repeated top/perspective transitions still need the browser acceptance run scheduled after all parts. Unit tests prove helper framing math, not WebGL appearance.

## Parts B–E (Claude, 2026-11-10)

Codex hit its usage limit during part B (ItemOutline/PlacedItemMesh/Viewport edits left uncommitted). Claude reviewed and
finished B (a49d5829) and implemented E (762ca352); a Claude sub-agent implemented C+D (b9e42a52); an independent code
review's should-fix items are in 5eef1bed. Checks, run one at a time: scoped web/engine vitest, web and engine `tsc --noEmit`,
eslint on changed files, modular API e2e 50/50, modular Playwright 8 passed / 2 skipped (flag-off cases) with
`--timeout=120000`, and a browser re-run of A4, C6, E2, E3 (±30° returns to the exact start).

