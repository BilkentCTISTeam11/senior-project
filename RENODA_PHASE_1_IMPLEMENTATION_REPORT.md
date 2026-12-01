# Phase 1 implementation report

Repo: `/Users/utkukaya/renoda/senior-project-ai-design-rules`, branch `feat/ai-design-rules`. Report date 2026-12-01. Audience: an AI architect without repo access. All of this is uncommitted work in the working tree (nothing committed, pushed or stashed).

Abbreviations: SE = `packages/scene-engine/src`, L = `SE/layout`, API = `apps/api/src/ai`, P = `API/propose/pipeline.ts`, WEB = `apps/web/src`, DS = `DESIGN_STANDARDS`.

Evidence labels:
- **[T]** observed in a test run (vitest unit or placement-bench) whose log or JSON exists in the scratch folder, or whose result the orchestrator reported.
- **[C]** verified in code (read at the cited file and line on 2026-12-01).
- **[N]** not verified.

Scope of evidence: **only deterministic engine tests and captured-LLM replays were run.** The relations LLM was always a scripted `FakeAi` returning the answers of two real captures (runs 0a300935 and 013a8fe8) or hand-written variants of them. **No live LLM, no end-to-end HTTP run, no browser run, no real catalogue, no production flag values were exercised.** Any statement about what the model does in practice is [N].

All five tasks have reports (T1 baseline, T2, T3, T4, T5). The orchestrator's final full-suite results (2026-12-01) are in section 10.5. The task agents' own per-task counts are in 10.2.

---

## 1. Executive summary

Phase 1 added seams, not a new layout algorithm. The brief forbade a new search algorithm, new furniture-specific generators and a relationship graph, and none was added. Five things were delivered:

1. **Relations merge (T2, no flag).** When the relations LLM splits one item over several objects (e.g. `{sofa, zone}` + `{sofa, facing}`), the parser used to keep the first and silently drop the rest, which lost the sofa's `facing` in a real capture. It now merges field by field. Only a field that truly clashes is trimmed (`MERGE_CONFLICT`). [T] 3 exact-7 parser tests flipped from `it.fails` to passing; 8 new unit tests.
2. **Shared design standards (T4).** New leaf module `L/designStandards.ts` holds the design numbers in five tiers (hard, floor, preferred, target, metric). About 14 engine and api modules import it. Every migrated number is bit-identical except the decided rug-oversize fix (B1), which is report-only. [T] Exact-7 metrics are identical before and after.
3. **Universal functional quality gate (T5).** New `L/functionalQuality.ts` evaluates 12 generic rules over `detectGroups` and returns severity-tiered violations (floor / comfort / aesthetic) with evidence. It is wired into every pipeline route. The default is **shadow** (measure and trace, change nothing). It enforces only with `AI_DESIGN_RULES_OVERRIDES=quality.floor:active`; unresolved floor violations then become a `LAYOUT_QUALITY_FLOOR` warning that the web shows. `AI_DESIGN_RULES` unset means the gate is off at zero cost.
4. **Explicit `ArrangeIntent` (T5).** The arrange mode (full, place, rearrange, targeted), scope, locked ids and baseline are built once per proposal and drive the gate's scope rules. Existing route conditions were not refactored.
5. **Scene context and user intent (T3).** Moved items can carry their current pose (`now`) in the relations request, behind `AI_RELATIONS_CONTEXT` (default off, request byte-identical when off). The chat card's `seatingIntent` now reaches the request body: card → intent → form → body.

What the data say, without overclaiming:
- **Layout output did not change in any bench scene.** All 8 exact-scenario-7 cases give identical metrics at T2, T4, T5, with the active gate, and with the T3 context cases [T]. Phase 1 improved interface fidelity, consistency of the numbers and measurability, not the layouts.
- The measured flags-off defects (good start wrecked, living-dining gap 0.24 m, chair pull-out 0.24–0.26 m) are now **reported by the gate**, not fixed [T].
- With the gate **active**, the exact-7 flags-on final scenes equal the shadow scenes and no `LAYOUT_QUALITY_FLOOR` was raised [T]. This shows the gate does not break these scenes. It does not show the gate improves any, because no bench scene had a floor-failing candidate with a better one available. Synthetic-candidate unit tests (`pipeline-quality.spec.ts`, single-group route only) show the fall-through and least-bad logic [T].
- Gate cost is negligible: 0.06–0.28 ms per functional evaluation, 2.8–3.6 ms with `validateScene` in the bench [T]. Solve times (835–1350 ms flags on, 36–41 ms flags off) vary by machine noise more than any gate effect [T].
- Final full suites (orchestrator, section 10.5): tsc clean in all three packages; scene-engine 8244 passed, api 4701/4701, web 7043 passed. Two failures surfaced in the first full run and one in the bench; each was a test-side issue and each is fixed (an `itemDims.guard` allow-list entry, a timing-sensitive perf tripwire that passes alone, and a byte-for-byte trace comparison that now has to ignore the new trace-only `qualityShadow` field). None changed layout behaviour.
- Still open and measured: 8 expected-fail checks in exact-7 (all flags-off), 3 in the presentation checklist (cl-4, cl-6, cl-9), and one pre-existing red test (`design-rules-c` a-capture-1) [T].

---

## 2. Confirmed problems before implementation

Sources: `RENODA_LAYOUT_ENGINE_AUDIT.md` (repo root, read-only audit of 2026-12-01), the Phase 1 baseline, and the design pass (section 0 of the design). The audit's ranked root causes that Phase 1 addressed are #3 (lossy LLM-engine interface), #4 (no single quality gate), and the "duplicated constants" half of #1. The relationship model itself is Phase 2.

### 2.1 Confirmed, with evidence

