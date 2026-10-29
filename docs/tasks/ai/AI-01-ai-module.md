# AI-01 — AI client, usage accounting and proposal allowance

Status: implementation specification only. Based on the approved `AI-00-plan.md`, including owner decisions 1 and 4. No implementation, dependency installation, migration execution or paid calls are part of this document task.

## Goal

Provide one injectable NestJS boundary for structured Claude calls, measurable provider cost, and exactly one allowance debit per successfully generated proposal. CI and ordinary API startup must work without an Anthropic key.

## Verified code and integration points

References describe the source inspected on 2026-10-29; new files below are explicitly proposed.

| Existing source | Relevant behavior |
| --- | --- |
| `apps/api/src/config/env.schema.ts:7`, `:40`, `:62` | Zod environment schema, optional secret precedent, validation entry point. |
| `apps/api/src/config/app-config.service.ts:7`, `:10` | Injectable typed config facade and generic getter. |
| `apps/api/src/app.module.ts:30` | Root Nest module imports; add `AiModule`. |
| `apps/api/src/entitlements/entitlements.service.ts:59`, `:85`, `:105` | `forUser(userId, db?)`; `assertUser(userId, action, count?, db?)`; AI assertion only checks, never decrements. |
| `apps/api/src/entitlements/entitlements.service.ts:115`, `:180` | Plan switching cancels and recreates a subscription with a fresh allowance; legacy END_USER accounts lazily get a default subscription, other roles get a synthetic remaining value of zero. |
| `apps/api/src/bootstrap/plans.ts:30`, `:33`, `:48`, `:63`, `:146` | Free defaults are currently disabled/zero; premium allowances are 50/600; production create-only bootstrap does not update existing plans. |
| `apps/api/src/auth/auth.service.ts:94` | Registration already creates a subscription using the plan allowance. |
| `apps/api/prisma/schema.prisma:196`, `:232` | PlanDefinition and UserSubscription; subscription has no AI period or usage ledger, and only a non-unique user/status index. |
| `apps/api/src/settings/settings.service.ts:16`, `:28` | Existing cost/budget settings are TRY estimates, not provider USD token pricing or a spending enforcement mechanism. |
| `apps/api/test/helpers/app.ts:29`, `apps/api/vitest.e2e.config.ts:8` | Provider overrides for Nest tests; real-DB e2e suite configuration. |

## Scope and files

Create `apps/api/src/ai/ai.module.ts`, `ai.client.ts`, `ai.types.ts`, `ai.errors.ts`, `ai-pricing.ts`, `ai-usage.service.ts` and SDK-mocked tests. Only `ai.client.ts` may import/call `@anthropic-ai/sdk`, including its error classes. Expose application error types without exporting SDK types to consumers. Add a pinned, compatible SDK dependency to `apps/api/package.json` and update the lockfile during implementation, after licence/version verification.

Update the config schema/facade and root module above. Update `apps/api/src/entitlements/entitlements.service.ts`, its proposed `entitlements.service.spec.ts`, `apps/api/src/bootstrap/plans.ts` and existing `apps/api/src/bootstrap/bootstrap.spec.ts`. Add Prisma models/relations and a new forward migration under `apps/api/prisma/migrations/` (choose a fresh timestamp at implementation, never rewrite history). Add `apps/api/test/ai-allowance.e2e.ts` for transactional races. No proposal HTTP endpoint, editor panel, visual judge, model discovery call or real eval in AI-01; those belong to AI-04/09/07.

## Configuration and call contract

Add `AI_MODEL: z.string().min(1).default('claude-haiku-5-5')` and `ANTHROPIC_API_KEY: z.string().optional().default('')`. Expose `config.ai` containing model/key; never serialize that object. An empty key disables calls with `AI_NOT_CONFIGURED`, without breaking module initialization. Construct the SDK lazily or inject an overridable factory. Never log the key, prompts, provider response bodies, user text, image URLs or request headers. Keep provider context limited to the caller-authorized feature data.

