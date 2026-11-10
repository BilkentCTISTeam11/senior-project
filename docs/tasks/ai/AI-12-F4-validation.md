# AI-12 F4 live validation (2026-11-02)

Owner-approved live spend for F4: up to $1 (hard stop). Brief stage only, claude-haiku-5-5, `AI_LIVE_MAX_USD=1.00`.
Command: `RUN_AI_LIVE=1 AI_LIVE_MAX_USD=1.00 pnpm exec vitest run --config vitest.ai-live.config.ts test/live/ai-propose.live.ts -t "AI-12 F4"`
(run from apps/api; the `pnpm test:ai-live -- … -t` form passes the filter through `--` and runs every live file).

| run | prompt | positives | negatives | adversarial | core 24 on topic | invalid | usd |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | ca161638 | 18/18 | 8/8 | 0/2 (A1 rejected whole, A2 leaked answer) | 24/24 | 0 | ~0.023 (+ ~0.012 other live files run by mistake) |
| 2 | + mixed-request rule, unmet only room wishes | 16/18 (2 AI_TIMEOUT, provider) | 8/8 | 2/2 | 23/24 (b15 "Evimi güzelleştir." off) | 0 | 0.0235 |
| 3 | + "when in doubt on topic", short home examples | 18/18 | 8/8 | 2/2 | 24/24 (essentials 72/74) | 0 | 0.0237 |

Final brief prefix hash `e86b9806…a9f573` (stages.spec.ts). F4 live spend about $0.08 of the $1 allowance; the brief-cache
re-buy is deferred to the next eval run. Residual risk: off-topic false positives on very vague briefs are model-dependent
(run 2 flipped b15 once); production should watch the `AI_OFF_TOPIC` log rate (spec: review above 5 % a week).
