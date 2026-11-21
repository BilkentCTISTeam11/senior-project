# CV3-05a — Interior-architect review of the kitchen editor spec

Reviewer: Interior Architect agent, 2026-11-04. Subject: [CV3-05a](CV3-05a-kitchen-editor-ux.md) rev 1 (§4 planner,
§6 flow, §12 owner questions), read with CV3-00 (D1–D12), CV3-02 (envelope, templates), CV3-04 (O1–O7) and
`packages/catalog-manifest/data/renoda-standard-line.v1.json`. Read-only review; no code changed.

Viewpoint: a Turkish home user who designs a fitted kitchen with the defaults and presses "Oluştur". Is the result
liveable, buildable by a local carpenter (marangoz / mutfak firması), and a sensible starting point for 06 (appliances)?

**Verdict: APPROVE WITH CHANGES.** The geometry chain (envelope, corners, door splits, end panels, run parts) is sound
and conservative. The planner's weak point is the *kitchen programme*: by default it produces a row of identical door
cabinets with no fridge position, no scribe allowance at walls, and no check on the aisle. Those are cheap to fix in
05a and expensive to fix after users have saved kitchens.

Severity: **must** (fix before 05a1 is accepted), **should** (05a, may slip to 05a4), **could** (later / line v2).

## 1. Owner questions (§12)

| # | Recommendation | Why |
|---|---|---|
| Q1 Tool location | **Agree.** | The Özelleştir item plus a card in the Mutfak branch is where users look; no rail space. *Could:* a one-time chip "Mutfak tasarla" when the room is labelled Mutfak. |
| Q2 Auto-fill on, "Boş başla" | **Agree**, with the programme rules in §2 (R1, R7). | Most users cannot plan module widths; a filled kitchen they then edit is the right default. Boş başla (corner modules + one 60) is fine. |
| Q3 Default look | **Agree, except the worktop → "Beyaz kuvars".** Keep white matt fronts, steel bar handle, white carcass, plinth in front colour, cornice off. | Owner decision 2026-11-02: with no budget, pick the ideal; an interior architect specifies quartz (heat, stain and scratch resistance, thin joints at the butt corner, standard in the Turkish market). White-on-white with a steel bar is the safest, most common Turkish look. |
| Q4 Corners | **Agree** (L 90×90 base, 60×60 wall, only Köşesiz outside 90 ± 5°), **with fallbacks and fewer chips** (R9). | L with bi-fold doors gives the best access and needs no pull-out filler. But it must be disabled with a reason when a leg cannot hold 0.90 (opening in the reserve, short wall), and five chips per corner (ten in a U) is too much at phone width. |
| Q5 Wall units | **Change the height default; agree on the doors.** Wall run on by default; height **0.90 when the lowest ceiling over the run is ≥ 2.45 m, else 0.72**; never push the bottom below 1.40 to fit a low ceiling (step down to 0.72 / 0.54 instead). Door stretch: corner side or longest stretch, the other side opt-in. | Turkish flats have 2.50–2.80 m ceilings. 0.72 units end at 2.17 m and leave a 35–60 cm dust shelf, which Turkish users and carpenters normally close (taller uppers or kapama). 0.90 ends at 2.35 m and matches the 2.35 tall unit. The spec's `min(wallUnitBottom + h, ceiling) − h` silently lowers the bottom and can leave < 0.50 m over the worktop. |
| Q6 Tall unit, fill style | **Change the tall default; agree on the fill style** (standard widths + filler), with the scribe rules R2/R3. Replace "Boy dolap: Yok" with an explicit **"Buzdolabı"** choice: **Solo buzdolabı boşluğu (70 cm)** default / Ankastre (Buzdolabı boy) / Mutfakta değil; Fırın boy and Kiler stay as optional extras. Place it at the **wall-closed run end** (against a side wall), never next to a corner module. | Forgetting the fridge is the most common failure in self-planned kitchens: auto-fill fills the wall and there is nowhere for it. Most Turkish homes keep a freestanding (solo) fridge, typically 70 cm wide; a reserved gap costs nothing and is easy to change. "Open end that touches a wall vertex" in §4.5 is self-contradictory under CV3-04's end classes; name it "the end closed by a side wall, else the far end". |

