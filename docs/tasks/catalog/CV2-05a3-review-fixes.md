# CV2-05a3 — review fixes (2026-10-25)

Independent Code Reviewer: approve with suggestions (manifest 121, worker catalog 123, typecheck).
Independent security: code safe once committed; runbook CHANGES REQUIRED. Orchestrator: build/
typecheck/lint/tests pass (121 + 154); A's input hashes unchanged.

## Runbook (security)
S1. Hash all uploaded inputs locally (`inputs.sha256`: abo-mapped.json, abo-families.json,
    seed-curated-abo.json, sam3d-sources.json, CV2-03-assets-handoff.md, plus evidence files), print
    them; on the server `sha256sum -c` against those values before `descriptors`; after the run compare
    the logged `handoffSha256` with the handoff hash by command.
S2. The descriptors block re-checks `INSPECT_IMAGE`/`INSPECT_BUNDLE_NAME` (`test -n`), recomputes the
    bundle hash, re-checks the six manifests with `test -f`, and uses `--mount type=bind,…,readonly`
    (fails instead of creating root-owned host paths).
S3. Descriptors container mounts only what it reads (manifests, inputs, `/data/abo` for the mobile
    lstat); drop fixtures/out, fixtures/out-fix2, sam3d/out from that step.
S4. Post-descriptor check uses `test -s` and asserts mode 0600 for all six outputs.
S5. `FileToken`: `/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/`.
S6. Unify path screening (one helper) and also screen the SAM `photo` URL for local-path forms.

## Code
C1. Record the declared-basis axes in `sourceMetadata.scaleDeclaredAxes` and have the gate emit an
    informational code (e.g. `scale_basis_declared_only`) so reports show records checked only against
    A's own numbers (incl. kinds without size params).
C2. Radiators: keep the body parameter as a constraint — fail when body > declared outer width +
    tolerance (no invented allowance).
C3. SAM licence allow-list `SAM_LICENCES = ['CC-BY-4.0','CC-BY-2.0']` with a test; add an
    `unknown_sam_generator` test.
C4. `range_hood` allows only known styles; any ceiling fixture other than the named exclusion →
    `fixture_selection_mismatch`.
C5. Explicit wall kinds; `default` throws.
C6. Numeric params must be numbers or numeric strings matching `^\d+(\.\d+)?$`; booleans rejected.
C7. Audit `mount_overridden` whenever raw ≠ converted mount (except `opening`), or fix the comment —
    choose auditing.
C8. Gate report adds `mobileDerivationPending` count.
C9. Remove unused `FIXTURE_SELECTION_EXPECTED.named` (or use it); one shared unsafe-text helper.
C10. Real-handoff test uses `it.skipIf` (visible skip).
