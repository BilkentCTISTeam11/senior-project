# RenodaIntent semantic evaluation

phase: full; records: 24; paid requests in this file: 24; cumulative ledger: 24 calls, 0.0819 USD
models: claude-sonnet-5-5, claude-haiku-5-5; flags: AI_TARGETED_MOVE=1 AI_SEATING_GROUPS=true AI_RELATIONS_CONTEXT=off AI_DESIGN_RULES=active

## Overall

| stage | cases | exact | mean field score | cost USD | latency p50 / p95 ms |
|---|---|---|---|---|---|
| chat | 8 | 88% | 0.969 | 0.0736 | 2750 / 9554 |
| relations | 16 | 81% | 0.874 | 0.0083 | 2650 / 30235 |
| all | 24 | 83% | 0.905 | 0.0819 | |

## By language

| lang | cases | exact | mean field score |
|---|---|---|---|
| tr | 12 | 83% | 0.903 |
| en | 12 | 83% | 0.908 |

## Per field

| stage | field | n | accuracy |
|---|---|---|---|
| chat | classification | 8 | 100% |
| chat | note | 8 | 100% |
| chat | reference | 8 | 88% |
| chat | targets | 8 | 100% |
| relations | amount | 11 | 91% |
| relations | direction | 6 | 83% |
| relations | distanceM | 4 | 75% |
| relations | frame | 6 | 83% |
| relations | kind | 13 | 92% |
| relations | noExtraClauses | 13 | 92% |
| relations | noForbiddenKind | 2 | 100% |
| relations | referenceId | 13 | 92% |

## Per case

| case | lang | stage | exact | score | misses | in/out/cacheR tokens | USD | ms | note |
|---|---|---|---|---|---|---|---|---|---|
| chat-closer | tr | chat | yes | 1.00 | - | 2/200/0 | 0.0281 | 9554 |  |
| chat-closer | en | chat | yes | 1.00 | - | 2/195/9380 | 0.0064 | 5767 |  |
| chat-distance-1.5m | tr | chat | yes | 1.00 | - | 2/207/9380 | 0.0066 | 2750 |  |
| chat-distance-1.5m | en | chat | yes | 1.00 | - | 2/202/9380 | 0.0065 | 1875 |  |
| chat-between | tr | chat | yes | 1.00 | - | 2/192/9380 | 0.0061 | 2662 |  |
| chat-between | en | chat | NO | 0.75 | reference | 2/147/9380 | 0.0057 | 2145 |  |
| chat-zone-centre | tr | chat | yes | 1.00 | - | 2/282/9380 | 0.0073 | 3522 |  |
| chat-zone-centre | en | chat | yes | 1.00 | - | 2/232/9380 | 0.0068 | 3081 |  |
| rel-closer-little | tr | relations | NO | 0.00 | - | 0/0/0 | 0.0028 | 30235 | AI_TIMEOUT |
| rel-closer-little | en | relations | yes | 1.00 | - | 1352/119/0 | 0.0007 | 8243 |  |
| rel-closer-slight | tr | relations | yes | 1.00 | - | 1357/193/4409 | 0.0003 | 3542 |  |
| rel-closer-slight | en | relations | yes | 1.00 | - | 1354/135/4409 | 0.0002 | 2099 |  |
| rel-farther-much | tr | relations | yes | 1.00 | - | 1358/239/4409 | 0.0003 | 2588 |  |
| rel-farther-much | en | relations | yes | 1.00 | - | 1351/153/4409 | 0.0003 | 2607 |  |
| rel-displace-toward-10cm | tr | relations | yes | 1.00 | - | 1360/227/4409 | 0.0003 | 2061 |  |
| rel-displace-toward-10cm | en | relations | NO | 0.14 | kind, direction, frame, distanceM, referenceId, noExtraClauses | 1354/138/4409 | 0.0002 | 1955 |  |
| rel-displace-left-20cm | tr | relations | yes | 1.00 | - | 1315/592/4409 | 0.0005 | 3861 |  |
| rel-displace-left-20cm | en | relations | yes | 1.00 | - | 1313/273/4409 | 0.0003 | 2157 |  |
| rel-displace-north | tr | relations | NO | 0.83 | amount | 1316/272/4409 | 0.0003 | 1930 |  |
| rel-displace-north | en | relations | yes | 1.00 | - | 1310/275/4409 | 0.0003 | 2650 |  |
| rel-negated-closer | tr | relations | yes | 1.00 | - | 1367/638/4409 | 0.0005 | 4320 |  |
| rel-negated-closer | en | relations | yes | 1.00 | - | 1359/459/4409 | 0.0004 | 4281 |  |
| rel-near-explicit | tr | relations | yes | 1.00 | - | 1353/547/4409 | 0.0005 | 5196 |  |
| rel-near-explicit | en | relations | yes | 1.00 | - | 1349/473/4409 | 0.0004 | 3336 |  |
