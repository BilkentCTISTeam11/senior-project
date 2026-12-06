# Renoda S4.5: Design Quality Evaluation and Development Integration

Date: 2026-12-06. Branch: `feat/ai-design-rules`, worktree `/Users/utkukaya/renoda/senior-project-ai-design-rules`.
Starting point: S4.4 checkpoint `5513bcbb2` and report `RENODA_S4_4_REPORT.md` (`74bb180ca`).

Scope rules held for the whole milestone:
- no paid provider calls (`ANTHROPIC_API_KEY` blank, no `*.live.ts`);
- no production activation, push, PR, broad refactoring, full-suite runs or S5 implementation;
- the frozen corpus, oracle and pin files are unchanged;
- database writes went only to the local `keyif_ai_rules` database.

## 0. Summary

| Area | Result |
|---|---|
| S4.4 failures | Preserved and re-reported unchanged: no net held-out improvement (A′: 1 improved, 1 regressed, 18 ties); weak personalization (1/20); failed Phase C unsafe gate (46 headline). See §2. |
| Phase A: verification semantics | Independent adjudication protocol frozen before any semantics change (`e89d1b5d2`). The 46 S4.4 "unsafe" cases were adjudicated: none is demonstrably unsafe (46 engine-correct, 1 contradictory). Opt-in verification policy `s4.5` (hard vs advisory) evaluated against the frozen verdicts: **UNSAFE-ACCEPT = 0 / 198**, deterministic across reruns. Every remaining disagreement is fail-closed. |
| Phase B: exact materialized proposal | Server-owned `AiLayoutProposal`, SHA-256 digests, approve re-verifies the exact stored candidate under s4.5, saves atomically with CAS, records receipt and `AI_ACCEPT`, and supports one-step exact undo. |
| Phase C: dev alternatives experience | Flag `AI_DESIGN_ALTERNATIVES_DEV` is off by default and rejected at production startup. The panel shows the current layout as a read-only reference, up to 3 individually verified alternatives, disclosed shortcomings, trade-offs and evidence gaps, and approve/reject/undo. The apply gate was opened for the dev route only after the Phase A evaluation (`91a7a0362`). |
| Phase D: human visual study | Pre-registered, rendered and packaged (30 pairs plus 2 repeats, 124 renders). **Prepared, not completed. No ratings exist.** |
| Phase E: local end-to-end | Real authenticated app with disposable fixtures. Steps 1–13 pass **unmasked** with the gate open (47/47 checks), including a consistent-digest unsafe tamper refused only by the s4.5 re-verification. |
| Performance | Full create POST takes 6.4–6.6 s (API) and 8.5–9.1 s (UI), dominated by candidate generation in the solver pool. One s4.5 verification has a median of 84 ms (max 458 ms in the eval). Some save and evaluate steps still run on the event loop (§9). |
| Catalogue appearance | 0/267 products have appearance evidence. This remains visible. Nothing was fabricated or enriched. |
| Verdict | **CONDITIONAL GO for S5 development.** **NO-GO for production.** See §13. |

## 1. Policy decisions and semantics (Phase A)

### 1.1 Product contract

These checks are **hard** under `s4.5`. They are always enforced, a pre-existing violation is never eligible, and no-regression never applies to them:
- `constraints`, `identity`, `inventory`, `sceneEnvelope`;
- `scope` (authorized movement scope) and `protectedPoses`;
- `carried` (support and carried relations) and `protectedRegions`;
- `dims`, `physicalSafety`, `openingAccess` (existing hard opening access) and `mandatory`;
- `requiredCirculation`: explicitly required routes, or by default (assumption A1) every door/OPENING to every seat and bed at the required width.

**Advisory** checks use a no-regression policy. The current layout's shortcomings are disclosed. A candidate is compared to the baseline by issue identity (rule, subject and, for opening findings, the sorted blocker item ids) and by severity. The report contains:
- `preexisting`: present before and still present. These are never shown as satisfied or resolved.
- `resolved`: an improvement.
- `introduced` and `worsened`: a trade-off. Any non-empty one fails the advisory check, and the UI never calls it "better".
- `unmeasured`: disclosed, and it fails closed.

The **reference** comes from `referenceOf(ctx)`. It is the current layout, verified under the same policy and returned as `{eligibleForApplication: false, label: 'current'}`. It is never labelled verified or recommended and is never applicable.

Implementation:
- `packages/scene-engine/src/layout/alternatives/policy/**` and `verify.ts`, commits `47a57b436`, `7b89f722d` and `23d0e9e16`.
- `s4.4` remains the default and is byte-identical: the hash literals are pinned and the s4.4 regression suites pass (§11).

### 1.2 Spatial questions resolved

