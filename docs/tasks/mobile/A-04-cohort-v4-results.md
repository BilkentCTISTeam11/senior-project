# A-04 cohort run v4 — results (2026-10-25)

- **Run inputs:**
  - tool `normalize-origin.mjs` v5, R7 (commit 84e7705, sha256 bbb1d7fb…7cc3);
  - wrapper `run-a04-pilot.py --cohort` (commit c300e39, sha256 88a1afd1…e55a);
  - pinned worker image sha256:84202a62…;
  - root-approved contracts `A-04-cohort-contracts-approved.jsonl` (9ae0aa59…, 263 rows).
- **Server output:** `~/catalog-assets/a04-20261024/pilot-v4`. The v1–v3 trees are untouched.
- **First launch:** stopped in preflight with `A03_RECEIPT_MISMATCH` for 3 rows. Nothing was created. The
  fix (byte-identical source copy, review GO, c300e39) came before the successful run.

**SUMMARY:** `expected_results_match: true`, `all_originals_unchanged: true`, `reviewed_tools_unchanged: true`,
`import_ready: 0`.

| Status | Action | Count |
|---|---|---:|
| staged | translate_parent | 168 |
| staged | preserve_bytes | 85 |
| quarantined | `UNRESOLVED_OR_EXCLUDED_BINDING` (4 doors, 3 windows, built-in oven, 2 hobs) | 10 |

- **Placement check:** `check-a04-pilot-placement.mjs --mode cohort` (cohort mode added, review GO), run on
  local copies of all 253 staged outputs: **253/253 `placement_ok`, 0 failed**. This is math-only: the
  existing editor `buildPlacedItem` + `validateScene` with floor contact, wall back-plane and ceiling
  reach. It is not interactive or phone QA.
- **Size gate:** the largest staged GLB is abo-B07MCBKLYT at 5,155,904 bytes. The meshopt transport was
  removed on translation; the source was 4,716,976 bytes. That is under the 5 MiB (5,242,880) gate used
  by A-01, and all 253 pass.
- **Next:** the gated final manifest, listing accepted, rejected and curated items with licence/credit
  and receipt links. Mobile derivatives and height maps must be regenerated from the new SHAs downstream;
  until then they are recorded as pending.
