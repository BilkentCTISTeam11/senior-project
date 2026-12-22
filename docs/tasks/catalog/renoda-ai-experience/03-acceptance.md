# Renoda AI | Verification before owner testing

**Proposed release criteria · 18 December 2026**  
[Plan in Turkish](00-plan-tr.md) · [Architecture and measurements](01-architecture.md) · [Interface](02-experience.md) · [36 bilingual case specifications](04-cases.csv)

The owner should decide between credible design choices. Engineers should catch wrong counts, blockage, a lost budget, a misleading result or a broken button before a handoff. Do not ask the owner to label the same failure after every change.

## 1 · Actual checks on the current tree

| Check | Result | Interpretation |
|---|---|---|
| Focused engine, API and web | 176/176, 123/123 and 334/334. 22 files | 633 checks of the selected behavior. Some encode existing limitations, e.g. `apps/web/src/editor/ai/roomDesignIntent.test.ts:20` expects no price band. Test count cannot certify the user task. |
| Zoning, visual projection and alternative policy | 48 pass and 2 log-write errors on the first run. After creating the missing `/tmp/renoda-s4-3` output directory, the visual file passed 5/5. Net 50 unique passes across four files | The visual tests record results and test determinism. A green suite does not require high detection recall. See [measurements](evidence/checks.json). |
| Presentation checklist, separate | **64 passed, 2 failed, 2 expected failures out of 68** | One genuine movement miss, one unexpectedly green geometry assertion wrapped in `it.fails`, and two measured shortcomings already expected by this checklist. No assertion edits. |
| Controlled table and four-chair probes | [7 scripts × 3 configurations](evidence/dining-checks.json). 21 unchanged sofas. Three `recovery_needed` outcomes on the missing table relation, one in each configuration. 14 overlapped repeats | The measuring harness completed. This is **not 21 task completions**. A successful addition can coexist with an unusable seat. |
| Archived full-room re-evaluation | [3 matching selection graphs](evidence/room-checks.json), 78 single-endpoint variants, 47 physical passes, 17 also clearing both floor checks | Available improvements on a known problem set. No independent aesthetic winner or production rollout. |
| Existing application | [Five responsive editor sizes](evidence/review-inputs.json), plus standalone. Controlled session and response fixtures in desktop Chrome | Genuine web components with scripted HTTP and stream data. No real login, database persistence, provider accuracy, GLB fidelity or device usability claim. |
| Offline concept | [10 Chrome viewports × 17 snapshots, 5 macOS WebKit sizes × 8 entry states](evidence/concept-checks.json) | Buttons, clipping, comparison, approvals, failure handling and in-memory restore under scripted interaction. No detected failures on those checks. The WebKit smoke test exercised a subset of Chrome controls. Neither is a native Safari or iPhone session. |

**Checklist details.** In `apps/api/test/placement-bench/presentation-checklist.spec.ts:229–249`, cl-9 asks to move a sofa toward an occupied wall. The resulting movement is 0.00 m. The wall is 2.70 m in front, so the ≥1.50 m check now succeeds. Its `it.fails` wrapper therefore produces a second red test. cl-9b is the positive free-wall control. Log physical validity, movement, destination and honest recovery separately. Keep the original fixture for continuity. Add a complementary control if the target is blocked, rather than claiming an unsafe motion is required. cl-4 misses the 0.90 m checklist preference with 0.59 m to a chair. cl-6 lacks the requested 0.50 m strip beside the bed because of a wardrobe. The latter two assertions are expected failures and unresolved use gaps. Some older checklist limits, including the TV interval, are fixed examples. Continue testing the screen-size-aware policy independently.

**Scope.** The first 633 and other selected suites are separate from the 68-line checklist. No project-wide type check, build, full suite, live payment, provider request, authenticated persistence, standalone room-capture dependency or human rating was attempted. Earlier reports mention `itemDims.guard`, a solver-runner timing flake and capture-order sensitivity. This review did not re-test or reclassify them. A local PostgreSQL connection was unavailable. These constraints matter when interpreting the evidence.

## 2 · Run the checks again

