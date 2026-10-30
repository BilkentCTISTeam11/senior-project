# M9-1a Part 1a — review fixes (2026-10-30)

Reviews:
- [code/API](M9-1a-1a-code-review.md): APPROVE, minors 1–3, nits 4–7;
- [security](M9-1a-1a-security-review.md): APPROVE, F1–F3.

| Finding | Fix |
|---|---|
| Security F1, code 2: SUPER_ADMIN-only rested on the area mapping | `setFeatures` also checks `admin.adminRole === SUPER_ADMIN` (403 `ADMIN_AREA_FORBIDDEN`). The e2e 403 loop covers MODERATOR, ANALYST, VENDOR_OPS and CONTENT_EDITOR. The guard stops all four first, so the handler check is defence in depth. |
| Security F2: model endpoint must read the flag live | Spec §5 updated for Part 1b. The endpoint reads flag and status from the DB on every call, refuses non-END_USER, and an e2e test removes the flag and expects 404. |
| Security F3: no reason on the audit row | Optional `note` (≤ 500 characters, trimmed) is written to the audit row. `@ArrayMaxSize(10)` is on `features`. openapi and api-client are regenerated. |
| Code 1: re-sending the current set wrote an audit row | No-op: the handler returns the set without an update or an audit row; e2e asserts both. |
| Code 3: END_USER-only target | Kept, matching the other actions. The owner is asked whether the team tests with customer accounts. |
| Code 4: retype sheet comment | Now says MANUAL/DETECTOR. |
| Code 7: dependent e2e tests | Each test in `captured-detector.e2e.ts` captures its own room; each passes alone. |
| Code 5, 6 (nits) | Not changed: the code is correct, and the missing 200 response schema matches `warn` / `suspend`. |

Spec §10 was corrected after Part 1a. Retype is not an edit gate: a legacy object without `source` keeps the scan
rule.

## Checks after the fixes
- api, web and mobile typecheck pass. eslint `--max-warnings 0` passes on the touched files.
- scene-schema: 139/139.
- API unit: 587/587.
- API e2e (`keyif_m9_e2e`, Redis 12): admin-users, captured-detector and captured-retype pass 24/24.
- The first round also ran 12 e2e files, 137/137, with a temporary local worker.
