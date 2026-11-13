# OC-04 — The API's Claude client for capture: images, a second model, a capture budget

Status: spec, awaiting architect review (2026-11-13). Umbrella: [OC-00-plan.md](OC-00-plan.md). Branch
`feature/object-capture`. Decided inputs: owner gate G1 (Opus 5.5 builds), [OC-01-results.md](OC-01-results.md)
(findings 1, 3 and the measured costs).

## Goal

`AiClient` (`apps/api/src/ai/`) can carry the capture features: it sends photos, it runs a feature on a model other
than the one global model, it accepts a plain-JSON answer where a structured one is impossible, and capture spending
has its own ceilings. Nothing in this item calls Claude for capture yet (that is OC-08 and OC-10) and no existing
feature may change its request, its model, its price or its limits.

## Verified code (re-verify before building; line numbers drift)

| Location | Today |
| --- | --- |
| `ai.client.ts` `requestSchema` | Features `brief`, `room`, `selection`, `relations`, `layout-repair`, `capture-judge`, `notes`, `existing`. Message content is text only ("Images stay disabled until AI-09 defines their access and size policy"). `schema` is required. `effort` is `low` or `medium`. The whole request may not exceed 1 MiB of JSON. |
| `ai.client.ts` `generate` / `dispatch` | One model for every feature: `config.ai.model` (`AI_MODEL`, default `claude-haiku-5-5`). `countTokens` first (refuses above `MAX_PROMPT_TOKENS` = 80 000), then one non-streaming `messages.create` with `output_config.format = json_schema`. No retries. Unknown usage after an abort or a timeout is booked at the worst case. |
| `ai.client.ts` `assertWithinMonthlyBudget` | One ceiling for everything: `AI_MONTHLY_BUDGET_USD` (default 20), checked against the month's `ai_calls` plus this call's worst case (80 000 prompt tokens as a cache write + `maxTokens` of output). |
| `ai-pricing.ts` | `AI_PRICES` has `claude-haiku-5-5` only, in thousandths of a micro-USD per token, with a `long` tier above 100 000 prompt tokens (never reached: prompts stop at 80 000). `AI_PRICING_VERSION = 'haiku-5-5-2026-10-29'` is written to every ledger row. |
| `ai.types.ts` | `AI_TOKEN_CAPS` per feature (`capture-judge`: 1024). `AiInputMessage` already types an image block (`{ type: 'image', source: { type: 'base64', mediaType, data } }`), which the request schema refuses. |
| `ai-usage.service.ts` | `monthlySpendMicroUsd()` (all features), `userMonthlySpendMicroUsd(userId)`, `operationUsage(operationId)`, `record`. No per-feature or per-vendor sum. |
| `ai-lease.service.ts` | One spending request at a time per subject; `vendor:<id>` is already a subject. |
| `prisma/schema.prisma` `AiCall` | `feature` and `model` are strings; indexes on `(feature, createdAt)` and `(vendorId, createdAt)`. No migration is needed for new feature names or models. |
| `apps/api/test/live/capture/spike.live.ts` | What worked in OC-01: streaming, system prompt cached, photos in the first user message, effort `high` for the builder and `medium` for the referee, 24 000 output tokens for a blueprint, plain JSON for the blueprint (`jsonOf`), a JSON schema only for the referee's score. |

## Design

### 1. Features and their models

New features, each with a token cap in `AI_TOKEN_CAPS`:

| Feature | Use (built in OC-08 / OC-10) | Model setting | Default | Cap (output tokens) |
| --- | --- | --- | --- | --- |
| `capture-precheck` | route advice and shot problems from 1–2 photos | `AI_MODEL` | Haiku 5.5 | 1 024 |
| `capture-build` | the blueprint draft from photos and dimensions | `AI_CAPTURE_BUILD_MODEL` | `claude-opus-5-5` | 24 000 |
| `capture-review` | the builder's review of its own renders | `AI_CAPTURE_BUILD_MODEL` | `claude-opus-5-5` | 24 000 |
| `capture-judge` (exists) | the separate referee's score and note | `AI_CAPTURE_JUDGE_MODEL` | `claude-opus-5-5` | 2 048 |

