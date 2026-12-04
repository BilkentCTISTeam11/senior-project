# Renoda S1.4: canonical intent and direct targeted execution

2026-12-04, branch `feat/ai-design-rules`.

## Status
- **Checkpoint before this work:** `4a79daab` (S1.3), local only.
- **S1.4 is uncommitted.** Nothing is pushed and no production flag is enabled.
- **No paid calls.** Evidence is deterministic tests and scripted model answers.
- **Design:** implements `RENODA_S1_4_ARCHITECTURE_REVIEW.md`.

## Implementation decisions
1. **One authoritative intent.** `propose_rearrange` accepts `destination` (max 2 flat slot clauses):
   - shape: `{kind: closer|farther|near|distance|displacement|between, ref?: ref1|ref2, otherRef?: ref2, distanceM?, direction?, frame?, amount?}`;
   - `ref1`/`ref2` are the resolved `moveReference(s)`, so the model never picks IDs;
   - the server resolves them to engine `DestinationSchema` clauses with real fixed-item IDs (`canonicalFromSlots`, `targeted-move.ts`). These clauses are `canonicalDestination`.
   - A follow-up (`followUp` from S1.3) produces the identical structure. The legacy `destinationHint` is converted with `canonicalOfHint` in `propose.service.ts`.
   - Path: card → web body → DTO (validated with `DestinationSchema`) → input hash (only when present; older hashes unchanged) → `PipelineInput.canonicalDestination`.
2. **The user's words travel separately.** `userRequest` is the user's own last chat message, carried card → DTO → pipeline and kept apart from the model's `note`. All safety vetoes run on `userRequest ?? brief`.
3. **Deterministic checks only veto.** `canonicalVeto` runs in the chat tool, and again in the pipeline because a crafted web request bypasses the tool. It never creates a clause.

   | Condition | Result |
   |---|---|
   | stop/keep cue, or a prohibition the clause violates | `PROHIBITED_BY_USER` |
   | unscoped negation | `AMBIGUOUS_INSTRUCTION` |
   | a quantity in the user's words with no metric clause | `MISSING_QUANTITY` |
   | `distanceM` that does not match the user's words (1e-6, unit-converted) | `CONTRADICTORY` |
   | reference is a move target, or rests on one | `REFERENCE_IS_TARGET` |
   | unresolved slot | `DESTINATION_SLOT_UNRESOLVED` |
   | closer + farther on one item | `DESTINATION_CONTRADICTORY` |

   With a canonical clause, `assessTargetedIntent` never raises missing, contradictory or positives-based results; it only vetoes. `MISSING_QUANTITY` was added to `SafetyRecoveryReason` (orchestrator fix; this removed a type cast).
4. **Constraints the chat tool cannot express are never dropped silently** (zones, centring, corners, facing, beside/on/under). The model either omits `destination` (A5 path) or lists them in `extraConstraints`. In both cases the request is not eligible for direct execution, so A5 runs, with the canonical clause still authoritative.
5. **Direct targeted executor** (`propose/targeted-executor.ts`). It reuses existing components; there is no new layout engine.
   - **Candidates:** the baseline plus `destinationOffsets` per target (an axis-snapped twin for `between`, a ±1/2.5 cm refinement), capped at 96; the benches use 6–16.
   - **Moving set:** only the targets and the items resting on them move; every other pose is exact.
   - **Validation:** `validateScene` plus `layoutUnreachableOpenings`.
   - **Selection:** `selectLayout` with the targeted `PreservationPolicy`, so locks and prohibitions are L2 restrictions.
   - **Outcome:** `intentOutcome` uses the S1.2 logic. A compound request is reported satisfied only when every clause verifies.
   - **Unchanged afterwards:** `enforceTargetedLock`, `finalProhibitionBreach`, recovery, partial-preview approval and undo.
6. **Canonical is authoritative on the A5 path:**
   - it replaces A5's destination;
   - A5 positional extras stay only if `evaluateDestination` shows they don't reduce satisfiability (otherwise they are dropped and traced as `extrasDropped`);
   - the repair merge and the neutralise round preserve the canonical clause;
   - a non-fixed reference, or a `between` with identical references, is a `MISSING_REFERENCE` recovery.

## Flag `AI_TARGETED_EXECUTOR=off|shadow|on` (strict, default `off`)
- **off:** existing behaviour. Responses are byte-identical to an unset flag on the sampled cases. A canonical clause is still injected authoritatively on the A5 path.
- **shadow:** the legacy path runs unchanged. The executor also runs on an isolated copy and writes the trace `targetedExecutor {mode, eligible, winnerId, legacyId, outcome, ms}`. The applied result equals off on all 91 bench cases.
- **on:**
  - A fully specified request (canonical clauses for every target, a supported kind, no `extraConstraints`) skips A5. It runs the executor independently of `AI_HIERARCHICAL_LAYOUT`.
  - Ineligible requests take the A5 path, and the trace records the reason.
  - `on` is allowed by the schema for future production use but is enabled nowhere. The `.env.example` line is commented out.

