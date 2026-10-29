# CV2-08a1 — Review fixes and execution corrections

Base52a3c82; orchestration and new implementation by Codex. Binding architecture A1–A7 is in
CV2-08a1-architect-review.md. Phase1 completed before the quota interruption; no interrupted review
is counted as approval. Independent Code/API-security resumed on owner instruction2026-10-26.

## Phase1 data and execution harness

1. Initial DB harness counts27/28 did not prove exact unique migration identity. Fixed: verify all
   prior records are completed/notrolledback, unique and exactly equal to old migration folders,
   all checksums match, and only the reviewed migration is pending. Postflight checks the exact28.
2. PostgreSQL probe now preserves/asserts custom WALL anchors/default and SCONCE fixture, verifies
   inserted frozen defaults/NONE for missing rules, excludes nonhost defaults and repeats targeted
   DML within the rolled-back transaction. Missing/nonleaf hosts must be skipped.
3. Migration child cleanup now owns a detached process group, handles interrupts before launch,
   uses bounded TERM/KILL and verifies group absence. Interrupted execution cannot be a pass.
4. Probe expected insertion values now read category-support-v1.json.roles directly. Security
   independently confirmed this one-line change from its prior approved harness snapshot.
5. First actual rollback probe (db-167e79d9-2f10-44e7-846f-b7a70c023efd) **failed**, because node-pg
   returned the custom AnchorType[] as the string `{WALL}` while assertions expected a JS array.
   The probe's finally performed ROLLBACK and exited1; no public migration/deployment was run.
   Corrected the three read projections to `allowed_anchors::text[] AS allowed_anchors`. The SQL
   under test and all write predicates are unchanged; assertions are retained. Both independent
   reviewers approved the final c3fb10d2… harness; actual retry49618caf-e9a1-4ee4-a06d-5e6c756c36ac
   passed all assertions and rolled back. Reviewed local deployments9b5847b1… (e2e) and f3ad4508…
   (dev) then passed:28complete migrations,19truehosts, all93existingrules' anchor/default/fixture
   fields preserved and both owned migration process groups gone. No seed/reset/storage action.

Temporary execution evidence stays under /private/tmp/catalog-cv2-08a1; raw environment or browser
auth/network traces are never committed. Phase2 API/admin/browser review remains separate.

## Phase2 independent review findings

- W1 (web): deleting an edited/saved true rule left its draft true. Implementer added per-call
  success handling that clears only the submitted category's matching draft; rendered regressions
  cover default false after deletion, preserving another category draft and failure preservation.
- C1 (Code follow-up): the matching-draft reset alone could fall back to a stale cached rule before
  non-awaited invalidation refetch completed. Closed: targeted cancel/filter/await delete hook and
  four real QueryClient delayed-GET/failure regressions; final source acceptance APPROVE.
- W2 (web/root): browser fixture used unregistered /admin/placement instead of the actual
  /admin/products/placement route. Closed before execution; no browser failure is claimed from source
  inspection alone. Bounded viewport screenshots replace the entire93row page capture.

Independent API/security review found no must-fix in strict literal-Boolean validation, omission
preservation, transactional resolved audit, metadata propagation or additive generated contract.
Final fixture/runner execution approval was supplied separately. Actual mobile/desktop2/2 run and
four directly inspected frames are recorded in CV2-08a1-validation.md, including desktop framing limit.

Root's first full API unit run reported274passes/1failure: the old category seed integration mock
expected the pre-capability row shape. Root updated only that existing exact expectation with
`carriesItems: false` for kanepe; no assertion was relaxed and no application code changed.
Failed run remains root-api-final.log; the corrected full rerun is recorded separately.
