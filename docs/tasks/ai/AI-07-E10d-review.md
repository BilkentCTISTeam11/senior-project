# AI-07 E10d review (independent code review)

Reviewed: the uncommitted E10d change on `feature/ai-assistant` (base `9f50ed37`). That is `git diff` (`solve.ts`, `types.ts`,
`AI-07-E10-replay.md`) plus the new `packages/scene-engine/src/layout/yield.ts`, `yield.test.ts` and
`AI-07-E10d-validation.md`. Requirements: `AI-07-E10-spec.md` sections 3, 4.5, 8, 9 and 11; spec review findings 1, 6, 12, 14,
Q1 and Q11. Read-only review: no edits to code, nothing committed, nothing installed, no paid call. Reviewer outputs are in
`/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/c64d75fc-c2ba-43ae-a70f-78a4fe4fef33/scratchpad/e10d-review/`
(`ident.log`, `imp.log`, `same.ts`/`same.log`, `probe.ts`, `sumdiag.py`).

## Verdict

**The mechanism is correct and safe. Recommendation: do not commit it at T = 2 as an active solver pass. Revert the solver
change and keep the evidence (spec 4.5.6 record, validation, this review).** Keeping it is acceptable but not recommended. If
the orchestrator keeps it anyway, findings 3, 4 and 6 must be fixed first.

Why revert, in short:
- On live-shaped inputs E10d at T = 2 does **nothing for the gate it exists for**.
  - `e9e-hs`: the one input whose proxy clears (29 → 28) is `c35|3`, where the yield is the simulated `yatak-basligi`. Live never
    sends a headboard with a bed to the solver (validation note 11).
  - `e9c0-hs`: E10b 26 → T2 26.
  - So E10d's own contribution to the hard-suite proxy on live-shaped inputs is **0 on both corpora**.
- The only live-shaped T = 2 yield on `e9e` (`c34|3` `tv-unitesi`) costs an item the brief evaluates as essential. It clears a
  use-zone pair, but the walkway stays at 0.7 m. In that same room `gardirop` (p3) and `kanepe` (p4) stay unplaced
  `WALKWAY_BLOCKED`, because a post-pass cannot reuse the space it frees. Net: one fewer item, the room still cramped.
- It costs about 300 lines, a sixth `solveLayoutWith` parameter, a `solve.ts` ↔ `yield.ts` import cycle, and +16% solve p95 on
  `e9e` (194 → 225 ms). It also changes `search` on 105 of 495 `e9e` inputs that trigger without a yield.
- E10e (named items become `mustHave`) shrinks the pool further. With 1-2 live-shaped yields per corpus, the round 4
  requirement ("yields fall by more than half on `e10e-*`", spec 6) becomes a coin flip on tiny counts (finding 6).
- Owner decision 1 is permission, not an obligation. The record shows the mechanism was built, measured and found ineffective
  at the pre-registered T. Reverting it costs nothing, and the code can come back from history if a later spec widens it (see
  "What would make it worth it").

## Independent verification

| check | result |
| --- | --- |
| dist vs src | `dist/index.cjs` (20:56) newer than `yield.ts`/`solve.ts`/`types.ts` (20:50); sha256 `e4b0f05b90c03063` as reported |
| `pnpm --filter @keyif/scene-engine test` | **49 files, 880 passed** |
| `layout-replay e9e-* --gate --expect-identical` (no importance) | **495/495 byte-identical**, deterministic 495/495, exit 0 |
| `layout-replay e9e-* --importance --reversed-check --gate` | reproduced 370/495, deterministic 495/495, reversed 495/495, yield drops 5, exit 0 |
| own yield-on vs yield-off solve over all 495 `e9e` inputs (`same.ts`) | 385 byte-identical; **105 triggered with no yield, identical except `search.cost`/`total`/`yielded`** (cost and total only grow); 5 yields, each a pure removal (other placements, unplaced entries, validator `ok` and reachability unchanged); 0 `skipped`; 0 differences of any other kind |