## Acceptance results
| # | Requirement | Result |
|---|---|---|
| 1 | 15 eligible regressed cases complete with canonical destinations and zero A5 calls | pass (`closer-old-tr/en` report `reduced`: 0.05 m of 0.20 m, because the lamp sits 0.07 m from the TV unit) |
| 2 | `unresolved-reference` and `view-right-no-heading-fallback` stay unresolved (recovery and unsupported respectively; neither moves) | pass |
| 3 | Capture `193068e6` = `[between(sofa, tv), closer(tv, little)]` | progress 0.100 m toward the TV, on the sofa–TV axis (t = 0.358, lateral 0), both clauses verified, all 24 locks exact, 0 A5 calls; same with hierarchical off and experimental |
| 4 | Every supported op (closer, farther, near, distance, displacement view/world/reference, between) with the hierarchical optimizer off | pass (executor on: 0.10 m move; executor off: 0 m, because the legacy solver ignores destinations) |
| 5 | off / shadow / on behaviour checked independently | pass |
| 6 | Conflicting A5 output, repair, neutralise, missing destination (no canonical + silent A5 → `MISSING_DESTINATION`, zero movement) | pass |
| 7 | Zero unauthorized movement, stale-context execution, lost inventory or unsafe layouts across the bench, multi-turn included | pass; the S1.3 multi-turn and safety suites also pass with executor `shadow` and `on` |
| 8 | Wrong but schema-valid canonical intents and contradictory quantities | veto or recovery tests pass (reference-is-target, slot unresolved, closer + farther, "10 cm" vs 0.2 m, stop cue + destination, distance beyond the room → infeasible with no movement) |
| 9 | Full-room arrangement route unchanged | `exact-scenario-7` and `objective-compare` unchanged |

**Verification (orchestrator, 2026-12-04):**

| Check | Result |
|---|---|
| scene-engine tsc and build | clean |
| scene-engine `layout/graph` | 709 passed |
| api tsc | clean |
| api `src/ai/chat` + `src/ai/propose` | 1693 passed |
| bench, executor default (`off`): renoda-bench (incl. executor, multi-turn, safety-flags, live-replay) + exact-scenario-7 + objective-compare | 372 passed + 10 known expected fails |
| bench, renoda-bench with `AI_TARGETED_EXECUTOR=on` | 194 passed |
| web tsc | clean |
| web: ai-panel, chat placement, editor ai, assistant | 577 passed |
| live harness offline check (chat scoring updated for `destination`; no spend) | 13 passed, 1 skipped |

**Offline timing and call counts** (FakeAi, so model latency is zero):

| Measure | Value |
|---|---|
| Executor, median (range) | 70 ms (29–105 ms), 6–16 candidates |
| Total proposal, restored cases, median (range) | 88 ms (42–147 ms) |
| Total proposal, legacy cases, median | 178 ms |
| A5 calls | 0 for canonical requests, 1 otherwise |

In live use, each skipped A5 call saves about 2–3.4 s, and with it A5's timeout risk (review §5).

## Remaining limitations
- **Destination kinds:** `centeredOn`, zones, corners, facing and beside/on/under are not destination clauses in the engine schema, so they stay on the A5 path.
- **Engine and scene limits (not the executor):** small moves remain in some scenes. A table "closer, significant" moves 0.05 m because of the sofa–table floor, and chair/lamp "near" stays unresolved there. The experimental optimizer gives the same results.
- **View frame without a heading** is reported `unsupported` with no movement, not as a recovery.
- **Shadow comparison** happens before the accent and coffee post-passes.
- **The legacy `destinationHint` pipeline plumbing** is dead from the service but still works for direct callers. It can be removed later.
- **Live chat-model compliance is not measured.** It is unknown how often the live chat model fills `destination` correctly. The live harness is updated but was not run. The next approved run should measure canonical accuracy, with `AI_TARGETED_EXECUTOR=on` in dev.
- **The scene-engine `dist` must be rebuilt** before the API specs run, because of new exports.

## Local UI verification
1. **Start the stack.** Run `pg_isready -h localhost -p 5432`. If Postgres is not ready, run `docker compose -f infra/docker-compose.yml up -d --no-recreate postgres valkey s3`. Then, from the worktree root:
   ```sh
   pnpm --filter @keyif/scene-engine build && pnpm --filter @keyif/api build
   AI_TARGETED_EXECUTOR=on pnpm --filter @keyif/api start     # curl -fsS http://localhost:3009/api/v1/health/ready
   pnpm --filter @keyif/web dev                               # http://localhost:5182
   ```
   For an A/B, restart the API with `AI_TARGETED_EXECUTOR=off` or `shadow`. `AI_HIERARCHICAL_LAYOUT` can stay off.
2. **Try these in a saved design** (sofa, TV unit, coffee table, two chairs). Model calls use your configured key:
   - "Sehpayı TV'ye biraz yaklaştır"
   - "Masayı TV'den 1,5 metre uzağa koy"
   - "Lambayı kanepe ile koltuğun arasına koy"
   - "Kanepe ile TV arasında kalsın ama TV'ye biraz yaklaştır"
   - "Sandalyeyi oynatma, masayı yaklaştır"
   - then "biraz daha", "yeter"

   Expected:
   - fast responses;
   - movement toward the right reference;
   - nothing moves on "yeter";
   - a question when the request is ambiguous.
3. **Inspect the latest capture.** In `proposal-*/hard-check.json` in the capture directory, read `targetedExecutor` (eligible, winner, ms) and the intent outcome. Use Undo to restore.
