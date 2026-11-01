# AI-07 E10 — Slot priority and essentials in the layout solver

Status: implementation specification only, 2026-10-31, at `feature/ai-assistant` `15f8b458` (E9b-E9e and E9g accepted). Revised
after `AI-07-E10-spec-review.md` (approve with changes; findings 1-16 and Q1-Q12 folded in, section 11) and the orchestrator's
decisions on it. Input: `AI-07-E10-design-memo.md` and its owner answers. Writing this file adds no code, dependency, migration,
commit or paid call. Every file:line reference was re-read in this worktree on 2026-10-31. A symbol marked **new** does not
exist yet.

**Revision 2026-11-01 (state at `1f5ae6b6`).**
- Done and committed: E10c (`c674a35d`, P0 $0.010), E10a1 (`f8e49bcd`), E10a2 (`24741b52`) and E10b (`21e251fc`, `9f50ed37`).
  E10b missed its `e9e-hs` `essentialPlacedShare` gate (flat).
- E10d was measured and **not shipped**: the CRAMPED proxy moved −3.4% / −3.7%, because cramped hard rooms are crowded by
  essentials and optional p3/p4 items (4.5).
- New owner decision 4: a room-capacity lever in the brief, together with the named-items rule, as **one** prompt change in
  **one** paid fresh-baseline run (4.6).
- Judge round 3 is now E8 vs E9 vs E10 final on captured proposals (6). The round-4 yield condition is dropped. E10f is decided
  after E10e. Q13-Q20 were raised for the architect.
- Re-review 2026-11-01 (approve with changes) is folded in (section 11b):
  - total-count capacity, with named, mustHave and pinned items subtracted in `planSlots`;
  - a required `named` field;
  - raw and emulated simulation arms;
  - monotone calibration with a single-parameter fallback;
  - the guard wired only together with the prompt;
  - per-instance `ROOM_FULL` rows with a seat rule;
  - P1 skipped.

**Revision 2 2026-11-01 (state at `4f0e1b30` + uncommitted E10e-a).**
- The capacity guard misses its simulated gate at every capacity (`AI-07-E10e-a-validation.md`).
- Owner decision 5: no requested item is removed. Instead, size-aware A3 selection and an honest over-capacity warning.
- E10e is restructured (4.6):
  - E10e-a commits the evidence and removes the guard;
  - E10e-b: `named`, the prompt and the `ROOM_OVER_CAPACITY` warning;
  - E10e-c: compact-first A3 in tight rooms;
  - P2 measures b + c together.
- The CRAMPED ≤ 8 / halved target is dropped. CRAMPED and the proxy are report-only, with no-regression guards. Round 3 pass:
  placement +0.30 vs E8, CRAMPED not worse than E9, briefFidelity and MISSING_ESSENTIAL vetoes (6).
- New questions Q21-Q27 (10). The guard rows of the re-review table (11b) are superseded.
- Re-review 2 (approve with changes) is folded in (section 11c):
  - new part E10b2 (essential trades one tier up, before P2);
  - a same-thing floor and exclusions for compact-first;
  - noise-aware CRAMPED guards;
  - neutral warning text;
  - one frozen capacity number;
  - extra replay counts;
  - the web check.