Proposed generic `AiClient.generate<T>(request): Promise<AiResult<T>>` takes:

```ts
type AiRequest<T> = {
  feature: 'brief' | 'room' | 'selection' | 'relations' | 'layout-repair' | 'capture-judge';
  userId?: string; vendorId?: string;
  operationId: string; // server-generated correlation, never a credential
  systemPrefix: string; schema: Record<string, unknown>;
  messages: readonly AiInputMessage[]; // internal text/image DTO, validated and size-bounded
  effort: 'low' | 'medium'; maxTokens: number;
  parse: (json: unknown) => T; // local validation, not a trust in provider JSON alone
};
type AiResult<T> = { data: T; callId: string; model: string; durationMs: number };
```

AiInputMessage is a new application DTO: role `user|assistant`, content a bounded array of text blocks or authorized image blocks; do not accept arbitrary SDK payload fields. Initial text-only features must reject image blocks; AI-09 defines its image size/access policy before enabling them.

The wrapper sets model from config, `max_tokens`, `output_config: { format: { type: 'json_schema', schema }, effort }`, and a system text block with `cache_control: { type: 'ephemeral' }` on the stable prefix. The schema and stable instructions precede per-user messages; never pad prompts just to reach the caching minimum. No `temperature`, `top_p`, `top_k`, `budget_tokens`, provider tools or model fallback. Let adaptive thinking use its default; `max_tokens` also caps thinking.

Feature ceilings: brief 2048, room 4096, selection 4096, relations 4096, layout-repair 2048, capture-judge 1024 output tokens. Validate integer `1 <= maxTokens <= feature ceiling` before dispatch. Reject oversized inputs at a conservative 80K-token provider token-count preflight (text bytes have a separate bounded envelope); count calls must also use this same SDK boundary. Set SDK request timeout to 30s and `maxRetries: 0` initially, making cost/attempt accounting explicit. Cancellation must abort the call. A failed request is not automatically reissued by another layer.

## Results and typed errors

Inspect `stop_reason` before JSON parsing. `refusal` -> `AiRefusalError` / `AI_REFUSAL`; `max_tokens` -> `AiTruncatedError` / `AI_MAX_TOKENS`. Never accept partial JSON, retry refusals or silently change model. Only `end_turn` with valid final text and local schema validation is success; thinking blocks are ignored as response data. Unexpected stop reasons/content and malformed or schema-invalid JSON -> `AiInvalidOutputError` / `AI_INVALID_OUTPUT`.

Map SDK `RateLimitError` to `AI_RATE_LIMITED` with sanitized retry-after metadata; `AuthenticationError`/`PermissionDeniedError` to `AI_PROVIDER_AUTH`; `BadRequestError` to `AI_PROVIDER_REQUEST`; `APIConnectionTimeoutError` to `AI_TIMEOUT`; `APIConnectionError` to `AI_UNAVAILABLE`; other `APIError` 5xx to `AI_UNAVAILABLE`, remaining SDK failures to `AI_PROVIDER_ERROR`. Do not pass provider bodies to public errors. These are proposed domain errors; AI-04 maps them to HTTP responses. Application validation and missing configuration errors occur before billing and do not consume allowance.

## Persistent accounting

New `AiCall` mapped to `ai_calls`:

| Field | Proposed Prisma storage / meaning |
| --- | --- |
| id, operationId | String uuid(7) primary key; String correlation id, indexed with feature |
| userId?, vendorId? | Nullable String FKs to User and VendorProfile, onDelete SetNull; add inverse relations |
| feature, model | String, validated against application feature enum and price table |
| inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens | Nullable Int, nonnegative CHECK constraints; null means provider supplied no usage, never fabricated zero |
| costMicroUsd | Nullable BigInt, nonnegative CHECK; rounded once per response |
| stopReason, outcome | Nullable String provider stop; String success/refusal/truncated/invalid_output/provider_error |
| durationMs, createdAt | Int monotonic elapsed duration; DateTime default now() |
| pricingVersion | String identifying the immutable rate table used |

