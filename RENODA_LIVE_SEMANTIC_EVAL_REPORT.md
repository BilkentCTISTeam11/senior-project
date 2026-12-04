# Renoda live semantic evaluation (S1.2 baseline)

**Run:** 2026-12-04, owner-approved, capped at USD 1.00 and 24 requests.

**Harness:** `apps/api/test/live/renoda-intent-semantics.live.ts`, unchanged. No prompt or implementation was changed.

**Raw baseline:** `docs/evals/live-semantic-baseline-2026-12-04/`. It contains `runs-dry.jsonl`, `runs-full.jsonl`, `ledger.json` and `ANALYSIS.md` with all tables, plus the analysis script and the negation replay.

## Budget, models, latency
| | Requests | Cost (USD) | Latency, median / mean / max (ms) | Model |
|---|---|---|---|---|
| Chat stage | 8 | 0.0736 (≈0.0092 per request) | 2916 / 3920 / 9554 (the max is the first call, which wrote the cache) | claude-sonnet-5-5 |
| Relations stage | 16 | 0.0083 (≈0.0005 per request) | 2650 / 3388 / 8243 without the timeout; one call took 30 235 | claude-haiku-5-5 |
| **Total** | **24 / 24** | **0.0819 of 1.00** | | |

**Budget used:** `ledger.json` records 24 calls and 0.0819 USD (orchestrator-verified). That is 1 dry request and 23 full ones.

**Timeout:** `rel-closer-little:tr` hit `AI_TIMEOUT` with no answer (cost recorded, 0 tokens). It was not retried, because the request cap was used up.

Accuracy is shown on 24 requests (timeout counted as wrong) and on 23 (timeout excluded).

## Exact accuracy: raw model vs final after deterministic fallback
| Group | Raw | Final |
|---|---|---|
| All | 20/24 (83%), 20/23 (87%) | 19/24 (79%), 19/23 (83%) |
| Chat (classification and reference) | 7/8 | 7/8 |
| Relations (parameters) | 13/16 (81%), 13/15 | 12/16 (75%), 12/15 |
| Turkish | 10/12 (83%), 10/11 (91%) | 10/12, 10/11 |
| English | 10/12 (83%) | **9/12 (75%)** |

The fallback fired on 1 of 24 requests, corrected nothing, and made one correct answer wrong (see negation below).

**Per field, raw = final unless noted (answered requests only):**

| Field | Score |
|---|---|
| Classification | 8/8 |
| Target resolution | 8/8 |
| Reference resolution | 7/8 |
| Operation kind | 12/13 |
| Direction | 5/6 |
| Frame | 5/6 |
| Amount | 10/11 |
| distanceM | 3/4 (returned values were exactly 0.1 / 0.2) |
| referenceId | 12/13 |
| Negation respected | raw 2/2, final 1/2 |

**By stage and language:**

| Stage | Turkish | English |
|---|---|---|
| Chat | 4/4 | 3/4 |
| Relations | 6/8 (6/7 without the timeout) | 7/8 raw, 6/8 final |

## Schema-valid but semantically wrong answers (3)
1. **`chat-between:en`** ("Put the floor lamp between the sofa and the armchair"): the right item was targeted, but `moveReference` was null, so the second reference was lost. The Turkish version was correct.
2. **`rel-displace-toward-10cm:en`** ("Move the coffee table 10 cm toward the TV unit"): the answer had no `destination` clause at all, only against, centeredOn, facing, under and zone. The numeric guard correctly blocks the fallback, so the final result is also wrong. The Turkish version was exact.
3. **`rel-displace-north:tr`** ("Sehpayı biraz kuzeye kaydır"): direction and frame were correct, but the amount was `slight`, where "biraz" should be `little`. The English version returned `little`.

## Negative instructions
- **Model:** both negated briefs returned no movement clause (raw 2/2).
- **Turkish** ("Sehpayı TV ünitesine yaklaştırma."): the deterministic replay of the live answer through the real pipeline leaves the item at 0 m, with status `unsupported`.
- **English fails because of the deterministic layer, not the model.**
  - `negatedMoveBrief` allows at most 3 words between the negator and "closer". "Don't move the coffee table closer to the TV unit; leave it where it is." has 4.
  - The fallback therefore injects `closer(tv, default)`.
  - Replayed through the pipeline, the table **moves 0.056 m closer**, with status `reduced`.
  - Orchestrator check: "Do not move the coffee table closer to the TV unit." gives the same result. "Don't move it closer" is caught.
  - This is the only case where the system moved furniture against an explicit instruction.

## Findings for the next step (not fixed here)
1. **High: English negation scope.** Widen or restructure the English negation detection so it reaches the whole clause, then add the probe briefs above to RenodaBench.
2. **Relations EN numeric displacement:** one omitted `destination`. Consider a schema or prompt nudge, or a targeted retry, when a numeric brief yields no destination.
3. **Chat EN `between`:** the second reference was dropped.
4. **Turkish "biraz" mapping:** the model returned `slight`. The deterministic mapping is correct; the model needs a vocabulary hint in the prompt.
5. **One relations timeout (30 s):** watch it in larger samples.

**Caveat:** 24 requests is a small sample. Treat the per-field rates as directional, not precise.
