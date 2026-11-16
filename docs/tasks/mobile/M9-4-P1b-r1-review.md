# M9-4 P1b: review of the R1 evidence rule (commit baf8fe97 + uncommitted test cleanup)

Scope: `git show baf8fe97`, `git diff` (room-match.db-check.ts, room-match.e2e.ts). Checks run in `apps/worker`: `vitest run src/room-match`
(13 files, 146 passed, 1 skipped), `tsc --noEmit` clean, `eslint src test` clean. No source file was changed; a throw-away probe test was
run against the real `runMatch` (SIZE pass, fake catalogue) and removed again (`git status` shows only the two test edits).

Overall: the structure is right (named weights and margin, one evidence list on the conflict, `default: null`, re-class before `buildPlan`,
Q2a floor is a named constant already exported from `core/plan.ts` and listed in `MATCH_PARAMS`). The geometry is correct (see "Checked and
correct"). Three real problems: an R1 question still carries hood candidates, a decided-AC hood duplicates a separate AC, and the photo term
is too sensitive for a "clearly favours" rule because the geometry alone already sits 0.5 under the margin.

## Findings

### 1. BLOCK: an R1 question entry still carries the hood's candidates (an implicit preselect)
`proposal.ts:160-165`. The question branch sets `kind = 'question'` and `tier = 'KEEP'` but leaves `entry.candidates`, `entry.approximate` and
`entry.generic` as the plan computed them for the hood category. Probe (hood box 0.9x0.3x0.2 at 2.2 m, a `davlumbaz` product of the same size,
no AC): `{"kind":"question","tier":"KEEP","cands":["hood-p"],"code":"R1","conf":{"d":"question","def":null}}`. The editor sees a hood product at
`candidates[0]` on the card whose whole point is "do not assume it is a hood". Every other KEEP entry in this file has `candidates: []`, so a
consumer will reasonably treat a non-empty list as the proposal. The salon 5 requirement ("never an automatic hood") is met in `conflict` but
not in the entry. The engine test `alone` (`engine.test.ts:96-101`) uses `toMatchObject`, which cannot see this.
Fix: in the `doubtful && !kit` branch for R1 set `entry.candidates = []; delete entry.approximate; delete entry.generic;` (R2 may keep them if
the spec says the chandelier default is offered; decide and state it). Add `candidates: []` to the engine test expectation, in a case where a
hood product exists and would otherwise rank.

### 2. SHOULD (near BLOCK): a decided-AC hood and the separate AC are both matched, as two ACs in one group
`engine.ts:180-181`, `objects.ts` (`acObject` term adds `ac.id` to `members`). The `acObject` term only fires when a separate AC object lies
within 0.8 m, i.e. the hood box is most probably a second reading of that very unit (the R2 situation). The decision then re-classes the hood
to `climate.air_conditioner`; `groupItems` links it to the real AC (same category, same size) and both get an entry. Probe (hood + AC 0.1 m
apart, same size): both entries `replace / CHOOSE / klima-p`, one group `G01`, the AC entry `MATCH`, the hood entry `R1_AC`, score 3.5. The
user is offered two ACs for one unit and applying the group puts two products on the same wall spot. Two hoods + one AC gives three. Previously
the user answered one card and the AC object stayed single.
Fix: when R1 is decided as AC and `members[1]` exists, treat the hood box as the duplicate of that AC: do not re-class it into the plan; emit it
as KEEP with a distinct reason (`R1_AC_DUPLICATE`, `mergedInto` or `candidates: []`), and let the real AC object carry the match. Only a hood
with no separate AC (photo or geometry decided) is re-classed. Add an engine test for it (also two hoods + one AC).

### 3. SHOULD: the decision margin is not "clear" for the case the owner cares about (salon 5)
`objects.ts` `R1_WEIGHTS`, `R1_DECIDE_MARGIN = 3.0`. The salon 5 geometry already scores 2.5 (cooktop 1 + height 0.5 + ceiling 0.5 + depth
0.5), so any photo difference of +0.025 cosine (0.5 / photoScale 0.05) decides "air conditioner" on its own, and +0.075 saturates. SigLIP 2
image-image cosines of an in-room crop against catalogue shots differ by more than that from crop to crop, and the "best of a whole gallery"
statistic grows with the number of photos in that gallery (the AC gallery and the hood gallery have different sizes), so the sign of the
difference is partly a gallery-size artefact. The core test pins the knife edge (`photo(0.02)` question, `photo(0.1)` decided) but not that
this edge is sensible. Related double counting: `height > 2.1`, `top within 0.3 m of the ceiling` and `depth <= 0.3` are one fact (a small box
high on a wall) counted three times; `acObject` and a photo that looks like an AC are also correlated. So geometry alone reaches 2.5 for any
slim high box and the margin leaves 0.5 for noise.
Fix (any of): dead-band the photo term (ignore `|diff| < 0.03`), a larger `photoScale` (0.1), raise the margin or cap the geometry-only sum
(treat height + ceiling as one term, max 0.5 or 1.0), and use a robust gallery statistic (mean of the per-product bests of the top 3, or the
same number of photos per side). State in the doc that P1d re-derives them. At minimum add a test that a tiny positive photo delta on the
salon 5 geometry does not decide, once the dead-band exists.

### 4. SHOULD: a decided R1 overwrites the real reason code and says "matched" when nothing was matched
`proposal.ts:153-157`. `entry.reasonCode`/`reasonTr` are replaced by `R1_AC`/`R1_HOOD` whatever the tier is. If the re-classed group ended
`KEEP` (`NO_PRODUCT`, `CURTAIN_NO_PHOTO`), `GENERIC_TEMPLATE`, or `CHOOSE` with `approximate` (`BELOW_THRESHOLD`, `DOES_NOT_FIT`), the code
is lost and the Turkish text "klima olarak eşleştirildi" / "Davlumbaz olarak eşleştirildi" is false (no product was matched). No test covers
a decided R1 with no product for the chosen category (likely in production: the catalogue has only portable ACs, CV2-00:168).
Fix: keep the matcher's reason and add the R1 note as a second field, or choose the Turkish text by tier (`'Klima olarak değerlendirildi: uygun
ürün yok, kutu kalsın'` for KEEP). Add engine tests: decided AC with an empty AC catalogue, and the `R1_HOOD` path (no test reaches it today).

### 5. SHOULD: the cabinet-flanking term has three geometric holes
`objects.ts:247-259`. The axes are right (checked below). Holes: (a) `edgeGap <= 0.3` has no lower bound, so a cabinet whose box overlaps or
contains the hood counts as a side, and two overlapping cabinets at `along = +0.1` and `-0.1` count as "flanking" (-1.5); `Math.sign(along) || 1`
also assigns a cabinet at `along == 0` to a side. (b) `c.w` is the cabinet's own width, assumed parallel to the hood: a cabinet on the
perpendicular wall (rotated 90 degrees) is measured with the wrong extent; compare `rotationY` modulo pi (tolerance about 15 degrees) or use the
cabinet's extent projected on `t`. (c) `kitchen.tall_cabinet` is included, but the doc comment, spec 3.5 and `R1_WEIGHTS.cabinetsOne` say "wall
cabinets". A tall unit at the end of a run also sits beside a wall AC; either drop it or document it.
Fix: require `edgeGap >= -0.1`, require `|sin(c.rotationY - hood.rotationY)| < 0.26`, and reconcile tall cabinets with the spec text.
Tests: none uses a non-zero `rotationY`; a sign error in `t` (`cos, -sin`) would pass every current test. Add one rotated wall (e.g. r = pi/2,
cabinets at +/- z), a cabinet across the room (`across > 0.5`), a cabinet with no vertical overlap, an `edgeGap` of 0.31, and two cabinets on the
same side (one side only: -0.5).

### 6. SHOULD: absence of a detected hob is used as AC evidence (+1) with the same weight as a detected AC
`objects.ts:241` (`cooktop`). R1 only runs for hoods with no supporting cooking appliance, and built-in hobs are often not detected as
`appliances.hob`; `noCooktop` then adds +1 to the AC side for a real kitchen hood. The compensating terms (cabinets, depth) only reach it when
there are two flanking wall cabinets. Consider counting base cabinets under or near the hood (`kitchen.base_cabinet` within about 1.5 m
horizontally, no cooking object) as evidence against "AC", or lower `noCooktop` to 0.5. This is a calibration point for P1d; record it there.

### 7. SHOULD: no engine test covers the new AC slug loading, and the fake catalogue hides it
`engine.test.ts:25-29`: `load()` ignores the slug callback, so `engine.ts:128` (AC slugs added when a hood exists) is untested; removing it
would not fail a test, while in production the AC products would be missing from `catalogue.products` (re-class would find nothing,
`galleryOf` would be empty). The probe confirmed the real callback returns `["davlumbaz","klima"]` for a hood room and the chair slugs without
it. Fix: make the fake record the callback result (as the probe did) and assert it, with and without a hood. Also assert `candidates[0].productId
=== 'klima-p'` in the PHOTO R1 test (`engine.test.ts:185`), which today only checks `kind` and `reasonCode`.

### 8. SHOULD: documentation of the contract is partly stale
The spec still says the opposite in `M9-4-scan-to-editor-matcher-worker.md:91` ("Q if no hob"), `:278` and `:640` (`conflict?{rule, default,
alternatives[], members[]}`: no `decision`, `chosen`, `evidence`, `score`; `default` is now `string | null`), `:312` (hood vs AC card shape) and
`:594` ("defaulting to the AC within 0.8 m"). A P1c editor author reading section 3.7 will build a `default`-based preselect for R1. Update them.
Also `MATCHER_VERSION` stays `p1b.0` (`packages/jobs/src/index.ts:128`, "bump on every change of the algorithm, its weights or thresholds"):
fine only while no run of this version exists outside local dev; otherwise stored proposals keep the old `conflict` shape and the old default.

### 9. NIT: smaller engine and proposal points
- `engine.ts:173-176`: the AC gallery (all AC photo vectors) is loaded for every hood with a vector, including hoods that R1 never examines
  (supported by a hob). Compute the photo term only for unsupported hoods (expose the support test) or accept the cost and say so.
- `objects.ts` R1 loop is not filtered by `replaceable`: a non-replaceable hood produces a conflict (counted in `counts.conflicts`) but has no
  plan entry, so the doubt vanishes silently. Skip it or surface it.
- `proposal.ts:150-152`: the AC member of the pair gets the same `conflict` object (`conflictOf` first writer wins). With two hoods near one AC
  the AC's `conflict.members[0]` is the first hood only. The entry does not say which member it is; add `role: 'subject' | 'neighbour'` or omit the
  conflict from the neighbour.
- `counts.conflicts` now includes decided R1 conflicts (it used to equal the questions); `r1Decided` is added, fine, but name the difference in
  the doc.
- `ceilingHeight` is the nominal flat ceiling; under a `ceilingAreas` drop the local ceiling is `ceilingHeight - elevation`. A hood under a drop
  gets no `ceiling` term (safe direction), say so in the comment.
- Test fixtures: the salon 5 core test uses `ceilingHeight: 2.7` (invented, the real value is not in the repo); the engine hood top is 2.62 m under
  a 2.6 m ceiling (box pokes through). Both get +0.5 from `ceiling` by luck of the fixture. Use a ceiling that makes the term explicit and
  add a no-ceiling variant (`ctx.ceilingHeight` undefined: score 2.0).

### 10. NIT: the uncommitted test cleanup
- `room-match.db-check.ts:114`: `DELETE FROM room_match_runs WHERE status IN ('QUEUED','RUNNING') AND user_id <> $1` is guarded by the
  `_e2e` database check in `beforeAll`, so it is acceptable; but it deletes other suites' rows in the shared e2e database and will break an API
  e2e run executing at the same time. Say in the comment that the suites must not run in parallel, or scope it to
  `matcher_version = MATCHER_VERSION` and `updated_at < now() - interval '15 minutes'` (the rows that could look stuck) instead of every
  QUEUED/RUNNING row.
- `room-match.e2e.ts:203`: the `deleteMany` is at the end of the last test, so a failed assertion above skips it. Put it in `afterAll` or
  `try/finally`. It only cleans the rows of that one test; the other tests in the file also leave a QUEUED SIZE run per Save, so the db-check
  guard (not this line) is what actually makes the sweep test deterministic.

## Checked and correct
- Convention: `position.y` is the box bottom; `centreY = y + h/2`, `top = y + h`, vertical overlap `c.y < hood.y + hood.h && c.y + c.h > hood.y`
  are consistent with `normalizeCapture`. All units are metres. Ceiling gap `ceilingHeight - (y + h)` is relative to the floor as the document
  stores it; `ceilingHeight` is `positive().max(10)` so no zero/negative case.
- Width axis: `footprint()` maps local x to `(cos r, -sin r)` and local z to `(sin r, cos r)`; `along = dx*cos - ... ` uses `(cos r, -sin r)`
  and `across = |dx*sin r + dz*cos r|` is the depth axis. Matches. (Untested at r != 0, finding 5.)
- Sign of the score: positive = AC, `chosen` follows `score > 0`, `Math.abs(score) >= 3` decides; rounding to 3 decimals before the compare
  makes the half-unit weights exact; the margin test uses `>=`. Salon 5 alone is 2.5 -> question with `default: null`, never a hood. With a
  separate AC 3.5, with a clamped photo 4.0, hood-leaning cases down to -3.5; arithmetic of all four new core tests verified by hand.
- Engine ordering: slugs (AC added whenever a hood exists) -> catalogue -> objVecs -> per-category galleries -> `galleryOf` (reuses the
  cache, so the re-classed AC group's `appearance()` finds its gallery) -> photo term -> `plausibilityRules` -> re-class -> `buildPlan` -> proposal.
  `objVecs` undefined: `objVecs?.get` guards, no term, no crash. Hood without vector: no term. Either gallery empty: no term (right, a
  one-sided gallery would bias). `Math.max(-1, ...[])` safe. `appearanceSims` skips a group whose members have no vector, so the extra AC
  gallery in the cache does not change real AC groups. Re-classed object keeps `replaceable`, `wallType` and geometry, so `buildPlan` and
  `compatFor('climate.air_conditioner')` (slug `klima`) work; no crash path found for a non-replaceable hood (it is just unreferenced).
- Proposal: R1 question has `kind 'question'`, `tier 'KEEP'`, `question { key 'which-one', options [hood, AC, none] }`, `conflict.default null`,
  `reasonCode 'R1'`; R2 is unchanged (`default 'lighting.chandelier'`, doubtful member = the fan). Kitchen entries are unaffected (`!kit`).
- Proposal shape stays ids and numbers only (evidence terms are names and numbers). `MATCH_PARAMS` carries `r1DecideMargin`, `r1Weights`,
  `approximateMinSize`.

## Missing tests (summary)
Rotated wall; cabinet filters (across, vertical, gap, same side twice, overlap); two hoods; hood + AC + hood; hood with no vector in a PHOTO run
(geometry only); one empty gallery; decided hood (`R1_HOOD`) through the engine; decided AC with no AC product; `ceilingHeight` undefined;
margin exactly 3.0; AC slug callback; `candidates: []` on the question entry.
