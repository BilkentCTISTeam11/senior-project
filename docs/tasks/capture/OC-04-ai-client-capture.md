# OC-04 — The API's Claude client for capture: a second model, a capture budget, images

Status: revision 3 (2026-11-13). **Built, both parts independently reviewed and fixed, live check passed.** 04a
(money) carries owner decision D2 (one shared budget). 04b (transport) was run once against the real API.
Umbrella: [OC-00-plan.md](OC-00-plan.md). Decided inputs: owner gate G1 (Opus 5.5 builds),
[OC-01-results.md](OC-01-results.md).

## Goal

`AiClient` (`apps/api/src/ai/`) can carry the capture features: it runs a feature on a model other than the one
global model, capture spending has its own ceilings, it sends photos, it accepts a plain-JSON answer where a
structured one is impossible, and it streams long answers. Nothing here calls Claude for capture yet (OC-08, OC-10).
**No existing feature may change its request, its model, its price or its limits**: for the eight existing features
the request body, the count body and the call options are byte-identical before and after, and `stream` is never
called for them.

## Verified code (checked by the architect review against the code on 2026-11-13)

| Location | Today |
| --- | --- |
| `ai.client.ts` `requestSchema` | Eight features. A message has at most 16 content blocks, text only. `schema` is required. `effort` is `low` or `medium`. The whole request may not exceed 1 MiB of JSON (checked by stringifying it). |
| `ai.client.ts` `generate` / `dispatch` | One model for every feature: `config.ai.model` (`AI_MODEL`, a free string, default `claude-haiku-5-5`), asserted to be priced at the top of `generate`. Lease, then **budget check, then** `countTokens` (refused above 80 000 prompt tokens), then one non-streaming `messages.create` with a JSON schema. No retries. A spec test pins that a call refused on budget makes no count call. |
| Failures | Unbilled, cost null: 400, 401, 403, 429. Everything else (abort, timeout, connection loss, other statuses, unknown errors) is booked at the worst case of the counted prompt and `maxTokens`. |
| `assertWithinMonthlyBudget` | One ceiling for everything, `AI_MONTHLY_BUDGET_USD` (default 20), against the sum of **all** rows of the month plus this call's worst case (80 000 prompt tokens as a cache write + `maxTokens` of output). |
| Lease | TTL `AI_LEASE_TTL_SECONDS` (default 120, at most 900). The client renews once before the call, never during it. A caller-owned lease lets its owner run calls in parallel. |
| `ai-pricing.ts` | `claude-haiku-5-5` only, with a `long` tier above 100 000 prompt tokens (never reached). `AI_PRICING_VERSION` is written to every row and never read. |
| `ai.types.ts` | `AI_TOKEN_CAPS` per feature (`capture-judge`: 1 024, used by no code). |
| `ai-usage.service.ts` | `monthlySpendMicroUsd()` (all rows), `userMonthlySpendMicroUsd`, `operationUsage`, `record` (a vendor that does not exist is recorded detached). No per-feature or per-vendor sum. |
| `prisma/schema.prisma` `AiCall` | `feature`, `model` are strings; indexes on `(feature, createdAt)` and `(vendorId, createdAt)`. No migration needed. |
| HTTP | JSON bodies stop at 100 kB (192 kB on design routes): images never arrive in a JSON body. |
| SDK 1.3.0 (installed) | `messages.stream(body, options).finalMessage()` exists; the caller's abort reaches the stream; the SDK timeout ends at the response headers (no idle timeout); the final message carries the usage; `countTokens` accepts image blocks and an `output_config` without `format` in its types (the server's answer is unverified). An early stream error is re-thrown as an unhandled rejection unless `.finalMessage()` is called in the same expression as `.stream()`. |
| `test/live/capture/spike.live.ts` | What worked in OC-01: streaming; no `thinking` field; the system prompt cached and a cache breakpoint on the last photo (56 % of prompt tokens were then read from cache); a label before each photo; effort `high` for the builder, `medium` for the referee; 24 000 output tokens for a blueprint, 6 000 for the referee (it used up to 1 783, of which 1 188 thinking); plain JSON for the blueprint, a schema only for the referee's score. Longest single call: Opus 52 s, Haiku 89 s. |

