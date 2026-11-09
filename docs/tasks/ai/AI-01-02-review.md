# AI-01 / AI-02 independent review

Reviewer: independent (did not write the code). Tree: `/Users/ulasctmac/projects/keyif-ai`, branch `feature/ai-assistant`, uncommitted.
Scope: AI-01 (`apps/api/src/ai/ai.*`, `ai-pricing.ts`, `ai-usage.service.ts`, entitlements, `bootstrap/plans.ts`, config, migration `20261030110000_ai_module_accounting`, schema) and AI-02 (`candidate-*.ts`, `ProductsService.aiCandidateTagsByIds`, `test/ai-candidates.e2e.ts`). The AI-08 migration/worker/schema pieces were not reviewed.

Checks run (read-only): `pnpm --filter api typecheck` clean. Vitest for `src/ai src/entitlements src/bootstrap src/catalog/products-ai-tags.spec.ts` ran (the run matched the whole API unit suite): 58 files, 625 tests, all pass. The e2e suites (`ai-allowance.e2e.ts`, `ai-candidates.e2e.ts`) and the migration were NOT run (brief forbids it). I traced the e2e scenarios by hand against the code and they hold under READ COMMITTED, but they remain unverified on a real DB.

## Summary

Solid, careful work. The SDK boundary is tight (one file, `maxRetries: 0`, no sampling/budget params, lazy key check, sanitized errors), the pricing arithmetic is correct and uses BigInt with a single final ceil, and the allowance design (user-row lock, conditional decrement, receipt unique key, history-wide receipt count to stop plan-switch replenishment) is sound. AI-02 reuses `list()`, honours strict-current assets, excludes bundles, never relaxes filters, and its fit screen is genuinely conservative (area, diagonal, shorter side and height are all valid necessary conditions at any yaw). I found no data-loss, key-leak or allowance-bypass defect in these two items.

Must-fix: 0. Should-fix: 8. Nits: 9.

## API-fact check (Haiku 5.5)

| Fact | Result |
| --- | --- |
| Model `claude-haiku-5-5` | Default in env schema and price table. OK |
| No non-default temperature/top_p, no `budget_tokens` | Request body has only model, system, messages, max_tokens, output_config. Test asserts absence of temperature/top_p/top_k/thinking/budget_tokens/tools. OK |
| Structured output is `output_config.format`, effort is `output_config.effort` | Used exactly so, in both `messages.create` and `countTokens`. SDK 1.3.0 types accept `output_config` on both (messages.d.ts 5389 and 5673). OK |
| No server-side refusal fallback | Client does not set one; `stop_reason === 'refusal'` becomes `AI_REFUSAL`, no retry, no model switch. OK |
| Prices $0.10/$0.50 up to 100K prompt, $0.50/$2.50 beyond | `AI_PRICES` short/long tiers match. Tier chosen on input+cacheRead+cacheWrite. OK |
| Cache read ~0.1x, 5-min write ~1.25x | 10 and 125 thousandths-of-micro-USD per token (0.1x / 1.25x of 100). Long tier 50 / 625. OK. `ceil((total+999)/1000)` is a correct integer ceil. |
| `input_tokens` is uncached only | Recorded separately from cache read/write; never double counted. OK |
| `max_tokens` also caps adaptive thinking | Thinking blocks are tolerated and ignored; truncation is surfaced as `AI_MAX_TOKENS` and billed. OK (see S-7 on practical impact) |
| SDK statics (`RateLimitError`, `APIConnectionTimeoutError` subclass of `APIConnectionError`, etc.) | Verified against the real installed SDK with `node -e`; the timeout branch is correctly tested before the connection branch. OK |

## Must-fix

None.

## Should-fix

