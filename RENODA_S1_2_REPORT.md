# Renoda S1.2: natural movement and intent calibration

**Status (2026-12-04):**
- Uncommitted, on top of the S1.1 working tree; nothing pushed, no production flag changed.
- Evidence: deterministic tests and scripted-model replays only. No paid calls; the live harness is prepared but not run.
- Pre-S1.2 backup: scratch `s1_2/pre-s1_2.patch` and `pre-s1_2-untracked.tgz`.

## 1. Implemented changes

### Vague amounts (owner decision 1)
Owner decision 1 sets preference targets for vague requests.

**Schema** (`packages/scene-engine/src/layout/relations.ts`):
- `closer`, `farther` and `displacement` accept `amount: 'slight' | 'little' | 'default' | 'significant'`.
- `DESIGN_STANDARDS.targeted.comparativeStepM` = { 0.05, 0.10, 0.20, 0.30 }, documented as provisional preference targets, not minimums.
- `reducedBelowShare` = 0.8.

**What a request must achieve.** It is met at 5 mm of progress or more. Explicit numeric `distance` or `displacement` clauses keep their exact semantics and cannot carry `amount`; `distanceM` and `amount` are mutually exclusive.

**Selection** (`graph/objective.ts`, `graph/select.ts`):
- New head field `intentPreferenceQ` = |achieved − preferred| in 1 cm units, level `intent`, rationale `LEVEL_INTENT`.
- It ranks after validity, restrictions, completeness and floor, and before comfort. Safety and floors always dominate.
- `destinationOffsets` now also generates the preferred amount ±2.5 / ±5 cm.

### Directional movement (owner decision 2)
- **Directions:** `displacement.direction` covers left, right, forward and backward (frame `view`), north, south, east and west (frame `world`), and toward/away (frame `reference`). Frame is inferred, and parser checks reject inconsistent combinations.
- **View frame:** uses the new optional request field `viewHeadingRad`, the camera's floor-projected look direction at request time. Convention:
  - forward = (sin θ, cos θ);
  - right = (−cos θ, sin θ), so a viewer facing north (−z) has east (+x) on the right.
- **World frame:** north = −z and east = +x, the same as the room-summary compass.
- **No heading:** a view-frame clause is reported `unsupported`, and the item stays.
- **Web** (`apps/web/src/editor/viewHeading.ts`):
  - the live 3D or walkthrough camera gives `atan2(lookX, lookZ)`; when it looks nearly straight down, the camera's up vector is used instead;
  - the 2D plan is north-up, so θ = π;
  - the heading is omitted when no camera is registered;
  - it is rounded to 1e-3 so the request key stays stable.

### Outcome reporting and partial previews (owner decision 3)
- **Response field:** the API adds an optional `intentOutcome` to the response:

  ```
  { status: satisfied|reduced|partial|unsupported|infeasible|unresolved,
    items[{ itemId, operation, frame?, direction?, requestedM?, preferredM?, achievedM }] }
  ```

  All three distance fields are in metres of progress or movement.
- **Reduced** (request met, but under 80 % of the preferred amount): the move is applied, with warning `LAYOUT_INTENT_REDUCED`. The chat note reads, for example, "Daha fazla güvenli alan yoktu; TV'ye 6 cm yaklaştırıldı (hedef ~20 cm)."
- **Partial:**
  - the progressed scene is returned (`LAYOUT_INTENT_PARTIAL`);
  - the web keeps it as a preview, clears the 15 s auto-apply timer, explains the achieved movement and offers **Approve** (one undo step) or **Reject** (scene unchanged);
  - it is never auto-applied or silently discarded, and other actions stay locked while it waits.
- **Satisfied:** a short note such as "20 cm yaklaştırıldı".
- **Unsupported view command:** a dedicated TR/EN message asks the user to describe the move relative to an item or a wall.

### Comparative fallback hardening
The fallback lives in `apps/api/src/ai/propose/targeted-move.ts` (`intentFallbackOf`; `comparativeMoveOf` is now a wrapper).

**It never applies when:**
- the model gave a destination clause, so an explicit instruction is never overridden;
- the brief contains a number with a unit;
- the brief is negated (TR "yaklaştırma", "daha yakın olmasın"; EN "not closer", "don't move it left").

**What it maps:**
- TR and EN amount words;
- bare directions (e.g. "sola kaydır") to a view-frame displacement;
- "left side / right of …" is not treated as a direction.