- A pure function `modelForFeature(feature, config)` is the only place that maps a feature to a model. Every existing
  feature maps to `config.ai.model`, as today. A test pins that.
- `capture-judge` is not used by any code today (verify with a search); raising its cap and giving it its own model
  changes no behaviour.

### 2. Prices

`AI_PRICES` gains `claude-sonnet-5-5` and `claude-opus-5-5`, from the same price table the spike used (cached
2026-11-03; USD per million tokens: Sonnet 2 / 10, Opus 4 / 20 for input / output; a five-minute cache write is
1.25 × input; cache reads 0.1 and 0.2). Before building, read the current price table through the `claude-api` skill
and use what it says; if it differs from these numbers, stop and report.

- The `long` tier: for the two new models take what the price table says; if it lists none, `long` equals `short`
  and a comment says so. Prompts stop at 80 000 tokens, so the tier is never reached either way.
- `AI_PRICING_VERSION` gets a new value (it is a label of the table; old rows keep theirs).

### 3. Images

`requestSchema` accepts image blocks in user messages:

- `mediaType` is `image/jpeg` or `image/png`; `data` is base64 of at most 1 500 000 characters (about 1.1 MB);
- at most 16 images in one request; images only in `user` messages;
- only for the four capture features; any other feature with an image is `AI_REQUEST_INVALID`. (Images stay off for
  the room and proposal features: their policy, AI-09, is not written.)
- the 1 MiB limit on the request applies to text; a request with images may be up to 20 MiB in total and is refused
  above that with `AI_INPUT_TOO_LARGE`. The count of prompt tokens still decides what is sent.
- The client turns `{ mediaType, data }` into the SDK's `{ type: 'image', source: { type: 'base64', media_type, data } }`
  in one place.
