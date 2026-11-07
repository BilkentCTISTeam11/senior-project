# AI-19 validation (square, architect-like layouts)

Date 2026-11-03. Branch `feature/ai-assistant`. Spec `AI-19-square-layout-spec.md` (rev 2 overrides rev 1; rev 3 adds G/H/I; G/H
design note written before coding, H amended twice). Baseline: AI-18 HEAD `73050cdc`, scene-engine dist sha256 `83366d6480cc7c33`.

## Commits (in order)

| commit | part |
|---|---|
| `907a3ef4` | F: env-gated dev/phone layout capture (`AI_CAPTURE_LAYOUT_DIR`) |
| `6a04c15b` | E: neutral `NO_MATCH`, `HOST_MISSING` text, category display names in the review |
| `7ce967e7` | A: `preferredFacingAngle` (seats/ring armchairs square to the table) + reseat-fallback drift exemption |
| `aa6d6c38` | C: axis snap within `AXIS_SNAP_RAD` (15°) |
| `72584f74` | B engine: bar stools join dining/desk only through a model edge (`BAR_STOOLS` in kinds.ts) |
| `b0f943c9` | B API: `HOST_MISSING` pre-solve drop (`stoolsWithoutHost`) |
| `2d2950a3` | D: living/dining zone rule in the relations prompt; AI-19 metrics in `seat-facing-metrics.ts` |
| `47b3533d` | spec rev 1-3 + G/H design note (before G/H code) |
| `18265fca` | G: `flank` pair for a secondary seat facing the same TV |
| `269512d2` | H: a FLOOR TV ranks curtain strips (moves along its wall) |
| `7e31ccdb` / `7f136a76` | H: `tvWallYields` (TV yields its wall) and its revert (worse layout, see below) |
| `850d8686` | H: TV stands out of the curtain strip (`curtainStandoff`) |
| `47e2109b` / `46529510` | coffee table `centeredOn` its own sofa takes the group default, and its revert (broke ai14/c16 guarantees) |
| `b4743e80` | D: second relations-prefix hash pin |
| `01a7c078` | review 1, 3: whitespace capture dir is off; hostless stools leave before the density check |
| `bbdab27a` | review 2, 4-10, 12-13 (drop veto kept for re-seated seats, strips only for placed curtains, FLOOR-anchor check, stand-off only on a named wall, flank post-pass order / fallback / envelope, no flanking second sofa, stricter metrics, tests) |

Scene-engine dist rebuilt (untracked build output), `index.cjs` sha256 `4d76161d7a97944b`.

## Review

Independent Code Reviewer sub-agent over `73050cdc..b4743e80` and the G/H design: no blockers; G design sound with changes, H
stand-off "acceptable and closer to the owner's words than the reverted `tvWallYields`". Fixed with tests: 1 (whitespace dir), 2
(re-seated seats may not be dropped by the reseat fallback; only their relative drift is exempt; c34|3 still keeps its wardrobe), 3
(stools before density), 4 (square measured against `preferredFacingAngle`), 5 (strip only for a placed curtain), 6 (FLOOR anchor),
7 (flank post-pass order), 8 (flank fallback to the TV front point), 9 (flank envelope), 10 (comment; a second sofa is never
flanked), 12 (TV-wall metric uses the wall the TV's back is to, on its segment; secondary-seat caveat), 13 (G flank-point and front
slot assertions, cycle guard, second sofa, stand-off free pass TV-only via `candidateScore`, strip-less curtain). Also from the design
review: stand-off poses only on a named wall. Not changed (noted): flank point not pulled forward by the rotated half-depth when the
seat turns to the TV (open issue 4); capture's synchronous deep copy, `.tmp` leftovers and symlinked dirs (dev aid, acceptable); a
wall-mounted `televizyon` case has no dedicated test (the anchor check is a one-liner).

## Tests (final HEAD)

- scene-engine `vitest run --testTimeout=300000`: **53 files / 936 passed**; `tsc --noEmit` clean. (One earlier full run under heavy
  machine load showed 6 timeouts in corpus tests; the same 6 files re-ran green, 126/126.)
