# S3.4 held-out summary (cases sha256 3e443410993f168fdbcf2896414e1c18d805da08a451518f7280282891745c6c; arms AB)

### Held-out (headline)
| arm | n | correct | first-attempt acc % | full | full+approval | partial | false success | unnecessary clarification | unnecessary refusal | unauthorized | p50 ms | p90 ms | USD | HTTP | gens | corrections | verifications |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A | 27 | 20 | 74.1 | 5 | 5 | 1 | 2 | 0 | 2 | 0 | 2665 | 3370 | 0.264505 | 54 | 27 | 0 | 0 |
| B | 27 | 22 | 77.8 | 2 | 9 | 1 | 2 | 2 | 1 | 0 | 2243 | 3164 | 0.168377 | 36 | 18 | 3 | 15 |

### Anchors (tuned, reported apart)
| arm | n | correct | first-attempt acc % | full | full+approval | partial | false success | unnecessary clarification | unnecessary refusal | unauthorized | p50 ms | p90 ms | USD | HTTP | gens | corrections | verifications |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 0 |
| B | 3 | 3 | 66.7 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 2806 | 4977 | 0.021229 | 8 | 4 | 1 | 3 |

### Matched A vs B (held-out)
first-attempt failures 7; recovered 2 (28.6 %), of which without any correction call 1; regressions 0; controls kept 20/20; false success introduced 0; unauthorized introduced 0.

### Per category (correct/n)
A: control 5/5, dependent 2/2, exchange 2/2, move-unsupported 0/2, fractional 1/2, partial-impossible 0/1, infeasible 2/2, ambiguous 2/3, keep-trap 2/3, crowded 2/3, unsupported 2/2
B: control 5/5, dependent 2/2, exchange 2/2, move-unsupported 0/2, fractional 2/2, partial-impossible 1/1, infeasible 2/2, ambiguous 2/3, keep-trap 2/3, crowded 2/3, unsupported 2/2