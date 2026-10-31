# AI-07 E10 — Slot priority and essentials in the layout solver

Status: implementation specification only, 2026-10-31, at `feature/ai-assistant` `15f8b458` (E9b-E9e and E9g accepted). Revised
after `AI-07-E10-spec-review.md` (approve with changes; findings 1-16 and Q1-Q12 folded in, section 11) and the orchestrator's
decisions on it. Input: `AI-07-E10-design-memo.md` and its owner answers. Writing this file adds no code, dependency, migration,
commit or paid call. Every file:line reference was re-read in this worktree on 2026-10-31. A symbol marked **new** does not
exist yet.

The rule is unchanged: **Haiku decides, code executes.** Everything E10 adds to `packages/scene-engine/src/layout` is pure and
deterministic (no DB, clock, randomness or LLM) and **order-independent**: a result never depends on the order of `requests`,
relation items or the product map (ties break by item id). The only Haiku-facing change is one brief prompt sentence (E10e).

## 1. Problem

The E9 judge round 2 (`AI-07-E9-judge.md`, 98 pairs on `e9c0-hs`) reproduced a placement gain of +0.18 but missed the 6.4
targets: CRAMPED 15 → 15, MISSING_ESSENTIAL 51 → 53. The solver has no idea which items matter: the API knows each instance's
slot priority and must-have flag (`Instance.priority`/`keep`, `apps/api/src/ai/propose/pipeline.ts:204-210`, set at `:701`)
and uses them only for the pre-A5 density drop (`:748-753`); `LayoutRequest` (`packages/scene-engine/src/layout/types.ts:6-12`)
carries neither. The no-loss retry therefore stands in with structural rules (roots never traded, `gain >= 2 * dropped`,
`solve.ts:382-397`, `:478-506`). Memo findings that shape the plan:

1. Brief `mustHave` is not the eval's `essentials`: core 82% of essentials are `mustHave`, hard suite only 46%. A
   priority-aware solver protects only what the brief marks; c34 (`gardirop` p3-4 `mustHave:false`) needs the brief lever (E10e).
2. Priority changes which items survive, not how crowded a room is; CRAMPED moves only if optional floor items yield (E10d).
3. c04 (mini bathroom) fails in the relations stage before the solver (`RETRIES_EXHAUSTED`, three runs), separately fixable.

## 2. Scope

In: the c04 relations fix with value-free issue logging (E10c); an optional importance contract on `LayoutRequest` (E10a1);
replay tooling and a frozen brief index (E10a2); a keep rule that trades only for essentials, and a displacement retry (E10b);
an optional-item yield post-pass reported as `ROOM_FULL` (E10d); the brief prompt lever (E10e); three-arm judge tooling (J0);
judge rounds 3 and (conditionally required) 4.

Out: any A5 relations prompt or schema change (memo 5 fix (4) stays a later lever); the c32 relations failure (needs the E10c
logs first); a second placement band (memo "E10c if E10b is not enough", renamed **E10f, contingent**, section 8); catalogue
content; `validateScene`, the web editor and `apps/mobile`; the judge rubric and renderer (`rubric.v1`, `render.v2`); any DB
schema or migration; eval essentials as a solver input (they stay measurement only); E9g headboard simulation in
`density-sim.ts` (Q7).

## 3. Shared definitions (land with E10a1)

### 3.1 Importance of a request

- **New** optional fields on `LayoutRequest`: `priority?: number` (integer 0-5, higher is more important, the brief scale of
  `stages/brief.ts:123`) and `essential?: boolean`. `RequestSchema` (`solve.ts:70-78`, strict) gains
  `priority: z.number().int().min(0).max(5).optional()` and `essential: z.boolean().optional()`; anything else still fails
  `INVALID_DOCUMENT`.
- **Presence:** an input *has importance* when at least one request carries `priority` or `essential`. Without importance every
  E10 rule is off, the solve is exactly E9, and the **new** `search.displaceRetry`/`search.yielded` fields are absent (so the
  byte-identical gate, 4.8, holds).
- **Partial presence:** with importance, a missing `priority` reads as 5 and a missing `essential` as `true` (conservative: an
  unknown item is never traded or yielded). One **new** pure helper `importanceOf(input): Map<itemId, { priority; essential }>`
  in **new** `layout/importance.ts`; every E10 rule reads it, nothing reads the raw fields.
- **Essential (API):** `essential = inst.keep || !!inst.moved` (must-have, pinned slot, pinned product, moved item). In the eval
  (`pinned: []`, `allowMoveManual: false`, `AI-07-eval.md:93`) this is exactly the brief's `mustHave`.

### 3.2 Keep rule (E10b; review finding 2)

`essentialPlaced(r)` = essential requests placed in `r`. `E9rule(first, candidate)` = today's
`gain > 0 && gain >= 2 * dropped && keepsRoots(input, candidate, first)` with the side-on cap `<= gain + 1`
(`solve.ts:382-397`). With importance, **new** `keepWithImportance(input, first, candidate)` is:

```
keepsEssentials(first, candidate) && !vetoDrift(first, candidate) &&
  (essentialPlaced(candidate) > essentialPlaced(first)
     ? namedSideOn(candidate) - namedSideOn(first) <= added + 1   // essential branch
     : E9rule(first, candidate))                                   // otherwise exactly E9
```

- `keepsEssentials`: every essential `first` places (any anchor) is placed in `candidate`.
- `added`: items `candidate` places that `first` does not (Q3).
- `vetoDrift`: an **essential** model point-relation item (`pinnedDrift`, `solve.ts:510`) dropped or drifting > 0.3 m always
  vetoes. A **non-essential** one may be dropped (owner decision 3) or drift > 0.3 m (Q2) only in the essential branch; in the
  E9 branch today's `pinnedDrift(…, true)` applies unchanged.

