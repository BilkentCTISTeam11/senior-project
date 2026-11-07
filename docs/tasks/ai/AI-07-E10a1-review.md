# AI-07 E10a1 review: importance contract, translate, API keep, capture v2

Reviewer: independent code + API-behaviour review (Claude sub-agent), 2026-10-31. Scope: uncommitted diff on
`feature/ai-assistant` over `c674a35d` (7 modified files, new `layout/importance{,.test}.ts`, `AI-07-E10a1-validation.md`).
Requirements: `AI-07-E10-spec.md` 3, 4.2, 11; `AI-07-E10-spec-review.md` findings 2 and 5. Read-only; no edits to code.

## Verdict

**Approve with changes.** The contract, the keep helper, translate, capture v2 and the tests are correct and match the spec.
One Medium decision (finding 1) should be made before commit: the repair round now applies the full E9 no-loss rule, which
is an unmeasured live behaviour change in a part labelled "no behaviour change". I recommend narrowing it (sketch below).
Everything else is Low or a nit.

Re-run by the reviewer (`--config.verify-deps-before-run=false`): scene-engine `vitest run` 48 files / **849 passed**;
api `vitest run src/ai` 44 files / **775 passed**. These match the validation doc. The replay gate (495/495) was not re-run.

## Findings

### 1. Medium: the repair round picks with the E9 rule, which is stricter than the old count (implementer deviation 1)

`pipeline.ts:243-253` (`keepLayoutSolve`), used at `:923` (repair) and `:935` (neutral). Translate now always sends importance
(`:232-234`, both pushes), so `hasImportance` is always true in live and `keepWithImportance` (`solve.ts:414-428`) decides.
When there is no essential gain, it falls back to `keepNoLossRetry` (`solve.ts:386-400`). That rule requires `gain >= 2*dropped`,
keeps every root, applies the side-on cap and vetoes any point-relation item that is dropped or drifts. The old rule was only
`second.placed > first.placed`.

Where it actually differs:
- **Neutral round: no change in practice.** It runs only when `best.result.status === 'INVALID_INPUT'` (`:928`). Every
  INVALID_INPUT return in the solver (`solve.ts:718`, `:809`) happens before any placement, so `finish` returns `placed: []`. With
  `current.placed` empty, `keepWithImportance` reduces to `gain > 0` in both branches: the side-on delta is at most the placed
  count, there is no root or drift to keep, and a repair `second` that is itself INVALID is never kept. A tie with 0 placed hits
  the fallback and is kept. So the neutral round is exactly the old `>=`. The tie branch (`:249-252`) is reachable only in unit
  tests.
- **Repair round after INVALID_INPUT `first`:** the same argument applies, so this case is identical to the old rule.
- **Repair round after PARTIAL `first`: this is where it changes.** (a) A repair with a net gain that drops a non-essential item
  and falls short of 2-for-1 (+2 −1) is now rejected. So is one that drops a non-essential root (a non-mustHave sofa or bed for
  three smaller items), or one that moves an unchanged model point-relation item more than 0.3 m. (b) In the other direction, a
  repair that places one more essential is now kept even if the total goes down. (b) is what finding 5 and owner decision 3
  intend. (a) is new, and finding 5 did not ask for it. Finding 5 only asked that the API stop undoing E10b's essential gains.

Why (a) is a risk now:
1. The E9 rule was built to compare two orderings of the **same** input. Here, `first` and `second` have different relations.
   `rootsOf`, `pinnedDrift` and `namedSideOn` all read `next.solverInput.relations` (`solve.ts:506-528`, `:545-570`), so
   `first`'s layout is judged against relations it was not solved with. That is defensible, but it was never measured.