Start at the reviewed root on `feat/ai-room-design` with installed workspace dependencies. The snapshot is `11fc244d70c6b7cc9c80dffd71e298b331a5bfb7` **plus** the 23 local changes described in the architecture review. A checkout of HEAD alone omits RD-04 tests and code. Preserve existing files and authorized fixture data. Do not point any run at production or supply model credentials. The following shell uses Bash brace expansion and keeps separate exit statuses. Run it in a disposable shell, with Bash error-exit disabled to collect all group exits. The checklist is currently red.

```bash
unset AI_DESIGN_RULES_OVERRIDES ANTHROPIC_API_KEY OPENAI_API_KEY AI_API_KEY
export CI=true
out=$(mktemp -d)
mkdir -p /tmp/renoda-s4-3
test_group() {
  local name="$1" folder="$2"
  shift 2
  (cd "$folder" && pnpm exec vitest run --no-file-parallelism --maxWorkers=1 "$@") >"$out/$name.log" 2>&1
  printf '%s %s\n' "$name" "$?" >>"$out/status"
}
test_group engine packages/scene-engine src/layout/graph/{objective,select}.test.ts \
  src/layout/search/optimizer.test.ts src/layout/alternatives/pipeline.test.ts src/layout/functionalQuality.test.ts
test_group api apps/api src/ai/propose/{room-core,room-robust,lamp-default,lamp-guard,style-ranking,targeted-executor,plan-executor}.spec.ts \
  src/ai/chat/{room-design,layout-alternatives-request}.spec.ts src/ai/layout-alternatives/layout-alternatives.chat.spec.ts
test_group web apps/web src/assistant/Assistant.test.tsx \
  src/editor/{useChatPlacement,useChatPlacement.plan,ai-panel/AiPanel,alternatives/DesignAlternativesPanel}.test.tsx \
  src/editor/ai/{roomDesignIntent,aiReview}.test.ts
RENODA_S4_2_ARTIFACT="$out/zoning.json" test_group design packages/scene-engine \
  src/layout/functional-zoning/assessment-benchmark.test.ts src/layout/visual-composition/evaluation/assessment-benchmark.test.ts \
  src/layout/alternatives/policy/routes.test.ts src/layout/alternatives/policy/policy.test.ts
test_group checklist apps/api -c test/placement-bench/vitest.config.ts --silent=false --reporter=verbose \
  test/placement-bench/presentation-checklist.spec.ts
cat "$out/status"
awk '$2 != 0 {bad=1} END {exit bad}' "$out/status"
```

Inspect `$out/status` before reporting. The helper records test exits even if subsequent groups run. The S4.3 test writer has a fixed temporary log path. Preserve prior logs if present. The new probes are diagnostic runs outside CI. Sanitized data and methods travel with these documents. The local optional scratch folder `out/renoda-ai-review.UsC1i1/` contains `focused.sh`, `extra-checks.sh`, `scan.cjs`, `compound.spec.ts`, `audit-ui.cjs`, `interaction.cjs`, `webview.swift` and logs. They depend on local fixtures, working tree, browser, temporary directory and environment. They are intentionally excluded from the shareable package. No raw account data, environment files or live product backups are needed to inspect these docs.

## 3 · Proposed evaluation contract

`04-cases.csv` contains **36 case definitions with Turkish and English prompts**, preconditions, an independent success oracle, forbidden behavior and a safe recovery. They describe future regressions. No execution of this bilingual pack is claimed. Some have multiple turns or variants. Pin each turn to its prior result. A case is untested until its geometry, SKU snapshot, permissions, prices and expected result have been reviewed and materialized. Preserve earlier frozen corpora and ratings.

### Three separate comparisons

1. **Interpretation.** Freeze expected scopes, IDs, restrictions, quantities, budget basis and supported operations from the source message. Test archived or scripted tool outputs against that contract. Score the eventual live language model separately only after authorization for a bounded trial. Scripted interpretation does not measure model accuracy.
2. **Design decisions.** Hold interpretation, inputs and budgets fixed. Compare current run, shadow with actual output unchanged, and isolated candidate implementation. Retain all three outputs even if one has no result. Compare first differing stage. Record whether a valid candidate existed, survived pruning, was selected, and survived post-processing and editor selection. Use a hand-supplied feasible alternative only to diagnose candidate coverage. A generated candidate must be found without injection for a product pass.
3. **Experience.** Use the actual authenticated local application with disposable editable designs, scripted provider responses first and no real charge. Record request → card → preview → approved delta → server save → reload → undo or disclosed undo limitation. Measure time to first actionable preview, number of chargeable submissions, selections, unexpected screens and blocked changes. Render real models or explicitly label the plan schematic.

