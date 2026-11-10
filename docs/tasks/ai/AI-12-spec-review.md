# AI-12 spec review (independent architect)

Reviewed: `docs/tasks/ai/AI-12-phone-feedback-spec.md` (draft, 2026-11-02), branch `feature/ai-assistant` at `93fbf1f5`.
Method: every load-bearing claim checked against the working tree. Read-only; no install, migration, test run or paid call.

## Verdict

**Approve with changes.** No blockers. Fix the four majors in the spec before implementation starts. M1 and M2 are
F1 layout bugs that would ship. M3 and M4 are F5 cost/abuse and admin-semantics issues that need an owner decision and a
spec change before the migration is written. Most cited line refs are correct: Sheet.tsx compact/46%/78%, the five
`user_free` gates, `propose.service.ts:93/125`, `brief.ts` schema/EXAMPLE/prefix, the stage-runner retry, the prefix hash
test, and the plan defaults. The F4 accounting analysis is correct: there is no reservation and no refund path. Debit
happens only in `finalize`.

## Verified claims (selection)

- F1: `Sheet.tsx:104` `max-h-[46%]`/`max-h-[78%]`, `:108` grab bar hidden with `compact`, `:110-119` title toggle, `:87`
  `pointer-events-none` for modeless, `:52-66` `--kb-inset`, `:99` `paddingBottom: var(--kb-inset)`. `AiSheet.tsx:39-47`
  sets live = pending|review → `modeless compact`; `keyboardInset` only in idle.
- F3: FULL_ROOM fixes existing items (`pipeline.ts:351` `moved=[]` unless PLACE_ONLY + consent); PICK_ONLY = `composeFinishes`
  with no solve (`:497-499`), throws `NOTHING_PLACED` if no picks; PLACE_ONLY has no brief (`:364`), and "Place them all"
  sets mode PLACE_ONLY with pins (`ai.store.ts:737-747`). The table is accurate.
- F4: the brief schema is `strict`, with 0 optional and 0 union params (`stages.spec.ts:15-21`). A throw inside `parse` is
  caught by `ai.client.ts:172-181`, which turns it into `AI_INVALID_OUTPUT`. That triggers the one paid retry
  (`stage-runner.ts:149-156`), so putting the check after `runner.run` is correct. `ai_calls` rows count toward daily
  operations (`ai-usage.service.ts:57-68`) and the user USD cap (`ai-user-limits.service.ts:42-50`, reserve
  `PROPOSE_COST_CAP_MICRO_USD` = $0.02). `ai-pricing.ts:6-8` confirms $0.10/$0.50 per M.
- F5: `entitlements.service.ts:160,170,298,318,320,334` gate refresh on `user_free`. Paid subscriptions get
  `plan.aiAllowance` at `:161-162` and never refill. The AI migrations `20261030110000_ai_module_accounting` and
  `20261030120000_free_plan_limits` are **not on `origin/main`** (verified with `git ls-tree origin/main`), so no live
  user has an AI allowance today.

## Findings

### Major

**M1 (F1). Keyboard height is subtracted twice.** Change 7 sets the form height to `min(snap, H − kbInset − topGap)` and
keeps `paddingBottom: var(--kb-inset)` (`Sheet.tsx:99`). The wrapper is bottom-anchored (`items-end`, `:86`), and the
iOS keyboard overlays the bottom of the card. Shrinking the card moves its top down, and the padding then pushes the
content up by kbInset again. The visible content becomes `H − 2·kb − topGap`: on a 640 px phone with a 300 px keyboard,
about 30 px is left.
*Fix:* pick one mechanism. Either keep the snap height (full) and rely only on the existing padding, so the visible area
is `H − topGap − kb`. Or reduce the height and lift the card with `bottom: var(--kb-inset)` and no padding. Add a unit
test that asserts the computed content box with a mocked `visualViewport`.