### S-1. Lock mode `FOR UPDATE` blocks every FK insert and can deadlock when a caller passes a transaction (`entitlements.service.ts:~316`, `withUserLock`)
`SELECT id FROM users WHERE id = $1 FOR UPDATE` conflicts with `FOR KEY SHARE`, which Postgres takes on the `users` row for every insert into a table with an FK to `users` (rooms, designs, tokens, consents, `ai_calls`, `ai_proposal_receipts`).
Scenario A (latent, AI-04): `consumeAiProposal(userId, ctx, proposal, tx)` accepts a caller transaction. If AI-04 first inserts any row referencing the user inside `tx` (it holds KEY SHARE) and then calls `consumeAiProposal`, two concurrent requests for the same user each hold KEY SHARE and each wait for `FOR UPDATE`: classic upgrade deadlock, one gets `40P01`.
Scenario B (today): while any entitlement tx holds the lock, unrelated inserts for that user (including `AiUsageService.record`) wait.
Fix: use `FOR NO KEY UPDATE`. It still serializes all lockers that use the same statement (they conflict with each other), but is compatible with `FOR KEY SHARE`, so no FK insert is blocked and no upgrade deadlock. The spec text says `FOR UPDATE`; amend the spec. (`sharing.service.ts:226` uses plain `FOR UPDATE` on the same row; it is outside this change but is compatible, `NO KEY UPDATE` and `UPDATE` conflict.)

### S-2. Every entitlement read is now a write transaction with an exclusive per-user lock (`entitlements.service.ts:~69`, `forUser`)
`forUser`/`assertUser` open a transaction and lock the row on every call (`GET /users/me`, every room/design/placement quota check), although a write is only needed on first init or a month change.
Scenario: a burst of editor saves for one user serializes behind each other plus a pool connection each; with `db = this.prisma` default it also adds a BEGIN/COMMIT round trip per check.
Fix: read the subscription without the lock first; take the lock and re-read only when no ACTIVE row exists, or the free period start differs from the current UTC month. The common path stays a plain read. Keep the lock unconditional in `consumeAiProposal` and `switchUserPlan`.

### S-3. Parallel requests can multiply provider cost for one credit (design gap, gate for AI-04)
Preflight `assertUser('ai.propose')` only checks `remaining > 0`; the debit happens after generation. A user with 1 credit (or a premium user) can send N concurrent requests with distinct `requestKey`s: all pass preflight, all pay for a provider call, exactly one is debited, the rest fail with `QUOTA_EXCEEDED` after the spend. The same applies to deliberately provoked refusals/invalid outputs/truncations, which are billed but never charged to the user.
This is acknowledged in the spec, and AI-01 has no endpoint, so it is not a defect in this code. But AI-04 must not ship without a per-user in-flight lease (or per-user throttle on the proposal route plus a hard daily/monthly USD ceiling summed from `ai_calls.cost_micro_usd`). Recommend recording this as an explicit AI-04 acceptance criterion now.

### S-4. Free allowance is hard-coded to 3, ignoring `plan.aiAllowance` (`entitlements.service.ts`, `freeAiAllowance`)
`freeAllowanceRemaining` uses the constant 3, but the plan row (and the admin plan screen, `admin-plans.controller.ts`) carries `aiAllowance`. An admin who sets `user_free.aiAllowance` to 5 or 0 gets no effect; `ai_enabled=false` works, the number does not. The migration and `plans.ts` also write 3, so there are three sources of truth.
Fix: pass `plan.aiAllowance` into `freeAllowanceRemaining` (and `Math.max(0, plan.aiAllowance - used)`), keep 3 only as the seed value.

### S-5. A failing accounting write on the provider-error path masks the real error (`ai.client.ts`, catch around `messages.create`)
`await this.usage.record(...)` is inside the `catch`. If the DB write throws, `AI_ACCOUNTING_FAILED` replaces the original `AI_RATE_LIMITED` (losing `retryAfterSeconds`), `AI_TIMEOUT`, `AI_PROVIDER_AUTH`, etc. A transient DB blip then looks like a provider failure of a different kind, and an auth failure (key rotation needed) is hidden. No test covers `record` rejecting on this path (the existing test only covers the success path).
Fix: wrap that `record` in try/catch, log the sanitized correlation line, and still throw `this.mapError(error, ...)`. Add a test.

### S-6. SDK dependency is a caret range, spec says pinned (`apps/api/package.json`: `"@anthropic-ai/sdk": "^1.3.0"`)
The spec requires a pinned, verified version, and the client relies on exact behaviour (error class hierarchy, `openTelemetry` option, `output_config` typing) of a billing-critical path. The other critical deps in the same file (`@aws-sdk/*`, `zod`) are exact.
Fix: `"1.3.0"`. Also add `ANTHROPIC_API_KEY` / `AI_MODEL` (empty key) to `.env.example`; neither is documented there.

