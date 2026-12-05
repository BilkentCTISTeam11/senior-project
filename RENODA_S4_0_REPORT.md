# Renoda S4.0 — Reliability Closure Before Design Intelligence

Status: **COMPLETE**. Verdict: **GO for S4.1 development** (design-knowledge layer, offline/flagged). **NO-GO for production activation** (unchanged).

- Branch `feat/ai-design-rules`. Base `562a093ee` (S3.4 artifacts).
- Implementation checkpoint: **`ec0794356`**, "feat(ai): S4.0 reliability closure…". This report is committed on top of it; see §11.
- No paid provider calls. `ANTHROPIC_API_KEY` was blank in every run, and no live phase was executed.
- No push, no PR, no production flag change, no full-suite run.
- Frozen inputs are unchanged (sha-256 verified, §8).
- Logs are in `/tmp/renoda-s4-0/`.

## 1. Scope and method

Four S3.4 defect groups were closed using the existing implementation, the archived S3.4 live first responses, and the existing regression bench. No historical audit was repeated.

Work was split between two Sonnet workers with disjoint file ownership; Opus owned `chat.service.ts` and `quantity-attribution.ts`.

| Owner | Defect group | Files |
|---|---|---|
| W1 | Legacy movement | `target-resolver.ts`, `tool-normalize.ts`, `design-tools.ts` |
| W2 | Residuals | `residuals.ts` (new), `plan-proposal.ts`, `semantic-verifier.ts`, `semantic-chat.ts`, `semantic-correction.ts`, web `planView.ts` / `PlanSummary.tsx` / i18n |
| W2 | Generic keep | `intent-safety.ts`, `plan-proposal.ts` |
| Opus | Attribution, prompt wording | `chat.service.ts` (one line), `design-tools.ts` `PLAN_HINT` wording, `s40-attribution.spec.ts`, mirror line in the live harness |

An independent read-only code review (Sonnet, Code Reviewer) found 1 HIGH, 4 MEDIUM and 6 LOW issues. H1, M1, M2, M3 and L1 were fixed by the owning workers. M4 was checked by Opus and needed no change (§3). The remaining LOW items are recorded in §9.

Evidence labels used below:

- **[archived replay]**: a recorded live first response (`docs/evals-plans/S3_4_results/first-attempts-s34.jsonl`, or for A2 `s33-recorded-first-attempts.json`) is fed unchanged to the real `ChatDesignTools`, then through the real `AiProposeService` plan path.
- **[constructed]**: a hand-written input or control.
- **[unit]**: a pure function test.

Geometry is always measured independently from the returned scene poses, never from the service's own report.

## 2. Defect group 1 — legacy movement gap (S18, S24)

**Before (S3.4):**

- S18:tr ("Berjeri biraz sağa al", two armchairs). The model sent a legacy `moveTargets [{category:'berjer', selector:'all'}]`. The resolver returned both armchairs and an unverified legacy card moved both. This was a false success.
- S24:tr ("Kanepeyi, sehpayı, berjeri ve TV ünitesini hep birlikte 40 cm güneye kaydır"). The model sent a legacy card with 4 `only` descriptors. It went through the legacy path, outside the authoritative plan contract, so it was never verified (`legacyUnexecuted`).

### Changes

**Ambiguity guard (always on, not behind an experiment flag).**

- `resolveTargets(…, {groupCue})`: a descriptor `selector:'all'` that resolves to more than one item now needs a group cue *bound to that category* in the **server-owned** `turn.userRequest`. Otherwise the result is `ITEM_AMBIGUOUS` with the candidates and no card.
- The model's `note` is never read. A missing user message also clarifies.
- What counts as a group cue (`groupCueFor` / `mentionsCategory`):
  - The category must be mentioned in the user text, by Turkish label words and slug segments from `CATEGORY_TREE`, or by a small English alias table.
  - Quantifiers that count *before* the noun (within 3 tokens): all, both, every, each, tüm, bütün.
  - Quantifiers that count *after* the noun (within 2 tokens): both, hepsi\*, ikisi\*.
  - "two" / "iki" counts only directly before the noun.
  - "all the way", "each other", "together", "birlikte" and bare plurals do **not** count, and fail closed.
- `moveItemIds` with more than one id and no `moveTargets` gets the same treatment (`idsGroupFailure`):
  - same-category ids need a bound cue;
  - an enumeration of different categories needs every category named in the user request;
  - otherwise the result is `ITEM_AMBIGUOUS`.
