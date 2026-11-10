# AI-07 E10 spec review (independent architect)

Reviewed: `AI-07-E10-spec.md` at `feature/ai-assistant` `15f8b458` (spec and memo untracked), against the memo with owner answers,
E9 layout spec and E9 reviews. Code was only read. Line refs are the worktree at 15f8b458.

## Verdict

**Approve with changes.** The plan holds together: the contract is optional and behaviour-neutral, E10b-E10d are pure and only
on when importance is present, and spend is small. Fold findings 1-9 into the spec before E10a goes to implementation. 10-16
can go in while each part is implemented.

## Findings

**1. High — the yield pass (and `displaceRetry` reporting) must run on every return path of `solveLayoutWith`.**
`solve.ts:272` returns `result` early when `status !== 'PARTIAL' || !promote.size`, and `:274-278` returns early with
`noLossRetry: skipped`. Spec 4.4.1 says the yield runs "on the final winner", and 4.2.3 places the displacement after the reseat
fallback. Most CRAMPED rooms are `COMPLETE` (everything placed, too crowded), so they take the first early return. A literal
implementation at the bottom of the function never yields there.
*Resolution:* in the spec, wrap the body: `const winner = solveRetries(...); return hasImportance ? yieldOptional(input, winner, left) : winner;`.
Also say that displacement is reachable only through the PARTIAL path (RELAX ⊂ PROMOTED, `:227-232`, so that is correct), and
that the budget-skipped early return sets `displaceRetry: 'skipped'` when an essential is unplaced for RELAX_REASONS. Add a
`yield.test.ts` case on a COMPLETE input.

**2. High — the lexicographic keep rule drops E9's structural protection for every non-essential item.**
Spec 4.2.1 (lines 114-120) replaces `gain >= 2 * dropped` and `keepsRoots` (`solve.ts:388-396`, `:478-482`) with
`better(counts)` + `keepsEssentials`. Without an essential gain, one extra p4 item (a table lamp) then beats any number of p3
items, including a non-essential root and its whole group (a p3 sofa + p2 coffee table: the vector is +1 at p4, so it is
"better"). Brief priorities are coarse (memo: p3 1958, p4 2770, p5 2351 object slots). E9 added the 2-for-1 and root rules
because of c31|1. The owner decisions only authorise trades **for an essential**.
*Resolution:* `keep = keepsEssentials && sideOnCap && !vetoDrift && (essentialPlaced(candidate) > essentialPlaced(first) ? true : E9rule(first, candidate))`,
where E9rule is today's `gain > 0 && gain >= 2*dropped && keepsRoots`. This is reversible and narrower, and it still meets
decisions 1 and 3 and the spec's tests (p2 for an essential kept, the reverse not). Keep `counts`/`better` for reporting, and
for the yield order if wanted. Risk 1 (line 316: "a p3 can now displace a p2 1-for-1") then goes away.

**3. Medium — the displacement retry must reuse the winner's solve variant.**
4.2.3 says "solve once more" but does not name the keys, relax set or group options. If the reseat fallback was kept
(`reseatBesideChains: false`, `solve.ts:321-324`) and the displacement solve uses the default `GROUP_OPTIONS`, it brings back
the wide seated group that caused c34. A relaxed winner has the same problem with `relax`.
*Resolution:* track `winnerVariant = { keys, relax, groupOptions }` next to `winner`. Run displacement with it plus `promote`/`defer`.
Test: c34-style input where reseat-fallback is kept and then displacement runs.

