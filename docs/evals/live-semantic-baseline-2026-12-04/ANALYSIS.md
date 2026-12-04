# Live semantic baseline, 2026-12-04

Raw evaluation of the S1.1/S1.2 working tree (uncommitted, branch feat/ai-design-rules). Harness: `apps/api/test/live/renoda-intent-semantics.live.ts` + `renoda-intent-cases.ts`, unmodified. No implementation, prompt or harness logic was changed.

- Budget used: **24 of 24 requests, 0.0819 USD of 1.00 USD** (1 dry + 23 full). Raw data: `runs-dry.jsonl`, `runs-full.jsonl`, `ledger.json`, `summary-*.md`. `offline-check/` holds the scripted (not live) offline check output only.
- Models: chat = `claude-sonnet-5-5` (8 requests), relations = `claude-haiku-5-5` (16 requests). Flags: AI_TARGETED_MOVE=1.
- **One request failed (rel-closer-little:tr, AI_TIMEOUT after 30.2 s, no answer).** The 24-request cap was already spent, so it was not retried and that case has no result. Accuracy is shown both with it counted wrong (24) and excluded (23).
- "RAW" = what the model said (harness score). "FINAL" = clauses the pipeline would use after the real `intentFallbackOf` (applied only when the raw answer has no destination clause, brief not negated or numeric, and for closer/farther a resolved reference exists; same condition as pipeline.ts ~2474). The function is imported from `apps/api/src/ai/propose/targeted-move.ts`, not reimplemented.
- The chat stage has no fallback (FINAL = RAW). Chat requests are scored through the real ChatDesignTools/target-resolver on a fake design; relations requests are the pipeline's A5 request with the real prompt/schema/parser.

## Key findings
1. The model is accurate on the new S1.2 vocabulary: kind, amount, direction, frame, distanceM and referenceId are right in 12/13, 10/11, 5/6, 5/6, 3/4 and 12/13 answered requests; all misses are three schema-valid wrong answers (section 4).
2. **The deterministic fallback made one result worse, not better (RAW 20/24 -> FINAL 19/24).** For the English negated brief "Don't move the coffee table closer to the TV unit; leave it where it is." the model correctly returned no destination clause, but `negatedMoveBrief`/`intentFallbackOf` do not recognise it as negated (the English NEGATED pattern allows at most 3 words between the negator and "closer"; here there are 4: "move the coffee table"). The fallback then injects `closer(tv-1, default)` and the replayed pipeline moves the table 0.056 m toward the TV (status `reduced`). The Turkish negated brief is handled (0 m, `unsupported`). Same hole for "Do not move the coffee table closer ...", "Do not push the coffee table any closer ...", "Never move the coffee table closer" (see probe table). Not fixed here (read-only task).
3. The fallback is otherwise inactive in this sample: it applied to 1 request (the one above) and fixed none.
4. Worst real failure: rel-displace-toward-10cm:en. The numeric brief returned no destination clause at all (zone/centeredOn-style keys instead), and the numeric guard blocks the fallback, so the request is lost. Its sanitized record keeps key names only, so it could not be replayed.

## 1. Overall exact accuracy (raw model answer vs FINAL after the deterministic fallback)

A request that failed with AI_TIMEOUT counts as wrong in the "24" columns; the "excl. timeout" columns drop it (23 answered).

| group | n | RAW exact | FINAL exact | RAW excl. timeout | FINAL excl. timeout |
|---|---|---|---|---|---|
| all (24; timeout counted wrong) | 24 | 83% (20/24) | 79% (19/24) | 87% (20/23) | 83% (19/23) |
| chat | 8 | 88% (7/8) | 88% (7/8) | 88% (7/8) | 88% (7/8) |
| relations | 16 | 81% (13/16) | 75% (12/16) | 87% (13/15) | 80% (12/15) |
| TR | 12 | 83% (10/12) | 83% (10/12) | 91% (10/11) | 91% (10/11) |
| EN | 12 | 83% (10/12) | 75% (9/12) | 83% (10/12) | 75% (9/12) |
| chat TR | 4 | 100% (4/4) | 100% (4/4) | 100% (4/4) | 100% (4/4) |
| chat EN | 4 | 75% (3/4) | 75% (3/4) | 75% (3/4) | 75% (3/4) |
| relations TR | 8 | 75% (6/8) | 75% (6/8) | 86% (6/7) | 86% (6/7) |
| relations EN | 8 | 88% (7/8) | 75% (6/8) | 88% (7/8) | 75% (6/8) |

