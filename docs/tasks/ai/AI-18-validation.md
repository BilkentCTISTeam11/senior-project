# AI-18 validation (seats face their TV; armchairs never turn their back to the coffee table)

Date 2026-11-03. Branch `feature/ai-assistant`. Spec `AI-18-seat-facing-spec.md` (rev 2 + implementation notes). Commits:
`549c76dc` brief tokens, `88a8b58f` F1 + `VIEWING_ANGLE_RAD`, `80e50f68` F3, `e797a6d7` `floatingSeatRetarget`, `5fb0e85e` EXT
wiring (`retargetSeats`), `195fb43f` `seat-facing-metrics.ts`, `4b344736` review fixes. Scene-engine dist rebuilt,
`index.cjs` sha256 `83366d6480cc7c33`.

## Review

Independent Code Reviewer sub-agent over `9ea8f1a9..195fb43f`: nothing blocking. Fixed in `4b344736` (with tests): M1 F1 + F3
could stack to `EXPLICIT_VIOLATION_WEIGHT` on one armchair (now counted once); M2 tests 4 and 1b did not discriminate (test 4
reworked, fails before AI-18 at 122°; 1b named a regression guard); S1 F3 candidate angle gated like the score (`f3Target`);
S2 envelope comment; S3 `retargetSeats` tests (A pair re-checked on the floated solve, time floor per extra solve, cohesion
judged with the kept relations); S4 `floatingSeatRetarget` tests (locked / foreign-zone members, `centeredOn`-only seat, TV not
placed; redundant named-wall checks removed); S5 `notAwayFrom` limits documented (inert before the coffee table is placed; not set
for a member outside its anchor's zone); S6 metrics pair scene TVs too and state their caveats. Not changed (noted): a seat facing a
wall-mounted `televizyon` gets the 90° rule (not `focal` off the floor); EXT may keep a solve that places an extra essential with
fewer items in total (same rule as A, `keepLayoutSolve`).

## Tests (final, HEAD `4b344736`)

- scene-engine `vitest run --testTimeout=90000`: **52 files / 916 passed**; `tsc` clean.
- api `vitest run`: **113 files / 1728 passed**; `tsc --noEmit` clean.
- web `vitest run`: **107 files / 1271 passed, 1 skipped**; `typecheck` (`tsc -b --noEmit` + e2e) clean (no web change).

## $0 replay gate

`layout-replay.ts e10e-ta e10e-tb e10e-v e10e-hs --gate`: **exit 0**; byte-identical **465/486** (AI-17: 474), deterministic
486/486, moved > 0.5 m **11** (AI-17: 1), inputs dropping an item 0, essentials lost 0, placed 3008 -> 3010. Of the 21
non-identical results vs the pre-AI-18 solver, 5 change the scene (c01, c09, c15, c18, c32 hard cells: seats now face their target)
and 4 only the search counters; the rest were non-identical before AI-18.

## Seat-facing metrics (`seat-facing-metrics.ts`, arm A = pre-AI-18 source + A, arm B = AI-18 dist + A + EXT)

| corpus / arm | pairs | in band | angle p50/p90 | > 90° | diagonal main | secondary away | placed | fewer placed | essentials lost | A kept/rej | EXT kept/rej |
|---|---|---|---|---|---|---|---|---|---|---|---|
| e10e before | 62 | 51 | 0.0/10.2 | 1 | 0 | 2 | 3010 | - | - | 22/5 | - |
| **e10e AI-18** | 62 | **59** | 0.0/9.1 | **0** | 2 | **0** | 3010 | 0 | 0 | **27/0** | 2/0 |
| e9c0 before | 60 | 52 | 0.0/10.2 | 2 | 0 | 2 | 3018 | - | - | 20/7 | - |
| **e9c0 AI-18** | 60 | **57** | 0.0/4.5 | **0** | 1 | **0** | 3018 | 0 | 0 | 24/3 | 1/0 |

The A/EXT counts are on captured (already kept) inputs, not live decision rates. Diagonal main seats (open issue 2): e10e c17
(11°, gap 2.43 m) and c15 (11°, 3.11 m); e9c0 hs `92229dc2` (42°, 2.00 m).

$0 re-solves of earlier live captures (main seat off-axis / secondary seats away, before -> AI-18): `ai17-h4` sofa **135° -> 27°**
(edge gap 1.14 -> 1.27 m; EXT tried, rejected: dining table in the line), 0 -> 0; `ai15-h4` 0° -> 0°, **1 -> 0**; `ai15-h4b` 0° ->
0°, 1 -> 1 (berjer 110° off the TV, no coffee table near: F3 does not apply); `ai16-h4` unchanged (0°, 1.85 m); `ai17-big-c15`
0° -> 0° (diagonal −130° stays), **3 -> 0**; `ai17-ab-unchunked` **106° -> 0°** (2.32 m, diagonal −132°), **2 -> 0**; `ai16-hs`
**110° -> 0°** via EXT; `ai15-hs` in band 1/2 -> 2/2. Placed and essentials unchanged in all.

## Live h4 run (`ai18-h4`)

Haiku `claude-haiku-5-5`, `keyif_ai_eval`, `eval-shard.sh ai18-h4 h4 hard 1 0.03` (cap 0.03 = the harness's per-cell reserve), key
only through `test/live/guard.ts`, `AI_EVAL_REUSE_BRIEF=0`, `AI_EVAL_CAPTURE_LAYOUT=1`.

| | AI-17 (`ai17-h4`) | AI-18 (`ai18-h4`) |
|---|---|---|
| spend | $0.008320 | **$0.005799** |
| calls | 5 (brief truncated at 3072 + retry) | **4** (one brief call, 2,568 output tokens at 4096, no retry) |
| server time | 65.6 s | 31.9 s |
| placed | 18/18 | 17/18 (west curtain NO_FIT, ITEM_OVERLAP with the TV under its window) |
| unplaced NO_MATCH | 7 | 7 (same kitchen fixtures + led-serit, empty static categories) |
| notes | 3 (COLOR_LIGHT, LAYOUT, IDEA) | 3 (same kinds) |

The model planned a different living area this time: sofa `{facing: TV, zone: z-left}`, berjer `{facing: TV, zone: z-left}`, TV
`against`/`centeredOn` the short west wall 3, coffee table `centeredOn` the sofa. Result (capture re-solves byte-equal):

- sofa (1.84, 3.38) rot −87°: **0° off the TV**, edge gap **0.92 m** (below the 1.5 m band);
- berjer (2.87, 3.47) behind the sofa, 0° off the TV at 2.00 m: it took the sofa's `front` point (open issue 2, cause 8);
- coffee table between sofa and TV; groupCohesion 10/13 predicates; EXT tried and rejected (the floated solve did not improve it).
- No seat turned away; no armchair with its back to the coffee table.

So the AI-18 goal (no seat turned away) holds live; the viewing distance does not, because two seats facing one TV compete for one
`front` point. Diag of the capture: `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-catalog-v2/c64d75fc-c2ba-43ae-a70f-78a4fe4fef33/scratchpad/ai18impl/diag-ai18-h4.log`;
render: `apps/api/test/live/eval/out/ai18-h4/renders/`.

## Open issues (AI-19)

1. Secondary seats facing the same TV take the main seat's `front` point (live ai18-h4: sofa 0.92 m from the TV, berjer behind
   it; c15 diagonal sofa). Needs a slot for secondary seats (ring/side of the main seat).
2. Owner room `ai17-h4` capture stays 27° / 1.27 m (dining zone in the TV line): wider "TV follows a zone-only seat" search vs a
   living/dining zone-separation rule.
3. West curtain lost to the TV under the window (ai18-h4).
4. `ai15-h4b` berjer 110° off the TV with no coffee table near (F3 does not apply).
