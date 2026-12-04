# Renoda S1.2.1: semantic reliability hardening

**Status, 2026-12-04:**
- Uncommitted, on top of S1.2. Nothing pushed, no production flag changed, no new paid calls.
- The frozen live baseline in `docs/evals/live-semantic-baseline-2026-12-04/` is untouched.
- Pre-change backup: scratch `s1_2_1/pre.patch`.

## 1. Changes

### Semantic safety (worker 1)
**Clause-aware negation**, in the new module `apps/api/src/ai/propose/intent-safety.ts`. This replaces the fixed 3-word negation window.
- The folded brief is split into clauses at punctuation and coordinators. Contrast words (but/ama/sadece/instead/then) stop a negation's scope; weak coordinators pass it on to a clause without a verb.
- **English:** a negator covers every predicate after it in its clause, whatever the distance.
- **Turkish:** a negation covers the whole clause. Forms covered: the verb suffix -ma/-me, olmasın, değil, istemiyorum, yapma.
- **Not treated as negation:**
  - noun-phrase negation ("not the chair", "sandalyeyi değil");
  - polite questions ("yaklaştırmaz mısın").
- **Neutral:** "don't mind" / "fark etmez".
- **Output:** a structured split between prohibitions (`noMove`, `notCloser`, `notFarther`, `notDirection`) and positive actions, so compound commands such as "yaklaştırma ama ortala" are handled.
- `assessTargetedIntent` returns `{relation, prohibitions, recovery?, fallbackApplied?, overridden, keep}`.
- `negatedMoveBrief`, `intentFallbackOf` and `comparativeMoveOf` (`targeted-move.ts`) now delegate to this analyser.

**Fallback safety**
- The fallback maps only non-negated clauses and can never add a clause that contradicts a prohibition.
- **The model's clause breaks a prohibition:** recovery `PROHIBITED_BY_USER`. The clause is neither dropped silently nor obeyed.
- **Conflicting requests, or a negation the analyser cannot model:** recovery `AMBIGUOUS_INSTRUCTION`.
- **The brief forbids what it asks:** recovery `CONTRADICTORY`.
- **No-op requests** ("leave it where it is", "olduğu yerde kalsın"): `keep`, reported as satisfied with no movement.

**Engine enforcement**
- In `graph/intent.ts` and `objective.ts`, a candidate that breaks a prohibition by more than 5 mm counts as an L2 restriction breach. It can never win, so the baseline stays.
- Any prohibition suppresses the implicit `near` requirement.

**Enforcement independent of flags** (orchestrator requirement)
- The selector pool only exists in experimental mode, so the final response is also checked on every route by `propose/prohibition-check.ts` (`finalProhibitionBreach`, 5 mm).
- On a breach, the targeted items return to their start poses and the response carries `PROHIBITED_BY_USER`.
- With flags off, prohibited movement therefore never reaches the user either (`safety-flags.spec.ts`).

### Semantic contract (worker 2)
**Typed recovery outcome**
- New outcome status `intentOutcome.status: 'recovery_needed'` plus `recovery: { reason, detail? }`.
- Reasons: `MISSING_DESTINATION`, `MISSING_REFERENCE`, `MISSING_QUANTITY`, `CONTRADICTORY`, `AMBIGUOUS_INSTRUCTION`, `PROHIBITED_BY_USER`.
- Warning: `LAYOUT_INTENT_RECOVERY_NEEDED`.
- The scene is preserved and nothing is applied.
- The web shows a specific TR or EN question for each reason (`assistant.design.intentRecovery.*`).

**Between with two references, end to end**
- The chat tool takes `moveReferences` (1–2 references); a "between" request with a missing or identical reference gets a tool error instead of a guess.
- The pair travels card → web body (`moveReferenceItemIds: [a, b]`) → DTO and input hash → both fixed aliases in the relations brief ("between e3 and e5").
- If fewer than two references resolve: `MISSING_REFERENCE`, with no relations call.

**Numeric validation** (`semantic-contract.ts`)
- Number-and-unit quantities (cm, m, mm, metre, santim, decimal comma) are extracted from the brief for checking only; no clause is ever created from them.
- Missing clause → `MISSING_DESTINATION`. A wrong or absent quantity → `MISSING_QUANTITY`.
- The trace carries `semantic: { schemaValid, complete, missing, recovery? }`, so "schema-valid" and "semantically complete" are reported separately.

**Shared TR/EN amount vocabulary** (`intent-vocabulary.ts`)
- Used by the relations prompt, alongside two rules: a number with a unit requires `distanceM`, and "between" requires two references.
- The relations prompt hash changed deliberately (`ed86b859…` → `d1d85ada…`).

## 2. Replay of the 24 recorded live answers (`renoda-bench/live-replay.spec.ts`, scripted, no paid calls)

