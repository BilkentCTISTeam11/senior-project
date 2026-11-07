# AI-16: sofa/TV pair, sofa category, and AI-14/AI-15 review follow-ups

Status: draft rev 1 (2026-11-03). Sources: h4 live runs in AI-15-validation.md (TV beside the seat / 8.4 m away; armchair
instead of sofa), $0 diagnosis (scratchpad `h4-tv.ts`, summarised below), AI-14 code review (B1 budget side, S3 wiring,
S5), AI-15 code review (should-fix 1–3, notes nits). Owner brief: "Köşe ya da 3 kişilik koltuk … koltuğun karşısında TV
ünitesi"; owner goal: layouts an interior architect would accept.

## Diagnosis summary

1. Brief parse maps "köşe/3 kişilik koltuk" to `koltuk` (armchairs only in the catalogue); `kanepe` holds sofas.
   `brief.ts:110-114` prints only `slug — name`.
2. Relations rule "TV against the wall opposite the sofa" has no distance; Haiku cannot measure. A seat `against` a wall
   always faces away from it (wall candidates take the wall's rotation; `faceWall` cannot turn it). `aimAlong`
   (`effective.ts:607-627`) projects onto a perpendicular wall (TV beside the seat) and accepts any distance on an
   opposite wall (8.4 m). `focal` (`effective.ts:539-561`) uses the nearest wall hit with no upper bound.
3. $0 re-solve: seat free in its zone + TV against the seat's former wall → 2.55–2.70 m, 0° off axis, nothing
   unplaced, in both captured runs, with an armchair or a 1.91 m sofa.

## Changes

### A. Living pair check (API, deterministic, before the solve)
Location: API pipeline on the translated relations (not inside scene-engine, so the solver keeps "model fields are
never rewritten"). For each seat–TV pair linked by `facing` (either direction) where both have `against` walls:
- Valid when the TV wall's inward normal is opposite the seat's (dot ≤ −0.7) and the wall-to-wall distance along the
  seat normal is within 1.5 m + seat depth … 4.0 m + seat depth (approximate seat depth from product dims).
- Otherwise re-target: TV `against` the seat's wall if that wall's free length ≥ TV width + 0.2 m; seat loses
  `against`/`centeredOn` wall and keeps its zone + `facing` TV (solver's front + viewGap rule places it). Else TV loses
  `against` and becomes free-standing (relies on B). Record a code warning `TV_RETARGETED` (web locale tr/en:
  "TV koltuğun karşısına alındı").
- Only when the brief/relations did not pin the TV wall by a user-named wall? Rule: always apply; the user's intent is
  "TV opposite the sofa".

### B. Viewing band in the solver (scene-engine `effective.ts`)
- `focal`: ignore wall hits farther than 3.5 m + half seat depth; fall back to seat front + `viewGap` (2.0 m), not
  `frontGap` 1.0.
- `aimAlong`: return undefined when the wall does not face back (dot > −0.5) or the distance exceeds the band, so the TV
  is never pulled beside the seat.
- `--gate` replay on e10e (and e9c0 informative) must pass; report moved items.

### C. Prompt (relations prefix)
Replace the TV rule with: sofa and TV unit face each other 2–3.5 m apart; choose the TV wall first and leave the sofa in
front of it facing it; use `against` for the sofa only when the opposite wall is 2–4 m away; never put the TV on a wall
beside the sofa or across another area (dining, kitchen). Add per-wall `opposite: [{i, distM}]` (walls whose inward
normal is opposite, with perpendicular distance, rounded 0.1 m) to `roomSummary` plan mode only (relations stage),
so the brief cache key stays unchanged.

### D. Sofa category
- Prompt (brief `categoryLines`): glosses `kanepe — Kanepe (2/3/4 kişilik, ikili/üçlü, köşe/L koltuk)`, `koltuk —
  Koltuk (tekli)`, `set — Oturma Takımı`. This changes the brief prefix (brief cache misses once per brief; accepted).
- Code (`slots.ts`, next to `namesCurtains`): when the brief text (tr-TR lower-cased) matches a sofa phrase
  (`köşe|l|u|[234]|iki|üç|dört` + optional `'li/lı/lu/lü|kişilik` + `koltu…`, or `ikili|üçlü|dörtlü koltu…`) and the plan
  has `koltuk` but no `kanepe`/`moduler-kanepe`/`set`, re-category that `koltuk` slot to `kanepe`. Never for
  çalışma/oyuncu/armut/ergonomik/masaj koltuk, nor "kanepe, 2 koltuk". Table test: c15, c18, c25, c30, c33 negative; h1, h4
  positive.

### E. AI-14 review leftovers (pipeline)
- B1 budget side: `PlanSlot.protectedCount` (1 for a named curtain); `minimumTotal` counts only protected instances;
  `enforceBudget` trims unprotected instances before failing and returns `trimmed`; the pipeline adds one `OVER_BUDGET`
  dropped entry per trimmed instance (fresh slot id). Test: band just below N curtains → proposal with 1 curtain, not
  BUDGET_TOO_LOW.
- S3 wiring: pass `curtainedWindowIds(room, scene, …)` into `planSlots` (one line, per AI-14-validation Review fixes).
- S5: receipt `totalTry` uses the pipeline's real added total (per m²/L finishes correct) when there is no band.

### F. AI-15 review leftovers
1. Sanitiser currency: suffixed word forms (`lira|dolar|euro|avro` + letters, `türk lirası`), `tl|ytl|try|usd|eur`
   followed by a non-letter, prefix form (`TL 500`, `EUR 500`). Tests.
2. Over-dropping: strip number(-number) runs followed by a unit (`K|cm|mm|m|%|lm|lux`) before the phone / grouped-number
   checks; `E27`-style lamp bases allowed. Keep-tests: "2700-3000 K", "2.700 K", "E27 duylu".
3. `test/live/ai-propose.live.ts:134`: count only non-`notes` rows against ≤ 5.
4. Notes `max_tokens` 512 → 768.
5. Unplaced reasons reach the notes prompt as plain words, not enum codes.
6. Web: render `<DesignerNotes>` after the alerts in `AiReview.tsx`; `aria-controls`; fixture LAYOUT note without a
   measured distance.

## Out of scope
Item quota (owner decision pending: 15 vs 18–20), wall-hugging extra zone (diagnosis item 5), stale COLOR_LIGHT note after
a finish swap (accepted for now).

## Validation
api, scene-engine, web suites + tsc (read summary lines). `--gate` replay e10e (exit 0, no essentials lost, report
moved/placed). $0 re-solve of both captured h4 inputs: seat–TV 1.5–3.5 m, ≤ 15° off axis, sofa category `kanepe`.
One live h4 run + 2 hard rooms with a TV (≤ $0.02 actual; harness reserve noted). Evidence: `AI-16-validation.md`.

## Rev 2: architect review resolution (2026-11-03) — overrides the sections above

Architect verdict: approve with changes. All 19 required changes adopted:
1. Band = cohesion edge gap 1.5–3.5 m (import `COHESION_LIMITS`, `cohesion.ts:14-15`): wall-to-wall valid within
   1.5..3.5 + seatDepth + tvDepth (± 0.1 m). B (`focal`, `aimAlong`) and C (`opposite.distM`, prompt wording ≈ 3–5 m
   wall-to-wall) use the same band.
2. Re-target: TV drops `zone` (or takes the seat's) and any `centeredOn` wall; seat drops `against`/`centeredOn` wall;
   if the seat's front-pair point is outside its zone, drop the seat's zone.
3. Option order: (a) TV to an in-band opposite wall overlapping the seat wall span ≥ TV width with free length, seat
   stays; (b) TV onto the seat's wall if room depth along its normal ≥ tvDepth + 2.0 + seatDepth + 0.6; (c) fixed TV or
   (a)/(b) fail → keep TV wall, seat floats in front; (d) free-standing TV last. Never edit a fixed item or a `moved`
   instance; fixed seat + request TV → (a) else (d).
4. Free length = wall length − openings − fixed items on it − widths of other requests `against` it.
5. Pair each TV with its largest seating item only (F9b `seatsFirst` order); secondary armchairs untouched; skip a seat
   paired with more than one TV.
6. L-rooms: opposite walls must overlap along-span ≥ TV width; distance from the overlap midpoint.
7. Pure `livingPairRetarget(input) → { relations, changes }` in scene-engine, exported, not called by `solveLayout`;
   called from API `solve()` (pipeline.ts:997-1010) so first, repair-merged and neutralised solves are all covered.
8. Seat depth from `catalog.dims` bbox (corner/modular overstate: accepted, tested).
9. `TV_RETARGETED` only when the final best solve used it; shared warning enum + tr/en web locales; repair prompt
   mismatch noted.
10. `opposite` gated behind `{ plan: true, opposite: true }` (relations only; notes summary unchanged); prompt
    snapshots updated.
11. D regex: digits / iki/üç/dört need `'li/lı/lu/lü|kişilik`, or ikili/üçlü/dörtlü; Unicode boundaries; ≤ 2 words
    between qualifier and koltu…; reuse curtain negation; "koltuk takımı", "3+2+1" → no remap; inside `planSlots` draft
    loop before merge/id minting; skip if `koltuk` pinned; new slot `named`+`mustHave`; count > 1 → 1 kanepe +
    (count−1) koltuk.
12. D gloss: keep line format (`slug — name — kind — tree`), override only the name column.
13. B1: `enforceBudget` = downgrade → drop non-mustHave → trim unprotected instances → fail; `minimumTotal` prices
    `protectedCount` only; per-instance dropped ids minted like F10a extras.
14. S3: `curtainedWindowIds(room, working, width-from-baseCatalog.dims)` into `planSlots` (pipeline.ts:416), same width
    callback as pipeline.ts:897-900.
15. S5: optional `addedTotalTry` on the proposal core (also without a band), used by `accept` ahead of `addedTotalOf`;
    shared types + web updated.
16. F2: lamp-base exception only `e(14|27)` followed by duy/duylu/ampul/soket/lamba; add `W` to units.
17. F1: `(?!\p{L})` after tl|ytl|try|usd|eur with the `u` flag; suffixed lira/dolar/euro/avro.
18. F4: 768 tokens raises the runner reservation / cost cap — record it, check live reserve.
19. B replay: report free-standing TV count and moved items on e10e and e9c0, and seats whose ray hits no wall; the $0
    h4 re-solve applies A to the captured inputs.
Commit order: (1) F1–F6, (2) E (S3, B1, S5), (3) D, (4) B, (5) A, (6) C, (7) live validation + AI-16-validation.md.
Recorded, out of scope: "Başka öner" swap to a deeper sofa does not re-solve the pair.