So a trade of non-essential items for non-essential items is judged by the E9 rule (2-for-1, roots kept); only a gain in
essentials lifts it. `counts(r) = [essential, p5, p4, p3, p2, p1, p0, total]` and the lexicographic `better` stay as
**reporting** helpers (replay trades, 4.3 metrics), not as the keep rule. `keepWithImportance`, `hasImportance`, `importanceOf`,
`counts` and `better` are exported from `layout/index.ts`, and so from the package index, because the API imports only
`@keyif/scene-engine` (finding 5); `keepNoLossRetry` and `pinnedDrift` stay test-only.

### 3.3 Yieldable item (E10d)

A placed request that is not essential, has `priority <= YIELD_OPTIONS.maxPriority` (T, section 4.5), is FLOOR-anchored, is not
a rug (the same rug predicate as `layoutFloorObstacles`, `solve.ts:114-140`), is not a light fixture (a product with
`input.fixtures.get(productId)?.fixtureType !== 'NONE'` never yields; `lambader` changes lighting, which is no BLOCK, finding 12),
and is not an existing scene item. SURFACE, WALL and CEILING items never yield on their own.

## 4. Parts (each one commit after review, replayed first)

Order (orchestrator, 2026-10-31): **E10c + P0 → E10a1 → E10a2 → E10b → E10d → P1 → E10e + P2 → J0 → round 3 → round 4 (if
required)**. J0 depends only on E10a2 and may be built earlier.

All $0 measurement uses `apps/api/test/live/eval/layout-replay.ts` after `pnpm --filter @keyif/scene-engine build` (the API reads
the package `dist`, `layout-replay.ts:17`), with `--out` in the scratchpad. Corpora:

- `e9e-ta e9e-tb e9e-v e9e-hs` (495 inputs, headSha `f038d133`, clean diff; `git diff --stat f038d133 15f8b458 --
  packages/scene-engine` is empty): **primary**. Their captured results are exactly the current solver, so the captured arm *is*
  the E9 arm. The pre-A5 density drop was already applied in the pipeline: no `--density`. They predate E9g (finding 13).
- `e9c0-*` (E8 captures, 497 inputs): **judge inputs**; the E9 arm is the working tree without `--importance`, with `--density`.

### 4.1 E10c — c04 relations fix and value-free issue logging (first; with P0)

Evidence (memo 5): `e9b-hs` c04|2, `e9d-hs` c04|2, `e9e-hs` c04|3 fail both relations calls with `invalid_output`. c04 sends one
A5 item (a CEILING `plafonyer`; seven bathroom categories `NO_MATCH`), so the usability floor is `ceil(1 * 0.5) = 1`
(`stages/relations.ts:188-191`). Hypothesis (unconfirmed): the model writes `above` a missing alias or itself, the tolerant
parser trims it (`UNKNOWN_REF`/`SELF_REF`, `:139-178`), the item is bare with sent content, so unusable → throw → retry → same
→ `RETRIES_EXHAUSTED` (`stage-runner.ts:150-152`). The value-free issue list already exists (`AiInvalidOutputError.issues`,
`ai.client.ts:166-183`, logged at `:182`) but never reaches `cells.jsonl`; carrying it there is enough for the diagnosis, and
the new trim codes refine it (finding 10).

Changes:
1. **Eval record.** `AiCallRecord` (`ai.types.ts:67`) gains optional `issues?: readonly string[]`, passed by `ai.client.ts:190-193`
   on `invalid_output` (Q4). `AiUsageService.record` (`ai-usage.service.ts:86`) never persists it (no column, no migration;
   asserted by a spec). `RecordingUsage` (`test/live/live-support.ts:25-31`) keeps it; `score.ts:227` copies it into
   `stageCosts[].issues`; `cell-types.ts:69` type.
2. **Value-free trim codes.** The parser throws **new** `RelationsUnusableError` (message unchanged, `'relations unusable'`, so
   `PARSE_FAILURE_MESSAGES`, `ai-parse-diagnostics.ts:10-15`, still matches) carrying a sorted, de-duplicated list from a closed
   vocabulary: `trim:<field>:<DropCode>` (field ∈ `RELATION_KEYS`, `relations.ts:88`; code ∈ `DropCode`, `:62`),
   `drop:<DropCode>`, `forgotten`. `parseFailureIssues` (`:38-47`) appends them as `$:relations:<entry>`, capped by
   `MAX_REPORTED_ISSUES`. No alias, value or model text.
3. **Small-set rule (finding 10, Q5).** When `sets.items.size <= 2`, the A5 parser uses `minUsableShare: 0` (as the repair parser
   does, `pipeline.ts:866-867`): trimmed-to-bare, forgotten and `UNKNOWN_ITEM`-dropped items no longer throw; a missing item is
   defaulted to bare by `translate` (`pipeline.ts:943`). Only a malformed container still throws. Larger sets keep 0.5.

Tests: `stages.spec.ts`: with items `{a1}`, `{ item: 'a1', above: 'a2' }` parses (bare, trimmed `UNKNOWN_REF`), `{ item: 'a1',
above: 'a1' }` parses (`SELF_REF`), `{ relations: [] }` parses (forgotten), `{ item: 'a9' }` parses (dropped `UNKNOWN_ITEM`); a
3-item answer with two stripped items still throws `RelationsUnusableError` with the expected codes; `ai-parse-diagnostics.spec.ts`:
the codes appear as `$:relations:*` and nothing else from the input does (fuzz with alias-like and Turkish strings); usage-service
spec: `issues` never reaches Prisma; eval spec: `stageCosts[].issues`.

