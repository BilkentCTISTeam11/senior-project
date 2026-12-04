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