## 2. Rule changes for the planner and auto-fill, ranked by impact

| # | Sev | Part | Rule (what to check) | Fix |
|---|---|---|---|---|
| R1 | must | 05a | **Fridge position.** No default kitchen without a fridge decision (Q6). | Setup option "Buzdolabı" (default solo 70 cm gap; widths 60 / 70 / 80 / 90 side-by-side). The gap is a forbidden span for BASE and WALL fill at the wall-closed end of the longest base run (not a corner end, not under a window, ≥ 0.05 m from a side wall on its hinge side so the door opens past 90° and the crisper drawers come out). The base run next to it gets an end panel. No new scene field: the planner simply stops the runs (the gap is outside the run extent, so no `RUN_GAP`). |
| R2 | must | 05a | **Scribe room at walls.** Every vector in §4.4 that ends at a side wall is exact (e.g. U right wall L90 90 60 = 2.40). Scanned walls are ±1–2 cm and never plumb; an exact fit is not installable, and a door or drawer flush against a side wall cannot open fully (handle hits the wall). | At each wall-closed end of a run (not a corner joint) reserve a filler of at least 3 cm (target 5 cm): `fillSegment` maximises `ΣM + f ≤ N` with `f ≥ 3` forced when the interval ends at a side wall. Two wall-closed ends (wall-to-wall run): one filler at each end. Update the vectors (e.g. L P-wall 1.50 → 80 60 + F7 rather than 90 60). |
| R3 | must | 05a | **End panel space and lone fillers.** (a) The 3.60 m door vector says the door side gets an end panel, but the last module already sits on the door's forbidden-span edge, so `planEndPanels` must skip it. (b) Step 1 places "one filler of N cm" in an isolated 3–15 cm stretch, i.e. a bare front panel with worktop on top between a door and a wall. (c) The width set {40…90} with one filler leaves holes: Λ = 0.35 gives F15 + a 20 cm hole; Λ = 0.77 leaves 2 cm. | (a) Subtract 0.018 per planned open end before running `fillSegment`. (b) A filler is placed only next to a module (or the corner module); an interval with no module stays free. (c) Add 30 (cost 3) to the fill set; add vectors 0.35 → 30 + F5, 0.77 → 40 30 + F7, and a rule that a wall-closed end never keeps a rest ≥ 1 cm. |
| R4 | must | 05a | **Aisle between facing runs.** No check that a U (or two runs on opposite walls) leaves a usable aisle. A 1.80 m wide room gets a U with a 0.60 m aisle. | Front face to front face (worktop edge) ≥ 1.00 m minimum, 1.20 m preferred (dishwasher / oven door 0.60 + a person). In setup: when a U would leave < 0.90 m, refuse the U shape with a reason and suggest L; 0.90–1.00 m → W in the summary. Same W for a base run whose front is < 1.00 m from the opposite wall or a fixed obstacle. |
| R5 | must | 05a | **Things already on the wall.** Turkish kitchens commonly have a panel radiator (petek) under the window, a wall-hung combi boiler (kombi), a gas meter, a water heater or a fuse box on the kitchen walls. The planner only knows openings. | Treat placed items on a picked wall as forbidden spans: floor/low items (radiator, freestanding appliance) for BASE, wall-mounted items (kombi, termosifon) for WALL, with a 0.05 m margin, and list them in the summary ("Kombi nedeniyle üst dolap bırakılmadı"). Never enclose a kombi or gas meter in a closed cabinet without ventilation (gas rules; Building Architect and the gas distributor's rules decide). A ventilated "kombi dolabı" template is a later line item. |
| R6 | should | 05a | **Wall-unit height vs ceiling** (Q5). | Default height from the lowest ceiling over the run (0.90 if ≥ 2.45, else 0.72, else 0.54); wall-unit bottom stays ≥ 1.40 (worktop-to-unit gap ≥ 0.54 m; ideal 0.55–0.60). When the top-to-ceiling gap is 2–20 cm, offer the cornice as "Tavana kadar kapat" (Turkish practice closes it). |
| R7 | should | 05a | **A kitchen, not a cabinet row.** Auto-fill uses only `baseFill` (plain door cabinets). Templates with no appliance slot already exist for the two fixed zones. | Place one **Evye altı** (0.80, else 0.90, else 0.60) centred under the widest window on a base run (sill ≥ 0.88; nearest feasible offset, else the middle of the longest run), and one **Çekmeceli alt 0.60** as the cooking-zone marker: on the same or adjacent run, not under a window, not adjacent to a corner module or tall unit, ≥ 0.40 m from a side wall, with 0.60–1.20 m of worktop between it and the sink. 06 converts the marker into Fırın altı + hob and the module next to the sink into the dishwasher. This gives the work triangle (sink–hob–fridge legs 1.2–2.7 m) a chance by default. |
| R8 | should | 05a | **Openings margins.** `OPENING_END_MARGIN` 0.05 applies to doors only. Turkish door casings (pervaz) are 7–8 cm wide, and Turkish PVC windows open **inward** (tilt-and-turn): a wall unit or tall unit flush with the reveal blocks the open sash. | Door margin for kitchen runs 0.10 m (or confirm that scanned door widths include the casing). Windows: a 0.05–0.10 m side margin for WALL runs and tall units. For WALL runs only windows that overlap the wall-unit band vertically are forbidden (a high vent window above 2.35 m is not). |
| R9 | should | 05a | **Corner choice UX and fallbacks.** | Chips: L köşe / Kör köşe / Köşesiz, then one "Devam eden duvar" toggle only for Kör / Köşesiz, defaulting to the longer wall. Disable L (with reason) when a door, a low window or a wall end lies within 0.90 m of the vertex on either leg; then preselect Kör köşe if 1.055 m fits on one leg, else Köşesiz. Do not create an L module whose leg leaves 15–30 cm unusable before a door; prefer the choice that leaves either 0 or ≥ 0.30 m. |
| R10 | should | 05a | **Minimum useful run and kitchen.** | Do not create (or offer as a door segment) a BASE run shorter than 0.60 m or a WALL run shorter than 0.40 m. Summary W when the total worktop length is under 1.80 m ("tezgâh çok kısa": no room for sink + prep + hob). |
| R11 | should | 05a | **Hinge defaults.** All templates default hinge `L`. | Single-door modules hinge toward the nearest closed end (side wall, tall unit, fridge gap), except next to a corner module, where they hinge away from it; the integrated fridge hinges on the side away from the worktop, so the open door does not stand between fridge and worktop. Applied once by the planner; the user can change it. |
| R12 | should | line v1.1 | **End panel colour.** `yan-panel` has `finishKinds: ["carcass"]`, so with anthracite or oak fronts the exposed run ends are white carcass. Turkish practice: visible sides (dış yanlar) in front colour. | Give the end panel `frontFinish` (template revision via `--revise-templates`) and default it to the run fronts. Owner decision; not a 05a blocker. |
| R13 | must | 06 | **Hob.** | Not under a window (curtain and draught), not in a corner module, not adjacent to a tall unit or fridge, landing ≥ 0.40 m on one side and ≥ 0.30 m on the other (0.60 preferred), ≥ 0.40 m from a side wall. No wall unit above it: hood clearance 0.65 m (electric/induction) / 0.75 m (gas, common in Turkey); with a 0.86 worktop and 1.45 bottom the gap is 0.59, so any wall unit over the hob fails and must become a hood + short unit. |
| R14 | must | 06 | **Sink and dishwasher.** | Dishwasher next to the sink unit (same run, ≤ 0.60 m away), not first after a corner module (≥ 0.05 m filler or one module between, so its door and the corner door do not clash). W when a sink sits under a window whose sill is less than ~0.25 m above the worktop: the inward-opening sash hits the tap (suggest a folding tap or a higher sill). |
| R15 | should | 06 | **Work triangle and appliance niches.** | W when a sink–hob–fridge leg is outside 1.2–2.7 m or the sum is outside 4.0–7.9 m; 0.60–0.90 m prep between sink and hob. Check the Buzdolabı boy niche against the market built-in fridge niche (≈ 1.77–1.78 m high, 0.56 wide); oven tall niche 0.60; dishwasher 0.60 (0.45 slim); washing machine under the worktop (common in Turkish kitchens) as a 0.60 slot. |
| R16 | could | later | Market fit. | Aluminium plinth (alüminyum baza) finish; a 15–25 cm bottle pull-out (şişelik) module; a higher plinth option for 0.88–0.91 m worktops (0.86 is on the low side for taller users); backsplash (tezgâh arası) finish via the CV2 tile/surface products; under-cabinet LED via z8tj1hpgxy; aligning wall-unit joints with base joints where widths allow. |

## 3. Other notes on the spec

- §4.4 ordering "corner module, then M descending" is fine for plain cabinets, but once R7 places the sink and
  drawer units, the descending order must fill around fixed positions (fill the intervals on each side separately).
- §4.4 "15 < N < 30: nothing" is right; with R3(c) it only occurs when the whole stretch is that size.
- `WINDOW_WORKTOP_CLEARANCE` 0.02 is acceptable as the BLOCK geometry limit (worktop below the sill); the tap and
  sash concern belongs to the 06 W in R14, not to a larger BLOCK.
- Worktop 20 mm front overhang, butt corners, plinth recess 5 cm, cornice off by default (CV3-04 O1/O5/O6) match
  Turkish shop practice.
- Base envelope 0.86 m (10 + 72 + 4) and wall bottom 1.45 m (0.59 m clear over the worktop) are within the normal
  Turkish range (0.85–0.92 / 0.50–0.65).
- Wall units over windows are refused, which is correct by default. *Could:* allow a short (0.36) bridge unit over a
  window whose top is ≤ 2.00 m when the ceiling leaves ≥ 0.40 m.
- Safety (later, with the cut list): every tall and wall unit is fixed to the wall; mention it in the quote summary.

## Planner output review (5d743c3a)

Method: `plan.test.ts`, `planRules.test.ts`, `fill.test.ts` pass (60 tests). A throwaway vitest script
(scratchpad `interior05/kitchens.test.ts`, not in the repo) printed the plans for: A) 3.20 × 2.60 L, window
[1.00, 2.20] sill 0.95 on the long wall, door on the short wall (picks w0+w1 and w3+w0), ceilings 2.50 / 2.80;
B) 2.40 m straight with a centred window, Solo 70 / Ankastre / none; C) 3.00 × 3.00 U, window on the back wall,
with and without a radiator under it, and Ankastre + Fırın boy; D) U in a 2.20 and a 2.40 wide room; E) Boş başla;
F) 1.95 m ceiling; G) 3.00 m straight, no window. Every plan validates with no BLOCK.

