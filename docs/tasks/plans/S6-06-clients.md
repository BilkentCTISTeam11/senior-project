# S6-6 client completion

The public web and native plan screens still offer paid self-service mutations that the S6 API rejects. The editor and Assistant need to show the shared credit pool in the terms used by the plan catalogue. Admins need the existing plan-assignment endpoints exposed at the subject of the assignment.

## S6-6a — Consumer plan comparison

- Cache the complete public `GET /plans` response under the existing query key. Plan screens and AI credit displays read the same response. API values are the source of prices, limits, modes and job costs. Both clients share grouping and cost lookup from the workspace API-client package.
- Render Free, Plus, Pro and Studio as four cards. Group the two documented billing-period codes for each paid tier. Show monthly and yearly TRY and USD prices with the period attached. A monthly/yearly control selects the limits and modes shown for that period, since an administrator can edit them independently. Identify the user's exact active period separately. Handle temporarily missing rows safely. Public non-catalogue rows, if present, may retain standalone cards.
- Show monthly credits, room limits, per-room and total placement limits, and mode availability. Label null limits as unlimited. Preserve genuine device eligibility information. Use localized mode and plan names with the API name as fallback and retain the old Premium code aliases for older builds.
- Show the cost matrix from `creditCosts`, marking each mode outside `jobModes` as unavailable. The realistic-image row has no callable mode. Paid rows display a coming-soon label and have no mutation action. Guests can start the existing sign-in flow for Free. Authenticated users on a paid consumer plan can switch to Free through the existing endpoint with confirmation and error feedback.
- Update web `PlansPage`, the native `plans` route and `planFeatureLines`, their query adapters, and the TR/EN strings. Verify four tiers, both periods and currencies, disabled paid actions, and an authenticated downgrade.

## S6-6b — Editor and Assistant

- Room design and product suggestions display and use only Automatic. Resolve costs and available modes from the public response. Keep proposal intent separate from AI mode. Use the shared balance and handle `CREDITS_EXHAUSTED` in the current flows.
- Assistant uses the intersection of the account and chat-job modes. Keep unavailable choices visible with the upgrade explanation when the plan is the limiting factor. Display the mode's per-message price and correct a stale selection when entitlements change. Preserve guest chat.
- Update AiUpsell with the catalogue prices and shared-credit terminology. Remove wording that advertises the old Premium usage count or a separate chat credit pool from the touched surfaces.

## S6-6c — Admin and regression tests

- Add a plan picker to the customer-detail and vendor-detail surfaces using the authenticated admin catalogue. Filter by audience and the existing server assignment rules. Submit the selected code and audit note through the step-up-aware admin mutation flow. Invalidate the relevant detail/catalogue queries after success. Use the server policy for eligibility and hide the affordance without the required role.
- Keep vendor amounts restricted to authenticated vendor/admin surfaces. Regenerate API client artifacts if the API contract changes.
- In `rooms.spec.ts` and `share.spec.ts`, fill the configured three-room Free allowance with isolated fixtures before the quota checks. Verify the same quota prompt and link on the fourth attempt. Run Playwright in the S6 E2E stack with one worker.

## Owner decisions affecting the release

Paid checkout stays disabled. The current paid vendor rows still carry zero TRY amounts. The owner supplied TRY 2,499 (Pro) and TRY 7,599 (Business). The annual refund quote adds the annual price allocated to the remaining full months plus the current period's unused plan credits at the annual per-credit rate. The owner asked to calibrate the provider-cost ceiling to roughly USD 0.01 per credit. These change billing behavior and are reviewed as a separate API slice before release. Apply price changes with an additive data migration because both S6 test databases already hold the original catalogue migration.

## Validation

Use the isolated S6 environment, shared heavy-task lock, Vitest at two workers and Playwright at one. Verify the browser and native plan presentations, authenticated and guest flows, admin step-up, and older plan-name aliases. Cover refunds and cap calculations in API unit tests when the billing slice lands.
