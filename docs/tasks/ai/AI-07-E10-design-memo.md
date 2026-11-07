# AI-07 E10 design memo: slot priority and essentials in the layout solver

Read-only research at 15f8b458 (2026-10-31). Input for `AI-07-E10-spec.md`; owner decisions pending (section 6).

## 0. Findings that shape the plan

1. Brief `mustHave` ≠ eval `essentials`. Brief cache (1412 briefs) matched to `e9c0-*`: core 970/1185 essentials are
   `mustHave` (82%), hard suite only 285/625 (46%; others p2 54, p3 206, p4 80). Most common non-mustHave essentials: hali,
   sehpa, komodin, perde, lambader, avize-sarkit, kitaplik.
2. c34 is not fixed by brief priority: `gardirop` is p3-4 `mustHave:false`, `sandalye`/`yemek-masasi` p4-5 `mustHave`. A
   priority-aware solver protects the chairs. Fixing it needs a brief prompt lever ("every item the user names is mustHave").
3. Priority alone will not move CRAMPED: it changes which items survive, not how crowded the room is. CRAMPED moves only if
   low-priority FLOOR items yield in tight rooms (E10d).

Brief priority distribution (object slots): p1 18, p2 787, p3 1958, p4 2770, p5 2351; p5 is always `mustHave`; ~49% `mustHave`.

## 1. Contract (E10a)

- `LayoutRequest` (`packages/scene-engine/src/layout/types.ts:6-12`): optional `priority` (0-5) and `essential`; strict
  `RequestSchema` (`solve.ts:70-77`). No request carries them → exactly E9. Partially present → missing counts essential p5.
- API `translate` (`pipeline.ts:933`, `:941`): `priority = inst.priority`, `essential = inst.keep` (mustHave, pinned slot or
  product); moved items → essential p5 (today `priority:0, keep:true`, `:712`). Eval essentials only for measurement.
- Capture: `LAYOUT_CAPTURE_VERSION` 2 (`layout-capture.ts:16`), `loadCorpus` accepts 1|2 (`:218`, `:235`), `version` in `SAME`
  (`:196`), manifest `importance: 'captured' | 'none'`.
- Gate: e9c0 corpus byte-identical with and without the fields.

## 2. Solver use

**E10b, priority-aware no-loss retry** (essential-loss lever):
- `keepNoLossRetry` (`solve.ts:382-398`) and `keepReseatFallback` (`:345-356`): replace `keepsRoots` (`:478-506`) by
  `keepsEssentials` (every essential the first result places, any anchor); replace `gain >= 2*dropped` by a lexicographic
  compare of placed counts [essential, p5, p4, p3, p2, p1, total]. Side-on cap and `pinnedDrift` veto stay. Without
  importance, today's rules.
- Displacement retry: an essential unplaced with `NO_FIT`/`WALKWAY_BLOCKED` (`RELAX_REASONS`, `:417`) is promoted and placed
  non-essential FLOOR items are deferred (new `defer` set beside `promote`, comparator `:1194-1202`); anchors defer their
  group (`groupOf`, `:1186-1192`); deferred soft members leave the anchor transaction (`softMembers`, `:1547-1556`). Shares
  `LAYOUT_LIMITS`; `search.displaceRetry: kept|rejected|skipped`.
- Reseat fallback trigger (`hasRoomlessStandalone`, `:366-376`) → "an essential unplaced for want of room".
- Placement order unchanged; two bands (essential roots first) only as E10c if E10b is not enough.

**E10d, optional items yield in tight rooms** (CRAMPED lever, owner decision):
- Non-essential, non-rug FLOOR items with priority ≤ T (T ∈ {2,3}, data argues 2); SURFACE/WALL/CEILING never yield.
- Post-pass on the winner in the `densityDrops` order (`apps/api/src/ai/propose/density.ts:52-101`): remove an item if that
  lifts `walkwayWidthM` from below 0.8 m to ≥ 0.8 m or clears a use-zone intrusion into an essential's zone; only items without
  placed dependents (or with optional dependents going too); revalidate; budget-bounded.
