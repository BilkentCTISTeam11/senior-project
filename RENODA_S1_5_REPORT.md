# Renoda S1.5 — Authoritative Intent Integrity

## Decision

**GO for final targeted validation in development.** The recommendation covers the targeted intent contract and its integration. The safe 1.5 m alternative remains a known search-coverage gap.

## Fixes

- **Authoritative contract.** `apps/api/src/ai/propose/authoritative-intent.ts` gives each canonical clause, explicit extra, keep request and parsed prohibition a stable request-local ID and source. `pipeline.ts` sends the original request and the same requirements to A5 and repair, with item aliases. A5 suggestions can affect placement but cannot replace the canonical predicates used for candidate ranking and verification. Legacy A5 interpretations are kept separately with their source and cannot be overwritten by repair. If explicit wording has no deterministic predicate, the request returns `UNVERIFIED_REQUIREMENTS` with the original scene. Quantity checks use the existing unit parser and catch an omitted second measurement.
- **Final scene verification.** `verifyAuthoritativeIntent` uses the engine's destination evaluator, the original scene and the returned schema-normalized scene. It checks each requested clause independently and provides a per-requirement verdict. `pipeline.ts` applies the same verification to direct execution, legacy, A5 and experimental selection. Shadow remains diagnostic. A cosmetic pass that would break a verified destination is discarded. Outcomes that cannot safely be applied restore the input; supported partial outcomes require approval in the editor store. Missing inventory and all non-target item records are restored before validation. The physical validation and reachability checks retain their prior thresholds.
- **Context and revisions.** `interaction-context.ts` and `interactionLog.ts` retain all canonical clauses, references and explicit residuals. A follow-up adjusts an unambiguous movement clause while preserving the others. Rejected and undone cards do not become the last applied operation. Targeted cards carry their source revision and the editor checks that revision and the working scene before proposal and apply. `propose.service.ts` rejects conflicting reference metadata and explicit residuals without an identified target. Old targeted cards without a recorded revision ask the user to issue a fresh request.
- **Structural guards.** Chat labels reuse the existing summary lookup, web move labels read the effective product, and window intent resolves its wall via `itemWallSegment`. Both guard allowlists are unchanged.

## Recorded safety cases

The offline investigation reused the exact inputs and rejection evidence from `/tmp/renoda-s1-final-20261204`. Measurements are in `s15-safety-probe-exact.jsonl` in that folder.

- **Closer, Turkish.** The fixed `chair-2` intersects the door swing at baseline. The window is unreachable. No allowed motion of `chair-1` can remove that fixed collision. The sampled closer positions still failed.
- **10 cm north with chair prohibition, Turkish.** The exact table move still has the fixed `chair-2` door-swing violation and the unreachable window. Moving the explicitly protected chair would exceed the user's permission.
- **1.5 m from sofa, English.** The replay candidate at `(0.84248, 5.39764)` was out of bounds. Moving only `chair-2` to `(3.533329317, 4.48)` at its original rotation yields a **1.500000 m** footprint gap, zero blocking issues and zero unreachable openings. The bounded executor missed that feasible location. This investigation leaves candidate generation unchanged.

## Focused verification

The suite used scripted and archived model outputs. Both original semantic baselines remain unchanged. The current targeted rerun writes to `/tmp/renoda-s15-final-20261205`.

- Engine guards and graph intent, API contract and context, web proposal and interaction, and the targeted placement bench were run with one worker.
- The lamp incident covers off, shadow and on. It checks the original request and extra in the A5 envelope and expects explicit recovery with no changed item. The accent regression runs the actual cosmetic pass on a geometrically valid scripted solver output and confirms that the valid 30 cm result survives even though the cosmetic pass would undo it.
- The original coffee-table capture `193068e6de467e60` returns both clauses satisfied with **0.100 m** progress toward the TV, **0.000 m** off the sofa–TV axis, and **24/24** locked items unchanged. The TV gap is **1.939 → 1.839 m** with hierarchy off and experimental, with zero A5 calls.
- Existing regressions also cover scoped prohibitions, repeat/reverse, partial rejection, undo, and shadow equivalence. An older legacy control that accepted approximate zone centring now checks that the exact experimental placement can apply and that the approximate legacy scene remains unresolved.

## Integration review fixes

- The A5 prechecks for distances and between references read the original user request when available. The English and Turkish omitted-distance regressions now return `MISSING_QUANTITY` without moving. A between request with an unresolved reference returns `MISSING_REFERENCE`.
- Repair patches leave canonical and legacy target relations intact. Repair and neutralisation compare the current and replacement scenes using the same predicates. The move-plus-add regressions preserve the verified lamp movement even when a replacement could place the additional bookshelf at the expense of the requested move.
- A targeted request with pinned additions uses the placement pipeline. If the movement succeeds and a requested object remains unplaced, the result is partial. The API identifies the missing object and the editor requires approval to apply the preview.

The resumed verification passed 52 focused placement tests and all 4 structural guard tests. After the combined-request review changes, the authoritative-intent, repair and safety files passed 23 tests. A final rerun of the 6 review regressions passed, and API and web type checks reported no errors. See `bench.log`, `guards.log`, `after-review.log`, `accept.log` and the type-check logs in the current evidence folder.

The previous integration verification recorded 713 passing engine graph and guard tests, 1,695 API tests, 583 web tests and 389 passing placement tests with 10 expected failures. One earlier parallel API run encountered `ENOSPC`. Its affected tests passed on a bounded rerun, and timing-sensitive `solver-runner.spec.ts` passed in isolation (7/7). The prior temporary logs were removed. The original S1 validation evidence and frozen model baselines are retained.

## Remaining limitations

Unstructured extras have no general text-to-verified-geometry conversion. For example, a free-text corner request recovers unless the command can be expressed using supported typed predicates. Legacy geometry approximations can also remain unresolved. The new checks verify the requirements carried by the tool contract and recognized by the existing safety analysis; they do not establish model extraction accuracy for arbitrary phrasing. Final targeted validation should prioritize these cases, stale cards after intervening edits, genuine partial approval and rejection, and the known safe 1.5 m alternative. This milestone used no provider calls and did not repeat the real-browser run.