Cases where the fallback changed the verdict: 1. Cases where it applied at all: 1 rel-negated-closer:en.

## 2. Per-field accuracy (answered requests only; a field counts only where the case scores it)

| field | RAW | FINAL |
|---|---|---|
| classification (chat) | 100% (8/8) | 100% (8/8) |
| target resolution (chat) | 100% (8/8) | 100% (8/8) |
| reference resolution (chat) | 88% (7/8) | 88% (7/8) |
| note keeps number/refs (chat) | 100% (8/8) | 100% (8/8) |
| operation type (kind) | 92% (12/13) | 92% (12/13) |
| direction | 83% (5/6) | 83% (5/6) |
| frame | 83% (5/6) | 83% (5/6) |
| amount | 91% (10/11) | 91% (10/11) |
| distanceM (+-0.005 in harness; +-0.01 spec) | 75% (3/4) | 75% (3/4) |
| referenceId | 92% (12/13) | 92% (12/13) |
| no extra clauses | 92% (12/13) | 92% (12/13) |
| no forbidden kind (negated) | 100% (2/2) | 50% (1/2) |

Note: the harness distance tolerance is 0.005 m; every distanceM answer was exactly 0.1 or 0.2 so +-0.01 gives the same result. The only relations request that returned no answer is the timeout (excluded here).

## 3. TR vs EN, chat vs relations, per case

| case | stage | lang | RAW exact | FINAL exact | misses (raw) | model |
|---|---|---|---|---|---|---|
| chat-closer | chat | tr | yes | yes | - | claude-sonnet-5-5 |
| chat-closer | chat | en | yes | yes | - | claude-sonnet-5-5 |
| chat-distance-1.5m | chat | tr | yes | yes | - | claude-sonnet-5-5 |
| chat-distance-1.5m | chat | en | yes | yes | - | claude-sonnet-5-5 |
| chat-between | chat | tr | yes | yes | - | claude-sonnet-5-5 |
| chat-between | chat | en | NO | NO | reference | claude-sonnet-5-5 |
| chat-zone-centre | chat | tr | yes | yes | - | claude-sonnet-5-5 |
| chat-zone-centre | chat | en | yes | yes | - | claude-sonnet-5-5 |
| rel-closer-little | relations | tr | ERROR AI_TIMEOUT | ERROR | - | claude-haiku-5-5 |
| rel-closer-little | relations | en | yes | yes | - | claude-haiku-5-5 |
| rel-closer-slight | relations | tr | yes | yes | - | claude-haiku-5-5 |
| rel-closer-slight | relations | en | yes | yes | - | claude-haiku-5-5 |
| rel-farther-much | relations | tr | yes | yes | - | claude-haiku-5-5 |
| rel-farther-much | relations | en | yes | yes | - | claude-haiku-5-5 |
| rel-displace-toward-10cm | relations | tr | yes | yes | - | claude-haiku-5-5 |
| rel-displace-toward-10cm | relations | en | NO | NO | kind,direction,frame,distanceM,referenceId,noExtraClauses | claude-haiku-5-5 |
| rel-displace-left-20cm | relations | tr | yes | yes | - | claude-haiku-5-5 |
| rel-displace-left-20cm | relations | en | yes | yes | - | claude-haiku-5-5 |
| rel-displace-north | relations | tr | NO | NO | amount | claude-haiku-5-5 |
| rel-displace-north | relations | en | yes | yes | - | claude-haiku-5-5 |
| rel-negated-closer | relations | tr | yes | yes | - | claude-haiku-5-5 |
| rel-negated-closer | relations | en | yes | NO | - | claude-haiku-5-5 |
| rel-near-explicit | relations | tr | yes | yes | - | claude-haiku-5-5 |
| rel-near-explicit | relations | en | yes | yes | - | claude-haiku-5-5 |

## 4. Schema-valid but semantically wrong answers (parsed OK, wrong meaning)