Point (4) of the brief is therefore confirmed. 370 vs 463 differs only through `search.yielded` and the trial cost on
triggered inputs, plus the 5 intended removals. No placement moves.

## Correctness and safety (point 1)

- **Only optional items as candidates.** `yieldable` (`yield.ts:89-101`) requires a request that is no existing item,
  non-essential, no light fixture, FLOOR on both the request and the placed item, no rug (`productKind(d,'FLOOR') !== 'rug'`,
  the same predicate as `layoutFloorObstacles`) and priority ≤ T. Correct. As **dependents**, though, non-FLOOR items, rugs and
  items above T can leave with their host (finding 3).
- **Dependents** (`yield.ts:105-129`): the union of model `dependenciesOf`, effective kind pairs and groups, and surface parents,
  followed transitively and sorted. `ids.every(optional)` (`:197`) keeps essentials, existing items and lights in place and
  blocks the host. No orphan can remain over the relations followed. `facing` is not followed (finding 4).
- **Revalidation** (`:214-226`): `validateScene` with the solver's own options. The layout-volume `ITEM_OVERLAP` warnings are
  carried over pairwise, which is correct because they are WARNING-only and pairwise (`solve.ts:1116-1122`). BLOCKs are compared
  by `issueKey` against the current validation. Unreachable openings are compared against the current set. A new BLOCK or a
  new unreachable opening rejects the candidate. Removing a floor obstacle cannot make an opening unreachable, so that guard is
  defensive and in practice unreachable. It is correct, but it is not tested (finding 5).
- **Determinism and order independence.** Candidates sort by priority, then area, then id. Dependents and pairs are id-sorted.
  The scene keeps the winner's order. `--reversed-check` gives 495/495, and so does `e9c0` per the validation.
- **Budget.** `solveLayoutWith` passes `limits − winner.search`. `winner.search` holds the summed `spent` on the retry paths and
  the preference solve's own cost on the early returns (`solve.ts:339-347`, `:441-455`), so `left` is right. Each trial and
  each revalidation is charged. `skipped` is set when a candidate meets an exhausted budget. One nit: the first trigger
  evaluation (`:161`: one 0.8 m raster plus an O(n²) zone-pair scan) runs on every importance input, even with no budget left,
  and is never charged (finding 8).
- **Without importance.** `solveLayoutWith` returns `winner` untouched (`solve.ts:286`), confirmed 495/495 above.
- **API.** `ROOM_FULL` is not in `REPAIRABLE` (`pipeline.ts:122`). A COMPLETE room that becomes PARTIAL only through yields
  therefore never starts a paid repair round (`needsRepair`, `:898-902`). Good.

## Findings

