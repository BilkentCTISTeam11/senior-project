# AI-07 E9 no-loss retry: independent review of 29d5678e

Reviewer: independent code-review sub-agent, 2026-10-31. Scope: `git show 29d5678e` (base 0dcfdb5b) on `feature/ai-assistant`:
`packages/scene-engine/src/layout/solve.ts` (`solveLayoutWith`, `preferenceSolve`, `solveWith` promote / transaction changes),
`types.ts`, `noLoss.test.ts`, `e9c.test.ts`, `performance.test.ts`, `apps/api/test/live/eval/layout-replay.ts`
(`PLACED_DROP_GATE`, `placedDrops`), `apps/api/src/ai/eval/eval-layout.spec.ts`. Context read: `AI-07-E9-judge.md`
(c31|1), `AI-07-E9d-replay.md` ("No-loss retry"), `AI-07-E9d-review.md` (R1, R2), `AI-07-E9-layout-spec.md` (6.2, S2).

## Verdict

**Changes requested before this is kept.** The mechanics are correct: the trigger, shared budget, determinism, `search` summing
and the transaction plumbing are sound, and every check I ran passes. The problem is the keep rule. It counts items, and on the
corpus it often swaps a brief essential (the bed, the sofa) for a group of small items (a dining table with four chairs). In
12 of the 22 retries kept on `e9d-*`, an essential named in the brief is lost. The R1 pinned guard does not catch this
because it ignores an item the retry drops entirely. Named-orientation errors also rise 12% relative, which is outside S2.
The documented claims "0 inputs lose items vs E9d" and "all within the S2 5%" are not accurate as written.

## What I ran (no install, no stash, no paid or live call, nothing written under `out/`)

