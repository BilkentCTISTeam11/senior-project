# 78 — Chat request key: a resend is not charged twice (R-091 / D11, ClickUp z8tj1j8tjk)

## Problem

`POST /chat/conversations/:id/messages` made a new operation for every request and charged `chat:<operationId>`. When the
connection dropped and the web client's "Tekrar dene" resent the message, the user paid twice.

## Decisions

The body takes an optional `requestKey` (UUID). Without it nothing changes (old clients, anonymous chat). With it, the row
`ai_chat_requests` (unique per user and key) holds the input hash, the operation id and the final answer's message id.

The input hash covers conversation, trimmed text, mode, design and the image bytes. It does not cover `interaction`: that is live
editor state which legitimately changes between attempts.

| Resend of a key                                     | Result                                                                                     |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Different input                                     | SSE error `AI_IDEMPOTENCY_CONFLICT`; nothing charged or stored                             |
| Answer finished (also when the connection had gone) | Replayed from storage: no charge, provider call, new row, or credit / daily / budget check |
| Unfinished, charge `SPENT`                          | Runs again under the same operation: one charge, one daily message, one cumulative ceiling |
| Unfinished, charge `REFUNDED`                       | New operation, charged normally                                                            |
| Unfinished, never charged (stopped between the two) | Same operation, all turn checks, charged once                                              |

A paid rerun skips only the credit and daily-message checks. Plan, mode, chat switch, the monthly AI cost cap and the turn cost
ceiling stay. A partial answer ("Yanıt kesildi") is not an answer. A rerun stores a new user message, as a retry did before.
Two simultaneous sends: the user lease answers the second with `CHAT_BUSY`, and it can be retried with the same key.

Web: only the error "Tekrar dene" reuses the key, and only while mode, design and conversation are unchanged. A new message and a
resend after Stop use a new key (a deliberate stop stays a paid turn).

Rows go with their conversation or user (FK cascade: account deletion, retention sweep).

## Not covered

- The key lives in the page's memory: after a reload, resending is a new message.
- A photo turn has no "Tekrar dene" (unchanged).
- If the 30-day sweep removed the answer of a conversation that is still active, the same key runs the turn again without a new
  charge, inside what is left of the turn cost ceiling.
- A turn whose answer was stored but whose request row update failed runs again under the same charge.

## Checks

- Unit: `ai/chat` (service, DTO, access), `ai/chat-schema.spec.ts`, web `assistant` and `i18n`.
- Database: `pnpm --filter @keyif/api test:migration-chain` (migration and drift).
- Running API and database with a local stand-in for the model server: a dropped connection then a resend (one charge, one new model
  call), a third send (replay, same message id, no model call), changed text (conflict), two simultaneous sends (`CHAT_BUSY`, one
  charge), a provider failure then a resend (one charge), another user with the same key (independent), cascade delete.
