# AI-07 E10e-w — Door and window products only when asked (spec)

Status: revised after the architect review (`AI-07-E10e-w-spec-review.md`, approve with changes; responses in §9).
Orchestrator decisions (2026-11-01):
- D1: silent.
- Ship w1 now at $0.
- w2 comes later, bundled with the next paid brief re-buy.
- Per review F2, the current-prompt half of the recall probe (about $0.04) runs **before any push of w1**. The orchestrator
  schedules it.

Implementation and validation: `AI-07-E10e-w-validation.md`.

## 0. Owner decision (2026-11-01) and evidence

- Door and window **products** (the opening slots: `kapi`, `pencere`, and any other category whose layer is DOOR or WINDOW)
  are planned only when the user explicitly asks for them. Otherwise the **server** removes them deterministically. This does
  not rely on the Haiku prompt alone.
- Curtains and blinds (`perde`, `stor`) are not openings and are out of scope. Their layer is TEXTILE.
- Evidence comes from `AI-07-E10e-P2-diag.md` §1 (Q1). 15 of the 23 hard `NO_FIT` are unrequested `pencere` slots. They fail at
  A3 because the fixture's smallest window is 1.4 m and the room windows are 0.9-1.2 m.

**$0 re-check (this spec, §5.1).** The re-check uses the `named-e10e.json` and `caps-e10e.json` extracts from P2. 484 of 486
captures match exactly; the other 2 are ambiguous.
- Every planned opening slot in `e10e-*` is **unnamed**: 23 expanded slots in 9 captures, 0 named.
  - hard: 6 `kapi` and 15 `pencere`;
  - validation: b10\|3 `bedroom-small`, 1 `kapi` and 1 `pencere`.
- No eval brief text asks for a door or a window. I searched `briefs.json`, `hard-briefs.json` and `hardsuite-briefs.json`: the
  only hits are the room metadata `suiteExpect.doors/windows`.
- The rule removes exactly these 23 slots.

## 1. The rule

### 1.1 Which slots

An **opening slot** is a brief slot whose `layerOf(category)` is `DOOR` or `WINDOW` (`vocabulary.ts:155-158`).
- Today that means `kapi` and `pencere`.
- Use one helper, `isOpeningCategory(slug)` (`vocabulary.ts:172`), built on `layerOf`. Do not use a second hard-coded list.
- Review F8: `layerOf` itself hard-codes `kapi` and `pencere`. A new opening category therefore still needs a `layerOf` edit,
  and the candidate opening-fit path keys on `openingKind`. Once `layerOf` knows a category, the rule follows it.
- `isItemSlot` and the expansion test use the helper too. This is a no-op today.
- `perde`, `stor` and `kornis` are not affected. `kornis` is excluded from the vocabulary anyway (`vocabulary.ts:129`).

### 1.2 What counts as "asked for"

A slot counts as asked for when any of the following holds.

