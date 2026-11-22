# AI-25 P3: strong model and bounded catalogue delegation

Build on P1/P2 at `6907c5ae` in `feat/ai-chat`. Owner already approved the AI-25 roadmap and requested continuation at orchestrator takeover on 2026-11-09. No migrations, paid provider tests, shared database mutations, push or deployment.

## Verified gaps and existing implementation

Strong mode already exists in DTOs/config, plan seeds and subscription fields. Router/credits/web still reject it unconditionally, and pricing lacks Opus. Model picker, upgrade card and admin plan editor already exist. Keep the admin implementation and regression-test its existing preview/compare-and-set/audit behavior.

Independent architecture review: `p3_architect` reviewed the current code before implementation and identified these gaps. Root owns pricing/delegate; `p3_core` owns routing/admission/loop; `p3_web` owns picker/upgrade/progress. All workers share this worktree and must preserve others' changes.

## Routing and pricing

- Explicit strong succeeds only when included in actual plan tiers; unauthorized explicit choice fails before spend.
- Deterministic whole-room/multistep planning is complex. A designId alone remains standard. Classifier complex maps to strong.
- Auto picks the requested tier, or the highest allowed tier below it with one visible notice. Never silently downgrade or escalate beyond the desired tier. Empty/incompatible sets fail closed.
- Account Opus 5.5 standard global input/output/5-minute-cache-write/cache-read at $4/$20/$5/$0.20 per million tokens. Verified 2026-11-09 against https://platform.claude.com/docs/en/models/opus-5-5/whats-new-opus-5-5#pricing . Update pricing version and tests. Unknown models continue failing closed.

## Delegate contract

Strict input: `{task: string(1..600), productIds: UUID[1..50]}` with unique IDs. Host resolves publicly visible facts via existing get_product tool; missing/withdrawn products abort before provider call. Worker sees only these bounded catalogue facts and task, no conversation, design, auth or private state.

Exactly one Haiku call, `feature: chat-worker`, tools empty, low effort, max 1,200 output tokens. Structured output: `{summary:string(1..600), shortlist:[{productId:UUID, reason:string(1..240)}]}` with max eight unique IDs from the fetched set. Cards always come from the server facts, never generated metadata. Worker text never streams to the client. Invalid, truncated or refused output yields an error result without cards. Escape both input and output with UNTRUSTED_DATA envelopes.

Parent permits delegate only for authenticated balanced/strong turns and at most twice per user turn. Reject forged calls and absent tool names before execution. Worker shares user/operation/lease/abort signal and refreshes remaining chat credit plus all-feature user budget; parent refreshes again before resuming. Preserve typed abort/budget errors and complete tool-result pairing even on failure.

Scope refinement from the roadmap: P3 worker shortlists host-fetched known candidates; it has no autonomous catalogue search or review-summary tools. This provides the first useful delegation path without a second recursive agent loop.

## Model switches and thinking history

Opus 5.5 binds thinking blocks to the system/tools/history prefix. Once at the beginning of a new real user turn, remove all prior persisted thinking/redacted_thinking blocks from provider history. Keep every current-turn returned thinking block unchanged throughout its tool loop. Do not filter inside the client or repeatedly inside the loop. Preserve persisted originals for accounting/history, which HTTP never exposes.

Verified policy: https://platform.claude.com/docs/en/build-with-claude/preserved-thinking ; independent architect confirms removing all prior thinking is supported, whereas removing only a middle segment/restoring removed blocks is unsafe. Cache-control annotations are excluded from binding checks.

## Web

Strong access follows status tiers; remove the unconditional lock/coming-soon treatment. Show plan availability. Selecting a locked authenticated tier surfaces upgrade locally without a paid request; preserve validated tier/current-plan error details. Existing plans link remains. Fast fallback changes mode/focus only and never resends; offer only with fast entitlement and positive shared monthly/daily limits, never after credit exhaustion. Translate delegate progress in Turkish/English.

## Validation

Mock providers only. Cover explicit premium strong, unauthorized no-spend, deterministic/classifier complex routing, odd tier subsets, notice caps, Opus cached cost, worker bounds/identity/budget/abort, no nested/private tools, invalid/foreign product IDs, output refusal/truncation/injection envelopes, unadvertised-tool denial, two-worker cap, thinking replay policy, picker and fallback. Run lint, typecheck, API/web unit suites with at most four workers, existing admin-plan regressions and API-client check if public schema changes. Independent code/security review before local commit; attribute Codex-only work accurately.
