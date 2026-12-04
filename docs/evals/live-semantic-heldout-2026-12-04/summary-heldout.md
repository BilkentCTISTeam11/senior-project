# RenodaIntent semantic evaluation

phase: heldout; records: 12; paid requests in this file: 12; cumulative ledger: 12 calls, 0.0573 USD
models: claude-sonnet-5-5, claude-haiku-5-5; flags: AI_TARGETED_MOVE=1 AI_SEATING_GROUPS=true AI_RELATIONS_CONTEXT=off AI_DESIGN_RULES=active

## Overall

| stage | cases | exact | mean field score | cost USD | latency p50 / p95 ms |
|---|---|---|---|---|---|
| chat | 5 | 100% | 1.000 | 0.0547 | 2566 / 2963 |
| relations | 7 | 100% | 1.000 | 0.0026 | 2081 / 3230 |
| all | 12 | 100% | 1.000 | 0.0573 | |

## By language

| lang | cases | exact | mean field score |
|---|---|---|---|
| tr | 6 | 100% | 1.000 |
| en | 6 | 100% | 1.000 |

## Per field

| stage | field | n | accuracy |
|---|---|---|---|
| chat | classification | 5 | 100% |
| chat | note | 5 | 100% |
| chat | reference | 3 | 100% |
| chat | references | 2 | 100% |
| chat | targets | 5 | 100% |
| relations | amount | 4 | 100% |
| relations | direction | 2 | 100% |
| relations | distanceM | 2 | 100% |
| relations | frame | 2 | 100% |
| relations | kind | 5 | 100% |
| relations | noExtraClauses | 5 | 100% |
| relations | noForbiddenKind | 2 | 100% |
| relations | referenceId | 4 | 100% |
| relations | references | 1 | 100% |

## Per case

| case | lang | stage | exact | score | misses | in/out/cacheR tokens | USD | ms | note |
|---|---|---|---|---|---|---|---|---|---|
| ho-chat-between-tr | tr | chat | yes | 1.00 | - | 2/214/0 | 0.0285 | 2535 |  |
| ho-chat-between-en | en | chat | yes | 1.00 | - | 2/206/9609 | 0.0063 | 2636 |  |
| ho-chat-numeric-en | en | chat | yes | 1.00 | - | 2/200/9609 | 0.0065 | 2566 |  |
| ho-chat-numeric-tr | tr | chat | yes | 1.00 | - | 2/216/9609 | 0.0067 | 2963 |  |
| ho-chat-other-tr | tr | chat | yes | 1.00 | - | 2/200/9609 | 0.0065 | 2371 |  |
| ho-rel-slight-tr | tr | relations | yes | 1.00 | - | 1362/124/0 | 0.0008 | 2081 |  |
| ho-rel-significant-en | en | relations | yes | 1.00 | - | 1355/183/4645 | 0.0003 | 1812 |  |
| ho-rel-mm-en | en | relations | yes | 1.00 | - | 1355/222/4645 | 0.0003 | 2033 |  |
| ho-rel-comma-tr | tr | relations | yes | 1.00 | - | 1322/212/4645 | 0.0003 | 2115 |  |
| ho-rel-negation-en | en | relations | yes | 1.00 | - | 1373/475/4645 | 0.0004 | 3172 |  |
| ho-rel-negation-tr | tr | relations | yes | 1.00 | - | 1394/344/4645 | 0.0004 | 3230 |  |
| ho-rel-between-en | en | relations | yes | 1.00 | - | 1387/67/4645 | 0.0002 | 1807 |  |
