# AI-07 E10a1 validation: importance contract, translate, API result choice, capture v2

Spec: `AI-07-E10-spec.md` 4.2 (with sections 3, 7 and 11; review `AI-07-E10-spec-review.md`, findings 2, 5, 11, 15). Base
`feature/ai-assistant` `c674a35d`; uncommitted at the time of writing. Implementation: Claude sub-agent. No paid call.

## Changes

1. **Contract (3.1).** `LayoutRequest` gains optional `priority?: number` and `essential?: boolean` (`types.ts`); the strict
   `RequestSchema` (`solve.ts`) accepts `priority` as an integer 0-5 and `essential` as a boolean; anything else is still
   `INVALID_DOCUMENT`. No solver path reads the fields.
2. **New `layout/importance.ts`:** `hasImportance`, `importanceOf` (partial presence: missing priority 5, missing flag essential),
   reporting helpers `counts(input, result)` = `[essential, p5, p4, p3, p2, p1, p0, total]` and the lexicographic
   `better(a, b)` on those vectors.
3. **Keep helper (3.2) in `solve.ts`:** `keepWithImportance(input, first, candidate)`, final shape: `keepsEssentials`, then the
   essential branch (`namedSideOn` delta `<= added + 1`, pinned drift vetoed only for essentials) when the candidate places more
   essentials, else exactly `keepNoLossRetry` (the E9 rule with its own `pinnedDrift(…, true)`). Without importance it is
   `keepNoLossRetry`. `pinnedDrift` gains an optional `only` filter (default all items, so every existing call is unchanged).
   Not called by any solver path before E10b.
4. **Exports:** `keepWithImportance`, `hasImportance`, `importanceOf`, `counts`, `better`, `RequestImportance` from
   `layout/index.ts` (and so from the package index, which the API needs; see deviations).
5. **API translate (4.2.2):** both `requests.push` in `pipeline.ts` `translate` spread `importanceOfInstance(inst)` =
   `{ priority: inst.moved ? 5 : inst.priority, essential: inst.keep || !!inst.moved }`. `Instance` and the density drop are
   unchanged.
6. **API result choice (4.2.3, finding 5):** **new** exported pure `keepLayoutSolve(next, current, tieKeepsNext)` replaces the
   repair round's `second.placed > first.placed` and the neutral round's `again.placed >= best.placed`. With importance in the
   solver input: `keepWithImportance(next.solverInput, current.result, next.result)`; the neutral round also keeps a tie (same
   placed count, no essential lost) as before. Without importance: the old count comparisons.
7. **Capture v2 (4.2.4):** `LAYOUT_CAPTURE_VERSION = 2`; `loadCorpus` reads versions 1 and 2 (`LAYOUT_CAPTURE_VERSIONS`), a
   capture must carry its manifest's version; `version` joins `SAME`, so v1 and v2 runs never mix. Manifest field **new**
   `importance: 'captured' | 'none'`: `writeManifest` sets `captured` when a counted capture has a request with a field;
   `loadCorpus` reads a v1 manifest as `none`.

## Tests

- `pnpm --filter @keyif/scene-engine test`: **48 files, 849 tests passed** (+8, new `importance.test.ts`): schema accepts both
  shapes and rejects `priority` 6, -1, 2.5, `essential: 'yes'` and an unknown key (`INVALID_DOCUMENT`); `hasImportance` and the
  partial-presence defaults; `counts`/`better` ordering; four E9 fixtures (`nl-c31`, `nl-b10`, `nl-b23`, `e9e-c34`) with every
  field set solve byte-identical to the plain input; `keepWithImportance` on `nl-b10`: without importance it equals
  `keepNoLossRetry`; a non-essential `beside`-pinned nightstand and its lamp are given up for an essential curtain (decision 3);
  an essential is never given up; without an essential gain the E9 rule rejects the trade; partial presence is conservative.