| # | severity | where | finding | fix |
| --- | --- | --- | --- | --- |
| 1 | **High (decision)** | E10d as a whole | The spec 4.5 proxy gate is missed (−3.4% / −3.7% vs −30%). E10d's own share on live-shaped hs inputs is 0 (above). The spec's mechanism check fails, and the judge (round 3) will see E10 ≈ E10b on hs. | Revert the solver part (`yield.ts`, `yield.test.ts`, the `solve.ts` wrapper and import, the `types.ts` additions `ROOM_FULL`/`yielded`). Commit the docs only: the 4.5.6 calibration record, the validation (marked "not adopted") and this review. Tell the owner that decision 1 was implemented, measured and parked. |
| 2 | Medium | `AI-07-E10-replay.md` added section, validation "Why the proxy hardly moves" | "Cramped hard rooms are crowded by essentials" overstates the case. Over the 29 flagged `e9e-hs` inputs: 8 have only essential FLOOR items, and 6 more are flagged only by essential–essential intrusion pairs. The other ~15 are crowded by **non-essential p3/p4** items: T = 3 clears 8 of them (`c19\|2`, `c32\|1`, `c15\|2/3`, `c27\|1/2`, `c08\|2`). Where p2 items exist (`c18\|2`, `c32\|1`, `c15\|3`), no single p2 removal restores 0.8 m (`probe.ts`), while one p3/p4 removal does (`sandalye` p3, `koltuk` p4, `yemek-masasi` p3, `tv-unitesi` p4). Brief priorities place almost all optional furniture at p3-p4, and acceptance is single-removal. | Reword: "crowded by p3+ items: essentials (about half) and p3–p4 optionals; T = 2 has almost no pool (14 placed p2 items on hs) and single-removal acceptance cannot combine p2 items". Add that E10d's own contribution on live-shaped hs inputs is 0 (the one hs fix is the simulated headboard). |
| 3 | Medium (if kept) | `yield.ts:105-129`, `:197` | Dependents are bounded only by "non-essential, no light, no existing item". There is no bound on priority, anchor or kind, so a p2 candidate can take a non-essential p4/p5 item with it. Concrete path: a seat facing a model-placed TV unit gets `pair.target = tv` (`effective.ts:188-193`), so yielding a p2 `tv-unitesi` also yields a non-essential p4 `kanepe`. At T = 3 this already happens: `b15\|bedroom-large\|1` yields a p4 `hali` as a dependent (implementer's `arms-e9c0.json`). Not observed at T = 2 on either corpus. The validation summary's "only optional low-priority non-rug FLOOR items yield" is true for candidates only. | Require every dependent to have priority ≤ T as well (a rug or SURFACE guest may stay exempt from the anchor/kind rule so no orphan remains). Otherwise skip the candidate. Add a test: a p2 TV with a p4 non-essential sofa paired to it does not yield. |
| 4 | Low-Medium (if kept) | `yield.ts:105-117` | `facing` is not a dependency. When a free TV unit gets its position from the seat (R1b, `effective.ts:208-221`), the TV depends on the seat, not the other way round. A yielded TV then leaves the sofa rotated towards an empty wall, and nothing re-solves its orientation. The same holds for any model `facing` target that yields without a pair. | Make a `facing` target of a placed item non-yieldable (simplest), or re-run the facing post-pass for the facers. Add a test. |
| 5 | Medium (if kept) | `yield.test.ts` | The tests miss the guards that make the pass safe and some of what they claim. (a) No test that a removal with a new BLOCK, a new unreachable opening or a new trigger (`worse`) is rejected. If those are unreachable by construction, say so in the doc comment rather than imply coverage. (b) "an existing scene item … counts as essential" (`:246`) only exercises the walkway trigger: the existing item counting as essential for a **pair** is untested. (c) "without importance … equals the yield-off solve byte for byte" (`:193`) is vacuous, because both arms skip the pass; the real evidence is the 495/495 replay. (d) Untested: the footprint tie-break (Q1), transitive or group-member dependents, a non-light SURFACE guest leaving with its host, a PARTIAL input keeping its earlier `unplaced` entries, and `litFixtureItemIds` being re-resolved. (e) Spec 4.8 wants every new solver test solved twice and reversed, but most hand-built cases call `yieldOptional` once without a reversed input (only two do). | Add (a) with a stubbed validation if needed, plus (b) and (d). Rename (c) or assert against an importance-free `solveRetries` result through the replay only. Run `yieldOptional` twice in the `blocking` helper. |
| 6 | Medium (process, if kept) | spec 6 round 4 condition | Round 4 is "required when yields on `e10e-*` fall by more than half against the E10d replay". With 5 / 6 yields per corpus, 4-5 of them simulated headboards that E10e/P2 captures will not contain, the condition is all but certain to fire on noise. | Before P2, restate the condition on live-shaped yields with a minimum count (for example "≥ 10 live-shaped yields on the E10d replay and a fall of more than half"), or drop it with E10d. |
| 7 | Low | `yield.ts:11`, `solve.ts:70` | Import cycle: `solve.ts` → `yield.ts` → `solve.ts` (`layoutFloorObstacles`, `layoutUnreachableOpenings`). It works today, because both sides use the other only inside functions and default parameters. It breaks easily once someone adds a top-level use. | Move the two floor helpers into their own module (for example `layout/floor.ts`), or call `yieldOptional` from a thin wrapper module. |
| 8 | Low | `yield.ts:161` | The first trigger evaluation is uncharged and runs even when `budget` ≤ 0. It is most of the p95 increase on untriggered importance inputs. | Charge it (one raster) and skip the pass when the budget is already out, reporting `skipped`. |
| 9 | Low | `yield.ts:111` | `effectiveRelations(input, parsed.data)` uses default `GROUP_OPTIONS`, while the winner may be the reseat-fallback variant (`reseatBesideChains: false`, E10b finding 3). The dependents can then differ from the relations the scene was solved with. It is harmless in practice (the union only grows), but undocumented. | Pass the winner's group options, or document why the default union is a safe superset. |
| 10 | Low | `c34\|3` case | A use-zone-only yield can remove an item while the walkway trigger stays, and items unplaced for `WALKWAY_BLOCKED` never benefit (a post-pass, no re-solve). This is spec-conformant, but it is the one live-shaped `e9e` yield and it loses a brief-evaluated item. | If kept: accept a use-zone yield only when the walkway trigger is not also failing, or only for intrusion pairs whose essential side has its zone **fully** cleared. Better as part of a later spec. |

## The listed deviations (point 2)

The validation lists 11 notes. All are accepted except as marked.

1. Proxy gate missed: accurately reported, and no rule was bent to rescue it. See finding 1.
2. Fixture rule as "an entry with `fixtureType !== 'NONE'`": **correct**. The literal spec expression would make every product
   without an entry non-yieldable.
3. Symmetric pair test, and existing items count as essential: accepted. It matches the registered metric and the
   partial-presence rule. Test gap 5(b).
4. "No new trigger" guard: accepted. It is conservative and costs one comparison.
5. Dependents as a transitive union: accepted. It is the right direction, but it is unbounded upward (finding 3) and ignores
   `facing` (finding 4).
6. Single-removal walkway acceptance: matches the spec wording. It is the main reason p2 items never lift a walkway
   (finding 2). A multi-removal rule needs a spec change.
7. Budget charge units: consistent with `solveWith`'s `count`. Finding 8 for the uncharged first check.
8. `yielded` present only when triggered, `maxYields: 0` as the E10b arm: correct, and verified (105 + 5 inputs).
9. No replay CLI flag for T, scratch script on `src`: acceptable for a $0 calibration. The dist equals src (hash checked).
10. No API spec change: correct. `ROOM_FULL` is not repairable and is already in the codes, i18n and AiSheet.
11. E9g confound: correctly flagged, and it matters more than the doc says. It makes the whole T = 2 hs proxy movement an
    artifact (finding 1).

## Diagnosis (point 3)

The diagnosis **partly holds**. Essentials crowd about half of the flagged hard rooms (8 essential-only, 6 essential–essential
pairs), and those are out of E10d's reach by design. The other half are crowded by p3/p4 optional items. T = 2 cannot touch them,
and T = 3 fixes them only by giving up items the brief evaluates as essential (`gardirop`, `tv-unitesi`, `konsol-dresuar`,
`vitrin`, `makyaj-masasi`). The lever that would move the proxy is therefore not a better post-pass at T = 2. It would be:
- a different priority signal (brief priorities do not separate "nice to have" from "core furniture" at p3-p4), or
- a re-solve that uses freed space, which is the E10b displacement idea extended to optional items.

Both need a new spec and an owner decision.

## What would make it worth it

Bring E10d back, from history, only with all three of these:
- a live-shaped corpus in which T = 2 has a real pool (for example after a brief change that rates optional décor p0-p2);
- the dependent bound of finding 3 and the `facing` rule of finding 4;
- a proxy movement on live-shaped hs inputs that is measurable without the headboard simulation.

## Summary for the orchestrator

E10d is correct, deterministic, budget-safe, byte-identical without importance (495/495 re-run), and changes no placement other
than the 5 intended removals (re-verified). But its effect on live-shaped hard inputs is zero, and its one live-shaped `e9e`
yield loses a brief-evaluated item without fixing the walkway. **Recommend: revert the solver change, commit the docs as the
record.** If kept: fix findings 3, 4, 5 and 6 first, then 7 and 8.