Measurement: $0 count of cells with `relations.a5Items <= 2` in `e9e-*` `cells.jsonl` (read-only), so the rule's reach is known.
Paid **P0** (section 5): hard suite, `AI_EVAL_BRIEFS=c04,c32`, repeat 3, brief reuse. Gate: c04 3/3 relations success; c32's
issue codes recorded (its fix is out of scope); 0 new failures. Review: code + security (logging path, value-freeness).

### 4.2 E10a1 — Contract, translate, capture v2, API keep (no behaviour change)

Changes:
1. `types.ts:6-12` fields (3.1); `solve.ts:70-78` schema; **new** `layout/importance.ts` (`hasImportance`, `importanceOf`,
   `counts`, `better`) exported from `layout/index.ts`; the keep helper `keepWithImportance` (3.2) is exported here with its
   final shape so the API can call it; no solver path calls it before E10b, so E10a1 changes no result.
2. API `translate` (`pipeline.ts:933` code-placed, `:941` model items): add `priority: inst.moved ? 5 : inst.priority` and
   `essential: inst.keep || !!inst.moved` to both `requests.push`. `Instance` and the density drop (`:712`, `:748-753`) are not
   changed (a moved item keeps `priority: 0, keep: true` there; the drop never ranks a kept item).
3. **API result choice (finding 5; E10a1 review finding 1).** The repair round keeps `second` on `second.placed.length >
   first.placed.length` (`pipeline.ts:885`) and the neutral round keeps `again` on `>=` (`:897`). When the solver input has
   importance, both go through **new** `keepLayoutSolve` (`first` = current best): a later solve that loses an essential the best
   places is never kept; one that places more essentials is judged by the exported `keepWithImportance` (side-on cap, essential
   drift veto), even at a lower total; otherwise today's count comparison stands (`>` repair, `>=` neutral). The E9 no-loss rule
   is not applied to the repair round. Without importance today's comparisons stand. This is the one API behaviour exception to
   "no change": the choice differs from a raw count only when an essential is lost or gained, and is tested now: a repair that
   places one more optional item and loses an essential is rejected (`pipeline.spec.ts`).
4. Capture: `LAYOUT_CAPTURE_VERSION = 2` (`layout-capture.ts:16`); `loadCorpus` accepts 1 and 2 (`:218`, `:235`); `version`
   joins `SAME` (`:196`) so v1 and v2 never mix; manifest field **new** `importance: 'captured' | 'none'` (v1 reads as `none`).
   The capture already serialises `requests` as-is, so v2 captures carry the fields.

Tests: schema accepts both shapes and rejects `priority` 6, -1, 2.5 and `essential: 'yes'`; `importanceOf` partial-presence
defaults; `counts`/`better` ordering; `pipeline.spec.ts`: translate sets both fields for model, code-placed and moved items, and
the repair/neutral choice above; capture v2 round-trip; `loadCorpus` refuses a v1+v2 mix.

Gate ($0): `layout-replay e9e-ta e9e-tb e9e-v e9e-hs --gate --expect-identical` 495/495 byte-identical; two solves identical.
Review: code + API.

### 4.3 E10a2 — Replay flags, metrics, frozen brief index, CRAMPED cross-tab

Changes:
1. **Frozen brief index (finding 7).** Commit **new** `apps/api/test/live/eval/brief-index.manifest.json`: the 1412 current
   `out/brief-cache` file names, sorted, each with its sha256, and the sha256 of that list. `BriefIndex(dir, allow?)`
   (`density-sim.ts:41-50`) loads only allowed files (an allowed file missing or changed: error); `--importance` and `--density`
   use the committed manifest by default, so briefs P2 adds to the same cache never change an `e9c0-*`/`e9e-*` replay.
   `replay.json` prints the manifest hash.
2. **Replay flags** (`layout-replay.ts:436-449`): **new** `--importance` fills the fields on a `none` corpus from
   `BriefIndex.metaOf` (`density-sim.ts:50-100`): per request its slot's `priority` and `essential = mustHave`; a request whose
   `itemId` is a scene item (moved) gets 5/true; a `yatak-basligi` request, when the captured requests or scene include a
   `yatak`, gets `priority: 0, essential: false` (as the pipeline's E9g `yields` ranks it; live never sends it to the solver; the
   affected inputs are listed, 6 on `e9c0-hs`, Q7); a `none` match gets no fields and is counted. Refused on a `captured` corpus.
   **New** `--strip-importance` removes the fields (the E9 arm on a v2 corpus). Coverage line: inputs exact / ambiguous / none.
3. **`--reversed-check` (finding 11):** solves each input also with requests, relation items and products reversed and compares
   canonically, as `noLoss.test.ts:36-37` does: `placed` by id, `unplaced` sorted by id, `scene.items` sorted by id, the other
   fields as-is (`placed`/`unplaced` follow request order, `solve.ts:663-666`, so raw bytes never match).
4. **Metrics** (both arms, per split): **new** `essentialPlacedShare` (essential requests placed / essential requests; needs
   fields), `evalEssentialCoverage` (brief essentials placed at least once / brief essentials among the requested categories, from
   `briefEssentials()` and `lostCategories`, `layout-replay.ts:141`), `roomFullSolver` (solver `ROOM_FULL` count),
   `search.displaceRetry` and `search.yielded` histograms, each input's trades by category (via `counts`), and the registered
   CRAMPED proxy (item 6).
5. **Placed-drop gate (finding 6).** `PLACED_DROP_GATE` (`layout-replay.ts:115`, `:408`) stays as is without importance. With
   importance, `placedDrops` counts lost items without solver `ROOM_FULL` items and without items given up in a kept trade that
   placed more essentials; those two are reported separately as `yieldDrops` and `essentialTrades` (listed by cell).
