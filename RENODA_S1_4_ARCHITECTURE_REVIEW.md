# Renoda S1.4: canonical intent architecture review

2026-12-04. This is a read-only review of the S1.3 working tree. No code was changed, no paid calls were made, and no broad test runs were done.

Paths below are relative to `apps/api/src/ai`, except the `packages/…` engine paths and the `web/…` paths, which are relative to `apps/` (so `web/…` means `apps/web/…`).

## 1. Current data flow of a targeted move
`[I]` marks each point where the user's intent is interpreted.

1. **Chat model (Sonnet) [I1]** calls `propose_rearrange` (`chat/design-tools.ts:43-62`).
   - It sends `moveTargets`, `moveReference(s)`, `keepTargets`, `followUp` and a free-text `note`.
   - **A first-turn destination (closer / 10 cm / left / between) exists only inside `note`**: the tool has no field for it.
2. **`destinationHint` is built only for follow-ups**, deterministically from the last applied operation (`design-tools.ts:351-363`, `propose/interaction-context.ts:157-189`).
   - The tool resolves the descriptors to IDs (`design-tools.ts:382-425`).
   - A regex `betweenBrief(note)` **[I2]** forces two references (`:429`).
   - The card is emitted at `:436-437`.
3. **Web → propose request.** `useChatPlacement.tsx:321-322` and `web/src/editor/ai/ai.api.ts:136`. The brief sent is the chat model's `note`.
4. **Service.** `propose/propose.service.ts:99-110,140` validates and hashes the hint.
5. **Pipeline, targeted branch** (`propose/pipeline.ts`):
   - The group generators are skipped (`:1448-1450`).
   - `betweenReferenceCheck` regex **[I3]** (`:2486`).
   - **A5 relations model (Haiku) [I4]** turns the note back into destination clauses plus facing/zone/etc. (`:2517`; prompt `propose/stages/relations.ts:406`).
   - `primeIntentSafety` → `analyseBrief` regex clause analyser **[I5]** (`:2542`).
   - The hint replaces A5's clause via `withDestination` (`:2546-2560`, `propose/targeted-move.ts:75-80`).
   - `assessTargetedIntent` (`:2556`), then `numericMovementCheck` and `betweenAnswerCheck` regex validators **[I6]** (`:2576-2578`).
   - Translate (`:2797-2850`), then solve (`:2637`). A repair call runs only on failure (`:2650+`).
6. **Engine.**
   - The candidate pool sets `targetRelations` (`propose/candidate-pool.ts:473-479`).
   - The hierarchical optimizer generates destination candidates (`packages/scene-engine/src/layout/search/optimizer.ts:197-215` → `packages/scene-engine/src/layout/graph/intent.ts:338` `destinationOffsets`).
   - The objective scores them (`intent.ts:194` `evaluateDestination`, `packages/scene-engine/src/layout/graph/objective.ts:386-402`).
   - `negatedMoveBrief` regex **[I7]** (`candidate-pool.ts:200`).
7. **Final checks.** `enforceTargetedLock` (`pipeline.ts:844`), `finalProhibitionBreach` (`:859`), recovery (`:870`).

**Result: the user's intent is interpreted by two LLMs and five regex steps.** The chat model understands the request but emits only prose (`note`). A5 then re-reads that prose.

**Critical finding (verified):**
- The legacy solver never reads `destination` (`packages/scene-engine/src/layout/solve.ts`, `candidates.ts` and `scoring.ts` have no reference to it).
- Destinations are realised only by the hierarchical optimizer. That needs `AI_HIERARCHICAL_LAYOUT=experimental`, which the env schema forbids in production (`config/env.schema.ts:300-301`), and its default is `off`.
- **So in production a targeted destination, whether from A5 or from a hint, is not executed at all.** Every S1.1–S1.3 result was measured in dev/bench with the experimental optimizer.

## 2. Root causes of the task-completion regression
1. **No canonical first-turn intent.** The chat model knows "closer, a little, to the TV" but cannot express it structurally. The only path to movement is A5 re-interpreting the note.
2. **A5 is the single point of failure for completion.** When A5 is silent, zone-only, wrong, trimmed or times out, S1.3 correctly no longer substitutes regex movement, so the result is `MISSING_DESTINATION`.
   - Live data: relations raw accuracy was 13/16, with one omitted destination, one wrong amount and one 30 s timeout.
   - The 17 regressed RenodaBench cases are exactly the cases where the scripted A5 answer lacked a destination clause and the old regex fallback supplied it.
3. **A5 can override or contradict explicit intent:**
   - Without a hint, A5's positional fields (zone, beside, …) stay next to its destination and can make it unsatisfiable (`intent.ts:194` scores every field).
   - A numeric brief bypasses the hint and uses A5's clause (`pipeline.ts:2546`).
   - The repair merge replaces an authoritative destination (`:2682`).
   - The neutralise step drops it (`:2694-2700`).
   - The tolerant parser silently trims an inconsistent clause (`stages/relations.ts:129-150`).
4. **Regex validators veto structured intent.** `assessTargetedIntent`, `numericMovementCheck` and the between checks run on the note even when a valid structured clause exists.
5. **Production gap (above).** Even a correct clause only moves furniture in experimental mode.

## 3. Feasibility of direct targeted execution
**Feasible for fully specified targeted moves.** All of these are expressible with the existing `DestinationSchema` (`packages/scene-engine/src/layout/relations.ts:69-84`):
- closer and farther (with amount);
- near;
- distance;
- displacement in the view, world or reference frame;
- between;
- centeredOn an item or a zone.

