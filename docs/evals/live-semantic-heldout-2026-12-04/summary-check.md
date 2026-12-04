# RenodaIntent semantic evaluation

phase: check; records: 24; paid requests in this file: 0
models: scripted; flags: AI_TARGETED_MOVE=1 AI_SEATING_GROUPS=unset AI_RELATIONS_CONTEXT=unset AI_DESIGN_RULES=unset

## Overall

| stage | cases | exact | mean field score | cost USD | latency p50 / p95 ms |
|---|---|---|---|---|---|
| chat | 8 | 100% | 1.000 | 0.0000 | 0 / 0 |
| relations | 16 | 100% | 1.000 | 0.0000 | 0 / 0 |
| all | 24 | 100% | 1.000 | 0.0000 | |

## By language

| lang | cases | exact | mean field score |
|---|---|---|---|
| tr | 12 | 100% | 1.000 |
| en | 12 | 100% | 1.000 |

## Per field

| stage | field | n | accuracy |
|---|---|---|---|
| chat | classification | 8 | 100% |
| chat | note | 8 | 100% |
| chat | reference | 6 | 100% |
| chat | references | 2 | 100% |
| chat | targets | 8 | 100% |
| relations | amount | 12 | 100% |
| relations | direction | 6 | 100% |
| relations | distanceM | 4 | 100% |
| relations | frame | 6 | 100% |
| relations | kind | 14 | 100% |
| relations | noExtraClauses | 14 | 100% |
| relations | noForbiddenKind | 2 | 100% |
| relations | referenceId | 14 | 100% |

## Per case

| case | lang | stage | exact | score | misses | in/out/cacheR tokens | USD | ms | note |
|---|---|---|---|---|---|---|---|---|---|
| chat-closer | tr | chat | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| chat-closer | en | chat | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| chat-distance-1.5m | tr | chat | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| chat-distance-1.5m | en | chat | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| chat-between | tr | chat | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| chat-between | en | chat | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| chat-zone-centre | tr | chat | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| chat-zone-centre | en | chat | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| rel-closer-little | tr | relations | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| rel-closer-little | en | relations | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| rel-closer-slight | tr | relations | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| rel-closer-slight | en | relations | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| rel-farther-much | tr | relations | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| rel-farther-much | en | relations | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| rel-displace-toward-10cm | tr | relations | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| rel-displace-toward-10cm | en | relations | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| rel-displace-left-20cm | tr | relations | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| rel-displace-left-20cm | en | relations | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| rel-displace-north | tr | relations | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| rel-displace-north | en | relations | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| rel-negated-closer | tr | relations | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| rel-negated-closer | en | relations | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| rel-near-explicit | tr | relations | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
| rel-near-explicit | en | relations | yes | 1.00 | - | 0/0/0 | 0.0000 | 0 |  |