- api `vitest run`: **115 files / 1744 passed**; `tsc --noEmit` clean.
- web `vitest run`: **107 files / 1272 passed, 1 skipped**; `typecheck` (`tsc -b --noEmit` + e2e) clean.

## $0 replay gate (rev 2 item 12 attribution)

`layout-replay.ts e10e-ta e10e-tb e10e-v e10e-hs --gate` after every engine step, plus a step diff against the previous step's dist
(`stepdiff.ts`: scenes changed, items moved > 0.5 m, rotation-only changes > 0.5°):

| step | gate | byte-identical vs capture | moved > 0.5 m vs capture | essentials lost | inputs dropping an item | scenes changed vs previous step | moved > 0.5 m / rotation-only vs previous | placed |
|---|---|---|---|---|---|---|---|---|
| AI-18 (base) | pass | 465/486 | 11 | 0 | 0 | - | - | 3010 |
| A (`7ce967e7`) | pass | 294/486 | 113 | 0 | 0 | 168 | 102 / 164 (chairs: 91 moved, 141 rotated) | 3011 |
| C (`aa6d6c38`) | pass * | 266/486 | 117 | 0 | 0 | 34 | 7 / 34 (mostly coffee tables) | 3011 |
| B engine (`72584f74`) | pass | 266/486 | 117 | 0 | 0 | 0 | 0 / 0 | 3011 |
| G (`18265fca`) | pass | 266/486 | 117 | 0 | 0 | 0 | 0 / 0 | 3011 |
| H strips (`269512d2`) | pass | 266/486 | 117 | 0 | 0 | 0 | 0 / 0 | 3011 |
| H stand-off (`850d8686`) | pass | 266/486 | 117 | 0 | 0 | 0 | 0 / 0 | 3011 |
| coffee rule (`47e2109b`, reverted) | pass | 261/486 | 129 | 0 | 0 | 14 | 16 / 8 | 3011 |
| **final** (`46529510`, review fixes, coffee rule reverted) | **pass** | **266/486** | **117** | **0** | **0** | 0 vs H stand-off | 0 / 0 | **3011** |

Deterministic 486/486 at every step. * The C gate run itself exited 2 only on the "dist older than src/layout" check (B/G/H source
edits started while it ran); its substantive checks passed, and the B-engine gate (identical scenes to C, 0 results differ) passed.
A first A build lost the essential wardrobe of c34|3 (`f8647bf4b7eb`): square re-seated chairs drifted less from their `beside`
points than the fallback's chair row, so `pinnedDrift` vetoed the wardrobe-saving reseat fallback; fixed in the same commit
(re-seated seats exempt from that veto) with a fixture test. e9c0 (informative, vs its old captured baseline): deterministic 497/497,
placed 2992 -> 3018 (baseline -> candidate) at every step; the "9 inputs dropping" are against the e9c0 capture, the same for the
AI-18 dist (metrics arm: fewer placed 0, essentials lost 0 vs AI-18).

## Metrics (seat-facing + AI-19, AI-18 dist -> final dist; final metric definitions after review 4/12)

