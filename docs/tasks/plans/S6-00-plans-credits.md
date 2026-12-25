Status: approved for implementation — architect reviewed (approve with changes, applied); owner answered Q1–Q4 on 2026-12-08

# S6 — Plans and credits from the revenue model

ClickUp: https://app.clickup.com/t/z8tj1j71zu (decision context https://app.clickup.com/t/z8tj1j5a99).
Handoff: `~/projects/handoffs/06-planlar-krediler/HANDOFF.md` (owner, 2026-12-07/08). Branch `feature/s6-plans-credits`
from `0f1eebb4d` (local `origin/main`; the handoff was written against `732dccdc`, which is an ancestor). No push, PR or
deploy without the owner. **Paid checkout stays off.**

## 1. Goal

Replace the current plan model (free + "Premium" monthly/annual with 300 AI proposals per month, a separate
cost-derived chat credit, vendor "Satıcı Pro") with the revenue model: four end-user plans (Ücretsiz, Plus, Pro,
Studio), **one monthly credit pool** spent per job and per mode (Hızlı / Otomatik / Dengeli / Güçlü, default
Otomatik), room and placement limits, add-on / promo credit buckets, cancellation refund rules, and two paid-only
vendor plans with accumulating scan credits. One definition in code feeds the seed, the API and (through the API)
every client.

## 2. What the code does today (verified)

| Area | Today | File |
| --- | --- | --- |
| Plan catalogue | `planDefinitions()`; prod bootstrap is **create-only** (edits to existing rows need a data migration) | `apps/api/src/bootstrap/plans.ts`, `bootstrap.ts:84` |
| AI proposal | `aiAllowance` per UTC month; `UserSubscription.aiAllowanceRemaining` decremented once per successful proposal (`consumeAiProposal`), receipt in `ai_proposal_receipts` | `entitlements.service.ts`, `ai/propose/propose.service.ts:130-253` |
| Chat | no debit; "credits" = `ai_calls.cost_micro_usd` of chat features this month ÷ 1000, against `chatMonthlyCredits` (300 / 3000); `chatTiers` gate; `chatDailyMessages` | `ai/chat/credits.service.ts`, `chat.service.ts:272`, `router.ts:72-84` |
| Modes | chat only: `auto` + `fast|balanced|strong` (Haiku/Sonnet/Opus); labels Otomatik/Hızlı/Dengeli/Güçlü already in web locales | `chat.events.ts`, `tr.json assistant.modes.*` |
| Room quota | counts **units**: a building = 1, a home = 1, a loose room = 1 | `entitlements.service.ts countRoomUnits` |
| Placement quota | per design (= per room), checked on save with the count after the action | `assertUser('design.place')` |
| Vendor plans | `vendor_application` (default, hidden), `vendor_free` (importer/platform, hidden), `vendor_pro_monthly/annual` (public, 999/9990 TL); no subscription row, `VendorProfile.planId` | `plans.ts`, `vendor-plan.controller.ts` |
| Public plan list | `GET /plans?audience=` returns every public row **including vendor prices** | `plans/plans.controller.ts` |
| Payment | none; plan switch is free and immediate (CON-02) for users (`POST /users/me/plan`) and vendors (`POST /vendor/plan`) | `users.controller.ts:182`, `vendor-me.controller.ts:64` |
| Realistic image | **no server job exists** (editor render is client-side three.js) | — |

## 3. Source of truth (owner)

| User plan | TL / month (fixed, VAT incl.) | USD month / year | Credits / month | Rooms | Placements / room | Placements total | Modes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Ücretsiz | — | — | 20 | 3 | 10 | 30 | Hızlı, Otomatik |
| Plus | 499 | 9.99 / 99 | 200 | 20 | 50 | 1,000 | all |
| Pro | 999 | 19.99 / 199 | 400 | 60 | 100 | 6,000 | all |
| Studio | 2,499 | 49 / 490 | 1,500 (configurable) | 200 | 200 | 40,000 | all |

| Job | Hızlı | Otomatik | Dengeli | Güçlü |
| --- | --- | --- | --- | --- |
| Room design | 1 | 2 | 4 | 14 |
| Product suggestion | 1 | 1 | 2 | 5 |
| Chat message | 1 | 1 | 2 | 3 |
| Realistic image | 4 | 4 | 4 | 7 |

