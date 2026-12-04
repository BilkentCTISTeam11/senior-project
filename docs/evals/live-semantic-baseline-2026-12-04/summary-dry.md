# RenodaIntent semantic evaluation

phase: dry; records: 1; paid requests in this file: 1; cumulative ledger: 1 calls, 0.0281 USD
models: claude-sonnet-5-5; flags: AI_TARGETED_MOVE=1 AI_SEATING_GROUPS=true AI_RELATIONS_CONTEXT=off AI_DESIGN_RULES=active

## Overall

| stage | cases | exact | mean field score | cost USD | latency p50 / p95 ms |
|---|---|---|---|---|---|
| chat | 1 | 100% | 1.000 | 0.0281 | 9554 / 9554 |
| relations | 0 | - | - | 0.0000 | - / - |
| all | 1 | 100% | 1.000 | 0.0281 | |

## By language

| lang | cases | exact | mean field score |
|---|---|---|---|
| tr | 1 | 100% | 1.000 |
| en | 0 | - | - |

## Per field

| stage | field | n | accuracy |
|---|---|---|---|
| chat | classification | 1 | 100% |
| chat | note | 1 | 100% |
| chat | reference | 1 | 100% |
| chat | targets | 1 | 100% |

## Per case

| case | lang | stage | exact | score | misses | in/out/cacheR tokens | USD | ms | note |
|---|---|---|---|---|---|---|---|---|---|
| chat-closer | tr | chat | yes | 1.00 | - | 2/200/0 | 0.0281 | 9554 |  |
