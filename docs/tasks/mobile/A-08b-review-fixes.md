# A08b independent review fixes

Status: R1 closed, independent GO; bounded actual execution completed on2026-10-26.
See `A-08b-pilot-completion-results.md`. Orchestrator owns this finding record;
right-upper pane78 owns the scoped implementation/test corrections and verification report.
Existing files are frozen at the hashes in `/private/tmp/keyif-a08b-review-snapshot/SHA256.json`.

Full independent verdict: one blocker only. Other exact-set, approval, quarantine, isolation,
receipt/runtime/primary/mobile and failure checks match scope. Independent tests passed:
19new Python +38existing A04 Python +6A01 Node, AST and four delivery hashes. This does not
waive R1 or claim actual runtime execution.

## R1 — authoritative hashes must survive the entire run

Independent Code Reviewer reproduced a preflight TOCTOU bug in `run-a08b-final-a01.py` lines80–92:
original hashes are captured into `originals` after validation. A pinned original GLB changed
between its successful validation and that late snapshot was adopted as the expected baseline.
Execution then returned0/success:true/complete:true/originals_unchanged:true although the source
no longer matched the literal PINS. Reproduction used synthetic temporary data, no server files.

Required fix within the existing architecture:

- Keep authoritative expected digests from literal input pins, explicit CLI digests and the
  validated parent receipts/contracts/observations throughout preflight and postflight.
- Never replace an expected digest with a later observed value. Recheck current bytes against
  those retained expectations before output creation and after execution.
- Cover every watched input class, not just the reproduced source GLB: tools/runtime, snapshot,
  summary/observations/contracts, original A01/GLB, A04 staged/receipts and cited render/images.
  Derive expected image digests from the correctly pinned receipt. Any unavoidable observed digest
  needs to be bound to the actual validated byte snapshot, not obtained in an unvalidated late scan.
- Add a regression that mutates the pinned original between validation and watcher construction.
  It must fail before output creation or produce explicit unsuccessful nonzero state; it must
  never say originals_unchanged true. Include representative non-GLB evidence mutation if practical.
- Keep exact ID sets, root approval boundary, existing A04 proof checks, isolation/budgets and all
  import flags unchanged. No frozen A01/A04 edits, no server execution or commit by worker.

Update the verification report with actual post-fix tests and new SHA256 values. Root will obtain
the complete independent verdict, freeze the corrected package and request re-review before use.

## R1 closure — 2026-10-26

Independent Code Reviewer returned GO for the bounded offline run. Corrected frozen snapshot:
`/private/tmp/keyif-a08b-review-r1`; wrapper SHA256
`e1e92b695c73bc64a14e4cf4909b7cd6766fb9294c376a4e101bc08d4b9fb4be`.
Old exploit now fails with PREFLIGHT_CHANGED before output creation. New regression fails33/33
expected cases against the old wrapper and passes against the correction. Independent22new Python,
38A04 Python and6A01 Node tests passed; root separately ran22new tests and verified live package
hashes against the frozen copy. R1 is closed. Actual execution, placement and import remain separate.