**Without A5 everything except provenance is still available:**
- `evaluateDestination` and `destinationOffsets` read only `targetRelations` plus the baseline (`intent.ts:167,196,339`). A deterministic relation `{item, destination:[clause]}` is sufficient.
- `buildRelationGraph` treats relations as optional (`graph.ts:169`). A5 only adds binding evidence (`bind.ts:169-188`).
- These are A5-independent: locks, prohibition checks, the validation BLOCK/unreachable checks, `DESIGN_STANDARDS`, the quality gate and the intentOutcome measures.
- **Precedent:** the pipeline already skips A5 with an empty parse in four cases (`pipeline.ts:2503-2515`): replay, pre-recovery, no instances, lazy.

**A5 is genuinely needed only for free-text placement without a structured equivalent:**
- "in the corner";
- "next to the window and facing the sofa";
- "on the table";
- "under the window";
- compound or style requests.

## 4. Proposed minimal implementation (reuse, no parallel engine)
1. **One canonical intent field on the chat tool.**
   - Add `destination` to `propose_rearrange`. Use `makeDestinationSchema` (`relations.ts:69`) with slot references `ref1`/`ref2`, mapped to the IDs resolved from `moveReference(s)`. The model never picks IDs.
   - Validate with `destinationInconsistency` (`relations.ts:54`). A missing slot or reference gives a tool error, and the model asks the user.
   - Widen `DestinationHint` to the full destination union (distance, between, centeredOn item/zone) throughout: targeted-move.ts, DTO, input hash, chat events, web card/body. It is one structure; `followUp` becomes sugar that fills it from the last applied operation.
2. **Authority rule in the pipeline:**
   - **Canonical present → skip A5** (`a5 = EMPTY`, like the existing skip paths). The relation is `{item, destination:[canonical]}`.
   - **Canonical absent → call A5 as today.** Its clause is used only if it passes validation, and it never overrides a canonical clause.
   - A5 positional extras are allowed only when no canonical clause exists for the item.
   - The repair merge and neutralise steps must preserve the canonical clause.
3. **Regex analysers become veto-only safety nets.**
   - Keep stop/keep cues and prohibitions (they can only block).
   - Do not run "missing or contradictory clause" checks against a valid canonical clause.
   - Validate numeric quantities against the structured `distanceM`, not by re-parsing the note.
   - Prefer `keepTargets` for object-specific prohibitions.
4. **Production execution (needs an owner decision).** Make destinations executable outside the experimental optimizer. The minimal option:
   - a **targeted executor** that reuses `destinationOffsets`, the validator and `evaluateDestination` / the objective over the baseline plus the generated offsets for the target items only (all others are locked anyway);
   - behind its own flag (`off | shadow | on`, default `off`), so it can be enabled for targeted mode without enabling the full hierarchical search.
5. **Recovery without unauthorized movement:**
   - canonical invalid or contradictory → tool error, and the model asks;
   - no canonical and A5 silent → `MISSING_DESTINATION`, as today;
   - stop/keep cue → no movement.

## 5. Expected impact
| Aspect | Effect |
|---|---|
| Latency | Skipping A5 on fully specified moves saves about **2–3.4 s median** (A5 p50 2.1–2.7 s; mean 3.4 s excluding the timeout). It also removes A5's timeout class (1 of 16 in the baseline). |
| Cost | Saves about USD 0.0003–0.0008 per move, roughly 6 % of the chat call (USD 0.0065–0.0092). Minor. |
| Reliability | Completion depends on one interpreter (the chat model). Its live structural accuracy was 7/8 on the baseline and 5/5 on the held-out set, against relations 13/16. Fewer interpretation steps means fewer contradiction paths. Unauthorized movement stays impossible: canonical intent is positive authorization, and the vetoes remain. |
| Expected recovery of the 17 regressed cases | **15 succeed** with a scripted canonical destination (closer/farther with amounts, view displacements, paraphrases). The zone-override case's `LAYOUT_INTENT_FALLBACK` expectation changes. **2 stay recovery**, correctly: `unresolved-reference` (no reference) and `view-right-no-heading-fallback` (no heading). |
| Capture `193068e6` | Regains the 0.10 m move with `closer(tv, little)`. The brief's "keep between sofa and TV" half needs a between plus closer compound, so treat it as semi-ambiguous. |

## 6. Risks and acceptance tests
**Risks:**
- **Chat-model errors become authoritative.** A wrong structured destination is executed. Mitigations: deterministic validation (references resolved, numeric consistency against structured fields, frame needs a heading), vetoes, and the partial or reduced preview.
- **Provider schema size.** The tool is loose, with a raised optional-parameter ceiling (`design-tools.ts:159-160`). Prefer a flat destination object.
- **Free-text placements still need A5.** Keep that path, and make sure A5 cannot override a canonical clause.
- **Production executor flag.** Wrong defaults could change live behaviour, so start in shadow mode.

**Acceptance tests (scripted, no paid calls):**
1. The 15 regressed cases pass with a canonical destination and **no A5 call** (call counter = 0). The 2 recovery cases still recover.
2. Precedence: canonical plus a contradictory A5 answer, repair and neutralise paths. The canonical clause wins, and A5 extras are dropped.
3. A free-text placement with no canonical clause still uses A5. A model-silent answer gives `MISSING_DESTINATION`, with zero movement.
4. Zero prohibited movement across all RenodaBench cases, including multi-turn, keepTargets and stop cues.
5. The capture replay with a canonical `closer(tv, little)` moves about 0.10 m toward the TV, and all 24 locks hold.
6. The production path: with the targeted-executor flag on and `AI_HIERARCHICAL_LAYOUT=off`, destinations execute. With it off, today's behaviour is unchanged.
7. A follow-up and a first-turn request produce identical canonical structures.

**Housekeeping:** remove the stray untracked `apps/api/test/placement-bench/renoda-bench/targeted-intent.spec.ts.bak`.
