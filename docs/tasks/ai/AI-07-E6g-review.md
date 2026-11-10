# AI-07 E6g review: catalogue window sizes and "geniş"

Reviewer: independent code-review sub-agent (Claude), 2026-10-30.
Scope: uncommitted `apps/api/src/ai/room-draft/**` (schema, prompt, normaliser, specs, provider snapshot, new
`room-plan.catalogue.spec.ts`) and `apps/web/src/i18n/locales/{tr,en}.json`. The `test/live/eval/**` and `src/ai/propose/**`
changes belong to another part and were not reviewed.
Spec: `AI-07-E6-spec.md` section E6g; review `AI-07-E6-spec-review.md` (N3).

## Verdict

**Approve with suggestions.** No blocking findings. The normaliser change is correct for the cases the spec names, explicit
user widths and heights are never touched, the provider schema stays within the Haiku limits, and nothing in the production
build imports from `test/`.

Evidence collected:
- `pnpm --config.verify-deps-before-run=false --filter @keyif/api exec vitest run src/ai/room-draft`: 5 files, 93 tests passed.
- `tsc --noEmit --incremental false -p apps/api/tsconfig.json` (includes `test/**`): exit 0, no errors.
- `tsconfig.build.json` excludes `test` and `**/*.spec.ts`. The only test import is in `room-plan.catalogue.spec.ts`, and
  `src/ai/eval/eval-fixture.spec.ts` already sets the precedent. `loadFixture` already exists at HEAD, so this spec does not
  depend on the other part's uncommitted `seed-catalogue.ts` changes.
- Not run: the spec's live room smoke (`test/live/ai-room-draft.live.ts` with the three hard room prompts). That evidence is
  still owed before the part is called validated.

## Checks against the brief

| Check | Result |
| --- | --- |
| Schema: required `size` enum, sorted, no union, no optional, snapshot | OK (`room-plan.schema.ts:14,48`; snapshot `+size`, required). No `oneOf`, `minimum`, `maximum` or `maxItems` added. |
| Explicit sizes win | OK. The standard path runs only when `!(o.width > 0)` (`room-plan.normalize.ts:355`). `stepDown` changes height only when `heightGiven` is false (`:314`). The placement step-down touches only `item.standard`. Tested at spec `:275-285`. |
| Wall fit, before the clamp | OK. The `while` loop at `:357` steps `WIDE→DEFAULT→NARROW` against `maxWidth`. Below NARROW, today's clamp or `WALL_TOO_SHORT` applies. Tested on a rect and on a 0.8 m polygon edge. |
| Overlaps, ends and margin | OK. `fitting` (`:441-446`) checks the end margin, explicit spans and pairwise overlap for both `centred` and `gapped`. The `gapped` inner gap equals the end gap, so it is at least `OPENING_END_MARGIN`. The snap pass is unchanged. |
| Restore on failure | OK. `before` holds the original `standard` object (stepDown replaces it, never mutates it), so `Object.assign` fully restores it. |
| Doors and plain openings | OK. They keep `RULES.def` and `OPENING_DEFAULT_SIZE` whatever the hint (spec `:287-292`). |
| i18n (N3) | OK. Both locales have `OPENING_STANDARD_SIZE`. `localizeParams` (`apps/web/src/rooms/aiDraft.ts:70-90`) translates `type` and formats `width` as a locale decimal, and an unknown code falls back to `''`, so no web code change is needed. |
| Tests meaningful | Mostly. Default, WIDE and NARROW sizes, explicit values winning, wall step-down, the h1 L-room south wall, 2.2 m with two narrow windows, and NO_FREE_SPACE retry once then drop are all covered. The 500-plan property test now draws hints from a separate stream, so the original plans stay the same. The catalogue spec asserts that DEFAULT and WIDE each match at least one ACTIVE `pencere` under `productFitsOpening`. |

## Findings

1. **Minor: `OPENING_STANDARD_SIZE` can report a width that is not a catalogue size.** `room-plan.normalize.ts:392-396`.
   On a wall shorter than NARROW + margins, the window is clamped to `maxWidth`, for example 0.70 m in the polygon test at
   spec `:303`. The chip then reads "the catalogue's standard size (0.7 m) was used". That is false. `OPENING_CLAMPED` is
   already emitted for this case. Consider emitting `OPENING_STANDARD_SIZE` only when `item.width` equals
   `WINDOW_SIZES[item.standard.size].w`, or emitting `OPENING_DEFAULT_SIZE` when it does not, and add an assertion to the
   polygon case.

