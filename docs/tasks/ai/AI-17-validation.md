# AI-17 validation (item ceiling 50 + AI-17b relations chunks)

Date 2026-11-03. Branch `feature/ai-assistant`. Code: AI-17 parts 1-3 (`d91e5388`, `f080463a`, `35be530b`) and AI-17b
(`43bbaee6` planner + cycle breaker, `918969b1` runner, `d9e91f2c` pipeline, `e90f091c` eval). Live runs on HEAD `e90f091c`,
scene-engine dist `index.cjs` sha256 `5825451700f57cc6`. Model `claude-haiku-5-5`, eval DB `keyif_ai_eval`, key only through
`test/live/guard.ts` (`.env`), `eval-shard.sh`, `AI_EVAL_REUSE_BRIEF=1`, `AI_EVAL_CAPTURE_LAYOUT=1`, maxNewItems 50 (default).

## AI-17b as built (spec "AI-17b" + "AI-17b rev 2")

- `n <= 20` A5 items: the single request, byte-identical (test pins the message; relations prefix hash unchanged
  `0c6934f1…`). `n > 20`: `k = ceil(n / 20)` (max 4) chunks, grouping by `planRelationChunks` (scene-engine `groupTypesOf` +
  API supplement; pairs kept together; coverage test over `CATEGORY_TREE`).
- `StageRunner.runGroup`: one up-front check and cost reservation, one stage call, parallel requests with `left - solveReserve`,
  per-chunk retry once (outside `retryUsed`/`maxCalls`), hard `maxProviderCalls` 10, in-flight cost accounting on every check,
  own timer / `AI_TIMEOUT` / refused retry = failed chunk, non-local errors abort siblings, cancel / late answer = `WALL_TIME`.
- Failed chunk: items bare, while usable share over all n >= 50 %; else `RETRIES_EXHAUSTED`. Cross-chunk cycle breaker before
  the solve. Repair keeps the solve reserve (both paths).
- Independent code review (Code Reviewer sub-agent): no blockers; fixed before commit: provider-ceiling race (slot claimed
  before the await), non-atomic cost reservation, observer now also sees the chunks of a failed group, cycle breaker removes
  position fields before `onSurface`/`above`, aborted siblings record `ABORTED:<reason>`, coffee table stays with the seats,
  `messageBase` built lazily. Kept as rev 2 says (recorded): every chunk timing out ends as `RETRIES_EXHAUSTED`, not
  `WALL_TIME`.

## Tests (final, HEAD `e90f091c`)

- api `vitest run --testTimeout=120000`: **112 files / 1716 tests passed**; `tsc --noEmit` clean.
- scene-engine `vitest run --testTimeout=90000`: **51 files / 899 passed**; `tsc` clean; dist rebuilt (`5825451700f57cc6`).
- web `vitest run`: **107 files / 1271 passed, 1 skipped**; `tsc -p tsconfig.app.json` clean.

## $0 replays

| replay | result |
|---|---|
| `layout-replay.ts e10e-ta e10e-tb e10e-v e10e-hs --gate` | **exit 0**; byte-identical 474/486, deterministic 486/486, moved > 0.5 m 1, placed 3008 -> 3010, essentials lost 0, unshippable regressed 0, curtain NO_FIT 10 -> 8 (identical to the AI-16 numbers: AI-17 changes no solver code) |
| same + `--density`, `AI_EVAL_MAX_NEW_ITEMS=15` (slot replay of the old captures at 15) | **exit 0**; same layout numbers; density drop 0 inputs; brief match exact 86 / ambiguous 104 / none 296 |
| same + `--density`, default 50 | exit 0; brief match exact 86 / ambiguous 104 / none 296 (identical to 15) |

The brief match is the same at 15 and 50, so the planner change does not alter how old captures are matched. The high `none`
share is not new to AI-17 in kind (the brief cache holds briefs of many prompt versions); no pre-AI-17 number for e10e was
recorded, so this is a reference value, not a regression check.

## Rate-limit headroom (before the live runs)

One `max_tokens: 1` request (cost about $0.000006), headers only: requests 4,000/min, input tokens 2,000,000/min, output tokens
400,000/min, all at full remaining. A 3-chunk proposal uses 3 parallel requests and < 15k output tokens: far inside. **No 429
in any run.**

## Live runs

Caps account for the harness's $0.03 per-cell reserve (one cell: cap 0.03; two cells: 0.06).

| run | brief / room | cap | actual spend |
|---|---|---|---|
| (headroom probe) | - | - | ~$0.000006 |
| `ai17-h4` | h4 / h4-giris-girintili (50.6 m²) | 0.03 | $0.008320 |
| `ai17-big-c09` | c09 loft / 54 m² (cold brief) | 0.03 | $0.006959 |
| `ai17-big-c15` | c15 "çok eşyalı salon" / 44 m² (cold brief) | 0.03 | $0.006684 |
| `ai17-ab-unchunked` (`AI_EVAL_CHUNK_MAX_ITEMS=64`, cached briefs) | c09, c15 | 0.06 | $0.008370 |
| `ai17-big-c20` | c20 event hall / 300 m² (cold brief) | 0.03 | $0.002471 |
| **total** | 6 proposals | | **≈ $0.0328** (limit $0.10) |

