# AI-30 — PR #138 independent review: fixes before merge

Source: independent review of PR #138 (head 82fe53c8, 2026-11-13), run by the owner's reviewer in an isolated
local stack. Finding IDs (Y = high, O = medium, D = low) follow that report.

## In scope (this round)

### Y1 — one proposal card per turn
`chat.service.ts` keeps one card slot per turn (`turnCards.placement`); a second `propose_*` in the same turn silently
replaces the first while the reply promises both. Fix (smallest safe change, no SSE/api-client contract change):
- Server: the second `propose_*` call in one user turn returns a tool error `ONE_CARD_PER_TURN` (with a short hint:
  "one change card per turn; tell the user the next change will follow after this one is applied") and does not touch
  the existing card.
- Prompt: rule "at most one propose_* per turn; if the user asks for two changes, prepare the first and say you will
  prepare the next one in the following message".
- Test: remove + wall paint in one turn → one card (the first), second call gets `ONE_CARD_PER_TURN`.

### Y2 — targeted move independent of seating groups
Targeted move (`moveTargets`/`moveItemIds`/`moveReference*`) is only in the chat tool schema when `AI_SEATING_GROUPS`
is on. It does not use the seating generator. New flag `AI_TARGETED_MOVE` (env schema, default **off** so production
equals main until the owner turns it on); the chat tool schema, the server referent resolver and `enforceTargetedLock`
depend on `AI_TARGETED_MOVE` only. `AI_SEATING_GROUPS` keeps gating the generator/archetypes only.

### Y3 — chat ships off by default
`AI_CHAT_ENABLED` default becomes `false` in `env.schema.ts`; local `.env`/test env set it explicitly where needed.
`infra/.env.production.example` documents `AI_CHAT_ENABLED`, `AI_CHAT_ANON_ENABLED`, `AI_TARGETED_MOVE`,
`AI_SEATING_GROUPS` (all off). A separate monthly chat budget cap is a product decision → not built here (see open
decisions).

### Y4 — abort records real usage
On a user stop / disconnect mid-stream, the ledger records input usage (from `message_start`) plus the output actually
streamed (delta usage if present, else an estimate from streamed characters), never the worst-case reservation and
never zero.

### Mediums / lows taken
- O1: text the model streams in a turn that ends in `tool_use` is not shown as part of the final answer (send a
  `reset_text` notice or hold it back).
- O6: `AI_BUSY` / `AI_RATE_LIMITED` / `AI_TIMEOUT` map to distinct SSE error codes; the web shows a specific message.
- O7: fast mode without design tools: prompt tells the user to switch to Balanced for design changes.
- O8: retention also deletes `ai_chat_messages` older than the cutoff by `created_at`; account deletion removes the
  user's AI conversations.
- O10: OFL-1.1 notice for Bricolage Grotesque in `THIRD_PARTY_NOTICES.md`.
- O4: wall paint / opening / placement / rearrange cards get an applied state and disabled button (same pattern as
  replace/remove).
- D2: `out/` ignored; D5: `Object.hasOwn`; D6: no implicit coercion of `text`; D7: clear the chat-resume session key on
  logout.

## Deferred (documented, not in this round)
O2 (reservation sizing vs plan caps), O5 (verify JWT before the 6 MiB parser), O9 (PR description list), O11 (stale
card check), O12 (strict-tool fallback), O13 (flag-on screenFit drops user items — flag stays off), O14, D1, D3, D4,
D8–D13. AI-29 seating groups stay off in production (unseen rooms: B flow worse in 3/6).

## Open owner decisions
1. Turn `AI_TARGETED_MOVE` on in production?
2. A separate monthly chat budget (`AI_CHAT_MONTHLY_BUDGET_USD`) instead of sharing the 20 USD AI budget?
3. Live `AI_CHAT_ENABLED` / `AI_MONTHLY_BUDGET_USD` values, and whether the live plan codes match the migration's
   `UPDATE` targets (`user_free`, `user_premium_monthly`, `user_premium_annual`).