### Independent checks and denominators

| Output | How to check it |
|---|---|
| True completion | Count fully satisfied user tasks over **all attempted requests**. Also report conditional completion over cases independently known feasible. A partial, timeout, refusal, stale rejection or clarification is never a completed movement. Report correct no-change on review or genuinely already-satisfied goals separately. |
| Incorrect success | Any complete/recommended label with an unmet authoritative clause, missing required item, unauthorized change, unsupported claim or failed applicable functional minimum. Record affected IDs, original clause and final evidence. Separate a literal movement from a claim that the resulting room is functional. |
| Safety and authorization | Use the established absolute geometry, support, openings, room policy, revision and authorization checks. Also compare intended changes with a deep scene diff, including full pose, parent/anchor, instance dimensions, finishes and protected children. Compare preview, stored and restored results. Do not treat insertion order as semantic drift. |
| Inventory and money | Count every required item, including ones absent from all candidates. Independently add selected quantities × actual variant prices, contracted surface units and explicit credits. Record both additions and whole-room value, with no implicit resale. Unknown mandatory price cannot pass an explicit cap. |
| Everyday use | Calculate projected center offset on the wall tangent, actual oriented footprint gaps, facing to the correct table side, complete pull-out sweeps, paths to usable fronts, sight lines and bottlenecks using the same units but an independent implementation or known geometric witness. Track unmeasured, not applicable and failed separately. A bounding gap is not a path width. |
| Design strength | Compare retention of a good baseline, recovered feasible tasks, option diversity, coherent use and visual preference by family and room size. Report ties, regressions, both-bad, number of measured obligations and unsupported judgments. A sum of internal scores is never the label. |
| Efficiency | Record median and p95 per stage per route on identical hardware, cold and warm samples separately. Include queue, model requests, retries, credits, model cost, worker solve, post-pass, streaming, asset readiness and save. Count duplicate operations and frame stalls. Show quantiles only with sample counts. |

### Proposed gates before giving a build to the owner

These are proposed engineering **release criteria**, separate from design constants and the existing scoring function. Agree on them before tuning. They do not claim the current build passes.

| Gate | Pass condition | Stop and investigate |
|---|---|---|
| G0 · freeze | Assign dataset IDs and digests to inputs, selected products, catalogue and asset versions, flags, standards, roles, request/expected intent, starting scene and independent measurements. Record present failures unchanged. Separate earlier frozen studies from new cases. | Missing fixture, inconsistent preconditions or stale measurements. Never silently replace an absent capture. |
| G1 · protected operations | Across applicable scenarios, zero scope expansion, lost locks or hard requirements, unsafe writes, lost required items called complete, hard cap errors, stale acceptance, partial auto-application and duplicate charges. Verify both direct and reviewed results after the final mutation. | A single confirmed case stops the affected path. Retain the previous stable behavior only if safe. Otherwise withhold mutation. |
| G2 · known failures | Require every P0 case (R01–R24, R34–R36) in all relevant paths. Run both language variants and report each expected branch. No unrun P0 case can pass. For known feasible witnesses demonstrate generated solutions, not just better injected rankings. For the three lounge captures keep the available inventory and clear the measured gap without creating another floor issue. Report curtain absence separately. For R04/R06 retain the feasible aligned four-chair solution and all locks. No new floor miss on good starts. | The result is accepted only by a looser test, under a different budget, with a missing item or with the wrong scope. Report cl-4 and cl-6 until each has an improvement or an explicitly disclosed unresolved trade-off. Preserve the cl-9 failure record and paired feasible control. For R10, an occupied wall alone cannot prove impossibility. Distinguish proven conflict, bounded miss and missed feasible witness. |
| G3 · stability | Three replays per deterministic case and configuration with a fixed operation budget, input permutations and a second run with a realistic deadline. Same approved scene signature and semantic verdict in fixed-budget runs. Shadow must preserve the selected output. Deadline runs must preserve safety and explicit intent or disclose bounded recovery. | Any budget-dependent unsafe/false success, nondeterministic winner on the fixed replay, or loss of the best verified incumbent. |
| G4 · unseen use | Reserve 30 new room families before implementation. Six groups of five cover compact mixed living, open dining and service, conversation and TV-less rooms, bedroom/storage, work/reading and irregular/structural layouts. Freeze five per group including a good start, a poor start with feasible witness, tight space, missing metadata and an alternate activity brief. Do not count mirrored rooms as fresh families. Require no new failed critical obligation on a previously passing case, no drop in family-level feasible completions and strictly more independently verified improvements than regressions overall. | Hiding a failure under a better aggregate, unsupported evidence, or improvement only on tuned captures. Retained good starts, correct refusals and newly improved poor starts must be separate columns. |
| G5 · real experience | Real auth on local disposable designs. Desktop Chrome and Safari, iOS Safari or embedded WebView and Android host. Five reference sizes plus 320 px, landscape and zoom. Repeat with keyboard, long transcript, expired revision, disconnected save and rapid double tap. No clipped primary, hidden material warning, surprise page, lost draft, duplicate request or incorrect undo in supported lifetime. Restoring an approved design after reload must reproduce its exact persisted content. | A passing mock or desktop emulation cannot substitute for an unrun device or server check. A critical issue must block even when a beautiful image is available. |
| G6 · cost and latency | Initially no extra mandatory model call, no larger solver budget. Run at least 30 paired warm samples per changed route on the same host with fixed provider recordings. Report cold samples separately. Keep existing deadlines. Investigate p95 regression over 10% in isolated paired reruns before rollout. Do not spend money to benchmark without permission. | Higher bills, duplicate submit, slower editor interaction or a latency improvement achieved by silently reducing mandatory checks. |
| G7 · visual quality | Use the blind comparison below on rooms with a legitimate choice. No evidence-free “better” claim. Ship improved-design language only if blinded preferences and independent usage checks agree. | Too few applicable pairs, inconsistent assets, unequal budgets or functional regression. A tie keeps the existing room by default. |