**4. Medium — promotion and deferral are evaluated on group heads, so an essential group member gets stuck behind a deferred anchor.**
In the comparator (`solve.ts:1192-1202`) `promote` reads only the head (`ha`/`hb`). If an essential member (chair, armchair)
sits under a non-essential anchor (dining table) and that anchor is put in `defer`, the anchor goes last and takes the promoted
member with it. That is the opposite of what the retry is for.
*Resolution:* do not defer an anchor or target whose group or dependents contain a promoted request (`promotedDependents`,
`:1579-1590`, already solves those in the target's transaction). Add a test: an essential chair in a non-essential table group.

**5. Medium — the API repair and neutral rounds choose results by raw placed count and can undo E10b.**
`pipeline.ts:884` keeps the repaired solve when `second.placed.length > first.placed.length`, and `:897` keeps the neutral one
on `>=`. Neither checks essentials, so a repair that places one more optional item and loses an essential wins. The replay
cannot show this, because it solves only `best.solverInput`. It shows up only in P1.
*Resolution (E10a or E10b, API review):* when the input has importance, choose with the exported keep helpers (finding 2's
rule, with `first` = current best). Add a `pipeline.spec.ts` case. The spec's E10a.2 claim that the API is otherwise unchanged
needs this exception.

**6. Medium — the existing replay `--gate` will fail E10b/E10d arms by design.**
`PLACED_DROP_GATE = 2` (`layout-replay.ts:115`, `:408`) fails any input that loses ≥ 2 placed items. E10d yields up to 4 items,
and E10b trades for essentials. The spec's gates (4.2 line 141 "≤ 2% of items", 4.4 line 209) use `--gate` but do not say how
this rule applies.
*Resolution:* with importance, count `placedDrops` without solver `ROOM_FULL` items and without trades that gained an
essential. Report those two separately as `yieldDrops`/`essentialTrades`. Keep the gate unchanged without importance (4.7).

**7. Medium — the brief reconstruction is not frozen.** `BriefIndex` loads every file in `outRoot()/brief-cache`
(`density-sim.ts:41-50`), and `metaOf` resolves several matching briefs into `ambiguous` (`:83-98`). P2 buys about 400 new
briefs with the same category sets. If they land in the same cache, later `e9c0-*` replays change silently. That covers both
`--importance` (E10 arm) and `--density` (the E9 arm and E9e's own evidence). The coverage check "415/82/0" (line 108) would
no longer reproduce.
*Resolution:* take a manifest of the 1412 current cache files now (sorted names + sha256 of the list) and commit it under
`test/live/eval/`. Add `BriefIndex(dir, allow?)`, used by `--importance`/`--density` by default. Print the manifest hash in
`replay.json`.

**8. Medium — Q6: drop `out-e10`.** Every runner and loader resolves runs under one root (`out-dir.ts:4-5`, `runDir`,
`replayRuns` → `loadCorpus`, `layout-replay.ts:415`). The P1 paired comparison against `e9e-*` (line 268) would need both roots
in one invocation. Seeding a 1412-file cache copy and adding a `.gitignore` entry (lines 94, 254-257) adds moving parts with no
benefit. The judge history is already copied to `judge-history/{e9,e9e}` (untracked: commit it or say it stays local).
*Resolution:* follow the standing rule: new run ids and cache entries are added under `out/`, and nothing existing is modified
or deleted. Before each paid run, check that the run directory does not exist (a resumed run reuses a directory). Finding 7
removes the one real reason for a separate root. Remove 4.1.6 and rewrite 5.1.

**9. Medium — the CRAMPED cross-tab (4.1.7) cannot rebuild round 1's candidate arm.**
`judge-history/e9/key.json` maps opaque ids to `{run: baseline|candidate, cellKey}` only, with no scene. Round 1's candidate was
the E9d-era working tree. The E9e solver commits (`96eb6227`, `60eb8267`, ...) changed it since, so per-render
`walkwayWidthM`/intrusions cannot be recomputed from the current tree. Rebuildable today: both rounds' baseline (captured E8,
the same scenes tagged twice) and round 2's candidate (current tree + `--density`, identical by 4.7).
*Resolution:* restrict the cross-tab to those three arms, about 290 renders, with the E8 double-tag as a free test-retest. The
alternative is to build the round-1 commit's scene-engine in a temporary detached worktree, read-only and $0. State which one in
the spec.

**10. Low — the c04 small-set rule may miss its own hypothesis.** The rule (4.3.3) treats only *trimmed-to-bare* items as
usable. A forgotten item or an `UNKNOWN_ITEM` drop (`relations.ts:120-123`, `:189-191`) still throws at `size ≤ 2`. Also, the
issues already exist value-free (`AiInvalidOutputError.issues`, `ai.client.ts:167-183`). Step 2 alone gives the diagnosis, and
the new trim codes refine it.
*Resolution:* for `sets.items.size <= 2` use `minUsableShare: 0`. The repair parser already does this (`pipeline.ts:866`), and
the solver defaults a missing item to bare (`pipeline.ts:943`). Only a malformed container still throws. Gate unchanged.

**11. Low — `--reversed-check` needs a canonical comparison.** `placed`/`unplaced` follow request order (`solve.ts:663-666`),
so reversed results are never byte-identical. Compare the way `noLoss.test.ts:36-37` does (`byId`, plus unplaced and
`scene.items` sorted by id). Also state that `search.displaceRetry`/`yielded` are absent without importance, so the 4.7 gate can
hold.

**12. Low — keep floor light fixtures out of the yieldable set.** `lambader` is one of the most common non-mustHave eval
essentials (memo 0.1). Yielding it changes lighting (`resolveFixtureLights`), and that is not a BLOCK, so 4.4.4 does not catch
it. Its footprint is small, so it rarely fixes a walkway anyway.
*Resolution:* in 3.3, add "and is not a fixture with `fixtureType !== 'NONE'`".

**13. Low — E9g confounds two comparisons.** `e9e-*` captures predate E9g (`15f8b458`), so P1 vs `e9e-*` also measures the
headboard skip. Report the affected cells, or exclude them from the Δ. On `e9c0-*`, `--importance` makes a mustHave headboard
essential, although live never sends it to the solver. Answer to Q7 below.

**14. Low — overfitting and circularity.** The proxy is chosen from judge tags on the same `e9c0-hs` inputs that round 3
judges again. The trigger (walkway 0.8 / intrusion) and T are fixed in advance, which limits the risk. The −30% proxy gate is
close to tautological, because the pass removes exactly what fixes the proxy. It is a mechanism check (risk 7 says so).
*Resolution:* add a held-out slice to round 3: about 40 `e9c0-v` inputs never judged, with the same three arms and rubric
(Sonnet subscription only). Make round 4 **required**, not recommended, if E10e's re-check changes T or yields drop by more than
half. E10e makes named items essential and shrinks the yield pool. The judge-backed E10d acceptance rests on pre-lever
essentials.

**15. Low — part granularity.** E10a combines a production contract (types/schema/translate/capture v2) with a large tooling
change (two flags, five metrics, the cross-tab).
*Resolution:* E10a1 = contract + translate + capture v2 + finding 5's helper export (code + API review, byte-identical gate).
E10a2 = replay flags, metrics, frozen brief index, cross-tab. Run E10c and P0 first: no dependencies, $0.01, and its logs are
needed for c32 anyway.

**16. Low — three-arm judge tooling is unscoped.** Round 1/2 `key.json` has `arms: {baseline, candidate}`. `judge-export`/
`judge-merge`/`aggregate` assume two arms and pairs. `--render-arms` (line 282) also needs generalised keys, pairing (E10-E8,
E10-E9) and the null control. Put it in E10a2 or a J part, with a unit test on a synthetic three-arm key.

## Answers to the open questions

- **Q1** Accept footprint + id. Do not add `instance` to the contract or parse ids in the package; that would couple the solver
  to the API id format. The tie only chooses which identical copy yields, which is invisible in the result.
- **Q2** Yes, with a limit: allow the >0.3 m drift only for **non-essential** point-relation items, and only when the candidate
  places more essentials (finding 2's essential branch). Drifting is milder than being dropped, which decision 3 already allows.
  Essential items keep the drift veto.
- **Q3** `added + 1` is acceptable. Under finding 2 the non-essential branch keeps today's `gain + 1`, and `added + 1` applies
  only in the essential branch.
- **Q4** `AiCallRecord.issues` is acceptable. The list is already value-free and already logged; keep the spec asserting it is
  never persisted. An observer would duplicate the parse path.
- **Q5** Accept immediately, as finding 10 widens it. A retry for one ceiling light buys nothing the solver default does not
  already give.
- **Q6** Use additive `out/` (finding 8) and the frozen brief index (finding 7). No `out-e10`.
- **Q7** Keep the round 3 arms without E9g simulation, for comparability. In `--importance`, set a headboard to `priority: 0,
  essential: false` when the captured requests include a `yatak`, as `pipeline.ts` `yields` ranks it, and list the 6 inputs. Do
  not add E9g to `density-sim.ts` now.
- **Q8** Objects only is right. Owner confirmation goes through the orchestrator. Also check that the EXAMPLE (`brief.ts:101-111`,
  `hali` p3 `mustHave:false`) is not read as contradicting the new rule. It has no user text, so it is fine, but the prompt
  reviewer should confirm.
- **Q9** No emulation. Round 4 (made conditional-required, finding 14) is enough.
- **Q10** $50 Haiku allowance granted 2026-10-31, no end date, about $0 spent, hard stop at $45 cumulative. Write this into 5
  and drop the date-window question. The plan (about $2.1, ceiling about $2.6) is well inside it.
- **Q11** Fallback trigger: the post-solve `densityRatio` (`layoutDensity`, already reported by `quality.ts:385`) above the
  room type's E9e cap plus a margin, calibrated on the same cross-tab. If that does not separate either (balanced accuracy
  < 0.6), stop E10d and report to the owner. Do not invent a new geometric proxy.
- **Q12** Keep it after the reseat fallback, on the post-fallback winner and its variant (finding 3). Both target "an
  essential unplaced for room". Running the cheaper targeted fix first and the broader one only if still needed keeps the
  budget fair. Report how often `displaceRetry` is `skipped`. If more than 5% of the triggered hs inputs are skipped, revisit
  before E10d.

## Spend and judge plan

Caps, the sequential rule and the `cumulative + cap ≤ $45` check are sound. Record the pre-P0 total as $0.00 with the
evidence (sum of `costUsd` since 2026-10-31). The judge protocol is unchanged and fine. Add the held-out slice (finding 14) and
three-arm tooling (16). In the round 3 report, list the E9 = E10 byte-identical pairs used as the null control, by count, per
split.

## Re-review 2026-11-01 (spec as revised at `1f5ae6b6`)

Scope: the rewritten E10e (4.6), round 3 (6), spend (5) and Q13-Q20. Background read: `AI-07-E10d-validation.md` and
`AI-07-E10d-review.md`. The code was only read; no paid call was made.

### Verdict

**Approve with changes.** One prompt change plus a code guard, measured in one paid baseline, is the right size, and G1 is the
right guard. Fold findings R1-R4 into the spec before E10e-a is implemented. R5-R9 can go in during implementation.

### Findings

**R1. High: a fixed cap on optional items ignores what the essentials already take.**
- The spec (lines 298-303) caps model-added optional floor items per area band, independent of the brief.
- The E10d diagnosis (`AI-07-E10d-validation.md:144-149`) is that cramped hard rooms are crowded *by essentials*: 290 of 540
  placed FLOOR items are essential, and the intrusion pairs are essential-essential.
- So a small room whose user names five floor items is offered the same number of extras as a room whose user names one. The
  rooms that most need restraint get the most room for extras.

*Resolution (same unit, still deterministic):*
- `CAPACITY_BANDS` gives the **total** number of floor-object instances per band.
- The guide says: "at most N floor-standing items in total, named ones included; if the named ones already reach N, add no
  floor-standing extras".
- G1 allows `max(0, N − exempt floor instances)` optional instances, where exempt = named, mustHave or pinned.
- The signal sent to A1 can stay brief-independent (it is still N). The arithmetic is applied in `planSlots`, which already sees
  the brief.

**R2. High: the $0 simulation cannot test G1 on the old briefs without emulating the prompt.**
- 4.6.3.2 (lines 380-395) runs G1 over `metaOf` slots from the frozen briefs.
- In those briefs only 46% of hard-suite eval essentials are `mustHave` (memo 0.1). G1 will therefore drop optional slots that
  the new rule is meant to turn into exempt named items.
- The gate "eval essentials lost to the guard ≤ 1/100" then measures the *old prompt*, not the guard. It fails by construction.
  The same is true of P1 (R7).

*Resolution:* run two simulated arms and gate on the emulated one.
- **raw**: today's `mustHave`. This is the worst case, "the model ignores the named rule".
- **emulated**: `mustHave ∪ eval essential` as a stand-in for "named → exempt". It is an upper bound of the prompt's effect,
  since eval essentials are close to named items.
- Pre-register: the proxy gate (−30%) and the guard-share gate (≤ 10% of core) apply to the emulated arm. Raw is reported.
- In the emulated arm, essential loss is 0 by construction, so it is not a gate there. The real essential-loss gate moves to P2,
  where it already is (line 409).

**R3. Medium: the calibration rule is ill-defined and fits few rooms.**
- Line 377: "the proxy rate stays at or below the rate of uncramped core rooms of that band". The proxy rate of uncramped rooms
  is 0 by definition.
- Line 374 counts *placed* optional instances, but G1 caps *planned* instances. Planned is at least placed, because of
  NO_MATCH, budget and solver drops.
- `usableFloorM2` is a function of the room alone. The hard suite has about 36 rooms (`hardsuite-rooms/`) spread over five
  bands, so each band cap is fitted on about 7 rooms with their repeats.

*Resolution:*
- Count planned floor instances with `planSlots` on the frozen brief, the guard's own unit.
- Define the reference rate per band as the proxy rate of core inputs in that band at their median planned count.
- Report the number of distinct rooms per band. If a band has fewer than 5 rooms, take its cap by monotone interpolation from
  its neighbours.
- Require the caps to be non-decreasing in area.
- Alternative with less risk of overfitting: a single fitted parameter, `N = floor(usableFloorM2 / a)`, with bands only for
  display. Choose one and freeze it before P2.

**R4. Medium: no live state should run the guard with the old prompt.**
- Line 578 makes the guard live in E10e-a "on the old prompt". With the old prompt it drops about half of the hard suite's
  named items (R2). No deploy is planned, but the branch would sit in a state that loses named items.

*Resolution:*
- E10e-a ships `capacity.ts`, `planSlots(optionalFloorCap)` and `--capacity` with the pipeline **not** passing the cap.
- E10e-b adds the pipeline wiring, the prompt and the `named` field (Q13) together.
- This also removes the case for P1 (Q20).

**R5. Medium: the drop unit and its reporting (Q14).**
- Instances before whole slots is right. Two caveats:
  1. Never trim a seat slot (`sandalye` with a kept `yemek-masasi`, or the E9e seat group) below 2. The fallback is to drop the
     table and its chairs together, or neither. Otherwise a dining table can be left with one chair.
  2. Trims must be reported. Today's quota trim at `slots.ts:165-168` is silent and must not be the model.
- `DroppedSlot` (`slots.ts:42`) is slot-level and has no count. Emit one `ROOM_FULL` row per trimmed instance (fresh `slotId`,
  same category), so the receipt and the eval count each one as missed.
- Order: lowest priority first. Within a priority, trim count > 1 slots down to 1 before dropping a whole slot. Ties go to the
  later slot in the model's order.

**R6. Low: mustHave inflation needs `named` to be measurable.**
- Line 366 defines inflation over "object slots that are not eval essentials". With `named` (Q13), add named precision and
  recall against eval essentials, and inflation of `named` itself (extras the model marks named to dodge the cap).
- The gate stays at +15 points.

**R7. Low: the reference for P2 if P1 is skipped.**
- Without P1, P2 is compared with `e9e-*`. That comparison mixes E9g, E10b, E10c, the prompt and the guard, which matches the
  owner's "one combined change".
- Attribution is still possible after the run:
  - the guard's drops per cell (logged);
  - `--strip-importance` on `e10e-*` (the solver's share);
  - E9g-affected cells listed (as in 5.2).
- State in the result that the prompt and the guard cannot be separated.

**R8. Low: guide text vs the code table.**
- The guide says "rugs, lamps and wall, ceiling or surface items do not count", but the model cannot see
  `FLOOR_OBJECT_CATEGORIES`. Borderline categories (pouf, side table, plant stand, nightstand) will be counted differently.
- This is acceptable because the guard is the enforcer. Measure it: report per cell the model's planned optional floor count
  vs the cap, and how often the guard acts.
- Also update the `EXAMPLE` (`brief.ts:101-111`) if `named` is added.

**R9. Low: round 3 sizing.**
- Matching by `briefId|templateKey|repeat` across runs is right. The held-out slice and the `briefFidelity` veto are good
  additions.
- A cross-run E8 test-retest is only valid for E8 scenes, which line 548 already limits it to.
- Pre-register the hard-suite pair count expected after missing arms are left out. If it falls below 85, report the power
  (+0.30 at SD 0.86) before anything is rendered.

### Answers Q13-Q20

- **Q13: agree, add `named: z.boolean()` as a required slot property.**
  - `BriefSlotSchema` (`stages/brief.ts:10-21`) has 6 required properties and no optional ones. A required boolean does not
    count against the measured limit of 10 optional properties, and it needs no `oneOf` or bounds.
  - `mustHave` alone mixes two meanings: "the user asked for it" and "the room cannot do without it".
  - The guard exempts `named || mustHave || pinned`.
  - Wiring:
    - pinned slots → named true;
    - slot merge ORs `named` (as `mustHave` at `slots.ts:112`);
    - cached briefs without the field read as `named: false` (frozen index and `metaOf` unchanged);
    - snapshot updated.
  - The rule "named → mustHave" can stay in the prompt for the budget path.
- **Q14: instances first,** with the seat floor and per-instance rows (R5).
- **Q15: reuse `ROOM_FULL`.** Do not add a cause: `UNPLACED_CAUSES` (`propose.types.ts:31`, strict receipt enum at `:92`) would
  need a forward-only receipt change. Guard rows can already be told from the E9e pre-A5 rows, because they have
  `itemId: null` and the pre-A5 rows carry a request id. Tag them in the eval only.
- **Q16: `floorArea` minus existing and captured footprints is enough.**
  - Door swing and the walkway strip are roughly constant per area and are absorbed by the calibration.
  - Subtracting them would tie the signal to solver geometry.
  - If narrow rooms come out as outliers in R3's table, add the shorter bbox side (`roomSummary.bboxM`) later, as a second
    input.
- **Q17: fit on the proxy; use the judge tags only as a check.**
  - The judge's 294 tagged renders give about 60 per band, and they are the same inputs round 3 judges again.
  - Report each band's judge CRAMPED rate next to its cap. If a band shows the proxy and the judge disagreeing by more than
    2×, flag it; do not refit.
- **Q18: agree, FULL_ROOM only.**
  - `PLACE_ONLY` has no brief and no `planSlots` (`pipeline.ts:338`); its items are the user's own choice, which means named.
  - `PICK_ONLY` places nothing, so CRAMPED does not apply.
  - In FULL_ROOM, existing furniture is subtracted through `usableFloorM2`. That is the intended effect; moved items do not
    exist in this mode.
- **Q19: acceptable as the pre-registered test; no fourth arm.**
  - Real proposals are what the owner will see.
  - A replay-paired arm adds about 30% more judge work and mixes calibration across arm types.
  - The solver/guard share is already covered at $0 (R2 emulated arm) and by optional round 4. Keep round 3 at three arms.
- **Q20: agree, skip P1.**
  - On the old briefs it measures R2's artefact: named items not exempt.
  - With R4's split there is no live code-only state to confirm.
  - It saves about $0.8. P2 is compared with `e9e-*`, with R7's attribution.

### Spend

- Cumulative $0.010.
- P2 is estimated at about $1.0-1.3, with caps of 0.35/0.40/0.35/0.30 and $0.40 contingency, for a ceiling of about $1.7. That is
  far inside the $45 stop.
- The `named` field adds a few output tokens per slot, which the estimate already absorbs.
- No other spend applies (judging is subscription).

## Re-review 2 2026-11-01 (spec "Revision 2", evidence `AI-07-E10e-a-validation.md`, uncommitted tree at `4f0e1b30`)

Scope: E10e-a/b/c (4.6.1-4.6.4), the P2 gates (4.6.6), the round 3 pass rules (6) and Q21-Q27. The code was only read; no paid
call was made.

### Verdict

**Approve with changes.** Decision 5 is implemented faithfully. Removing the guard (E10e-a) is clean. The `named` contract with
`mustHave ||= named` is right. Fold in R2-1 to R2-4 before E10e-b/c. R2-1 must be fixed **before P2**.

### Findings

**R2-1. High: E10b's absolute `keepsEssentials` turns the E9 c31|1 fix into a regression once named items are essential.**
- `keepsEssentials` (`solve.ts:591-595`) rejects any retry that loses an essential that `first` places. It is applied first in
  `keepWithImportance` (`:577`) and in the reseat keep (`:512`).
- c31's brief names `perde` among 8 essentials (`hardsuite-briefs.json`, c31). The E9 retry for c31|1 places the desk, bookcase
  and lamp *without* the curtain. That is the case the no-loss retry was built for.
- Under named → essential, that retry gains 3 essentials and loses 1, yet it is rejected. This is the emulated `e9c0` `--gate`
  exit 2: 6 → 4 placed (`AI-07-E10e-a-validation.md:215-221`).
- P2 makes this the live behaviour for every brief that names a curtain, a lamp or a wall item alongside crowded furniture.

*Resolution (E10b follow-up, $0, before P2):*
- Keep essential **roots** absolute.
- Allow a non-root essential (WALL/CEILING/SURFACE, or a non-root FLOOR member) to be lost only when the candidate places at
  least **2 more essentials per essential lost**. That is E9's 2-for-1 one tier up.
- Count `essentialTrades` separately.
- Tests: c31|1 fixture under emulated importance → 6 placed; an essential root is never traded; 1-for-1 between essentials is
  rejected.
- Gate: `e9c0` and `e9e` emulated `--gate` exit 0, with the residuals in the allow-list reviewed.

**R2-2. Medium: compact-first can break what was asked for in size-defining categories.**
4.6.3.4 ranks the whole category by `width × depth`. The smallest products are often a different item for the user:
- a single bed when an adult double bed is meant;
- a 2-seat dining table with 4-6 named chairs;
- a 1-door wardrobe.

Haiku picks, but the list order is the lever (compact rows first). The briefFidelity veto would catch this, but only after P2.

*Resolution:*
- (a) Restrict compact candidates to footprints ≥ 0.6 × the median footprint of today's top 8 for that slot, "a compact
  version of the same thing".
- (b) For `yemek-masasi` with planned seats, require seat capacity ≥ planned chairs. If that is not derivable from dims,
  exclude the category.
- (c) Exclude `yatak` (adult) from compact-first, or bound it at the same 0.6 rule.
- Report per category in the `--compact-sim` table.

**R2-3. Medium: the no-regression CRAMPED gates are inside run-to-run noise.**
- P2: proxy "not above `e9e-hs` + 2 inputs" (4.6.6). The proxy fires on about 29 of 97 hard inputs, a binomial SD of about 4.5
  inputs. The comparison is also unpaired, with fresh briefs.
- Round 3: "E10 CRAMPED ≤ E9 count" (6). At about 15 tags per arm, the Poisson SD is about 4, so a no-change arm fails about
  40% of the time.

*Resolution:*
- P2: compute the spread empirically from the existing hard runs (`e9b-hs`, `e9d-hs`, `e9e-hs`, `e9c0-hs`, same solver
  family). Set the margin at their max − min, or 2σ, whichever is larger. Record it before P2.
- Round 3: pass if E10 ≤ E9 + 3 **and** a paired exact McNemar test over requests tagged in both arms does not show E10 worse
  at p < 0.1. Pre-register this.

**R2-4. Medium: the warning text makes a claim the pipeline cannot guarantee.**
- The tr text "istediğiniz parçaların hepsi yerleştirildi" (en: "everything you asked for is included", 4.6.2.4) is fixed
  before the solve.
- The warning fires on the planned count, but requested items can still be `NO_MATCH`, `NO_FIT` or `BUDGET` drops.

*Resolution:*
- Neutral text: tr "Oda bu kadar eşya için küçük; yerleşim kalabalık görünebilir." / en "This room is small for this many
  items; it may feel crowded."
- Alternatively, keep the claim and emit the warning only when every requested instance is placed. The neutral text is
  simpler.

**R2-5. Low: one capacity number, three uses.**
- Block 1 `capacity.floorItems` (prompt), the warning and the tight trigger all use the `a` re-fitted for the warning
  (4.6.4.1). Make that explicit: the model must not see the provisional a = 2.0 in P2.
- Freeze `CAPACITY_RULE` in E10e-b (or E10e-c, if it lands later) before the P2 prefix hash is taken.

**R2-6. Low: the $0 compact replay attribution.**
- Same-rank substitution (4.6.4.3) is a fair emulation. Add `essentialTrades` and `ROOM_FULL` (density cap) counts to its
  table: smaller footprints change the E9e density estimate and so which extras the cap drops.
- The A3 pool going from 8 to 20 rows (`RELAXED_POOL`) on every tight floor slot: also report the A3 query count and
  `candidates` token deltas. Selection input tokens do not change, because 8 rows are still sent.

**R2-7. Low: web.** `AiReview.tsx` handles proposal warnings per code (`REPAIR_SKIPPED`, `:369`), so an unknown code is
already ignored. The test should assert that. The `apps/mobile` WebView editor uses the same bundle; no separate change is
needed.

### Answers Q21-Q27

- **Q21 — agree, keep it.**
  - It is one prompt change anyway, and the sentence only shapes the model's own extras. Core briefs carry more model-added extras than the hard
    suite (96/656 optional slots there), so it can matter on core; the share is not measured yet.
  - Condition: R2-5. The guide number must be the frozen, fitted N.
  - Report core optional floor extras per band, before and after.
- **Q22 — confirm.**
  - The E9e cap's `keep` uses `inst.keep` = `slot.mustHave || pinned` (`pipeline.ts:701`). With `mustHave ||= named` set in
    `planSlots`, the cap never drops a requested item, and it is consistent with decision 5.
  - Residual: an item the user named but the model failed to mark `named` can still be dropped. Report density-cap drops of
    eval essentials in P2, each listed, as for the guard before.
- **Q23 — agree: no numbers and no schema change.** The receipt `warnings` is `{ code, itemIds }` strict
  (`propose.types.ts:94`), and a text without numbers needs no detail. With R2-4's text.
- **Q24 — 6/2 is acceptable,** with R2-2's floor and exclusions. Named slots need no different split, because the 0.6 × median
  floor already keeps "the same kind of thing", and size wishes are not visible to code.
- **Q25 — agree: no.** The compact-first order is the lever. A second prompt change would make P2 two changes.
- **Q26 — count form.** It uses the same unit as the warning and needs no second A3 pass. Keep the 40% firing cap and report
  the tight share per distinct room (R3's concern applies).
- **Q27 — disagree with "after P2": re-check before P2, at $0.**
  - The emulated arm already shows the mechanism on the canonical case. P2 would otherwise spend the paid baseline on a known
    regression.
  - Fix per R2-1 and re-run the emulated `e9c0`/`e9e` `--gate`.
  - After P2, keep c31|1 (and any other emulated-gate residual) as a named watch item on `e10e-*`.

### Spend

- Unchanged: cumulative $0.010. P2 about $1.0-1.3, ceiling about $1.7 with contingency.
- E10e-c's larger A3 pools are DB reads, not Haiku tokens; candidate-mode runs are $0.