**When it replaces a model positional clause** (as in the capture's zone hint), the replacement is recorded, not silent:
- the `FALLBACK_OVERRIDE` relation diagnostic;
- the `intentFallback` trace field;
- the `LAYOUT_INTENT_FALLBACK` warning, which is for traces only and not shown in the UI.

**Orchestrator fix.** A negated brief with a resolved reference used to inherit the implicit "near the reference" requirement, so "yaklaştırma" could still move the item closer. Now:
- `negatedMoveBrief` (targeted-move.ts) sets `PreservationPolicy.targeted.implicitNear = false` (candidate-pool.ts `preservationPolicyOf`);
- the objective then omits the implicit proximity check;
- the item stays, and the result is reported `unsupported`.

## 2. Capture `proposal-193068e6de467e60` (brief "biraz daha yaklaştır", reference: TV unit)

| Run | Outcome | Movement of the table | Gap to TV unit |
|---|---|---|---|
| Original (owner) | NO_ACCEPTABLE_BEST | 0.125 m sideways, 0 toward | 1.939 m (unchanged) |
| S1.1 replay | satisfied | 0.025 m toward (least-displacement tie-break) | 1.914 m |
| **S1.2 replay** | **satisfied** | **0.100 m toward (amount "little"), lateral 0** | **1.839 m** |

All 24 other items keep their exact poses. The model's zone hint was overridden by the brief's comparative and recorded as `LAYOUT_INTENT_FALLBACK`.

## 3. RenodaBench results (49/49, deterministic, scripted model answers)

Geometry is measured independently (`renoda-bench/geometry.ts`). Every case also checks that all non-target items keep their exact poses.

| Group | Cases | Result (independent measurement) |
|---|---|---|
| S1.1 set | 22 | still pass; table "closer" cases now report `reduced` |
| Vague amounts TR/EN, explicit and fallback | 8 | floor lamp progress 0.05 / 0.10 / 0.20 / 0.30 m: satisfied |
| Constrained amount | 1 | 0.067 m of 0.20 possible: `reduced` |
| View frame (left/right/forward/backward, several headings) | 5 | along = target ±0.015, lateral 0: satisfied |
| View frame without a heading | 2 | item kept: `unsupported` |
| World frame north 0.25 m | 1 | satisfied |
| Negated brief TR/EN | 2 | no clause, item moved 0 m: `unsupported` |
| Explicit model distance + "biraz yaklaştır" | 1 | distance kept, not overridden: satisfied |
| Fallback overriding a zone hint | 1 | `LAYOUT_INTENT_FALLBACK` recorded |
| Partial (6.5 m unreachable) | 1 | preview retained, `intentOutcome.status = partial` |

The table "closer" cases are `reduced` because moving the coffee table toward the TV breaks the sofa–table distance floor after 2.5–5 cm. That is correct: the floor rule outranks the preferred amount.

**Focused regression:**

| Suite | Result |
|---|---|
| engine `src/layout/graph/` | 701 passed |
| engine tsc and build | clean |
| api specs (candidate-pool, targeted-move, stages, pipeline-score) | 196 passed |
| W1's other api specs (dto, input-hash, service, pipeline, solver-runner) | pass, 448 across 9 files (W1's run) |
| api tsc | clean |
| bench: renoda-bench + objective-compare + exact-scenario-7 | 227 passed + 10 known expected fails |
| bench: objective-compare alone | 27/27 |
| web suites (ai, assistant, i18n, CameraRig; W2's run) | 585 passed, tsc clean |

The provider-schema snapshot and the relations-prefix hash were updated deliberately, because the clause schema grew.

## 4. Remaining limitations
- **Not checked end to end:** the live model's ability to emit the new clauses (`amount`, `direction`, `frame`) is not measured (see section 5). The server does not send the heading to the model; view-frame directions are resolved on the server.
- **Furniture-relative directions** ("move it to the sofa's left") and multi-item subjects are not supported.
- **Unresolved warning:** `LAYOUT_INTENT_UNRESOLVED` is still emitted alongside the more specific intent warnings. The web shows the specific message first.
- **Heading in the 3D view:** it comes from the camera's look direction. A user who orbits after sending sees the move relative to the request-time view, by design.
- **Paths:** no path or trajectory modelling, unchanged from S1.1.
- **Provisional values:** the preferred amounts and the 80 % "reduced" share need owner rating on real rooms.

## 5. Proposed live evaluation (prepared, NOT run; needs owner approval)
Harness: `apps/api/test/live/renoda-intent-semantics.live.ts` and `renoda-intent-cases.ts`. Offline check mode passes (8 passed, 1 live block skipped); tsc is clean.

**What it scores, separately from layout success:**
- **Classification:** whether `propose_rearrange` is called as a targeted move.
- **Reference resolution:** through the real chat tool and target-resolver, with no database.
- **Operation parameters:** kind, amount, direction, frame, distanceM and referenceId, through the real relations request builders and parser.
- **Per case:** exact match plus a per-field score.

**Plan: 24 requests** (12 topics × TR + EN).
- **8 chat calls:** closer to nearest TV; 1.5 m from the door; between two items; centre in a zone.
- **16 relations calls:** a little closer; very slightly closer; much farther; 10 cm toward; 20 cm left (view frame); a bit north; negated closer; explicit near that must not become closer.

**Models:** the configured ones, with no override. Chat uses the balanced model; relations uses `AI_MODEL` (claude-haiku-5-5).

**Cost:**
| Call | Estimate |
|---|---|
| Relations | about 0.0018 USD, measured earlier |
| Chat | about 0.011 USD with a cache hit, 0.029 USD without |
| Total | about **0.12–0.30 USD** |

**Hard caps:** 24 requests and **USD 1.00**. `AI_LIVE_MAX_USD` above 1 is rejected, a cumulative ledger spans the dry and full runs, and full skips cases that dry already ran.

**Output:** JSONL per call (model, tokens, cost, latency, sanitised parsed answer) plus a markdown summary in `$RENODA_EVAL_OUT` (default `<tmpdir>/renoda-intent-eval`).

**Commands (after approval):**

```sh
cd apps/api
EVAL_PHASE=check pnpm exec vitest run -c vitest.ai-live.config.ts test/live/renoda-intent-semantics.live.ts   # offline
RUN_AI_LIVE=1 AI_LIVE_MAX_USD=1 EVAL_PHASE=dry  pnpm exec vitest run -c vitest.ai-live.config.ts test/live/renoda-intent-semantics.live.ts   # 1 request
RUN_AI_LIVE=1 AI_LIVE_MAX_USD=1 EVAL_PHASE=full pnpm exec vitest run -c vitest.ai-live.config.ts test/live/renoda-intent-semantics.live.ts   # ≤ 24 total
```