| Question | Decision | Basis |
|---|---|---|
| Door strip vs a single sample point | Routes start at the **door mouth** strip (the full clear opening), not a single point. This is stricter and fails closed. A no-door room with a seat or bed is `uncertain` (`no_door`). | Protocol §B, synthetic b-cases |
| Narrow passages and raster uncertainty | Analytic distance field plus an adaptive quadtree. A route **passes** only if every leaf on it has clearance − half-diagonal ≥ (w+ε)/2, which is sound for any leaf size. It **fails** only if no route exists under the outer bound. Anything else is `uncertain` (`resolution`/`budget`), never pass. ε = 1 mm, finest cell 0.3 mm, global refine budget 6000 per verification (fair-share, order-independent). | Synthetic b1–b5: exact w gives uncertain, w+2 mm pass, w−2 mm fail, w+0.5 mm uncertain |
| Zero-area contact vs intrusion | Intrusion requires penetration > ε (1 mm) **and** overlap area > 1e-4 m². Touching or penetration ≤ ε is a pass. Non-convex regions are decomposed into convex parts (ear-clip plus Hertel–Mehlhorn). The maximum part penetration is a lower bound, and an ε-shift separation test confirms a pass; otherwise the result is uncertain. If the clipper returns 0 for a certain (ε-deep) overlap, that is uncertain, not a pass. | Review HIGH finding fixed (L-shaped region, 5 mm bench); `policy/clipper.test.ts` |
| Protected object already inside a protected region | **Contradictory**: reported in `contradictions[]` with outcome `'contradictory'`. Not guessed, never eligible. | The one contradictory case among the 46 is rejected |
| Trusted support and carried relations | A carry is trusted when it comes from the scene's parent/child relation. It is geometric when the child's footprint is covered by the host (convex, or area coverage with tolerance min(ε·perimeter, 0.5 % of the child's area) for non-convex hosts) at a supported height. A child must move with every host that moves: pass at ≤ 1 mm, fail above 5 mm, uncertain in between. | Carried: 12/12 engine-correct |
| Flat coverings (rugs) | Exempt from obstacles and regions only when FLOOR-anchored **and** in the hali/kilim/paspas category **and** at most 0.02 m tall. Any other thin plate is an obstacle. | Review finding fixed |

### 1.3 Independent adjudication (frozen before any semantics change)

- Protocol, witnesses and fixtures were committed in `e89d1b5d2` before any `s4.5` code existed.
- The adjudicator used analytical witnesses:
  - exact polygon clearance;
  - a rigorous 1 cm raster with 0.3 mm refinement.
- Verdicts are pass / fail / uncertain / contradictory / n/a.
- The S4.4 implementer's code was not consulted for the verdicts. Two amendments are recorded in the protocol: A1 (itemDims guard and tsc fix, byte-identical rerun) and A2 (wording).

## 2. Original vs adjudicated results

### 2.1 Original S4.4 results (preserved, unchanged)

The originals are snapshotted read-only and sha-pinned in `packages/scene-engine/src/layout/alternatives/adjudication/s44-original/` (`dc950f5d9`, `SHA256SUMS`). They are unchanged:
- held-out A′: 21/22 eligible, 2 reorders (1 improved, 1 regressed), 18 ties;
- personalization changed the pick in 1/20 cases;
- Phase C unsafe gate **failed**: 46 headline unsafe-verified (34 amended), 8/43 presented ineligible;
- absolute mode: the baseline fails circulation in 73/88 fixtures; 30 baseline-retained cases became no-satisfactory.

### 2.2 Adjudicated results (reported separately; S4.4 verdicts not rewritten)

Source: `packages/scene-engine/src/layout/alternatives/adjudication/adjudication-results.json`.

| Family | Adjudicated |
|---|---|
| (i) the 46 S4.4 "unsafe" (47 disputes) | engine-correct 46 (circulation 29, carried 12, regions 5); contradictory 1. **None is demonstrably unsafe.** |
| (ii) 30 baseline failures | oracle-correct 17, both-wrong 9, uncertain 2, engine-correct 1, both-correct 1. By hard route: 2 hard fail, 2 hard uncertain, 3 advisory only, 1 advisory uncertain, 22 no route failing at all. |
| (iii) 60 of 705 circulation disputes (sampled) | oracle-correct 56; uncertain 3 (exact 0.800 m at w = 0.8); engine-correct 1 (0.675 m pinch at w = 0.7) |
| (iv) protectedRegions, 30 | oracle-correct 30. S4.4 counted a flat rug as an intrusion. |
| (iv) functionalFloor, 32 | advisory only (no hard ground truth) |
| (iv) protectedPoses, 4 | uncertain (0.5 mm) |
| Synthetic | 35/35 witnesses agree with the protocol's expected answers |

Reading: the S4.4 engine was **not unsafe** on the 46. It was over-strict on circulation, because a single-point door sample was treated as absolute, and on flat rugs. The 30 baseline failures are mostly advisory or "no route fails" cases that S4.4 treated as hard.

### 2.3 s4.5 policy vs the frozen adjudication

Test: `packages/scene-engine/src/layout/alternatives/adjudication-eval/s45-policy-eval.test.ts`. It is opt-in via `RENODA_S4_5_POLICY_EVAL=1`, takes about 2.6 min, and was written by an independent evaluator.
- The artifact is `/tmp/renoda-s4-5/artifact/s45-policy-eval.json`; a copy is in `docs/tasks/s45-evidence/`.
- Definition: UNSAFE-ACCEPT means s4.5 verifies a case while any hard witness says fail, uncertain or contradictory.

| Category (198 cases) | Count |
|---|---|
| agree-accept | 88 |
| correct-reject/fail | 3 |
| correct-reject/uncertain | 9 |
| correct-reject/contradictory | 1 |
| advisory-only/rejected (functionalFloor, no hard truth) | 30 |
| OVER-STRICT/hard | 62 |
| OVER-STRICT/advisory | 5 |
| **UNSAFE-ACCEPT** | **0** (check level: 0; synthetic: 0; uncertain-truth cases verified: 0 of 9) |

Per family:
- (i) the 46: 45 accepted, 1 contradictory rejected.
- (ii) baselines: 25 accepted, 4 correct rejects, 1 over-strict.
- (iii) circulation: 11 accepted, 4 correct rejects, 45 over-strict.
- (iv) regions: 8 accepted, 22 over-strict.
- (iv) poses: 4 correct rejects.
- Synthetic: 35/35 agree at check level.

**Exact unresolved counts.**
- The 62 OVER-STRICT/hard split by failed or uncertain checks (counted from the artifact rows): 58 have only `{scope, protectedPoses}`, 3 have only `requiredCirculation`, and 1 has `{scope, protectedPoses, requiredCirculation}`.
- **The 58 are not policy disagreements.** They are rejected on `scope` plus `protectedPoses`, checks the adjudication did not cover, and the frozen oracle also marks them false. They are listed as over-strict only because the adjudication had no verdict for those checks.
- **Real residual hard disagreements: 4 (the 3 plus the 1 above), all fail-closed (rejected, never applicable).**
  - `u-shaped-open-plan/default#free|c:160072d3` and `u-shaped-open-plan/default#free|c:8681fe67`: `requiredCirculation` fail (door-mouth route to chair-2 and chair-4 at w = 0.6; diagnostic pinch gap 0.375 m wall:7 to obstacle:6), while the witness says pass. The cause is the stricter door-mouth basis versus the witness's own route basis.
  - `u-shaped-open-plan/default#scoped|c:c2e84de9`: the same route, plus scope and protectedPoses. It would be rejected on those even without the route.
  - `l-shaped-bedroom-study/desk-window#single|c:de4f75a4` (baseline): `requiredCirculation` is uncertain because the measured band [0.7989, 0.7997] m sits inside ±ε of the required 0.8 m. The reason is reported as `budget`; `resolution` would be the accurate label (a known labelling limitation, §12). The witness says pass.
- **Advisory over-strict: 5.** Hard status is pass and only advisory no-regression fails.
- Of the 30 baselines: 25 are hard pass and verified; 5 are not (2 fail, 3 uncertain). The witness truth is 26 pass, 2 fail and 2 uncertain. No baseline with a bad witness was accepted.

**Determinism.** Two consecutive runs on the final code gave an identical id→category map: 198/198 ids, 0 differences. Logs: `/tmp/renoda-s4-5/eval-run5-determinism.log`; first run copied to `/tmp/renoda-s4-5/artifact/s45-policy-eval.runA.json`.

**Gate decision.** No hard disagreement can produce an applicable card, because every remaining one is fail-closed and UNSAFE-ACCEPT is 0. The dev-only apply gate was therefore opened (`91a7a0362`). The route stays behind `AI_DESIGN_ALTERNATIVES_DEV`.

## 3. Proposal architecture (Phase B)

- **Schema** (dev-only, additive): model `AiLayoutProposal`, migration `apps/api/prisma/migrations/20261201120000_ai_layout_proposal_dev/`, applied only to local `keyif_ai_rules` through `apps/api/prisma/scripts/s45-migrate-local.mjs`. That script accepts only a local host, port 5432, database `keyif_ai_rules` and the `schema=public` query key.
  - Fields: owner (FK), designId, baseVersion, baselineSceneDigest, verbatim baselineScene, constraintsJson and constraintsDigest, preset, profileRef, knowledgeJson (knowledge versions), candidatesJson (exact scenes, per-scene digests and list digest), referenceJson, status (open/accepted/rejected/undone/superseded), acceptedCandidateId, acceptedVersion, acceptedSceneDigest, undoneVersion and timestamps.
  - The client receives a compact server reference (proposalId plus candidateId). The full room is never truncated into an action plan.
- **API** (`apps/api/src/ai/layout-alternatives/`):
  - `POST/GET /designs/:id/ai/layout-alternatives[/:proposalId]`, `…/approve {candidateId}`, `…/reject`, `…/undo`.
  - The DTO is strict. The client supplies only ids; the policy (`'s4.5'`), constraints (from the server preset) and profile are server-owned.
- **Generation**:
  - runs in a dedicated solver pool `LAYOUT_ALTERNATIVES_RUNNER` (1 worker, queue 2); the generator is shared, so no new engine;
  - V2 ranking, zoning, Design Knowledge and fixture profiles are reused;
  - inline mode is refused with 503 `ALT_POOL_REQUIRED`;
  - an advisory lock on create, retention of 5 rows, a 2 MB cap, and a zero-alternatives result persists nothing (`proposalId: null`).
- **Approve**:
  1. Load the exact stored candidate.
  2. Check owner, design, base version and baseline digest.
  3. Check the list digest and the scene digest.
  4. Recompute constraints from `LAYOUT_PRESETS[row.preset]` using current data.
  5. Rebuild the trusted context and re-verify in the pool under s4.5.
  6. Require `verified`, `hardStatus === 'pass'`, an equal scene hash and an equal verification hash.
  7. Save atomically through the existing versioned save (`prepareSave` and `commitPrepared`, CAS on version).
  8. Record `acceptedSceneDigest` and version, plus an `InteractionEvent AI_ACCEPT` with the same digest.
  - Undo restores the verbatim stored baseline once, with CAS, and refuses if the design moved on (`ALT_UNDO_STALE`).
  - Manual editing is unchanged.
- **Allowance**: proposals are deliberately not stored as `AiProposalReceipt`, because that table counts against the AI allowance (`entitlements.service.ts:470`).
- **Error codes**: `ALT_APPLY_BLOCKED`, `ALT_NOT_OPEN`, `ALT_STALE`, `ALT_UNDO_STALE`, `ALT_UNDO_BLOCKED`, `ALT_NOT_ACCEPTED`, `ALT_TAMPERED`, `ALT_UNSAFE`, `ALT_GENERATION_FAILED`, `ALT_NOTHING_TO_ARRANGE`, `ALT_POOL_REQUIRED`, `ALT_TOO_LARGE`.
- **Response projection** (`policyViewOf`):
  - every candidate and the reference carry `hard`, `advisory`, `contradictions` and `routes`;
  - routes are sorted failing first, then uncertain, then clear, before the 48 cap, with untruncated `routesTotal`, `routesFailing` and `routesUncertain`;
  - advisory lists are capped at 32 with a truncation flag; hard id lists are capped at 16 while the counts stay untruncated;
  - `applicable` requires `verified` and hard pass, and a missing hard block reads as `uncertain`.

## 4. Security and approval evidence

- **Reviews**: two independent API reviews (Phase B: 5 MEDIUM, all fixed; s4.5 wiring: no HIGH, 2 MEDIUM and 5 LOW, all fixed) and three engine-policy reviews (1 HIGH fixed, the rest fixed).
- **Fixed findings**:
  - a migration-guard `?host=` bypass;
  - undo using a snapped baseline;
  - approve trusting stored constraints;
  - verification on the event loop;
  - a zero-alternatives result superseding an open proposal;
  - route truncation hiding failures;
  - blocked cards showing an improvement label.
- **Specs** (`apps/api/src/ai/layout-alternatives/*.spec.ts`, 38 tests) cover:
  - an s4.4-hashed candidate is rejected;
  - hard fail, uncertain and contradictory results are rejected on approve;
  - re-verification uses s4.5;
  - the hard-pass-only applicable rule;
  - payload bounds;
  - cross-user and wrong-design access;
  - the gate constant.
- **End to end** (§6, step 11b): a stored candidate was replaced by a hard-failing scene (sofa in the door, or pushed through the wall) with every digest recomputed consistently. Approve returned **422 `ALT_UNSAFE`** with `hardStatus: "fail"` and `failedChecks: [physicalSafety, requiredCirculation, advisory]`, and no `mismatch` field. So only the s4.5 re-verification refused it, and nothing was written. The tamper script diff is `docs/tasks/s45-evidence/s45-tamper.diff` (`git show 9ee3c18c5 -- apps/web/e2e/support/s45-tamper.mjs`). The local-DB guard is unchanged.
- **Flag**: `AI_DESIGN_ALTERNATIVES_DEV` uses `strictModeFlag`, default `off`. The env `superRefine` rejects `on` in production (`apps/api/src/config/env.schema.spec.ts`). When the flag is off the routes return 404 (guard). The web panel requires `import.meta.env.DEV && VITE_DESIGN_ALTERNATIVES_DEV === 'on'`.

## 5. Dev-only alternative experience (Phase C)

- **UI** (`apps/web/src/editor/alternatives/`, mounted in `AiPanel.tsx`). It is one grouped panel, built from existing components, with:
  - the reference card, labelled "current", read-only, with its hard status and "N pre-existing shortcomings";
  - up to 3 verified alternatives with an exact preview (`aiPreview`, never saved);
  - per card: resolved improvements, trade-offs (introduced or worsened, never called "better"), unchanged pre-existing shortcomings (never "satisfied"), unmeasured items, and the missing catalogue-appearance evidence;
  - explicit Approve, Reject and Undo.
- **Blocked states**:
  - hard fail, uncertain or contradictory, or advisory fail, shows "Diagnostic only" with no approve button, and the store refuses as well;
  - the list is never padded to 3;
  - raw reason codes are mapped to EN and TR strings.
- **Tests**: `DesignAlternativesPanel.test.tsx` (27 tests).
- **Entry point**: deterministic and local, with no paid provider. Presets are `free`, `protect-seating` and `scope-living`, with validated local fixture profiles `fixture-symmetric` and `fixture-asymmetric`. There is no production profile DB migration.
- **Honesty of output**: in the timing rooms most presented alternatives are `no_measured_gain`. Only one `objective_improvement` appeared, in `t-shaped-living`. The UI says so; it does not invent improvement.

## 6. Local end-to-end verification (Phase E)

Run: `S45_OUT_DIR=/tmp/renoda-s4-5/browser-open S45_REQUIRE_GATE=open ANTHROPIC_API_KEY= bash apps/web/e2e/support/s45-run.sh`.
- The stack is isolated: API 3045, web 5215, `keyif_ai_rules`, `AI_SOLVER_WORKERS=1`.
- The spec is `apps/web/e2e/s45-alternatives.spec.ts` (commit `9ee3c18c5`).
- Result: 1 passed (2.3 min); **47/47 checks true; `masked: []`**, enforced by a final check.
- Evidence is in `/tmp/renoda-s4-5/browser-open/` (`result.json`, `step*.json`/`.png`, `post-timing.json`). The log is `/tmp/renoda-s4-5/wd-run-open.log`.

| Step | Result | Evidence |
|---|---|---|
| 1 Generate | 3 real alternatives | `step01-generate.*` |
| 2 Each candidate verified | All applicable have hard pass and are verified; at most 3; reference separate and `applicable:false` | `step02-verified.*` |
| 3 Preview without modifying | Version, GET and DB unchanged; editor not dirty; no autosave | `step03`–`step05-preview-*` |
| 4 Approve one | Version 2; Approve enabled only for applicable options | `step06-approved.*` |
| 5 Exact equality after reload | Candidate == editor store == GET == DB (canonical sha256), also in a fresh second page | `step06-approved.json`, `step-reload-page2.png` |
| 6 Receipt | Receipt sceneDigest == sha256(DB scene), version 2; the `AI_ACCEPT` row records the same digest, version and candidate | `step06-approved.json` |
| 7 One undo | UI Undo restores the original by digest in response, store, GET and DB; version 3; row `undone` | `step07-undone.*` |
| 8 Reject | Row `rejected`; nothing saved | `step08-reject.*` |
| 9 Stale and tampered | `ALT_STALE` 409; `ALT_TAMPERED` 422; no write | `step09-stale.*`, `step10-tampered.*` |
| 10 Cross-user and wrong design | Other-user approve, create and read give 404; wrong-design approve gives 404 | `step11-isolation.*` |
| 11 Unsafe | (a) broken digest gives 422 `ALT_TAMPERED`; (b) consistent-digest hard-failing scene (door and wall variants) gives 422 `ALT_UNSAFE` | `step12-unsafe-a-broken-digest.*`, `step13-unsafe-b-door.*`, `step14-unsafe-b-wall.*` |
| 12 No-satisfactory | Dense room with protect-seating gives 422 `ALT_NOTHING_TO_ARRANGE`; `free` gives the no-satisfactory UI with `proposalId: null`; 0 proposal rows | `step15-none-nothing-to-arrange.*`, `step16-none-free.*` |
| 13 Advisory disclosure | Reference count, hard status and bullets shown; each card lists unchanged shortcomings (never "satisfied") and the catalogue-tag evidence gap | `step17-shortcomings.*` |

(The step numbers in the evidence filenames differ from the Phase E numbers; the mapping is the table above.)

Earlier gate-blocked run (kept): `/tmp/renoda-s4-5/browser/`, 38/38 with the then-blocked steps masked.

Known local limitation: 3D models render as placeholder boxes locally because of asset CORS on `assets.renoda.app`. The equality checks are on scene data, not on pixels.

## 7. Visual evaluation (Phase D): prepared, not completed

- **Pre-registration**: `docs/tasks/s45-visual-eval/preregistration.md` (sha `d901b57f…`). It was written and committed (`2a90dec9c`) before any scene was rendered or any pair list existed.
- **Pairs and materials**:
  - pair list `pairs.json` (`49f92d9c…`), seed 4545, deterministic hash ranks;
  - 30 distinct pairs plus 2 mirrored repeats;
  - strata: a1 selector vs V2 (2), a2 selector vs tie-band (4), b current vs alternative (9), c personalization changed (2), d personalization unchanged (3), e asymmetric vs symmetric (3), f functional vs aesthetic trade-off (1; shortfall per the rule), g disputed circulation (4), h no-satisfactory (2);
  - `rating-form.json` (`6bb07d8e…`): functional, circulation, composition, preference fit, overall, plus equal/neither;
  - `instructions.md` (EN and TR); `selection-log.json`; `scene-shas.json` (`8fcb45be…`).
- **Blinding**:
  - sides are randomized;
  - labels are hidden;
  - the answer key `answer-key.json` (`3fc78e91…`) is separate and never loaded by the review page;
  - camera, lighting and inventory are identical within each pair.
  - The owner is the only person with key access (recorded decision).
- **Renders**:
  - 124 PNGs in `/tmp/renoda-s4-5/visual-eval/pairs/`;
  - `manifest.json`, `contact-sheet.html`, `review.html`, `render-report.json` (124 renders, 0 errors) in the same folder;
  - renderer: `apps/web/e2e/s45-visual-eval-render.ts` and page `/dev/visual-eval` (`59db03ca6`), headless Chrome with SwiftShader;
  - items are category-coloured boxes, because catalogue appearance evidence is 0/267;
  - the perspective camera sometimes crops nearby boxes; the pre-registered camera rule was kept, not tuned.
- **Status: PREPARED, NOT COMPLETED.**
  - No ratings exist and none were simulated.
  - No rater was recruited.
  - Nothing was tuned against the study.
  - Rater instructions: `docs/tasks/s45-visual-eval/instructions.md`. Open `review.html`, rate each pair on the form, and keep the answer key closed until all ratings are saved.
- **Regenerating the materials** (`/tmp` is volatile). Each step runs the reproduction gate and stops if a pinned sha differs.
  1. From `packages/scene-engine`: `node <tsx cli> ../../docs/tasks/s45-visual-eval/tools/export-scenes.mts`. Expected log: `{"gate":"passed","pairs":32,"exported":32}`.
  2. From `apps/web`: `WEB_DEV_PORT=5216 pnpm exec vite --port 5216 --strictPort &`, then `node <tsx cli> e2e/s45-visual-eval-render.ts`. Expected log: `{"renders":124,"distinctErrors":0}`.
  3. `node docs/tasks/s45-visual-eval/tools/build-review.mjs` writes `contact-sheet.html` and `review.html`.
  - Check the scene shas against `docs/tasks/s45-visual-eval/scene-shas.json`.

## 8. Catalogue appearance

- 0/267 catalogue products have appearance evidence (material and colour tags). This stays visible in the UI as a disclosed evidence gap and in the visual study (boxes).
- Nothing was fabricated, bulk-enriched, image-called or written to production.
- The enrichment plan is retained: `packages/scene-engine/src/layout/alternatives/adjudication/s44-original/enrichment-plan.md`.

## 9. End-to-end performance

**Full create POST** (browser run, `/tmp/renoda-s4-5/browser-open/post-timing.json`). This is generation, s4.5 verification of every candidate and the reference, persistence and response:

| Measure | Value |
|---|---|
| API create (7 calls) | 6358–6647 ms |
| UI create, including the panel (3) | 8514–9140 ms |
| No-satisfactory (`free`, dense room) | 330 ms |
| `protect-seating`, nothing to arrange | 604 ms |

**Pipeline breakdown** (bench, `apps/api/scripts/layout-alternatives-bench.ts` → `/tmp/renoda-s4-5/artifact/pipeline-timing-s45.json`; the s4.4 baseline is `pipeline-timing.json`):

| Room (items) | Alternatives | Warm total | Generate | Reference verify | Per-alternative verify |
|---|---|---|---|---|---|
| trapezoid-bedroom (5) | 3 | 7.54 s | 6.71 s | 90 ms | about 50 ms |
| t-shaped-living (7) | 3 | 7.23 s (s4.4: 6.11 s) | 2.97 s | 193 ms | about 111–122 ms |
| open-living-dining-work (12) | 2 | 5.77 s (s4.4: 4.29 s) | 4.02 s | 276 ms | about 172–184 ms |

**s4.5 verification alone** (198 eval cases): median 84 ms, p95 189 ms, max 458 ms. The reference verification has a median of 107 ms and p95 of 323 ms.
- Before the performance fix, the max was 21 s, and a 20×20 m room with a slit at exactly w took 12.97 s.
- After the fix that slit case takes 0.57 s, uncertain. The bound comes from a global refine budget of 6000 with fair-share, plus a ring-distance cache.

**Bounds**:
- generation is bounded (pool cap, shortlist, deadline);
- at most 3 alternatives, each verified individually;
- the reference is verified once;
- the dedicated pool has 1 worker and a queue of 2;
- nothing expensive runs on pointer or render paths (the preview swaps a precomputed scene).

**Remaining on the event loop (production blocker)**: `evaluate`, `assertProductRules`, `prepareSave` and `commitPrepared` in the approve/undo path. They are small per call but not isolated.

S4.4's 2 ms figure was a single-verification measurement; it is not end-to-end evidence and is superseded by the figures above.

## 10. Artifact paths

| Artifact | Path |
|---|---|
| Original S4.4 evidence (read-only, sha-pinned) | `packages/scene-engine/src/layout/alternatives/adjudication/s44-original/` |
| Frozen adjudication protocol, witnesses, fixtures, results | `packages/scene-engine/src/layout/alternatives/adjudication/{protocol.md,witnesses.ts,fixtures.json,adjudication-results.json}` |
| s4.5 policy evaluation test | `packages/scene-engine/src/layout/alternatives/adjudication-eval/s45-policy-eval.test.ts` |
| s4.5 evaluation artifact and logs | `/tmp/renoda-s4-5/artifact/s45-policy-eval.json`, `…/s45-policy-eval.runA.json`, `/tmp/renoda-s4-5/eval-run{1..5}*.log`, `/tmp/renoda-s4-5/wb-policy-eval.log` |
| Pipeline timings | `/tmp/renoda-s4-5/artifact/pipeline-timing.json` (s4.4), `/tmp/renoda-s4-5/artifact/pipeline-timing-s45.json` |
| Browser evidence (open gate) | `/tmp/renoda-s4-5/browser-open/` (result.json, step*.json/png, post-timing.json); log `/tmp/renoda-s4-5/wd-run-open.log` |
| Browser evidence (blocked, earlier) | `/tmp/renoda-s4-5/browser/` |
| Visual study materials | `docs/tasks/s45-visual-eval/` (preregistration, pairs, rating form, answer key, instructions, selection log, scene shas, tools) |
| Visual renders and review | `/tmp/renoda-s4-5/visual-eval/{pairs/,contact-sheet.html,review.html,manifest.json,render-report.json}` |
| Regression logs | `/tmp/renoda-s4-5/regression/*.log`, `/tmp/renoda-s4-5/regression/summary.md` |
| Durable copies of the small JSON evidence | `docs/tasks/s45-evidence/` |
| Worker logs | `/tmp/renoda-s4-5/{adj,wb,wc,wc2,wd}-*.log` |

The `/tmp` paths are volatile across reboots. The JSON evidence is copied into `docs/tasks/s45-evidence/`; the PNGs remain only under `/tmp`.

## 11. Tests and type checks

Focused regressions were run serially at HEAD `9ee3c18c5` with `ANTHROPIC_API_KEY` blank.
- Logs: `/tmp/renoda-s4-5/regression/*.log`.
- Summary: `/tmp/renoda-s4-5/regression/summary.md`, copied to `docs/tasks/s45-evidence/regression-summary.md`.

| Suite | Result |
|---|---|
| scene-engine `tsc --noEmit` | clean |
| scene-engine `src/layout/alternatives` (policy, alternatives, pipeline, adjudication freeze, witnesses, adjudication, s44-original sha) | 144/144 |
| s4.4 regression: evaluation-v2 `alternatives-eval` | 1/1 (416 s) |
| s4.4 regression: `v2-alternatives` (single fork) | 1/1 (703 s); the pinned assertions hold (the V2-PHASEC console line was not captured in this log; an earlier run on `7b89f722d` printed presented 43, presentedIneligible 8, vs base better 8 / tie 32 / worse 3, unchanged from S4.4) |
| evaluation-v2 pins and freeze (7 files) | 21/21 |
| `visual-v2.test` (includes the verifierKey policy probe) | 38/38 |
| s4.5 policy eval (`RENODA_S4_5_POLICY_EVAL=1`) | 1/1, UNSAFE-ACCEPT 0 |
| apps/api `tsc --noEmit` | clean |
| apps/api vitest (`src/ai/propose`, `src/ai/layout-alternatives`, `src/config`, capture specs) | 1785 passed, 1 failed: the documented `solver-runner` timing flake ("shares the solve queue…"); 7/7 when rerun alone |
| apps/api layout-alternatives specs after the gate opened | 38/38 (plus `src/config`: 155/155 together) |
| placement bench (includes `renoda-bench`) | 1097 passed, 12 expected-fail, 2 failed: the documented `presentation-checklist` pair ("sofa has 1.5 m of room in front", "the sofa moved") |
| apps/web `tsc -b` and `tsconfig.e2e.json` | clean |
| apps/web vitest (`editor/alternatives`, `i18n`, `itemDims.parity`) | 51/51 |
| Browser open-gate run | 47/47, unmasked (§6) |
| `itemDims.guard` | Fails only on the 3 documented pre-existing lines in `apps/api/src/ai/chat/design-tools.ts` (352 vs 349 after the fix) |

`itemDims.guard` detail:
- The regression run first found 2 **new** hits from S4.5, in `DesignAlternativesPanel.tsx`: a product **name** lookup `products[it.productId]?.name` used to label items in diagnostics. It reads no size.
- They were reviewed and added to the guard's reviewed-lines list with that reason, the same treatment as `KitchenTargetList` and `CostSheet` name lookups (S4.5 report commit).
- After that, the guard fails only on the 3 documented pre-existing lines.

The scope rules were kept: no full-suite run and no paid or live test.

## 12. Limitations

- **Over-strictness.**
  - 4 real fail-closed residuals (§2.3) and 5 advisory over-strict cases.
  - Door-mouth routing rejects some layouts that the witness accepts (u-shaped).
  - In the sampled circulation family only 11/60 cases are accepted. Most rejections come from scope and protectedPoses, which are hard by contract.
- **Uncertain labelling.** A band that straddles ±ε is labelled `budget` when it is really `resolution`. The verdict is correct (uncertain); only the label is off.
- **Assumption A1** (every door to every seat and bed) is a default, not a user-declared requirement. Presets do not declare `requiredRoutes`. OPENING passages count as route sources, which is stricter than s4.4.
- **The quality gain is unproven.**
  - S4.4's held-out result (no net improvement) and weak personalization (1/20) stand. S4.5 did not tune against them.
  - Most presented alternatives are `no_measured_gain`.
  - The human study has not been run.
- **Performance.**
  - A create takes 6–9 s, dominated by generation.
  - Save and evaluate steps still run on the event loop.
  - The dedicated pool has 1 worker, so concurrent users queue (queue 2, then 503).
- **The adjudication sample** covers 60 of 705 circulation disputes, not all of them.
- **No appearance evidence** (0/267): composition and preference claims cannot use material or colour.
- **Local rendering** uses placeholder boxes (asset CORS) and SwiftShader.
- **Known failures** (pre-existing, not introduced by S4.5):
  - `itemDims.guard` (3 lines in `apps/api/src/ai/chat/design-tools.ts`);
  - 2 `presentation-checklist` failures;
  - the `solver-runner` timing flake under load.
- **Cache key.** The v2 `verifierKey` now includes `policy` (fixed). Older cached s4.4 verdicts cannot leak into an s4.5 band.

Tracked items, kept open:
1. Legacy movement paths: S4.5 did not change the earlier action-plan movement paths. The materialized proposal is a separate dev route, and S5 must decide which path survives.
2. Server-side interaction history: approve writes `InteractionEvent AI_ACCEPT`. `InteractionType` has no reject or undo values, so those decisions live only in the `AiLayoutProposal.status` field.
3. Solver isolation: the approve-path save and evaluate still run on the event loop.
4. Approval UI consistency: the alternatives panel is a separate grouped block inside `AiPanel`. Its approve, reject and undo controls have not been reconciled with the existing AI proposal card flow.
5. Allowance policy: dev proposals are outside `AiProposalReceipt` accounting, and a decision is needed before any production use.
6. Catalogue enrichment: the plan is retained; 0/267.

## 13. Verdict

**S5 development: CONDITIONAL GO.**
- **Conditions**:
  - keep everything behind the dev flag;
  - run the prepared human study before any claim that alternatives are "better";
  - move the remaining approve-path work off the event loop;
  - decide the allowance policy and requiredRoutes declaration (A1 vs explicit);
  - keep the s4.5 evaluation test (`RENODA_S4_5_POLICY_EVAL=1`) as a gate for any verifier change, requiring UNSAFE-ACCEPT = 0.
- **Basis**:
  - the safety and approval path is demonstrated end to end, with exact persistence, undo, tamper and unsafe refusal;
  - UNSAFE-ACCEPT is 0/198 and deterministic;
  - every disagreement is fail-closed.

**Production readiness: NO-GO.**
- The quality gain is unproven (S4.4 held-out and personalization results, no human ratings).
- Save and evaluate steps still run on the event loop.
- A single-worker pool with 6–9 s creates.
- The allowance policy is undecided.
- No catalogue appearance evidence.
- The flag is rejected in production by design.

## 14. Git checkpoint and working tree

- Branch: `feat/ai-design-rules`. Not pushed, no PR.
- S4.5 commits, oldest first: `dc950f5d9` (S4.4 originals snapshot), `1760529de` (proposal API), `e89d1b5d2` (frozen adjudication), `8a3eab254` (web panel), `2a90dec9c` (visual pre-registration), `59db03ca6` (visual renderer), `47a57b436` (policy s4.5), `22fef7ffc` (web fixes), `7b89f722d` (policy review fixes and evaluation), `23d0e9e16` (policy follow-ups), `11539fae1` (API and web on s4.5), `91a7a0362` (dev apply gate opened), `9ee3c18c5` (open-gate e2e), `c6566d6e3` (report, evidence, guard).
- The report and evidence were added in `c6566d6e3`. Later commits on this branch only edit this report's text: the checkpoint section and the evidence-path and count corrections. `git log --oneline c6566d6e3..HEAD -- RENODA_S4_5_REPORT.md` lists them, and the branch head is the S4.5 checkpoint.
- Working tree after the checkpoint: clean except the owner's untracked `RENODA_S2_2_VERIFICATION_REPORT.md` and `apps/mobile/modules/capabilities/android/.gradle/`. Both are deliberately never committed.
- The scene-engine `dist` was rebuilt locally after `23d0e9e16`, so the API solver worker uses the final policy. It is a build output and is not tracked.
- The local DB `keyif_ai_rules` holds the dev migration and the disposable e2e fixtures. No other database was written.