- Reported as `ROOM_FULL` (add to solver `UnplacedReason`, `types.ts:25-39`; already in `UNPLACED_CODES` and i18n; not
  `REPAIRABLE`, `pipeline.ts:117`). Density cap stays as the pre-A5 tail guard.

## 3. Eval and gates

- First ($0): cross-tab judge CRAMPED tags on `e9c0-hs` (both rounds) vs `walkwayWidthM < 0.8`, `useZoneIntrusions`,
  `densityRatio`, density estimate (`density-calibrate.ts --judge`); register the best proxy before the judge round.
- Replay metrics: `essentialPlacedShare`, `evalEssentialCoverage` (`lostCategories`, `layout-replay.ts:141`),
  `roomFullSolver`, CRAMPED proxy rate.
- Gates: deterministic, validator ok, openings reachable; E10a byte-identical; E10b eval-essential losses ≤ 0 net and
  `essentialPlacedShare` up; E10d CRAMPED proxy (hard) −30% relative, solver `ROOM_FULL` ≤ 3% of core cells, eval essentials
  lost to yields ≤ 1 per 100 inputs; S2 elsewhere; p95 time ≤ 1.5×.
- Judge (6.4 protocol): E8 vs E10 and E9-final vs E10 on `e9c0-hs`; pass placement +0.30 vs E8 and CRAMPED ≤ 8; veto
  MISSING_ESSENTIAL > +3 or overall −0.3. `ROOM_FULL` counts as missed (decision 3).

## 4. Replay and spend

- $0 evidence without recapture: `density-sim.ts` `BriefIndex.metaOf` (`:50-100`) rebuilds priority/mustHave per slot (415
  exact, 82 ambiguous resolved conservatively, 0 unmatched on e9c0). New `layout-replay.ts --importance` fills the fields.
- Paid recapture (6.3): four splits with brief reuse ≈ $0.71-0.85.
- Optional brief lever (`stages/brief.ts:123`): invalidates the brief cache; ≈ $1.2 total with the recapture; needs a fresh
  baseline.

## 5. c04 relations `RETRIES_EXHAUSTED`

- `e9b-hs` c04|2, `e9d-hs` c04|2, `e9e-hs` c04|3: both relations calls `invalid_output`. c04 sends one A5 item (a CEILING
  plafonyer; 7 bathroom categories `NO_MATCH`), usability floor `ceil(1*0.5)=1` (`relations.ts:189-191`).
- Likely: prompt "ceiling fixtures use above" (`relations.ts:207`, `common.ts:37`) → `above` a missing alias or itself → the
  tolerant parser strips it → bare item counts unusable → throw. Issue strings are not stored in `cells.jsonl`.
- Fix direction: (1) record value-free issues in `stageCosts` + unit test `{item:'a1', above:'a2'}`; (2) a stripped-only item
  becomes a code default when ≤ 2 items are sent; (3) A5 sets of only ceiling/wall lights are placed by code (room or zone
  centre, like E6c spots, `code-placed.ts:10`) and skip the call; (4) prompt: nothing to hang over → `centeredOn` a zone or bare.
- c32|3 (14 items, ~3000 output tokens) is different; needs the logged issues first.

## 6. Owner decisions needed

1. E10d: may non-essential low-priority floor items be left out (`ROOM_FULL`) in tight rooms to fix CRAMPED?
2. Brief lever: every item the user names becomes mustHave (paid ≈ $1.2, new baseline)?
3. E10b: may a non-essential item whose position Haiku fixed (`pinPointRelations`) be dropped to place one more essential?

Owner answers (2026-10-31): 1 yes (E10d optional floor items yield as `ROOM_FULL`), 2 yes (brief lever: named items are
mustHave; paid ≈ $1.2 from the $50 test allowance, fresh baseline), 3 yes (a non-essential point-relation item may be
dropped to place one more essential; shown with its reason).