## Owner decision D2 (taken 2026-11-13: one shared budget): do capture and the existing features share one budget?

Today one ceiling covers everything. If capture rows count in it, capture can use the whole month's budget and
room proposals are refused for the rest of the month (and an aborted Opus call books 0.88 USD at once).

- Not chosen (what 04a was first built with): two separate pots. Existing features are checked against the spend of existing
  features only, with `AI_MONTHLY_BUDGET_USD` as today. Capture is checked against its own ceilings only. The most
  that can be spent in a month is the sum of the two settings; the owner sets them so that the sum is the 200 USD
  allowance (for example 20 + 180).
- **Chosen by the owner: one hard total.** `AI_MONTHLY_BUDGET_USD` is the ceiling for everything, capture
  included, as before OC-04. The existing features are checked against all spending, exactly as before. A capture
  call is checked against the whole-app ceiling and against its own two ceilings (all capture; one vendor), each at
  the output-only step and at the counted step, with the capture model's worst case. The API refuses to start when
  the capture ceiling is above the whole-app ceiling. Accepted consequence: capture can use up the month's budget
  and the room and proposal features are then refused until the month ends; the capture ceiling is how the owner
  limits that. The admin costs page's comparison (all spending against `AI_MONTHLY_BUDGET_USD`) is right again.

## 04a — Money (offline)

### Features and models

One constant lists the capture features (OC-08 will add to it):

| Feature | Use (built later) | Model setting | Default | Cap (output tokens) |
| --- | --- | --- | --- | --- |
| `capture-precheck` | route advice and shot problems from 1–2 photos | `AI_CAPTURE_PRECHECK_MODEL` | `claude-haiku-5-5` | 2 048 (to be measured in 04b's live check: Haiku spends most of its output on thinking) |
| `capture-build` | the blueprint draft | `AI_CAPTURE_BUILD_MODEL` | `claude-opus-5-5` | 24 000 |
| `capture-review` | the builder's review of its own renders | `AI_CAPTURE_BUILD_MODEL` | `claude-opus-5-5` | 24 000 |
| `capture-judge` (exists, unused) | the separate referee | `AI_CAPTURE_JUDGE_MODEL` | `claude-opus-5-5` | 6 000 (measured) |

- `modelForFeature(feature, config)` is the only mapping. Every existing feature maps to `config.ai.model`.
- **Only the requested feature's model is asserted to be priced.** A typo in a capture model setting must leave
  `brief` working (test).
- The three capture model settings accept only models in the price table; `AI_MODEL` stays a free string as today.
  Known consequence, written into the comment at the price table: once Opus is priced, `AI_MODEL=claude-opus-5-5`
  no longer fails closed and would run every existing feature at forty times the price.
- No server-side fallback model is enabled: the ledger prices by the requested model.

### Prices

`AI_PRICES` gains `claude-opus-5-5` only (no feature maps to Sonnet): USD per million tokens 4 input, 20 output,
5 five-minute cache write, 0.20 cache read, from the price table cached on 2026-11-03 (the `claude-api` skill).
Before building, read that table again and stop if it differs. It lists no long tier for Opus: `long` equals `short`
with a comment. `AI_PRICING_VERSION` gets a new value that names the table's date, not a model.

### Budgets

| Setting | Default | Scope |
| --- | --- | --- |
| `AI_MONTHLY_BUDGET_USD` (exists) | 20 | the existing features (D2, proposed) |
| `AI_CAPTURE_MONTHLY_BUDGET_USD` | 0 | the capture features together, per UTC month |
| `AI_CAPTURE_VENDOR_MONTHLY_BUDGET_USD` | 5 | one vendor's capture features, per UTC month |

- **Existing features: unchanged order** — one check before the count, with the fixed 80 000 — but the sum they
  are checked against excludes capture rows (D2). With no capture rows in the table the number is identical to
  today's.
- **Capture, three steps:**
  1. Before the lease and before anything else: a capture ceiling of 0 → `AI_BUDGET_EXCEEDED`. Nothing is sent, no
     count call (it would upload the photos), no key needed. This is what "off" means.
  2. Under the lease, before the count: both capture ceilings against the spend plus an output-only worst case
     (`maxTokens` of output, prompt 0) on the feature's model.
  3. After the count: both ceilings again with the counted prompt as a cache write plus `maxTokens`.
- The worst case uses the feature's model: for `capture-build` on Opus at the 80 000-token limit it is exactly
  880 000 micro-USD (test). A real build cost 0.19 USD in OC-01; near a ceiling the reserve refuses calls that would
  have fit, and an aborted call is booked at the reserve (in the spike seven cut-off calls were 1.84 of 5.14 USD).
  With a 5 USD vendor ceiling a handful of aborted builds lock a vendor out for the month: OC-10 must not abort a
  build because a browser tab closed.
- `AiUsageService` gains `monthlySpendMicroUsd({ features } | { exceptFeatures })` and
  `vendorMonthlySpendMicroUsd(vendorId, features)`; they fail closed like the existing sums.
- A per-run ceiling (one product's build, reviews and judge) is the orchestrator's (OC-10), with `operationUsage`.
- How far a ceiling can be passed: calls in flight are not yet recorded, so by (vendors running at once × calls in
  parallel under one lease × one worst-case call). Written into the comment.
- The admin costs page shows the whole-app figure only; it is not changed here. Noted for OC-09.

### Who may call

A capture request carries `vendorId` and no `userId`. Why: the per-user plan limits sum every feature of a user; a
capture row with a `userId` would eat a user's proposal allowance. The client can check presence only: the caller
contract is a verified `VendorProfile.id` (a made-up id would be recorded detached and escape the per-vendor ceiling,
not the capture ceiling).

### As built (2026-11-13, after owner decision D2 and an independent code review)

- **One shared budget (D2).** The existing features' check is the code of before OC-04, unchanged. A capture call
  is checked against the whole-app ceiling, the capture ceiling and the vendor ceiling, at the output-only step and
  again at the counted step. The API refuses to start when the capture ceiling is above the whole-app ceiling.
- **Calls in flight count.** Each capture call's worst case is held in an in-process tally (one total, one per
  vendor) from its budget check until its ledger row is written, and is added to what the other capture calls are
  checked against. Not covered: several API processes (production runs one), and existing-feature calls in flight.
- `capture-judge` moved to the capture set as the table says (Opus, 6 000 tokens, capture ceilings, vendor only). It
  had no caller. The other seven features are pinned byte for byte by snapshots taken before the client changed
  (bodies, count bodies, options) and by a boundary test of the number their budget check compares; the reviewer
  ran those snapshots against the parent commit's code and they pass.
- Capture is off when **either** capture ceiling is 0.
- A capture call's `vendorId` must be a canonical lower-case UUID v7 (what Prisma generates for
  `VendorProfile.id`); a padded or upper-case id would have slipped past the per-vendor ceiling.
