# AI-25 P5 chat evaluation

Safe planning command (no key/config loading, DB access, output directory or provider calls):

```sh
pnpm --filter @keyif/api eval:chat --dry-run
pnpm --filter @keyif/api eval:chat --dry-run --judge
```

The CLI deliberately refuses execution without `--dry-run`. Paid execution belongs only to the existing opt-in live Vitest configuration. It imports `test/live/guard.ts` first, rejects CI, and additionally requires `RUN_AI_CHAT_EVAL=1`. This task was verified only by compilation, unit tests and dry runs; no live results are claimed.

For a separately authorized future run, the existing database must be **exactly** local `keyif_ai_eval`, provided through `AI_EVAL_DATABASE_URL`. The actual cached config URL must exactly match the requested checked URL before constructing Prisma. A valid fresh-zero shared live-spend file from the existing global setup is required and never reset; filter the invocation to the chat live file only. Both the URL and `current_database()` are checked using the existing eval DB guard plus the exact-name restriction. Nothing creates, resets, migrates or seeds a database automatically. The pre-existing catalogue hash must match `eval/catalogue.fixture.json`. The existing eval user needs a configured enabled customer chat plan with all three tiers, at least two public sofas, a real owned design supplied as `AI_CHAT_EVAL_DESIGN_ID`, and public vendor store locations. The older catalogue seed does not provision these chat-specific prerequisites; the runner fails closed if they are absent. No production or development database is an acceptable substitute.

Future opt-in invocation, **not executed as part of this task**:

```sh
RUN_AI_LIVE=1 RUN_AI_CHAT_EVAL=1 AI_EVAL_DATABASE_URL=postgresql://localhost/keyif_ai_eval \
AI_CHAT_EVAL_DESIGN_ID=<owned-fixture-design-uuid> AI_LIVE_MAX_USD=1.00 \
pnpm --filter @keyif/api test:ai-live -- test/live/chat-eval/eval.live.ts
```

Optional judging uses `AI_CHAT_EVAL_JUDGE=1`; `--judge` only plans it in the dry-run CLI. It calls the configured balanced model (default Sonnet 5.5) with a short 1–5 helpfulness/Turkish rubric and strict JSON scores. Question/answer text is delimited as untrusted data; no photo is sent to the judge.

The per-run default is $1.00 for this harness only; other live tests retain their existing $0.10 default. Every main/router/delegate/photo/judge call passes the run's remaining micro-USD to the production `AiClient`. Its counted-prompt worst-case admission runs before provider streaming. Actual or conservative failure costs debit both `ai_calls` and the existing shared live-spend recorder. Existing global/monthly/plan limits remain active and may stop a run earlier. No model call is retried by the harness.

Records use each intercepted operation ID to read actual `ai_calls` token, model and cost fields. Main, router and worker spend is included in the parent turn's average cost; judge spend is separate but counts toward the run cap. Cache metrics are grouped by actual model tier/model and use read / (fresh + read + write), excluding output. Incomplete/stopped runs are identified explicitly. Unknown measured values are not replaced with dry-run estimates.

Only metadata and fixed grade codes are written to `out/<runId>/report.md`. No prompts, raw responses, raw tool JSON, photos or photo hashes enter reports. The original CC0 fixture image is request-only when a live photo turn is explicitly enabled; see `fixtures/LICENSE.md`. Tool-product grounding is restricted to successful results from the same conversation; a global fixture catalogue allowlist alone is insufficient. Code heuristics for Turkish and nearby prices are regression signals, not a guarantee of model quality.