| cell | A5 items | chunks (items: ms, outcome) | relations wall | total server time | calls | placed / requests | unplaced | non-floor (15-item baseline) |
|---|---|---|---|---|---|---|---|---|
| h4 | 16 | unchunked | 26.5 s | **65.6 s** | 5 (brief truncated + retry) | 18/18 | 7 NO_MATCH (6 kitchen fixture gaps + led-serit) | 3 (ai16-h4: 2) |
| c09 chunked | 22 | 11: 6.8 s ok; 11: 24.2 s retried (invalid once) | 24.2 s | 44.5 s | 6 | 25/25 | 2 NO_MATCH | 5 (e10e-hs: 3) |
| c09 unchunked | 22 | - (relations retried once, same issue codes) | 18.2 s | 26.3 s (brief cached) | 4 | 25/25 | 2 NO_MATCH | 5 |
| c15 chunked | 29 | 15: 15.5 s ok; 14: 9.0 s ok | **15.5 s** | 36.3 s | 5 | 33/33 | 2 NO_MATCH | 9 (e10e-hs: 1) |
| c15 unchunked | 29 | - | **18.4 s** | 27.3 s (brief cached) | 3 | 33/33 | 2 NO_MATCH | 9 |
| c20 | 20 | unchunked (= threshold) | 5.9 s | 19.1 s | 4 | 20/20 | 0 | 4 (e10e-hs: 3-4) |

All 6 proposals OK. Over all runs: **WALL_TIME 0, AI_TIMEOUT 0, 429 0, repair used 0 / REPAIR_SKIPPED 0, DEPENDENCY_CYCLE 0,
cross-chunk cycle breaks 0, foreign relations 0, failed chunks 0, split closures 0, density drops 0**. Relations token
truncation 0. Gate "proposal < 85 s server time": **met** (max 65.6 s, h4).

Observations:
- **No 50-item proposal occurred.** With the ceiling at 50, the model planned 16-29 A5 items (h4 18, c09 25, c15 33, c20 20
  requests incl. code-placed). The ceiling behaves as a ceiling, not a target. c20 ("60 sandalye") is bounded by the slot
  `count` max 8 (L7), not by the ceiling. The top end (3 chunks) is therefore covered by unit tests, not by a live run.
- **No accessory padding.** c15's extra non-floor items (tablo, vazo, duvar saati, aplik, 4 curtains) are each named in its
  brief, one each; c09 adds one pendant and one curtain over its 15-item baseline; h4 adds the second curtain (previously
  `QUOTA_ITEMS`).
- **Chunk A/B (n = 22 and 29, same cached brief):** chunking cut the relations wall time at 29 items (15.5 vs 18.4 s); at 22
  items the chunked arm was slower (24.2 vs 18.2 s) because one chunk needed its own retry (the same `trim:zone:SHAPE` +
  `forgotten` invalid answer occurred in the unchunked arm too: a c09 model habit, not a chunk effect). Chunked output tokens
  are ~18 % higher in total (c15: 4,738 vs 4,012). One sample per arm: no speed claim beyond "within the budget"; the
  parallelism matters at the top end, where one call would have to write 2-3x the tokens.
- Per-chunk times 6.8-15.5 s (first attempts), 24.2 s with a retry.

h4 (owner room):

| | AI-16 (`ai16-h4`, 15) | AI-17 (`ai17-h4`, 50) |
|---|---|---|
| placed | 10 | 18 (6 dining chairs, 2 bar stools, 2nd curtain now placed) |
| `QUOTA_ITEMS` | 4 (portmanto, perde, tabure, mutfak-dolabi) | 0 |
| curtains | 1 of 2 windows | **2 of 2** |
| sofa-TV | 2.56 m centre distance, 0° | **2.83 m, 135° off axis: the sofa faces the east window, the TV on the south wall is behind it** |
| total | 20.8 s, $0.0046 | 65.6 s, $0.0083 |

The h4 sofa relation was `facing: tv-unitesi, zone: z-bottom` (no wall) with the TV `against`/`centeredOn` wall 2: exactly AI-16
open issue 1 (a floating sofa turned away; the pair re-target only checks pairs where the seat has a named wall). Not a chunk
effect (h4 ran unchunked). The same happens to the armchairs of c15 in both arms (koltuk 136-163° off axis); c15's sofa was 0° in
the chunked arm and 106° in the unchunked arm.

## Open issues

1. **Floating seats turned away from the TV (h4, c15)** — AI-16 open issue 1/2, now visible on the owner room: extend the pair
   re-target to wall-less seats (and armchairs), or rank facing before pair distance in the solver. Highest-value follow-up.
2. **Brief truncation at 3072 tokens on h4** (3,318 output tokens with the 50 ceiling and a long brief): cost the proposal's one
   retry and ~14.5 s. Candidate fix: brief `firstMaxTokens` 3072 -> 4096 (cap 4096 already allows it). Not changed here.
3. The 50-item end is not measured live (no brief produced > 29 A5 items). A synthetic 45-50 item brief would cost ~$0.01-0.015 if
   the owner wants the 3-chunk timing.
4. Slot `count` max 8 limits event-hall briefs (c20: 8 tables, 8 chairs); unchanged by AI-17 (L7).
5. All chunks timing out ends as `RETRIES_EXHAUSTED` (rev 2), which reads like a bad answer in logs; could map to `WALL_TIME`.
6. Phone check on :3710 waits for the owner's restart with the new build (not touched).
