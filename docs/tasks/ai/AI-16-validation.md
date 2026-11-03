# AI-16 validation: sofa/TV pair, sofa category, AI-14/AI-15 follow-ups

Spec: `AI-16-living-pair-and-followups-spec.md` (the "Rev 2" section overrides rev 1; all 19 items followed). Commit order as rev 2.

## Commits

| commit | part |
|---|---|
| `3c4e5d64` | F1-F6 AI-15 review follow-ups (sanitiser currency + measures, live-test call count, notes 768 tokens, plain-word unplaced reasons, web notes order + `aria-controls`, fixture LAYOUT note) |
| `71c6b318` | E: S3 `curtainedWindowIds` wiring, B1 budget side (`protectedCount`, trim before fail, `OVER_BUDGET` per trimmed instance), S5 `addedTotalTry` |
| `4d2b002f` | D: seating gloss in the brief prefix, `namesSofa` + `koltuk` -> `kanepe` re-category in `planSlots` |
| `79d65604` | B: `VIEWING_BAND` in scene-engine `focal` and `aimAlong` |
| `d464d92e` | A: `livingPairRetarget` (scene-engine, pure) called from the API `solve()`; `TV_RETARGETED` warning + web note |
| `93a982f8` | A fix: keep a re-targeted solve only when every changed pair views its TV in the band (`viewingOf`) |
| `abda6547` | C: relations prompt (TV wall first, sofa floats unless an opposite wall is 3-5 m away) + per-wall `opposite` (relations only) |
| this commit | spec + this validation |

## What was built, and interpretations

- **F1** currency: `lira|dolar|euro|avro` + any letters, `türk lirası`, codes `tl|ytl|try|usd|eur` followed by `(?!\p{L})` (`u` flag),
  code-first `TL 500` / `EUR 500` / `USD 40` (`try` is not taken as a prefix: "Try 2 lamps" stays). A code running straight into a
  letter ("500 TLlik") is no longer a currency hit (spec rule); "500TL'lik" still is.
- **F2** measures `\d[\d.,]*(-\d[\d.,]*)? (K|cm|mm|m²|m2|m|%|lm|lux|W)` and `E14/E27 + duy/duylu/ampul/soket/lamba` are removed before the
  phone, grouped-number and alias checks (the currency check reads the whole note). Kept: "2700-3000 K", "2.700 K", "E27 duylu",
  "60 W". Still dropped: bare "E27", a real phone number followed by "m".
- **F4** notes `max_tokens` 512 -> 768: runner worst case 556 -> 684 micro-USD (Haiku short rates), proposal cap 0.02 USD and the
  harness reserve (`PER_CELL_RESERVE_USD` = the cap) unchanged.
- **E/B1** `enforceBudget`: downgrade -> drop non-mustHave -> trim one unprotected instance (objects only) -> fail. `minimumTotal` prices
  `protectedOf(slot)` instances. Trimmed instances get fresh ids `s<max+1>` after every planned and dropped id. **S3** uses the same
  width callback as `arrangeAndSolve`; `moved` items exist only in PLACE_ONLY, which never plans slots. **S5** `addedTotalTry`
  (optional, also without a band) is used by `accept` before the band total and the old slot sum.
- **D** regex: qualifier `köşe|l|u|ikili|üçlü|dörtlü` or `[234]|iki|üç|dört` + (`'li/lı/lu/lü` | `kişilik`), at most two words before
  `koltu…`, excluded words between (çalışma, oyuncu, armut, ergonomik, masaj, ofis, tekli, berjer), no `koltuk takımı`, no `\d+\d`
  set form, curtain negation reused. Eval briefs: positive h1, h4 only (0/35 hard-suite, 0/24 base). Brief prefix hash
  `e86b9806…` -> `40bdde82…`.
- **B** `focal`: a wall hit beyond the band -> free point at `viewGap` (2.0 m edge gap). `aimAlong`: undefined when the wall does not
  face back (dot > -0.5) or the TV would stand beyond the band (callers pass the TV depth).