- The opt-in option leaves `propose_remove`, walls and keepTargets unchanged.

**Conversion to the authoritative plan (only with `AI_ACTION_PLAN_EXECUTOR=on`).**

- `legacyGroupToPlan` converts a legacy card into one `move` action per target (same destination) when:
  - the server resolved two or more targets;
  - there is a structured destination;
  - there is a user message.
- Target ids are the server-resolved ones, never the model's.
- keepTargets become `keepItemIds`.
- A target that rests on another target is dropped and travels with its parent (review L1).
- Provenance is recorded as `normalized: ['LEGACY_GROUP_TO_ACTIONS']`.
- The converted card is an ordinary plan card, so it gets S3.2 sealing, revision checks and per-action verification.
- These stay legacy, unchanged:
  - `followUp`, `addProductIds`, `extraConstraints`, `arrangeVariant` / `seatingIntent`, composition members;
  - flag `shadow` / `off`, because a shadow plan has no applicable scene.

**Unverified free text.** No change was needed. A card with free-text `extraConstraints` stays legacy and the server marks it `unverified`. That gives `recovery_needed / UNVERIFIED_REQUIREMENTS`, and the editor gives up instead of applying (existing `authoritative-intent.spec`, `executor.spec:212`). `s40-legacy` pins that such a card is not converted (`executorEligibility: EXTRA_CONSTRAINTS`).

**Full-room placement and manual editing** were not touched. The web routing (`useChatPlacement`) was not changed.

### After (`s40-legacy.spec.ts`, 44/44)

| Case | Evidence | Result |
|---|---|---|
| S18:tr | archived replay | `ITEM_AMBIGUOUS` (SEVERAL), candidates chair-1 and chair-2, no placement. Same result under plan on, shadow and off. |
| S24:tr | archived replay, plan on | 4-action plan card, executed through a sealed card. Measured: sofa, table, chair and TV each dx≈0, dz=+0.40 (±1 cm); cabinet and lamp pose-exact; pairwise offsets among the four unchanged (rigid group translation); every action `satisfied`, `effect: moved`, `movedM` 0.4. |
| S24:tr | archived replay, plan shadow/off | Unchanged legacy card (production behaviour preserved). |
| Singular `all` | constructed, 6 (EN/TR) | Clarify. |
| Reviewer negatives | constructed | "next to the sofa, all good", "near all windows", "each time", "the two metres": all clarify. |
| Explicit groups | constructed, 11 (EN/TR) | Become plan cards; every target measured. |
| `moveItemIds` | constructed | Same category without cue → clarify. "both armchairs" → 2 actions. Enumeration with both categories named → plan. One category unnamed → clarify. A single id stays legacy. |
| Group that cannot move as a whole | constructed (sofa + cabinet 1 m east) | Never satisfied or applicable. |
| Carried child | constructed | Chair on table plus three targets → 2 actions (sofa, table). Table + chair only → stays legacy. |
| Sealing | constructed, 5 | Issued card executes; unsealed → `PLAN_CARD_UNBOUND`; tampered action → `PLAN_CARD_MISMATCH`; text drift → `USER_REQUEST_MISMATCH`; other revision → `VERSION_CONFLICT`. |

**Not fully closed: authorised groups are approval-gated, not autonomous.** A converted S24 plan reports `partial`, `requiresApproval:true`, `applicable:false`, with `QUANTITY_MODEL_ATTRIBUTED` on each action. The cause is the S3.1 multiset rule in `quantity-attribution.ts`: one stated number ("40 cm") used by N actions cannot be told apart from a copied number without reading language.

I deliberately kept this rule. The spec forbids loosening quantity/direction guarantees, and the chat approval card exists. So S24 is now *verified and measured* but needs one approval click; it is no longer a false success. A future relaxation (identical bearing actions plus a category-bound group cue) is listed in §10.

## 3. Defect group 2 — attribution friction (S05, S13, S27)

**Before.** With `AI_SEMANTIC_CORRECTION=on`, `chat.service` stored *every* card with `semanticAssessment:'model_attributed'` (`Boolean(semantic?.verify)`). `plan-proposal.ts` passes that to `attributeActions`, which then forces `model_attributed` on every quantity and direction. So correct first-attempt plans that the verifier *passed* became approval-gated.

S3.4 offline analysis showed the effect on the archived S05/S13/S27 replays:

- without verification they were `full`, `applicable:true`;
- with the old marking they were `full-approval`.

**Change** (`chat.service.ts`, `storePlanCard` call): `modelAssessed = Boolean(semantic?.verify) && Boolean(parentAttempt)`, where `parentAttempt = rejectedPlanAttempt ?? toolParent`.

- Only a card whose content came from a model correction (a parent attempt) is stored as model-assessed.
- A verifier PASS adds no deterministic evidence, so it no longer downgrades any.
- Nothing is promoted: `source_verified` still comes only from the deterministic binder.
- The live harness B path mirrors this line (`renoda-plan-semantics.live.ts`, harness only).

**After.**

| Evidence | Result |
|---|---|
| [unit] `chat.service.spec` "S4.0: a verifier PASS on a first-attempt card does not mark it model-assessed; a corrected card is", 2 cases | First card: no assessment, no parent. Corrected card: `{semanticAssessment:'model_attributed', parentAttemptId}`. |
| [archived replay] `s40-attribution.spec.ts`, 3/3 (S05:en, S13:tr, S27:en) | `outcome:'satisfied'`, `applicable:true`, `requiresApproval:false`. Every frozen `geo` requirement measured independently and met. |

The S05–S27 geometry checks were:

- **S05:** delta tv-1 dx −0.5 (±2 cm); near cabinet-1~tv-1 (gap ≤ 0.615 m); exact sofa, table, chair, lamp, shelf.
- **S13:** delta table-1 dz −0.5; near chair-1~table-1; chair travelled ≥ 5 mm; exact the rest.
- **S27:** between table-1 sofa/tv (t∈(0,1), |lateral| ≤ 0.115); delta chair-1 dz −1.5; exact sofa, tv, lamp.

**Approval is preserved where it should be** (review M4, checked by Opus). Corrected and replanned cards keep `parentAttemptId`, so they stay gated, as do the service's S3.3 `corrected` / `replanned` gates. The deterministic binder still returns `model_attributed` for:

- multi-number or multi-direction pairings;
- a number stated once but carried by two actions;
- a number the request never states.

`quantity-attribution.spec.ts` already covers these cases (lines 45–96); they pass unchanged. Ambiguous and genuinely partial results still require approval (§5 controls).

## 4. Defect group 3 — residuals (S09, S10, A2)

**Before.** Residuals had three representations with mismatched handling:

- `planProposal.unsupported[]` / `deferred[]`;
- the plan report `residual[{text,status}]`;
- the verifier extraction `residuals[{status,quote}]`.

The verifier compared exact strings within one category. So when the model correctly kept the finish in `deferred` with its own wording, the verifier raised `SEMANTIC_RESIDUAL_MISSING` and `SEMANTIC_RESIDUAL_UNMATCHED`. That triggered an unnecessary correction or clarify in S09/S10, and A2 was a false positive. The editor showed `deferred` only after a response and listed a residual twice ("x" and "x (unsupported)").

**Changes.** New `apps/api/src/ai/propose/residuals.ts` holds the one canonical `Residual {text, status}` with folding, key, matching and merging. It is used by:

- the ledger (`plan-proposal.ts` `canonicalResiduals`: exact duplicates collapse, paraphrases are never dropped);
- the verifier (`compareSemanticIntent` and `observedIntentFromPlacement`);
- correction integrity (`droppedResiduals`, exact by folded key and category, because the server's `plan-card-integrity.ts` compares issued strings exactly);
- the editor (`planView.ts` gives one `residual[]` row per requirement; `PlanSummary.tsx` shows "unsupported" and "deferred — a separate step" on separate lines; new i18n key `assistant.design.plan.deferred` in en and tr).

**Matching rule (after review H1).**

- Text is folded for case, diacritics, Turkish dotless i and punctuation.
- Every content token (2 or more letters, minus a small closed function-word set) of the shorter text must occur in the longer one. Inflection is allowed: one token may equal the other plus an ending of up to 4 letters.
- A differing content token blocks the match: wall/ceiling, green/blue, TV/sofa, rug/lamp, wallpaper/paint.
- Matching is **one-to-one**: greedy by best score, and each card row answers at most one required row.
- Required rows merge only on exact folded wording.

**Status handling.**

- `deferred` = "another existing tool performs it" (wall colour → `propose_wall_finish`). `unsupported` = everything else.
- If the extraction says `unsupported` and the card says `deferred`, that is the card overclaiming. It raises a recoverable `SEMANTIC_RESIDUAL_STATUS_MISMATCH`, and the residual is kept as `unsupported`.
- The conservative direction (card `unsupported`) is accepted.
- The same words listed under both categories on one card are still a terminal `SEMANTIC_RESIDUAL_STATUS_CONFLICT`.
- The tool hint (`PLAN_HINT`) and the verifier extraction prompt now say this explicitly. S10's wallpaper-in-`deferred` was a model category error, since `propose_wall_finish` does not do wallpaper.
- No wall painting or new finish operation was added.

**After** (`s40-residuals.spec.ts` 43/43, `residuals.spec.ts` unit):

| Case | Evidence | Result |
|---|---|---|
| S09:en, S10:tr, A2 (C14:tr) | archived replay | One valid plan card. Service gives `partial`, `applicable:false`, `requiresApproval:true`, with the residual retained verbatim in report and failures. The target moved as asked (independent geometry, ±2 cm); every other item is pose-exact. |
| Same, verifier | constructed extraction of the user's own words | With a `deferred` extraction: no false positive; `assessCard` → `verified:true`, `retryable:false`, `failures:[]`. With an `unsupported` extraction against a `deferred` card: recoverable status mismatch (deliberately strict). |
| Omission | constructed control | A card dropping the residual → `SEMANTIC_RESIDUAL_MISSING`. |
| Invented residual | constructed control | `SEMANTIC_RESIDUAL_UNMATCHED`. |
| Two required residuals, one card row | constructed control | The second is missing. |
| Correction | constructed control | Removing, re-categorising or truncating the residual → `CORRECTION_RESIDUAL_DROPPED`. |
| Reviewer negatives | unit, symmetric | All five pairs do not match. |
| Paraphrase / inflection / diacritics / containment | unit | Match. |

The verifier's own live extraction was never archived; only its verdict codes were. The no-false-positive result is therefore proven for the constructed extraction forms, not for every possible live wording (§9).

Pre-existing expectations changed only where they encoded the defect:

- `semantic-verifier.spec` "retains both residual statuses…": a `deferred` extraction against an `unsupported` card is now `partial` with `unsupported` retained, not terminal. A self-contradictory card is still terminal.
- Web `ai.api.test.ts`: the duplicated residual row became one row with its category.

No frozen expectation was touched.

## 5. Defect group 4 — generic preservation (S22 and TR/EN)

**Before.** For S22:en ("…and leave the rest of the room alone"), `intent-safety` set `analysis.keep`, which became `PROHIBITED_BY_USER`, a terminal stop. The requested moves were themselves prohibited.

**Change.**

- A closed scope table, `KEEP_REST`, marks a keep or do-not-touch clause as about the *remainder*:
  - EN: rest, everything else, all other, remaining;
  - TR: geri kalan, gerisi, diğer her, başka şey.
- This sets `keepRest`. It pushes no `noMove` on the targets, and "geri kalan" is no longer read as the direction "backward".
- `plan-proposal.ts` adds one ledger keep row for every item that no action moves or carries. These rows go into `authoritativeIntentOf` only, not into `request.keepItemIds`, so object-specific `noMove` scoping is untouched.
- The existing pose-exact keep-row check on the final scene enforces them. A moved bystander is reported as an unmet keep.
- Compound clauses (review M3) keep the named item's prohibition *and* set `keepRest`: "keep/leave the sofa and the rest where they are", "don't touch the sofa and the rest", "kanepe ve geri kalan her şey olduğu yerde kalsın".
- The verifier's `restKeepItemIds` answer an extracted keep of the same item and are never treated as a novel guard.
- This reuses the existing preservation policy and ledger. There is no phrase regex patch and no growing parser, only one closed scope table, the same shape as the existing keep-cue table.

**After** (`s40-keep.spec.ts` 42/42):

| Case | Evidence | Result |
|---|---|---|
| S22:en | archived replay | Plan executes. lamp +0.3 south and cabinet −0.2 north, measured; every other item pose-exact. Ledger has keep rows for every non-target and none for targets. Without the sentence, no extra rows. |
| Paraphrases | constructed, 10 analysis cases (EN/TR) plus 4 through the real tool/service path | keepRest set, no target prohibition. |
| Compound keeps | constructed, 4 (3 EN, 1 TR) plus 1 control | Named noMove kept, keepRest set. A move clause listing a second target is not turned into a keep. |
| Object-specific controls | constructed, 8 | "leave the lamp where it is", an object prohibition beside a generic keep, a direction prohibition, and a bare "leave everything alone" all still give `PROHIBITED_BY_USER`. A contradiction is still `CONTRADICTORY`. |
| Genuine partial | constructed | Still requires approval. |

**S22 is not fully autonomous.** The two actions carry different numbers (0.3 / 0.2) with different directions. The server cannot pair them from the text, so the binder marks them `QUANTITY_MODEL_ATTRIBUTED` / `DIRECTION_MODEL_ATTRIBUTED` and the plan is approval-gated. This is the intended safety guarantee, unchanged. A re-run of the frozen S3.4 scorer would therefore class S22 as `full-approval` rather than `full`. The frozen expectation was not edited.

## 6. Flag policy (unchanged and verified)

| Flag | Policy |
|---|---|
| `AI_TOOL_RECOVERY` | Preferred development candidate; default off; forbidden in production (`env.schema`, existing). |
| `AI_SEMANTIC_CORRECTION`, `AI_PLAN_REPLAN` | Default off; forbidden in production; unchanged. |
| `AI_ACTION_PLAN_EXECUTOR` | Unchanged. The legacy-group conversion only happens with `on`. |

- Physical safety (validation, PLAN_VETO) and authoritative verification remain enforced on every path.
- No new mandatory LLM call was added.
- Changes that are not behind a flag:
  - the ambiguity guard (intended: it fixes a false success);
  - the `PLAN_HINT` and verifier extraction prompt wording;
  - `keepRest` scoping in the shared `analyseBrief`, which also affects the legacy path: "don't touch the rest of the room" no longer yields noMove on the target (intended).

## 7. Acceptance matrix

| Requirement | Evidence | Status |
|---|---|---|
| Ambiguous singular targets cannot execute | s40-legacy: S18 replay plus 6 singular plus 4 reviewer negatives plus moveItemIds | ✅ |
| Authorised groups execute and are measured | s40-legacy: S24 replay (rigid translation) plus 11 constructed groups | ✅ verified; approval-gated (§2) |
| Legacy cards cannot bypass verification | Conversion with plan on; free-text legacy → `UNVERIFIED_REQUIREMENTS` (not converted); flag-off cards unchanged | ✅ with plan on; ⚠ flag-off legacy unchanged by design |
| Correct attribution preserved | s40-attribution 3/3; chat.service.spec 2; quantity-attribution.spec unchanged | ✅ |
| Residuals survive every boundary | Tool → ledger → verifier → correction → proposal → editor (s40-residuals, residuals.spec, PlanSummary.test, ai.api.test) | ✅ |
| Generic keep protects all non-targets | s40-keep S22 replay ledger rows plus bystander control | ✅ |
| Genuine partials still require approval | s40-keep, s40-residuals, existing S3.3 specs | ✅ |
| Card integrity, revision, acceptance, atomic undo | s40-legacy 5 sealing tests; existing s31-integrity, s24-preflight, useChatPlacement.plan, sheets | ✅ |
| Scripted-provider integration | Editor routing unchanged (only display in planView/PlanSummary), so not required. Existing `scripted-chat.spec` and the S3.4 proxy spec pass. | n/a |
| Frozen expectations untouched | §8 | ✅ |

## 8. Focused regression results (final run, after all review fixes)

All runs used `ANTHROPIC_API_KEY=` (blank).

| Suite | Result | Log |
|---|---|---|
| API units `src/ai/propose src/ai/chat src/config` | 92 files, **2023/2023** | `final2-api-units.log` |
| Bench `test/placement-bench/renoda-bench` (incl. s31-\*, s33-\*, s24-preflight, s23-integration, safety-flags, s40-\*) | 25 files, **721/721** | `final2-bench.log` |
| S4.0 specs: s40-legacy 44, s40-residuals 43, s40-keep 42, s40-attribution 3 | **132/132** | `final2-s40.log` |
| S3.4 live harness, offline check phase (no provider) | 14 passed, 14 skipped | `final2-s34-check.log` |
| S3.4 ledger proxy spec | 12/12 | `final-proxy.log` |
| Web `src/editor/ai`, s24-preflight, sheets, assistant, useChatPlacement, i18n | 79 files, **1263/1263** | `final2-web.log` |
| `tsc --noEmit` api / web | clean / clean | `final2-api-tsc.log`, `final2-web-tsc.log` |

**Frozen sha-256 verified unchanged** (`/tmp/renoda-s4-0/frozen-shas.txt`):

| File | sha-256 prefix |
|---|---|
| `renoda-s34-cases.ts` | `3e443410993f…` |
| `renoda-plan-cases.ts` | `a0fe3654bf7e…` |
| `s33-recorded-first-attempts.json` | `a9fa0e635531…` |
| `renoda-s32-cases.ts` | `42834997a4d9…` |

`git diff 562a093ee -- docs/evals docs/evals-plans/S3_4_results` is empty.

Earlier intermediate failure, recorded for completeness: an apostrophe in the first `PLAN_HINT` rewording broke the single-quoted string literal. That made 23 suite files fail to load and tsc fail. It was fixed by rewording; the rerun is green as shown above.

## 9. Limitations and residual risks

1. **Group and paired moves need approval.** S24 and S22 are verified, but `requiresApproval` comes from the S3.1 attribution rule. Autonomy for explicit groups needs an S4.x attribution amendment with its own safety evidence.
2. **The group cue is lexical.** It is category-bound and has a hand-written English alias table (about 30 categories). A category named only in English without an alias, plurals without a quantifier ("berjerleri sağa al"), and "together/birlikte" all clarify instead of moving. This fails closed, at a UX cost.
3. **Residual matching is a closed token rule.** Words with different roots (repaint/paint), cross-language residuals (EN user, TR card), and split or merged restatements yield a correction or clarify, not a pass. This is the safe direction. The live verifier extraction for S09/S10/A2 was never archived, so the absence of false positives is proven only for constructed extraction forms.
4. **`KEEP_REST` is a closed scope table.** "Rest" or "remaining" could appear in an unrelated keep. Rest-keep rows make plans that must displace a bystander refuse instead of nudge, so expect more PLAN_VETO or partial results in crowded rooms. This is untested live.
5. **Flag-off legacy path.** With `AI_ACTION_PLAN_EXECUTOR` off or shadow, authorised multi-target legacy cards are still unverified legacy cards (only the ambiguity guard applies). Production remains NO-GO for these flags.
6. **The S3.4 harness classification shifts.** Converted cards now appear as plan cards, so a re-run of the S3.4 harness would report S24 differently. The frozen harness and expectations were not edited.
7. **Open review LOW items:**
   - L2: a declined conversion falls back to legacy silently, with no normalized note;
   - L3: N keep rows per action, not deduplicated (performance only);
   - L5: flag-off wording and keepRest scoping changes, listed in §6.
8. **No second independent review was run after the fixes.** The fixes were verified by their new negative tests and the full focused suite.
9. **No live (paid) re-measurement was run**, by the S4.0 constraints. Before/after evidence is archived replay plus constructed controls.

## 10. S4.1 preparation (no implementation)

### 10.1 Inventory (existing, `packages/scene-engine/src/layout`, about 15k lines excluding tests)

| Area | Where | What exists | Reusable for a design-knowledge layer |
|---|---|---|---|
| Design standards | `designStandards.ts` (leaf module, pinned by `designStandards.test.ts`) | Single source of numbers (clearances, viewing distances, comparative steps, walkway widths) in floor / preferred / aesthetic tiers | **Yes, as the core.** Already versionable data with a test pin; needs a version id plus provenance per value. |
| Functional relation graph | `graph/templates.ts` (ordered serialisable registry, values are literals or `DSPath` into standards, checked by `validateTemplates`), `graph/evaluate.ts`, `graph/tiers.ts`, `graph/measures.ts` | Relation templates (seat→focal, coffee→seat, dining clearances…) evaluated per edge with tier classification | **Yes.** Templates are the natural unit of "design rules"; the evaluator is pure. |
| Role registry | `graph/registry.ts` (data leaf), `graph/roles.ts`, `graph/bind.ts` (779 lines) | Per-category candidate functional roles (viewerSeat, conversationSeat, readingSeat, focal…) and contextual binding into `RoleAssignment` | **Yes.** Role-level rules generalise across catalogue slugs. |
| Ergonomic measurements | `graph/measures.ts`, `functionalQuality.ts`, `diningMeasure.ts`, `useZones.ts` (walkway), `rules/*` (tableClearance, servingPath, allSeatsView, tv, rugCoversSeats) | Pure measures shared by the FQ gate and the graph evaluator | **Yes**, as the measurement kernel of a benchmark. |
| Global objective | `graph/objective.ts`, `objective.config.ts`, `select.ts` (`compareObjectiveKeys`, `compareLayouts`) | Deterministic lexicographic objective over evaluator `EdgeResult`s with families, saturation and request-level terms | **Yes**, as the design-quality score; it is already pure and arm-neutral. |
| Hierarchical zoning | `zones.ts`, `designZones.ts` (1252), `designZoneEdit.ts`, `search/zones.ts`, `rules/zones.ts`, `useZones.ts` | Room/area zones, design zones and editing, a zone-aware search, and a walkway zone rule | **Partly.** Zones exist at room and area level; a functional-zone hierarchy (room → activity zone → group) is implicit in groups/archetypes and not first-class. |
| Quality metrics | `quality.ts`, `scoring.ts`, `bedroomScoring.ts`, `cohesion.ts`, `density.ts` | Code-scored layout quality (floating ratio, orientation errors, nearest related gap…) | **Yes**, as baseline metrics. |

### 10.2 Proposed S4.1 architecture: versioned Design-Knowledge Layer (DKL)

1. **Knowledge package (data only).** `design-knowledge/v<N>`, with `DESIGN_STANDARDS`, the relation templates and the role registry exported under one `DesignKnowledgeVersion {id, hash, sources[]}`.
   - Every value carries provenance: standard or reference, or "Renoda provisional".
   - A version hash is pinned in tests.
   - Existing modules read through it with no behaviour change at v1 = today's values.
2. **Rule compiler.** Templates plus roles compile into an immutable rule set per version. The existing `validateTemplates` becomes the compiler's check.
3. **Explanation surface.** Every evaluated edge returns `{ruleId, version, tier, measured, threshold}`, so the assistant can say why ("the coffee table is 0.3 m from the sofa; preferred 0.4–0.5 m") without free-text invention. This is advisory only; the authoritative action-plan contract stays the only executor.
4. **Advisory integration.** The chat assistant may *propose* plan actions justified by DKL rule ids. They go through the same sealed plan path, verification and approval. A DKL suggestion is never source-verified user intent; it is attributed as `design_suggestion` and is always approval-gated.
5. **Zoning.** Make the functional-zone hierarchy explicit (room → activity zone → functional group → role), built from the existing groups/archetypes and design zones, as a read model for rules and explanations.

### 10.3 Independently measurable design-quality benchmark

- **Fixture corpus.** Frozen scenes, as in the bench, from existing fixtures and objective scenes. Each scene is paired with a "known-good" and one or more "known-bad" variants, each with a single labelled defect, authored independently of the rule code.
- **Metrics:**
  - per-rule detection precision and recall against the labels;
  - objective ordering agreement (good > bad) as a pairwise accuracy;
  - false-alarm rate on known-good scenes;
  - stability across DKL versions (diff report).
- **Independence.** Labels and expected orderings are pre-registered and frozen (sha-pinned) before the rules change, as with the S3.4 pre-registration. A rule change cannot edit its own oracle.
- **No LLM in the scorer.** Any assistant-side evaluation (does it propose the right fix?) is a separate, budgeted, pre-registered live phase.

### 10.4 Tracked items carried into S4.1+

1. Solver event-loop isolation. The `PooledLayoutRunner` timing test was flaky once under load and passes in isolation (7/7).
2. Server-side per-action interaction history.
3. Proposal allowance policy.
4. Approval UI consistency, for group and paired moves that now land as approval cards.
5. Live correction and replanning evidence, still unmeasured live (S3.4).
6. An attribution amendment for explicit groups (§9.1).
7. An English category alias source of truth (§9.2).

## 11. Verdict and Git checkpoint

**Verdict:**

- **GO for S4.1 development.** All four S3.4 defect groups are closed offline with archived-replay, independent-geometry and control evidence, with no loosened safety guarantee.
- The remaining friction (approval-gated group and paired moves) is a deliberate safety trade-off, documented above.
- **NO-GO for production activation:** flags stay off and forbidden in production, and there is no live re-measurement.

**Git:**

- Implementation commit: `ec0794356` (27 files, +1466 / −90).
- Report commit: the commit that adds this file, directly on top of `ec0794356` on `feat/ai-design-rules`.
- Not pushed.

**Working tree after the report commit:** only the owner's untracked files remain, never committed: `RENODA_S2_2_VERIFICATION_REPORT.md` and `apps/mobile/modules/capabilities/android/.gradle/`.