- `pnpm --filter @keyif/api exec vitest run src/ai`: **44 files, 775 tests passed** (770 at E10c, +5).
  - `pipeline.spec.ts` +4: translate sets `priority`/`essential` on model items (`kanepe` 5/true, `tv-unitesi` 4/true, `hali`
    3/false) and on the code-placed curtain (2/false), every request carries exactly the seven keys; a moved item (PLACE_ONLY +
    `allowMoveManual`) reaches the solver as 5/true; `keepLayoutSolve`: a repair that places one more optional item and loses an
    essential is rejected (and taken by the count without importance), an essential gain is kept at a lower total, an equal
    count is never a repair win; the neutral round keeps a tie unless it loses an essential. Existing repair / neutral /
    `observe.layout` tests unchanged and passing.
  - `eval-layout.spec.ts` +1, 2 changed: captures and manifests are version 2 with `importance: 'captured'` and every captured
    request carries both fields; a converted v1 run loads as `importance: 'none'` and still replays byte-identical; a v1 + v2
    corpus is refused (`refusing to mix manifests (version …`); a capture whose version is not its manifest's and an unknown
    manifest version (3) are refused.
- `tsc --noEmit`: `@keyif/scene-engine` clean, `@keyif/api` (includes `test/**`) clean. The web app does not import the layout
  request types (no web typecheck needed).
- Standing gate 4.8 / E10a1 gate, after `pnpm --filter @keyif/scene-engine build`:
  `pnpm --filter @keyif/api exec tsx test/live/eval/layout-replay.ts e9e-ta e9e-tb e9e-v e9e-hs --gate --expect-identical --out
  <scratchpad>/e10a1-gate`: **495/495 byte-identical, 495/495 deterministic, items moved 0, exit 0** (dist sha256
  `c14c2eea387e320e`, no stale-dist warning). The `e9e-*` captures are v1 (no fields), so this is the no-importance path.

Nothing under `apps/api/test/live/eval/out/` was written; the untracked `judge-history/` was not touched.

## Deviations

- Spec 3.2 says the helpers are exported "not from the package index", 4.2.1 says from `layout/index.ts`. `layout/index.ts` is
  re-exported by the package index and the API imports only `@keyif/scene-engine` (single `.` export), so they are in the package
  index. `keepNoLossRetry`, `pinnedDrift` and `keepReseatFallback` stay test-only as before.
- `counts` takes the input (`counts(input, result)`) and `better` compares two count vectors; the spec writes `counts(r)`.
- `keepWithImportance` falls back to `keepNoLossRetry` when the input has no importance, so a caller that skips the
  `hasImportance` check gets the E9 rule, not the all-essential default.
- The API choice lives in a new exported pure `keepLayoutSolve` (tested directly with synthetic results) instead of inline
  comparisons; a deterministic end-to-end repair that loses an essential could not be built from the fake world.
- The neutral round's "tie" with importance is defined as an equal placed count with no essential lost.
- `writeManifest` derives `importance` from the captures (any request with a field), not from the version alone.
- **For review (API behaviour):** spec 4.2.3 says the helper "only differs from a raw count once essentials can be lost". That is
  not exact: without an essential gain `keepWithImportance` is the E9 rule (`gain >= 2 * dropped`, roots kept, no pinned drift),
  which is stricter than `placed >`. Since translate now always sends importance, a live repair that places more items by trading
  away a non-essential root or a pinned item, or 2-for-1 short, is no longer taken. Implemented as specified (the keep helper
  decides); the replay cannot show it (it solves only `best.solverInput`), P1 will.

## After review

`AI-07-E10a1-review.md` findings 1-7 were applied (see its "Review fixes"). The "For review (API behaviour)" deviation above no
longer holds. `keepLayoutSolve` now differs from the old count only when an essential is lost (rejected) or gained (the keep
rule). `loadCorpus` checks the manifest's `importance` against the captures. After the fixes: scene-engine 849 passed,
`src/ai` 776 passed, both `tsc` clean, and the e9e gate 495/495 identical (dist `0cbe47eb17ba6dd8`).