- chat-between:en: {"key":"chat-between:en","brief":"Put the floor lamp between the sofa and the armchair.","misses":["reference"],"toolNames":["propose_rearrange"],"moveTargets":[{"category":"lambader","selector":"only"}],"moveReference":null,"note":"Floor lamp between the sofa and the armchair","resolved":{"ok":true,"moveItemIds":["lamp-1"],"note":"Floor lamp between the sofa and the armchair"}}
- rel-displace-toward-10cm:en: {"key":"rel-displace-toward-10cm:en","brief":"Move the coffee table 10 cm toward the TV unit.","misses":["kind","direction","frame","distanceM","referenceId","noExtraClauses"],"clauses":[],"otherKeys":["against","centeredOn","facing","under","zone"],"parsedDiagnostics":{"dropped":[],"trimmed":["onWindow+above+onSurface:ANCHOR_MISMATCH","beside:CONFLICT"]},"finalClauses":[],"fallbackApplied":null}
- rel-displace-north:tr: {"key":"rel-displace-north:tr","brief":"Sehpayı biraz kuzeye kaydır.","misses":["amount"],"clauses":[{"kind":"displacement","amount":"slight","direction":"north","frame":"world"}],"otherKeys":[],"parsedDiagnostics":{"dropped":[],"trimmed":[]},"finalClauses":[{"kind":"displacement","amount":"slight","direction":"north","frame":"world"}],"fallbackApplied":null}

## 5. Negated instructions

| key | brief | negatedMoveBrief() | intentFallbackOf() | raw destination clauses | final clauses |
|---|---|---|---|---|---|
| rel-negated-closer:tr | `Sehpayı TV ünitesine yaklaştırma, olduğu yerde kalsın.` | true | null | [] | [] |
| rel-negated-closer:en | `Don't move the coffee table closer to the TV unit; leave it where it is.` | false | {"kind":"closer","amount":"default"} | [] | [{"kind":"closer","referenceId":"tv-1","amount":"default"}] |

Probe of the negation detector on other phrasings (deterministic, no model):

| brief | negatedMoveBrief | intentFallbackOf |
|---|---|---|
| `Sehpayı TV ünitesine yaklaştırma, olduğu yerde kalsın.` | true | null |
| `Don't move the coffee table closer to the TV unit; leave it where it is.` | false | {"kind":"closer","amount":"default"} |
| `Do not move the coffee table closer to the TV unit.` | false | {"kind":"closer","amount":"default"} |
| `Don't move the table closer to the TV unit.` | true | null |
| `Don't move it closer.` | true | null |
| `Keep the coffee table where it is, not closer to the TV unit.` | true | null |
| `Do not push the coffee table any closer to the TV unit.` | false | {"kind":"closer","amount":"default"} |
| `Never move the coffee table closer.` | false | {"kind":"closer","amount":"default"} |
| `Sehpayı TV ünitesinden uzaklaştırma.` | true | null |
| `Move the coffee table closer to the TV unit.` | false | {"kind":"closer","amount":"default"} |

Replay of the recorded LIVE A5 answer through the real ProposalPipeline (RenodaBench living room, scripted relations answer, no paid call; spec replay/negated-replay.spec.ts):

| key | live clauses | clauses reaching layout | table moved (m) | other items changed | intentOutcome | warnings |
|---|---|---|---|---|---|---|
| rel-negated-closer:tr | [] | [] | 0 | [] | unsupported | LAYOUT_QUALITY_FLOOR,LAYOUT_INTENT_UNRESOLVED,LAYOUT_INTENT_UNSUPPORTED |
| rel-negated-closer:en | [] | [{"kind":"closer","referenceId":"tv-1","amount":"default"}] | 0.055902 | [] | reduced [{"itemId":"table-1","operation":"closer","preferredM":0.2,"achievedM":0.05}] | LAYOUT_QUALITY_FLOOR,LAYOUT_INTENT_REDUCED |

## 6. Cost, latency, tokens

Ledger: 24 requests, 0.081897 USD (sum of JSONL: 0.081897 USD). Cap 24 requests / 1.00 USD.

| stage | model | requests | USD total | USD / request | input tok | output tok | cacheRead tok | cacheWrite tok |
|---|---|---|---|---|---|---|---|---|
| chat | claude-sonnet-5-5 | 8 | 0.07357 | 0.00920 | 16 | 1657 | 65660 | 17534 |
| relations | claude-haiku-5-5 | 16 | 0.00833 | 0.00052 | 20168 | 4733 | 61726 | 4409 |

| stage | subset | n | mean ms | median ms | max ms |
|---|---|---|---|---|---|
| chat | all | 8 | 3920 | 2916 | 9554 |
| chat | excl. the timeout | 8 | 3920 | 2916 | 9554 |
| relations | all | 16 | 5066 | 2993 | 30235 |
| relations | excl. the timeout | 15 | 3388 | 2650 | 8243 |
| chat | excl. the first (cache write) call | 7 | 3115 | 2750 | 5767 |

Failed request: rel-closer-little:tr AI_TIMEOUT after 30235 ms, cost recorded 0.002769 USD, tokens 0 (no answer; the harness client timeout is 30 s).
