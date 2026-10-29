# CV2-08a1 — Actual local PostgreSQL verification

Executed by the root Codex orchestrator on owner resumption2026-10-26, after independent Code and
API/security source approval. These are actual outcomes, distinct from phase1 pure unit tests.

Reviewed migration:20261025190000_catalog_support_capability.
SQL SHA256:5c0208b0b69e373da833281a0ae901d8c1017c6fcdfa8a3600aa02be2b2b4b67.
Final reviewed harness:/private/tmp/catalog-cv2-08a1/db-check.cjs,
SHA256c3fb10d211b1c10c36ecbab344e7265531a4ef0f2663872c4935b337aa206431.

## Runs

| Run under /private/tmp/catalog-cv2-08a1 | Target and operation | Outcome |
| --- | --- | --- |
| db-167e79d9-2f10-44e7-846f-b7a70c023efd | keyif_catalog_e2e temporary tables/transaction | Failed on enum-array read assertion; finally ROLLBACK, exit1, no public migration |
| db-49618caf-e9a1-4ee4-a06d-5e6c756c36ac | Same rollback probe after three independently reviewed read casts | Passed, exit0, ROLLBACK |
| db-9b5847b1-7e55-492b-b84c-cda704efcba3 | keyif_catalog_e2e additive migration | Passed, exit0 |
| db-f3ad4508-ceb7-4884-aabf-3c5e88f9a712 | keyif_catalog additive migration | Passed, exit0 |

Probe verifies17eligible temporary hosts (one absent and one nonleaf deliberately skipped), exact
true set, false excluded rows, preserved custom WALL default/allowed anchors and SCONCE, missing
host insertion using frozen defaults/anchors/NONE, and stable repeated targeted DML. All changes
are within owned temporary shadow tables and rolled back. Underlying SQL was unchanged by the
enum-array correction; the harness casts reads to text[] for node-pg's built-in parser.

Each application verified exactly27previous completed/unique migration identities/checksums and
only this migration pending. Before snapshots were saved privately. Postflight verified exact28
completed migration names, the new SQL checksum,19true eligiblehost flags, preservation of all93
existing anchor/default/fixture values, unchanged nonhost timestamps and no untargeted inserted
rules. Both owned migration process groups were absent after completion. No seed/reset/storage
command or live data operation ran.

Read-only follow-up preflight30a17b17-2d6d-456b-adfe-48ea15a9378d (under the earlier takeover tmp
directory) verifies28migrationchecksums, closed OBJECT admission constraint, expected category
rules, existing admin, zero runnableRedis6jobs and zero blockedRedis6workers. Existing catalogue
API3100/categories and web5273 each returnedHTTP200 after migration. No shared daemon was restarted.

This file does not claim API/admin behavioral or browser acceptance. Those are phase2 checks and
must be recorded after actual execution. Local DB migrations are not a deployment or live approval.