- The client does not resize, re-encode or strip metadata: callers pass prepared images (OC-05 defines what is
  stored; OC-01's `prepare` shows the preparation: upright JPEG, 1 280 px, no metadata). The client checks only that
  the decoded bytes start as a JPEG or a PNG.
- No image, and nothing derived from one, is written to a log or to the ledger.

### 4. Plain-JSON answers

`schema` becomes optional, **only** for `capture-build` and `capture-review`: the blueprint's schema cannot be
compiled as a structured output ("the compiled grammar is too large", OC-01 finding 1).

- With a schema: as today.
- Without: `output_config` carries only the effort; the answer's single text block is read with a JSON extractor
  that takes the outermost JSON object (move `jsonOf` from the spike into `src/ai/` with tests: fenced, with leading
  prose, with trailing prose, nested braces in strings, no object at all). The caller's `parse` validates as always;
  a failure is `AiInvalidOutputError` with value-free issues, as today.
- Every other feature without a schema is `AI_REQUEST_INVALID`.

### 5. Effort, thinking, streaming, time

- `effort` gains `high`, allowed for `capture-build` and `capture-review` only.
- Requests of the four capture features are sent with `stream()` and collected with `finalMessage()`: a blueprint is
  up to 24 000 output tokens and takes one to two minutes; a non-streaming request of that size sits on an idle
  connection. Existing features keep the non-streaming call. The deadline logic (`bounded`) wraps both.
- Thinking: leave the request as the spike sent it for these features (check `spike.live.ts`; adaptive thinking on
  Opus 5.5 does not take `budget_tokens`). Thinking tokens are billed as output and are inside `maxTokens`.
- `timeoutMs` is required for the capture features (no 60 s default): the caller states it, at most 15 minutes.

### 6. Budgets

Three ceilings for capture, all read from `ai_calls`, all checked before the call with the call's worst case, and
all in addition to today's whole-app ceiling:

| Setting | Default | Scope |
| --- | --- | --- |
| `AI_MONTHLY_BUDGET_USD` (exists) | 20 | everything, as today |
| `AI_CAPTURE_MONTHLY_BUDGET_USD` | 0 | the four capture features together, per UTC month |
| `AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD` | 5 | one vendor's capture features, per UTC month |

- The default of 0 keeps capture **off** until the owner sets a budget: a capture call with a capture budget of 0 is
  `AI_BUDGET_EXCEEDED` before anything is sent. (The owner's 200 USD a month is a production setting, made with the
  deploy, not a default in code.)
- The worst case of a call is priced with **that call's model**: the counted prompt as a cache write plus `maxTokens`
  of output. For `capture-build` on Opus that is up to 0.40 + 0.48 = 0.88 USD reserved; a real build cost 0.19 USD
  in OC-01. Write the consequence into the comment: near the ceiling the reserve refuses calls that would have fit.
- Order: count tokens (free) → budgets with the counted prompt → send. Today's budget check runs before the count
  with a fixed 80 000; for capture features use the counted size, which is exact and smaller.
- `AiUsageService` gains `featuresMonthlySpendMicroUsd(features)` and `vendorMonthlySpendMicroUsd(vendorId,
  features)`, served by the existing indexes.
- A per-run ceiling (one product's whole build, review and judge) belongs to the orchestrator in OC-10, with
  `operationUsage`, as the proposal pipeline does it today. Not in this item.
- The gaps stated at `assertWithinMonthlyBudget` (calls in flight in other leases are not yet recorded) hold for the
  new ceilings too. With one lease per vendor the capture ceiling can be passed by at most (vendors running at once ×
  one worst-case call). Say so in the comment.

### 7. Who may call

A capture request must carry `vendorId` (the lease subject and the per-vendor ceiling) and no `userId`. The client
refuses a capture feature without a vendor.

## Out of scope

- Any endpoint, queue, prompt or orchestration of capture (OC-08, OC-10).
- Storing or preparing images (OC-05).
- Batch API, the Files API, tool use, citations.
- Changing any existing feature's model, cap, effort, limit or request shape.
- Setting production budgets or keys.

## Tests and checks

- `ai-pricing.spec.ts`: each new model's cost for a known usage; an unpriced model still throws; the version label.
- `ai.client.spec.ts` (the existing fake-SDK pattern):
  - every existing feature sends the same request body as before (snapshot of the body for one feature before the
    change, compared after), on `AI_MODEL`;
  - model per feature; an image block is sent in the SDK's shape; images refused for a non-capture feature, for an
    assistant message, above 16, with a wrong media type, with bytes that are neither JPEG nor PNG, above the size
    limits;
  - a capture feature without a schema parses plain JSON and fails as `AiInvalidOutputError` on prose without an
    object; a non-capture feature without a schema is refused;
  - `high` effort only where allowed; `timeoutMs` required for capture; a vendor required for capture;
  - budgets: capture off at 0; refused when the month's capture spend plus this call's worst case passes the capture
    ceiling, likewise per vendor, likewise the whole-app ceiling; the worst case uses the feature's model; a
    non-capture call is not affected by the capture ceilings;
  - an abort or a timeout of a streamed call is booked at the worst case of its model; a 4xx is booked at 0.
- `ai-usage.service.spec.ts`: the two new sums.
- Env schema test: the three new settings, their defaults and bounds.
- `pnpm --filter @keyif/api test`, `typecheck`, eslint on `apps/api/src/ai` and `src/config`.
- One live check, opt-in, under the spike's spend rules and ledger (`RUN_AI_LIVE=1`, cap from the owner's remaining
  spike allowance): one `capture-precheck`-shaped request with one small image on Haiku 5.5 through the real
  `AiClient` (cost well under 0.01 USD). It proves the image block, the stream path and the accounting against the
  real API. The owner has approved spike spending up to 30 USD in total; 5.91 USD is used.

## Acceptance

- The checks pass; the request body of an existing feature is byte-identical before and after.
- A report: files changed, the price table read and its date, what was verified live and what was not.
- No commit, no push.

## Risks

- A wrong price for Opus understates spending by up to the whole capture budget. The live check compares the ledger
  row with the usage the API returned; the price itself is only as good as the table.
- Photos of vendors' premises go to Anthropic. The consent line and the retention rule are OC-05 and OC-06; this
  item must not log them.
- Streaming changes the failure modes of the capture features (a stream can break mid-answer). The spike booked
  such calls at the worst case; the client must do the same.