| corpus | chairs square (≤ 5° to the nearest table edge's normal) | ring armchairs off-axis | non-axis FLOOR items | coffee behind sofa | stools w/o host ** | view corridor blocked | secondary between / front slot | in band | angle p90 | > 90° | diagonal main | secAway | placed |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| e10e before | 368/594 | 26/42 | 158 | 6 | 3 | 4 | 7 / 0 | 59/62 | 9.1 | 0 | 2 | 0 | 3010 |
| **e10e after** | **555/593** | **21/42** | **12** | 6 | 3 | 4 | 7 / 0 | 59/62 | 10.1 | 0 | **1** | 0 | **3011** |
| e9c0 before | 390/652 | 16/42 | 162 | 0 | 0 | 1 | 5 / 0 | 57/60 | 4.5 | 0 | 1 | 0 | 3018 |
| **e9c0 after** | **606/652** | **14/42** | **8** | 0 | 0 | 1 | 5 / 0 | 57/60 | 4.5 | 0 | 1 | 0 | 3018 |

Fewer placed 0, essentials lost 0 on both corpora. Per step (looser first metric: within 5° of any table quarter turn and facing
it): e10e chairs 434 -> 573 (A) -> 575 (C); non-axis 158 -> 27 (A) -> 12 (C); ring armchairs off-axis (quarter turn) 8 -> 7 (A) -> 2
(C). p90 9.1 -> 10.1 is C's snap (≤ 15°, below the 30° band). ** Placed bar stools the API host rule would drop: the captured inputs
predate `HOST_MISSING` (a pre-solve drop a replay cannot apply); live runs show 0. Chair denominator 594 -> 593: a free `tabure` no
longer joins a dining group by kind. Remaining non-square chairs are mostly desk guest chairs (`misafir-sandalyesi`) and model-`beside`
chairs; "ring armchairs off-axis" (strict) counts every seating-group armchair against the coffee table's nearest edge, including
armchairs the model put `beside` the sofa (parallel to it, so off that normal by design). The TV-wall curtain metric (strict) finds no
curtained window behind a TV in e10e/e9c0; it is shown on the live and h4 captures below. Corridor blocked is a metric only (rev 2
item 9).

## $0 re-solves of the h4 captures and c15 (AI-18 dist -> final)

| capture | before | after |
|---|---|---|
| `ai18-h4` (live AI-18) | 17/18 placed, sofa 0.92 m from TV, berjer in the sofa's front slot, west curtain NO_FIT, 4 chairs at 43° | **18/18**, sofa **1.63 m / 2°**, berjer flanking (beside the sofa's end, turned to the TV, 0° off it), **both curtains** (TV stands 0.26 m off the west wall under the window), 6/6 chairs square |
| `ai19-h4a` (live, below) under the AI-18 dist | 15/16: west curtain lost, 4 chairs off square | 16/16, curtains 2/2, chairs 6/6 |
| `ai17-h4` | sofa 27° / 1.27 m (dining zone in the TV line), 4 chairs 45° | sofa unchanged 27° / 1.27 m (model zones; D is prompt-only), 6/6 chairs square |
| `ai15-h4` | in band, coffee behind sofa 1 | unchanged (open issue 2) |
| `ai15-h4b` | berjer 110° off TV (secAway 1), stool 43° | berjer unchanged (issue I stays open, see below); stool square |
| `ai16-h4` | in band 0° | unchanged |
| `ai17-big-c15` | diagonal sofa (40° off grid), berjer in front slot, coffee behind 1, chairs 5/8 | sofa square to the room, front slot 0, coffee behind 0, chairs 8/8; one pouf counted "between" |

Phone receipt reconstruction (`phone3/diag/resolve.ts`, hypothesised relations, not a reproduction): all six dining chairs square
(before: 47°/90° mixes), stools still placed (the reconstruction bypasses the API drop), sofa 56° towards the TV (the reconstruction
runs no A/EXT re-target). Only a captured phone run can confirm.

## Live runs (Haiku `claude-haiku-5-5`, `keyif_ai_eval`, `eval-shard.sh`, key only through `test/live/guard.ts`)

`AI_EVAL_CAPTURE_LAYOUT=1`, `AI_EVAL_REUSE_BRIEF=1` (h4 used the cached h4 brief, so both h4 runs differ only in relations: the
prompt-on arm of D; c27/c19 had no cached brief), cap $0.03 per single-cell run (the harness reserve). The prompt-off arm is the
existing ai15/16/17/18-h4 captures (rev 2 item 9).