One record per dispatched message attempt, including billable refused, truncated and invalid results. SDK errors without usage have null token/cost fields; not a claim of free usage. Input tokens mean the provider's **uncached** `input_tokens`; preserve `cache_read_input_tokens` and `cache_creation_input_tokens` separately. Request IDs may be recorded as sanitized metadata; response payloads are not stored. Public JSON serializes micro-USD BigInt as a decimal string. Index createdAt, (userId, createdAt), (vendorId, createdAt), (feature, createdAt).

Use the code table for Haiku 5.5: regular input $0.10, output $0.50, 5-minute cache writes $0.125, cache reads $0.01 per million tokens through 100K prompt tokens. Consequently `costMicroUsd = ceil((100*input + 500*output + 125*cacheWrite + 10*cacheRead)/1000)` using integer arithmetic. Total prompt size includes all input/cache classes. Include the >100K tier in the table ($0.50/$2.50/$0.625/$0.05 respectively) to account accurately for an unexpected large response usage even though the request guard rejects such input. Unknown configured model has no implied Haiku price: reject dispatch as `AI_MODEL_UNPRICED`. No one-hour caching or batch rates in this implementation.

Write usage before returning success. A usage persistence failure fails the application call with `AI_ACCOUNTING_FAILED`; a provider call may already have incurred cost, so emit a sanitized operational error with operation/request identifiers and no automatic retry. This is a known accounting failure, not a zero-cost entry. It must not debit proposal allowance.