6. **CRAMPED proxy cross-tab ($0, before E10d; finding 9).** Extend `density-calibrate.ts --judge` (`:77-95`, reads `key.json` +
   `outbox`) to read the committed `apps/api/test/live/eval/judge-history/{e9,e9e}/` (key.json + outbox of rounds 1 and 2,
   committed as evidence with this part; the security review confirms they hold only opaque ids, scores and tags). Only arms whose
   scenes can be rebuilt from the current tree are used: the captured E8 baseline of both rounds (the same scenes tagged twice, a
   free test-retest) and round 2's candidate (working tree + `--density`, identical by 4.8), about 290 renders. Round 1's
   candidate (the E9d-era solver) is left out; no temporary worktree is built. Each render's CRAMPED tag is cross-tabbed against
   `walkwayWidthM < 0.8`, `useZoneIntrusions > 0`, `densityRatio` and the pre-solve estimate (bins, CRAMPED rate per bin,
   precision/recall per threshold). The proxy with the best balanced accuracy is written into `AI-07-E10-replay.md` as the
   registered proxy **before** E10d is measured. If neither walkway nor intrusion reaches balanced accuracy 0.6, E10d's trigger
   falls back to the post-solve `densityRatio` (`quality.ts:385`) above the room type's E9e cap plus a margin calibrated on the
   same cross-tab (Q11); if that does not reach 0.6 either, E10d stops and the orchestrator reports to the owner.

Tests: `metaOf` mapping and the headboard rule; `BriefIndex` refuses a changed or missing allowed file and ignores unlisted ones;
`--importance` refused on a captured corpus; canonical reversed comparison; placed-drop accounting with a synthetic yield and a
synthetic essential trade.

Gate ($0): `--expect-identical` on `e9e-*` 495/495 with and without `--importance` (the solver still ignores the fields);
`--importance` coverage on `e9c0-*` matches the memo (415 exact, 82 ambiguous, 0 none) with the frozen index, and is reported for
`e9e-*`; `--reversed-check` canonical-identical on every input. Review: code + security (committed judge history).

### 4.4 E10b — Essential-aware no-loss, reseat and displacement retry

