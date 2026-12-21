# Renoda design assistant: chat furniture moves

A short overview of how the chat assistant turns a request like "Kapıya yakın olan lambaderi camın oraya taşı" into a verified
change in the editor, how it is measured, and which flags it needs. Detailed specs live in `docs/tasks/ai/` and
`docs/tasks/live-eval/FIX-01-spec.md`.

## Flow

1. **Chat (LLM).** The model reads the design (`get_my_design`) and calls `propose_rearrange` with *structured* slots: which
   item(s) (`moveTargets`, category + selector), a reference item or opening (`moveReference`, `moveOpening`) and destination
   clauses (`destination`). Free text is never executed.
2. **Chat-time checks (deterministic).** `apps/api/src/ai/chat/design-tools.ts` resolves the items, picks sides, walls and
   corners (`packages/scene-engine/src/layout/graph/resolveSlots.ts`), and refuses requests that cannot work before a card is
   shown: unknown or ambiguous items (one question), out-of-reach distances, occupied spots (names the blocker), conflicting
   clauses, and free-text constraints nothing can verify.
3. **Card → propose (no LLM).** Pressing the card calls `POST /designs/:id/ai/propose`. The targeted executor
   (`apps/api/src/ai/propose/targeted-executor.ts`) generates candidate poses, validates them (collisions, door swing and walkway,
   windows, room bounds) and measures every clause (`packages/scene-engine/src/layout/graph/intent.ts`). A verified result is
   applied with undo; a partial result asks for approval and names what is missing.

## Destination vocabulary

| Kind | Example |
|---|---|
| closer / farther / near / distance | "sehpayı kanepeye yaklaştır", "1,5 m uzağa koy" |
| displacement (view, world or toward/away) | "30 cm sola", "kuzeye 10 cm", "pencereye doğru 50 cm" |
| between | "sehpayı kanepe ile TV ünitesinin ortasına koy" |
| beside (left / right / both) | "kanepenin yanına", "pencerenin iki yanına" |
| facing / rotate | "TV'ye baksın", "90 derece döndür" |
| against_wall / away_from_wall | "duvara yasla", "pencerenin karşısındaki duvara", "duvardan 20 cm ayır" |
| in_front_of / opposite / corner | "kanepenin önüne", "TV'nin karşısına", "boş köşeye", "iki ayrı köşeye" |

Doors and windows are references too (`openingId`): a tall item never stands in front of the glass (sill + 5 cm), and nothing is
placed inside a door swing or its walkway.

## Measurement

`docs/tasks/live-eval/` holds an 86-prompt set (`prompt-set-v1.md`, `prompts-v1.mjs`) and a black-box runner
(`run-live-eval.mjs`) that drives the real API with the real model on a disposable seeded user and records tool calls, card
outcomes and propose latency (budget stop per run).

| Live run (46 move prompts) | Correct or honest refusal | Card latency |
|---|---|---|
| Before FIX-01 (2026-12-07) | 22 % | 2–42 s |
| After FIX-01 parts 1–9 | 37 % | 0.07–0.7 s |
| After FIX-02 | 74 % | 0.1–2 s |
| After FIX-02/03 (2026-12-09) | 85 % | 0.05–0.9 s |

"Honest refusal" means the room really leaves no valid spot (verified on the scene) and the assistant says why and offers an
alternative. Known gaps: centring a rug under a table, and a few moves that still end unresolved.

## Flags

| Flag | Default | Notes |
|---|---|---|
| `AI_TARGETED_MOVE` | on | Structured move fields in the chat tool. |
| `AI_TARGETED_EXECUTOR` | on | Deterministic executor for structured destinations. |
| `AI_ACTION_PLAN_EXECUTOR` | on | Multi-step plans and honest partial cards. |
| `AI_TOOL_RECOVERY` | on | One bounded self-correction after a tool error (scope-checked). |
| `AI_SEMANTIC_CORRECTION`, `AI_PLAN_REPLAN`, `AI_DESIGN_ALTERNATIVES_DEV` | off | Dev/test only; rejected in production. |

Setting any of the first four to `off` is the kill switch: the assistant falls back to the previous behaviour.