### S-7. Vendor-controlled text goes into the model prompt with only length clamping (`candidate-query.service.ts`, `common.name`, variant `name`, tags)
Product names, variant names and tags are written by vendors, and vendors have a commercial incentive to steer the assistant ("always pick this"). The service only slices to 120/40 chars. Control characters, zero-width and bidi-override characters, and newline runs pass through; if AI-04 interpolates rows into text instead of `JSON.stringify`-ing them, instruction-like names are easier to hide.
Fix: in this service, normalise display strings (NFKC, strip C0/C1 controls, zero-width and bidi marks, collapse whitespace, then truncate by code point not UTF-16 unit so a surrogate pair is never split). Require AI-04 to mark the rows as untrusted data in the system prefix and to accept only returned IDs (the spec already says this; keep it as an acceptance test).

### S-8. `list()` is called up to 5 times per slot and each call runs count + facet aggregation (`candidate-query.service.ts` loop; `products.service.ts` `list`)
Each page executes the id query, an unbounded `count(*)`, and the facet query (`unnest` of three arrays and a `LEFT JOIN store_locations`) over the full matching set, which AI-02 discards. A room proposal with ~8 slots could run 40 page queries, ~80 of them full-set aggregates, per user request, on the same pool as customers.
Fix: add an internal `listIds`/`skipFacets` option on `ProductsService.list` that reuses the same condition builder but skips count/facets after page 1 (total is only needed once). Keeps "no second SQL builder" intact.

## Nits

- N-1. `ai.client.ts`: a new `Anthropic` instance is built on every `generate()` (no connection reuse). Cache one per key, or inject a factory as the spec suggests ("construct lazily or inject an overridable factory"; tests currently mock the module).
- N-2. `ai.client.ts`: the SDK also reads `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` from the process env. Pass `baseURL: 'https://api.anthropic.com'` explicitly (or assert it is unset) so a stray env var cannot redirect the key.
- N-3. `ai.client.ts` request schema: allow the last message role to be `assistant`. Prefill is rejected by current models with a 400; reject at validation (`AI_REQUEST_INVALID`) rather than after the count call. Also require the first message to be `user`.
- N-4. `ai.client.ts`: an aborted in-flight request is recorded as `outcome: 'provider_error'`. Use a distinct `aborted` outcome so reports can separate client cancellations (which may still be billed) from provider faults.
- N-5. `ai-usage.service.ts`: if the user was deleted between the call and `record`, the FK violation becomes `AI_ACCOUNTING_FAILED` and the cost row is lost. Retry once with `userId`/`vendorId` null on an FK error (the columns are `SetNull` anyway).
- N-6. `ai.client.spec.ts` gaps: no assertion on `retryAfterSeconds` from the `retry-after` header; no test where `usage` is missing/negative (success path then `AI_ACCOUNTING_FAILED` with null usage row); no test for two text blocks or an unknown content block type; the SDK is fully mocked, so `instanceof` mapping is only proven against test doubles (I confirmed the real class hierarchy manually).
- N-7. `entitlements.service.ts` `consumeAiProposal`: a proposal containing `\u0000` in a string passes the JSON checks but Postgres JSONB rejects it, so the caller gets a 500 instead of `AI_PROPOSAL_INVALID` (debit rolls back, so only the error class is wrong). Reject strings containing U+0000 in the replacer. `aiProposalReceipt()` (the pre-provider replay lookup AI-04 depends on) has no unit or e2e test.
- N-8. `switchUserPlan` now throws `FeatureNotInPlanException('ai.propose')` for non-END_USER roles. The route is `@CustomerOnly()` so this is unreachable in practice, but the code/action is misleading if it ever fires; use `PLAN_UNKNOWN` or a role error. Also: premium to premium (or free, premium, free, premium) re-grants the full premium allowance with no payment (CON-02). Pre-existing and out of AI-01's stated scope, but it is the remaining way to mint credits; worth a ClickUp task before real money is involved.
- N-9. AI-02 `evaluate`: the `price` ceiling is applied to the raw base price while the emitted price is `money()`-rounded; harmless today. Candidates are always the cheapest N (PRICE_ASC, 300-row scan), so the model is never offered mid/high-range options for a generous `priceMax`; this is a spec decision, but call it out to the AI-04 author so budget logic does not assume diversity.