Changes (all behind `hasImportance`; without it today's code path runs unchanged):
1. **Keep rule.** `keepNoLossRetry` (`solve.ts:382-397`) uses `keepWithImportance` (3.2) when the input has importance.
2. **Reseat fallback** (`keepReseatFallback`, `:345-356`; trigger `hasRoomlessStandalone`, `:366-376`): with importance the
   trigger is **the E9 standalone trigger, or** "an essential request unplaced for `RELAX_REASONS`" (`:417`) (E10b review Q1:
   the union keeps the E9 behaviour, c34|3's TV unit), and the keep rule is `keepWithImportance`, or today's reseat clause (as
   many items, one more root, no root lost) when no essential is lost.
3. **Displacement retry (new), Q12.** After the reseat fallback, on the post-fallback winner: when it leaves an essential request
   unplaced for `RELAX_REASONS`, solve once more with **the winner's variant** (finding 3): **new** `winnerVariant = { keys, relax,
   groupOptions }` is tracked beside `winner` in `solveLayoutWith` (`:261-338`; the reseat fallback's `reseatBesideChains: false`,
   `:321-324`, and the relaxed retry's `relax` set carry over), plus those essentials in `promote` and a **new** `defer` set.
   `defer` = every non-essential FLOOR request the winner places, **except** an anchor or target whose group members or dependents
   include a promoted request (finding 4; those are already solved in the target's transaction via `promotedDependents`,
   `:1579-1590`). `solveCore`/`solveWith` (`:599-620`) take `defer`; the order comparator (`:1192-1202`) becomes
   `promote(hb) - promote(ha) || defer(ha) - defer(hb) || basePriority`, on group heads (`groupOf`, `:1186-1191`); a deferred soft
   member leaves its anchor's transaction (`softMembers`, `:1546-1570`) and is solved alone later. Deferred items are still placed
   if room remains. Kept by `keepWithImportance` against the current winner. Shares the `LAYOUT_LIMITS` budget;
   `search.displaceRetry: 'kept' | 'rejected' | 'skipped' | 'duplicate'` (`duplicate`, E10b review finding 2: an empty `defer`,
   the first variant and the no-loss retry's promote set would only repeat that retry, so it is not solved).
4. **Reachability (finding 1).** Displacement is reachable only through the PARTIAL path (`RELAX_REASONS ⊂ PROMOTED_REASONS`,
   `:227-232`). The budget-skipped early return (`:274-278`) sets `displaceRetry: 'skipped'` when an essential is unplaced for
   `RELAX_REASONS`. The body of `solveLayoutWith` moves into **new** `solveRetries(...)`, so E10d can wrap every return path
   (4.5.1).

Tests (`noLoss.test.ts`, every case through `solveTwice` and `reversed`, `:20-35`): with importance a p2 traded for an essential is
kept and the reverse is not; one extra p4 lamp never beats a non-essential p3 sofa with its p2 coffee table (E9 branch); an
essential is never traded for any number of non-essentials; a non-essential `beside`-pinned item is dropped, or drifts > 0.3 m, to
place an essential wardrobe (decision 3, Q2), while an essential pinned item is never dropped and its drift vetoes; displacement
places a wall-hugging essential that a placed optional console blocked; a deferred sofa anchor defers its coffee table; an
essential chair in a non-essential dining-table group is not deferred with its table (finding 4); a c34-style input where the
reseat fallback is kept and displacement then runs with re-seating still off (finding 3); budget exhaustion → `skipped`; without
fields every existing no-loss test is unchanged and `displaceRetry` is absent.

Gate ($0, `e9e-*` with `--importance`, and `e9c0-*` with `--importance --density` against the no-importance arm): validator `ok`
and reachable 100%; deterministic and `--reversed-check` clean; `evalEssentialCoverage` losses minus gains ≤ 0 per split;
`essentialPlacedShare` up on the hard suite (`e9e-hs`) and not down elsewhere; `placedDrops` (4.3.5) within the gate and placed
count drop ≤ 2% of items, with `essentialTrades` listed; S2 tolerances (E9 6.2) on the other metrics; solve p95 ≤ 1.5x the E9
arm, every input < 2 s; `displaceRetry: skipped` on ≤ 5% of the triggered hs inputs (else revisit the budget split before E10d,
Q12). c34 inputs listed by cell (expected: chairs protected, wardrobe only after E10e). Review: code + architect re-read of the
keep rule.

### 4.5 E10d — Optional items yield in tight rooms (owner decision 1)

Changes:
1. **New** `layout/yield.ts`: `YIELD_OPTIONS = { maxPriority: 2, walkwayM: 0.8, maxYields: 4 }` (frozen) and a pure post-pass
   `yieldOptional(input, result, budget)`. It runs on **every** return path (finding 1): `solveLayoutWith` returns
   `hasImportance(input) ? yieldOptional(input, winner, left) : winner` around `solveRetries`, so `COMPLETE` rooms (most CRAMPED
   rooms) are covered. `left` is what the shared budget still has.
2. **Trigger** (per input; the registered signal of 4.3.6, by default): the winner's scene fails a `walkwayM` walkway between
   openings (`walkwayClearance` over `layoutFloorObstacles`, the test behind `walkwayWidthM`, `quality.ts:362-365`), or a
   yieldable item intrudes into an essential item's use zone (`useZoneShape`/`useZoneOverlap` > `USE_ZONE_LIMITS.pairAreaM2`,
   minus `useZoneExemptions`, `useZones.ts:60-135`, as `quality.ts:337-360` measures it).
3. **Candidates and order:** yieldable items (3.3) by priority ascending, then larger footprint, then item id (the `densityDrops`
   order, `apps/api/src/ai/propose/density.ts:52-101`, without its instance key: Q1, the tie only picks which identical copy
   yields). An item with a placed dependent (a surface guest, a `beside`/`under`/`above`/`centeredOn` target, a group anchor) is a
   candidate only together with those dependents, and only when every one of them is non-essential; they then yield with it.
4. **Accept** a candidate (with its dependents) only when its removal lifts the walkway from failing to passing at `walkwayM` or
   removes an intrusion pair into an essential's zone (or, under the Q11 fallback, brings `densityRatio` below its threshold), and
   the revalidated scene (the same `validateScene`/walkway/lights steps as `finish`, `solve.ts:651-677`) has no new BLOCK issue
   and no new unreachable opening. Greedy, at most `maxYields` accepted, stop when the trigger is gone; each revalidation is
   charged to `total`/`cost`, and the pass stops when the budget is out (`search.yielded: { count, walkway, useZone, skipped? }`).
5. **Reported** as `ROOM_FULL` (`issueCodes: []`): add it to the solver `UnplacedReason` (`types.ts:25-39`). It is already in
   `UNPLACED_CODES` (`propose.types.ts:12-25`), `tr.json`/`en.json` and the AiSheet test, not in `REPAIRABLE`
   (`pipeline.ts:117`), and the receipt carries solver reasons through unchanged (`pipeline.ts:1039-1042`). Eval: unplaced
   instances are missed slots (E9 decision 3). The pre-A5 density cap stays as the tail guard.
6. **T calibration ($0):** replay with `maxPriority` 2 and 3 (`YIELD_OPTIONS` passed through `solveLayoutWith`, a test and replay
   seam like the E9d switches). Pre-registered choice: T = 2 unless T = 2 misses the proxy gate and T = 3 meets every gate below;
   the choice and both arms' numbers go into `AI-07-E10-replay.md`. Re-checked on the fresh corpus after E10e (4.6).

Tests (**new** `yield.test.ts`, `solveTwice` + `reversed`): a p2 armchair blocking a 0.8 m path yields in a `COMPLETE` input
(finding 1), a p3 does not at T 2; an essential, a rug, a SURFACE lamp, a `lambader` fixture and an existing item never yield; a
console intruding into an essential wardrobe's front yields; an anchor yields only with its non-essential guests, never leaving an
orphan; no yield when the removal fixes nothing; `maxYields` and budget stop; without importance the pass never runs and
`yielded` is absent.

Gate ($0, `e9e-*` with `--importance` vs E10b, and the E9 arm): registered CRAMPED proxy on the hard suite −30% relative vs the E9
arm (a mechanism check, not quality evidence: finding 14); solver `ROOM_FULL` in ≤ 3% of core inputs; eval essentials lost to
yields ≤ 1 per 100 inputs (`yieldDrops`, 4.3.5); validator `ok`, reachable, deterministic, `--reversed-check` clean; S2
elsewhere; solve p95 ≤ 1.5x the E9 arm. Review: code + API + web (receipt reason).

### 4.6 E10e — Brief lever: every item the user names is mustHave (owner decision 2), with P2

Changes:
1. `stages/brief.ts:123`: add after the `mustHave` sentence: `Every object category the user explicitly names or asks for in the
   brief is mustHave: true; set mustHave on items you add yourself only when the room cannot do without them.` The schema
   (snapshot in `stages/__snapshots__`) and `EXAMPLE` are unchanged; the prompt reviewer confirms that the EXAMPLE
   (`brief.ts:101-111`, `hali` p3 `mustHave:false`, no user text) does not read as contradicting the rule. Objects only (Q8): a
   named finish made must-have raises `minimumTotal` without helping the solver; owner confirmation of that reading goes through
   the orchestrator.
2. `stages.spec.ts`: the prefix contains the rule and stays byte-stable.

Side effects to measure (they are why this needs a fresh baseline): `mustHave` also feeds `minimumTotal` → `BUDGET_TOO_LOW`
(`pipeline.ts:352`, `budget.ts:204-212`), the `OVER_BUDGET` drop order (`budget.ts:190-192`), the slot cap and item quota
(`slots.ts:134-147`, `:189`) and the density `keep` (`pipeline.ts:752`). The brief cache key hashes the prefix (`replay-ai.ts:60`),
so every brief is bought again; the new cache files are additions under `out/brief-cache` and never enter the frozen index
(4.3.1).

Measurement: paid **P2** (section 5) is the fresh baseline `e10e-*` (v2 captures, `importance: captured`). From its new brief
files, $0: share of eval essentials marked `mustHave` (core 82%, hard 46% before) and whether c34's `gardirop` is now must-have.
From the cells: proposal success, `BUDGET_TOO_LOW` by brief (expected-low briefs separated, as `expectMetRate`), `OVER_BUDGET`,
`TOO_MANY_SLOTS`, `ROOM_FULL` (pre-A5 and solver), `evalEssentialCoverage`, scoreAdj, latency p95. $0 re-check of T on `e10e-*`
(captured arm vs `maxPriority` 3, and `--strip-importance`), with the yield count compared with the E10d replay.

Gate: hard-suite essential `mustHave` share ≥ 66% (+20 points); proposal success not lower than P1 minus 2 points; no new
`BUDGET_TOO_LOW` on a brief that is not expected low; core scoreAdj non-inferior to P1 at −2σ of the **unpaired** difference
(briefs are resampled, so the pairing is gone; say so in the result); `evalEssentialCoverage` up on the hard suite. A failed
side-effect gate is reported to the owner with the numbers; no rule is changed to rescue it without a decision. Review: code +
prompt reviewer.

### 4.7 J0 — Three-arm judge tooling (own small part; finding 16)

Round 1/2 `key.json` has `arms: { baseline, candidate }`; `judge-export`, `judge-merge` and `aggregate` assume two arms and pairs.
Changes: `layout-replay.ts --render-arms captured,plain,importance` renders up to three arms of each input into one inbox with
new opaque ids; `key.json` generalised to `arms: Record<armName, …>` and `opaque[id] = { arm, run, cellKey, duplicate }` (the
two-arm form stays readable); `judge-merge`/`aggregate` compute named pairings (`E10-E8`, `E10-E9`), per-pairing paired Δ, SD, SE,
sign test, duplicates per arm, calibration anchors, and the null control (pairs whose two renders are byte-identical, counted per
split). Tests: a synthetic three-arm key and outbox give the expected pair counts, deltas and null-control count; the two-arm
`judge-history/e9e` reproduces round 2's published deltas. Review: code.

### 4.8 Standing gate of every part

Without importance fields the solver is byte-identical to E9 and carries no new `search` field: `layout-replay e9e-* --gate
--expect-identical` passes after every part (E10c touches no solver code; run anyway). Every new solver test solves twice and on
the reversed input. Full `vitest` of `@keyif/scene-engine` and `@keyif/api` (`src/ai`), `tsc` of both, and web `AiSheet.test.tsx`
after E10d.

## 5. Paid runs and spend (Haiku, $50 test allowance; hard stop at $45 cumulative)

Allowance (Q10): $50 Haiku test allowance granted by the owner 2026-10-31, no end date. Pre-P0 total charged to it: **$0.00**; the
orchestrator records the evidence (sum of `costUsd` of every run since the grant) in `AI-07-E10-replay.md` before P0.

### 5.1 Where paid runs write (finding 8, Q6)

The standing rule holds: new run ids and new brief-cache entries are **added** under `apps/api/test/live/eval/out/`; nothing that
exists there is modified or deleted. Before each paid run the orchestrator checks that `out/<runId>` does **not** exist (a reused
run id would resume into an existing directory) and aborts otherwise. The frozen brief index (4.3.1) keeps every earlier replay
reproducible although P2 adds briefs. Replays write `--out` to the scratchpad.

### 5.2 Runs

| run | after | what | est. | per-run `AI_LIVE_MAX_USD` |
| --- | --- | --- | --- | --- |
| P0 `e10c-diag` | E10c | hard suite, `AI_EVAL_BRIEFS=c04,c32`, repeat 3, brief reuse | $0.01 | 0.05 |
| P1 `e10p-{ta,tb,v,hs}` | E10d | four splits, `AI_EVAL_REUSE_BRIEF=1`, capture on (v2, captured); paired vs `e9e-*` | $0.71-0.85 (e9e: 0.15/0.22/0.18/0.17) | 0.25 / 0.30 / 0.25 / 0.25 |
| P2 `e10e-{ta,tb,v,hs}` | E10e | same four splits; every brief bought again; fresh baseline and corpus | ≈ $1.0-1.2 (E8 briefs ≈ $0.06/split) | 0.35 / 0.40 / 0.35 / 0.30 |
| contingency | any | one re-run of a split (crash, invalid cells) | ≤ $0.40 | as the run |

Planned ≈ $2.1, ceiling with contingency ≈ $2.6. P1 gate (E9 6.3 form): core Δ scoreAdj ≥ −2σΔ vs `e9e-*`; 0 new failures;
latency p95 not worse by more than 1 s (E9e 16.5 s); replay metrics move as on the $0 replay; solver plus pre-A5 `ROOM_FULL` in
≤ 3% of core cells; hard-suite success not lower than `e9e-hs` minus 2 points, c04 OK. E9g confound (finding 13): `e9e-*` predate
E9g, so the cells whose requests hold a bed and a `yatak-basligi` (143 of 992 captures over `e9c0`/`e9e`,
`AI-07-E9g-validation.md`) are listed and Δ scoreAdj is reported with and without them.

Rules: after every run the cumulative total goes into `AI-07-E10-replay.md`; a run starts only if `cumulative + its cap ≤ $45`;
Sonnet judging is subscription usage, not this allowance (weekly usage recorded before and after). `eval:db` is never run while
any eval or replay runs, and only if the fixture DB is missing (the catalogue fixture does not change in E10). Runs are sequential
(`AI_EVAL_CONCURRENCY=1`).

## 6. Judge plan (6.4 protocol, Sonnet subagents, J0 tooling)

**Round 3, pre-registered, after E10e/P2**, three arms per input: E8 (captured), E9 (working tree, no `--importance`, `--density`;
≡ final E9 solver by 4.8), E10 (`--importance --density`, chosen T). Inputs: the 99 `e9c0-hs` inputs (judged twice before)
**plus a held-out slice of 40 `e9c0-v` inputs never judged** (finding 14; chosen by a fixed seed over cell keys before any render
is seen, stratified by brief). Rubric.v1, render.v2, blind, arms mixed, new opaque ids and one `key.json` (orchestrator only); 10
duplicates per arm and two calibration anchors per batch; ≈ 42 batches over 7-10 subagents. No E9g simulation in the arms
(comparability with round 2; Q7): the 6 hs inputs with a bed and a headboard are listed.

Pass (on `e9c0-hs`, paired over inputs with all three arms): E10 vs E8 placementSense Δ ≥ +0.30; E10 CRAMPED ≤ 8 and ≤ half the
E8 arm's count in this round; BLOCKS_DOOR not higher than E8; E10 vs E9 placement Δ ≥ 0. Veto: E10 MISSING_ESSENTIAL > the E9
arm's + 3, or overall Δ ≤ −0.3 vs either arm. Held-out check: on the `e9c0-v` slice, E10 vs E8 placement Δ > 0 and E10 CRAMPED
not above E8; a held-out result in the other direction is reported as overfitting and blocks acceptance until the orchestrator
and owner decide. `ROOM_FULL` items show in the UNPLACED section and count as missed. Reported: SD, SE, win/tie/loss sign test,
null control (E9 = E10 byte-identical pairs, by count per split), fidelity and price tags only over pairs whose content differs
(`AI-07-E9-judge.md` measurement fixes), duplicate agreement, E8 test-retest against rounds 1-2, CRAMPED vs the registered proxy.

**Round 4, on `e10e-hs`:** E10 (captured) vs `--strip-importance` (E9 solver on the same new briefs and relations), same protocol.
**Required** when the E10e re-check (4.6) changes T or the number of yields on `e10e-*` falls by more than half against the E10d
replay (finding 14: E10d's judge evidence rests on pre-lever essentials); otherwise recommended. The brief lever's own effect is
not judged at $0 (Q9: no emulation).

## 7. Standing constraints

Deterministic, order-independent solver; no LLM, clock or randomness in `packages/scene-engine`. Existing files under
`apps/api/test/live/eval/out/` are read-only; paid runs only add new run directories and brief-cache files (5.1). `eval:db` never
concurrently with other evals. Only `claude-haiku-5-5` is called by the pipeline; no other paid endpoint. No push, PR or deploy.
Eval briefs are synthetic; logged issues are value-free.

## 8. Order and review

| # | part | content | depends on | review |
| --- | --- | --- | --- | --- |
| 1 | E10c + P0 | `issues` in usage records, `RelationsUnusableError`, small-set rule; P0 diagnostic | — | code + security |
| 2 | E10a1 | importance fields, schema, translate, API result choice, capture v2 | — | code + API |
| 3 | E10a2 | frozen brief index, `--importance`/`--strip-importance`/`--reversed-check`, metrics, placed-drop accounting, judge history, CRAMPED cross-tab | E10a1 | code + security |
| 4 | E10b | essential-aware keep rule, reseat trigger, displacement retry with the winner's variant | E10a2 | code + architect re-read |
| 5 | E10d | yield post-pass on every return path, solver `ROOM_FULL`, T calibration | E10b, cross-tab | code + API + web |
| 6 | P1 | paid confirmation of E10a-d | E10d | orchestrator |
| 7 | E10e + P2 | brief prompt sentence; fresh baseline; T re-check | P1 | code + prompt |
| 8 | J0 | three-arm judge tooling | E10a2 (any time after) | code |
| 9 | round 3 | judge `e9c0-hs` + 40 held-out `e9c0-v` | E10e, J0 | orchestrator + independent tally |
| 10 | round 4 | judge `e10e-hs` | P2, J0; required per section 6 | orchestrator |
| — | (E10f) | contingent second band: essential roots first in the placement order | only if E10b misses its gate | new spec |

## 9. Risks

- Decision 3 drops or moves model-pinned optional items for an essential: listed with their reason (`essentialTrades`), counted
  per split.
- Extra solves (displacement, yield revalidation) cost time: shared budget, p95 gate, `skipped` diagnostics and the 5% rule.
- More `ROOM_FULL` reads as fewer items; the eval counts it as missed, the judge sees it; gates bound it.
- Brief lever side effects on the budget path (4.6); the fresh baseline breaks pairing with all earlier runs.
- Partial-presence default (missing = essential p5) makes a buggy caller conservative, never lossy.
- The proxy gate is close to tautological for E10d (finding 14): acceptance is the judge, with a held-out slice and round 4.
- The proxy is chosen from tags on the same `e9c0-hs` inputs that round 3 judges again: trigger and T are fixed in advance, and
  the held-out slice checks the direction.

## 10. Open technical questions

None open: Q1-Q12 are answered in `AI-07-E10-spec-review.md` and folded in (section 11). Questions found during implementation go
to the architect, not into owner decisions.

## 11. Review resolution (`AI-07-E10-spec-review.md`, approve with changes)

| item | resolution | section |
| --- | --- | --- |
| 1 High: yield and `displaceRetry` must cover every return path | body moves to `solveRetries`; `yieldOptional` wraps every return; displacement only via PARTIAL; budget skip sets `skipped`; COMPLETE-input test | 4.4.4, 4.5.1, 4.5 tests |
| 2 High: lexicographic keep drops E9 protection | trades lifted only by an essential gain, otherwise exactly the E9 rule; `counts`/`better` for reporting only; old 1-for-1 risk removed | 3.2, 4.4.1, 9 |
| 3 Medium: displacement must reuse the winner's variant | `winnerVariant = { keys, relax, groupOptions }`; c34-style test | 4.4.3, 4.4 tests |
| 4 Medium: essential member stuck behind a deferred anchor | anchors and targets of promoted requests are never deferred; test | 4.4.3, 4.4 tests |
| 5 Medium: API repair/neutral rounds undo E10b | both choose with the exported keep helper when importance is present; `pipeline.spec.ts` case | 3.2, 4.2.3 |
| 6 Medium: `--gate` placed-drop rule fails E10 arms | with importance, ROOM_FULL and essential trades counted apart (`yieldDrops`, `essentialTrades`); unchanged without | 4.3.5, 4.4/4.5 gates |
| 7 Medium: brief reconstruction not frozen | committed `brief-index.manifest.json` (1412 files), `BriefIndex(dir, allow?)`, hash in `replay.json` | 4.3.1, 4.6 |
| 8 Medium: drop `out-e10` | additive writes to `out/` with a "run dir must not exist" check; `.gitignore` item removed | 5.1, 7 |
| 9 Medium: round 1 candidate not rebuildable | cross-tab on the three rebuildable arms (≈ 290 renders, E8 double-tag as test-retest); no temporary worktree | 4.3.6 |
| 10 Low: small-set rule misses forgotten/UNKNOWN_ITEM | `minUsableShare: 0` for ≤ 2 items; existing issues carried first | 4.1 |
| 11 Low: `--reversed-check` needs a canonical compare | id-sorted placed, unplaced and scene items; new `search` fields absent without importance | 3.1, 4.3.3, 4.8 |
| 12 Low: floor light fixtures yieldable | products with `fixtureType !== 'NONE'` never yield | 3.3, 4.5 tests |
| 13 Low: E9g confounds P1 and `--importance` | P1 Δ with and without bed+headboard cells; headboards p0 non-essential under `--importance` | 4.3.2, 5.2 |
| 14 Low: overfitting and circularity | 40 held-out `e9c0-v` inputs in round 3; round 4 required under the stated conditions; proxy gate named a mechanism check | 4.5 gate, 6, 9 |
| 15 Low: part granularity | E10a split into E10a1 (contract) and E10a2 (tooling); E10c + P0 first | 4, 8 |
| 16 Low: three-arm judge tooling unscoped | own part J0 with a generalised key, pairings, null control and tests | 4.7, 8 |
| Q1 | footprint + id order; no `instance` in the contract | 4.5.3 |
| Q2 | non-essential point-relation drift allowed only in the essential branch; essential drift vetoes | 3.2 |
| Q3 | `added + 1` in the essential branch only; the E9 branch keeps `gain + 1` | 3.2 |
| Q4 | `AiCallRecord.issues`, never persisted | 4.1.1 |
| Q5 | accept immediately (widened by finding 10) | 4.1.3 |
| Q6 | additive `out/` + frozen brief index; no `out-e10` | 4.3.1, 5.1 |
| Q7 | no E9g simulation in the round 3 arms; headboards p0 non-essential under `--importance`; 6 inputs listed | 4.3.2, 6 |
| Q8 | objects only; owner confirmation via the orchestrator; prompt reviewer checks the EXAMPLE | 4.6.1 |
| Q9 | no emulation; round 4 conditionally required | 6 |
| Q10 | $50 granted 2026-10-31, no end date, $0.00 spent before P0 | 5 |
| Q11 | fallback trigger: post-solve `densityRatio` above cap + calibrated margin; else stop E10d and report | 4.3.6, 4.5.2 |
| Q12 | displacement after the reseat fallback, on its winner and variant; revisit if `skipped` > 5% of triggered hs inputs | 4.4.3, 4.4 gate |

Orchestrator decisions on the review (2026-10-31): Q6 as finding 8 with the pre-run directory check; frozen brief index with a
committed manifest of the 1412 cache files; `apps/api/test/live/eval/judge-history/{e9,e9e}` committed as evidence (with E10a2);
E10a split into E10a1/E10a2; the part order of section 8; round 3 with about 40 held-out `e9c0-v` inputs; three-arm tooling as
its own part; round 4 required under finding 14's conditions; floor lamps not yieldable; E9g headboards p0 non-essential under
`--importance`.

## 12. Owner decisions (2026-10-31, `AI-07-E10-design-memo.md`)

1. E10d: non-essential low-priority non-rug FLOOR items may yield as `ROOM_FULL` in tight rooms. **Yes.**
2. Brief lever: every item the user names is `mustHave` (invalidates the brief cache; paid ≈ $1.2; fresh baseline). **Yes.**
3. A non-essential point-relation (`pinPointRelations`) item may be dropped to place one more essential, shown with its reason.
   **Yes.**
