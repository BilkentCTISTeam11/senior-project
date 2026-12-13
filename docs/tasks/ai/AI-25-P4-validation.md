# AI-25 P4 validation — 2026-11-09

Base `da7bd6de`, branch `feat/ai-chat`. Spec: `AI-25-P4-commerce-spec.md`.

## Result

- Authenticated `draft_inquiry` returns a pending editable card for a public product/vendor that accepts inquiries. Its click opens the existing composer with a user/product-bound one-shot draft; only explicit normal form submission creates a message. Each new navigation intent replaces the draft, including for the same product. No tool sends email or writes inquiries.
- `configure_modular` reads ACTIVE public systems under the existing flag, validates known module/finish keys, public available mappings, connectors, open-end rules and overlap, and returns the existing configurator link. Missing presets/unbuildable systems fail closed. No design/bundle writes.
- `visual_search` uses the roadmap's supported fallback because this checkout has no callable embedding-search API: one consented photo produces a closed-vocabulary Haiku brief, then host catalogue searches return at most six server-authored cards distributed across up to three categories. Results explicitly describe approximate style matching.
- One photo/message, 4 MiB decoded input. JPEG/PNG/WebP canonical bytes, actual format, single frame and pixel limits checked; metadata stripped, re-encoded JPEG bounded to 220,000 base64 characters. Photo only exists in request memory and the tool-free metered worker request; parent/history/tool results contain no image bytes. Only a fixed photo placeholder is persisted. Photo blocks receive no prompt-cache annotation.
- Anonymous photo fields and commerce tools are rejected; visual lookup requires a photo in the current turn and runs at most once. Shared operation/user lease, abort and refreshed spending caps remain enforced.
- New actionable cards restore only on successful terminal assistant answers. Intermediate tool prose cannot resurrect a card after a later refusal, truncation or failure.

## Evidence

- Full API unit suite: 163 files, 2,459 passed (`/tmp/renoda-p4-api-tests.log`). After the final history-replay/category-distribution refinements, affected API regressions: 71/71 (`/tmp/renoda-p4-final-regressions.log`).
- Final full web suite: 217 files, 2,493 passed, one skipped (`/tmp/renoda-p4-web-final.log`).
- Focused commerce API: 22/22. Visual/client/parser/image checks: 53/53 before the final category-distribution case; final visual-search subset 18/18. Web targeted cards/composer/SSE/draft checks: 46/46 before the additional same-product navigation case; final composer subset 6/6. All final web cases included in full suite above.
- Final `pnpm lint` and `pnpm typecheck`: exit 0 (`/tmp/renoda-p4-{lint,types}-final.log`).
- API-client OpenAPI/schema regenerated; `pnpm --filter @keyif/api-client check` exit 0, verifies deterministic generation against staged output.
- `git diff --check`: clean.
- Independent `p4_architect` review of architecture and API/web/security implementation found the intermediate-history card replay issue. It was fixed with refused/successful regressions and independently re-reviewed; no remaining blockers. Final navigation and search-distribution changes also independently accepted.

An earlier web run occurred while SSE integration was being completed and under concurrent build load: it failed the then-missing commerce-event test and a catalogue test timeout with cascading failures. The final full run above passes unchanged catalogue tests and completed SSE integration. No unrelated catalogue test code was changed.

No paid model calls, migrations, database mutations, server restarts, push, PR or deployment. Actual provider photo quality/latency, manual screen-reader behavior and browser E2E were not exercised. Provider-side retention is not asserted; consent copy states only that Renoda does not save the photo.

P5 scripted dialogue evaluations, grounding/cost/cache tuning and retention verification are next. P6 and image-generation provider selection retain their documented owner gates. P4 implementation/review is Codex-authored; earlier Claude contributions remain accurately attributed in history.