**M2 (F1). Inline `height` overrides the md+ and short layouts.** Change 4 uses `style={{ height: 'var(--sheet-h)' }}`
and claims md and short layouts ignore it through `md:h-auto`. An inline style beats every Tailwind class at every
breakpoint, so the desktop floating panel and the landscape side panel would get the phone snap height. The same
applies to removing `max-h`.
*Fix:* use a class instead of an inline style: `h-[var(--sheet-h)] md:h-auto` on the card, and only when
`resizable && !short`. Set `--sheet-h` on the ref. Keep `md:max-h-[calc(100vh-200px)]`. Extend the "non-resizable Sheet
unchanged" snapshot to cover a resizable Sheet at md (matchMedia mock) and in short layout.

**M3 (F5). Premium is self-service and free, so 300/month and 30/day become every user's real limit. Global-budget DoS
risk.** `POST /users/me/plan` (`users.controller.ts:155-160`) switches plans with no payment (FR-SUB-13, CON-02). Today
`switchUserPlan` also re-grants the full premium allowance on every switch (`entitlements.service.ts:160-162`):
premium → free → premium in a loop is unlimited. The spec's receipts-across-subscriptions change closes that loop, which
is good but is not called out or tested. After F5, any account can claim 300 proposals/month and 30 attempts/day, capped
only by the $1 user cap. About 20–40 such accounts exhaust the global `AI_MONTHLY_BUDGET_USD=20`, and then AI stops for
everyone that month. Off-topic attempts (F4) also burn the global budget with no allowance debit, at 30/day per
self-upgraded account.
*Fix:*
- Add an owner question: until payment exists, do premium quotas apply to self-switched accounts? Options: (a) gate
  `switchUserPlan` to admin/test accounts on live; (b) keep premium at free-level AI limits until billing; (c) accept,
  with a global budget sized for it.
- Add a test: free → premium → free → premium in one month never yields more than `plan.aiAllowance − receipts this
  month`.
- Add a per-plan USD cap or an operator alert at 50/80% of the global budget (Q3 and Q5 already lean this way). Make it
  an explicit decision, not a risk bullet.

**M4 (F5). Nullable `aiDailyAttempts` collides with the admin "null = unlimited" convention.** `AdminPlansPage.tsx`
treats nullable limits as unlimited: placeholder `admin.plans.unlimited`, and an empty input becomes `null`
(`:27`, `:191-205`). For the new column, `null` would mean "env default 10" but would display as "Unlimited". An admin
who clears the field believes the limit is gone. The DTO pattern in `admin-plans.controller.ts` uses `@Min(0)`. A value
of 0 would block every proposal, while env enforces `min(1)` (`env.schema.ts:51`).
*Fix (recommended):* make the column `INTEGER NOT NULL DEFAULT 10`, backfill premium to 30 in the migration, and drop
the per-plan env fallback for proposals (keep the env only as the bootstrap default). DTO `@IsInt() @Min(1)
@Max(MAX_LIMIT)`, not nullable. Add it to `LIMIT_KEYS` and `USER_KEYS` (`:86-88`), to `pick()`, to the audit `from/to`,
and to `PLAN_KEYS.END_USER.matrix`/`ai` in the page. If it stays nullable, the page must render "Varsayılan (10)" /
"Default (10)", never "unlimited".

### Minor

**m1 (F1). The grab zone contains the close button.** The 44 px grab zone is "grab bar plus title row", and the title row
holds the X (`Sheet.tsx:122-132`). With `setPointerCapture` and `touch-action:none` on the zone, a press on X can start a
drag or lose its click. *Fix:* ignore pointerdown whose target is inside a `button` other than the handle. Test: tapping
X calls `onClose` once and does not change the snap.

**m2 (F1). The Sheet API for per-phase defaults is not specified.** `Sheet` knows nothing of phases. *Fix:* define props
such as `resizable`, `defaultSnap: 'peek'|'half'|'full'` and `snapKey` (AiSheet passes `phase`). Reset to `defaultSnap`
when `snapKey` changes; keep the user's choice otherwise.

**m3 (F1). `H` and test mechanics are underspecified.** Snap math uses "wrapper height" but the test mocks `innerHeight`.
jsdom has no layout, `PointerEvent` support is partial, and `setPointerCapture` is not implemented. *Fix:* compute `H`
from `wrapper.getBoundingClientRect().height`, falling back to `innerHeight`. The tests stub `getBoundingClientRect` and
`setPointerCapture`/`releasePointerCapture` and dispatch `pointer*` via `fireEvent`.