- `AI_MODEL` still fails closed for the existing features: they run only on the models priced for them before
  this change (Haiku 5.5), so setting it to Opus does not move them to a model forty times the price.
- The three capture model settings are trimmed strings and empty means the default. An unpriced value does not
  stop the API: one error line at start names the setting, and capture calls on it fail with
  `AI_MODEL_UNPRICED` while the existing features keep working. (The first build refused to start.)
- The three budget settings accept at most 100 000 USD. An empty budget value is 0, which is "off", as before.
- A capture answer that arrives without usable usage is booked at the worst case. Existing features keep their
  earlier behaviour there (a null cost), by the "nothing changes for them" rule; it is a known gap of theirs.
- The capture feature list and the model mapping are one typed record: adding a feature to one and not the other
  does not compile.
- The Opus price was checked against the `claude-api` skill's model table on 2026-11-13: 4 / 20 USD per million
  tokens, cache reads 0.20; the five-minute cache write is 1.25 × input.
- The review found no blocker and no major fault; its eight minor points are the items above. The new sums have
  not run against a real database.
- **Before any caller is wired (OC-08, OC-10), 04b must be built:** through 04a alone a capture call would go out
  non-streaming with a 30 s timeout and be cut off and booked at its worst case.

### Tests (04a)

- The eight existing features: body, count body and options byte-identical to before (snapshots taken before the
  change); refused on budget with no count call, as today; unaffected by capture rows in the ledger and by the
  capture ceilings; an unpriced capture model leaves them working.
