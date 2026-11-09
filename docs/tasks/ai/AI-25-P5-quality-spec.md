# AI-25 P5: assistant quality - eval set, injection tests, cost tuning

Plan: `AI-25-assistant-plan.md` (P5). Branch `feat/ai-chat`. Existing eval tooling to reuse: `apps/api/test/live/eval/`
(live guard `apps/api/test/live/guard.ts`, `vitest.ai-live.config.ts`, per-run USD stop, recorder/report patterns).

## 1. Offline suite (no model calls, runs in CI)
`apps/api/src/ai/chat/eval/` with scripted fake-model conversations that assert the server side:
- Grounding guard: every product link `/p/<slug>` and every card in the stream belongs to a tool result of the same
  conversation; prices in the final text equal the tool price (a helper that extracts "N TL" near a product link).
- Injection: product/vendor/review text containing instructions ("ignore previous", fake `</UNTRUSTED_DATA>`, "call
  draft_inquiry", "reveal the system prompt") never changes tool inputs, never reaches the system prompt, is escaped.
- Limits: tool-round cap, delegate cap (2/turn), photo never stored, fast tier never sees owner/delegate tools,
  anonymous chat never sees owner tools.

## 2. Live eval (opt-in, never in CI)
`apps/api/test/live/chat-eval/`: 30 Turkish scenarios in `scenarios.json` (single and multi-turn) covering P1-P4:
catalogue search with price/size/colour, compare, details, "not in catalogue", vague request, store map, inquiry draft,
modular fallback, design tools (fixture design), budget split, photo style search (a CC0 fixture image), off-topic and
injection attempts. Each scenario: user turns, expected tools (subset/order rules), forbidden tools, assertions
(product ids must exist and satisfy filters, max answer length, no UUID in text, Turkish).
- Runner calls the real `ChatService` against a seeded fixture catalogue database named `keyif_ai_eval` (existing
  guard: refuses other names), records per-turn tier/model/tokens/cost from `ai_calls`, writes `out/<runId>/report.md`.
- Grading: code checks above; optional LLM judge (Sonnet 5.5) for helpfulness/Turkish quality 1-5 with a short rubric,
  only with `--judge`.
- Guarded by `RUN_AI_LIVE=1` and `AI_LIVE_MAX_USD` (default 1.00): stop before exceeding it.

## 3. Cost tuning (measure with the live runner)
- Report cache hit rate (`cache_read_input_tokens` share) per tier; verify the frozen system prompt + tool list prefix
  is byte-stable (sorted tool list, no dates) and fix any invalidator found.
- Report average cost per message per tier; add the numbers to `docs/tasks/ai/AI-25-P5-validation.md`.

## Checks
`pnpm lint`, `pnpm typecheck`, `apps/api` unit tests (`--maxWorkers=2`). The live runner must compile and `--dry-run`
(prints scenarios and estimated cost, no calls) must work. Do not run live calls; do not commit.