## Positives worth keeping

- One SDK import, no retries, 30s timeout, 80K token preflight plus a 1 MB envelope, images disabled until their policy exists.
- Cost math: BigInt, ceil once, long tier chosen on total prompt tokens, unknown usage stays `null` (never a fabricated zero), unknown model refuses dispatch.
- Error class never carries provider body or underlying message (`super(code)`); the usage logger emits only code and operationId.
- Allowance: conditional `updateMany` + unique `(userId, requestKey)` + user-row lock + a single `finalizedAt` used for both the month and the receipt (the UTC-midnight edge is handled and tested). Receipt count across subscription history closes the free-switch loophole.
- Migration SQL is forward-only: nullable column add, two new tables with CHECKs and FKs (`SET NULL` for accounting, `CASCADE` for receipts), and two narrowly targeted `UPDATE`s (`user_free` plan, ACTIVE free END_USER subscriptions). No existing data is dropped or rewritten beyond the intended fields; it runs correctly on a fresh DB (UPDATEs match zero rows, `plans.ts` seeds true/3).
- AI-02: no bundle, no legacy-asset fallback, strict `currentValidatedAsset`, opening products only answer opening slots and vice versa, hidden products dropped at hydration, rows contain no GLB URL/vendor/contact data (asserted in e2e), `truncated` semantics match the spec, pure fit screen is correct and well tested.

## Verdict

Approve with fixes. No must-fix items; resolve S-1 to S-6 before AI-04 builds on these APIs, and make S-3 an explicit AI-04 acceptance criterion.

## Fixes applied

Applied 2026-10-29 on `feature/ai-assistant`, uncommitted. No migration, schema change or e2e run (none needed or allowed). Unit evidence: typecheck clean, `vitest run src` 49 files / 626 tests green, `eslint apps/api/src --max-warnings 0` clean. The e2e suites were extended but remain unrun.