**m4 (F1). The tap cycle is ambiguous.** "peek → half → full → half" never returns to peek. *Fix:* state the cycle as
peek → half → full → peek, or "toggle towards the farther end". Keep Enter/Space identical.

**m5 (F1). Peek fit is unproven at 360×640.** Peek = max(30%, 220 px) = 220 px. That must hold the header (~56 px), the
sticky footer (totals + two 44 px buttons + safe-area padding), and "first line of content". *Fix:* the e2e at 360×640
asserts `ai-footer` is fully inside the viewport at peek. Raise the peek floor to the measured header + footer height
if needed.

**m6 (F2). Ties inside the name level are undefined.** "first hit wins" orders the levels, but one name can hit two
types, e.g. "Mutfak lavabosu" → KITCHEN (mutfak) and BATHROOM (lavabo, prefix match). *Fix:* within a level, count hits
per type and treat ties as null (same rule as captured/items), with KIDS still beating BEDROOM. Drop `lavabo` (also a
kitchen sink word) and `kid`/`play` as bare prefixes ("kidney", "playstation"), or require whole words. Consider reusing
`ROOM_TYPES` (`apps/api/src/ai/propose/vocabulary.ts:192`) names for consistency. The spec uses STUDY; the brief also
has OFFICE and WC.

**m7 (F2). Captured-key prefixes are not verified against the capture taxonomy.** The item slugs exist in the catalogue
(grep found all 12). The `beds.*`, `seating.sofa*`, `appliances.*`, `kitchen.*` and `bathroom.*` keys should be checked
against the RoomPlan/capture category list during implementation. Add a test fixture from a real captured room.

