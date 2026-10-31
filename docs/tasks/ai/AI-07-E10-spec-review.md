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