Pricing and request assumptions checked against the official [Haiku overview](https://platform.claude.com/docs/en/models/haiku-5-5/overview) and [Haiku prompting guidance](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-haiku-5-5) on 2026-10-29. Pin a compatible SDK at implementation; do not call the paid API to verify this spec. Account-specific visual capability probing remains AI-09/owner decision 1.

## Successful-proposal debit and monthly free entitlement

An individual SDK call is not a proposal. AI-04 will call the entitlement preflight before expensive work and finalize once, after the complete proposal passes schema/geometry/cost checks. Refusal, timeout, no valid proposal and later editor acceptance never debit. Returning a validated proposal consumes one even if the user later discards it.

Add proposed `consumeAiProposal(userId, context: {requestKey: string; inputHash: string}, proposal, db?)` on EntitlementsService (not on AiClient). AI-04 computes inputHash server-side from canonical validated request, design/room revision, mode and relevant manual selections; never trust a client-supplied hash. Persist a new `AiProposalReceipt` with id, userId (Cascade), requestKey, inputHash, subscriptionId (SetNull), createdAt, allowancePeriodStart and proposalJson (the validated, bounded proposal snapshot for replay). Unique `(userId, requestKey)`. requestKey is a bounded caller idempotency key bound to that hash; reject reuse with different input as `AI_IDEMPOTENCY_CONFLICT`. Receipt snapshots may contain room design data: expose only to their owner and use existing user deletion cascade; do not send them to logs. AI-04 must check for an existing receipt before provider calls and return its snapshot on a matching replay.

Implement a short Prisma interactive transaction for finalization:

1. Lock the user's `users` row (`SELECT ... FOR UPDATE` through parameterized SQL). Use the same lock in legacy-subscription initialization, AI preflight period refresh and `switchUserPlan`; this serializes subscription changes and prevents two legacy fallback rows. Never hold the lock during provider work.
2. Look up receipt by `(userId, requestKey)`; matching input returns the prior snapshot without debit. Resolve the latest active subscription while locked and recheck feature/remaining allowance against the current plan; a switch during generation cannot bypass gating.
3. Refresh free period if needed, then perform `userSubscription.updateMany` constrained by id, userId, ACTIVE status and `aiAllowanceRemaining > 0`, with `{decrement: 1}`. Require count 1, otherwise existing `QuotaExceededException('ai.propose', ...)` and no receipt.
4. Insert receipt and commit together. Failure rolls back both. Concurrent distinct proposals with one allowance can produce only one successful receipt/returned proposal. Their provider calls are separately accounted even if one loses finalization.

Monthly free means UTC calendar months, three proposals per user per month, with no rollover. Add nullable `aiAllowancePeriodStart: DateTime` to UserSubscription; use the first UTC day of month for free subscriptions only. On initialization/period refresh set remaining to `max(0, 3 - number of this user's successful receipts in the current month)` and periodStart to that boundary. Count receipts across subscription history, including paid proposals, so switching to free cannot mint three more. Already initialized same-month rows keep their decremented remaining; reads never reset it. Refresh occurs in both `forUser` and assertion/finalization paths under the lock. Non-END_USER roles retain the current synthetic fallback and may not initialize a customer allowance. No parallel background reset is necessary.

Change free plan defaults to true/3. The forward migration must specifically update the existing `user_free` PlanDefinition and initialize existing active free rows to three/current UTC month once (there are no AI receipts before this feature); do not run broad seed sync that overwrites admin-edited unrelated plans. Premium 50/600 values, renewal semantics and vendor allowance behavior remain unchanged; free refresh must not reset paid rows. New free registration can leave the nullable period unset and let the first locked entitlement read initialize it. Switching to free must use the same per-user receipt count instead of blindly assigning plan.aiAllowance; repeated free selection cannot replenish quota.

## Plan corrections

- Legacy free accounts are already lazily subscribed (`entitlements.service.ts:187`); the gap is atomic initialization, consumption and monthly refresh, not the complete absence of a fallback.
- The schema has no monthly AI reset machinery, and free PlanPeriod is NONE. Merely changing plans.ts would give a one-time allowance; this spec explicitly adds calendar-month tracking and prevents plan-switch replenishment.
- Production create-only plan bootstrap preserves old false/zero rows (`plans.ts:146`); a targeted forward data migration is needed in addition to changing defaults.
- Admin TRY cost estimates do not replace actual USD usage accounting. Cache tokens have separate prices; the simple $0.10/$0.50 calculation alone undercounts writes.

## Acceptance criteria and tests

- Mocked SDK assertions cover exact model/output_config/cache/max_tokens payload, omission of forbidden sampling/thinking-budget fields, each feature cap, missing key, oversized input and unknown price model.
- Cover success with thinking+text, refusal, truncation, malformed/schema-invalid JSON, unexpected stop reason, each SDK error class, timeout/cancellation and usage persistence failure. No SDK import outside ai.client.ts; no tests use network or a real key.
- Pricing fixtures cover cached/uncached tokens, zero values, non-integral micro-USD rounding, 100K boundary and >100K accounting. Unknown usage remains null.
- Pure mocked entitlement tests cover register/fallback/free period/premium/non-END_USER and same-month reads. Real isolated-DB tests cover two legacy initializers, concurrent last-credit consumers, same-key replay, conflicting input hash, rollback, plan switch during generation, repeated free switches and UTC month rollover.
- Bootstrap tests assert true/3 free and unchanged 50/600 premium; migration review asserts only intended plan/subscription fields change and new accounting rows do not expose prompts.

## Verification commands (implementation stage only)

```sh
pnpm --filter @keyif/api typecheck
pnpm --filter @keyif/api test -- src/ai src/entitlements/entitlements.service.spec.ts src/bootstrap/bootstrap.spec.ts
pnpm --filter @keyif/api exec prisma validate
pnpm --filter @keyif/api test:e2e -- test/ai-allowance.e2e.ts
```

Do not execute these during this docs-only task. Before implementation e2e/migrations, inspect the helpers/global setup and explicitly verify an isolated AI test database, Redis DB and storage bucket; inherited catalog/mobile defaults are not authorization to write them. CI uses an SDK override and no key. Report actual command results later; this spec claims no tests or migration have run.
