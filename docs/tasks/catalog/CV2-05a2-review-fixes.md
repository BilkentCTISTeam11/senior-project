# CV2-05a2 — review fixes (2026-10-24)

Independent Code Reviewer: changes requested (one real bug). Verified: nominal table (29 rows), 241
selection over A's real lists, exactly 8 mount overrides, frozen inputs unchanged, migration additive/
fail-closed/idempotent. Orchestrator re-ran package 97, worker 80, API 218, typecheck, lint: pass.

F1 (high). `names.ts`: brand leftovers on 7 selected ABO names (223 overall): match `amazon\s*basics`,
    `(?:marque|marca|marchio|marke)\s+amazon`, existing tokens; tidy collapses separator runs and removes
    spaces before commas; add these real cases ("Amazon Basics …", "Marque Amazon - Movian - …",
    "… King , Gray") to `fixtures/source-name-samples.json`; a test runs the derivation over all
    curated ABO names (fixture copy) and asserts no denylisted token and no separator run survives.
F2. `selection-policy.ts`: exclude the 3 reviewed perde modelIds and `roller-blind` explicitly; fail if
    the matched set differs from that list (a 4th curated perde must not drop silently). Test it.
F3. Kirlent migration: RAISE when `dekorasyon` is not a root (depth ≠ 0 or parent not null); test it.
F4. Gate: fail when a stored `publicName` differs from the recomputed one (or drop the stored field) —
    choose failing, so a hand-edited manifest cannot diverge.
F5. Nit: simplify `taxonomyBlockers`/`taxonomyQuarantine` counts in `cli.ts:332-337`.
F6. Test: the real SAM list yields exactly the 8 `mount_overridden` items (fixture copy).

## Follow-up verification (2026-10-24)

Independent Code Reviewer re-verified F1-F6. One new low finding (reversed German "Amazon Marke") fixed by the orchestrator in `names.ts` with a fixture sample; derivation over all 7,515 ABO names: 0 brand tokens, 0 empty, 0 separator runs. Package 106, worker 80, API 219, typecheck, lint, api-client parity pass.