| check | result |
| --- | --- |
| scene-engine `vitest run` | 46 files, 830 tests pass |
| scene-engine `tsc --noEmit` | clean |
| API `vitest run src/ai/eval/eval-layout.spec.ts` | 10 tests pass (the API uses vitest, not jest) |
| replay `e9c0-ta e9c0-tb e9c0-v e9c0-hs --gate`, dist `index.cjs` sha256 a99796d2 (= the 29d5678e build) | exit 0; 497 inputs, deterministic 497/497, placed 2992 -> 3052, inputs losing >= 2: 0, unshippable regressed 0, retry run/kept 66/23, p50/p95/max 13/87/300 ms, cost max 85,460. Matches the doc. Output: `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif/c64d75fc-c2ba-43ae-a70f-78a4fe4fef33/scratchpad/e9nl-review-replay/` |
| item-level diff of the kept retries (scratch script over `e9d-*`, where the capture is the E9d result, i.e. the retry's "first") | 22 retries kept; **13 drop an item the first result placed**; 12 drop a brief essential; 8 drop an item with a point relation (`centeredOn`/`beside`/`under`) |

Item-level detail (capture -> retry; categories with their model relation keys):

- Bed lost (essential): b23 bedroom-small|1, |2, |3, b23 home-office|1, |3, b14 bedroom-small|3, c25|1, c25|2. In b23 the bed is
  traded for `yemek-masasi` + 4 `sandalye` + `avize-sarkit`. In c25 (16-year-old's room; `yatak` is a `mustCategory`) it is
  traded for a desk and a wardrobe.
- Sofa lost (essential): b23 bedroom-large|1, |2, |3, b23 home-office|3 (where both bed and sofa are lost).
- Bookcase lost (essential): b16 home-office|3 (traded for a desk chair, a rug and a curtain).
- Curtain lost: b14 home-office|3.
- Pure gains (superset): 9 of the 22, including c31|1 (+curtain), b07, b15, b18, b24, c10 and b14 bedroom-small|1, |2 and
  home-office|2.

## Findings

### 1. Major: the count-only keep rule trades brief essentials for many small items

`packages/scene-engine/src/layout/solve.ts:272`:

```ts
const kept = retry.placed.length > result.placed.length && !pinnedDrift(input, retry, result);
```

A dining group is one table, four chairs and a pendant: six items. A bed is one. The rule therefore prefers the dining group
even when the brief asks for a bed first, as in b23 ("Yatak, kanepe, yemek masası", all three essential). The judge's
`MISSING_ESSENTIAL` is exactly what this retry was meant to fix (c31|1), and the same rule now creates it on other inputs.
The doc's "inputs losing items against E9d: 0" (`AI-07-E9d-replay.md:309`) compares counts only. Per item, 13 of the 22
kept retries lose something.

c31|1 itself is a good trade (wardrobe out; desk, bookcase and lamp in, all essential), so the idea is right but the measure
is too coarse.

**Fix (pick one, then re-run both replays and the item diff):**

- (a) Rank by placed **roots** (group anchors and standalone items) instead of items, keeping item count as a tie-break inside
  the retry rule. b23 then ties (bed vs dining group) and keeps the first result, while c31|1 still gains (desk and bookcase
  are roots). c25 would still trade the bed for desk + wardrobe, so combine with (b).
- (b) Do not keep a retry that drops a root carrying an explicit model relation (`against`, `centeredOn`, `zone`) that the
  first result placed, unless it places more such roots. Check whether c31|1 survives this: the wardrobe has `against`.
- (c) Carry slot priority or essentials into `LayoutInput` (the proposal knows its slots) and let a dropped essential veto the
  retry. This is the most faithful option but changes the input contract, so it is an owner/architect decision.

In every case, add the item-level diff (lost ids and categories per kept retry) to the replay report so a swap is visible.

### 2. Major: the R1 pinned guard is bypassed when the retry drops the pinned item

`solve.ts:317` (`pinnedDrift`): `if (!a || !b) return false;`. An item with a model point relation that the first result
placed and the retry drops is not counted as drift. Dropping it is the extreme case of drifting, yet it passes the guard. On
`e9d-*`, 8 kept retries drop such an item (a `centeredOn` bed, an `under` rug). So the claim "pinned guard 0 of 1711" and
"explicit model relations still win" only covers items that both results placed.

**Fix:** in `pinnedDrift`, return true when `b` (reference) is placed and `a` (candidate) is not. Or count dropped
point-relation items separately and veto on them. `preferenceSolve` shares the helper; check whether the E9d plain/preference
choice changes (it should not in practice, since its keep rule already demands a superset at equal count). Add a unit test
where the retry places +2 by dropping a `centeredOn` bed.

### 3. Medium: named-wall orientation is traded for members, and S2 is exceeded

`solve.ts:1301`: `if (noLoss) score[1] = score[1]! + EXPLICIT_VIOLATION_WEIGHT * missed;`. This makes "anchor side-on to its
named wall" tie with "one member left out", so `missed` decides and the anchor's explicit wall orientation gives way. Two
consequences:

- It applies to every soft member of that transaction, including E9c group-default members that were never promoted, not
  only to the promoted dependents that motivated it. Restricting the extra weight to missed **promoted** members would
  narrow it.
- `orientationErrorsNamed` goes from 0.165 to 0.185 on `e9c0` (+12% relative) and from 0.182 to 0.196 on `e9d` (+7.7%). Both
  values are above 0.1, so S2's "<= 5% relative" applies (spec 6.2). The doc line "All within the S2 5%"
  (`AI-07-E9d-replay.md:331`) is therefore wrong for this metric. Named orientation was E9b's headline fix (0.527 -> 0.165).

**Fix:** either narrow the weight as above and re-measure, or record this as an explicit S2 exception with its cause and put
it to the owner together with finding 1. Correct the doc sentence either way.

### 4. Low: `retryTransaction` skips the envelope attempt even when no transaction will run

`solve.ts:1378-1379, 1389-1413`. `retryTransaction` is true whenever any promoted request depends on the head. If
`softMembers()` then filters every one of them out (another dependency not placed yet, a multi-request group, already
failed), `soft.length === 0` and no transaction runs. The head then goes to `attempt(undefined)` and never gets the
`attempt(envelope)` it would have had. This affects the retry solve only and is bounded, but it is a silent loss of the
envelope preference.

**Fix:** compute `softMembers()` first and set `retryTransaction` only when it contains a promoted dependent. Otherwise take the
normal envelope path.

### 5. Low: diagnostics semantics (no behaviour change)

- The E9c release test going from 2 to 3 transactions (`e9c.test.ts:550-554`) is not a semantic change to placement. The retry
  ran a transaction (sofa + coffee table), placed nothing more, and was discarded. It is consistent with E9d's rule that
  `search` sums every solve. `search.transactions`/`transactionCost` now describe effort across solves, not the returned
  scene. Say so in the `types.ts` doc comment of `transactions` (today it reads "group transactions run").
- A retry skipped because the budget is exhausted (`solve.ts:269`) leaves no trace: `noLossRetry` is absent, exactly as when no
  item qualified. The 64-item perf crowds rely on this. Consider `noLossRetry: { kept: 'skipped', promoted }` so the replay can
  count budget-starved retries.
- `sumSearch` and the spread order (`...winner.search`, then the sums, then the first solve's `preferenceResolve`) are correct for
  both winners. I checked that the summed fields override the winner's own fields and that no other `search` field exists.

### 6. Low: the replay gate line is sound but count-only

`layout-replay.ts:86, 155-159`. `baseline.placed - candidate.placed >= 2` per input, listed by `brief|template|repeat cell`,
fails `--gate`. Unit-tested, including gains and single losses. It would have caught c31|1 (6 -> 4) and the five other E9d
inputs named in the doc, so it does what the judge asked. It cannot see the swaps in finding 1: the b23 inputs go up in count
while losing the bed. Single-item losses stay in the aggregate only, which matches spec 6.2 ("placed count drops <= 2%").

**Fix (suggested):** add a second listed line for inputs that lose a brief **essential** category against the baseline arm.
`briefs.json` and `hardsuite-briefs.json` carry `essentials`, and the replay has the brief id. Gate on it, or at least report
it.

### 7. Nit: doc wording

- `AI-07-E9d-replay.md:309`: "inputs losing items against E9d: 0" should read "losing placed **count**", with the per-item
  figure (13 of 22 on `e9d`) next to it.
- The commit message and doc say the retry is kept when it "places more items and moves no model point-relation item". Add
  "...that both results place" until finding 2 is fixed.

## Checks that hold

- **Trigger:** `PARTIAL` plus at least one `NO_FIT`/`WALKWAY_BLOCKED`/`BLOCKED`/`NO_WALL`. `SEARCH_LIMIT` and
  `DEPENDENCY_UNPLACED` are excluded with a correct rationale. `NO_SUPPORT` is not promoted, which is reasonable because a
  host-less surface item gains nothing from going first.
- **Keep rule mechanics:** strictly more placed and no drift; a tie keeps the first result (`noLoss.test.ts` coffee-table
  case). The 0.3 m guard reuses `USE_ZONE_LIMITS.pinnedDriftM` with candidate = retry and reference = first, the right
  direction. Its only gap is finding 2.
- **Shared budget:** `left` is computed from the first result's `search`, which already sums preference + plain. The retry gets
  `left` with no `ranked` cap, and is skipped at `<= 0`. Per-solve overshoot stays at one pose, as before. The perf test bounds
  (`+10_000` cost, `+64` total) still hold, and on the corpus cost max is unchanged (85,460).
- **Determinism and order independence:** `promote` is used only for membership. `promotedDependents` is sorted by `priority`.
  The replay is deterministic 497/497, and the unit tests reverse requests, relation items and the product map.
- **E9d interaction:** the retry uses the keys of the kept solve (preference or plain) and keeps the first solve's
  `preferenceResolve`. **E9c interaction:** dependents enter the existing transaction (25% sub-budget, 8-member cap, released
  members get their `checks` restored). Their order edges are ignored for promoted extras only.
- **Explicit relations:** every relation and pose rule stays in force inside the retry. The weakening is in what the keep
  rule and the transaction score accept (findings 1-3), not in candidate generation.
- **Worst-case time:** bounded by the shared `LAYOUT_LIMITS` across all three solves. Replay p95 rose 67 -> 87 ms and max is
  300 ms, still below E8's capture.

## Trade-offs as reported

- Cohesion -1.7% (all) is within S2 and acceptable for +56 items.
- Named orientation up 12% relative is outside S2 and not acceptable without an owner-visible exception (finding 3).
- c31|1 dropping the wardrobe instead of desk + bookcase + lamp is a net gain for that brief, where all are essential and three
  outweigh one. But the same rule drops beds and sofas elsewhere (finding 1), and that is what has to change before keeping it.