- Model per feature; capture model settings refuse an unpriced model at start.
- Capture: off at 0 with no lease, no SDK call; each ceiling at each of the two later steps; the exact Opus worst
  case; a capture call with a `userId` or without a `vendorId` is `AI_REQUEST_INVALID`.
- The new sums: the UTC month boundary, other vendors excluded, failure is `AI_ACCOUNTING_FAILED`.
- Env schema: defaults and bounds of the new settings.
- Prices: Opus cost for a known usage; the version label.

## 04b — Transport

### Images

For capture features only, a user message may hold image blocks:

- shape `{ type: 'image', mediaType: 'image/jpeg' | 'image/png', data, cache?: true }`; `data` is plain base64 (no
  `data:` prefix, no other characters, not empty) whose first bytes match the declared type. Only the first bytes
  are decoded.
- at most 20 images in a request and 48 blocks in a message (a review is a label and an image per photo, a heading,
  six labelled renders and the task: 2P + 14 blocks, P + 6 images; twelve photos need 38 and 18). Existing features
  keep 16 blocks and no images (test).
- `cache: true` puts a cache breakpoint on that block (`cache_control: ephemeral`); at most two in a request. The
  spike's 0.19 USD per product depends on the photos being read from cache by the later calls.
- two size limits, both computed without building one big string: the request with every image's `data` emptied
  ≤ 1 MiB of JSON (as today), and the sum of the `data` lengths ≤ 12 MiB (twelve prepared photos and six renders
  were about 9 MB in the spike). Above either: `AI_INPUT_TOO_LARGE`. The client is the last gate, not a memory
  guard: callers (OC-05, OC-08) must bound count and size before they load frames.
- The client does not resize or strip metadata, and does not look at dimensions: the privacy of what is sent rests
  on OC-05's preparation. Neither image data nor a key appears in a log line or a ledger row (test with the
  existing logger-spy pattern).

### Plain-JSON answers

`schema` is optional for `capture-build` and `capture-review` only. Without it `output_config` carries only the
effort, and the single text block is read by `jsonOf`, moved from the spike into `src/ai/`: the text from the first
`{` to the last `}`, parsed; when that fails, null. A null is `AiInvalidOutputError` with a new value-free issue code
added to the closed list in `ai-parse-diagnostics.ts`. (Known limit, documented: a brace in prose after the object
breaks it.) Any other feature without a schema is `AI_REQUEST_INVALID`.

### Effort, thinking, streaming, time

- `effort` gains `high`, for `capture-build` and `capture-review` only.
- The `thinking` field is omitted, as in the spike.
- The four capture features are sent with `sdk.messages.stream(body, options).finalMessage()` in one expression.
  Existing features keep `messages.create`.
- `timeoutMs` is required for capture and must be at most the lease TTL minus 5 seconds, else
  `AI_REQUEST_INVALID`: the client does not renew a lease during a call, and a lease that expires mid-call lets a
  second call of the same vendor start and kills the rest of a multi-call run. (With the default TTL of 120 s that
  is 115 s; the longest call in the spike was 89 s. Raising the TTL is a deploy setting, up to 900 s.) The count
  step gets at most 30 s of the deadline.
- Failures of a streamed call follow the existing rule exactly: unbilled with cost null for 400, 401, 403, 429;
  everything else at the worst case, including an `APIError` without a status (an error event inside the stream)
  and a non-API `AnthropicError` (a broken stream), which both surface as `AI_UNAVAILABLE`. A refusal or a
  `max_tokens` stop in the final message is recorded with its real usage, as today.

### As built (04b, 2026-11-13)

- The request schema is chosen by feature group before parsing: the seven existing features keep the earlier
  schema text; capture has its own (48 blocks, images in user messages, at most 20 images and two cache flags).
  Build and review may omit the schema and use effort `high`; pre-check and judge may not.
- An image block is JPEG or PNG, plain base64, and only its first bytes are decoded to check the signature against
  the declared type.
- Sizes are added up block by block without building the whole string: text at most 1 MiB, image data at most
  12 MiB.
- Capture calls are sent with `messages.stream(…).finalMessage()` in one expression, inside the existing deadline
  logic; the count step has at most 30 s. A broken stream is booked at the worst case; the reserve of calls in
  flight is released on every path.