- **A** `livingPairRetarget(input, { locked })`, exported, not called by `solveLayout`. Options a/b/c/d as rev 2 item 3. Interpretation
  of rev 2 item 4: a **window whose sill is at or above the TV unit's height does not use free wall length** (a low unit stands under
  it). Without this, h4's west wall (3.12 m, 1.2 m window) fails option (b) and run 2 would float the sofa to the east wall
  (away from the living area the brief names). TV takes the seat's zone in (b) only when its mount point is inside it.
  API `solve()` (every solve: first, repair-merged, neutral) solves the model's input and, when A changed something, the
  re-targeted input; the re-targeted one is kept only when **every changed pair is `viewingOf(...).ok`** (edge gap in band, TV
  within 30° of the seat's front) **and** `keepLayoutSolve(plain, paired)` is false (no item / essential loss). This guard was added
  after the $0 corpus run showed 5/27 re-targets on e10e ending with the floated seat turned 90-180° away (solver ranks the pair
  point before the facing angle). `TV_RETARGETED` (itemIds TV + seat) only when the final best solve used it; the repair prompt
  still shows the model's own relations (rev 2 item 9, accepted). Web: one `role="note"` line, tr "TV koltuğun karşısına alındı.".
- **C** prompt + `roomSummary(room, { plan: true, opposite: true })` (relations call only; notes and brief summaries unchanged).
  Relations prefix hash `e1bb5d1e…` -> `ee3a3a00…`.

## Tests (final, HEAD `abda6547` + this doc)

- api `vitest run --testTimeout=120000`: **108 files / 1643 tests passed**; `tsc --noEmit` clean.
- scene-engine `vitest run --testTimeout=90000`: **50 files / 895 passed**; `tsc` clean. Dist rebuilt: `index.cjs` sha256 `74ddaa840d506990`.
- web `vitest run`: **107 files / 1270 passed, 1 skipped**; `tsc -p tsconfig.app.json` clean.
- No timing-only failure in the final runs. (One intermediate targeted run took 925 s of module transform while another
  process kept the machine at load ~14; it passed.)

## Replay ($0)

`layout-replay … --gate`, dist `74ddaa84` (A is not inside `solveLayout`, so the replay measures B; A is measured by the script below).

| corpus | exit | byte-identical | deterministic | moved > 0.5 m | placed b -> c | essentials lost | curtain NO_FIT b -> c |
|---|---|---|---|---|---|---|---|
| e10e (gate) | 0 | 474/486 (before B 470) | 486/486 | 1 (before B 2) | 3008 -> 3010 | 0 | 10 -> 8 |
| e9c0 (informative) | 0 | 22/497 (unchanged; corpus predates E9d-E10e) | 497/497 | 952 (953) | 2992 -> 3018 | 5 listed, same 5 as before B | 28 -> 8 |

Seat-TV pairs (TV linked by `facing` to its largest seat), scratch `ai16-tv-metrics.ts`; in band = edge gap 1.4-3.6 m and <= 30°;
the A arm mirrors the API (both solved, re-target kept only if no fewer items and every changed pair ok):

| corpus | pairs | captured in band | B in band | B + A in band | A kept / rejected by guard | free-standing TVs | seat ray hits no wall | angle p90 captured -> B+A |
|---|---|---|---|---|---|---|---|---|
| e10e | 62 | 28 | 29 (pre-B solver 30) | **51** | 22 / 5 | 0 | 0 | 36.4° -> 10.2° |
| e9c0 | 60 | 22 | 32 (pre-B 32) | **52** | 20 / 7 | 0 | 0 | 90° -> 10.2° |

B alone moves almost nothing on the corpus (its job is the free-standing TV of option d, never taken here). One e10e pair lost by B:
`e10e-hs/a56c6a78fdbe` (c01 L-room) was 2.68 m / 28° with the pre-B perpendicular projection and is back to its captured 2.77 m / 36°
(the TV wall does not face back, so no aim).

## h4 $0 re-solve of the captured AI-15 inputs (scratch `ai16-h4-resolve.ts`, src solver)

| input | seat | relations | edge gap | off axis | TV | seat |
|---|---|---|---|---|---|---|
| ai15-h4 | koltuk 0.84 | captured (B only) | 3.47 m | 27.9° | south wall (4.87, 5.46) | (0.47, 3.14) |
| ai15-h4 | koltuk 0.84 | **A (option b, TV 2 -> 3)** | **2.00 m** | **0.0°** | west wall (0.24, 3.47) | (2.94, 3.47) facing west |
| ai15-h4 | kanepe 1.91 | **A (b)** | **2.00 m** | **0.0°** | (0.24, 3.47) | (2.92, 3.47) |
| ai15-h4b | koltuk 0.84 | captured | 8.17 m | 30.0° | east wall (8.84, 0.45) | (0.47, 5.28) |
| ai15-h4b | koltuk 0.84 | **A (b, TV 1 -> 3)** | **1.85 m** | **0.0°** | (0.24, 3.47) | (2.79, 3.47) |
| ai15-h4b | kanepe 1.91 | **A (b)** | **1.85 m** | **0.0°** | (0.24, 3.47) | (2.77, 3.47) |

All four A rows: 1.5-3.5 m and <= 15°, nothing unplaced, `viewingOf` ok. Curtains in these captures: 1 (the second was cut by the
quota at capture time).

## Live validation (Haiku, `keyif_ai_eval`, `eval-shard.sh`, key from `.env` only, `AI_EVAL_REUSE_BRIEF=1`, `AI_EVAL_CAPTURE_LAYOUT=1`)

The brief prefix changed (D), so all three briefs were bought once (cache miss, accepted).

| run | cells | cap (harness reserves 0.02/cell) | actual spend |
|---|---|---|---|
| `ai16-h4` | h4 | 0.02 | $0.004636 |
| `ai16-hs` | c01, c17 | 0.03 | $0.006311 ($0.00375 + $0.002561) |
| **total** | 3 | | **$0.010947** (<= $0.02) |

All 3 proposals OK, 4 calls each (brief, selection, relations, notes), 3 notes each; no `TV_RETARGETED` (the model's own relations
already followed the C rule in all three: TV against a wall, sofa floating with `facing`).

| room | sofa | TV relation / sofa relation | edge gap | off axis | verdict |
|---|---|---|---|---|---|
| **h4** | **kanepe 2.14 x 0.95** (was koltuk 0.84 in AI-15) | TV against wall 3 (west, window wall); sofa `zone z-sw`, facing TV | **1.85 m** | **0.0°** | sofa in the west living area facing the TV, back to the dining table |
| c17 | kanepe 1.91 x 0.89 | TV against + centred on wall 7; sofa `zone z-centre`, facing TV | 2.00 m | 0.0° | good (AI-15: ~4.4 m between centres) |
| c01 | kanepe 1.91 x 0.89 | TV centred on wall 1 (east); sofa `zone z-sw`, facing TV | 3.23 m | **110°** | **bad**: the sofa is turned away (see open issue 1) |

h4 before/after:

| | AI-15 (`ai15-h4` / `ai15-h4b`) | AI-16 (`ai16-h4`) |
|---|---|---|
| sofa | koltuk (armchair) 0.84 m | **kanepe 2.14 m** |
| TV | south wall beside the seat / east wall 8.4 m away | west wall, straight ahead |
| seat-TV | not facing / 8.17 m edge gap | **1.85 m edge gap, 0.0°** |
| curtains | 1 of 2 windows (second instance `QUOTA_ITEMS`) | 1 of 2 windows (second `perde` instance `QUOTA_ITEMS`, quota 15 unchanged by instruction) |
| unplaced | | kitchen appliances `NO_MATCH` (fixture catalogue), portmanto / tabure / mutfak-dolabi / 1 perde `QUOTA_ITEMS` |

Notes (hand-read): 9 notes, no prices, ids, codes, orientation claims or invented distances; LAYOUT notes give 90 cm clearances.
IDEAs still open with "Pencere önünü boş tutun/bırakın" (AI-15 open issue 2, unchanged).

## Open issues

1. **c01 live: a floating sofa turned away.** The model gave the sofa no wall (`zone z-sw`) and the TV `centeredOn` the east wall; A
   only checks pairs where both have a named wall, so nothing re-targeted it, and the solver placed the sofa in its zone, 110° off
   the TV. Follow-up candidate: extend A to a wall-less seat whose `front` pair point lies outside its zone (drop the zone, or move
   the TV), guarded by `viewingOf` as now.
2. **Solver ranking:** a floated seat at the `front` pair point can take a non-facing rotation (pair distance ranks before the facing
   angle). The API guard hides it (5/27 e10e, 7/27 e9c0 re-targets rejected); fixing the ranking would let more re-targets land.
3. **TV under the h4 west window:** option (b) and the live model both put the TV on the window wall (sill 0.6 m, unit below it);
   glare/composition is a design choice the owner may want to veto (then: count every window in the free length).
4. **Second h4 curtain** is still `QUOTA_ITEMS` at `maxNewItems` 15 (owner decision on 15 vs 18-20 pending; not changed).
5. **"Başka öner"** swap to a deeper sofa does not re-solve the pair (recorded in rev 2, out of scope).
6. B lost one in-band pair on e10e (c01 L-room, back to its captured 36°) by no longer aiming at a perpendicular projection.

## Review fixes (independent review, 2026-11-03)

| commit | fix |
|---|---|
| `8ce2c594` | 1. `namesSofa`: between the qualifier and `koltu…` only up to two describing words (allow-list `SOFA_FILLERS`: bir, büyük, küçük, geniş, rahat, modern, şık, yeni, kumaş, deri, keten, kadife, koyu, açık + every word of `COLOUR_VOCABULARY`), replacing the free gap + exclusion list. `değil` joins `NEGATIONS_AFTER` (also for curtains). `koltuksuz/-süz/-sız/-siz` never counts. |
| `dfd3e450` | 2. `MEASURE` lookbehind `(?<![\p{L}\p{N}.,\-–])`, each range side at most 5 digits (`\d(?:[.,]?\d){0,4}`); the currency check reads `toLocaleLowerCase('tr-TR')`. |
| `b6bc0f2c` | 3. The re-targeted (paired) solve runs only with `runner.timeLeftMs() >= repairMinMs`; `solveMs` is the wall time of the kept solve only (matches the `LayoutCapture` comment). |
| `1461f04e` | 4. `floatSeat` always sets the seat's `facing` to the TV. Option (a) measures free length over the span of the candidate wall that faces the seat wall (`wallFacing(w, seatWall)`): openings and fixed scene items count by their overlap with that span, requests named on the wall by their full width capped at the span. A WALL item mounted at or above the TV unit's height no longer takes free length (scene item: `position.y`; request: `defaultWallMountHeight(category, height, ceiling at the wall middle)`). Window-sill rule unchanged (owner decision pending). |
| `13d3b913` | 5. `TV_RETARGETED` tr "TV ile koltuk karşılıklı yerleştirildi.", en "The TV unit and the sofa were placed facing each other."; relations prompt "the server keeps the sofa and the TV about 2 m apart (1.5-3.5 m)". Relations prefix hash `ee3a3a00…` -> `0c6934f1…`. |

Not changed by instruction: window-sill rule, item quota 15, the open-issue-1 extension.

New tests: slots table (positives "3 kişilik gri koltuk", "üçlü koltuk", "köşe kadife koltuk", "L açık gri koltuk", "büyük bir L koltuk";
negatives "4 kişilik masa ve koltuk", "2 kişilik yatak ve koltuk", "köşe lambası ve koltuk", "köşe için bir koltuk", "köşe koltuk değil,
tekli koltuk", "köşe koltuksuz bir salon", "KÖŞE KOLTUKSUZ", "3 kişilik tekli koltuk", "köşe berjer koltuk"; h1/h4 still true);
sanitize drops "Ara 0532-123-4567 m", "Ara 0532-1234567 K", "500 LİRA", "500 TÜRK LİRASI", "500 LİRALIK" and keeps "2700-3000 K",
"2.700 K", "2700–3000 K, 60 W"; pipeline: re-target skipped below `repairMinMs` (one solve, model layout, no warning), `solveMs` = 7
for a kept re-target with 7 ms per run (was 14); livingPair: floating seat faces the TV, L-room span (a low window inside the facing
span blocks (a), the same window outside it does not), WALL tablo above a 0.5 m unit does not block (a), above a 1.3 m unit it does.

Note: the phone detector (`PHONE_RUN`) does not treat an en dash as a separator, so "0532–123–4567" is not a phone number for it;
pre-existing, out of this fix's scope (a candidate follow-up).

### Checks (HEAD `13d3b913`)

- api `vitest run --testTimeout=120000`: **108 files / 1668 tests passed**; `tsc --noEmit` clean.
- scene-engine `vitest run --testTimeout=90000`: **50 files / 898 passed**; `tsc` clean. Dist rebuilt: `index.cjs` sha256 `719c6cb46337c14b`.
- web `vitest run`: **107 files / 1270 passed, 1 skipped**; `tsc -p tsconfig.app.json` clean.

### Replay ($0, dist `719c6cb4`)

- e10e `--gate`: **exit 0**; byte-identical 474/486, deterministic 486/486, moved > 0.5 m 1, placed 3008 -> 3010, essentials lost 0,
  curtain NO_FIT 10 -> 8 (identical to the pre-fix numbers; A is outside `solveLayout`).
- Seat-TV pairs (`ai16-tv-metrics.ts`, APPLY_A=1): 62 pairs; captured in band 28; B + A in band **51**; re-targets kept 22 / rejected 5;
  angle p90 36.4° -> 10.2°; no free-standing TV. Same as before the fixes.
- h4 $0 re-solve (`ai16-h4-resolve.ts`): output byte-identical to the earlier run; all four A rows in band (2.00 / 2.00 / 1.85 / 1.85 m, 0.0°),
  `viewingOk` true, nothing unplaced.
