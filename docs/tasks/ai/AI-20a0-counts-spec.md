# AI-20a0: larger counts and repeated categories (spec, rev 2)

Status: rev 2 after the architect review (section 5 overrides the sections above where they differ). Branch `feature/ai-assistant`, HEAD `25690b71`. Plan: `AI-20-architect-agent-plan.md` §7 (owner
answers 2026-11-03, D4): keep "never plan a category already in the room" for Step 1, BUT serve larger rooms: more than 8 identical
items (8+ dining chairs), several tables / coffee tables per room, and let an existing category be planned again when the brief
clearly asks for more (e.g. chairs for a new table).

## 1. Today (verified in code)

| # | Where | Today | Effect |
|---|---|---|---|
| C1 | `stages/brief.ts:12` `BriefSlotSchema.count` | `z.literal([1..8])` | The model cannot ask for 9+ identical items in one slot. |
| C2 | `slots.ts:237` duplicate merge (same `category|target|accent` key) | `Math.min(8, existing.count + draft.count)` | Two brief slots of the same category (e.g. 6 + 4 `sandalye`) collapse to 8; the cut is silent (no `unplaced` row). |
| C3 | `stages/brief.ts:171-173` prompt | "Never plan a category the user already has in the room ("existing") or has pinned"; "count ... (1 to 8)"; "named ... not one they already have in existing" | A room with 4 chairs and a request "6 kişilik yeni yemek masası" cannot get 2 more chairs for the new table. |
| C4 | Groups (`scene-engine/layout/groups.ts`) | Every dining/meeting table, sofa, bed and desk is its own group anchor; dining seats have no capacity limit (`Infinity`); a seating group takes one coffee table | Several tables already work in the engine. A second coffee table with one sofa joins no group and is placed as a free item (no change in this spec). |
| C5 | Relations chunks (`relation-chunks.ts`) | `CHUNK_MAX_ITEMS` 20; "a slot never splits" | A slot count above 20 would overfill a chunk. |
| C6 | Item ceiling | `AI_MAX_NEW_ITEMS` 50, `MAX_BRIEF_SLOTS` 30, `MAX_EXPANDED_SLOTS` 50, `TOO_MANY_ITEMS` 64 | Unchanged; they bound the total, whatever the per-slot count. |

The merge itself already gives "several tables" (two `sehpa` brief slots become one slot with count 2, the same product twice). There
is no code rule that keeps a table category at count 1. What blocks the owner's examples is the 8 cap (C1/C2) and the prompt (C3).

## 2. Changes

### 2.1 Count cap 8 -> 16 (one constant)

- `slots.ts`: `export const MAX_SLOT_COUNT = 16` (doc comment with the reasons below). The merge becomes
  `Math.min(MAX_SLOT_COUNT, existing.count + draft.count)`.
- `brief.ts`: `count: z.literal(SLOT_COUNTS)` where `SLOT_COUNTS = [1..16]` is built from `MAX_SLOT_COUNT` (a `const` tuple, so the
  provider schema stays a plain `enum` of integers: no union, no min/max; the union/optional counts are unchanged and pinned by the
  existing `provider-schema`/stages tests).
- A merged count above 16 is no longer cut silently: each instance over the cap is reported as an `unplaced` row with reason
  `QUOTA_ITEMS` (the existing code for "the plan's item limit"; no new code, so no web/i18n change). Today's silent 8-cut is the bug
  this fixes on the way.

Why 16 and not more:
- **Room need.** The largest common dining tables seat 10-12 (14 with end chairs), meeting tables 12-16. 16 covers the owner's
  "8+ dining chairs" with margin. More than 16 identical items in one slot is a hall or an office floor, outside what one room
  proposal designs today.
- **Chunks.** A slot never splits across relations chunks (`CHUNK_MAX_ITEMS` 20). 16 chairs + their table + a rug (18) still fit in
  one chunk; 20+ would force an overfull chunk.
- **Totals.** `AI_MAX_NEW_ITEMS` 50 and the plan quota still bound the sum (`planSlots` quota trim, unchanged). The room capacity
  guide (`capacity.floorItems` = usable m² / 2.5) and the density cap still keep small rooms honest; 16 chairs need ≥ ~40 m² usable
  by that guide, so the model is steered away in normal rooms.
- **Solver time.** AI-17 measured the solver with up to 50-64 requests (perf test 64 items < 15 s, budgeted search). Per-slot count
  does not change the total request bound.
- **Schema.** A 16-value integer enum is a plain `enum` (the AI-04 limits concern unions, min/max, maxItems and optional props, not
  enum length). The brief schema stays at 0 unions / 0 optional.

### 2.2 Prompt (`briefPrefix`, brief cache miss once, accepted by the owner)

Replace the two rules:

- C3 rule 1 becomes: *"Choose categories only from the CATEGORIES list, and only categories that make sense for the room and the
  brief. Never plan a category the user has pinned ("pinned"). Do not plan a category the user already has in the room ("existing"),
  except when the user clearly asks for more of it or for something that needs more of it (for example chairs for a new or larger
  dining table, a second coffee table for a second seating group); then plan only the additional items, not the ones already
  there."*
- C3 rule 2 becomes: *"\"count\" is the number of identical items (1 to 16). A large room may need several of one category: use
  count for them (for example 10 chairs around a long dining table, two coffee tables for two seating groups, two dining tables). ..."*
  (the priority/mustHave sentence is unchanged).
