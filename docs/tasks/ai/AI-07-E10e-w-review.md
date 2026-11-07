# AI-07 E10e-w1 — independent code review

**Scope:** the uncommitted w1 diff on `feature/ai-assistant` (17 modified files; spec `AI-07-E10e-w-spec.md`, architect
review `AI-07-E10e-w-spec-review.md`, validation `AI-07-E10e-w-validation.md`). Reviewed 2026-11-01. Read-only, $0, no
provider call, the API key was not read, nothing under `apps/api/test/live/eval/out/` was touched.

**Not in scope:** `apps/api/test/live/eval/opening-probe.live.ts`. It is untracked and appeared at 19:42, during this
review. It is the paid F2 probe. It is not part of the w1 diff and needs its own review before it runs (see F6).

## Verdict

**Approve. No blockers. Low findings may be fixed before commit or recorded as follow-ups.**

- The rule is correct on every production path I traced.
- Determinism and order independence hold.
- The changed test expectations are real consequences of the change. They do not hide a bug.
- The contract JSON is byte-identical.
- Tests and the typecheck are green (evidence below).

## Checks run (evidence)

| check | result |
| --- | --- |
| `apps/api`: `pnpm --config.verify-deps-before-run=false exec vitest run` | **105 files, 1482 tests passed**; `grep -ci failed` on the log = 0; exit 0 |
| `apps/api`: `tsc --noEmit -p tsconfig.json` (includes `src/**` and `test/**`) | exit 0, no output |
| contract fixture | no `*.json` in `git diff`/`git status`. `contract-fixture.spec.ts:20` asserts the committed file byte for byte, and it passes without `UPDATE` |
| `OPENING_WORDS` sample (node) | see F1 |

Logs: `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/c64d75fc-c2ba-43ae-a70f-78a4fe4fef33/scratchpad/e10ew-review/vitest.log`,
`.../e10ew-review/tsc.log`.

## Path coverage (correctness)

| path | how w1 treats it | ok |
| --- | --- | --- |
| FULL_ROOM / PICK_ONLY | `planSlots` is called once, at `pipeline.ts:381`, with the default `NAMED_ONLY`. The pipeline has no other `planSlots` call and no re-plan on retries. | yes |
| PLACE_ONLY | No brief and no plan. The empty `SlotPlan` carries `omittedOpenings: 0`, and the log sits inside `mode !== 'PLACE_ONLY'`. | yes |
| pinned door/window product | `slots.ts:108` skips the pinned category before the merge, so it is not counted as omitted. The pinned product is its own `p<i>` slot. | yes (test is weak, F3) |
| existing openings / `scene.openings` | Not slots. `compose.ts:39-43` only rewrites an opening that has a pick, so existing finishes stay. | yes |
| duplicate merge | The key for an opening is `category\|\|false`, so there is one draft per category. `named` is ORed (`slots.ts:133`) before the rule (`:150`), so the result does not depend on order. Tested. | yes |
| cap / quota / ids / expansion | The rule runs before `NO_WINDOW`, `MAX_BRIEF_SLOTS`, the quota, id minting (`kept`-based) and the dropped-id counter (`kept.length + 1`). Omitted slots take no seat and no id. | yes |
| budget shares | `unitBudgets` (`budget.ts:122-127`) renormalises over the layers that are present, so the openings share flows to the remaining layers. Tested. | yes |
| receipt replay | `propose.service.ts:166-172` returns the stored proposal as it is. There is no re-plan, so old receipts keep their opening slots. This is correct, because the user received them. | yes |
| "başka öner" (`alternatives.service.ts`) | Does not call `planSlots`. It keys on the stored slot (`:57`, `:109-115`). An opening slot from an older proposal can still be rerolled. That is correct. | yes |
| E6f resize suggestions | They come from `plan.slots` (`pipeline.ts:546`). No omitted slot means no suggestion. Tested in both modes. | yes |
| legacy briefs without `named` | They read false and are omitted. This is accepted risk 3 in the spec and is tested. | yes |
| eval scorer (`run-cell.ts:152`) | Uses the default `NAMED_ONLY`, the same as the pipeline it scores. Consistent. | yes |
| `isOpeningCategory` | Built on `layerOf`, which hard-codes `kapi`/`pencere`. The helper test pins `CATEGORY_SLUGS.filter(isOpeningCategory)` to exactly those two. The expansion kind comes from `d.layer`. | yes |

## Changed expectations: are they legitimate?

1. **`belowMin` band min 85 000 → 88 000** (`pipeline.spec.ts`).
   - Legitimate. The fixture door is now `named`, so it is `mustHave` (E10e-b). Before, it was shed `OVER_BUDGET`; now it is
     kept at the cheapest door (`İç Kapı Beyaz`, 9 500, `world.ts:73`).
   - 77 882.4 + 9 500 = 87 382.4, which is above 85 000. The minimum has to rise above the total for the test to still check
     `belowMin`. Its assertions (`belowMin`, no upgrades) are unchanged.
2. **eval-render snapshot.**
   - The total changes by exactly +9 500 and the `kapi OVER_BUDGET` line goes. Every `ITEMS` line is unchanged, and `hali` and
     `perde` stay `OVER_BUDGET`.
   - This is the same mechanism as point 1. It is not masking anything.
   - The only alternative, leaving the door unnamed, would also remove the line (the door would be omitted).