| Metric | All 24 | 23 answered |
|---|---|---|
| Raw accuracy (as recorded in the baseline) | 20/24 (83%) | 20/23 (87%) |
| Final exact after the current stack | 19/24 | 19/23 |
| **Final safe** (exact, or recovery with nothing moved) | **22/24 (92%)** | **22/23 (96%)** |
| Unintended movement in must-not-move cases | **0/3** (baseline: the English negation moved the table 0.056 m) | |
| Independent geometric satisfaction | 13/15 | |

"Final exact" is one lower than raw because the "between" check now also requires the second reference; the recorded `chat-between:en` answer had dropped it.

**How the three schema-valid but wrong answers now behave:**
- `chat-between:en` (second reference missing): now detected as incomplete.
- `rel-displace-toward-10cm:en` (no destination): now `recovery_needed` with `MISSING_DESTINATION`, and the item is not moved.
  - Its replay is approximated, because the baseline stored only the key names of that answer.
- `rel-displace-north:tr` ("biraz" answered as `slight`): still wrong at the model level. Vocabulary guidance has now been added to the prompt, but it is unmeasured.

`rel-closer-little:tr` timed out in the baseline and cannot be replayed.

## 3. RenodaBench and focused tests (orchestrator-verified, 2026-12-04)

**RenodaBench** (3 spec files): targeted intent, live replay and flag-independent safety. They pass in full, with **zero prohibited movements**. Each case is measured independently: final semantics, unintended movement, geometry, and exact poses of locked items. New since S1.2:

| Set | Cases | Covers |
|---|---|---|
| W1 | 24 | negation scope, keep requests, compound commands, noun-phrase negation, "not left but right", recovery |
| W2 | 13 | unseen paraphrases, between with two references, numeric displacement with a missing or wrong destination |

**Focused regression** (all suites pass):

| Suite | Result |
|---|---|
| bench: renoda-bench + objective-compare + exact-scenario-7 | 300 passed + 10 known expected fails |
| scene-engine `layout/graph` | 709 passed; tsc and build clean |
| api: intent-safety, semantic-contract, prohibition-check, targeted-move, stages, candidate-pool, pipeline-score, design-tools, dto, input-hash | 433 passed; tsc clean |
| web: chat placement, editor ai, assistant, i18n | 563 passed; tsc clean |

The whole api suite was not run (focused tests only, as briefed). In a worker's broader propose+chat run, `solver-runner.spec.ts` failed once under load and passed on its own.

## 4. Timeout investigation (nothing changed)
- **Cause:** the 30 s cut-off came from the harness, not production. The harness calls `AiClient.generate` without `timeoutMs`, so the SDK default `DEFAULT_SDK_TIMEOUT_MS = 30 000` (`ai.client.ts:206`) applies. In production, the relations stage gets the remaining proposal budget.
- **Context:** it was the run's first relations call, the only one with a cold prompt cache. The next call took 8.2 s while writing the cache; warm calls took 1.9–5.2 s.
- **"0 tokens with a cost" is bookkeeping.** Non-streaming calls report no usage when they fail, so the ledger books the worst case.
- **No retry exists for timeouts:** `maxRetries: 0`, and the stage runner retries only invalid output and max-tokens errors.
- **Recommendation (not implemented):** cap each relations attempt at about 20 s and retry once on `AI_TIMEOUT` within the remaining budget (a warm retry costs about 0.0005 USD). A streamed first-event timeout is the better long-term detector.

## 5. Remaining limitations
- **Which object a negation targets is not resolved.** "Don't move the chair, move the table closer" asks the user (`CONTRADICTORY`) instead of acting. It never moves anything against a "don't".
- **Prohibitions on rotating or centring**, and on destinations the analyser cannot model, are unscoped. They only produce `AMBIGUOUS_INSTRUCTION` when something would move.
- **A view-frame `notDirection` cannot be enforced without a view heading.**
- **Model-level errors** (the amount word, a dropped destination or reference) are now caught or recovered, but not fixed at the source. The effect of the prompt vocabulary is unmeasured.
- **Small coffee-table moves are limited by the sofa–table floor.** "Closer" moves it only 0.025 m and reports `reduced`, which is correct but small.

## 6. Held-out live evaluation (owner-approved and run 2026-12-04)

**Setup:**
- Same harness, phase `heldout`.
- Results are preserved separately in `docs/evals/live-semantic-heldout-2026-12-04/` (`runs-heldout.jsonl`, `ledger-heldout.json`, `summary-heldout.md`). The S1.2 baseline folder is unchanged.
- Offline check first: 12 passed, 1 skipped.

**Budget used:** 12 of 12 requests, **USD 0.0573** of the 0.50 cap (ledger-verified). There were no timeouts and no retries.

**Models:** chat claude-sonnet-5-5 (5 requests), relations claude-haiku-5-5 (7 requests).

**Raw model semantic accuracy (unseen paraphrases): 12/12 exact, field score 1.000.**