### Small blind study, after functional gates

Freeze a new set **before** seeing the new outputs. Preserve all earlier labels. If a failure informs development, retire that set to the regression suite. Freeze a new unseen set for an independent verdict. Use the 30 holdout rooms once, with A/B assignment randomized and order counterbalanced by participant. Use an identical brief, budget basis, render fidelity, camera, crop, orientation and lighting. First present unbranded plans showing openings, paths, protected items and scale. Then compare real 3D views from entrance and a relevant user's eye point. Photograph or asset limitations must be visible to reviewers. Exclude unrenderable pairs only from the appropriate visual judgment and publish the number excluded. Keep “no eligible proposal” in task completion.

At least three independent raters per pair, including one design practitioner if available. Capture A, B, equally acceptable, neither usable or insufficient evidence. Rate practical use, visual hierarchy, scale, balanced empty space, palette/material evidence and fit to brief separately. Record a reason per decision and identify the first thing the person would change. Do not ask “which AI is better?”. No customer labels or fabricated expert approval.

Use the **room** as the unit. At least two of three must prefer one option for a win. No majority is inconclusive. Publish row counts for wins/losses, ties, neither and inconclusive, room-type breakdown and unresolved safety objections. Tentative go for a broader design-quality pilot requires more room wins than losses among at least 15 decisive paired rooms, no increase in unusable outputs and no hidden hard regression. This is a directional screen. Report an interval for the decisive win fraction and do not claim broad superiority if uncertain. An owner should see only disputed examples and a few randomly sampled controls with reasons, not the entire debugging corpus.

## 4 · First implementation slice to commission

**First reviewable change, before optimizer work.** Materialize R04, R06, R17–R21 and R35 on the exact local RD-04 snapshot. Record the baseline first. Keep already-passing controls and write failure regressions only for reproduced gaps. Keep the older assertions. Add independent tests distinguishing “room produced”, “every requested item present”, “usable at destination” and “authorized to apply”. Record the outbound price band and final selected purchase subtotal. No UI redesign or solver weight change in the same change.

**Next steps, isolated switches.** Fix scope, pricing and pre-save authority first. Surface the same outcomes beside the chat action. Then compare endpoint and rotation candidates using the current operation budget. Advance to activity-oriented alternatives and whole-set selection only when the improvement survives the final scene and blind checks. If the new route is worse, disable that experimental path, keep the last safe candidate and preserve the user's manual editing workflow. A rollback must never bypass authorization.