3. **`openings: 0`** in the E8 observer and run-cell `toEqual`. This only adds the new field.
4. **Named openings** in the contract fixture, S1 target, E6f, `slots.spec` `:56`/`:96` and `eval-score`. Each keeps its test's
   original intent (expansion, targets, the resize path, the quota) under the new rule.

## Findings

### F1 — Low — `mentionsOpening` substring matching has domain false positives
`apps/api/src/ai/propose/pipeline.ts:142` (`/(kap[ıi]|pencere|door|window)/iu`), used at `:391`.

- **Scenario:** these all return `true`:
  - "kapitone koltuk" (tufted, a common furniture term in this catalogue's domain);
  - "indoor bitki";
  - "Windows-style".
- **What is fine:**
  - Turkish upper case works: "KAPIYI DEĞİŞTİR" returns `true`.
  - The flag only feeds monitoring, so nothing breaks.
  - The pattern is linear (no nested quantifiers) on input of at most 6 000 characters, so it is cheap and has no ReDoS risk.
  - No text is logged. The line has `code`, `count` and a boolean only, with no user id, design id or text.
- **Why it matters:** the flag exists to estimate missed requests ("mentioned but omitted"). Inflated positives make that
  monitoring signal noisier.
- **Fix:** anchor on a letter boundary, because JS `\b` is ASCII-only even with `u`. For example:
  `/(?<!\p{L})(kap[ıi](?!t)|pencere|doors?|windows?)(?!\p{L})/iu`, with Turkish suffixes allowed for the first two:
  `/(?<!\p{L})(kap[ıi](?!t)\p{L}*|pencere\p{L}*|doors?(?!\p{L})|windows?(?!\p{L}))/iu`.
  Alternatively, accept and document the approximation. Add 3-4 sample strings to a unit test either way.

### F2 — Low — the legacy-match counter is never surfaced and counts calls, not captures
`apps/api/test/live/eval/density-sim.ts:65`, `:145-146`.

- **Scenario:**
  - `legacyMatches` and `SlotMeta.legacyOpenings` have no reader in `test/live/eval` (grep). The claim "so a fallback is never
    silent" (spec §6.4, review F1 response) holds only for ad-hoc scripts.
  - `layout-replay.ts` calls `metaOf` twice for the same capture (`:495` and `:966`). Any future printout would therefore
    double-count.
- **Fix:** either:
  - count once per capture (memoise `metaOf` by capture path, or keep a `Set` of legacy capture ids) and print the count in the
    `layout-replay` / `capacity-calibrate` summaries; or
  - reword the spec/validation to say the flag is for scripts only.

### F3 — Low — the pinned-door test does not exercise the interaction it names
`apps/api/src/ai/propose/pipeline.spec.ts:1475`.

- **Scenario:** the brief's door is already `named: true` (shared `briefOut`). The test would pass even if the opening rule ran
  before the pinned filter, or if a pinned category were counted as omitted.
- **Fix:** use a brief with an **unnamed** `kapi` plus the pinned door. Assert:
  - `out.slots` `kapi` ids `['p1']`;
  - the observed `briefTrim.openings === 0` (pinned is skipped, not omitted);
  - no `AI_OPENINGS_OMITTED` log.

### F4 — Low (informational) — `unmet` still uses the unplanned brief categories
`apps/api/src/ai/propose/pipeline.ts:1170`.

- **Scenario:** `unmetOf(brief, brief.slots.map(category))` treats an omitted `kapi` as "planned". If the model ever put "kapı"
  in `unmet` while also emitting an unnamed `kapi` slot, that unmet line would be suppressed.
- This is consistent with D1 (silent), and it is unlikely: the model does not list a category it planned as unmet. No change is
  required. Note it for w2, or pass `plan.slots` categories plus the omitted ones explicitly if D1 is ever revisited.

### F5 — Nit — log noise in unit tests
`pipeline.ts:189-191`.

- **Scenario:** a module-level `new Logger('ProposalPipeline')` prints `AI_OPENINGS_OMITTED` objects into the vitest output (seen
  in this run), and also into eval runs.
- **Fix (optional):** inject a logger through `ports`, or use `Logger.overrideLogger` in the spec setup. Not required.

### F6 — Process — an untracked paid probe appeared during the review
`apps/api/test/live/eval/opening-probe.live.ts` (untracked, created 19:42).

- It is not part of the w1 diff and was not reviewed here.
- A skim shows:
  - opt-in gating (`RUN_AI_OPENING_PROBE`, `AI_PROBE_OUT`);
  - a per-call spend cap check;
  - a prefix-hash constant;
  - slot-only output.
- It should get its own review before it runs. Decide whether it is committed with w1 or separately.

## Positives

- The rule is one line in exactly the right place: after the merge, before every counting step. The `omittedOpenings` count is
  per merged brief slot and cannot drift with the room's openings.
- `isOpeningCategory` removes the duplicated `kapi`/`pencere` literals in `isItemSlot` and the expansion. Its test pins the set.
- The `OpeningPolicy` escape hatch is used only by eval tooling. The production default cannot be overridden from the API.
- The prefix-hash gate (F4 of the architect review) protects the brief cache from accidental prompt edits.
- The dual-key `briefKeys` mirrors `planSlots`' named-after-merge semantics correctly (any slot of the category named). The
  `NAMED_ONLY`-then-`ALL` order per brief cannot mislabel a post-rule capture as legacy.