- The `named` rule: "(not one they already have in "existing" ..." becomes "(including more of a category already in "existing"
  when the user asks for more of it; not one they only already have, and not one they reject)".

Nothing else in the prefix changes. The stages prefix snapshot is updated; `config-hash` changes, so eval `AI_EVAL_REUSE_BRIEF`
misses once (accepted).

### 2.3 Not changed (deliberately)

- The merge key: two slots of the same category still merge into one slot (one product, count instances). "Several tables" = count.
  Distinct products for the same category (a big table and a small round one) would need separate slots and is left to the agent.
- The engine (groups, solver): no change, so `layout-replay.ts e10e-ta e10e-tb e10e-v e10e-hs --gate` stays byte-identical to its
  last run (the replay re-solves captured solver inputs; `planSlots` is not in that path). Known engine behaviour, recorded only: kind-
  table dining seats without a model edge all join the largest table (capacity `Infinity`); A5 normally ties chairs to their table.
- `remapSofa` keeps "1 kanepe + count-1 koltuk"; its cast stays valid under the wider literal.
- `AI_MAX_NEW_ITEMS`, slot caps, `TOO_MANY_ITEMS`, token caps, cost cap: unchanged (a count rise does not add slots or A4 rows; A5
  rows grow per instance and are already scaled with the item count since AI-17).

## 3. Tests

- `slots.spec.ts`: a slot of count 12 parses and plans 12; two `sandalye` slots 10 + 10 merge to 16 with 4 `QUOTA_ITEMS` dropped rows;
  two `sehpa` slots merge to count 2; the AI_MAX_NEW_ITEMS trim still applies with counts > 8.
- `stages.spec.ts`: brief schema accepts 16 and rejects 17 and 0; provider schema `count` is an integer enum of 16 values with the
  same union/optional counts; prefix snapshot updated (the diff is exactly the three rules).
- Contract: an old brief (counts ≤ 8) still parses (literal superset).

## 4. Validation

- api `vitest run` + `tsc --noEmit`; scene-engine and web suites unchanged but run once at the end of AI-20a0.
- `layout-replay.ts e10e-ta e10e-tb e10e-v e10e-hs --gate` must pass (deterministic, essentials lost 0); e9c0 informative.
- No live run in this part (the brief change is exercised by AI-20c's live cells: a dining cell asks for 10 chairs).

## 5. Rev 2: architect review (approve with changes) and how it is addressed

1. **Overflow rows emitted after the room checks.** The merge only records the uncapped sum; after the drafts loop, each kept item
   slot (not `perde`, whose count is re-derived per bare window and clamped with `ONE_CURTAIN_PER_WINDOW`; not a door/window, whose
   count is expanded per opening or silently omitted) reports `sum - 16` `QUOTA_ITEMS` rows. Tests for both exclusions.
2. **One row per instance** follows the `ONE_CURTAIN_PER_WINDOW` precedent (one row per instance not planned). The rows are minted
   after the room-check rejects of the same loop and before the slot cap; the order is pinned in a test.
3. **Replay gate.** The `--gate` run (`e10e-ta/tb/v/hs`) re-solves captured solver inputs and does not call `planSlots`. The density /
   importance arms re-plan cached briefs from the frozen `brief-index.manifest.json` (1412 files). Offline scan of the whole brief
   cache (1964 briefs): 3 briefs merge a category above 8 (to 10); **none of them is in the frozen manifest**, so the density and
   importance arms are unchanged. `replay-ai.ts` scoring of old runs re-plans with the new cap; those 3 briefs would now plan 10.
4. **Prompt exception narrowed**: only when the user *explicitly* asks for more of an existing category, or for an additional or
   larger table or seating group that needs more of it (worked example: "8 kişilik yeni yemek masası" with 4 chairs in the room → the
   table and the 4 missing chairs), plus the negative rule "Replacing, restyling or renewing an item never adds more of a category
   already in existing". AI-20c gets a negative furnished cell (existing chairs; brief asks only to renew the table) and reports how
   often an existing category is re-planned.
5. **Coffee-table example dropped** (one coffee table per seating group in `groups.ts`); the count example is now "10 chairs around a
   long dining table, or two dining tables".

Also noted: the brief cache key includes the schema, so the enum change alone already misses the cache once. `remapSofa` with
`koltuk ×16` gives 1 sofa + 15 armchairs (unchanged behaviour, the capacity guide and density cap still apply). A 16-chair named
slot in a small room is not reduced by the density drop (named/mustHave units are not droppable); the solver leaves what does not
fit as honest `unplaced` rows.

## 6. Code review (approve; 1 should-fix, nits)

- Should-fix done: the worked example now says "in a room with 4 chairs and no dining table" (it no longer contradicts "replacing
  never adds more"). AI-20c adds the matching negative cell (existing 4-seat table + "8 kişilik masa istiyorum").
- Accepted and documented: an overflowing merged slot that is later cut by `TOO_MANY_SLOTS` or the quota keeps its `16 → sum`
  overflow rows plus the slot's own row (both are true: the instances over 16 were never plannable). A quota trim of a mustHave
  count stays silent as before (pre-existing behaviour, unchanged here); only the merge overflow is new and reported.
- Stale comment and test title fixed. AI-20c metric: share of briefs with a count > 8 when the user gave no number.
