# AI-07 E8 independent review (brief list trim + larger brief tokens)

Scope: uncommitted E8 on `feature/ai-assistant` (HEAD f9606674): `stages/brief.ts`, `pipeline.ts`, `ai.types.ts`,
`stages.spec.ts`, `pipeline.spec.ts`, `eval-run-cell.spec.ts`. Reviewer: Claude code-review sub-agent, 2026-10-30.

Evidence: `pnpm --config.verify-deps-before-run=false --filter @keyif/api exec vitest run src/ai` -> 42 files, 701 tests passed.

## Verdict

**Approve with required changes (R1, R2) before the E8 eval run is trusted.** The production change is sound: the trim is
deterministic, cannot break slot-id minting, mustHave semantics, the item quota or budget-share normalisation, and the cost
increase is small. But the eval harness rebuilds the slot plan from the *untrimmed* brief (R1), which corrupts exactly the
cells E8 is meant to fix, and trimmed slots disappear silently from the user's unplaced list (R2).

## What is good

- Moving list bounds out of zod is the correct reading of review rule M4: `provider-schema.ts` strips `maxItems`/`minItems`,
  so the model never sees the bound and a 21st slot used to fail the whole brief (`slots:too_big:array`).
- `trimBrief` is pure and deterministic: comparator is total (mustHave, priority desc where 5 = essential, then index), kept
  slots retain model order, idempotent (tested). Dedup of style/accents via `Set` keeps first occurrence.
- Observer call is wrapped in try/catch and carries counts only (privacy-safe, matches the E6b observer pattern).

## Required

**R1 (blocker for eval validity) - harness plans from the untrimmed brief.** `test/live/eval/replay-ai.ts:109,117` stores
`request.parse(...)` output (untrimmed) in `replay.brief`, and `test/live/eval/run-cell.ts:125` rebuilds
`planSlots({ brief: replay.brief, ... })` "rather than taken on trust". With >20 slots, the rebuilt plan's `s1..sN` ids and
quota drops differ from the pipeline's, so `recorder.forSlot(slotId)`, `eligible`, coverage, unplaced view and NO_MATCH
causes are attributed to the wrong slots. Fix: `planSlots({ brief: trimBrief(replay.brief).brief, ... })` (or record the
trimmed brief via the observer), plus a run-cell spec with a 22-slot brief asserting the rebuilt plan ids equal core's.

**R2 (honesty) - trimmed slots vanish without a reason.** Every other server cut (`planSlots` quota, `NO_WINDOW`,
`NO_WALL`, `MAX_EXPANDED_SLOTS`) lands in `plan.dropped` and reaches the user as unplaced with `QUOTA_ITEMS`; slots cut by
`trimBrief` are only counted to the eval observer. A user who asked for many things sees them silently missing. Suggest:
have `trimBrief` return the cut slots and append them to `plan.dropped` as `QUOTA_ITEMS` (ids minted after kept, as
`planSlots` already does for dropped), or apply the 20-cap inside `planSlots` after the pinned filter and merge (see S1),
which gives that for free. Style/accents trimming need not surface (no user-visible loss; dedup is lossless).

## Suggestions

**S1 - trim runs before pinned filter and duplicate merge.** `planSlots` skips pinned categories and merges same
`category|target|accent` drafts. Trimming first means (a) a pinned-category slot can occupy one of the 20 places and then be
discarded, pushing out a real slot; (b) four separate `sandalye x1` entries count as four places, and cutting one silently
lowers the merged count. Capping drafts after pinned/merge in `planSlots` avoids both and unifies R2. Rare in practice
(>20 slots only), so not a blocker if R1/R2 are done.

**S2 - wall-time worst case grows.** Worst brief path is now truncation at 3072 + retry at 4096 = 7168 output tokens
(was 2048 + 3072 = 5120). At typical Haiku decode speeds that is a large slice of the 60 s `deadlineMs`, and `stageMinMs`
(10 s) may then refuse selection -> DEADLINE instead of the old RETRIES/truncation outcome. Normal path gets faster (fewer
retries). Please report brief p50/p95 latency and output tokens in the E8 results, and count DEADLINE outcomes vs E7b.

**S3 - eval cache invalidation / pairing.** `briefCacheKey` hashes `firstMaxTokens` (2048 -> 3072) and `retryMaxTokens`
(`AI_TOKEN_CAPS.brief` 3072 -> 4096); the provider schema hash is likely unchanged (maxItems already stripped). So every brief
cache entry misses: with `AI_EVAL_REUSE_BRIEF=1` all briefs are re-bought live, and E8 vs E7b is not paired on identical
briefs, so part of any delta is brief sampling variance. State this in the E8 result note (or run a paired comparison by
replaying old cached briefs through `trimBrief` for the parse-success part; truncation part needs live calls).

**S4 - tests.** Unit coverage of `trimBrief` is good (order, ties, mustHave over priority, idempotence, dedup). Missing:
>20 mustHave slots (cap still holds, lowest-priority mustHave cut), and the R1 harness test. The pipeline test asserts the
observer counts and no retry; consider also asserting `plan`/unplaced reflects the cut once R2 lands.

## Checked, no issue

- **Slot ids**: minted in `planSlots` from the kept list (`s${i+1}`), dropped ids after kept; trimming upstream cannot
  create gaps or collisions.
- **mustHave**: kept first; `planSlots` quota still removes non-mustHave first, then trims counts. A >20 mustHave brief keeps
  the 20 highest-priority mustHaves (acceptable; `MAX_BRIEF_ITEMS`/`maxNewItems` would cut further anyway).
- **Budget**: `normaliseShare(brief.budgetShare)` is independent of slots; layer budgets derive from kept slots only.
- **Cost cap**: rates 0.1/0.5 micro-USD per in/out token. Brief worst first 1,896, retry 2,408 micro-USD (+512 each vs
  before). All-worst path (brief + retry + selection + relations + repair) ~11.2k < 20k cap; no new COST_CAP risk.
- **Token cap guard**: `ai.client.ts:60` rejects `maxTokens > AI_TOKEN_CAPS[feature]`; retry 4096 = cap, consistent.
- Nit: `style` keeps `.min(1)` while `minItems` is also stripped; an empty style list still fails the brief (pre-existing,
  could default to the first vocabulary style in `trimBrief` under the same M4 reasoning).