**m8 (F3). Copy accuracy.** FULL_ROOM can list objects as unplaced (`pipeline.ts:516-517` comment: "unplaced objects are
listed with their reason"), so "Adds and places" slightly overstates it. PICK_ONLY also applies the light preset,
baseboard and, when asked, doors/windows. Acceptable. Optional: "…places what fits" / "…sığanları yerleştirir". Check
that no test or e2e selects modes by index after the MODES reorder (`AiForm.tsx:18-22`).

**m9 (F4). An off-topic answer that fails the schema costs a retry and reports the wrong reason.** If the model's
"smallest valid object" violates zod (e.g. `slots: []`, since `.min(1)` is enforced by zod, or `budgetShare` keys
missing), the client turns it into `AI_INVALID_OUTPUT` → one paid retry → `RETRIES_EXHAUSTED`. The user then sees a
generic failure, not OFF_TOPIC. *Fix:* put a valid off-topic example in the prompt (a second EXAMPLE line) and add a
pipeline test where the first call is invalid and the second is `onTopic:false` → OFF_TOPIC with 2 calls. Optionally
include a fixed off-topic object in the probe and assert no `invalid_output` rows.

**m10 (F4). Injected answers can still reach `summary`.** An on-topic brief with an embedded instruction can still put
up to 200 characters of model text in the title (`pipeline.ts:1161`). This risk exists today and the spec names it.
Add 2 adversarial "on-topic + question" cases to the probe that assert `summary` does not contain the answer, checked by
a regex in the test and never printed.

**m11 (F4). The probe gate is thin for a user-facing refusal.** 12/12 positives over 20 samples cannot show a low
false-positive rate. *Fix:* add a log-only counter of the `AI_OFF_TOPIC` rate (already content-free) and a review
threshold. Add more terse Turkish positives to the probe: "salon", "renkli olsun", "ucuz", "bebek odası", "tv ünitesi".
The cost stays under $0.03.

**m12 (F4). Eval cache rebuy cost is not budgeted.** Every `brief-cache` entry misses after the prefix change. The next
eval run re-buys all briefs, at a cost the spec does not estimate. Add it to Q7 or state that no eval is planned.

**m13 (F5). Existing tests that assert the old behaviour are not listed.**
`entitlements.service.spec.ts:196` ("leaves premium allowance unchanged across month refresh") must be inverted.
`:140` and `:249` premium fixtures and `test/ai-allowance.e2e.ts:104` must be updated. The env default tests are in
`ai.client.spec.ts:422-429` (`AI_USER_MONTHLY_BUDGET_USD` default 0.5), not an "env.schema default test". `.env.example`
is the repo-root file (`:67`, `:71`).

**m14 (F5). Admin `aiAllowance` edits apply only at the next month refresh.** `admin-plans.controller.ts` update
(`:191-218`) changes the plan row but not the subscription rows. Remaining is recomputed only when
`aiAllowancePeriodStart` is stale. This is pre-existing, but F5 now extends it to paid plans. *Fix:* either set
`ai_allowance_period_start = NULL` for that plan's ACTIVE subscriptions in the same admin transaction when
`aiAllowance` changes (same trick as the migration), or say "takes effect next month" in the admin UI and spec.

**m15 (F5). Migration scope and order.**
- The `user_subscriptions` NULL reset covers every ACTIVE END_USER plan, including admin-created codes. Their remaining
  becomes `aiAllowance − this month's receipts`, which can be higher than today (a surprise credit on custom plans).
  Live has no AI rows yet (M-verified above), so the practical risk is local/test only. Still, restrict the reset to the
  three known codes or state the intent.
- `origin/main` already contains `20261031090000_catalog_mount_widening_bulk`, which is newer than the branch's
  unreleased `20261030110000/120000`. `prisma migrate deploy` applies them out of order without failing, but the deploy
  note should say so, and the e2e should run `migrate deploy` from a main-shaped DB.
- The new `20261102120000` is correctly last.
- `ADD COLUMN` (nullable or with a constant default) does not rewrite the table on PG ≥ 11. Fine.

**m16 (F5). The daily limit is read before the lease.** `ent` at `propose.service.ts:93` is read before the lease and
before the S2 re-check (`:124`). A plan switch in between uses a stale limit. This is harmless but inconsistent with the
file's own S2 rule. *Fix:* read `aiDailyAttempts` from a `forUser` call inside the lease, e.g. make the `:124` assert
return the entitlements.

**m17 (F5). The $1 cap does not reliably fit 300.** 300 × $0.0016–0.003 = $0.48–0.90. Add failed attempts, drafts
(AI-05, a 20/day limit sharing the same cap), scan repair, and the $0.02 reserve check, which refuses at a spend above
$0.98. A heavy premium user will see `AI_USER_BUDGET_EXCEEDED` ("monthly allowance used up") while the UI shows
remaining > 0. *Fix:* decide Q3 before F5, e.g. a per-plan USD cap column next to `aiDailyAttempts`, or premium $1.50.
Make the web copy for `AI_USER_BUDGET_EXCEEDED` distinguish it from the proposal count.

**m18 (ordering).** F2 and F3 both edit `AiForm.tsx`, and F1/F2/F3 all edit `AiSheet.test.tsx`. Keep F3 → F2 sequential
as proposed, and run F1 in parallel only with F4/F5, not with F2/F3. Put F5 after the M3 owner decision. F4's
`AiProposalFailedException('OFF_TOPIC')` 422 and the web `EDIT_REASONS` (`aiErrors.ts:51`) /
`PROPOSAL_FAILED_REASONS` (`:129-143`) changes are complete as specified.

## Privacy and i18n

- F4 logging `{ code: 'AI_OFF_TOPIC', mode }` is content-free. `AiProposalFailedException` details carry only `reason`
  (`propose.errors.ts:14-21`). The probe asserts structure only. OK.
- i18n: F1 adds `editor.sheet.resize` and `editor.sheet.snap.{peek,half,full}`, F2 adds `editor.ai.examplesByRoom.*`
  (7 arrays × 3, both locales), F4 adds `editor.ai.proposalFailed.OFF_TOPIC`, F5 adds the admin field label. `examples`
  is already an array (`en.json:3271`), so `returnObjects` works. Make sure the parity test compares array lengths, not
  only keys. The DINING en row has only two lines in the table; the third is in a note, so move it into the table.
