# M9-4 P2 code review (independent sub-agent, model sonnet, 2026-11-14): worker, API, role SQL

Verdict: APPROVE WITH CHANGES (0 BLOCK, 3 SHOULD, 4 NIT). Verified correct: the fit context matches `openingFitContext`; `edits` derive from the real patch; operation filter and total ordering are deterministic; SQL columns, casts and the 8-column grant match `schema.prisma`; no write path to rooms or designs; decision keys cannot collide with the regex guards; the proposal holds ids, cm sizes and Turkish text only.

| # | Sev | Finding | Fix applied |
|---|---|---|---|
| 1 | SHOULD | The failed-read guard was a bare `catch`: a dropped connection or a timeout also became a permanent PARTIAL, and the reason hid the cause | Degrade only on SQLSTATE 42501/42P01/42703 (reason carries the code); anything else rethrows and the job retries; tests for both |
| 2 | SHOULD | A PARTIAL caused by a missing grant is sticky (run key includes the unchanged `MATCHER_VERSION`); READY runs made before the deploy never get `openings[]` | Written into the spec (deploy order: grant first; assumption that nothing outside local dev has run, to be stated in the commit); no version bump (P1d keys) |
| 3 | SHOULD | `openings[]` was not bounded against the run's 235 000-byte limit; an overflow would fail the whole run | Openings are dropped (PARTIAL reason) when the proposal would exceed 225 000 bytes; worst-case test 64 objects + 64 openings x 3 products |
| 4 | NIT | Ranking let an exact fixed window outrank an operable one | Operation rank first; test |
| 5 | NIT | The grant probe checked one column | Probes all 8 columns |
| 6 | NIT | Duplicate opening ids emitted duplicate keys | Skipped and counted; test |
| 7 | NIT | The opening SQL has no GLB-bounds gate | Same as the editor's picker; noted in the spec |