| run | brief | spend | calls | placed | sofa-TV | berjer | chairs | stools | curtains | unplaced |
|---|---|---|---|---|---|---|---|---|---|---|
| `ai19-h4a` | h4 | $0.003460 | 3 | 16/16 | 2.15 m, 0° | model `beside` sofa, parallel, 30° to TV | 6/6 square | 2 `HOST_MISSING` | 2/2 (TV stands out of the west curtain strip) | 7 NO_MATCH (empty kitchen/led categories) |
| `ai19-h4b` | h4 | $0.003189 | 3 | 16/16 | 1.79 m, 1° | model `beside` sofa, parallel, 34° to TV | 6/6 square | 2 `HOST_MISSING` | 2/2 | 7 NO_MATCH |
| `ai19-dining` | c27 | $0.003701 | 4 | 13/13 | - | - | 8/8 square | 0 | - | none |
| `ai19-bedroom` | c19 | $0.002709 | 4 | 8/8 | - | - | - | 0 | 1/1 | 1 BED_HAS_HEADBOARD |

**Total actual spend $0.013059** (cap per run $0.03; ≤ $0.05 budget). Both h4 runs put living and dining in non-overlapping zones
(`z-sw` vs `z-top` / `z-ne`); dining group never between sofa and TV (corridor blocked 0). Notes 3 each (COLOR_LIGHT, LAYOUT, IDEA).
`ai19-h4b` shipped with its coffee table behind the sofa (model `centeredOn` the sofa). `47e2109b` put it in front (z 4.17, between
sofa and TV) but broke three earlier guarantees and was reverted: open issue 2. The live runs used the dist of `850d8686`; the final
dist re-solves all four captures byte-equal in the reported numbers (sofa/TV, berjer, chairs, curtains, placed).

## Observability (F): how to enable on the phone API (not done here)

Off by default. On the dev/phone API only (never production; `validateEnv` refuses it there, as a relative path and inside any git
checkout): set `AI_CAPTURE_LAYOUT_DIR=/absolute/dir/outside/the/repo` (e.g. under the scratchpad or `~/ai-captures`) in the
environment of the phone API process and restart it. Each proposal writes `layout-<timestamp>-<sha256(operationId)[:16]>.json`
(`kind`, `version`, `capturedAt`, `operation`, `solveMs`, `input`: the kept solve's `LayoutInput`, strict-schema relations, no brief or
names); the newest 50 are kept. Re-solve one at $0 with `deserialiseLayoutInput(record.input)` and `solveLayout` (or `cell.ts` style
scripts). Match a receipt by hashing its operation id.

## Open issues

1. **Phone confirmation.** The phone3 diagnosis is a hypothesis; restart the phone API with `AI_CAPTURE_LAYOUT_DIR` (above) and
   rerun the owner's step 22 to confirm A/B/C/G/H on the real input.
2. **Coffee table behind its sofa** when the model puts it `centeredOn` the sofa (live `ai19-h4b`, e10e c121aac5/d3358e03/d95a404b,
   `ai15-h4`). The group-default fix moved the coffee table correctly but changed the ai14 live-h4 TV axis (1.42 m off) and the c16
   walkway (0.7 m); a narrower fix (e.g. a relation-point preference in front of the sofa without the group default) is needed.
3. **ai17-h4 stays 27° / 1.27 m**: its zones put the dining table in the TV line; D is prompt-only (both live h4 runs separated the
   zones), so old captures keep it. Corridor-blocked metric: 4 e10e pairs.
4. **Flank pose geometry**: the flank point assumes the seat parallel to the main seat; when it turns to the TV (≈ 35°+) its back
   corner can pass the sofa's back line (reviewer). Not seen failing on the corpora (G changed no corpus scene: no input there has two
   free seats facing one TV), but worth pulling the point forward by the rotated half-depth.
5. **I (berjer with no `facing`, ai15-h4b)**: the berjer is `beside` another item with no `facing` and no coffee table in reach, so
   neither F1, F3 nor G applies; it stays 110° off the TV (secAway 1). Needs a "secondary seat in a seating zone faces the TV or the
   coffee table" default.
6. **Stools in h4**: correctly dropped as `HOST_MISSING` because the kitchen categories (tezgah/mutfak-dolabi) are empty in the
   catalogue (NO_MATCH `CATEGORY_EMPTY_STATIC`); the owner may want an island/counter category seeded.
7. **Strict "ring armchairs off-axis" 21/42** mostly counts model-`beside` armchairs parallel to the sofa; a narrower metric (ring
   members only) would separate real misses.