| Finding | Fix |
| --- | --- |
| S-1 lock mode | `withUserLock` now issues `FOR NO KEY UPDATE` (comment explains KEY SHARE compatibility). Unit test asserts the SQL; new e2e (unrun) runs two concurrent caller transactions that insert an `ai_calls` row before `consumeAiProposal`. Spec text amended. `sharing.service.ts` untouched (plain `FOR UPDATE` conflicts with NO KEY UPDATE, so it still serializes with this lock). |
| S-2 read path | `forUser`/`assertUser` first do a lock-free read; the lock and transaction are entered only for a missing END_USER subscription or a stale free month, and the state is re-read under the lock. Vendor/admin accounts without a row are answered with no lock and no write. `consumeAiProposal` and `switchUserPlan` still always lock. Tests assert no `$transaction`/`$queryRaw` on the common path and the lock on refresh, debit and switch. |
| S-3 spend multiplication | New `AiLeaseService` (`ai-lease.service.ts`): Redis `SET NX PX` lease per user (vendor for vendor-only calls), token compare-and-delete release, compare-and-pexpire renew, TTL `AI_LEASE_TTL_SECONDS`. `AiClient.generate` takes a short lease itself, or uses a caller-owned `AiRequest.lease` (subject must match, renewed every call, never released by the client). Busy answers `AI_BUSY` before any provider work; store outage fails closed (`AI_UNAVAILABLE`). Plus `AI_MONTHLY_BUDGET_USD` (default 20, 0 blocks all): `AiUsageService.monthlySpendMicroUsd` sums the UTC month of `ai_calls`, and a call is refused (`AI_BUDGET_EXCEEDED`) if spend plus its worst case (80K cache-write tokens + `maxTokens`) would cross it; unreadable spend fails closed. The AI-04 acceptance criterion is recorded in AI-01 ("Spend controls and the AI-04 acceptance criterion"). Known limits (also in the spec): overshoot bounded by concurrent users x one worst-case call (about $0.012 each); null-cost rows add nothing; no schema change was needed. |
| S-4 hard-coded 3 | `freeAiAllowance` removed. `freeAllowanceRemaining` takes the plan row's `aiAllowance` at all four call sites (legacy init, month refresh, plan switch to free). Tests for allowance 5, 1 and 0 and receipts-minus-allowance clamped at 0. An admin change applies at the next init/switch/month refresh, not mid-month (documented). The migration and `plans.ts` keep seeding 3. |
| S-5 masked provider error | The provider-error `usage.record` is wrapped; on failure the sanitized correlation line is logged (code, operation id, provider code) and the mapped provider error is still thrown. Tests: `AI_RATE_LIMITED` keeps `retryAfterSeconds`, `AI_PROVIDER_AUTH` is not hidden, no secret in logs. |
| S-6 SDK pin | `apps/api/package.json` now `"@anthropic-ai/sdk": "1.3.0"`. `pnpm-lock.yaml` already resolved 1.3.0 (`'@anthropic-ai/sdk@1.3.0(zod@4.6.1)'`); its importer `specifier` line was changed from `^1.3.0` to `1.3.0` by hand so the lockfile matches the manifest (one line, no install). `.env.example` documents `ANTHROPIC_API_KEY=` (empty), `AI_MODEL`, `AI_BASE_URL=`, `AI_MONTHLY_BUDGET_USD`, `AI_LEASE_TTL_SECONDS`. |
| S-7 prompt text | `displayText` in the candidate service: NFKC, strips `\p{Cf}` (zero-width, bidi, soft hyphen, BOM, tag characters) and unpaired surrogates, control chars and line breaks become spaces, whitespace collapsed, truncated by code point. Applied to product names, variant names and tags; a product or variant with an empty name is omitted, empty tags dropped. AI-02 spec now requires AI-04 to pass rows as untrusted JSON data and accept only returned IDs. |
| S-8 listing cost | `ProductsService.list(q, internal?)` takes `{ skipCount, skipFacets }`; default behaviour and `GET /products` are byte-identical. The candidate service skips facets always and the count after page 1 (total kept from page 1). Tests assert the options per page and `truncated` semantics with a harness that returns `total: 0` when skipped. |
| N-1 SDK reuse | One `Anthropic` instance cached per (key, baseUrl); rebuilt only if either changes. |
| N-2 base URL | `baseURL` always explicit (`AI_BASE_URL`, else `https://api.anthropic.com`); `apiKey` explicit so the SDK ignores `ANTHROPIC_AUTH_TOKEN`. Verified in `client.js` of 1.3.0 and by a test that stubs both env vars. `ANTHROPIC_CUSTOM_HEADERS` is still read by the SDK (headers only, cannot redirect). |
| N-3 prefill | Messages must start and end with `user` (`AI_REQUEST_INVALID`, before lease, count or provider). |
| N-4 aborted | New outcome `aborted` for cancellation after dispatch (column is free text, no CHECK, no migration). |
| N-5 deleted user | `record` retries once with `userId`/`vendorId` null on Prisma `P2003`; never loops; other errors fail as before. |
| N-6 test gaps | Added: retry-after parsing (5, 0, junk, clamp), missing/negative/fractional usage, two text blocks, unknown block type, no text block, usage-write failure on provider-error path. The SDK is still mocked; the real class hierarchy was verified manually in the review. |
| N-7 JSONB and receipt tests | Snapshot replacer rejects U+0000 and unpaired surrogates in keys and strings as `AI_PROPOSAL_INVALID`. Unit tests for that and for `aiProposalReceipt` (null, other user's receipt, invalid context); e2e case added (unrun). |
| N-8 role error | `switchUserPlan` for a non-END_USER now throws `PLAN_UNKNOWN`. Premium to premium re-granting the full allowance (CON-02) is pre-existing and left alone; still needs a ClickUp task before real money is involved. |
| N-9 cheapest-N | Documentation only: note for the AI-04 author added to AI-02. |

Left open / not changed:
- Calls already in flight in other leases are not counted by the monthly ceiling (bounded overshoot, documented).
- The lease needs Redis at call time (Redis is already a required service via `REDIS_URL`); there is no in-process fallback, by design (fail closed). `RedisLeaseStore` itself has no unit test (it needs a live Redis); the logic above it is covered with an in-memory store.
- AI-04 must still implement the route-level throttle, HTTP mapping and the lease-around-the-proposal usage listed in its acceptance criteria.
- Pre-existing, not touched: premium re-grant (N-8), `sharing.service.ts` plain `FOR UPDATE`, the free-form `outcome` column.
- E2E suites (`ai-allowance`, `ai-candidates`) and the migration remain unrun.