2. **Suggestion: step-down gives mixed sizes for a pair the user described the same way.** `room-plan.normalize.ts:459-464`.
   Stepping down last-window-first turns "2 geniş pencere" on the 3.5 m h1 wall into 1.80 + 1.40. Two DEFAULT windows
   (1.40 + 1.40) would also fit and keep the pair uniform. A uniform pair looks more deliberate, and E6c gives curtains
   per window, so a uniform pair also gets uniform curtain choices. This follows the stated deviation and the spec's "keeps
   both windows" target, so it is not blocking. If a uniform pair is preferred, try "all standard windows one step down"
   before the one-at-a-time loop. The trade-off belongs in the validation note either way.

3. **Suggestion: two meanings of `size` in one prompt.** `room-draft.prompt.ts:70,78`. The sentinel sentence says
   "'DEFAULT' for `placement` and `size`", but the same FIELDS paragraph later says a COLUMN's `size` is a number with
   0 = default. Constrained decoding prevents a type error, but the instruction contradicts itself. Consider "'DEFAULT'
   for `placement` and an opening's `size`", and in FIELDS, "an opening's `size` (windows only) is WIDE for ...". The
   "(windows only)" also covers the next point: the server ignores the hint for doors and plain openings, so "geniş kapı"
   with no number silently becomes 0.9 m. That matches the behaviour before E6g, but the prompt promises more.

4. **Suggestion: example 1 now teaches a very tight wall.** `room-draft.prompt.ts:19-25`, spec `room-plan.schema.spec.ts:112`.
   Two 1.80 m windows on a 4 m wall leave 0.13 m at each corner and 0.13 m between them. The plan is valid but not one an
   architect would draw. It is also the model's only WIDE example. A 5 m south wall ("5x4 salon"), or keeping 4x5 with one
   "geniş" window, would show the hint without suggesting that windows fill a whole wall. This is a cache-prefix change
   either way (the golden hash moves again), so decide before commit.

5. **Nit: two sources of truth for the default window.** `room-plan.normalize.ts:86`. `RULES.WINDOW.def.w/h` changed to
   1.4 x 1.25, but windows now always take width and height from `WINDOW_SIZES` (`:360`). Only `def.sill` and `def.swing`
   are still read. Consider referencing `WINDOW_SIZES.DEFAULT` there, or adding a comment that w/h are unused for windows,
   so a later edit to one copy does not silently diverge from the other.

6. **Nit: "at most once" applies per path, not per window.** `room-plan.normalize.ts:310-316, 410-413, 459-461`. `freeFor`
   skips windows whose `steppedDown` flag is already set, but the even-placement loop does not. A WIDE window that was
   stepped to DEFAULT by the wall-fit loop can therefore be stepped again to NARROW in placement, but never in the
   NO_FREE_SPACE retry. Both behaviours are defensible. Make the comments say which rule applies, or share one rule between
   the paths.

7. **Nit: an explicitly placed window that steps down loses its requested position.** `room-plan.normalize.ts:415-421`. In
   `settle`, after `stepDown` the narrower window goes straight to `findFreeOffsetOnWall` (centre or first gap) instead of
   first retrying the requested `offset` at the new width. This matches the behaviour before E6g for explicit openings,
   but a FROM_START window could keep its place with one extra check:
   `!placed.some(p => openingsOverlap(p, { offset, width: item.width }))`.

8. **Nit: catalogue spec location and weight.** `room-plan.catalogue.spec.ts:3`. Importing `seed-catalogue.ts` loads the
   Prisma client module and `./briefs` just to read a JSON file. This works and has precedent, but reading
   `catalogue.fixture.json` directly, or placing the case in `src/ai/eval/eval-fixture.spec.ts` as the spec suggested, keeps
   the room-draft specs independent of the eval harness. The harness is being changed by another part.

## Good

- `fitting` is shared by the centred and equal-gap placements, so both run exactly the same margin and overlap checks.
- The explicit `before` snapshot and full restore keep the fallback path identical to the behaviour before E6g.
- The separate RNG stream for the hint in the property test keeps the 500 historic plans byte-identical. That makes this
  a regression test of the old behaviour, not just a new random sample.
- The notice is emitted after placement with the width actually used.