Vendors: no free plan, no trial. Satıcı Pro $49 / $490, 200 listings, 200 scan credits/month. Satıcı Business
$149 / $1,490, 1,000 listings, 700 scan credits/month. 1 product scan = 10 credits; image-to-3D also draws scan
credits. Unused scan credits accumulate up to 3 months. Vendor prices are never public.

Add-ons: blocks of 100 credits, $6 / 309 TL; web = monthly usage billing with a user cap (default $20); stores =
consumable packs that never expire. Plan credits are spent first. Plan credits do not roll over. Cancellation is
immediate; unused plan credits are refunded at the plan's per-credit price; used, add-on and promo credits are not.

## 4. Design

### 4.1 One catalogue (`apps/api/src/billing/catalogue.ts`, new)

Pure TypeScript, no DB, imported by `bootstrap/plans.ts`, the credit service, the rules module and `GET /plans`:

```ts
export const AI_MODES = ['fast', 'auto', 'balanced', 'strong'] as const;   // Hızlı, Otomatik, Dengeli, Güçlü
export const DEFAULT_AI_MODE = 'auto';
export const CREDIT_JOBS = ['room_design', 'product_suggestion', 'chat_message', 'realistic_image'] as const;
export const CREDIT_COSTS: Record<CreditJob, Record<AiMode, number>> = { room_design: { fast: 1, auto: 2, balanced: 4, strong: 14 }, ... };
/** Modes a job can actually run with today; a mode outside this list answers MODE_UNAVAILABLE (§4.4). */
export const JOB_MODES: Record<CreditJob, readonly AiMode[]>;
export const ADDON = { blockCredits: 100, blockPriceUsdCents: 600, blockPriceTry: 309, webUsageCapUsdCents: 2000 };
export const VENDOR_SCAN = { creditsPerProductScan: 10, carryMonths: 3 };
export const PAYMENTS_ENABLED_DEFAULT = false;
```

The plan rows themselves stay in `planDefinitions()` (now reading prices/credits/limits from the catalogue). Per-plan
numbers that the owner may change (credits per month, limits) live in the DB row and stay admin-editable in
`AdminPlansPage`, as today; job costs and modes are code constants served by the API (`GET /plans` returns
`creditCosts`, `defaultMode`, `jobModes`), so clients never hard-code them.

### 4.2 Schema — expand now, contract later (architect review #4)

`deploy.sh` brings the new stack up while the old API still serves, and kept images are the rollback; Prisma
`include: { plan: true }` selects every column. So **S6 only adds columns and stops reading old ones**; the drop of
`chat_monthly_credits`, `user_subscriptions.ai_allowance_remaining` / `ai_allowance_period_start` is a separate
contract migration (S6-7) after a verified deploy.

`plan_definitions` (add):
- `monthly_credits int not null default 0` (END_USER pool; replaces the END_USER meaning of `ai_allowance` and
  `chat_monthly_credits`). `ai_allowance` stays and keeps meaning only the vendor listing-assistant allowance.
- `modes text[] not null default '{}'` — the **only** gate for an explicitly chosen mode. `chat_tiers` stays an
  internal router cap for `auto` and for delegate (never shown, never checked for explicit modes).
