# A-04 R7 — three non-blocking review findings on R5+R6 (Codex task)

Worktree `/Users/ulasctmac/projects/keyif-mobile-m8`, HEAD bfa98fa (R5+R6 committed, review GO). Fix these
before the cohort run.

1. **The placement checker still uses 1e-6 for preserved items.**
   `check-a04-pilot-placement.mjs:64-65` (`LOCAL_ORIGIN_MISMATCH`) and `:76` (`FLOOR_CONTACT_MISMATCH`)
   apply 1e-6 to every item. On `preserve_bytes` receipts, use the shared `PRESERVE_TOLERANCE` (1e-4,
   pinned in a test against the tool constant). Keep 1e-6 for `translate_parent`.
2. **Recompute the R5 receipt fields.** `verifyStage` (~421-424) and the wrapper's `validate_r5_fields`
   only check shape and receipt==proof. Recompute `spec_default_fields_added` and
   `position_range_float32_normalized` from the source and staged raw JSON, using the existing comparison
   functions, and require equality. Add a test where a forged receipt is consistent with itself (both
   copies emptied) and must fail.
3. **Tie the source to the contract.** `verifyStage` must require
   `receipt.source.sha256 === receipt.metadata.input_sha256` before reading `receipt.source.path`. Add a
   test.
4. **Nits.**
   - Return a fail code instead of a `TypeError` when the source has zero buffers.
   - Pin the Python `SPEC_DEFAULT_FIELDS` and `FLOAT32_IDENTITY_SCALES` against the JS source text, the
     same way `PRESERVE_TOLERANCE` is pinned.

Edit only `normalize-origin.mjs`, `test_normalize_origin.mjs`, `run-a04-pilot.py`, `test_a04_pilot.py`,
`check-a04-pilot-placement.mjs`, `test_a04_pilot_placement.mjs`, the README and the review-fixes append.
If behaviour is unchanged, keep `VERSION` at v5. No docker, no server writes, no commit. Run both suites.
Report in Turkish with literal hashes.