| # | Problem | Evidence |
|---|---|---|
| P1 | **The relations parser drops split objects.** `relationsParserTolerant` kept the first object per item and dropped later ones as `DUPLICATE`. `{a6, zone:'z-left'}` + `{a6, facing:'a7'}` gave sofa `{zone}`; the reverse order gave `{facing}`; 013a `{against, centeredOn}` + `{facing}` lost the facing. The `DUPLICATE` drop was also filtered out of the `RELATION_DROPPED` warning, so it was invisible. | [T] 3 parser tests were `it.fails` at baseline; [C] old code at `relations.ts` step 2 and the `d.code !== 'DUPLICATE'` filter in `pipeline.ts` |
| P2 | **Flags unset is materially worse than flags on.** Good start, flags off: sofa-to-TV 1.4675 m (limit 1.5–3.5), chair pull-out 0.26/0.24/0.26/0.24 m (limit 0.6), living-dining gap 0.2421 m (limit 0.9), TV unit moved to the other wall, the settled start thrown away. Bad start, flags off: living-dining gap 0.8966 m (3 mm under 0.9). Nothing in L1 separates living from dining. | [T] exact-scenario-7 baseline: 81 passed, 11 `it.fails` |
| P3 | **The existing bench never measured the code default.** Every spec forces its own flags: `vi.stubEnv('AI_SEATING_GROUPS','true')` in the tv-dining specs, and the `ENV` map in `checklist-geometry.ts` for all checklist-based specs. Nine layout specs run with the flags unset were identical to flags-on by construction, not by evidence. | [T] baseline section 3b; [C] those files |
| P4 | **A good start is not preserved.** The hand-stated good start has the sofa 3.69 m from the TV (wall to wall in a 5.0 m room), outside 1.5–3.5. Flags on it still moves (sofa floats to x = 2.04, dining moves 0.35 m north); flags off it is wrecked (P2). | [T] |
| P5 | **No quality gate shared by the routes.** The only absolute floor was `livingFloorCheck`, used in `mixedGroupsGate` and joint zoning, and only with a sofa and a TV (`guardable`). FULL_ROOM, single-group rearrange, mixed-kitchen, chat place, ghost fix and targeted move had none. The final hard check covered only BLOCK issues and reachability. | audit 4.8 and 7 (#4); [C] old callers |
| P6 | **The same rule has several numbers.** TV distance (generator 1.5–2.5 × diagonal, guard 1.8–3.5 m, floor/solver/cohesion 1.5–3.5 m), coffee gap (0.35–0.50, 0.30–0.55, 0.3–0.6, 0.45), rug oversize (generator 0.5 m per side vs `rugCoversSeats` 0.3 m total per axis), chair facing, chair tuck, zone gap (0.9 vs chat-place 0.45), walkway 0.6/0.8/0.9. | [C] design inventory (dozens of literal sites); audit 4.8 |
| P7 | **`seatingIntent` was dropped by the web.** The `DesignCards.tsx` card zod object is non-strict and stripped the key, and no web type carried it. The API side (DTO, service, hash, pipeline) was complete. | [C] T3 report; audit P0-1 |
| P8 | **Moved items go to the relations LLM without their current pose**, so a rearrange starts from a blank slate. | [C] audit 6.3; the old `RelationItemRow` had no pose field |

### 2.2 Corrections to the audit (checked against the working tree)

| Audit claim | Actual status | Evidence |
|---|---|---|
| The glued zone string `"z-nw','facing':'a7"` is repaired by keeping the zone and **dropping** `facing` | **Outdated.** `embeddedFields` (`relations.ts`, ~line 108) already salvages one complete quoted field list after a valid scalar prefix, including a missing closing quote. Sofa = `{zone z-nw, facing a7}` with a `repaired` record. The only remaining loss was the "first object wins" rule (P1). | [T] the baseline parser test passes as a plain `it`; [C] `stages.spec.ts` repair tests |
| Chair tuck 0.06 / 0.1 / 0.30 are three values of one rule | **Three different measures.** Generator `CHAIR_GAP` 0.06 is the chair-front **edge gap**. Solver `PAIR_OFFSETS.tuck` 0.1 is the chair **centre** 0.1 m outside the table edge (the chair sits partly under the table). Guard 0.30 is the maximum **edge gap**. They are separate DS fields. | [C] `diningArchetypes.ts`, `effective.ts`, `living-guard.ts`, `designStandards.ts` |
| Dining chair facing: generator ~18° vs guard 30° is a threshold mismatch | **A measure mismatch (guard chair-facing measure bug).** The generator requires cos ≥ 0.95 against the normal of the chair's own table side (acos 0.95 = 18.19°). `diningGuardScore` measures the angle to the table **centre** only. For a 3+3 table the outer chairs are about 38° off the centre, so the guard charges 3 points per outer chair of a correctly generated table. `groupCohesion` uses min(centre angle, side-normal angle) ≤ 30°, which is the right measure. The new gate uses the cohesion measure. The guard was **not** changed (B3 open). | [C]; [T] gate test "3 + 3 table: outer chairs are no violation" |
| Zone separation is 0.9 everywhere | Same number, **different populations**: generators count solids only (rugs excluded), the guard and joint zoning include the living rug, chat place uses 0.45. | [C] |
| The cohesion coffee gap 0.3–0.6 is just another copy | It is also a **decision input** (`groupCohesion(...).satisfied` decides the seat re-target keep in `seat-retarget.ts`). It stays as the `metric` tier. | [C] |
| The `rugCoversSeats` 0.3 m oversize cap is the rule | It is stale versus the generator's 0.5 m per side. The owner decided on 2026-11-30 to consolidate to the generator (B1). | [C] |
| The exact 7-item scenario is "not executed" and has 7 items | Executed in Phase 1 as exact-scenario-7. The list (table, 4 chairs, sofa, TV unit, TV) is **8 pieces**; the spec asserts 8 placed. | [T] |
| `seatingIntent` is dropped by the web (audit: no occurrence in `apps/web/src`) | Confirmed, and not only at the card: the card zod, the intent type, the form and the body all lacked it. Fixed in T3. | [C] T3 report |

### 2.3 What could not be reproduced

- Whether a live model splits objects or omits `facing`, and how often: the two captures show it did. No rate is known [N].
- The `facing` loss did not change the final layout in this scenario. With flags on, the seating generator decides the sofa pose. With flags off, the second relations call that carries the split object never happens. As-sent and clean give bit-identical poses in all four start × flag pairs [T]. The merge fixes a real interface defect, but this scenario cannot show a layout benefit.

---

## 3. Changes implemented

### Task 1: baseline and bench
- New `apps/api/test/placement-bench/exact-scenario-7.ts` and `.spec.ts`: 8 fixtures (good/bad start × as-sent/clean relations × flags on/off). The real tolerant parser is in the loop (`FakeAi.generate` calls `request.parse`, which is `relationsParserTolerant`). Metrics JSON via `EXACT7_METRICS_FILE`. Flag state is set inside the spec, so the code default is finally measured. [C][T]
- Baseline: scene-engine 8206 passed, 1 skipped; api `src/ai` 2075 passed; web 496 passed; tsc clean. Of the 18 placement-bench files, 1 test failed (pre-existing) [T].

### Task 2: relations merge (`API/propose/stages/relations.ts`)
- `DROP_CODES` (lines 69–70): `DUPLICATE` removed, `MERGE_CONFLICT` added. New `sameValue` (line 191). New `mergeInto` (step 5b, line 226). Step 2 looks up `prior` instead of dropping (line ~271). End of step 5 (line 321): `if (prior) { mergeInto(prior.draft, draft); prior.sentContent ||= sentContent; continue; }`.
- Rules [C]:
  1. Each object first goes through steps 1–5 on its own (shape, glued-string repair, refs, walls, zones, openings, anchors, self reference, in-object conflicts).
  2. Later objects merge into the first, in answer order, field by field. A missing field is added; an equal value (any key order) is silent; a different value keeps the earlier one and trims the later field as `MERGE_CONFLICT`. A field that would break a `LayoutRelationsSchema` refinement (second positional operator; `against` + wall `centeredOn` on different walls) is also `MERGE_CONFLICT`.
  3. `sentContent` is ORed, so a bare `{item}` followed by `{item, zone}` is not bare.
  4. The output still has one object per item, so `conformRelations`, `translate` and `LayoutInput.relations` see a single merged object. There is no new LLM call; the retry path and `OVER_LIMIT` are unchanged.
- `pipeline.ts`: the dead `d.code !== 'DUPLICATE'` filter was removed.

```ts
// relations.ts:226-239 (verified)
const mergeInto = (into: Draft, from: Draft) => {
  const conflicts: string[] = [];
  for (const key of RELATION_KEYS) {
    const value = from[key];
    if (value === undefined) continue;
    if (into[key] !== undefined) { if (!sameValue(into[key], value)) conflicts.push(key); continue; }
    if ((POSITIONAL as readonly string[]).includes(key) && POSITIONAL.some((p) => into[p] !== undefined)) { conflicts.push(key); continue; }
    const against = (key === 'against' ? value : into.against) as RelationAlias['against'];
    const centred = (key === 'centeredOn' ? value : into.centeredOn) as RelationAlias['centeredOn'];
    if (against && centred?.type === 'wall' && against.wallIndex !== centred.wallIndex) { conflicts.push(key); continue; }
    (into as Record<string, unknown>)[key] = value;
  }
  if (conflicts.length > 0) out.trimmed.push({ item: into.item, fields: conflicts, code: 'MERGE_CONFLICT' });
};
```
- Deviations from the design: the design proposed a `merge` option behind `AI_RELATIONS_V2` and a union rule for `under`. The implementation is **unflagged** and has **no union** (a second `under` with a different value is a `MERGE_CONFLICT`). The `AI_RELATIONS_V2` reader never existed in this tree [C].

### Task 3: scene context and user intent
**A. `seatingIntent` end to end** (web plumbing only, no flag; the server side was complete).
1. `DesignCards.tsx:40` card zod and the `chat.api.ts:61` type accept `'auto'|'tv'|'conversation'`.
2. `DesignCards.tsx:232` builds the intent with `seatingIntent` only for `tv` or `conversation`.
3. `ai-panel.store.ts:9` intent type; `useChatPlacement.tsx:22` intentSchema (also covers the route-state path).
4. `useChatPlacement.tsx:255` `setForm({ ..., seatingIntent })`.
5. `ai.api.ts:46-47` `ProposeForm`; `ai.store.ts:571` (per-request reset like `moveItemIds`) and `:819`; `ai.types.ts:197` `ProposeBody`.
6. `ai.api.ts:122` `buildProposeBody` sends it only for PLACE_ONLY with move consent. The key is omitted when absent, so existing bodies are byte-identical.

Server side, unchanged: `propose.dto.ts:59`, `propose.service.ts:109,198` (only with `AI_SEATING_GROUPS`), `input-hash.ts:60` (`auto` hashes as before).

**B. Current poses in the relations prompt** (`AI_RELATIONS_CONTEXT`, default off).
- `env.schema.ts:233-238`; `.env.example:135-137` (commented); reader `relationsContextEnabled` at `seating-group.ts:18-19` (1/true/on).
- `scoring.ts:260-281` new engine export `backWallIndex`. It uses the same `wallFit` predicate as `backToSomeWall`, tolerance `DS.wall.contactM` (0.12 m) and `wall.angleDeg` (10°), and the smallest gap wins.
- `room-summary.ts:214-229` `currentPoseRow(item, dims, room)` returns `{ centreM:[x,z] (cm), wall?, faces: north|east|south|west }`.
- `stages/relations.ts:369-372` `RelationItemRow.now?`; `:414-423` `CURRENT_POSE_LINE` and `relationsPrefixFor(intent, { currentPose? })`. The line goes before the closing untrusted-data clause.
- `pipeline.ts:2219-2226` adds `now` to moved rows only with the flag; the prefix is computed once and used by the unchunked and chunked calls; `typicalInputTokens` is 3200 plus 20 per row with `now` (flag off: exactly 3200).
- `faces` is four-way, so a diagonal sofa reports the nearest side. A TV on its unit has no `wall`. Fixed rows and chunk "others" rows are unchanged.
- Flag-off byte-identity [T]: the `ai17b-chunks.spec` prefix hash pin and "unchunked request byte-identical" pass unchanged, the provider-schema snapshot passes without update, and the new pipeline test asserts the off request has no `"now"` and `systemPrefix === relationsPrefix`.
- Token impact (T3 measurement of the strings): prefix +349 characters (~80 tokens, cached); per moved row +43–59 characters (~14–20 tokens); a 10-item rearrange adds about 170 tokens, a 40-item one about 700 (chunked at 20 per call).
- The api unit specs resolve `@keyif/scene-engine` from `packages/scene-engine/dist`. T3 ran `pnpm --filter @keyif/scene-engine build` once (dist is git-ignored). **A fresh checkout must rebuild dist before running the api specs.**

### Task 4: design standards (`L/designStandards.ts`, new, 169 lines)
- Leaf module (imports nothing); `deepFreeze` plus `as const`. Exported through `L/index.ts:2`; the package root re-exports `./layout`, so apps/api imports from `@keyif/scene-engine`.
- Migrated, bit-identical (`degToRad(60) === Math.PI/3` and `degToRad(90) === Math.PI/2` are asserted): `effective.ts`, `cohesion.ts`, `scoring.ts`, `quality.ts`, `useZones.ts`, `seatingArchetypes.ts` (~30 sites), `diningArchetypes.ts`, `bedroomScoring.ts`, `rules/{rugCoversSeats,allSeatsView,tableClearance,servingPath,tv}.ts`, and api `living-guard.ts`, `mixed-kitchen-zoning.ts`, `place-mixed-dining.ts`.
- The only behaviour change is **B1** in `rugCoversSeats` (report-only). The oversize cap is span + 2 × 0.5 per axis (was +0.3), with a new `rugOverhangM` metric and explain branch (EN+TR). Cost (`0.35 × uncovered legs`) is unchanged. [C] Only the rule and its tests read `rugOversizeM`/`rugOverhangM` (grep over apps and packages).
- B3 (guard chair facing) and B4 (clip the generator TV band) were **not done**.

### Task 5: quality gate and ArrangeIntent
- Engine: new `L/functionalQuality.ts` (399 lines). `segmentHitsConvex` moved from `living-guard.ts` to `SE/geometry.ts` (re-exported from living-guard). `chairPulloutM` extracted from `diningArchetypes.pulloutOf` (same loop). `qualityGateMode()` added to `L/rules/modes.ts`.
- API: new `arrange-intent.ts` (46 lines) and `quality-gate.ts` (117 lines: `QualityRun`, `leastBad`, `qualityTrace`, `qualityOff`). Integration in `pipeline.ts` (section 8). `ProposalTrace.quality?` in `proposal-trace.ts`.
- Web: `AiReview.tsx` `ai-quality-floor` note. `useChatPlacement.tsx` reads `proposal.warnings` before `applySelected()` and shows `placedWithQualityNote` or `placedInRoom`. EN+TR i18n.
- The legacy `livingFloorCheck` and `diningGuardScore` stay and still decide whenever the gate is not active.

### Orchestrator integration fixes (after the full-suite run)
- `itemDims.guard.test.ts`: the new product lookup in `functionalQuality.ts` (`ctx.products.get(p.item.productId)?.anchorType`) was added to the reviewed ALLOWED list with a reason: it reads `anchorType` only, not a size.
- `apps/api/test/placement-bench/dining-serving.spec.ts` (~line 64): the test "shadow and off change nothing" compared the seating trace byte for byte. Shadow mode now adds the trace-only `qualityShadow` field, so the test strips `qualityShadow` before comparing (with a comment). A test change, not a behaviour change.

### Pre-commit review fixes (independent code review of the Phase 1 diff, 2026-12-01; nothing blocking was found)
- `pipeline.ts` (`runWithin`, where `QualityRun` is built): shadow mode without a proposal observer now behaves like off, so a deployment with `AI_DESIGN_RULES=shadow` and no observer pays no gate cost (shadow output only ever reached observers).
- `stages/relations.ts` `sameValue`: alias arrays (`under`) compare as sets, so the same targets in another order no longer raise a spurious `MERGE_CONFLICT`.
- `stages/relations.ts` merge step: a later object only marks the item model-sent when it actually added a field, so a fully trimmed later object cannot turn a usable earlier object unusable (usability share unchanged versus the pre-merge parser in that case).
- Deferred to Phase 2 (affects active mode only): the targeted/place baseline match key of `seating.focalFacing` / `focalDistance` is the dynamically chosen viewer (`itemIds[0]`); it should be the group anchor or focal before the gate is enforced. Also noted: the active-mode least-bad rescue in `mixedGroupsGate` runs one extra solve without a time check.
- Verified after the fixes: api tsc clean; stages, pipeline, pipeline-quality, targeted-move, ai17b-chunks 318/318; bench exact-scenario-7 114 + 8 expected fail, dining-serving 14/14, tv-dining 6/6 + 3/3, presentation-checklist 65 + 3 expected fail.

---

## 4. Modified and newly created files

Method for the Phase 1 vs pre-existing split: a snapshot of the working tree before Phase 1 was kept (`pre-phase1-tracked.patch` against HEAD and `pre-phase1-untracked.tgz`). I rebuilt the pre-Phase-1 file contents and diffed them against the current files. "Ph1 lines" counts the `<` and `>` lines of that diff (a replaced line counts twice). Everything else in those files is pre-existing uncommitted AI-31 work and is not part of this report. Whole tree at draft time: 81 tracked files differ from HEAD (`+2963/-490`) and 26 untracked files exist. **48 tracked files carried Phase 1 hunks at draft time; the two orchestrator fixes add `itemDims.guard.test.ts` (4.3) and `dining-serving.spec.ts` (4.3), so 50. 6 pre-existing untracked files were edited; 9 files are new.** Line counts in the tables were measured at draft time.

### 4.1 New files (all Phase 1)

| File | Lines | Task |
|---|---|---|
| `SE/layout/designStandards.ts` | 169 | T4 |
| `SE/layout/designStandards.test.ts` | 264 (20 tests) | T4 |
| `SE/layout/functionalQuality.ts` | 399 | T5 |
| `SE/layout/functionalQuality.test.ts` | 205 (20 tests) | T5 |
| `API/propose/arrange-intent.ts` | 46 | T5 |
| `API/propose/quality-gate.ts` | 117 | T5 |
| `API/propose/pipeline-quality.spec.ts` | 143 (7 tests) | T5 |
| `apps/api/test/placement-bench/exact-scenario-7.ts` | 321 | T1, T5, T3 |
| `apps/api/test/placement-bench/exact-scenario-7.spec.ts` | 252 | T1, T2, T5, T3 |

### 4.2 Pre-existing untracked files edited by Phase 1

| File | Ph1 lines | What |
|---|---|---|
| `API/propose/living-guard.ts` | 39 | T4 DS numbers (`LIVING_FLOOR_LIMITS` keeps its name and shape); T5 `segmentHitsConvex` re-export |
| `API/propose/living-guard.spec.ts` | 20 | T5 parity test (gate `seating.*` floor vs `livingFloorCheck`, 10 fixtures) |
| `API/propose/mixed-kitchen-zoning.ts` | 10 | T4 |
| `API/propose/place-mixed-dining.ts` | 4 | T4 (`minGroupGapM: number = DS.zones.placeMinGapM`, still 0.45) |
| `placement-bench/tv-dining-rearrange.spec.ts` | 9 | T3 seatingIntent test |
| `placement-bench/checklist-geometry.ts` | 3 | T5 (ENV passes a shell `AI_DESIGN_RULES_OVERRIDES` through) |

### 4.3 Tracked files with Phase 1 hunks

| File | Ph1 lines | Phase 1 content | Pre-existing AI-31 work in the same file |
|---|---|---|---|
| `API/propose/pipeline.ts` | 256 | T2 filter; T5 gate (imports, `runWithin`, signatures, 8 route integrations, `respond` warning); T3 `now` rows, prefix, token estimate | large (HEAD diff `+659/-85`: seating groups, mixed gate, joint zoning) |
| `API/propose/stages/relations.ts` | 59 | T2 merge; T3 `now`, `CURRENT_POSE_LINE`, `relationsPrefixFor` option | opening `centeredOn` target and `windowAliases` (8 lines) |
| `API/propose/stages/stages.spec.ts` | 79 | T2: 8 new tests, 1 rewritten, E10c list | repair tests |
| `API/propose/pipeline.spec.ts` | 54 | T2 count-2 test rewritten; T3 D3 describe | yes |
| `API/propose/room-summary.ts` / `.spec.ts` | 18 / 29 | T3 `currentPoseRow` | existing rows |
| `API/propose/seating-group.ts` / `.spec.ts` | 2 / 17 | T3 reader and prefix tests | most of the file |
| `API/propose/targeted-move.spec.ts` | 23 | T5 targeted case, gate active | earlier targeted tests |
| `API/propose/proposal-trace.ts` | 2 | T5 `quality?` | |
| `API/propose/input-hash.spec.ts`, `propose.dto.spec.ts`, `propose.service.spec.ts` | 11, 8, 13 | T3 | |
| `apps/api/src/config/env.schema.ts`, `.env.example` | 5, 3 | T3 `AI_RELATIONS_CONTEXT` | `AI_DESIGN_RULES*` entries |
| `SE/geometry.ts` | 22 | T5 `segmentHitsConvex` | |
| `SE/layout/index.ts` | 17 | T4 DS exports; T5 gate exports and `chairPulloutM`; T3 `backWallIndex` | |
| `SE/layout/rules/modes.ts`, `rules/index.ts` | 13, 2 | T5 `qualityGateMode`, `QUALITY_FLOOR_RULE_ID` | |
| `SE/layout/diningArchetypes.ts` | 29 | T4 constants; T5 `chairPulloutM` | AI-31 dining cost |
| `SE/layout/seatingArchetypes.ts` | 61 | T4 ~30 DS sites | large AI-31 generator |
| `SE/layout/effective.ts` | 28 | T4 | AI-31 |
| `SE/layout/scoring.ts` | 29 | T4 constants; T3 `backWallIndex` | opening-centring work |
| `SE/layout/cohesion.ts`, `quality.ts`, `bedroomScoring.ts`, `useZones.ts` | 25, 9, 9, 3 | T4 | |
| `SE/layout/rules/rugCoversSeats.ts` + `.test.ts` | 36 + 50 | T4 B1; 4 oversize tests rewritten | |
| `SE/layout/rules/{allSeatsView,tableClearance,servingPath,tv}.ts` | 5, 5, 5, 9 | T4 | |
| **`SE/itemDims.guard.test.ts`** (orchestrator fix) | small (not in the draft-time diff) | ALLOWED-list entry for the `functionalQuality.ts` `anchorType` product lookup, with a reason (it reads `anchorType`, not a size) | pre-existing AI-31 edits in the same file |
| **`apps/api/test/placement-bench/dining-serving.spec.ts`** (orchestrator fix; tracked, unmodified before) | small (~line 64) | "shadow and off change nothing" strips the trace-only `qualityShadow` field before the byte-for-byte seating-trace comparison, with a comment | none |
| `WEB/editor/sheets/AiReview.tsx` + `AiSheet.test.tsx` | 3 + 14 | T5 | |
| `WEB/editor/useChatPlacement.tsx` + `.test.tsx` | 8 + 21 | T5 note choice; T3 form | most of the file (inline background placement) |
| `WEB/i18n/locales/en.json`, `tr.json` | 4, 4 | T5 two keys each | |
| `WEB/editor/ai/ai.api.ts`, `ai.store.ts`, `ai.types.ts` (+ `ai.api.test` 10, `ai.store.test` 7) | 3, 3, 2 | T3 | |
| `WEB/assistant/DesignCards.tsx`, `chat.api.ts`, `ai-panel.store.ts`, `DesignCards.test.tsx` | 4, 2, 2, 14 | T3 | pre-existing rearrange card |

Not touched by Phase 1 although they are in the working tree: `joint-zoning.ts`, `solve.ts`, `candidates.ts`, `livingPair.ts`, the engine `relations.ts`, and all other benches.

---

## 5. Architectural decisions and rationale

| Decision | Rationale | Rejected alternative |
|---|---|---|
| **Merge unflagged** (no `AI_RELATIONS_V2`) | The old behaviour silently discarded model content. A flag would keep a known-lossy path alive and double the test matrix. The merge only adds fields or trims a clashing one, so every merged relation still passes `LayoutRelationsSchema` (tested through `conformRelations`). Accepted risk: live layouts may keep more constraints (section 13). | The design's `merge` option behind a flag |
| **Poses behind `AI_RELATIONS_CONTEXT`, default off** | `now` changes the LLM request (~80 prefix tokens, ~14–20 tokens per moved row) and may change real answers, which cannot be validated without live calls. Off means the request is byte-identical and the prefix hash pin holds. | Always on |
| **Gate shadow by default; enforce only with `quality.floor:active`** | The owner's dev `.env` sets `AI_DESIGN_RULES=active`; tying enforcement to it would silently change behaviour. A virtual rule id reuses the existing override grammar and the bench arms. Shadow records the verdict next to the legacy decision (`legacy: pass/fail`) so parity can be audited. | A new top-level env var |
| **`designStandards.ts` is a leaf module** | It imports nothing, so engine, api, benches and later the web can import it without cycles. Tiers keep each caller's semantics (floor = pass/fail, preferred = zero-cost band, metric = legacy decision input). | Per-module constants plus a parity test |
| **Legacy `livingFloorCheck` / `diningGuardScore` kept** | The gate's `seating.*` floor equals `livingFloorCheck` on 10 living-guard fixtures and all 16 exact-7 start/final scenes [T]. Default behaviour stays byte-identical, and the legacy check is the parity oracle. | Delete them |
| **No new candidates generated** | Phase 1 forbids a new search. On a floor failure a route tries only candidates it already computed: next rank, then the input group (if not worse), then the least bad evaluated option. | Re-generate or relax (Phase 2/3) |
| **Gate dining-facing measure = cohesion measure** | Correct for 3+3 tables. The guard fix (B3) is left to the owner because joint-zoning comparisons shift. | Mirror the guard |
| **Zones measured solids-only in the gate, floor 0.6** | A rug is walkable; 0.9 is the comfort tier. | 0.9 as floor |
| **`ArrangeIntent` as a flat interface** | Smaller than the design's union and enough for the gate. The design's `input.verdict` is not stored, because the absolute floor plus the at-input exemption already gives "good input → no new floor violation". | Union with per-mode payloads |
| **The gate never fails a proposal** | `QualityRun.evaluate` catches every exception and returns no report, which means no decision change. | Let it throw |

---

## 6. Before-and-after data flow

### 6.1 Relations path
```
BEFORE
LLM answer (one object per item expected)
  -> relationsParserTolerant: per element shape, repair(embeddedFields), refs, walls, zones, openings, anchors, conflict
       2nd object for an item  --> DROP "DUPLICATE"   (silent: filtered out of RELATION_DROPPED)
  -> translate (alias->id) -> conformRelations -> LayoutInput.relations -> solver
Request: moved row = {alias, slot, category, anchor, allowedAnchors, sizeM}   (no pose)

AFTER
LLM answer
  -> relationsParserTolerant: steps 1-5 unchanged, then
       step 5b: 2nd object for an item --> mergeInto(first, later)
                 new field         : added
                 same value        : silent
                 different value   : first wins; later field -> trimmed "MERGE_CONFLICT"  (-> RELATION_TRIMMED warning)
                 schema refinement : trimmed "MERGE_CONFLICT"
  -> translate -> conformRelations -> LayoutInput.relations -> solver      (still one object per item)
Request, only with AI_RELATIONS_CONTEXT: moved row also has now{centreM, wall?, faces}; prefix gains CURRENT_POSE_LINE
Web: chat card seatingIntent -> intent -> form -> ProposeBody.seatingIntent -> DTO -> pipeline (already existed)
```

### 6.2 Quality path
```
BEFORE
mixedGroupsGate / joint zoning --> livingFloorCheck (needs sofa + TV, "guardable")
all other routes (single-group, FULL_ROOM, kitchen, chat place, ghost fix, targeted) --> no designer check
final: validateScene BLOCK + reachability only

AFTER   (AI_DESIGN_RULES unset = off: nothing below runs)
runWithin: intent  = arrangeIntentOf(input, instances)
           quality = new QualityRun(intent, room, products, seatingIntent?)   mode = qualityGateMode()
each route decision:
   report = quality.ofResult(solved) | quality.ofItems(...)     memoised per scene; baseline evaluated once
   shadow : quality.record(...) -> seating.qualityShadow trace; decision unchanged (legacy check still decides)
   active : quality.fails(report) -> next existing candidate -> input group (if not worse) -> least bad (note QUALITY_FLOOR_LEAST_BAD)
final scene (all routes, next to evaluateRules):
   finalQuality = quality.evaluate(scene, {validation, unreachable})  -> 'hard-check'.quality trace
   active + unresolved floor -> respond(): warning LAYOUT_QUALITY_FLOOR
web: AiReview note ai-quality-floor / chat place notice placedWithQualityNote
```

---

## 7. Shared design standards and remaining exceptions

Structure of `DESIGN_STANDARDS` [C]: `tvViewing` (distance floor [1.5, 3.5], preferred [1.8, 3.5], target 2.0; diagonal band [1.5, 2.5], soft [1.2, 3.5]; angles floor 30 / conversationFloor 60 / facesAwayDeg 60 / armchairFree 20 / turnedAway 90; table-to-unit, seat-to-unit, sight-line blocker height 1.0, screen height, unit width ratio), `coffeeTable`, `rug`, `dining`, `zones`, `circulation`, `wall`, `alignment`, `bed`. Helpers: `degToRad` and `tvPreferredDistanceM(widthM)` (the diagonal band clipped to the metre floor, used only by the gate's comfort tier).

```ts
export type Range = readonly [min: number, max: number];
export interface TieredRange { readonly hard?: Range; readonly floor?: Range; readonly preferred?: Range; readonly target?: number; readonly metric?: Range }
export const DESIGN_STANDARDS = deepFreeze({
  tvViewing:   { distanceM: { floor: [1.5, 3.5], preferred: [1.8, 3.5], target: 2.0, toleranceM: 0.1 }, /* diagonals, angleDeg, ... */ },
  coffeeTable: { gapM: { hard: [0.30, +Inf], floor: [0.30, 0.55], preferred: [0.35, 0.50], target: 0.45, metric: [0.3, 0.6] }, /* ... */ },
  dining:      { chairEdgeGapM: { target: 0.06, preferredMax: 0.12, floorMax: 0.30 }, tuckCentreOutsideEdgeM: 0.1,
                 chairFacing: { floorDeg: 30, preferredMinCos: 0.95 }, pulloutM: { hard: 0.6, preferred: 0.75, target: 0.9 }, /* ... */ },
  zones:       { separationM: { floor: 0.6, preferred: 0.9 }, placeMinGapM: 0.45, /* ... */ },
  /* rug, circulation, wall, alignment, bed */
} as const);
```
Differences from the design: three TV fields and `coffeeTable.armchairMetric` were added, and `bed.sideAccessM.stripWidthM: 0.56` is written out because `0.6 − 2×0.02 = 0.5599999999999999` is not bit-equal to 0.56. Exported constants now carry literal types from `as const` (e.g. `LONE_ZONE_CLEAR_M: 0.9`); tsc is clean.

### 7.1 Consolidated vs kept distinct

| Rule | Decision | Rationale |
|---|---|---|
| C1 TV distance | **Kept as tiers** (floor 1.5–3.5; guard preferred 1.8–3.5; generator band in diagonals) | The diagonal band leaves the metre floor for TVs wider than 1.218 m (upper) or narrower than 0.87 m (lower), and `TV_MID` leaves it above 1.52 m. Clipping the generator moves the main seat for big TVs and needs owner rating (B4). |
| C2 Coffee gap | **Kept as nested tiers** of one `TieredRange` | The cohesion 0.6 bound is a decision input of the seat re-target keep. |
| C3 Rug oversize | **Consolidated to the generator** (0.5 m per side) | Owner decision 2026-11-30 (B1); report-only. |
| C4 Chair facing | **Measure consolidated for the gate**; guard keeps centre-only | B3 open: changing the guard changes joint-zoning comparisons for 6–8-chair tables. |
| C5 Chair tuck | **Kept distinct** (edge 0.06 / 0.12 / 0.30; solver centre 0.1) | Three different measures. Unifying changes every flags-off dining layout (owner decision). |
| C6 Zone separation | **Number consolidated (0.9)**, populations kept; chat place 0.45 kept; floor 0.6 gate-only | Solids-only vs rug-included has joint-zoning consequences. Raising 0.45 would reject chat-place layouts the owner accepted (b-scenes). |
| C7 Walkway | **Consolidated** 0.6 / 0.8 / 0.9 and the ladder 0.9/0.8/0.7/0.6 | Same rule, same numbers. |
| C8 Viewing angles | **Consolidated** 30 / 60 / 90 | Same numbers. |
| C9 Nightstand | **Kept as tiers** 0.05 / 0.10 / 0.15 | Different tiers. |
| C10 Wall contact | **Consolidated** 0.12; `snap.ts` keeps its literal | Lower layer; parity test. |

### 7.2 Literals not migrated, and why
- `SE/validation.ts:476` (`walkwayWidth` 0.6) and `SE/snap.ts:7` (`SNAP_THRESHOLD` 0.12). They sit below `layout/`. Parity tests in `designStandards.test.ts`.
- Left as pure follow-ups, outside the T4 file list: `coffeeFront.ts:20`, `orphanCoffee.ts:33,41,215,235` (0.8/0.6 walkway, `ORPHAN_TV_GAP_M`), `solve.ts:158,1098`, `accentPlacement.ts:139,146`, `pipeline.ts` walkwayWidth 0.6 and the chair 0.3 membership radius.
- `kinds.ts` slug tables (`USE_ZONE_SLUGS`, `BED_USE_ZONE`) are not in the migration plan. Slug tables remain a Phase 2 root cause.
- `seatingArchetypes` front-leg offsets in `scoreNoTableRug`, `SECOND_ZONE_UNUSED_M`, `GAPS`; `bedroomScoring` head offset, strip offsets and wardrobe probe length; `servingPath` `DISTANCE_WIDTH` / `MIN_GAP_M`; `cohesion.pendantReachM`. These are geometry or probe lengths, or not inventoried.
- Cost weights and slopes: calibration, not standards.
- Gate-local parameters (deliberately not standards): worse-than-baseline epsilons 0.05 m / 5° / any count increase, floor-excess normalisation 0.5 m / 30°, focal search radius 6 m.

### 7.3 Open B3 and B4
- **B3** (`diningGuardScore` chair facing to min(centre, side normal)) was not done. If done, `dining.chairFacing` drops by 3 per outer chair for tables with ≥ 3 chairs per long side, and joint-zoning pair choice and `JOINT_NOT_BETTER` can change. The tv-dining specs use 4 chairs and would be unaffected (design estimate, [N]).
- **B4** (clip the generator TV band to the 1.5–3.5 m floor) was not done and needs owner rating.

---

## 8. Universal quality gate implementation

### 8.1 API (`functionalQuality.ts`, verified)
```ts
export type QualityMode = 'full' | 'targeted' | 'place';
export type QualitySeverity = 'floor' | 'comfort' | 'aesthetic';
export type QualityUnit = 'm' | 'deg' | 'count' | 'bool';
export interface QualityViolation {
  ruleId: QualityRuleId; severity: QualitySeverity;
  itemIds: string[];                    // first id = group anchor / item; pairwise rules start with the sorted anchor pair
  evidence: { measured: number; limit: number | Range; unit: QualityUnit };
  status?: 'new' | 'worse' | 'preexisting' | 'outOfScope';
  message?: string;                     // English, debug only; redacted in traces
}
export interface QualityContext {
  room: RoomDocument; products: ReadonlyMap<string, ProductDims>; mode: QualityMode;
  scope?: ReadonlySet<string>; baseline?: SceneDocument; baselineReport?: LayoutQualityReport;
  relations?: readonly LayoutRelation[]; seatingIntent?: 'tv' | 'conversation';
  geometric?: { validation: ValidationResult; unreachableOpeningIds: readonly string[] } | false;   // false = skip
}
export interface LayoutQualityReport {
  geometric: { ok: boolean; issues: { code: string; itemIds: string[] }[] };
  functional: { ok: boolean; violations: QualityViolation[]; ignored: QualityViolation[] };
  metrics: { floorCount; comfortCount; aestheticCount; floorExcess; groups; ms? };
}
evaluateLayoutQuality(scene, context); baselineQuality(baseline, ctx);
compareLayoutQuality(a, b): number     // geometric.ok, floorCount, floorExcess, comfortCount; < 0 means a is better
```
`functional.ok` means no counted violation of severity `floor`. Geometric issues are validation BLOCK issues plus `UNREACHABLE_OPENING`, taken from the caller's `LayoutResult`, so the pipeline never runs an extra `validateScene`. The gate is pure (no env reads).

One rule (`functionalQuality.ts:281-283`):
```ts
const gap = polygonDistance(s.shape, table.shape);
if (gap > D.chairEdgeGapM.floorMax + EPS) add('dining.chairTucked', 'floor', [s.item.id], [table.item.id], gap, D.chairEdgeGapM.floorMax, 'm');
else if (gap > D.chairEdgeGapM.preferredMax + EPS) add('dining.chairTucked', 'comfort', [s.item.id], [table.item.id], gap, D.chairEdgeGapM.preferredMax, 'm');
else if (convexPolygonsOverlap(s.shape, table.shape)) add('dining.chairTucked', 'comfort', [s.item.id], [table.item.id], 1, 0, 'bool', 'chair overlaps the table');
```
The mode helper (`L/rules/modes.ts:42-54`):
```ts
export const QUALITY_FLOOR_RULE_ID = 'quality.floor';
export function qualityGateMode(env: DesignRulesEnv = process.env): RuleMode {
  if (designRulesMode(env) === 'off') return 'off';
  return parseRuleOverrides(env.AI_DESIGN_RULES_OVERRIDES)[QUALITY_FLOOR_RULE_ID] ?? 'shadow';
}
```
`ArrangeIntent` (`arrange-intent.ts`, verified):
```ts
export type ArrangeMode = 'full' | 'place' | 'rearrange' | 'targeted';
export interface ArrangeIntent {
  mode: ArrangeMode;
  scopeIds: ReadonlySet<string>;        // moved items and new instances (by request id)
  lockedIds: ReadonlySet<string>;       // working items outside scope
  baseline: SceneDocument;              // input.working
  referenceId?: string;                 // targeted: the fixed item the moved ones go next to
}
export function arrangeIntentOf(input, instances): ArrangeIntent;
export const qualityModeOf = (i: ArrangeIntent): QualityMode => i.mode === 'targeted' ? 'targeted' : i.mode === 'place' ? 'place' : 'full';
```
Pipeline integration points: `pipeline.ts:738` `quality = new QualityRun(arrangeIntentOf(input, instances), room, catalog.dims, seatingIntent?)`, and `pipeline.ts:797` `finalQuality = quality?.evaluate(scene, {...})`.

### 8.2 Rules (12)

| ruleId | Measure | Floor / comfort / aesthetic (DS source) |
|---|---|---|
| `seating.focalFacing` | viewer front centre to screen front; angle to the seat's facing | tv: viewer ≤ `angleDeg.floor` 30; conversation: anchor ≤ `conversationFloor` 60. Comfort: other seats ≤ 30. |
| `seating.focalDistance` (tv) | length of that segment | floor `distanceM.floor` [1.5, 3.5]; comfort `tvPreferredDistanceM(width)` ∩ preferred |
| `seating.sightLine` (tv) | segment crosses another group, or an ungrouped item ≥ 1.0 m tall (not a rug) | floor (bool) |
| `seating.seatFacesAway` | min(angle to coffee centre, angle to screen) | floor ≤ `facesAwayDeg` 60 |
| `seating.coffeeGap` | seat-to-coffee footprint gap (anchor, and armchairs facing it within 60°); anchor with a focal: coffee centre along the sofa axis in (0, screenAlong) | floor [0.30, 0.55] and along; comfort [0.35, 0.50]; aesthetic lateral > 0.2 |
| `dining.chairFacing` | min(angle to table centre, angle to side normal) | floor ≤ 30; comfort ≤ acos 0.95 = 18.2° |
| `dining.chairTucked` | chair-to-table footprint gap | floor ≤ 0.30; comfort ≤ 0.12 and no overlap |
| `dining.chairPullout` | `chairPulloutM` (shared with the generator) | floor ≥ 0.6; comfort ≥ 0.75 |
| `zones.separation` | min gap between non-rug solids of two groups of different type | floor ≥ 0.6; comfort ≥ 0.9 |
| `support.surface` | catalogue SURFACE item on FLOOR, or without a parent | floor (bool) |
| `bed.sideAccess` | `evaluateBedroomLayout` sideOpen (exactly one bed, in scope) | floor ≥ 1; comfort 2 (a count definition, not a standard) |
| `bed.nightstand` | `nightstandGapM` | comfort ≤ 0.10 |

### 8.3 Modes

| `AI_DESIGN_RULES` | `AI_DESIGN_RULES_OVERRIDES` | Gate mode | Effect |
|---|---|---|---|
| unset / off | any | off | `QualityRun.evaluate*` return `undefined` at once: no evaluation, no trace, no warning |
| shadow or active | none | shadow | Evaluated at every route decision and on the final scene; recorded in `seating.qualityShadow` and the `hard-check` trace `quality`. **No decision or response change.** |
| shadow or active | `quality.floor:active` | active | Routes reject floor-failing candidates; an unresolved floor violation adds `LAYOUT_QUALITY_FLOOR` (itemIds capped at 20) |

Scope rules (`evaluateLayoutQuality`) [C]:
- `full`: a violation counts when one of its items is in scope, unless every item of it stands at its baseline pose (|Δ| < 1e-6), in which case it is `preexisting`.
- `targeted` / `place`: a violation counts only if it is in scope **and** new or worse than the baseline report. The key is rule + first id (zones: sorted anchor pair). Worse means a higher severity, or an excess grown by more than 0.05 m / 5°; for counts any increase, for bool it never applies. The baseline is evaluated once per proposal.

### 8.4 Per-route integration (`pipeline.ts`, lines on the working tree at draft time; may shift)

| Route | Where | off | shadow | active |
|---|---|---|---|---|
| Gate and intent built | `runWithin` 727–738 | `QualityRun` built, nothing evaluated | trace only | same |
| Final report (all routes) | 797–802; `respond` 819, 2637–2638 | none | `quality` on the `hard-check` trace | same, plus `LAYOUT_QUALITY_FLOOR` if unresolved |
| Single-group rearrange (`arrangeAndSolveGroups` 1293) | ALREADY_GOOD 1354–1364; loop 1369–1400; fallback 1414–1430 | unchanged | records each decision | today below floor falls through; a candidate below floor → `QUALITY_FLOOR`, next; then the input group (accepted if `compare(input, today) ≤ 0`); then least bad (note `QUALITY_FLOOR_LEAST_BAD`) |
| GENERATOR_OFF / not committed / bedroomGate | 1338–1342 | report only (final) | | |
| Chat place mixed (`arrangeMixedPlace` 1437) | 1553–1570 | unchanged | records | `QUALITY_FLOOR` after `DINING_COST_NOT_LOWER`, then least bad of today and the candidates. Plain place: final report only |
| `mixedGroupsGate` (1593) | `floorReason` 1656–1670; commit and fallbacks 1766–1851 | legacy `livingFloorCheck` decides | legacy decides; gate and legacy both recorded | gate decides, no `guardable` needed; `LIVING_BELOW_FLOOR` if a `seating.*` rule failed, else `DINING_BELOW_FLOOR`. Rank-0 seating at input stays exempt. Least bad of today or the ghost fix and the floor-rejected commits |
| Joint zoning (1861) | check 1880–1882 | unchanged | records | `JOINT_QUALITY_FLOOR`, next pair |
| `arrangeFullRoom` (1932) | ALREADY_GOOD 1965–1975; loop 2006–2012; relaxed retry 2024; least bad 2038–2050 | unchanged | records | as single group, without an input keep (FULL_ROOM has no input group) |
| `arrangeMixedKitchen` (~2057) | 2104–2110 | unchanged | records | `QUALITY_FLOOR`, next pair; `undefined` returns to the one-group path |
| Targeted move, ghost fix, plain solve with flags off | 1304, 1307, 1338/1342 | final report only (mode `targeted` with baseline, or `full`) | | |

**Targeted-move semantics** [C][T]:
- The generator never runs for a targeted move and no alternative candidate exists, so the gate is report-only there.
- The final report uses `mode: 'targeted'` with the proposal's baseline. A pre-existing violation elsewhere in the room is out of scope or `preexisting`, so it neither raises `LAYOUT_QUALITY_FLOOR` nor rejects the move.
- Test `targeted-move.spec.ts` (gate active, an unrelated turned chair in the input): intent `targeted`, the ignored list holds the unrelated floor violation, the counted violations all involve the moved chair, there is no spurious warning, and the chair moved [T].

`QualityRun.evaluate` is memoised per scene object; the baseline is computed once.

### 8.5 Reporting codes
- **`LAYOUT_QUALITY_FLOOR`** (new warning). `ProposalCore.warnings` is `{code: string, itemIds: string[]}` strict, so a new string code is schema-compatible and stored receipts replay unchanged. The web parser `ai.api.ts:204` is `code: z.string()` and lenient [C]. Rule ids stay out of the code; per-rule detail goes to the trace.
- Trace/attempt reasons: `QUALITY_FLOOR`, `JOINT_QUALITY_FLOOR`, `DINING_BELOW_FLOOR`; note `QUALITY_FLOOR_LEAST_BAD`. Parser code `MERGE_CONFLICT` surfaces as `RELATION_TRIMMED`.
- Web: `AiReview.tsx` `<p role="note" data-testid="ai-quality-floor">`. Chat place uses `assistant.design.placedWithQualityNote` instead of `placedInRoom`, with the warning read before `applySelected()`. i18n keys `editor.ai.warnings.LAYOUT_QUALITY_FLOOR` and `assistant.design.placedWithQualityNote` in EN and TR (`en.json:5020, 9663`; `tr.json:5016, 9656`).
- The web preview does not show the report (not in Phase 1).

---

## 9. Before-and-after benchmark results

Definitions: **flags on** = `AI_SEATING_GROUPS=true AI_DESIGN_RULES=active` (bench default; gate = shadow). **flags off** = code defaults. **active gate** = flags on + `AI_DESIGN_RULES_OVERRIDES=quality.floor:active`. **as-sent** = scripted LLM answers as in the captures (split objects, glued strings) through the real tolerant parser. **clean** = the same answers merged into one object per item.

### 9.1 Exact scenario 7 [T]
Scene: 5.0 × 6.5 m room; table 1.30×0.90, 4 chairs, sofa 1.99×0.96, TV unit 1.76×0.40, TV; 8 pieces. Measures:
- Sofa angle: angle between the sofa facing and the direction to the TV centre.
- Dist: sofa footprint to TV footprint.
- Pull-out: free distance behind the chair back along its axis, capped at 1.2 m, centre line only.
- Living-dining: minimum footprint distance between sofa/unit/TV and table/chairs.
- Bold: fails a designer threshold (facing ≤ 30°, 1.5–3.5 m, gap ≤ 0.35, pull-out ≥ 0.6, living-dining ≥ 0.9).

All final scenes: 8 placed, 0 unplaced, nothing lost, no BLOCK, no overlap, openings reachable.

Start layouts as measured:
- GOOD start: sofa angle 0, sofa-to-TV 3.6939 m (above 3.5; wall to wall cannot satisfy 1.5–3.5), sight clear, living-dining 1.562, pull-out 1.2 ×4. The gate calls `focalDistance` 3.643 m a floor failure.
- BAD start: 13.99°, 5.1939 m, sight line BLOCKED by the dining table, living-dining 1.8775, pull-out 1.2/1.2/0.82/0.82. The gate reports `focalDistance` 5.343 m plus `sightLine`.

| start / flags | relations | sofa angle | sofa to TV (m) | sight | chair facing err | chair gap | chair pull-out (m) | living-dining (m) | gate floor violations at final (bench-side) | solve (ms) |
|---|---|---|---|---|---|---|---|---|---|---|
| good / on | as-sent, clean | 0 | 2.101 | yes | 21.62° | 0.06 | 1.2 ×4 | 1.7815 | none | 835–1019 |
| good / **off** | as-sent, clean | 5.319 | **1.4675** | yes | 28.61° | 0 | **0.26/0.24/0.26/0.24** | **0.2421** | 6 floor (`focalDistance` 1.43; `chairPullout` 0.55 ×4; `zones.separation` 0.242) + 4 comfort (`chairTucked`) | 36–41 |
| bad / on | as-sent, clean | 13.611 | 1.851 | yes | 21.62° | 0.06 | 1.2 ×4 | 1.0139 | none | 916–990 |
| bad / **off** | as-sent, clean | 0 | 2.051 | yes | 28.61° | 0 | 1.2 ×4 | **0.8966** | 0 floor, 5 comfort | 37–40 |
| good / active | as-sent, clean | same as good / on | | | | | | | none; traced mode `active`, ok, no warning | 846–901 |
| bad / active | as-sent, clean | same as bad / on | | | | | | | none; traced `active`, ok, no warning | 945–1350 |

Before vs after Phase 1:
- Metrics are **identical** at T2, T4, T5 and T3 (JSON compared ignoring timings and new trace fields).
- The `on` vs `on-gate-off` test asserts the same final scene JSON and the same warnings.
- The T3 `on-context` cases (`t3-exact7.json`) give the same final metrics as the same cases without context. Expected, because the scripted answers do not react to `now`.

The gate columns use the gate's own measures, not the bench's:
- `focalDistance` is viewer front centre to screen front (1.43 m), where the bench measures footprint to footprint (1.4675 m).
- `chairPullout` is the generator's `chairPulloutM` (0.55 m), where the bench uses a centre-line ray (0.24–0.26 m).
- Both fail their floor. The numbers are not comparable.

In the bad / active case the rank-0 "today" was rejected (`seating.sightLine` + `zones.separation`), the joint-zoning layout passed, and the final gate was ok [T].

Observed layouts, unchanged by Phase 1:
- good on: dining moves 0.35 m north, sofa floats to x = 2.04, TV unit on the east wall.
- good off: TV unit on the west wall, table (3.88, 3.13) with chairs against the east wall.
- bad on: dining and living swap ends, TV on the door wall (z 0.23).
- bad off: sofa and TV unit move to the east side.

### 9.2 Parser cases (exact-7 parser block) [T]

| Raw answer | Before | After (T2) |
|---|---|---|
| `{a6, zone:'z-left'}` + `{a6, facing:'a7'}` | sofa `{zone}`, dropped `[DUPLICATE]`, facing lost | `{zone:'z-left', facing:'a7'}`, nothing dropped or trimmed |
| reversed order | `{facing}` only | `{facing, zone}` |
| 013a `{against 2, centeredOn zone}` + `{facing}` | facing lost | all three kept |
| glued string `"z-nw','facing':'a7"` | already repaired (zone + facing) | unchanged |

### 9.3 TV-dining, checklist and other benches (flags on, shadow gate) [T]

| Spec | Baseline | After T2 | After T4 | After T5 shadow | T5 active | After T3 | Final (orchestrator) |
|---|---|---|---|---|---|---|---|
| tv-dining-rearrange | 5/5 | 5/5 | 5/5 | 5/5 | 5/5 | 6/6 (+1 seatingIntent test) | 6/6 |
| tv-dining-bad-start | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 | 3/3 |
| presentation-checklist | 65 + 3 xfail | not run | 65 + 3 | 65 + 3 | 65 + 3 | not run | 65 + 3 |
| seating-quality | 7/7 | not run | 7/7 | 7/7 | not run | not run | 7/7 |
| place-card-mixed / mixed-zoning / lone-sofa-mixed / no-item-lost | 7/7, 2/2, 2/2, 3/3 | not run | 7/7, 2/2 | 7/7, 2/2, 2/2, 3/3 | not run | not run | 7/7, 2/2, 2/2, 3/3 |
| design-rules-c | 6 passed, 1 failed (a-capture-1) | not run | same | not run | not run | not run | 6 passed, 1 failed (same a-capture-1) |
| dining-serving | 14/14 | not run | not run | not run (broken by the new trace field, see 10.2) | not run | not run | 14/14 after the test fix |
| exact-scenario-7 | 81 + 11 xfail (92) | 84 + 8 (92) | 84 + 8 | 110 + 8 (118) | 102 + 8 (110)* | 114 + 8 (122) | 114 + 8 (122) |

\* The T5 report says "110/8" for the active run. The log `t5/exact7-active.log` says `102 passed | 8 expected fail (110)`. The shell-armed run skips the shadow-specific gate tests (`SHELL_ACTIVE`). I used the log numbers.

Checklist: no `it.fails` flipped at any stage. The three known gaps remain: cl-4 "dining group ≥ 0.9 m from the sofa", cl-6 "bed has 0.5 m free on both long sides", cl-9 "sofa has 1.5 m of room in front".

Runs of these benches with the flags unset in the shell carry no evidence (P3). Only exact-scenario-7 measures the code default.

### 9.4 Per-task test counts

| Task | Tests |
|---|---|
| T1 | exact-scenario-7: 81 passed + 11 xfail, deterministic over 3 runs |
| T2 | +8 stages tests ("several objects for one item are merged"); 2 rewritten (old duplicate test, `pipeline.spec` count-2 test); E10c code list; 3 exact-7 parser `it.fails` flipped to `it` |
| T3 | web: `ai.api.test`, `ai.store.test`, `DesignCards.test` (`it.each` conversation/tv/auto/absent), `useChatPlacement.test`; api: `propose.dto.spec`, `input-hash.spec`, `propose.service.spec`, `room-summary.spec` (currentPoseRow), `seating-group.spec` (line only on request, flag reader), `pipeline.spec` D3 (flag on/off); bench: `tv-dining-rearrange` +1, exact-7 +4 (context block) |
| T4 | `designStandards.test.ts` 20; `rugCoversSeats.test.ts` 4 oversize tests rewritten (13/13) |
| T5 | `functionalQuality.test.ts` 20; `pipeline-quality.spec.ts` 7; exact-7 +26 (8 verdict, 8 parity, 2 shadow-equals-gate-off, 8 active); `living-guard.spec` parity; `targeted-move.spec` +1; web `AiSheet.test`, `useChatPlacement.test` |

Net effect on the unit counts (orchestrator, 10.5): api `src/ai` 2075 → 2101 (+26); web AI subset 496 → 505 (+9).

---

## 10. Test results (including failures)

All task-agent runs used one command at a time with `--maxWorkers=1 --no-file-parallelism`, foreground, no dev servers and no database. The orchestrator's final runs used default workers. The relations LLM is `FakeAi` in every run.

### 10.1 Baseline (T1) [T]
- scene-engine: 320 files passed + 1 skipped; 8206 tests passed + 1 skipped (61 s). api `src/ai`: 105 files, 2075 passed (22 s). web (assistant, chat placement, ai, ai-panel): 27 files, 496 passed (6 s).
- tsc: scene-engine 0 errors; api 0 errors; web `tsc --noEmit -p tsconfig.json` checks nothing (`"files": []`), so the real check `tsc -p tsconfig.app.json --noEmit` was run: 0 errors. The repo's own `typecheck` script (`tsc -b --noEmit && tsc -p tsconfig.e2e.json --noEmit`) was **not** run.
- 18 placement-bench files, flags on: all green **except design-rules-c a-capture-1** (pre-existing). The error is `TypeError: Cannot read properties of undefined (reading 'room')` in `worldFor` (`scenes.ts:46`): the scene lookup returns undefined. Not caused by Phase 1; the cause was not investigated [N].

### 10.2 Per task and failures observed during the work

| Task | Result |
|---|---|
| T2 | stages 89 passed (snapshot unchanged); ai17b-chunks 20; pipeline.spec 183 (after updating one test); ai-parse-diagnostics 8; relation-chunks 12; exact-7 84 + 8 xfail; tv-dining 5 + 3; api tsc clean. **Expected failures during the work:** the old "duplicate keeps first" test and the `pipeline.spec` count-2 test failed against the new behaviour and were rewritten as designed. |
| T4 | scene-engine tsc 0; designStandards 20/20; rugCoversSeats 13/13 (**exactly the 4 C2a oversize tests failed before the B1 update**, as predicted); seatingArchetypes + diningArchetypes + bedroomScoring 59/59; `rules/` 130 passed + 1 skipped; quality, e9b–e9d, noLoss, itemDims.guard 129/129; livingPair, ai18, ai19, ai14, diningServing 78/78; `pnpm build` ok; api tsc 0; living-guard, seating-group, seating-gate, mixed-groups-gate 39/39. |
| T5 | scene-engine tsc 0, build ok; functionalQuality 20/20; engine group 61/61; modes + evaluate 24/24; api tsc 0 (covers `test/` and the new specs); pipeline, pipeline-quality, mixed-groups-gate, seating-gate, living-guard, targeted-move: 6 files 233/233; seating-group 14/14; web app tsc 0; AiSheet + useChatPlacement 161/161; `src/i18n` 15/15. The T5 agent did not run `itemDims.guard.test.ts` or `dining-serving`, so the two failures below were only found by the orchestrator's full run. |
| T3 | api tsc clean; web app tsc clean; api stages, ai17b-chunks, room-summary, seating-group, input-hash, propose.dto, propose.service: 193 passed (7 files); pipeline, pipeline-quality, targeted-move: 209 passed (3 files); config design-flags-guard + env.schema: 39 passed; web DesignCards, useChatPlacement, ai.api, ai.store, ai-panel.store, AiSheet, AiPanel: 265 passed (7 files); bench exact-7 114 + 8 xfail, tv-dining-bad-start 3/3, tv-dining-rearrange 6/6. |

Failures found by the orchestrator's final full run (all test-side; none is a layout behaviour change):
1. `itemDims.guard` (scene-engine): flagged the new product lookup in `functionalQuality.ts` (`ctx.products.get(p.item.productId)?.anchorType`). Fixed by adding it to the reviewed ALLOWED list with a reason (reads `anchorType` only, not a size). Both guard files now pass 5/5.
2. `buildingPerfProxies` stress tripwire (scene-engine): 1537 ms vs the 1500 ms limit under full parallel load. It passes when re-run alone. The test is timing-sensitive and was not changed by Phase 1.
3. `dining-serving` "shadow and off change nothing" (placement-bench): compared the seating trace byte for byte, and shadow mode now adds the trace-only `qualityShadow` field. Fixed in the test (see section 3, orchestrator fixes). Now 14/14.

### 10.3 Known gaps still failing or expected-failing [T]
- exact-7: 8 `it.fails` (good flags-off × 2 relation variants × 3 checks = 6; bad flags-off × 2 × 1 check = 2).
- presentation-checklist: 3 `it.fails` (cl-4, cl-6, cl-9).
- design-rules-c a-capture-1: 1 real failure, pre-existing (identical to baseline).

### 10.4 Not run
- The placement-bench full runner `apps/api/test/placement-bench/run.ts` was never run by any task or by the orchestrator.
- `apps/web/tsconfig.e2e.json` typecheck and the repo's own `typecheck` script (`tsc -b`) were not run.
- No unit test exists for the `mixedGroupsGate` `DINING_BELOW_FLOOR` code; the active benches never produced it.
- place-card-mixed, mixed-zoning, lone-sofa-mixed and seating-quality were not run with the `quality.floor:active` override (their final-run results above are shadow mode).
- `bed.*` gate rules are only unit-tested, not benched.
- No live LLM test, no HTTP end-to-end, no browser test.

### 10.5 Final full suite (orchestrator, 2026-12-01, run once, default workers; bench flags `AI_SEATING_GROUPS=true AI_DESIGN_RULES=active`)

**Type checks, all 0 errors:**
- tsc scene-engine
- tsc apps/api
- tsc apps/web (`tsconfig.app.json`)
- scene-engine build ok

**Unit suites:**
- scene-engine full: **8244 passed, 2 failed, 1 skipped (8247).**
  - Failure 1: `itemDims.guard`, fixed with a reviewed allow-list entry (above).
  - Failure 2: `buildingPerfProxies` stress tripwire, 1537 ms vs 1500 ms under full parallel load; passes alone; not changed by Phase 1.
  - After the fix both files pass 5/5.
- apps/api `src/ai`: **2101/2101** (baseline 2075). apps/api full: **4701/4701** across 281 files.
- apps/web full: **7043 passed, 3 skipped (7046).** Web AI subset: **505/505** (baseline 496).

**Placement bench, all 19 spec files:**
- Green: bench 9, d2 1, exact-scenario-7 114 + 8 expected fail (122), lone-sofa-mixed 2, mixed-zoning 2, no-item-lost-by-rule 3, place-card-mixed 7, presentation-checklist 65 + 3 expected fail, scenes-ai31 26, seating-attempts 6, seating-quality 7, step2 6, step3b 6, step3c 3, trace 5, tv-dining-bad-start 3, tv-dining-rearrange 6.
- design-rules-c: 6 passed, 1 failed. This is the pre-existing a-capture-1 TypeError "reading 'room'", the same as baseline.
- dining-serving: 1 failed, 13 passed in the first run. The test "shadow and off change nothing" compared the seating trace byte for byte, and shadow mode now adds the trace-only `qualityShadow` field. Fixed in the test by stripping `qualityShadow` before comparing (`apps/api/test/placement-bench/dining-serving.spec.ts` ~line 64, with a comment). Now 14/14. A test change, not a behaviour change.

The two non-pre-existing red results of the first full run were therefore the `itemDims.guard` allow-list and the `dining-serving` trace comparison. The `buildingPerfProxies` failure is a load-dependent timing flake. All three are resolved or explained; the only remaining red test is the pre-existing a-capture-1.

---

## 11. Performance impact

| Measure | Value | Source |
|---|---|---|
| Functional gate evaluation (geometric passed in) | 0.06–0.28 ms | [T] exact-7: traced `metrics.ms` 0.069–0.242, bench `functionalMs` 0.058–0.276 |
| Bench-side evaluation including `validateScene` | 2.8–3.6 ms | [T] exact-7 `totalMs` |
| Evaluations per proposal | about 3–5 in the mixed route (final + baseline once + up to 3 per loop + joint pairs); design bound ≤ 10 | [T]/[C] |
| Bed rules (`evaluateBedroomLayout`) | design estimate 10–40 ms, only with exactly one bed in scope | **[N] not measured** |
| Solve, flags on | baseline 835–945 ms (n=4); T2 816–936; T4 857–952; T5 shadow 855–1019 (n=10); T5 active 846–1350 (n=10); gate-off control 846–999; T3 context 894–1006 | [T] exact-7 `solveMs`; single machine, no controlled benchmark, and the gate-off control overlaps the shadow range |
| Solve, flags off | 36–41 ms at every stage | [T] |
| Extra solve in active mode | one extra ghost solve, only when active and something was floor-rejected in the mixed route | [C] |
| Merge | negligible (one pass over at most 12 keys per later object) | [C] |
| Prompt size with `AI_RELATIONS_CONTEXT` | ~+80 tokens once per request (cached) and ~14–20 tokens per moved row | [C] T3 string measurement |
| Perf tripwire under load | `buildingPerfProxies` measured 1537 ms vs a 1500 ms limit in the full parallel run; passes alone; it measures building proxies, not the gate | [T] orchestrator run |

The gate cost is far below the noise of the solve and far below the 80 s deadline and 8 s solver reserve. No production latency was measured [N].

---

## 12. Remaining limitations and unresolved issues

**Layout defects still present (measured, reported by the gate, not fixed):**
- Flags-off good start: sofa-to-TV 1.47 m, chair pull-out 0.24–0.26 m, living-dining 0.24 m, TV unit moved wall. These are the 6 of the 8 exact-7 `it.fails` for the good start [T].
- Presentation checklist cl-4, cl-6, cl-9 [T].
- Bad start with flags off: living-dining 0.8966 m, 3 mm under 0.9 (comfort only; the gate floor is 0.6) [T].
- The good start sits 3.69 m from the TV, which cannot satisfy 1.5–3.5 in a 5.0 m room. "Preserving a good layout" is therefore not testable on this fixture [T].
- The pre-existing red test `design-rules-c` a-capture-1 [T].

**Evidence limits:**
- **Only deterministic engine tests and captured-LLM replays were run. There is no live-LLM end-to-end run for any Phase 1 change.** Whether the merge, `now` or `seatingIntent` change real layouts is not verified.
- Neither the merge nor the active gate changed a single bench layout. The gate's fall-through is tested only with synthetic candidates in the single-group route [T].
- The `mixedGroupsGate` active `DINING_BELOW_FLOOR` path has no unit test [N].
- The gate's bed rules were not benched [N].
- Whether the model uses `now` well is unmeasured. A live-model arm is needed before enabling the flag.

**Gate semantics to know** (T5 deviations, [C]):
- With several seating groups resolving to one TV with no edge, only the best-facing group is held to the focal floors.
- `focalDistance` and `sightLine` apply in tv intent only. Conversation intent has only the 60° anchor floor. The coffee "along" test uses the anchor's axis (legacy semantics, for parity).
- Every armchair in the room joins the largest seating group (`detectGroups`), so a stray reading armchair can fail `seatFacesAway` / `coffeeGap` and, in active mode, reject a candidate.
- `support.surface` is strict: any SURFACE-catalogued product on FLOOR fails, even where `allowedAnchors` includes FLOOR.
- Bed rules run only when the bed is in scope. In place mode with an existing bed, a new nightstand is not judged.
- In the active mixed gate, commits rejected inside joint zoning are not least-bad options.
- The `mixedGroupsGate` `quality` parameter defaults to `qualityOff()`.

**Owner decisions still open:**
1. **Default chair pose: tucked (solver, centre 0.1 m outside the edge) vs pulled out (generator, edge 0.06 m).**
2. **Chat-place group gap 0.45 vs zone separation 0.9.**
3. **TV band clipping (B4)** for large or small TVs.
4. **Guard chair-facing fix (B3).**
5. **Whether to enable `quality.floor:active`**, in which environments, and the final wording of `LAYOUT_QUALITY_FLOOR`.
6. **Whether to enable `AI_RELATIONS_CONTEXT`** (needs a live-LLM A/B first).
7. Window reachability policy (audit P2-7) and the unmoved-rug generator disable are unchanged and remain owner decisions.

---

## 13. Potential regressions and compatibility concerns

| Change | Risk | Mitigation / status |
|---|---|---|
| **`DUPLICATE` removed from `DROP_CODES`** | Anything matching stored `drop:DUPLICATE` against `DROP_CODES` no longer recognises old logs. `ai-parse-diagnostics` builds its regex from `DROP_CODES` and applies it to live errors only. | [C] no other code in apps/api or packages referenced the relation `DUPLICATE` code (other `DUPLICATE` strings are unrelated domains). The `stages.spec.ts.snap` provider-schema snapshot is unchanged. |
| **`RELATION_TRIMMED` now visible on conflicts** | Where a split object used to be dropped silently, a real field conflict now raises `RELATION_TRIMMED` with itemIds in the response, so a user may see a warning that never appeared before. `RELATION_DROPPED` is no longer raised for split objects. | Intended. [N] frequency in production. |
| **Merged relations change live layouts** | An item the model split across objects now keeps more constraints (e.g. `facing`). The repair parser uses the same tolerant parser, so repair answers merge too. | Unflagged by decision. Bench layouts unchanged. [N] live effect. |
| **New trace fields** | `ProposalTrace.quality?` on `hard-check`, and `seating.qualityShadow` whenever the gate is on (shadow included). Any consumer or test that compares traces byte for byte must ignore them. | **This already broke one test:** `dining-serving.spec.ts` "shadow and off change nothing" compared the seating trace byte for byte and failed in the orchestrator's full run; fixed in the test by stripping `qualityShadow` (a test change, not a behaviour change). `qualityTrace` drops `message` (`captureSafe` redacts `message` keys). Other trace consumers (observers, replay or capture tooling outside the test suite) were not audited [N]. |
| **New product lookup in `functionalQuality.ts` trips the `itemDims.guard` rule** | The repo guard test forbids reading product dimensions outside reviewed sites. The gate reads `anchorType` of a product. | Added to the reviewed ALLOWED list in `itemDims.guard.test.ts` with a reason (anchorType only, not a size); guard passes 5/5. Any future gate rule that reads dims must go through `itemDims` or be reviewed the same way. |
| **Timing-sensitive perf tripwire** | `buildingPerfProxies` failed at 1537 ms vs 1500 ms under full parallel load; it passes alone. Not changed by Phase 1, but any extra CPU in the same worker pool makes it flakier. | [T] passes alone; treat as load flake. Do not read it as a Phase 1 regression without a repeat under controlled load. |
| **New warning code `LAYOUT_QUALITY_FLOOR`** | Emitted only in active mode. The schema allows any string; the web ignores unknown codes unless handled. | Handled in `AiReview` and the chat-place notice. |
| **Web i18n** | Two new keys in EN and TR. | `src/i18n` suite 15/15 [T]. The TR wording uses informal "isteyebilirsin". |
| **Exported constants get literal types** | `as const` makes e.g. `LONE_ZONE_CLEAR_M` type `0.9`. | tsc clean in engine, api and web app config [T]. |
| **B1 rug report change** | `rugOversizeM`, fit/carry metrics, the advised size cap and the explain text change. | Report-only; cost unchanged; only the rule and its tests read the metrics [C]. |
| **Moved helpers** | `segmentHitsConvex` (living-guard → engine geometry, re-exported) and `chairPulloutM` (extracted, same loop). | Parity tests [T]. |
| **`.env.example` has `AI_DESIGN_RULES=shadow` and the owner dev `.env` is `active`** | The gate now evaluates in shadow there: extra trace data and 0.06–0.3 ms per evaluation, no decision change. | By design. |
| **Active mode: least-bad rescue** | A result can ship with the `QUALITY_FLOOR_LEAST_BAD` note and the warning. One extra ghost solve in the mixed route. | Not enabled by default. |
| **Prompt prefix with `AI_RELATIONS_CONTEXT`** | The prefix text changes, so the first call is a cache miss. | Off: unchanged, hash pin holds [T]. |
| **api specs resolve the engine from `dist`** | A stale `packages/scene-engine/dist` makes api specs fail or pass wrongly after engine changes (`chairPulloutM`, `backWallIndex`, gate exports). | Rebuild with `pnpm --filter @keyif/scene-engine build` before running api specs. |
| **Everything sits on a large uncommitted AI-31 tree** | 81+ tracked files differ from HEAD, so a reviewer cannot read Phase 1 from `git diff` alone. | Section 4 gives the split; the snapshot patch is in the scratch folder. |

---

## 14. Readiness assessment for Phase 2

**Ready (verified):**
- One numeric vocabulary (`DESIGN_STANDARDS` with tiers) that a relationship template can reference instead of inventing constants [C].
- One pass/fail layer with typed, evidence-carrying violations and scope/baseline semantics that already encode "good input stays good, bad input improves" [C][T].
- The gate is wired into all routes, is non-intrusive by default, and has parity with the legacy guard [T]. A per-proposal `ArrangeIntent` exists [C].
- A bench that measures the code default and records metrics as JSON for before/after comparison [T].
- A lossless relations interface (merge), an opt-in current-pose context, and `seatingIntent` end to end, so a template stage that consumes LLM relations has less to compensate for [C][T].
- Full suites are green apart from the one pre-existing red test (section 10.5) [T].

**Not ready or blockers for treating Phase 2 as low risk:**
- Gate rules are **imperative blocks** in `rawViolations`, keyed by a closed `QualityRuleId` union and by `GroupType = 'seating' | 'dining' | 'bed' | 'desk'`. Adding a relationship means editing the gate, not adding data. Group detection still relies on slug tables (`SOFAS`, `ARMCHAIRS`, `DINING_TABLES`, and others) [C].
- Some tiers still disagree pending owner decisions (C1, C5, C6). A template model must pick one or keep tiers [C].
- No evidence that active enforcement improves any real scene. Only one scenario family exercises it [T].
- No live-LLM evidence for anything, so the LLM role (intent vs micro-relations) is untested [N].
- Engine suite time is high (61 s full, and a perf tripwire is already marginal under parallel load), so Phase 2 benches should keep the per-spec pattern.
- Trace shape changes can break byte-for-byte comparisons (the `dining-serving` case); Phase 2 should add trace fields the same trace-only way and keep a stripping helper in tests.

Assessment: **the interfaces are ready to be extended; the layouts are not yet better.** Phase 2 can start on the data model without waiting for owner decisions, provided it runs in shadow mode and uses exact-scenario-7 and the checklist for before/after.

---

## 15. Recommended interfaces and extension points for the Spatial Relationship Graph

Current extension seams [C]:
- `QualityViolation.ruleId` (closed union `QUALITY_RULE_IDS`) and `evidence.limit` (`number | Range`).
- `DESIGN_STANDARDS` (nested tiers).
- `detectGroups(entities, products, relations)` returning `LayoutGroup { type, anchor, members: { id, role, viaEdge }[] }`.
- `ArrangeIntent { mode, scopeIds, lockedIds, baseline, referenceId? }`.
- `QualityContext.relations`.

The sketches below are **proposals, not implemented code**.

### 15.1 Relationship templates (data referencing DS)
```ts
type RoleId = 'seat' | 'focal' | 'table' | 'surface' | 'rug' | 'storage' | 'bedHead' | 'nightstand' | string;  // from category + dims; slug is one input
interface RoleSelector { role: RoleId; within?: 'group' | 'room'; where?: (p: Piece) => boolean }

interface RelationshipTemplate {
  id: string;                                   // e.g. 'faces(seat,focal)'
  from: RoleSelector; to: RoleSelector;
  measure: 'edgeGap' | 'centreDistance' | 'facingAngle' | 'alongAxis' | 'sightLine' | 'separation' | 'clearance';
  tierRef: string;                              // dotted path into DESIGN_STANDARDS, e.g. 'tvViewing.distanceM'; never literals
  scale?: 'absolute' | { per: 'focalWidth' | 'diagonal'; factor: number };
  severityOf: (value: number) => QualitySeverity;           // hard/floor -> 'floor', preferred -> 'comfort'
  derive: { anchors?: true; cost?: true; floor?: true };    // what generation, scoring and the gate take from the template
  modes?: ReadonlyArray<'tv' | 'conversation'>;             // today: focalDistance and sightLine only in tv intent
}
```
`DESIGN_STANDARDS` gets a sibling `RELATIONSHIPS: Record<TemplateId, RelationshipTemplate>`; the numeric tiers stay the single source.

### 15.2 QualityViolation (additive, so traces, the web warning and `compareLayoutQuality` keep working)
```ts
interface QualityViolation {
  ruleId: QualityRuleId | TemplateRuleId;       // widen the closed union to template ids
  severity: QualitySeverity; itemIds: string[];
  evidence: { measured: number; limit: number | Range; unit: QualityUnit };
  status?: 'new' | 'worse' | 'preexisting' | 'outOfScope'; message?: string;
  // new, optional:
  templateId?: string;                          // which template produced it
  roles?: { from: string; to: string };         // item ids bound to the template roles
  groupId?: string;                             // connected component of satisfied templates
  edge?: { from: string; to: string };         // the graph edge, so a repair can target it
}
```
Migration path:
1. Re-express each of the 12 current rules as a template (`seating.focalFacing` as `facingAngle(seat→focal)`, `dining.chairTucked` as `edgeGap(seat→table)`, `zones.separation` as `separation(group, group)`).
2. Run old and new evaluators in shadow.
3. Assert identical violations on the exact-7 scenes and the 10 living-guard fixtures. This is the same parity technique T5 used against `livingFloorCheck`.

### 15.3 DESIGN_STANDARDS
Add tiers per template and a machine-readable tier descriptor stating which tier maps to which severity. Keep the C4/C5 lesson: a template declares its `measure`, and two templates with different measures never share a numeric field.

### 15.4 detectGroups
Today groups come from relation edges first, then kind tables. Extension: replace the fixed `GroupType` set with **connected components of satisfied templates**.
```ts
interface RelationshipEdge { templateId: string; from: string; to: string; satisfied: boolean; value: number; tier: QualitySeverity | 'ok' }
interface RelationshipGraph {
  nodes: Map<string, { itemId: string; roles: RoleId[] }>;
  edges: RelationshipEdge[];
  groups: { id: string; anchor: string; members: string[]; kind: string }[];
}
function buildGraph(entities: readonly GroupEntity[], products: ReadonlyMap<string, ProductDims>,
                    relations: readonly LayoutRelation[], templates: readonly RelationshipTemplate[]): RelationshipGraph;
const detectGroups = (/* same args */) => toLayoutGroups(buildGraph(/* ... */));   // adapter: current callers keep their result
```
Keep `GroupMember.viaEdge` semantics so LLM-given relations stay a first-class edge source. Roles come from category plus dimensional attributes (has a seat front, is a focal, is a surface, needs approach depth), with the slug as one input. Any new product lookup for roles must go through the reviewed `itemDims` path (see the `itemDims.guard` note in section 13). This also removes the "every armchair joins the largest group" behaviour listed in section 12.

### 15.5 ArrangeIntent (new optional fields, existing fields untouched)
```ts
interface ArrangeIntent {
  mode: ArrangeMode; scopeIds: ReadonlySet<string>; lockedIds: ReadonlySet<string>; baseline: SceneDocument; referenceId?: string;
  preserve?: 'keep-good' | 'improve';                                    // the design's input.verdict that Phase 1 did not store
  templates?: { enable?: string[]; weight?: Record<string, number> };     // "conversation layout", "keep the bed where it is"
  zones?: { tvWall?: number; diningNearKitchen?: boolean };              // LLM chooses intent, engine chooses geometry
  seatingIntent?: 'tv' | 'conversation';                                 // today on QualityRun; belongs on the intent
}
```
`qualityModeOf(intent)` stays the single mapping to the gate's scope mode.

### 15.6 Hook points
- `QualityRun.evaluate` already memoises per scene and owns the baseline. A graph evaluator can be a second implementation behind the same `LayoutQualityReport`, so every route integration in 8.4 keeps working unchanged.
- `leastBad` and `compareLayoutQuality` already rank by `floorCount`, `floorExcess`, `comfortCount`. A normalised whole-layout objective can extend `metrics` with a weighted template-satisfaction term without breaking the lexicographic order.
- The relations merge (`mergeInto`) is where a widened LLM relation vocabulary lands: a new key plus its refinement test.
- Risk: templates must keep measures separate and tiers explicit. Do not collapse C5's three chair-tuck measures into one number without the owner decision.