2. The repair is a paid call made only to place failing items. With the old rule, every E9/E9e corpus and judge round so far
   (and today's live behaviour) took net-gain repairs. Change it now and the P1 baseline shifts silently, so later P1 deltas get
   attributed to E10b.
3. Neither the replay nor the gate can see it (`layout-replay` solves only `best.solverInput`). E10a1's $0 gate therefore
   says nothing about this change.

**Recommendation: narrow it for E10a1.** Use the importance rule only to veto an essential loss and to admit an essential gain.
Otherwise keep the old count:

```ts
export function keepLayoutSolve(next, current, tieKeepsNext = false): boolean {
  const gain = next.result.placed.length - current.result.placed.length;
  const byCount = tieKeepsNext ? gain >= 0 : gain > 0;
  if (!hasImportance(next.solverInput)) return byCount;
  const importance = importanceOf(next.solverInput);
  const essential = (id: string) => importance.get(id)?.essential === true;
  const placed = new Set(next.result.placed.map((i) => i.id));
  if (!current.result.placed.every((i) => !essential(i.id) || placed.has(i.id))) return false; // never lose an essential
  const count = (r: LayoutResult) => r.placed.filter((i) => essential(i.id)).length;
  if (count(next.result) > count(current.result)) return keepWithImportance(next.solverInput, current.result, next.result);
  return byCount;
}
```

This keeps both of finding 5's guarantees: a repair can never lose an essential, and an essential gain is admitted under the
spec 3.2 essential branch (side-on cap and essential drift veto). It removes the unmeasured E9 tightening. The neutral tie
semantics fall out of `byCount`. If the orchestrator would rather extend E9 protection to the repair round, make that a separate,
named change. Measure it with a P1 counter: repairs rejected by the keep rule despite a count gain, split by reason. Fix spec
4.2.3 in either case (finding 2).

Tests in either case: add a `keepLayoutSolve` case for PARTIAL→PARTIAL with net gain and one non-essential dropped (`'e','o2','o3'`
over `'e','o1'`). Under the recommendation it is kept; under the current code it is rejected. Either way, the chosen behaviour
gets pinned (today no test shows the difference). Also add a non-essential root traded for two items.

### 2. Low: spec 4.2.3's "only differs from a raw count once essentials can be lost" is inaccurate

`AI-07-E10-spec.md:147-148`. With the current code it also differs in the E9 cases above, and when an essential gain comes at a
lower total. With the recommended narrowing it differs only in the essential-gain and essential-loss cases. Update the sentence
to match whatever is committed. The validation doc already flags this, which is good.

### 3. Low: spec contradicts itself on exports. The implementer's choice is right

`AI-07-E10-spec.md:78` says "not from the package index", but 4.2.1 (`:138-140`) says from `layout/index.ts`. The API imports only
`@keyif/scene-engine`, so the package index is required. `layout/index.ts:4-5` exports `keepWithImportance`, `hasImportance`,
`importanceOf`, `counts`, `better`, `RequestImportance`, while `keepNoLossRetry`/`pinnedDrift` stay test-only. Accept, and fix the
spec line. Nit: `counts` and `better` are generic names at the package root. Consider `importanceCounts` / `importanceBetter` (or
leave them out of the index until E10a2 needs them from the API side).

### 4. Low: `loadCorpus` trusts `manifest.importance` for v2

`layout-capture.ts:238` reads `importance` from a v2 manifest as written, and nothing cross-checks it against the captures. The
field is not in `SAME` either (`:214`). Today the field is informational. If E10a2's `--importance` or its metrics branch on it,
derive it in `loadCorpus` the same way `writeManifest` does (`hasImportance` over the loaded captures). Or assert that the two
agree. Then a hand-edited or mixed-HEAD manifest cannot mislabel a corpus.

### 5. Nit: `writeManifest` now parses every capture file, orphans included

`layout-capture.ts:194` parses the JSON before the `!cell` check. Before, an orphan with no cell line was never parsed. A corrupt
orphan (impossible with `writeJsonAtomic`, so this is theoretical) now throws instead of being counted. Moving the parse after
`if (!cell)` restores the old tolerance at no cost.

### 6. Nit: `counts` assumes an integer priority

`importance.ts:50`: a non-integer priority (possible only on an unvalidated input, since `RequestSchema` rejects 2.5) would index
`out[3.5]`. Reporting-only, and fed by validated captures. `Math.round` or a guard would make it total.

### 7. Nit: a v1 capture left in a v2 run dir fails with a generic message

If a capture run resumes across this upgrade, its v1 captures are counted under a v2 manifest by `writeManifest`. `loadCorpus` then
throws "does not belong to its manifest" (`:255`). That is fail-closed and correct. A message that names the version mismatch
would save a debugging step.

## Explicit checks (no finding)

- **RequestSchema** (`solve.ts:78-80`): `priority` is an `int` from 0 to 5 and optional, `essential` is a boolean and optional,
  and the schema stays `.strict()`. That rejects 6, −1, 2.5, NaN, Infinity, `null`, `'yes'` and unknown keys as `INVALID_DOCUMENT`,
  and the test covers 6/−1/2.5/'yes'/unknown key. No solver code reads the raw fields (grep: only `importance.ts` and
  `keepWithImportance`). The four E9 fixtures with fields set solve byte-identical. The existing comparators named `priority` in
  `solve.ts:1207-1230` do not read `r.priority`.
- **Live INVALID_INPUT risk:** every API priority source is an integer from 1 to 5 (brief `z.literal([1..5])`, `stages/brief.ts:13`;
  `slots.ts:103,111`; `pinned.ts:26` = 5). A moved item is sent as 5. The density drop's priority 0 never reaches translate. So no
  live request can fail the new schema.
- **`importanceOfInstance`** (`pipeline.ts:232-234`): `inst.keep` = `mustHave || pinned || pinnedProductId` (`:733`), and a moved
  item gives `keep: true` (`:744`) plus `!!moved`, sent as `{5, true}`. Matches spec 3.1. `Instance` and the density drop are
  unchanged.
- **E9g headboards:** headboards that yield are removed from `instances` before A5 and translate (`pipeline.ts:804-808`, both
  the `roomFull` filter and the `headboards` filter). The `solve` closure reads the reassigned `instances`, so a headboard never
  gets a request and never carries importance. The `priority: 0` at `:783` is density-drop input only.
- **Fallback without importance:** `keepWithImportance` falls back to `keepNoLossRetry`, not to the all-essential default. That is
  safer for any caller that skips `hasImportance`. Accept.
- **`counts(input, result)` signature:** fine. It needs the request map, and it skips placed scene items that are not requests.
- **Neutral tie semantics** ("equal count, no essential lost"): correct, and in production equivalent to the old `>=` (finding 1).
- **Manifest importance derived from contents:** fine, and more honest than deriving it from the version. See finding 4 for the
  read side.
- **Capture v2 / version mixing:** `version` is in `SAME`, a capture must match its manifest's version, and an unknown version
  throws. v1 is read as `none` and still replays byte-identical. The test covers mixing in the v2-then-v1 order, which exercises
  the `SAME` check.
- **Determinism / order independence:** `importanceOf` is a keyed Map, and `keepWithImportance` and `keepLayoutSolve` use sets
  and counts only, so the result does not depend on request or placed order. `counts` iterates placed items but only sums. All of
  them are pure.
- **Tests assert what they claim**, with one gap (finding 1: no case where the two rules disagree on a net-gain repair). The
  neutral-round tie cases use non-empty `best`, which production never produces. They are fine as unit tests of the helper. The
  translate test proves the curtain went through the code-placed push by checking that `perde` is absent from the A5 request.
- `apps/api/test/live/eval/judge-history/` is untracked and not part of E10a1. Per spec 11, it is committed with E10a2, so keep
  it out of this commit.

## Review fixes (implementer, 2026-10-31)

Orchestrator decision: adopt the narrowed rule of finding 1. Applied:

1. **Finding 1.** `keepLayoutSolve` (`pipeline.ts`) now follows the sketch. With importance, a solve that loses an essential is
   rejected. One that gains an essential goes through `keepWithImportance` (side-on cap, essential drift veto). Anything else uses
   the old count (`>` repair, `>=` neutral). The E9 no-loss rule no longer applies to the repair round. New `pipeline.spec.ts`
   cases:
   - `'e','o2','o3'` over `'e','o1'` (net gain, one non-essential dropped): kept.
   - A non-essential FLOOR root traded for two items (`'o2','o3'` over `'o1'`): kept.
   - An essential lost (`'o1','o2','o3'` over `'e'`): rejected.
   - An essential gained at a lower total (`'e'` over `'o1','o2','o3'`): kept.
   - An essential gain with two more items side-on to their named wall than added: rejected.
2. **Finding 2.** Spec 4.2.3 is rewritten to the committed rule: the choice differs from a raw count only when an essential is
   lost or gained.
3. **Finding 3.** Spec 3.2 now says the helpers are exported from `layout/index.ts`, and so from the package index, while
   `keepNoLossRetry` and `pinnedDrift` stay test-only. The names `counts` and `better` are kept, as the spec names them.
4. **Finding 4.** `loadCorpus` derives importance from the loaded captures (`hasImportance`) and refuses a manifest whose
   `importance` disagrees ("manifest importance none, its captures captured"). It is tested.
5. **Finding 5.** `writeManifest` parses a capture only after its cell is found, so orphans are not parsed again.
6. **Finding 6.** `counts` rounds and clamps the priority. It is tested with 3.6 and 9.
7. **Finding 7.** A capture whose version differs from its manifest's version is now refused with
   "capture … is version 1, its manifest version 2". It is tested.

Re-run:
- scene-engine `vitest`: 48 files, 849 passed. One assertion was added to an existing test, so the count is unchanged.
- `tsc`: clean for scene-engine and for the API.
- The dist was rebuilt.
- API `vitest run src/ai`: 44 files, 776 passed.
- `layout-replay e9e-ta e9e-tb e9e-v e9e-hs --gate --expect-identical`: 495/495 byte-identical, 495/495 deterministic, exit 0
  (dist sha256 `0cbe47eb17ba6dd8`).