- `placement_total_quota int null` (null = unlimited); `placement_quota` becomes "placements per room".
- `price_usd_cents int null` (this row's period); `price`/`currency` stay the fixed TL price.
- `scan_credits_monthly int not null default 0` (VENDOR).

`designs` (add): `placement_count int not null default 0` = the same `countedPlacements` the per-room check uses
(`designs.service.ts:490`), written on every save, backfilled in the migration; the total is `SUM` of it.

New `credit_operations` (`id, user_id, operation_key, job, mode, cost, status (SPENT|REFUNDED), created_at`, **unique
`(user_id, operation_key)`**) — one header per charge, inserted first, so a retry can never charge again in another
bucket (review #1). New `credit_ledger` (`id, user_id, operation_id null → credit_operations, bucket
(PLAN|PROMO|ADDON), delta int, kind (GRANT|SPEND|REFUND|ADJUST), period_start null, created_at`, index
`(user_id, created_at)`, index `(user_id, bucket)`).

**No cached balances** (review #8): no wallet table, no CAS refill column. Under the user lock:
plan remaining = `monthly_credits − Σ PLAN SPEND/REFUND deltas in this UTC month` (across all the user's
subscriptions, so a switch never refills); promo / add-on = `Σ delta` of that bucket.

`ai_proposal_receipts` (add): `credits int null`, `ai_mode text null`, `operation_id null` (what was charged).

Vendor scan-credit tables are **deferred** until Q2 is answered (review #10).

### 4.3 End-user credit service (`billing/credits.service.ts`, replaces `ai/chat/credits.service.ts` and the allowance code in `EntitlementsService`)

- `balance(userId, db)` → `{ plan: { limit, used, remaining, periodStart, periodEnd }, promo, addon, total }`, UTC
  calendar month (billing-anniversary periods arrive with payments).
- `assertCanSpend(ent, job, mode)` (pre-check, also in-lease): `MODE_NOT_IN_PLAN` (403) when `mode ∉ plan.modes`,
  `MODE_UNAVAILABLE` (400) when `mode ∉ JOB_MODES[job]`, `CREDITS_EXHAUSTED` (403, `{ needed, total }`) when
  `total < cost`. Replaces `assertAiPropose`'s `> 0` check.
- `spend(userId, { job, mode, operationKey }, tx)` under the existing per-user lock: insert the
  `credit_operations` header (conflict → return the existing one, no charge); then ledger rows PLAN → PROMO → ADDON.
  "Promo before add-on" is this spec's choice (add-on was paid for) — flagged to the owner.
- `refund(userId, operationKey, tx)`: header SPENT → REFUNDED, reverse rows per bucket; idempotent.
- One error code `CREDITS_EXHAUSTED` everywhere (chat's `CHAT_CREDITS_EXHAUSTED` and `AiChatCreditsError` mapping
  in `ai.client.ts:408` move to it; web/mobile error maps updated).
- Hidden safety limits stay admin-editable plan columns, not plan features, and are **not returned by the public
  `GET /plans`**: `aiDailyAttempts`, `chatDailyMessages`, `aiMonthlyCostCapCents` (the 30 % AI-cost guard that protects
  the Studio margin while 1,500 is open), `chatTiers`.

### 4.4 Which code path is which job

| Job | Code path | Charged when | Modes offered now |
| --- | --- | --- | --- |
| room_design | `POST /designs/:id/ai/propose` with `mode` FULL_ROOM or PLACE_ONLY | on the stored, validated proposal (same place `consumeAiProposal` charges today) | auto — the pipeline runs one model and does not route by mode; fast/balanced/strong open once it does (S6-2 review) |
| product_suggestion | same endpoint with `mode` PICK_ONLY | same | auto (same reason) |
| chat_message | `POST /ai/chat/:id/messages` | at turn start under the lease; refunded if the turn fails before the first answer token | fast, auto, balanced, strong (router exists) |
| realistic_image | none | — | catalogue only; no endpoint in S6 |

The propose DTO gets an optional `aiMode` (the existing `mode` field is the FULL_ROOM/PLACE_ONLY/PICK_ONLY choice),
default `auto`; **`aiMode` is part of `inputHash`** so a replay can never return a proposal charged at another
price. The charge moves into `consumeAiProposal`'s existing locked transaction (`entitlements.service.ts:282-312`)
with operation key `proposal:<requestKey>`; the receipt stays the replay guard and records `credits`/`ai_mode`.
If finalize cannot pay (plan switch or admin edit mid-run), behaviour stays as today: `CREDITS_EXHAUSTED`, the
proposal is not stored, the provider spend is absorbed (bounded by the daily-attempt and cost caps).
`POST /designs/:id/ai/alternatives` ("başka öner") stays free: code-only, no provider call. Text-to-room draft and
room-capture AI stay uncharged (not in the owner's table).

**Chat** (review #2, #3): one credit charge per user message (`chat:<operationId>`) after `assertTurn`'s checks,
under the lease. Router, tool rounds, `delegate` and `visual_search` are **included in that one charge** (no extra
credits). The provider-cost budget that today derives from chat credits (`remainingMicroUsd` → `maxCostMicroUsd` in
`router.ts:63`, `chat.service.ts:348/364`, `delegate.ts:94/117`, `visual-search.ts:85/108`, usage event
`chat.service.ts:531`) becomes: the remainder of the user's `aiMonthlyCostCapCents` this month, further capped per
turn by a per-mode ceiling constant in the catalogue (`CHAT_TURN_COST_CAP_MICRO_USD[mode]`). Refund only for a
server-side failure **with no billed `ai_calls` row for the operation** (e.g. provider unavailable before the router
call); a client abort or a failure after any provider spend is never refunded. Chat `auto` always costs the Otomatik
price; the router's internal cap stays `chat_tiers`. Anonymous chat is unchanged.

### 4.5 Limits

- **Rooms**: "each room of a villa counts as one room" → `countRoomUnits` counts live, non-template rooms of the user
  (no building/home collapsing). This tightens the count for users with multi-room homes (see §6). Every room-creating
  path checks `used + n` (n = rooms added): remove the `intoLiveHome` bypass (`rooms.service.ts:1297`), and cover
  `home-capture.service.ts:203-218`, `rooms.service.ts:381`, room templates/configurator, `room-draft.service.ts:71`
  and the shared-design copy (`sharing.service.ts:438/443`). S6-3 lists every caller with a test each.
- **Placements per room**: `placement_quota`, checked as today on save and at the three propose call sites
  (`propose.service.ts:133,168,199`).
- **Placements total**: new; `SUM(designs.placement_count)` over the user's live designs. Checked on the same save
  paths **without** the user lock (a small overshoot from two concurrent saves is acceptable for a storage limit).
- **Grandfather rule**: a save is refused only when it **increases** the count above the limit
  (`after > limit && after > before`). Existing designs above a new limit stay readable, editable and savable; items
  can be removed or moved, not added. Same for rooms: nothing is deleted, only new rooms are refused.
- S6-3 as built: the migration fills `designs.placement_count` from `item_count` (an approximation: exempt default spots,
  matcher items and run modules are not expressible in SQL); `placement-count:backfill --apply` then writes the exact
  counts (deploy runbook, §5), and every save, duplicate, copy and room geometry write (floor PATCH, merge) keeps it exact
  (column-only compare-and-set, `version` untouched). A save's `before` is counted from its stored scene, never read from
  the column. QUOTA_EXCEEDED carries `scope: 'room' | 'perRoom' | 'total'`. Propose (`placementsLeft`) bounds the AI's new items
  by the per-room and total headroom. A duplicate is checked like a new design (per room and total).
- `designQuota`: not in the model; set to the plan's room quota (one design per room) and kept as a hidden limit.
- `buildingQuota`: not in the model; free 0 (unchanged), paid = room quota (buildings are bounded by rooms anyway).
- `captureEnabled`: true on every plan (unchanged for free).

### 4.6 Rules without payments (`billing/rules.ts`, pure, integer arithmetic)

- **Per-credit price** in 1/10,000 USD (or TL): `round_half_up(priceMinor × 100 / credits)` for a monthly row,
  `round_half_up(priceMinor × 100 / (12 × credits))` for an annual row, where `priceMinor` is cents (kuruş).
  Plus 999¢/200 → 500 ($0.0500), Pro 1999¢/400 → 500 ($0.0500), Studio 4900¢/1500 → 327 ($0.0327) — the model's
  figures. Integer maths avoids the 0.04995 tie. It is a display and audit figure only: no amount is computed from it.
- **Refund on cancel** is computed from the price and rounded once, capped at the price:
  `round_half_up(priceMinor × unused / monthlyCredits)` for a monthly row and
  `round_half_up(priceMinor × (months × monthlyCredits + unused) / (12 × monthlyCredits))` for an annual row, where
  `months` counts the full future UTC months. Exclude unused promo and add-on credits.
  Test: monthly Pro, 150 of 400 used → 1999 × 250 / 400 = 1,249¢ = $12.49.
- **Subscription term**: an `ACTIVE` row grants its plan while `now < expiresAt + grace` (UTC instants; unpaid grace
  is 0 days). Without `expiresAt` it is open ended, except an annual row, which ends on its UTC anniversary.
  Otherwise the user is on the default plan.
- **Upgrade mid-period**: credits = new plan's monthly credits − PLAN-bucket credits used this period (already the
  switch behaviour); the price pro-ration is the payment side and is out of scope.
- **Web usage billing**: overage blocks of 100 at $6 until the user's cap (default $20 → at most 3 blocks / 300
  credits); modelled as a function, unreachable while payments are off.
- **Store packs**: ADDON bucket, never expires.
- Flag `PAYMENTS_ENABLED` (env, default `false`, refused `true` in production config until checkout exists): no
  purchase, add-on or refund endpoint is reachable; cancelling (`POST /users/me/plan` to `user_free`) returns the
  refund **quote** only for display/audit, no money moves.

### 4.7 Vendors

- `vendor_pro_monthly/annual` updated in place to "Satıcı Pro" $49 / $490, 200 listings, 200 scan credits; new
  `vendor_business_monthly/annual` $149 / $1,490, 1,000 listings, 700 scan credits. `vendor_application` and
  `vendor_free` unchanged and hidden. TRY prices are 2,499 / 24,990 for Pro and 7,599 / 75,990 for Business.
  Authenticated eligible vendors and admins can see the prices. The public and applicant views omit them.
- Scan credits (owner, Q2): **only work done by our own infrastructure API is charged** (photo/image-based 3D
  generation in the app, image-to-3D). Uploading a ready 3D model the vendor had made elsewhere (Tier 3
  `POST /vendor/assets`) is free. Apple Object Capture scanning is being removed (owner's separate work in
  `~/work/object-capture`), so S6 does not charge it. The generation endpoint is not in this repo yet: S6-5 ships the
  plan rows, `scan_credits_monthly`, the vendor scan ledger and a `VendorScanCreditsService.spend(vendorId,
  { kind: 'product_scan' | 'image_to_3d', operationKey })` hook with tests; wiring it into the generation endpoint
  happens when that endpoint lands. The Tier 1 model request (`POST /vendor/model-requests`) keeps its separate
  `modelQuota`, unchanged. The ledger backfills missed months inside the 3-month window and allows a second grant
  after a mid-month upgrade (no `unique(vendor_id, period_start)`).
- `GET /plans` returns only END_USER plans to the public, with a whitelisted field set; VENDOR plans only through the
  authenticated `GET /vendor/plan` (and admin); web vendor screens stop calling `usePlans('VENDOR')`. `modelQuota`,
  `visualSearchQuota` and `ai_allowance` (listing assistant) keep their current values as hidden limits.
- Vendor self-switch to a paid plan is closed (owner, Q3): `POST /vendor/plan` answers `PLAN_ADMIN_ONLY` (403) for
  every paid plan while `PAYMENTS_ENABLED=false`. Admin assigns vendor plans (§4.9).

### 4.9 Plan assignment while payments are off (owner, Q3)

- `POST /users/me/plan` accepts only the free plan (cancel / downgrade); a paid code answers `PLAN_ADMIN_ONLY` (403).
  The response carries the refund quote of §4.6 (display only).
- New admin endpoints, audit-logged like the plan screen: `POST /admin/users/:id/plan` and
  `POST /admin/vendors/:id/plan` (`{ planCode }`). They reuse `switchUserPlan` / `switchVendorPlan` (switch never
  refills the month's plan credits). Admin UI: a plan picker on the admin user and vendor detail pages.
- Web/mobile plan screens show paid plans with "yakında / ödeme henüz açık değil" instead of a switch button.

### 4.8 API and clients

- `GET /plans` (public, END_USER): rows with `price` (TL), `priceUsdCents`, `monthlyCredits`, `roomQuota`,
  `placementQuota`, `placementTotalQuota`, `modes`, plus top-level `creditCosts`, `jobModes`, `defaultMode`, `addon`.
- `GET /users/me` entitlements: `credits` (balance above), `modes`, `rooms`, `placementsPerRoom`, `placementsTotal`;
  `aiAllowanceRemaining` removed.
- Chat status/usage events: `creditsLeft` = total pool; `creditsUsed` = plan bucket used; `dailyLeft` unchanged.
- Web: PlansPage (four cards, TL price, USD line, credits, rooms, placements, modes, cost table), Assistant (mode
  picker locks Dengeli/Güçlü on free with upgrade hint, cost per message shown), AI panel (cost of the chosen mode
  instead of "1 hak"), AiUpsell, VendorPlanPage (two plans, USD, scan credit balance), AdminPlansPage (new fields),
  `planNames`. Mobile: plans screen, `planFeatureLines`, `planNames`, `capture.premium` wording.
- Regenerate `packages/api-client` (openapi + schema.d.ts).
- Old values gone: no "300", no "Premium", no separate chat credit anywhere in code, locales or tests.

## 5. Slices (each: spec section → implement → reviewer sub-agents → checks → local commit)

1. **S6-1 additive schema + catalogue + data migration** (catalogue.ts, plans.ts, Prisma, migration SQL that
   **inserts the new rows and sets explicit values** — prod bootstrap is a manual, create-only step, so the migration
   cannot rely on it; bootstrap specs, dev fixtures and tool defaults naming old codes; `PLAN_FREE_USER_*` env
   overrides removed so the catalogue is the one definition).
2. **S6-2 credit service + readers switched** (credit service, propose + chat charging, entitlements response,
   registration, admin plans fields/reset, `GET /plans` whitelist, api-client regenerated, unit + e2e incl.
   `ai-allowance.e2e.ts` rewrite).
3. **S6-3 limits** (room count per room with every caller, placement count column, total, grandfather rule).
4. **S6-4 rules** (per-credit price, refund, overage, flag) — pure functions; can run in parallel with S6-1.
5. **S6-5 vendors** (plan rows, hidden prices, vendor screens off the public list).
6. **S6-6 clients** (web, mobile, admin, locales; `planNames` keep old codes for one release for store builds).
7. **S6-7 contract migration** (drop old columns) — only after a verified deploy, separate go.

**Deploy unit.** The branch deploys only as a whole (S6-1…S6-6). S6-1 alone lowers placement limits without the
S6-3 grandfather rule and inserts public Pro/Studio/Business rows that the old `POST /users/me/plan` /
`POST /vendor/plan` would let anyone self-switch to; S6-2/S6-3/S6-5 close both. S6-6 also fixes the web Playwright
specs that relied on the removed `PLAN_FREE_USER_ROOMS=1` override (`apps/web/e2e/rooms.spec.ts:70-95`,
`share.spec.ts:154`), with a pin fixture or by filling three rooms.

**Placement counts** (runbook item for the deploy, after `migrate deploy` and the new API is up): run
`pnpm --filter @keyif/api placement-count:backfill --expect-database <db>` (dry run: how many designs hold a stale
`placement_count`), then the same with `--apply`. It is idempotent and writes only `placement_count` (compare-and-set on
the design version; a save meanwhile wins), so a rerun is safe. Until it ran, the total is the migration's `item_count`
approximation and may refuse growth for users near the limit (saves that do not grow are never refused).

**Rollback** (runbook item for the deploy): the old image's create-only bootstrap would re-create `user_premium_*`
as public duplicates, so a rollback must not run the old bootstrap. Back-out SQL: rename `user_plus_*` back to
`user_premium_*` with the old values, set `is_public = false` on `user_pro_*`, `user_studio_*`,
`vendor_business_*`; the added columns and tables can stay (the old code ignores them).

## 6. Migration of existing users and vendors (proposal — owner decides, Q1)

Facts: nobody has paid (no payment code ever existed); every paid subscription was a free self-switch. Plan rows
cannot be deleted while subscriptions / vendor profiles reference them.

**Chosen by the owner (A, 2026-12-08): rename in place.**
- `user_free` → values updated to the new Ücretsiz (20 credits, 3 rooms, 10/room, 30 total, modes fast+auto).
- `user_premium_monthly` → code `user_plus_monthly`, name "Plus", new Plus values; `user_premium_annual` →
  `user_plus_annual`. Existing subscriptions follow the row (no subscription row moves). Rationale: Premium was the
  149 TL entry paid plan and Plus is the entry paid plan now.
- New rows `user_pro_*`, `user_studio_*` (and `vendor_business_*`) inserted by the data migration itself.
- Credits are computed from the new ledger only, so every user starts the migration month with a full pool of their
  plan; old proposal receipts and chat costs are not converted.
- Admin-created END_USER plans (if any on live): `monthly_credits` = Ücretsiz's 20 and `modes` = fast+auto unless the
  owner sets them in the plan screen (the counts below show whether any exist).
- Over-limit data is grandfathered (§4.5): e.g. a free user with 5 homes × 3 rooms now counts 15 rooms of 3 and
  cannot add rooms until under 3; a premium design with 120 items stays savable but cannot grow past 50.
- Vendors: `vendor_pro_*` rows updated in place (same codes, Satıcı Pro values); `vendor_free` and
  `vendor_application` vendors unchanged.

Alternatives: (B) Premium → Pro (no premium user loses room limits: 10 → 60; per-room 200 → 100 still drops); (C)
everyone to Ücretsiz, premium rows hidden, users pick again (cleanest data, but surprises current testers).

Before the live migration the owner runs read-only counts on the live DB (only with backup and go, through
`main` + `infra/deploy.sh`; not run from this session):

```sql
SELECT p.code, s.status, count(*) FROM user_subscriptions s JOIN plan_definitions p ON p.id = s.plan_id GROUP BY 1, 2 ORDER BY 1, 2;
SELECT p.code, count(*) FROM vendor_profiles v JOIN plan_definitions p ON p.id = v.plan_id GROUP BY 1 ORDER BY 1;
SELECT count(*) FILTER (WHERE n > 3) AS users_over_3_rooms, count(*) FILTER (WHERE n > 20) AS users_over_20_rooms
  FROM (SELECT user_id, count(*) n FROM rooms WHERE deleted_at IS NULL AND NOT is_template AND user_id IS NOT NULL GROUP BY 1) t;
SELECT count(*) FILTER (WHERE item_count > 10) AS designs_over_10, count(*) FILTER (WHERE item_count > 50) AS designs_over_50
  FROM designs WHERE deleted_at IS NULL;
SELECT count(*) FILTER (WHERE n > 30) AS users_over_30_items, count(*) FILTER (WHERE n > 1000) AS users_over_1000_items
  FROM (SELECT user_id, sum(item_count) n FROM designs WHERE deleted_at IS NULL GROUP BY 1) t;
SELECT code, audience, is_public FROM plan_definitions ORDER BY audience, sort_order;
```

## 7. Open owner decisions

- Q1 answered: Premium → Plus in place (§6).
- Q2 answered: only our infrastructure's generation is charged; ready-made 3D upload is free (§4.7).
- Q3 answered: paid plans are admin-assigned only while payments are off (§4.9).
- Q4 answered (2026-12-08): yearly TL = 10 × monthly. The same multiplier applies to the owner-approved vendor prices (§4.7).
- Noted in the model: Studio 1,500 credits may exceed the 30 % AI-cost cap → `monthly_credits` is admin-editable.
- Annual mid-term cancellation refunds the remaining full months and the current month's unused plan credits (§4.6).
- Spend order promo → add-on (spec's choice).

## 8. Done when

- Tests reproduce the model's examples (refund $12.49; per-credit $0.05 / $0.0327; spend per mode = table; default
  Otomatik; plan before promo before add-on; no rollover; switch never refills).
- Old values (300 uses, Premium, separate chat credit) gone from code, locales, tests.
- `pnpm lint`, `pnpm typecheck`, unit tests, API e2e on `keyif_s6_e2e` green (baseline failures listed separately).
- No payment path reachable with `PAYMENTS_ENABLED=false`.

## 9. Environment

API 3206 (e2e 3256), web 5306 (e2e 5356), DB `keyif_s6` (e2e `keyif_s6_e2e`), Redis DB 12, buckets `keyif-s6`,
`keyif-s6-e2e`, `keyif-s6-e2e-private`, S3 at localhost:9010. E2E runs with explicit S6 overrides and
`KEYIF_E2E_REQUIRE_ISOLATED=1`; never `run-e2e-m9.cjs` (its env names `keyif_m9_e2e` and port 9000).
