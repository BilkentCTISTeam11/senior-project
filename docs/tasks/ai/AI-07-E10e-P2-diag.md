# AI-07 E10e P2 diagnosis: hard `NO_FIT` 5 → 23 and the 6 new `BUDGET_TOO_LOW` cells

This is a read-only follow-up to `AI-07-E10e-P2.md`. It cost $0: no API calls and no eval runs. Nothing under `out/` was changed, and no source file was changed.

**Inputs**
- Captures and `cells.jsonl` of `e9e-*` and `e10e-*`.
- The P2 scripts' outputs: `p2/named-*.json` and `caps-*.json`.
- The fresh P2 brief-cache files.

**Scripts** are in the scratchpad `p2diag/`:
- `nofit.py`, `dims.py` and `cf.ts`: counterfactual solves.
- `mapbtl.py` maps each `BUDGET_TOO_LOW` cell to its brief file by the brief-stage end time. The match is unique: every file falls 0.2-0.5 s after that cell's brief stage.
- `plans.ts` and `budgetsim.py`: budget-step simulation.
- `q3.py`.

**Replays** (the working tree's `layout-replay.ts`, which another agent is editing; both exited 0):
- `layout-replay e10e-hs --strip-importance`
- `layout-replay e9e-hs --importance`

## 1. Hard `NO_FIT` 5 → 23

### Per cell

Flags: N = named, M = mustHave, p = priority. "Stage" says where the item failed:
- **A3**: the candidate query, before the solver. The slot has no item.
- **solver**: the item reached the solver, which returned `NO_FIT`.

| cell | category ×n | flags | eval essential | stage | new to the plan vs e9e? | why |
| --- | --- | --- | --- | --- | --- | --- |
| c17\|1, \|2, \|3 | `pencere` ×3 each (9) | p2, not N/M | no | A3 | **new**: the brief text asks for no window | No fixture window fits. The fixture's windows are 1.4-2.4 m wide; the room's are 0.9/1.2/0.9 m. |
| c30\|1 | `pencere` ×2 | p2 | no | A3 | new | Room windows 1.2 m. |
| c06\|1, c06\|3, c25\|1, c26\|3 | `pencere` ×1 each (4) | p1-2 | no | A3 | new | Room window 1.2 m. |
| c21\|1, \|2, \|3 | `calisma-masasi` (3) | NM p5 | yes | solver | **same as e9e** (3/3 there too) | 1.32 m² room. |
| c06\|2 | `stor`, 2nd instance (1) | NM p4 | yes | solver | Same plan as e9e (2 blinds, 1 window). e9e lost both blinds in c06\|3, so the net change is 0. | It fits if the `gardirop`, the `kitaplik` or the other blind is removed. |
| c18\|3 | `stor` (1) | NM p4 | yes | solver | New. e9e planned `perde`; the brief text says "stor perde". | This is product `ai-eval-stor-tano-3` (1.06 × 1.58). The same product was also `NO_FIT` in e9e c06\|3. No single removal makes it fit. The room is not tight, so compact-first was off. |
| c25\|1 | `gardirop` (1) | NM p4 | yes | solver | **Relabel, not a new loss.** In e9e this was the one density-cap drop of an essential (`ROOM_FULL`). Now it is named, so it is exempt from the density drop, reaches the solver and ends `NO_FIT`. | It fits only without the 1.95 × 2.19 bed. |
| c25\|1, c25\|2 | `perde` (2) | p2, not N/M | no | solver | new (not in e9e plans) | The one window wall is occupied. It fits only without the bed (\|1) or the `duvar-rafi` (\|2). |

Totals: 23 = 15 `pencere` + 3 `calisma-masasi` + 2 `stor` + 2 `perde` + 1 `gardirop`.

Two of e9e's 5 `NO_FIT` are gone in e10e:
- c05\|3: the brief now plans 1-2 desks instead of 7.
- c06\|3.

### Brief or solver/A3?

**It is the brief.** Three checks:

1. **The working-tree solver on e9e inputs.** `layout-replay e9e-hs --importance` gives `NO_FIT` 5 → 5. The solver creates no new `NO_FIT` on the old inputs.
2. **E10b's importance logic.** `layout-replay e10e-hs --strip-importance` gives solver `NO_FIT` 8 captured → 9 stripped. Stripping fixes none of them; the +1 is c34 `tv-unitesi`, which gets worse without importance. So the importance logic is not the cause.
3. **Compact-first.** It was active only in the tight rooms c06 and c25. The counterfactual solves show that the item that blocks the lost one is a large essential: the bed, the wardrobe or the bookcase. It is never a compact pick. Chosen sizes moved both ways: the chair grew 0.58 × 0.60 → 0.61 × 0.71, the bookcase shrank 1.23 → 1.12 m. Neither changes the result.

**15 of the 23 never reach the solver.** The fresh briefs plan `pencere` (and `kapi`) on their own:
- In e9e: 0 captures with `pencere` and 0 with `kapi`.
- In e10e hard: 8 captures plan `pencere` and 6 plan `kapi`.
- None of these hard brief texts mentions a window.

The fixture has no window narrower than 1.4 m, so every one of these window slots ends `NO_FIT` at A3. This is the E6f resize path, not a placement failure. The `kapi` slots fit, because the fixture has 0.9 m doors.

**What a replay can and cannot separate.**
- The two existing flags separate the solver code (flag 1 above) and the solver's use of importance (flag 2). Neither is the cause.
- A replay cannot separate the brief from the A3 product choice, because both are baked into the captured input.
- A replay cannot see the 15 A3 `NO_FIT` at all, because they are pre-solver.
- A clean split would need a run of the e10e code on the frozen E8 briefs (`AI_EVAL_REUSE_BRIEF=1`), which this task did not allow.

**Recommendation (Q1)**
- Do not count the 15 opening-slot `NO_FIT` as a placement regression. Excluding them, hard `NO_FIT` is 8 vs 5:
  - +3 are items new to the plan (the c18 blind and the 2 c25 curtains);
  - +1 is a relabel (the c25 wardrobe);
  - c06 is net 0.
- Fix the source in the brief. Two options:
  - prompt: "plan kapi/pencere only when the user asks for doors or windows";
  - server: drop un-named `kapi`/`pencere` slots before A3.
- Either option removes the 15 rows and the wasted resize queries. If unrequested window suggestions are wanted as a feature, report them separately from `NO_FIT`.

## 2. The six new `BUDGET_TOO_LOW` cells

### The mechanism is not `mustHave ||= named`

All 7 BTL briefs that are not expected low (b03 ×2, c13 ×3, c29\|2, c29\|3) fail at A3b, `minimumTotal > band.max`. Only the brief call ran; there was no A4 call.

In every one of these briefs, **the model itself wrote `mustHave: true` on every named slot**. So `named` added no must-have here: named-only mustHave = 0 slots. The cause is elsewhere:
- **b03:** the model also wrote mustHave on **two items the user did not name**: `calisma-koltugu` and `masa-lambasi`. The 0.3 × unitBudget floor of the strict price window then hides the cheap lamps. The lamp's unit budget is 5714-5854, so the floor is about 1714-1756, and the lamps at 1050 and 1700 drop out. The cheapest lamp left costs 2900.
- **c13:** all six items were listed by the user. Their cheapest-possible sum is above the band, whatever the flags.
- **c29:** a colour wish plus a named ceiling lamp. It was already BTL in 2/3 repeats in e9e.

### Per cell

My offline simulation uses fixture candidates under the pipeline's price windows. It reproduces BTL for all 40 e10e BTL cells, including the 33 expected-low b01/b02 cells.

| cell | band max | mustHave slots (cheapest candidate, TRY) | N on them | min total | e9e then |
| --- | --- | --- | --- | --- | --- |
| b03\|bedroom-small\|1 | 40000 | `kanepe` 26500, `calisma-masasi` 7200, `calisma-koltugu` 3550, `masa-lambasi` 2900 | N on the first 2 only | **40150** (+150) | OK at 39323.6. The lamp was non-must and dropped `OVER_BUDGET`. |
| b03\|home-office\|2 | 40000 | same | same | **40150** | OK at 39147.2. The lamp was dropped. |
| c13\|1 | 40000 | `kanepe` 26500, `sehpa` 3500, `tv-unitesi` 5800, `lambader` 2800, `hali` 6850, `perde` 980 | all N | **46430** | OK at 38380. Only `kanepe`, `tv` and `perde` were must; `hali` was dropped. |
| c13\|2 | 40000 | same, all p5 | all N | **46430** | OK. `hali` dropped. |
| c13\|3 | 40000 | same, `sehpa` 2300, `perde` ×2 | all N | **46210** | OK. `hali` not selected. |
| c29\|2 | 20000 | `boya` (mavi, 900/L × 7.3 L) 6570, `parke` (gri, 900 × 14.4 m²) 12960, `plafonyer` 990 | N only on `plafonyer` | **20520** | BTL in e9e too |
| c29\|3 | 20000 | same | same | **20520** | OK at 19530. `plafonyer` dropped `OVER_BUDGET`. |

Note on c13: the cheapest fixture item of each of the six categories sums to 45230, so a full c13 is infeasible in this catalogue. The `PLACED` expectation for c13 is met only by shipping without some of the essentials, as e9e did.

### Fix candidates (computed offline; enforcement modelled at the cheapest choices)

| option | recovered (of 6 + c29\|2) | what the recovered cells ship | other cells |
| --- | --- | --- | --- |
| (a) named are not mustHave for the budget step (droppable, with a warning) | 7/7 become OK | They lose an eval essential:<br>- b03: drops **`kanepe`** (the user's first item), keeps the unnamed chair and lamp.<br>- c13\|1, \|3: drop `hali`.<br>- c13\|2: drops **`kanepe`**.<br>- c29: drops `plafonyer`, its only essential. | **All 33 expected-low b01/b02 cells turn OK**: b02 without `gardirop`, b01 without `kanepe` or `hali`+`vitrin`. That is 33 `expectMet` failures, and it contradicts "hiçbirinden vazgeçemem" (b01).<br>The 21 OK cells with `OVER_BUDGET` drops are unchanged: every victim's priority is below every named slot's. |
| (a2) as (a), but named items are dropped last | same 7/7 | same victims (only named items were left to drop) | same 33 flips; OK cells unchanged |
| (b) only the minimum-price check ignores named-only mustHave | **0** | – | `enforceBudget` still keeps named items, so it reaches the same minimum and fails. Each BTL cell then also pays an A4 call. Taken literally ("mustHave only through named"), there are 0 such slots in these cells. |
| (c) leave as is | 0 | – | Honest by the rule. The user named the items (c13: all six), and for c13/c29 the shortfall is real. |
| for reference: (d) object mustHave = named only (ignore the model's own mustHave on un-named objects) | 2 (b03 ×2) | Both b03 essentials kept; `calisma-koltugu` dropped `OVER_BUDGET`; total 36600 | b01/b02 stay BTL; c13/c29 stay BTL |

**Recommendation (Q2)**
- Keep (c) for c13 and c29. The user really named these items, and the band cannot hold them. Mark the gate cells as "named-infeasible" rather than as a regression. Optionally revise c13's eval expectation, since it can only be met as a partial.
- Do not adopt (a). It "recovers" by dropping the user's own anchor item and flips 33 correctly-low cells.
- (b) does nothing.
- If b03 should recover, the lever is (d): un-named items are never must-have. Either use the prompt, or set object `mustHave = named` in code. A second lever is to let `minimumTotal`/`enforceBudget` see the cheaper floor-free candidates: with the 1050 lamp, b03's minimum is 38300.
- Both levers are owner decisions; this diagnosis does not apply them.

## 3. "Non-essential named": who really named them?

The eval's `essentials` list is a short canonical subset of each brief. Most "non-essential named" slots are items the user lists word for word.

**Core: 351 named non-essential object slots.** Top: `hali` 52, `avize-sarkit` 43, `berjer` 41, `vitrin` 37, `konsol-dresuar` 36, `lambader` 34, `masa-lambasi` 19, `yatak-basligi` 18, `sifonyer` 18, `kitaplik` 17, `misafir-sandalyesi` 17. All but about 16 (≈4.6%) are literal in the brief text:
- b17: "Kanepe, berjer, sehpa, halı, TV ünitesi, vitrin, avize ve lambader hepsi olsun". The essentials list only `kanepe`, `sehpa`, `hali` and `tv-unitesi`.
- b20: "büyük bir yatak, yatak başlığı, iki komodin, gardırop, şifonyer, perde ve halı". The essentials leave out the headboard, the dresser and the rug.
- b09: "Kanepe, berjer, vitrin, halı ve gösterişli bir avize". `berjer` and `vitrin` are not essentials.
- b04: "dört sandalyeli sade bir masa ve küçük bir konsol". b21: "bir konsol". b07: "bir lambader". b10 and b14: "halı", "perde".

Inferred rather than named (a human should judge these):
- b23 `avize-sarkit` ×7: "güzel bir aydınlatma".
- b03 `masa-lambasi` ×2: "basit bir aydınlatma".
- b16 `calisma-koltugu` ×2: "çalışma köşesi".
- b24 `berjer`/`koltuk` ×5: "şezlong", the nearest substitute.

**Hard: 52 named non-essential slots.** Top: `moduler-kanepe` 7 (c30 "modüler kanepe", c32 "sectional sofa"; the essentials say `kanepe`), `ayna` 6 (c03, c35 "ayna"), `bitki` 6 (c05 "bitkiler", c18 "bitki"), `spot` 6 (c01 "spot aydınlatma", c24 "spot"), `monitor`/`bilgisayar-yazici` 3 each (c24 "iki monitör ve yazıcı"), and `sifonyer` 3 (c08). All are literal, apart from synonym mappings (c06 "sandalye" → `calisma-koltugu`, c18 "stor perde" → `stor` + `perde`).

**Recommendation (Q3).** The inflation gate measures the eval's short essentials lists, not over-naming. For a fair gate:
- add a `named` ground truth per brief (the items the text lists) and measure named precision against it;
- keep the inferred cases above as the real false-named set (≈16 core slots, plus the `stor perde` double mapping).