The rule is unchanged: **Haiku decides, code executes.** Everything E10 adds to `packages/scene-engine/src/layout` is pure and
deterministic (no DB, clock, randomness or LLM) and **order-independent**: a result never depends on the order of `requests`,
relation items or the product map (ties break by item id). The only Haiku-facing change is one brief prompt change (E10e-b:
`named` and a capacity guide for the model's own extras).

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
   Measured on 2026-10-31, the yield was not enough: the rooms are over-planned, so the lever moves into the brief (4.5, 4.6).
3. c04 (mini bathroom) fails in the relations stage before the solver (`RETRIES_EXHAUSTED`, three runs), separately fixable.

## 2. Scope

In: the c04 relations fix with value-free issue logging (E10c); an optional importance contract on `LayoutRequest` (E10a1);
replay tooling and a frozen brief index (E10a2); a keep rule that trades only for essentials, and a displacement retry (E10b);
an optional-item yield post-pass (E10d; measured, not shipped); the brief lever (`named`), size-aware A3 selection and a
capacity warning (E10e; the capacity guard was measured and dropped);
three-arm judge tooling (J0); judge round 3 and an optional round 4.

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

Order (orchestrator, revised 2026-11-01): **E10c + P0 → E10a1 → E10a2 → E10b → (E10d measured, not shipped) → E10e-a (evidence,
guard removed) → E10b2 (essential trades, $0) → E10e-c with its $0 measurement (old prompt, cache hits) → E10e-b → P2 → J0 →
round 3 → (round 4, optional) → E10f decision**. P1 is skipped (Q20). E10e-c is measured before E10e-b because `MODE=candidates` needs brief-cache hits, and the
E10e-b prompt invalidates them.
J0 may be built at any time. Section 8 has
each part's state.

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

### 4.4b E10b2 — Essential trades one tier up (re-review 2 R2-1; $0, before P2)

**Problem.** `keepsEssentials` (`solve.ts:591-595`) rejects any retry that loses an essential that `first` places. It is
applied first in `keepWithImportance` (`:575-577`) and in the reseat keep (`:512`). Under named → essential, the E9 c31|1 retry
(desk, bookcase and lamp placed without the curtain) gains 3 essentials and loses 1, and is now rejected. That is the emulated
`e9c0` `--gate` exit 2, 6 → 4 placed (`AI-07-E10e-a-validation.md`). P2 would make this live for every brief that names a
curtain, a lamp or a wall item next to crowded furniture.

**Change** (`keepsEssentials` → **new** `essentialTradeOk(input, first, candidate)`, used at both call sites; it also flows into
the API's `keepLayoutSolve` through `keepWithImportance`):
- **Essential roots are absolute.** An essential that is a root (`rootsOf`, `solve.ts:485-506`: a FLOOR request with no
  dependency that is not another request's group member) placed by `first` must be placed by `candidate`.
- **A non-root essential** (a WALL, CEILING or SURFACE item, or a non-root FLOOR member) may be lost only when
  `essentialPlaced(candidate) − essentialPlaced(first) ≥ 2 × nonRootEssentialsLost`. That is E9's 2-for-1, one tier up.
- Everything else in 3.2 is unchanged: the side-on cap, the drift veto and the E9 branch.
- Such trades are counted separately as `essentialTrades` (replay), listed by cell.

**Tests** (`noLoss.test.ts`, `solveTwice` + `reversed`):
- a c31|1 fixture (an anonymised corpus input under emulated importance) places 6;
- an essential root is never traded, whatever the gain;
- a 1-for-1 trade between essentials is rejected; 2-for-1 (net) is kept;
- without importance every existing test is unchanged.

**Gate ($0):**
- `e9c0-*` (with `--density`) and `e9e-*` with emulated importance and `--gate` exit 0. Emulated importance means
  `--capacity g1 emulated --capacity-a 0.1`, which sets N far above any plan so the guard never acts; the report must show
  0 guard rows. The residuals in `ESSENTIAL_LOST_ALLOWED` are re-reviewed and listed.
- `e9e-* --importance --gate` (raw) is not worse than E10b.
- 4.8 byte-identical.

After P2, c31|1 and any emulated-gate residual stay named watch items on `e10e-*`. Review: code + architect re-read.

### 4.5 E10d — Optional items yield in tight rooms: measured, NOT shipped

Measured on 2026-10-31 at `9f50ed37` and reverted (orchestrator decision; `AI-07-E10d-validation.md`, `AI-07-E10d-review.md`).
The full change is kept as `AI-07-E10d-yield.patch` for a later attempt. Result: the mechanism was correct and safe, and every
other gate passed, but the hard-suite CRAMPED proxy moved only −3.4% (`e9e-hs`) and −3.7% (`e9c0-hs`) against the −30% gate.
T = 3 broke the `ROOM_FULL` and eval-essential gates. Diagnosis: cramped hard rooms are crowded by essentials and by optional
p3/p4 items. Only 4 of the 29 flagged `e9e-hs` inputs have any p ≤ 2 candidate other than a simulated headboard, and no single
optional removal restores 0.8 m. **The CRAMPED lever moves upstream** to the brief (E10e, room capacity). The solver therefore
has no `ROOM_FULL` reason and no `search.yielded` at HEAD; section 3.3 and owner decision 1 stay on record for the patch. The
round-4 condition on yield counts is dropped (section 6).

### 4.6 E10e — Named items, size-aware selection and a capacity warning (owner decisions 2, 4 and 5)

**Result of the capacity guard** (`AI-07-E10e-a-validation.md`, measured on the uncommitted tree at `4f0e1b30`): the guard misses
its simulated gate.
- Emulated arm: at best −3.4% (`e9e-hs`) and −7.4% (`e9c0-hs`, against the E9 arm, importance fill included), from a ≥ 3.0 and at N = 0; 0% and −3.7% for a ≤ 2.75; against the −30% gate.
- Raw arm: −31% only by removing 167 eval essentials.
- G2: acts on 0 hard inputs.
- Band calibration: fell back to the single parameter, and no `a` meets the gate.
- Why: hard rooms are crowded by items the user asked for. Only 96 of 656 hard object slots are not eval essentials.

**Owner decision 5 (2026-11-01):** no requested item is removed. Instead:
- (a) **size-aware product selection**: in small or over-capacity rooms, A3 prefers more compact products of the same category.
  Deterministic code; Haiku still picks among the candidates.
- (b) **an honest warning** when the requested floor items exceed the room's capacity: a new proposal warning code with tr/en
  text. No item is removed.

The `named` rule stays. The "CRAMPED halved / ≤ 8" target is dropped: CRAMPED and the proxy become **report-only**, with
no-regression guards (4.6.6, 6).

E10e is now three parts:
- **E10e-a**: keep the evidence and remove the guard.
- **E10e-b**: `named`, the prompt and the warning.
- **E10e-c**: size-aware A3.

They are measured together in one paid run, **P2**.

#### 4.6.1 E10e-a — Keep the capacity evidence, remove the guard (no behaviour change)

Commit the uncommitted E10e-a tree **minus the guard**, so that no dead code ships.

**Keep:**
- `apps/api/src/ai/propose/capacity.ts`:
  - `FLOOR_OBJECT_CATEGORIES`, `NOT_FLOOR_OBJECT_CATEGORIES` with reasons;
  - `roomCapacity(room, existing, dims, rule)`;
  - the band helpers and the `CapacityRule` type;
  - `CAPACITY_RULE`, still marked provisional (`perItem`, a = 2.0). E10e-b re-fits it for the warning (4.6.2.4).
- `capacity.spec.ts`: the table tests, the `roomCapacity` tests and the band and rule tests.
- `apps/api/test/live/eval/capacity-calibrate.ts` and `capacity-sim.ts`: eval-only evidence tooling.
- `density-sim.ts` `withoutInstances` (an unchanged extraction).
- `layout-replay.ts --capacity g1 raw|emulated [--capacity-a]`, with its report table.
- The `eval-layout.spec.ts` tests of `simulateCapacity`, `--capacity`, `pav` and `fitBands`.
- `AI-07-E10-replay.md`: the calibration and miss section.
- `AI-07-E10e-a-validation.md`.

**Drop:**
1. From `capacity.ts`: `capacityGuard` and the seat-rule helpers it uses. **Move** them unchanged into
   `apps/api/test/live/eval/capacity-sim.ts`, so the simulation still runs as eval-only code that `src/` never imports.
2. From `capacity.spec.ts`: the `capacityGuard` tests (the `max(0, N − E)`, trim order, seat rule, pinned-extras and determinism
   cases). Move them next to `capacity-sim.ts` into `eval-layout.spec.ts`, so the evidence tooling stays tested.
3. From `slots.ts` (`planSlots`):
   - `PlanInput.floorCapacity` and `PlanInput.pinnedFloorItems`;
   - the guard block after the window and accent filters;
   - the structural `named` side map;
   - the `ROOM_FULL` instance rows.

   `slots.ts` returns to its `4f0e1b30` content. `git diff 4f0e1b30 -- apps/api/src/ai/propose/slots.ts` is empty.
4. From `slots.spec.ts`: the 9 guard tests. The file returns to its `4f0e1b30` content.
5. Nothing in `pipeline.ts`, the brief stage or the web changes in E10e-a.

Gates ($0):
- `git diff 4f0e1b30 -- apps/api/src/ai/propose/slots.ts apps/api/src/ai/propose/slots.spec.ts` is empty.
- `grep -rn capacityGuard apps/api/src` is empty.
- `@keyif/api` `vitest run src/ai` passes, and `tsc --noEmit` (including `test/`) is clean.
- The `--capacity` replay reproduces the validation doc's simulated table at a = 2.0.
- 4.8: `e9e-*` `--expect-identical` 495/495.

Review: code (dead-code check).

#### 4.6.2 E10e-b — `named`, prompt, capacity warning

1. **`named` (Q13, unchanged).**
   - `BriefSlotSchema` (`stages/brief.ts:10-21`) gains a required `named: z.boolean()`.
   - Slot merge ORs it (as `mustHave` at `slots.ts:112`).
   - Pinned slots get `named: true` (`pinned.ts:26`).
   - Cached briefs without the field read as `named: false`.
   - Schema snapshot updated; `EXAMPLE` (`brief.ts:101-111`) gains `named` (`kanepe` true, the others false).
   - `PlanSlot` carries `named` (needed by 2.4 and E10e-c).
   - Code enforces "named ⇒ mustHave": `planSlots` sets `mustHave ||= named`. So `minimumTotal`, the `OVER_BUDGET` order, the
     slot cap, the item quota and the E9e density `keep` never treat a named item as optional, even if the model leaves
     `mustHave` false.
2. **Prompt** (`stages/brief.ts:123`), the one prompt change:
   > "named" is true for every object category the user explicitly names or asks for; a named item is always planned and is
   > mustHave: true. Items you add on your own have named: false. "capacity.floorItems" is about how many floor-standing items
   > the room holds comfortably; when the named items already reach it, add no floor-standing extras of your own.
   - Objects only (Q8).
   - The capacity sentence only guides the model's own extras; code never removes an item for it (decision 5; Q21).
   - Block 1 gains `capacity: { band, usableFloorM2, floorItems }` (server values only).
   - **One number, three uses (R2-5):** the guide's `floorItems`, the warning and the tight-room trigger all use the
     `CAPACITY_RULE` re-fitted in 4.6.4.1. It is **frozen in code before the P2 prefix hash is taken**; the model never sees the
     provisional a = 2.0. Core optional floor extras per band are reported before and after (Q21).
3. **No guard.** No item is removed for capacity anywhere. The E9e pre-A5 density cap (0.65, `pipeline.ts:783`) stays as it is:
   a tail guard that already drops only non-must-have instances, and with `named` ⊆ `mustHave` never a named one. Its
   `ROOM_FULL` count is reported (Q22).
4. **Capacity warning (decision 5b).**
   - **New** proposal warning code `ROOM_OVER_CAPACITY`. `warnings[].code` is a free string in the receipt (`propose.types.ts:94`),
     so this is no schema change and stays forward-compatible.
   - Emitted in FULL_ROOM (Q18) next to the other warnings (`pipeline.ts:1085-1089`) when the **requested** floor-object
     instances (slots with `named || mustHave`, plus pinned floor products, counted with `FLOOR_OBJECT_CATEGORIES` after
     `planSlots`) exceed `roomCapacity(room, working, dims).floorItems`.
   - `itemIds: []`. A **new** optional `detail?: { requested: number; capacity: number }` is not added; the numbers stay
     server-side (Q23).
   - Web: `AiReview.tsx` (beside the `REPAIR_SKIPPED` handling, `:369`) shows one line `editor.ai.warnings.ROOM_OVER_CAPACITY`.
     - tr: "Oda bu kadar eşya için küçük; yerleşim kalabalık görünebilir." (R2-4: neutral, because the warning is decided
       before the solve and cannot promise that every requested item is placed).
     - en: "This room is small for this many items; the layout may feel crowded."
     - `AiReview` already ignores unknown warning codes; the test asserts it. `apps/mobile` uses the same WebView bundle, so it
       needs no separate change (R2-7).
   - **The warning's capacity rule is re-fitted at $0** (4.6.4.1), because the provisional a = 2.0 was chosen for a guard-share
     gate, not for a warning.
5. **Tests.**
   - `stages.spec.ts`: prefix rule, byte-stable, schema snapshot with `named`, block 1 `capacity`, no brief text in block 1.
   - `slots.spec.ts`: `named` merges by OR, pinned → named, a cached brief without `named` parses as false; otherwise plans are
     byte-identical.
   - `pipeline.spec.ts`:
     - `ROOM_OVER_CAPACITY` fires exactly when requested floor instances exceed capacity;
     - it never fires in PLACE_ONLY or PICK_ONLY;
     - no slot or instance is removed because of it;
     - optional extras do not count.
   - Web `AiReview` test: the line renders in both locales, and an unknown code is ignored.

#### 4.6.3 E10e-c — Size-aware A3 selection (decision 5a)

1. **Tight room** (per proposal, after `planSlots`, before A3):
   - `requestedFloor + optionalFloor > roomCapacity(...).floorItems`, counted over all planned floor-object instances; or
   - `usableFloorM2 < TIGHT_FLOOR_M2`.

   Both constants are frozen by 4.6.4.1. The same `roomCapacity` serves the warning, which fires on a subset (requested items
   alone over capacity).
2. **Which slots:** in a tight room, every slot whose category is in `FLOOR_OBJECT_CATEGORIES`, named or not. A named sofa may
   come as a 2-seater; it is still a sofa. Openings, surfaces, rugs, lights and wall items keep today's A3.
3. **Pool.** For those slots the A3 query asks for `limit: RELAXED_POOL` (20, `pipeline.ts:118`) instead of `CANDIDATE_LIMIT` (8,
   `:116`) on every path:
   - the colour query;
   - the colour-free strict query;
   - the relaxed and roomType retries (`:535-575`, which already read 20).

   The window, room-fit, asset, style and colour filters are unchanged (`candidate-query.service.ts:84-160`), so nothing that
   passes today is filtered out and no new `NO_FIT`/`NO_MATCH` can arise.
4. **Rank (new pure `compactFirst(pool, today)`,** in **new** `apps/api/src/ai/propose/compact.ts`):
   - Keep `CANDIDATE_LIMIT` = 8 candidates: the `COMPACT_KEEP` = 6 with the smallest footprint (`width × depth` of the default
     variant; ties: smaller max side, lower price, id).
   - Fill the rest with the first candidates of **today's** order (price ascending, or `nearestToBudget` on the relaxed paths) not
     already kept. A user who asked for a large piece still gets its size range offered (Q24).
   - **Cheapest kept (E10e-c review F3):** the cheapest of today's top 8 is always one of the 8 offered, on every path, so
     `minimumTotal` and the budget's downgrade options are never worse than today's.
   - Order of the list: compact ones first in footprint order, then the rest. Deterministic; no randomness.
   - **Same-thing floor (R2-2a, Q24):** a compact candidate must have a footprint ≥ 0.6 × the median footprint of today's top 8
     for that slot. Smaller products are not promoted; they can still appear in today's order.
   - **Exclusions (R2-2b/c):**
     - `yemek-masasi` with planned seats keeps today's A3 unless seat capacity ≥ planned chairs can be derived from the dims. It
       cannot be derived from the fixture's dims today, so the category is excluded.
     - Adult `yatak` is excluded (a single bed is not a compact double).
     - The exclusions are a frozen list in `compact.ts`.
5. **Haiku still picks.** The selection prompt and schema are unchanged. Candidate rows already carry `sizeM`, so Haiku sees the
   sizes; no hint field is added (Q25).
6. **Not tight:** today's A3, byte-identical.
7. **Tests** (`compact.spec.ts`, `pipeline.spec.ts`):
   - `compactFirst` keeps 6 + 2, is deterministic and order-independent, and keeps the 2 from today's order;
   - the 0.6 × median floor holds, and the excluded categories (`yemek-masasi` with seats, `yatak`) are untouched;
   - a pool of fewer than 8 is unchanged in content;
   - a non-floor slot and a non-tight room are untouched;
   - the tight rule and the threshold edges hold;
   - the A3 call count is unchanged; only `limit` differs.

#### 4.6.4 $0 measurements (before P2)

1. **Re-fit `CAPACITY_RULE` and `TIGHT_FLOOR_M2`** (`capacity-calibrate.ts`, frozen brief index, `e9e-*` + `e9c0-*`).
   - Requested floor instances use the emulated set (`mustHave` ∪ eval essentials, a stand-in for `named`). Planned floor
     instances come from `planSlots`.
   - **Warning:** scan `a` from 1.5 to 6.0. Choose the `a` with the best balanced accuracy of "requested > N" against the judge's
     CRAMPED tags (judge history, E8 renders, duplicates excluded), with the registered proxy as a second check. The warning may
     fire in ≤ 15% of core inputs. Frozen and recorded in `AI-07-E10-replay.md` before P2.
   - **Tight:** the same `a` applied to all planned floor instances, and `TIGHT_FLOOR_M2` = the lowest band edge (12 m²) unless
     the scan shows the tight rule fires in more than 40% of core inputs (then 8 m²). Recorded.
   - Reported: the warning's firing share per split, its precision and recall against judge CRAMPED and the proxy, and the
     distinct rooms behind each share.
2. **Candidate sets ($0, `MODE=candidates`).** `AI-07-eval.md`: A3 with cached briefs, no Haiku call. It runs against the local
   fixture DB `keyif_ai_eval` and needs **no** `eval:db`; it is never run while an `eval:db` runs.
   - Two runs on the four splits, old prompt (cache hits): the E10e-c code with the tight rule off and on.
   - **New** eval-only `CellResult.candidateFootprints` (from `CandidateRecorder`, `run-cell.ts:105`): per floor-object slot of
     a tight room, the candidate count and the median and minimum footprint (m²). Numbers only.
   - Reported:
     - the tight-rule firing share;
     - the median candidate footprint per category, off vs on;
     - the share of floor slots whose list gained at least one smaller product;
     - `NO_MATCH`/`NO_FIT` counts, which must be identical, off vs on;
     - A3 wall time p95 (the larger pool reads more rows);
     - the A3 query count and candidate-phase token deltas; selection input is unchanged, because 8 rows are still sent (R2-6);
     - the tight share per distinct room (cap 40%, Q26).
3. **Same-rank substitution replay ($0).** **New** eval-only `layout-replay --compact-sim <candidates runId pair>`.
   - For each captured floor request of a tight room, find the chosen product's rank in the "off" list and substitute the product
     at the same rank of the "on" list (or the nearest rank when it is shorter). Dims come from `catalogue.fixture.json`.
   - Re-solve with `--importance`. This emulates "Haiku picks the same position"; it is neither an upper nor a lower bound, and is
     reported as an emulation.
   - Reported per split:
     - the chosen floor footprint sum, before and after;
     - the registered CRAMPED proxy (report-only);
     - `walkwayWidthM`, `useZoneIntrusions`, placed counts, essentials lost (must be 0, since substitution removes nothing);
     - the proposal total against the band (compact products can cost more or less);
     - `essentialTrades`, and E9e density-cap `ROOM_FULL` counts (smaller footprints change which extras the cap drops) (R2-6);
     - per category: substitutions made and the footprint change (R2-2).
   - **No pass or fail gate on the proxy.** Gates: deterministic, `--reversed-check` clean, validator ok, no regression in any
     S2 metric beyond tolerance, and essentials lost 0.

#### 4.6.5 Paid run P2 (one run, E10e-b + E10e-c together; P1 skipped)

P2 runs after E10e-b and E10e-c: every brief bought again; fresh baseline `e10e-*` (v2 captures). It is compared with `e9e-*`,
unpaired.

The comparison mixes E9g, E10b, E10c, the prompt, `named`, the warning and compact selection, which matches the owner's one
combined run; the result says so (R7). Attribution after the run:
- the `--strip-importance` replay (the solver's share);
- the tight-room flag per cell (compact selection's reach);
- the warning per cell;
- the E9g-affected cells listed.

#### 4.6.6 Gates (P2 vs `e9e-*`)

- **Named items (no removal):**
  - hard-suite share of eval essentials marked `named` (and `mustHave`) ≥ 66% (from 50.2% planned `mustHave`,
    `AI-07-E10e-a-validation.md`);
  - 0 `ROOM_FULL` on a named instance (the E9e cap never drops one: asserted);
  - `evalEssentialCoverage` up on the hard suite, core not down beyond −2σ;
  - `named` precision and recall reported (R6).
- **Compact selection:**
  - in tight rooms, the median footprint of chosen floor-object products is down against `e9e-*` (same categories);
  - `NO_MATCH`/`NO_FIT` not up;
  - the proposal total is within the band as often as before (± 2 points).
- **Warning:**
  - fires in ≤ 15% of core cells;
  - its firing share on the hard suite is reported, with its precision against the judge's CRAMPED tags in round 3.
- **CRAMPED (report-only, no-regression guard; R2-3):** the registered proxy on `e10e-hs` is not above `e9e-hs` + M. M is
  computed from the existing hard runs (`e9b-hs`, `e9d-hs`, `e9e-hs`, `e9c0-hs`) as the larger of their max − min and 2σ, and
  recorded in `AI-07-E10-replay.md` before P2. Also reported on core.
- **Density-cap drops of eval essentials** (Q22 residual: a named item the model did not mark): listed per cell.
- **Side effects:**
  - no new `BUDGET_TOO_LOW` on a brief that is not expected low;
  - `TOO_MANY_SLOTS` + `QUOTA_ITEMS` not up;
  - `mustHave` and `named` inflation each ≤ +15 points;
  - proposal success not lower than `e9e-*` minus 2 points;
  - latency p95 not worse by more than 1 s (A3 reads larger pools in tight rooms);
  - core scoreAdj non-inferior at −2σ of the unpaired difference.
- **After P2 ($0):**
  - `layout-replay e10e-* --gate --reversed-check` is clean;
  - E10f is decided after round 3 (section 8).

A failed gate is reported to the owner with the numbers; no rule is changed to rescue it without a decision. Review: code + API
+ prompt reviewer + web.

### 4.7 J0 — Three-arm judge tooling (own small part; finding 16)

Round 1/2 `key.json` has `arms: { baseline, candidate }`; `judge-export`, `judge-merge` and `aggregate` assume two arms and pairs.

Changes:
- **Rendering.** `layout-replay.ts --render-arms <run>:<arm>[,...]` renders the **captured** result of up to three runs (round 3:
  `e9c0-*` as E8, `e9e-*` as E9, `e10e-*` as E10) into one inbox with new opaque ids.
  - Arms are matched by `briefId|templateKey|repeat`, not by `cellKey` (the config hash differs per run).
  - An input that lacks any arm is left out and listed.
  - Each render is rebuilt from its own captured `ProposalCore`, so it shows that run's own plan, unplaced list and
    `ROOM_FULL` slots.
- **Key.** `key.json` is generalised to `arms: Record<armName, …>` and `opaque[id] = { arm, run, cellKey, duplicate }`. The
  two-arm form stays readable.
- **Merge and aggregate.** `judge-merge`/`aggregate` compute:
  - named pairings (`E10-E8`, `E10-E9`, `E9-E8`) with per-pairing paired Δ, SD, SE and sign test;
  - duplicates per arm and the calibration anchors;
  - a null control: pairs whose two renders are byte-identical, counted per split. Rare across runs, it is reported as such.

Tests:
- A synthetic three-arm key and outbox give the expected pair counts, deltas and null-control count.
- Cross-run matching leaves out and lists a missing arm.
- The two-arm `judge-history/e9e` reproduces round 2's published deltas.

Review: code.

### 4.8 Standing gate of every part

Without importance fields the solver is byte-identical to E9 and carries no new `search` field: `layout-replay e9e-* --gate
--expect-identical` passes after every part (E10c and E10e touch no solver code; run anyway). Every new solver test solves twice
and on the reversed input. Every part runs the full `vitest` of `@keyif/scene-engine` and `@keyif/api` (`src/ai`) and `tsc` of
both. E10e also runs the web `AiSheet.test.tsx` (`ROOM_FULL` on a slot-level row).

## 5. Paid runs and spend (Haiku, $50 test allowance; hard stop at $45 cumulative)

Allowance (Q10): $50 Haiku test allowance granted by the owner 2026-10-31, no end date. **Spent so far: $0.010** (P0
`e10c-diag`, `AI-07-E10c-validation.md`); the orchestrator keeps the cumulative total in `AI-07-E10-replay.md`.

### 5.1 Where paid runs write (finding 8, Q6)

The standing rule holds:
- New run ids and new brief-cache entries are **added** under `apps/api/test/live/eval/out/`; nothing that exists there is
  modified or deleted.
- Before each paid run the orchestrator checks that `out/<runId>` does **not** exist (a reused run id would resume into an
  existing directory) and aborts otherwise.
- The frozen brief index (4.3.1) keeps every earlier replay reproducible although P2 adds briefs.
- Replays write `--out` to the scratchpad.

### 5.2 Runs

| run | after | what | est. | per-run `AI_LIVE_MAX_USD` |
| --- | --- | --- | --- | --- |
| P0 `e10c-diag` | E10c | **done**: hard suite c04,c32, repeat 3 | $0.010 spent | — |
| P1 | — | **skipped** (Q20: on the old briefs it would measure named items that are not exempt; no code-only state ships) | — | — |
| $0 `MODE=candidates` ×2 | E10e-c | A3 only, cached briefs, local fixture DB (4.6.4.2) | $0 | 0.05 (guard: no paid call expected) |
| P2 `e10e-{ta,tb,v,hs}` | E10e-b + E10e-c | the one prompt change (`named`, capacity guide) + warning + compact A3; every brief bought again; fresh baseline and corpus | ≈ $1.0-1.3 (E8 briefs ≈ $0.06/split; `named` and `capacity` add a few tokens; larger A3 pools cost no tokens) | 0.35 / 0.40 / 0.35 / 0.30 |
| contingency | any | one re-run of a split (crash, invalid cells) | ≤ $0.40 | as the run |

Totals: P2 ≈ $1.0-1.3, ceiling with contingency ≈ $1.7, cumulative ≈ $1.7 including P0. That is far inside the $45 stop. P2's
gates are in 4.6.6, and its attribution is in 4.6.5. Spent so far: **$0.010**; stop at $45 cumulative.
E9g confound (finding 13): `e9e-*` predate E9g, so the cells whose requests hold a bed and a `yatak-basligi` are listed (the
`e9e`-only count, not the pooled 143 of 992), and Δ is reported with and without them.

Rules:
- After every run the cumulative total goes into `AI-07-E10-replay.md`.
- A run starts only if `cumulative + its cap ≤ $45`.
- Sonnet judging is subscription usage, not this allowance; weekly usage is recorded before and after.
- `eval:db` is never run while any eval or replay runs, and only if the fixture DB is missing (the catalogue fixture does not
  change in E10).
- Runs are sequential (`AI_EVAL_CONCURRENCY=1`).

## 6. Judge plan (6.4 protocol, Sonnet subagents, J0 tooling)

**Round 3: E8 vs E9 vs E10 final.** Pre-registered, after P2. It uses the three pipelines' own captured results for the same user
requests (brief × template × repeat), not replays:
- **E8:** `e9c0-*` captured.
- **E9 final:** `e9e-*` captured. These predate E9g; the affected cells are listed.
- **E10 final:** `e10e-*` captured, with E10b, E10c, `named`, the prompt, the warning and compact A3.

Each arm is a real proposal, so A1/A5 sampling differs between arms. The pairing is by user request; Haiku variance is not
removed (fresh-run paired SD 0.86 in E9 round 1 against about 0.6 on replays; with about 97 pairs, +0.30 is about 3.4 SE).

Inputs and protocol:
- The hard suite (pairs present in all three runs; missing arms listed), **plus a held-out slice of 40 validation-split
  requests** (`e9c0-v`/`e9e-v`/`e10e-v`; never judged; chosen by a fixed seed over `briefId|templateKey|repeat` before any render
  is seen, stratified by brief; finding 14).
  Pre-registered 2026-11-01 before rendering: `--slice 40 --slice-seed 917311 --slice-split validation` over
  `e9c0-v:E8,e9e-v:E9,e10e-v:E10` (the J0 demo seed 20261101 is not used). The E10 arm predates E10e-w, so it still
  contains unrequested window/door slots; they are judged as captured.
- Rubric.v1, render.v2, blind, arms mixed, new opaque ids and one `key.json` (orchestrator only).
- 10 duplicates per arm and two calibration anchors per batch; about 42 batches over 7-10 subagents.

Sizing (R9): before anything is rendered, the orchestrator counts the hard-suite requests present in all three runs. If fewer
than 85 remain, the power for +0.30 at SD 0.86 is reported and recorded before the round starts. The cross-run E8 test-retest
covers E8 scenes only.

Pass (hard suite, paired over requests with all three arms; revised by decision 5):
- E10 vs E8 placementSense Δ ≥ +0.30;
- **E10 CRAMPED not worse than E9 (R2-3, pre-registered):** E10's count ≤ the E9 arm's count + 3 **and** an exact paired
  McNemar test over requests (CRAMPED tag present or absent in each arm) does not show E10 worse at p < 0.1. The "≤ 8 / halved"
  target is dropped; CRAMPED is otherwise report-only;
  the McNemar test is **one-sided** (pre-registered 2026-11-01, J0 review F2): E10 is worse when `pAWorse` < 0.1 in the
  `E10-E9` pairing (exact binomial over discordant pairs);
- BLOCKS_DOOR not higher than E8;
- E10 vs E9 placement Δ ≥ 0.

Vetoes:
- **MISSING_ESSENTIAL:** E10 above the E9 arm's + 3.
- **briefFidelity:** Δ ≤ −0.3 vs E9 (named items must survive, and compact products must still match what was asked).
- **overall:** Δ ≤ −0.3 vs either arm.

Also reported:
- the share of renders carrying the `ROOM_OVER_CAPACITY` warning, against their CRAMPED tags (the warning's precision);
- placement and CRAMPED on tight-room renders (compact selection) vs the others.

Held-out check: on the validation slice, E10 vs E8 placement Δ > 0 and E10 CRAMPED not above E9. A result in the other direction
is reported as overfitting and blocks acceptance until the orchestrator and owner decide.

Reported:
- SD, SE and the win/tie/loss sign test per pairing;
- duplicate agreement, and E8 test-retest against rounds 1-2 (the same E8 scenes);
- the null-control count;
- the judge's CRAMPED tags against the registered proxy, per arm.

**Round 4 (optional, no yield-count condition), on `e10e-hs`:** E10 (captured) vs `--strip-importance` replay (the E9 solver on
the same new briefs and relations), with J0's same-run arms. It separates the solver's share from the brief's. Run it when round 3
passes CRAMPED but E10 vs E9 placement is below +0.10, or when the E10f decision needs it.

## 7. Standing constraints

Deterministic, order-independent solver; no LLM, clock or randomness in `packages/scene-engine`. Existing files under
`apps/api/test/live/eval/out/` are read-only; paid runs only add new run directories and brief-cache files (5.1). `eval:db` never
concurrently with other evals. Only `claude-haiku-5-5` is called by the pipeline; no other paid endpoint. No push, PR or deploy.
Eval briefs are synthetic; logged issues are value-free.

## 8. Order and review

| # | part | state at `1f5ae6b6` | content | review |
| --- | --- | --- | --- | --- |
| 1 | E10c + P0 | **done** (`c674a35d`; P0 $0.010) | `issues` in usage records, `RelationsUnusableError`, small-set rule | code + security |
| 2 | E10a1 | **done** (`f8e49bcd`) | importance fields, schema, translate, `keepLayoutSolve`, capture v2 | code + API |
| 3 | E10a2 | **done** (`24741b52`) | frozen brief index, replay flags, metrics, judge history, CRAMPED proxy registered | code + security |
| 4 | E10b | **done** (`21e251fc`, `9f50ed37`); hs `essentialPlacedShare` gate missed (flat) | essential-aware keep, reseat trigger, displacement retry | code + architect re-read |
| 5 | E10d | **measured, not shipped** (`1f5ae6b6`, patch kept) | yield post-pass | — |
| 6 | E10e-a | uncommitted; commit **without the guard** (4.6.1) | `capacity.ts` table + `roomCapacity` + rule; eval-only `capacity-sim` (with the moved `capacityGuard`), `capacity-calibrate`, `--capacity`; `slots.ts`/`slots.spec.ts` back to `4f0e1b30` | code (dead-code check) |
| 6b | E10b2 | after E10e-a | `essentialTradeOk`: essential roots absolute, non-root essential only for ≥ 2 more essentials each; c31\|1 test; emulated `--gate` exit 0 (4.4b) | code + architect re-read |
| 7 | E10e-c | after E10b2 | `compact.ts` `compactFirst`, tight-room rule, larger A3 pool; `MODE=candidates` footprints; `--compact-sim`; warning/tight re-fit (4.6.4) | code + API |
| 8 | E10e-b + P2 | after E10e-c's $0 report | `named` (required, `mustHave ||= named`), prompt, block-1 `capacity`, `ROOM_OVER_CAPACITY` + tr/en + AiReview; P2 fresh baseline (P1 skipped) | code + API + prompt + web |
| 9 | J0 | any time | three-arm, cross-run judge tooling | code |
| 10 | round 3 | after P2, J0 | E8 vs E9 vs E10 final, hard suite + 40 held-out validation requests | orchestrator + independent tally |
| 11 | round 4 | optional (section 6) | `e10e-hs` captured vs stripped | orchestrator |
| — | (E10f) | **decided after E10e** (P2 + round 3) | contingent second band: essential roots first in the placement order; considered because E10b missed its hs gate | new spec |

E10e-a changes no behaviour. E10e-c changes A3 only in tight rooms. E10e-b carries the one prompt change. No state of the
branch removes a requested item for capacity. P2 measures b + c together, as the owner decided.

## 9. Risks

- Decision 3 drops or moves model-pinned optional items for an essential: listed with their reason (`essentialTrades`), counted
  per split.
- Extra solves (displacement) cost time: shared budget, p95 gate, `skipped` diagnostics and the 5% rule.
- **Compact products may not match the request** (the user wanted a large corner sofa): 2 of the 8 candidates keep today's
  order, Haiku sees the sizes, and the briefFidelity veto guards it.
- **Compact selection may not move CRAMPED at all**, since rooms crowded by many requested items stay crowded with smaller
  ones. That is why CRAMPED is report-only with a no-regression guard; the warning tells the user the truth.
- **Warning noise:** a warning that fires too often loses meaning. It is capped at ≤ 15% of core cells and its precision against
  judge CRAMPED is reported.
- **Price shift:** compact products can cost more or less; the band-fit rate is gated.
- **The model games the capacity guide** by marking extras `named`: the inflation gates (+15 points).
- **Larger A3 pools in tight rooms** cost DB reads and latency: A3 p95 is measured at $0, and the latency gate holds in P2.
- Brief lever side effects on the budget path (4.6.2); the fresh baseline breaks pairing with all earlier runs; round 3 pairs
  real proposals, so its SD is higher than replay rounds.
- Fitting the warning's `a` on judge tags of the same `e9c0-hs` inputs that round 3 judges again: the warning is report-only,
  and its precision in round 3 is in-sample for E8 scenes only.
- Partial-presence default (missing = essential p5) makes a buggy caller conservative, never lossy.

## 10. Open technical questions

None open. Q1-Q20 are answered in sections 11 and 11b, and Q21-Q27 in re-review 2 (section 11c). Questions found during
implementation go to the architect. The questions as raised in revision 2 are kept below for the record:

- **Q21** Keep the model-side capacity sentence (and block-1 `capacity`) in the prompt, or ship `named` alone? It cannot remove
  an item, and E10e-a showed that optional extras are few on the hard suite (96 of 656 slots), so its effect may be small. It
  is measured only inside P2's combined change.
- **Q22** The E9e pre-A5 density cap still drops optional (non-named) instances as `ROOM_FULL`. Is that compatible with decision
  5 ("no requested item is removed")? The spec's reading: yes, because with `mustHave ||= named` it never drops a requested
  item. Please confirm.
- **Q23** `ROOM_OVER_CAPACITY` without numbers (`itemIds: []`), or a typed detail `{ requested, capacity }`? The warning
  schema is `{ code, itemIds }` strict (`propose.types.ts:94`), so a detail would be a receipt schema change.
- **Q24** `compactFirst` keeps 6 compact + 2 from today's order. Is the 6/2 split right, or should a **named** slot keep more of
  today's order (the user may have asked for size)? Alternatively, derive the split from whether the brief text names a size;
  that would need model output, so it is not proposed.
- **Q25** Should the selection prompt get one sentence ("the room is tight; prefer compact options") in tight rooms? That is a
  second prompt change (selection prefix) and is not proposed, to keep one prompt change per P2.
- **Q26** Tight-room trigger: total planned floor instances over N, or a footprint estimate after A3 (the E9e
  `layoutDensityEstimate` of each slot's first candidate)? The footprint form would need a second A3 pass or the 20-row pool
  everywhere. Count form proposed.
- **Q27** `AI-07-E10e-a-validation.md` note: with the larger essential set the named rule creates, `e9c0` emulated `--gate` exits
  2 on c31|1 (6 → 4 placed, E10b keep behaviour). Should E10b's keep rule be re-checked under emulated importance before P2,
  or after it on `e10e-*`?

## 11. Review resolution (`AI-07-E10-spec-review.md`, approve with changes)

Rows that concern E10d (findings 1, 6, 12, 14) and the round-4 conditions (finding 14, Q9) are superseded by the revision of
2026-11-01: E10d is not shipped (4.5), and round 4 is optional with no yield-count condition (6). The held-out slice of finding 14
stays (6).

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

## 11b. Re-review resolution (`AI-07-E10-spec-review.md`, "Re-review 2026-11-01", approve with changes)

Superseded by revision 2 (decision 5): R1, R4, R5 and Q14 (guard arithmetic, wiring and drop unit; the guard is removed), and the
gate parts of R2 and R3 (the simulation and calibration stay as evidence, and the warning's rule is re-fitted, 4.6.4.1). Still in
force: R6, R7, R8 (EXAMPLE), R9, Q13, Q15 (reuse of `ROOM_FULL` for the E9e cap only), Q16-Q20.
The section numbers in this table refer to revision 1 (4.6.1-4.6.7 of that text).

| item | resolution | section |
| --- | --- | --- |
| R1 High: a fixed optional cap ignores what the essentials take | N is a **total** count; G1 allows `max(0, N − exempt floor instances)`; the guide to A1 stays room-only | 4.6.1.2-3, 4.6.2.2 |
| R2 High: the $0 simulation measures the old prompt | raw and emulated (`mustHave` ∪ eval essentials) arms; proxy and guard-share gates pre-registered on emulated; essential loss gated in P2 | 4.6.5.2, 4.6.7 |
| R3 Medium: calibration rule ill-defined, thin bands | planned counts; reference = core rate at the band's median count; rooms per band reported; < 5 rooms → interpolation; monotone; single-parameter fallback rule stated | 4.6.5.1 |
| R4 Medium: guard live on the old prompt | E10e-a not wired; wiring, prompt and `named` together in E10e-b | 4.6.1, 4.6.2, 8 |
| R5 Medium: drop unit and reporting | instances first (count > 1 trimmed toward 1 within a priority); seat rule (≥ 2 beside a kept table, else table and seats together); one `ROOM_FULL` row per instance | 4.6.1.3, 4.6.3 |
| R6 Low: inflation needs `named` | `named` precision/recall and `named` inflation added; gate +15 points | 4.6.4, 4.6.7 |
| R7 Low: P2 reference without P1 | P2 vs `e9e-*`, stated as inseparable; attribution by guard rows, `--strip-importance`, E9g cells | 4.6.6 |
| R8 Low: guide text vs code table | per-cell planned optional count vs `max(0, N − E)` and guard frequency; `EXAMPLE` gains `named` | 4.6.2.1, 4.6.4 |
| R9 Low: round 3 sizing | three-run pair count checked before rendering; power reported below 85; E8-only test-retest | 6 |
| Q13 | required `named: z.boolean()`; merge OR; pinned → named; cached briefs → false; exempt = named ∪ mustHave ∪ pinned | 4.6.2.1, 4.6.1.3 |
| Q14 | instances first, with the seat rule and per-instance rows | 4.6.1.3 |
| Q15 | reuse `ROOM_FULL`, no new cause; guard rows have `itemId: null`; tagged in the eval | 4.6.1.3 |
| Q16 | `floorArea` minus existing and captured footprints; bbox short side only if narrow rooms come out as outliers | 4.6.1.2 |
| Q17 | fit on the proxy; judge CRAMPED per band only as a check (> 2× disagreement flagged) | 4.6.5.1 |
| Q18 | FULL_ROOM only | 4.6.2.4 |
| Q19 | round 3 stays three arms of real proposals; no fourth arm | 6 |
| Q20 | P1 skipped | 4.6.6, 5.2, 8 |

## 11c. Re-review 2 resolution (`AI-07-E10-spec-review.md`, "Re-review 2 2026-11-01", approve with changes)

| item | resolution | section |
| --- | --- | --- |
| R2-1 High: absolute `keepsEssentials` regresses c31\|1 under named → essential | new part E10b2: essential roots absolute, a non-root essential lost only for ≥ 2 more essentials each; c31\|1 test; emulated `e9c0`/`e9e` `--gate` exit 0; before P2 | 4.4b, 8 |
| R2-2 Medium: compact-first can change what was asked | compact candidates ≥ 0.6 × median footprint of today's top 8; `yemek-masasi` with seats and adult `yatak` excluded; per-category report | 4.6.3.4, 4.6.4.3 |
| R2-3 Medium: CRAMPED no-regression gates inside noise | P2 margin M from existing hard runs (max of max − min and 2σ), recorded before P2; round 3: ≤ E9 + 3 and McNemar not worse at p < 0.1 | 4.6.6, 6 |
| R2-4 Medium: warning text overclaims | neutral tr/en text | 4.6.2.4 |
| R2-5 Low: one capacity number, three uses | the re-fitted `CAPACITY_RULE` serves the guide, the warning and the tight trigger; frozen before the P2 prefix hash | 4.6.2.2 |
| R2-6 Low: compact replay attribution | `essentialTrades`, density-cap `ROOM_FULL`, A3 query count and token deltas added | 4.6.4.2-3 |
| R2-7 Low: web | AiReview test asserts unknown codes are ignored; mobile uses the same bundle | 4.6.2.4 |
| Q21 | keep the capacity sentence, with the frozen fitted N; core extras per band reported | 4.6.2.2 |
| Q22 | confirmed: the E9e cap never drops a requested item with `mustHave ||= named`; density-cap drops of eval essentials listed in P2 | 4.6.2.3, 4.6.6 |
| Q23 | no numbers, no schema change | 4.6.2.4 |
| Q24 | 6/2 with R2-2's floor and exclusions | 4.6.3.4 |
| Q25 | no selection-prompt sentence | 4.6.3.5 |
| Q26 | count form; 40% cap; tight share per distinct room reported | 4.6.3.1, 4.6.4.2 |
| Q27 | fix before P2 at $0 (E10b2); c31\|1 a watch item after P2 | 4.4b |

## 12. Owner decisions (2026-10-31, `AI-07-E10-design-memo.md`; 4 and 5 added 2026-11-01)

1. E10d: non-essential low-priority non-rug FLOOR items may yield as `ROOM_FULL` in tight rooms. **Yes.**
2. Brief lever: every item the user names is `mustHave` (invalidates the brief cache; paid ≈ $1.2; fresh baseline). **Yes.**
3. A non-essential point-relation (`pinPointRelations`) item may be dropped to place one more essential, shown with its reason.
   **Yes.**
4. (2026-11-01) The brief gets a room-capacity lever, together with the named-items rule, as one prompt change measured in one
   paid fresh-baseline run (P2). Named items are always `mustHave` and kept; optional extras must fit the capacity guide; a
   deterministic code guard backs it up, and named items are exempt from it. **Yes** (4.6; G1, re-review accepted by the
   orchestrator).
5. (2026-11-01, after `AI-07-E10e-a-validation.md`) No requested item is removed. Instead: (a) size-aware product selection, so
   that small or over-capacity rooms get more compact products of the same category (deterministic A3 code; Haiku still picks);
   (b) an honest warning when the requested floor items exceed the room's capacity (a new warning code with tr/en text). The
   "CRAMPED halved / ≤ 8" target is dropped; CRAMPED and the proxy are report-only, with no-regression guards. The `named` rule
   stays. Decision 4's code guard is withdrawn. **Yes** (4.6).
