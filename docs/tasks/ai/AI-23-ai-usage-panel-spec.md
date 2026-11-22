# AI-23: AI usage and cost panel for admins

ClickUp: "Gözlemlenebilirlik + AI maliyet paneli" (AI part), 4.15 Admin AI tools (AI operations). Plan: AI-21 item 2.
Branch `feat/ai-usage-panel` from `origin/main` 56dc1129. Independent of AI-22.

## Today
`GET /admin/costs` (`apps/api/src/admin/admin-costs.controller.ts`, `@Roles(Role.ADMIN)`) returns `aiLedger` with the
month's total `ai_calls` spend against `AI_MONTHLY_BUDGET_USD` (`AiUsageService.monthlySpendMicroUsd`). The web page is
`apps/web/src/pages/admin/AdminCostsPage.tsx` (API helpers in `apps/web/src/admin/insights.api.ts`). `ai_calls` holds per call:
`feature, model, userId, vendorId, input/output/cache tokens, costMicroUsd, outcome, stopReason, durationMs, createdAt`.

## API
`GET /api/v1/admin/costs/ai?month=YYYY-MM` (same guard as `admin/costs`; default the current UTC month; reject months
outside the last 12 with 400). One response:
- `totals`: calls, successful calls, cost (micro-USD as string, like `aiLedger`), input/output/cache-read/cache-write tokens,
  budget (micro-USD string) and used percent (null when budget is 0).
- `byFeature[]`: feature, calls, per-outcome counts (`success`, `refusal`, `truncated`, `invalid_output`, `provider_error`,
  `aborted`), tokens in/out, cost, average `durationMs`. Sorted by cost desc.
- `byDay[]`: every UTC day of the month up to today (zero rows included): date, calls, cost.
- `topUsers[]` and `topVendors[]`: top 10 by cost: id, display name (user name / company name), calls, cost. Rows with a
  null `userId` / `vendorId` are left out.
- `recentFailures[]`: last 20 calls whose outcome is not `success`: createdAt, feature, outcome, stopReason, durationMs.
  No prompt text exists in the table and none is returned.
Use `groupBy`/aggregate or one parameterised raw query per section; no full-table scan in JS. BigInt sums are serialised as
strings.

## Budget notice
`threshold`: `ok` below 80 % of the budget, `warning` from 80 %, `exceeded` from 100 % (`ok` when the budget is 0 or unset).
The admin costs page shows a banner for `warning` / `exceeded` (exceeded: "AI istekleri bütçe dolduğu için durdu" since
`AiClient` refuses calls over the ceiling). No email or push in this task.

## Web
A "Yapay zekâ kullanımı" section in `AdminCostsPage` with a month picker (last 12 months):
- Totals row (calls, success rate, cost in USD with 4 decimals below $1, budget bar with percent).
- Daily cost as simple CSS bars (no new chart dependency), feature table, top users / vendors tables, recent failures table.
- Empty state when the month has no calls. Turkish and English i18n keys. Loading and error states like the rest of the page.

## Tests and checks
- API spec with a seeded fake Prisma or the existing admin-costs spec pattern: grouping, zero days, top-10 cut, null ids
  excluded, failures limited to 20 and never `success`, threshold edges (79.9 / 80 / 100 %, budget 0), month validation.
- Web test: renders totals, banner at warning/exceeded, empty state.
- `pnpm lint`, `pnpm typecheck`, unit tests of `apps/api` and `apps/web`, `pnpm --filter @keyif/api-client check`
  (regenerate the client; the export needs a `.env` or the CI env values).

## Out of scope
Request ids and API→worker tracing, queue metrics, alert delivery (email/Slack), per-user limits UI.