**What works (keep):** solo fridge at the wall-closed end, 5 cm from the side wall, end panel on the worktop side;
built-in fridge hinged away from the worktop; scribe fillers at side walls (F5–F12); sink centred under the window
(K1, A, A', B); wall-unit height 0.90 at 2.50 and 2.80 with "Tavana kadar kapat" offered at 2.50 (15 cm); L corners
by default, WC60 where the legs are free, Köşesiz on WALL runs beside windows; end panels at open ends and the door
side; hinges toward the nearest closed end and away from corners; U refused at 0.56 m, warned at 0.96 m.

### Issues, ranked

| # | Sev | Part | Finding (evidence) | Fix |
|---|---|---|---|---|
| P1 | must | 05a | **No cooking zone in almost every typical kitchen.** `noCookingZone` in K2, K3, A, A', B, every U (C, D, D2) and G (3.00 m straight with solo fridge). Cause: `COOKING_ZONE_SINK` [0.60, 1.20] as a hard window, plus "not adjacent to a corner module". In C the 3.00 m right leg (L90 80 60 60 F10) has valid positions 1.8 m from the sink round the corner; in G `fridge | sink 80 | 40 | hob 60 | 30 F10` fits. My R7 text was too strict here. | Score, don't gate: worktop between sink and marker ≥ 0.40 (prefer 0.60–1.20, accept up to 2.00, measured along the worktop front round corners); landing ≥ 0.30 on each side, ≥ 0.40 to a side wall (filler included); **allowed next to an L corner module** (its corner worktop is landing), not next to a blind corner, tall unit or fridge gap, not under a window, not at a run end beside a door. Without a window, place sink and marker jointly (all positions, best score) instead of sink first. Expect a cooking zone in K2, K3, C, D, G; keep `noCookingZone` only where it really does not fit (B with a solo fridge, A). |
| P2 | must | 05a | **Fragmentation into narrow doors.** Between the markers the fill makes pairs like 30+40 (K1, F, G), 45+30 on both sides of the sink (B none), 40+45, 50 beside the sink (K2). A user and a carpenter read "30 + 40" as a mistake; the line is made to measure (width step 0.01, doors by width). | Post-pass per interval: never two modules < 0.50 m side by side; merge them into one custom-width module (e.g. 70, two doors) or move the sink/marker within its tolerance (±0.10 m off the window centre is fine) so the intervals land on 60/80/90. At most one 30 per interval, and only next to a wall-closed end. |
| P3 | must | 05a | **Built-in fridge with a base-height filler.** Ankastre gives `F15 [0, 0.15] | fridge 2.35` (B) and `F5 | fridge | oven` (C): a 0.86 m filler with worktop beside a 2.35 m tall unit leaves an open slot up to 2.35 m. Unbuildable look; a fitter uses a full-height tall filler. The 15 cm is also the DP rest pushed into the scribe. | Add a "Boy dolgu" template (FILLER, 0.03–0.15 × 2.00–2.40, front finish; add-only line change) and use it beside tall units; scribe 3–5 cm there, the rest goes to the other end of the base run. Until the template exists, hide Ankastre (or Fırın/Kiler at a wall) rather than ship the base filler. |
| P4 | must | 05a | **Radiator under the U back window breaks the second corner silently** (C with petek). The back wall keeps only L90 at vertex 0; vertex 1 becomes a plain 90 on the right wall flush with the back wall, no scribe filler, a 35 cm pocket in front of it, while `summary.corners` still preselects L at vertex 1. | Treat a soft no-go span like a door split on a U back wall: both corner-side stretches get runs, so the L at vertex 1 stays (0.95 m free there). The summary must report what was planned. A member at a vertex with no partner module is a wall-closed end: scribe filler. |
| P5 | should | 05a | **Filler against a corner module at an open end** (A, w1: `L90 | F8 | 50 | panel` before the door). | A rest at an open end stays free (the run just ends earlier) or widens the last module; fillers only at wall-closed ends and beside tall units. |
| P6 | should | 05a | **Sink placement without a window.** In D/D2 and C the sink goes to the short leg next to the fridge gap, not the U back wall. | Without a window: prefer the U back wall (or the L's longer leg), chosen jointly with P1 so the hob lands on a leg. |
| P7 | should | 05a | **Wall run vs fridge gap misaligned:** base end panel at 0.782, wall units from 0.75 (K1, A, F, G): the upper run stands 3 cm past the base line over the fridge side. | Start the WALL run at the base run's outer face (incl. the panel), or give both the same end. |
| P8 | should | 05a | **1.95 m ceiling:** 0.54 units at bottom 1.41 reach the ceiling exactly (top 1.95). Wall units are lifted onto their rails, so they need ≥ 2 cm, and scans are ±1 cm. | Wall-unit top ≤ lowest ceiling − 0.02. At 1.95 that gives the 0.36 short unit at 1.45, or none. Show a "tavan yüksekliğini kontrol edin" note under 2.20 m (below the usual minimum for kitchens; probably a scan or sloped-ceiling case). |
| P9 | should | 05a | **Radiator text.** Turkish renovations usually move the petek. | The `noGo` summary line says so ("Petek taşınacaksa silin, mutfak yeniden planlanır"). |
| P10 | could | later | Look and completeness. | Unit over a solo fridge (0.36–0.54); a 0.36 top row over 0.90 units when the ceiling gap is ≥ 0.40 (2.80 ceilings); align wall-unit joints with base joints where widths allow. |
| P11 | — | 06 | Unchanged: hob/hood clearances, dishwasher next to the sink, tap vs inward sash, triangle warnings (R13–R15). The P1 marker is what 06 converts, so P1 decides whether 06 has a sensible hob position at all. |

### Implementer choices
- **Boş başla keeps corners + fridge + one 60 per run:** agree. The fridge gap is a planning constraint, not content;
  dropping it would let the user fill the wall and lose the fridge again.
- **Built-in fridge with a base-height filler:** disagree (P3). Needs a full-height filler template.
- **1.95 m ceiling → 0.54 at bottom 1.41:** the 0.55 m gap over the worktop is fine, the zero top clearance is not (P8).

## Re-check (2d0f18ea, 343503be)

Packages rebuilt; `src/runs` 258 tests pass; the same scratch script re-run (scenes A–G as above). No BLOCK anywhere.

| Earlier issue | Now | Verdict |
|---|---|---|
| P1 cooking zone | Present in A', C (with and without built-in + oven), D2, F, G. A': drawer 60 next to the L on the short leg, ~0.9 m worktop to the sink round the corner. C: drawer 60 next to the L on the right leg, ~1.0 m to the back-wall sink. G (3.00 m, solo 70): `fridge | sink 80 | 40 | drawer 60 | 30 F10`: 0.40 prep, 0.40 to the wall. Still none in A (door-side wall, honestly too tight), B (2.40 m with solo fridge or centred sink: correct, with `shortWorktop`), D (2.20 m U) and C with radiator (see Q1). | Fixed |
| P2 narrow pairs | Gone: B gives `75 | sink 80 | 75`, C built-in `85`. Single 30/40/45 units remain only next to a corner, wall or marker. | Fixed |
| P3 built-in fridge filler | `tallFiller` 2.35 m high beside the fridge (C: 0.05 m). | Fixed; see Q2 for B |
| P4 radiator on the U | Vertex 1 keeps its L on the right leg, summary agrees; `noGo` carries `petekMove`. The back wall keeps only L90 + panel, worktop open over the radiator: acceptable. | Fixed |
| P5 filler at the corner | A short wall now `L90 | 50 | panel`. | Fixed |
| P6 sink without a window | D2: sink on the U back wall (60, the only width that fits), hob on the right leg. | Fixed |
| P7 wall run vs fridge gap | F, G: wall run starts at 0.782, the panel's outer face. C's left leg starts at 0.80 (module side, 18 mm in): harmless. | Fixed |
| P8 top clearance | 1.95 m → 0.36 units at 1.45 (top 1.81), `ceilingCheck` note, "Tavana kadar kapat" 14 cm offered. | Fixed |
| P9 radiator note | `note: petekMove`. | Fixed |
| D13 | Boy dolgu template (0.03–0.15 × 2.00–2.40) and yan-panel in the front finish are in the line data. | OK |

**Remaining**

| # | Sev | Part | Finding | Fix |
|---|---|---|---|---|
| Q1 | should | 05a | **Facing legs are not used for the cooking zone.** D (U 2.20 wide) and C with radiator have no cooking zone, although the opposite leg has a free 60 next to its L, across a 0.96–1.80 m aisle from the sink. The distance is measured along the worktop; with two corners or a gap (radiator) in between it fails. A sink on one leg and the hob on the facing leg is the normal galley/U solution. | For runs facing each other, measure sink to hob straight across (front edge to front edge, accept when the aisle is ≥ 0.90 and the triangle leg ≤ 2.7 m). |
| Q2 | should | 05a | **Ankastre in B keeps a 15 cm tall filler at the wall** (`F15 tall | fridge | sink 80 | 80 | F5`). Buildable, but 15 cm of dead full-height panel. `F5 | fridge | sink 80 | 90 | F5` fills the same 2.40 m. | Tall-unit scribe 0.03–0.05; give the rest to the base modules (custom width now allowed). |
| Q3 | could | later | The sink sits directly next to the fridge (F, G, B) with no landing on the fridge's handle side. Unavoidable in these lengths and better than a hob there; a W in 06 ("buzdolabı yanında tezgâh yok") is enough. |
| Q4 | — | 06 | In C the hob marker sits under a full wall unit (80 at 1.45); 06 must swap it for a hood unit (R13). Expected, not a 05a issue. |

**Verdict:** the planner output is now what an interior architect would sketch first for these rooms. Q1 and Q2 are
small 05a improvements; neither blocks 05a1 acceptance.