1. **`named === true` on the brief slot**, after the duplicate merge, which ORs `named` (`slots.ts:118`).
   - `named` already exists on every brief slot. It is required in `BriefSlotSchema` (`stages/brief.ts:20`).
   - `named` is not restricted to object slots in the schema. Only `planSlots` ignores it on **surface** slots
     (`slots.ts:105`).
   - `kapi` and `pencere` are not surface categories, so they are already "object" slots. The prompt's category list prints them
     with kind `object` (`stages/brief.ts:103`), so the `named` rule line (`stages/brief.ts:130`, "every object category the user
     explicitly asks to add") already covers them.
   - **No schema change is needed.** The measured Haiku limits stay as they are: 0 optional properties and 0 union parameters on
     the brief.
2. **A user-pinned product of that category.** The brief slot of a pinned category is already skipped (`slots.ts:93`). The
   pinned product is its own slot `p<i>` (`pinned.ts:26-30`, `named: true`) and is never seen by this rule. No change.
3. **Not covered by this rule:**
   - door/window products already in `scene.openings` and the user's room openings: they are not slots;
   - PLACE_ONLY, which has no brief (`pipeline.ts:355`);
   - the alternatives endpoint, which does not use `planSlots`.

**Not "asked for":**
- `mustHave: true` without `named`. The model's own must-have is not a request.
- A high priority.
- A brief text that mentions a window as a position. Example: "pencerenin önüne masa" (a desk in front of the window). The
  model should leave `named` false there, and the rule keeps that.

**Rejected alternative: a lexical server check** (a regex for "kapı", "pencere", "door", "window" in the brief text). It would
keep the unasked window of "pencerenin önüne çalışma masası", because the word appears in the text. It would also add a second,
untrusted signal. Recorded so the owner can reconsider it if the recall probe in §5.3 fails.

### 1.3 "kapıyı değiştir" / "pencereleri yenile"

The current prompt says "asks to **add**". Replacing an existing door ("kapıyı değiştir", "pencereleri yenile", "yeni bir kapı
koy") is the main way a user asks for these products, because every room already has its openings. The model might read
"replace" as "not add" and write `named: false`. The rule would then silently drop a product the user asked for.

**Proposed (part w2, an owner decision, §7 D2):** one sentence replaces the door/window line at `stages/brief.ts:132`:

> - Door and window categories (kapi, pencere) replace the room's existing door or window products. Plan them only when the user asks for new or replaced doors or windows (for example "kapıyı değiştir", "pencereleri yenile"), and then set named: true; the server drops door and window slots that are not named. They are planned once; the server expands them to the room's openings.

- No schema change.
- It changes the prefix, so every brief cache key changes. See §4 for why the work is split into w1 and w2.

## 2. Where in the pipeline

The rule goes in **`planSlots`** (`slots.ts:84`). It is the pure function that the pipeline (`pipeline.ts:376`), the eval
(`run-cell.ts:152`) and the replays (`density-sim.ts:83`) all share.

**Position: at the top of the "kept" loop** (`slots.ts:130`), before the `perde`/`NO_WINDOW` check.
- This is after the merge, so a duplicate named slot rescues an unnamed one.
- It is before the slot cap (`slots.ts:141`), the item quota (`:150`), id minting (`:175`) and opening expansion (`:181`).

```ts
if (isOpeningCategory(d.category) && !d.named) { omittedOpenings += 1; continue; }
```

As implemented: `slots.ts:145-150`. `PlanInput.openings?: 'NAMED_ONLY' | 'ALL'` (`:91`) defaults to `NAMED_ONLY`; `ALL` exists only
for the eval's legacy matching (§6.4).

**Review F8:** `pipeline.ts:359` now types `plan` as `SlotPlan`, with `omittedOpenings: 0` in the PLACE_ONLY default.

### Consequences, all at $0 and before A3

- **A3** never queries an unasked opening slot. The query wrapper is at `pipeline.ts:575` (pre-change numbering). That includes
  the E6f any-size query (`:626-636`).
  There is no candidate query, no resize query, and no wall-time share.
- **Budget split:** `unitBudgets` (`budget.ts:121-133`) only funds layers that have a slot (`present`). The `openings` share
  (median 0.05 of the 9 affected briefs, max 0.08) is therefore rescaled onto the other layers automatically. Their unit
  budgets rise by about 5% in those cells. This needs no code change; it is noted as a risk in §8.
- **`minimumTotal` / `enforceBudget`:** unasked doors no longer cost band money. `kapi` ended FINISH, and so was priced, in 6
  hard captures and in b10\|3. Those proposal totals drop by the door price.
- **`MAX_BRIEF_SLOTS` (20):** an unasked opening no longer takes one of the 20 slots, so it can no longer push a real item out
  as `TOO_MANY_SLOTS`. There is no case in `e10e-*`: no capture has both an opening slot and a cut. The constant is unchanged.
- **`MAX_EXPANDED_SLOTS` / `MAX_OPENING_SLOTS`:** unchanged. They now bound named openings only.
- **`openingResizes` (E6f):** unchanged code. Suggestions now appear only for named opening slots. In e10e-hs this takes
  `resizeSuggestions` from 9 to 0, because all 9 came from unnamed `pencere` slots. E6f is still covered by unit tests (§6).
- **Slot ids:** the ids stay contiguous (`s1..sN`), because the slots are removed before minting.

**Modes.**
- FULL_ROOM and PICK_ONLY: the same rule, because both use the brief.
- PLACE_ONLY: not applicable.
- Pinned products: untouched.

## 3. Reporting: silent in the response, counted in the eval

**Recommendation: silent.** The removed slots are not added to `plan.dropped`, the response `slots` or `unplaced`.
- The user never asked for them. Showing "Kapı: yerleştirilmedi" ("Door: not placed") would report something the user never
  wanted.
- There is no new `UnplacedCode`, no receipt schema change and no i18n change.
- This differs from the `TOO_MANY_SLOTS` and `BED_HAS_HEADBOARD` precedents (`propose.types.ts:18-23`). Those report a slot
  the user may have wanted. Here the user did not ask.

**Production signal (review F9).** When `omittedOpenings > 0`, the pipeline writes one content-free Nest log line
(`pipeline.ts:388-392`):

```
{ code: 'AI_OPENINGS_OMITTED', count, mentionsOpening }
```

- `mentionsOpening` is an approximate lexical flag: `/(kap[ıi]|pencere|door|window)/iu` on the brief.
- It is used for monitoring missed requests only. It never decides anything, and no text is logged.

**Counted for the eval:**
- `SlotPlan` gains `omittedOpenings: number`. It counts merged brief slots removed by the rule, before expansion, so it is a
  number of brief slots, not of openings. In the e10e captures the 23 expanded opening slots come from 16 brief slots (14 hard, 2 v).
- `BriefTrimStats` (`stages/brief.ts:64`) gains `openings: number`.
- The observer call at `pipeline.ts:381` passes `openings: plan.omittedOpenings`.
- On the eval side:
  - `recorder.ts:49` `BriefTrimView` gets the same field;
  - `cell-types.ts:94` gets `briefTrim.openings?: number`. It is optional, because older cells lack it.
- `aggregate.ts` is **not** touched in this part. It belonged to another agent's work when this spec was written. A follow-up adds
  `Σ briefTrim.openings` per split to the report. Until then a scratch script reads `cells.jsonl`.
- `run-cell.ts` `EMPTY_PLAN` gains `omittedOpenings: 0`.

**Alternative (owner decision D1):** report the slots with a new code `OPENING_NOT_ASKED`. This would mean:
- appending it to `UNPLACED_CODES`, which is additive, so old receipts still parse;
- adding the tr/en strings next to `TOO_MANY_SLOTS` (`apps/web/src/i18n/locales/tr.json:3350`, `en.json:3352`). Suggested
  tr: "İstenmediği için kapı/pencere ürünü eklenmedi". Suggested en: "Not asked for: no door or window product added".

This spec does not recommend it.

## 4. Split into two parts

| part | what | prefix / cache | evidence |
| --- | --- | --- | --- |
| **w1** | §1.1-1.2 server rule, §3 counters, tests | **unchanged** (byte-identical prefix; all `e10e-*` brief-cache entries still hit) | exact $0 (§5.1, §5.2) |
| **w2** (optional, D2) | §1.3 prompt sentence | new prefix hash; cached briefs miss | needs paid brief calls (§5.3) |

w1 alone already removes all 23 observed slots. w2 only raises recall for "replace" wording, which no eval brief has. If w2 is
done, it should go together with the next paid brief re-buy, not as its own full run.

## 5. Measurement

### 5.1 Done in this spec ($0, **simulated**: A3 removal only, review F5)

Script: `scratchpad/e10ew/sim.py` over `p2/named-{e9e,e10e}.json` and `p2/caps-*.json`.

| run | opening slots planned | named | hard NO_FIT total → after rule | train | validation |
| --- | --- | --- | --- | --- | --- |
| e9e | 0 | 0 | 5 → 5 | 24 → 24 | 2 → 2 |
| e10e | 23 (21 hard, 2 v) | 0 | **23 → 8** | 16 → 16 | 2 → 2 |

The 8 that remain are the real placement losses listed in the diag:
- 3 `calisma-masasi`;
- 2 `stor`;
- 2 `perde`;
- 1 `gardirop`.

Other effects:
- e10e-hs `resizeSuggestions` 9 → 0;
- the DOOR/WINDOW layer coverage rows disappear from those 9 cells;
- the kapi FINISH prices leave the totals.

**Review F5.** "23 → 8" is a simulation. It is exact for the 15 pre-solver rows, but it assumes no knock-on effect. The $0
candidates run (§5.2) measures A3 only. It does not measure:
- A3b `minimumTotal` / `enforceBudget` / `BUDGET_TOO_LOW`;
- proposal totals;
- the A4 picks;
- the solver results of the affected cells.

Removing failing opening rows also raises `slotCoverage`, `layerCoverage` and `budgetFit` in the affected cells, because
`score.ts:12` counts DOOR/WINDOW as finish layers. These are artefacts of the rule, not quality gains. Any comparison with
`e10e`/`e10ec` restates them or leaves the affected cells out. The next paid propose run confirms the solver and budget
effects.

### 5.2 After w1 is implemented ($0, required)

1. Unit tests (§6).
2. Run **`AI_EVAL_MODE=candidates AI_EVAL_CACHE_ONLY=1`** on the four `e10e` splits.
   - It uses the cached P2 briefs, the local fixture DB `keyif_ai_eval` and no `eval:db`, with `AI_LIVE_MAX_USD=0.05` as a
     guard.
   - It writes new run ids, `e10ew-cand-{ta,tb,v,hs}`, and checks first that they do not exist.
   - Report:
     - opening slots queried: must be 0;
     - `briefTrim.openings` **per cell**, exact (review F7). The expected value per cell is computed independently of the new
       code, from the `e10e` cell itself: the distinct opening categories in its DOOR/WINDOW coverage rows, `unplacedByCategory`
       and `noMatch`. The affected cells are taken from that list, not from the captures.
     - `NO_MATCH` per cell and the A3 query count against the same `e10e` cells. `e10ec-cand-*` used the e9e briefs, so it is not
       a baseline here.
     - the candidate sets of the affected cells. The ≈5% budget rescale may move strict price windows; list every changed
       slot. **Review F6:** slots are paired by category (and `surfaceTarget`/`openingId`), never by `slotId`, because the ids
       after a removed opening shift.
   - All other cells must show the same `NO_MATCH`, query count and tight-room candidate lists. The cells record offered lists
     only for tight rooms (`candidateFootprints`), so this is a proxy for "byte-identical lists".
3. The `BriefIndex.metaOf` check (§6.4):
   - new vs pre-w1 `metaOf` over every captured corpus (`e9*`, `e10e-*`), frozen index and full cache;
   - `layout-replay --importance` coverage on `e9e-hs`, against the earlier P2-diag replay;
   - `--gate --expect-identical` on `e9e-*` and `e10e-*`.
   - `capacity-calibrate` reads `metaOf` through the frozen index (review F8). If the frozen-index matches are unchanged, its
     rows are unchanged.

### 5.3 Paid confirmation: needed only for w2 / recall (estimate ≈ $0.05-0.10)

$0 cannot answer one question: when a user does ask ("kapıyı değiştir"), does Haiku mark `named: true`? The reason is that no
eval brief asks for openings.

**Probe:**
- 8 brief texts × 3 repeats × {current prompt, w2 prompt}: 48 brief-stage calls only, with no A4 or A5.
- At about $0.0016 per brief, measured in `e10e-hs`, that is ≈ $0.08. Prefix caching brings it lower.
- Cap: `AI_LIVE_MAX_USD=0.15`.
- Positive texts:
  - "salonun kapısını değiştir, modern bir kapı olsun";
  - "pencereleri yenile";
  - "yatak odasına yeni kapı ve pencere";
  - "replace the door".
- Negative texts:
  - "pencerenin önüne çalışma masası";
  - "kapının yanına portmanto";
  - "perde ve stor istiyorum";
  - a plain furnishing brief.
- Gate: positive → an opening slot with `named` in ≥ 11/12 repeats; negative → 0/12 named opening slots.
- It needs a small eval-only probe script or brief set. This is new tooling, kept out of `judge-*`, `aggregate.ts` and
  `layout-replay.ts`.

**Review F2 (adopted by the orchestrator).** The probe is split.
- **Current-prompt arm** (24 calls, ≈ $0.04, cap $0.10). It changes no prefix and no cache. It is a **pre-push gate for w1**:
  - if positive recall is ≥ 11/12 and the negatives give 0/12, w1 ships alone;
  - otherwise w2 becomes required before the push.
- **w2 arm.** It runs with w2, bundled with the next paid re-buy.
- The result is recorded in the w1 validation doc.

The remaining allowance is ≈ $49.

## 6. Tests (unit)

### 6.1 `slots.spec.ts`

New tests:
- An unnamed `kapi` / `pencere` → no slot, no `dropped` entry, `omittedOpenings` 1 each, and no expansion.
- A named `pencere` → expanded as today, one slot per window up to `MAX_OPENING_SLOTS`.
- Merge: two `pencere` slots, one named → kept and named.
- `mustHave: true`, `named: false` → removed.
- Removal happens before the cap: 20 other slots plus 1 unnamed `pencere` → no `TOO_MANY_SLOTS`.
- Removal happens before the quota and before id minting: the ids stay `s1..sN` with no gap.
- `perde` / `stor` unnamed → unchanged, and `perde`'s `NO_WINDOW` still applies.
- A cached brief without a `named` field → reads false → the opening is removed. This is intended; record it.

Existing tests to update (they rely on unnamed openings), as implemented:
- `slots.spec.ts:56`, `:96`: `named: true`.
- `pipeline.spec.ts:33` (local `briefOut`) and `eval/support.ts:23` (shared `briefOut`, review F3): the door gets
  `named: true`.
  - Because named ⇒ mustHave, the door is now a must-have. It stays priced instead of leaving as `OVER_BUDGET`.
  - Two expectations follow from that:
    - the `belowMin` test's band min moves from 85 000 to 88 000, because the total is 87 382.4;
    - the `eval-render` snapshot: total 77 882.4 → 87 382.4, and the `kapi OVER_BUDGET` line goes.
- `pipeline.spec.ts:663-674` and the E6f window brief: `named: true`.
- `eval/eval-score.spec.ts:23`: `named: true`.
- The `toEqual` on the observer stats and on `briefTrim` (`pipeline.spec.ts` E8 test, `eval-run-cell.spec.ts:125`, review F3)
  gain `openings: 0`.
- **Contract fixture (review F3):** `propose/__fixtures__/contract-fixture.ts:29,40` marks `pencere` and `kapi` as named.
  - Gate: the committed `apps/web/.../proposal.full-room.json` stays **byte-identical**. No `UPDATE_AI_CONTRACT_FIXTURE`, and
    `apps/web` is untouched.

### 6.2 `pipeline.spec.ts`

- FULL_ROOM with an unnamed `pencere` → no A3 call for `pencere` (the fake candidate port records 0 queries for it), no
  `openingResizes`, no `unplaced` row, and `observe.brief` gets `openings: 1`.
- The same in PICK_ONLY.
- Budget: with the only door slot removed, `unitBudgets` gives the other layers the full `available`.
- A pinned `kapi` product → still a pinned slot; the brief's `kapi` is skipped as today.

### 6.3 `stages.spec.ts`

- **Review F4:** an explicit assertion that `sha256(briefPrefix())` equals the `e10e-*` brief prompt hash
  `f02aa39e…c8be` (`results.json` `config.promptHashes.brief`).
  - In w1 it stays equal.
  - w2 updates it deliberately.
- The `CACHE_ONLY` run with 0 misses is the operational proof.

### 6.4 Eval tooling

`density-sim.ts` `BriefIndex.metaOf` (`:72-88`) rebuilds plans with today's `planSlots` to match captured cores by slot id. The 9
`e10e` captures with opening slots were made **before** w1, so their ids would no longer match and they would turn `none`.

**Review F1: a post-w1 capture.** Such a capture has no unasked opening at all: it is in neither `slots` nor `dropped`. The
cached brief still holds the opening, so the category-key lookup itself fails.

Fix, as implemented:
- `briefKeys(brief)` (`density-sim.ts:53`) registers each brief under its full category key and, when different, under the key
  without the unnamed opening categories. It uses the same `isOpeningCategory` + `named === true` test as `planSlots`.
- `metaOf` plans each brief with `NAMED_ONLY` first, then `ALL` (pre-w1 captures).
- A match that needed `ALL` sets `SlotMeta.legacyOpenings` and increments `BriefIndex.legacyMatches`, so a fallback is never
  silent.
- `run-cell.ts:152` keeps the default.

Test: `eval-layout.spec.ts`. A post-w1 capture (the cached brief has an unnamed window, the core has none) matches `exact`
with no legacy flag. A pre-w1 capture (an unnamed door that the core planned) matches `exact` with `legacyOpenings` and
`legacyMatches` 1.

### 6.5 Standing gate

`pnpm --filter api test` passes, with typecheck and lint.

## 7. Owner decisions

- **D1 — reporting:** decided: **silent**.
- **D2 — prompt sentence (w2):** decided:
  - w1 now at $0;
  - w2 later, with the next paid re-buy;
  - the current-prompt probe arm before any push of w1 (F2).
- **D3 — eval reading:** the 15 `pencere` `NO_FIT` in `e10e-hs` are counted as removed by w1. Hard `NO_FIT` 23 → 8 is labelled
  **simulated (A3 removal)** (F5). Gate comparisons against `e9e` use the 8.

## 8. Gates and risks

**Gates for w1:**
- unit tests green;
- the §5.2 candidates run shows 0 opening queries;
- `briefTrim.openings` equal to the independently computed per-cell expectation in every cell (F7);
- every non-affected cell has an identical `NO_MATCH`, query count and tight-room candidate lists;
- `metaOf` results unchanged on every pre-w1 corpus; legacy matches only on the affected `e10e` captures;
- the prefix hash test passes;
- the contract JSON is byte-identical;
- `--gate --expect-identical` passes on `e9e-*` and `e10e-*`;
- before push: the F2 probe arm;
- architect review, then a code reviewer.

**Risks:**
1. **Missed request (main risk):** the user asks for a new door and Haiku leaves `named` false. The slot is then silently
   dropped and the user gets no door.
   - Mitigations:
     - w2's sentence and the F2 probe (a pre-push gate);
     - the user can still pick a door product in the editor's opening panel (not re-verified here);
     - the eval counter;
     - the F9 production log.
   - Today's evidence covers only precision (0 false named in 23), not recall.
2. **Budget rescale:** about +5% unit budget for the other layers in affected cells. A higher 0.3× strict-window floor can hide
   the cheapest items (the b03 mechanism). §5.2 lists every change, and the expected effect is tiny.
3. **Cached briefs without `named`** (pre-E10e-b frozen briefs): opening slots are removed. Seven such slots exist in the
   frozen cache (2 of them `mustHave`). Replays of pre-E10e-b runs through `run-cell` change accordingly. `metaOf` uses the
   `ALL` fallback.
4. **Model false-positive `named`** on an opening: the slot is kept and behaves as today. None were observed.
5. **E6f coverage:** the live eval no longer exercises resize suggestions, because no brief asks. It stays covered by unit
   tests. An eval brief that asks for a window would be a separate, owner-approved eval-set change.

## 9. Review response (`AI-07-E10e-w-spec-review.md`)

| finding | severity | response | where |
| --- | --- | --- | --- |
| F1: `metaOf` cannot find a post-w1 capture's brief | High | Fixed: dual category keys per brief (`briefKeys`), `NAMED_ONLY` then `ALL` per brief, `legacyOpenings` flag and `legacyMatches` count; test for both eras | §6.4; `density-sim.ts`; `eval-layout.spec.ts` |
| F2: w1 can silently miss a "replace" request | Medium | Adopted: the current-prompt probe arm (≈ $0.04) gates the push of w1, not the commit; w2 becomes required if recall < 11/12 | §5.3, §7, §8 |
| F3: missing test churn (contract fixture, shared `briefOut`, run-cell `toEqual`) | Medium | Done: the contract fixture's window and door are named, and the committed JSON stays byte-identical (gate); shared and local `briefOut` doors are named, with the two consequent expectation changes listed; `openings: 0` added | §6.1 |
| F4: no prefix byte gate | Medium | Added: an explicit `sha256(briefPrefix())` assertion against the e10e hash | §6.3; `stages.spec.ts` |
| F5: what $0 can and cannot show; metric artefacts | Medium | Adopted: 23 → 8 labelled simulated; candidates-run scope stated; coverage, score and budgetFit artefacts to be restated or the affected cells left out | §5.1, §7 D3 |
| F6: ids shift in affected briefs | Low | Adopted: the affected-cell diff pairs slots by category, not by `slotId` | §5.2 |
| F7: the count gate could not fail | Low | Adopted: the per-cell expectation is computed independently from the e10e cells and must match exactly; the affected cells are taken from it | §5.2, §8 |
| F8: line references and typing | Low | Fixed: the `propose.types.ts` and pipeline references; `plan: SlotPlan`; the `isOpeningCategory` claim reworded; `capacity-calibrate` covered by the frozen-index `metaOf` check | §1.1, §2, §3, §5.2 |
| F9: production observability | Low | Added: a content-free `AI_OPENINGS_OMITTED` log with `count` and an approximate `mentionsOpening` boolean | §3 |
