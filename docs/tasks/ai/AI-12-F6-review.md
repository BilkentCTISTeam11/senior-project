# AI-12 F6 review (2026-11-02)

Independent code review of the F6 diff (room-draft text 800→2000, proposal brief 1200→2000, raw DTO 6000→8000,
interpolated VALIDATION_FAILED copy, typicalInputTokens 2800/3200, room-draft notes 5→8, prompt hash golden).

Verdict: no blockers, no correctness findings; diff matches the spec. Reviewer runs: API 7 files / 124 tests, web 4 files /
108 tests. Implementer runs: API `src/ai` 48 files / 922 tests, web 5 files / 117 tests, api and web `tsc --noEmit` clean.

Nits, accepted as is:
1. AI-00/04/05/06 docs still say 800/1200; AI-12 F6 supersedes them.
2. `aiDraft.ts` passes min/max to every `rooms.ai.errors.*` key; harmless today (only VALIDATION_FAILED uses them).
3. The 7999-character raw brief case only checks acceptance; the 2000 cap after normalisation is tested in `propose.service.spec.ts`.
4. Web `maxLength` counts UTF-16 units, class-validator counts code points; the web is stricter, so the API never rejects text the web accepted.