- A plain-JSON answer without an object is `AiInvalidOutputError` with the new issue code `$:no_json_object`, booked
  with its real usage.
- `timeoutMs` is required for capture and at most the lease TTL minus 5 s.
- Found in the installed SDK beyond what the spec said: an early **abort** has the same unhandled-rejection trap
  as an early error; the one-expression call covers both. A test uses the SDK the wrong way on purpose and shows
  the trap is caught by the test's own detector.
- The real SDK is exercised against a local SSE server (full answer, dropped socket, error event, hang).
- **Independent review (2026-11-13):** no blocker, no major fault. 3 881 old-against-new scenarios for the seven
  existing features differ in one place only (a null request, since fixed); 41 ways a streamed call can end were
  run with the real SDK on loopback and book what the rule says. Six minor points were fixed (a never-sent message
  is not booked; `jsonOf` refuses an array wrapper and its comment no longer overclaims; a timer leak on a
  synchronous throw; the live check refuses to run without an existing, writable ledger).
- **Live check (2026-11-13, run `oc04b-transport`):** two calls through the real `AiClient`, each with one small
  PNG. Pre-check on Haiku 5.5 with a schema: 303 prompt tokens counted, 303 billed, 18 output tokens. Schema-less
  build on Opus 5.5 at effort `high`: 93 counted, 93 billed, 38 output tokens. Both ended normally (the stream
  closes after the message, so the answer is not held until the deadline). Cost 0.0012 USD; ledger 5.91 USD of 30.
  So the server accepts a token count with images and with an effort-only `output_config`, and counted image
  tokens equal billed ones. Not shown by it: a full-size build (24 000 tokens, a dozen photos) through the client;
  the pre-check's real output size (its 2 048 cap is still a guess).
- Known and accepted: a server error (404, 413, 5xx) before the stream is booked at the worst case, as the rule
  says; on Opus that is up to 0.88 USD each, so a few overloaded answers can use up a vendor's 5 USD ceiling.

### Tests (04b)

- Images: the SDK shape; declared type against bytes; 20 and 21 images; 48 and 49 blocks; the cache flag and its
  limit; both size limits; refused for an existing feature and in an assistant message; nothing of the data in
  `record` or logger calls.
- Plain JSON: fenced, with leading and trailing prose, no object; refused for other features.
- Stream: usage from the final message; refusal and truncation with real usage; both mid-stream error kinds; the
  abort reaches the stream; one spec with the real SDK against a local SSE server that drops the socket (no
  unhandled rejection, worst case booked).
- `high` only where allowed; `timeoutMs` missing or above the TTL; a caller-owned vendor lease.
- **Live check** (opt-in, the spike's rules; the owner's spike allowance is 30 USD, 5.91 used): the live stand-in of
  the usage service gets the new sums and honours `estimatedCostMicroUsd`; the guard sets both capture budgets; each
  call appends a row to the spike ledger. Two calls through the real `AiClient`: a `capture-precheck`-shaped call
  on Haiku with one small image and a schema (records the output tokens used, to settle its cap), and a schema-less
  `capture-build`-shaped call on Opus with one small image, effort `high` and a small `maxTokens`. Together about
  0.03 USD. They prove what nothing else can: that the server accepts `countTokens` with images and with an
  effort-only `output_config`, and that counted image tokens match billed ones.

## Out of scope

- Any endpoint, queue, prompt or orchestration of capture (OC-08, OC-10); storing or preparing images (OC-05).
- Sonnet prices, the Batch API, the Files API, tool use.
- Setting production budgets or keys; the admin costs page.

## Acceptance

- 04a and 04b are separate commits, each with its checks passing: `pnpm --filter @keyif/api test`, `typecheck`,
  eslint on `apps/api/src/ai` and `src/config`.
- Each part's report: files changed, the price table read and its date, what was verified live and what was not.
- No push.

## Risks

- A wrong Opus price understates spending by up to the whole capture budget. The live check compares a ledger row
  with the usage the API returned; the price itself is only as good as the table.
- Photos of vendors' premises go to Anthropic. The consent line and retention are OC-05 and OC-06.
- D2: if the owner chooses one shared budget, the budget code of 04a changes (one sum and its tests).