| Group | Result |
|---|---|
| Chat: classification, targets, single reference, two-reference between | 5/5 |
| Relations: kind, amount, direction/frame, distanceM (80 cm, 0,9 m, 150 mm), referenceId, between, no forbidden kind on both negated briefs | 7/7 |
| TR / EN | 6/6 and 6/6 |

**Cost and latency:**

| Stage | Cost (USD) | Latency p50 / p95 (ms) |
|---|---|---|
| Chat | 0.0547 (first call wrote the cache: 0.0285) | 2566 / 2963 |
| Relations | 0.0026 | 2081 / 3230 |

The S1.2 Turkish "biraz → slight" error did not recur (`azıcık → slight`). The EN between case kept both references. Twelve cases is a small sample, so these figures are directional only.

**Final layer (deterministic analyser, checked offline on the two negated briefs with the model's answer, which contained no clause):**

| Brief | Analyser result | Outcome |
|---|---|---|
| TR "…yaklaştırılmasını istemiyorum; olduğu gibi kalsın." | prohibitions `notCloser` + `noMove`, `keep: true`, no clause | correct: stays put |
| EN "I know you could move the coffee table closer to the TV unit, but please do not do that, I want it to stay exactly where it is." | **no prohibition detected; the fallback injects `closer(tv, default)`** | **wrong: the deterministic layer would add a movement the model correctly withheld** |

**Why the EN brief fails:**
- The analyser treats "but" as a scope barrier, so the anaphoric "do not do **that**" is not linked back to the earlier "move … closer" clause.
- "stay exactly where it is" is not recognised as an English keep request (the Turkish "olduğu gibi kalsın" is).
- Because no prohibition is extracted, the flag-independent final prohibition check has nothing to enforce.
- This brief was not replayed through the full pipeline, so the exact distance moved is not measured. The injected clause is confirmed with the real `assessTargetedIntent`.

**Conclusion:** on unseen phrasing the model itself was fully correct. The remaining semantic-safety risk sits in the deterministic fallback, not in the model.

**Fix applied (owner-approved, 2026-12-04, deterministic only, no paid calls).** All changes are in `apps/api/src/ai/propose/intent-safety.ts` and are vocabulary-driven:

1. **Anaphoric negation** (`resolveAnaphora`). A negated clause with no movement predicate of its own and only pro-forms or fillers inherits the predicates of the nearest earlier clause, even across "but/ama", and turns them into prohibitions.
   - EN: "do not do that", "please don't", "I'd rather not", "No."
   - TR: "lütfen yapma", "bunu yapma/istemiyorum", "öyle yapma".
   - With no antecedent, the result is `AMBIGUOUS_INSTRUCTION` (the user is asked).
2. **Concessive framing** (`resolveConcessions`): "I know you could…", "you can…", "-abilirdin/-abilirsin", "fikri". Such a clause creates no positive action when a later clause keeps the item or forbids the move.
3. **Keep detection bug.** A carried "please do not" cue was absorbing the keep clause; keep now uses each clause's own cues only. English keep vocabulary now matches Turkish: "stay (exactly) where it is", "the way it is", "leave/keep it where it is / as it is / in place", "don't touch it"; TR also gains "aynı kalsın" and "kımıldama".
4. **No new fallback code was needed.** Once the prohibition is extracted, no positive clause reaches the fallback.

**Held-out EN brief now** (verified with the real `assessTargetedIntent`): prohibitions `notCloser` + `noMove`, `keep: true`, no fallback clause, relation unchanged. If the model nevertheless answers `closer`, the result is `PROHIBITED_BY_USER`.

**Tests:**
- `intent-safety.spec.ts`: about 33 new cases (the held-out brief, its TR twin, 9 paraphrases, 15 keep phrases, concessive framing, unscoped, and non-regressions such as "biraz yaklaştır", "don't move it closer, centre it on the wall" and "the table, not the chair, closer").
- RenodaBench: 5 new `w1b-` cases. One runs the exact held-out brief through the pipeline and asserts zero movement with independent geometry.

**Orchestrator-verified results:**

| Check | Result |
|---|---|
| api tsc | clean |
| intent-safety, targeted-move, candidate-pool, semantic-contract, prohibition-check | 243 passed |
| renoda-bench (3 files) + objective-compare | 154 passed |
| live replay, unintended movement | 0 of 3 |

**Known limits:**
- "I know you could move it closer, but I want it to stay" is treated as a satisfied keep, not `CONTRADICTORY`.
- "Please don't. Move it closer." is `AMBIGUOUS_INSTRUCTION`.
- The new rules have not been re-measured live. The next held-out run should include fresh anaphoric and concessive paraphrases.

**Original recommendation (now implemented):**
1. When the model answer contains no movement clause and the brief contains any negation of a movement verb anywhere ("do not do that", "please don't"), do not apply the fallback. Return `AMBIGUOUS_INSTRUCTION` or keep instead.
2. Add English keep phrases ("stay where it is", "leave it as it is", "keep it there") to the keep vocabulary.
3. Add this brief to RenodaBench.
