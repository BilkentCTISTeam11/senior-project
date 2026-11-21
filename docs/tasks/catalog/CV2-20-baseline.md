# CV2-20 P0: pixel baseline of the default ceiling spots (before any optics change)

Status: MEASURED 2026-11-10 on branch `feat/cv2-20-spot-optics` (base spec rev 4, `bcb71b10`). Measurement only: no production code was changed. Spec: `CV2-20-spot-optics.md` 14.4 and 14.15.2. Raw numbers (every reading, the resolved lights, the scene lights and materials): `CV2-20-baseline-data/<project>-<room>.json`. Every later slice (P1 to P9) reports against this file.

## 1. How to rerun

```
CV220_ENV_FILE=/path/to/.env node apps/api/test/run-cv220-baseline.cjs [desktop] [iphone-webkit]
node docs/tasks/catalog/CV2-20-scripts/baseline-table.mjs      # prints the tables below from the JSON
```

- The runner (pattern of `run-default-spots.cjs`) creates a scratch database `keyif_cv216_scratch_<8 hex>` on the local Postgres (migrate deploy, production bootstrap, `e2e/fixtures/default-spot.sql`), starts the built API on 3101 (Redis DB 6) and the Vite web server on 5274, runs `apps/web/e2e/cv220-baseline.spec.ts` with `apps/web/playwright.cv220.config.ts` (projects `desktop` = Desktop Chrome 1280 x 800, `iphone-webkit` = WebKit with the iPhone 15 profile), then stops both servers, drops the database and removes its Redis keys. Ports busy means it stops and does not kill anything. Needs: `pnpm install`, the workspace packages built (`scene-schema`, `scene-engine`, `catalog-manifest`, `jobs`, `api-client`), `prisma generate` and `pnpm --filter @keyif/api build`. A full run takes about 7 minutes. `CV220_HOLD=1` only brings the stack up (development aid).
- Deviation from the task text: the database is a scratch one, NOT `keyif_catalog_e2e`. `default-spot.sql` refuses any other name, `keyif_catalog_e2e` has no default spot product and is 35 migrations behind this branch, and the repo's own default-spots runner uses the same scratch pattern. Nothing outside the scratch database, ports 3101/5274 and Redis DB 6 was touched.
- The spec asserts nothing about brightness (it records). Re-measuring after a slice: rerun, then compare the JSON (the floor camera, point positions and wall points are recorded in it and recomputed by the same algorithm).

## 2. What is measured

- Rooms (each created the way the product creates them, default spots placed by `applyNewRoomDefaults`, nothing else in the room, real finishes: floor `floor/oak-light` (parquet texture), walls `wall/paint-white`, ceiling `#f2eee7`):
  - `template`: the first room template (an L shaped 4.2 x 4.5 m room with a 1.4 x 1.3 m notch, ceiling 2.8 m, a door and a window, 6 walls);
  - `over-budget`: a 6 x 5 m rectangle, ceiling 2.7 m, no openings (sealed), more default spots than the 6 light slots.
- Modes: night (`MOON`, intensity 0.1, 6500 K = `NIGHT_PRESET`) and day (`SUN`, intensity 1 = `DAY_PRESET`, default azimuth and elevation); lamps on in both.
- Pixels: Playwright's own canvas screenshot decoded through an image and a 2D canvas (the reader of `lighting.spec.ts:163-192`), mean of a 5 x 5 patch (scaled up on the 3x phone), the editor's overlay UI hidden first. World points are projected with the live camera.
  - 9 floor points on a 3 x 3 grid at 1/6, 1/2, 5/6 of the floor's bounding box (a point outside the polygon or under 0.25 m from a wall is pulled toward the centre: only `F-SW` of the template); plus `F-underSpot` (floor straight below the default spot item nearest the room centre) and `F-underLight` (below the lit light nearest the centre; a merged light stands at its members' centroid, not under an item). Floor camera: an orbit camera outside over the near wall, moved sideways only when a spot body or a room-side wall face would sit between the camera and a reading (recorded in the JSON, `conflicts: 0`).
  - Walls: every wall at the middle of its longest opening-free stretch, 3 cm inside, at 0.6, 1.2 and 2.0 m, camera inside the room at 1.6 m on the line along the wall's normal. "Near" and "far" are data: the table gives the distance from the wall point to the nearest lit light and to the nearest spot item.
  - One ceiling point: the 0.25 m grid point at least 0.5 m from a wall that is farthest from every spot item (walkthrough camera, looking up).
  - Neutral reference (extra, not a baseline of anything shipped): the same floor with every default spot set to 6500 K at night.
- `Lp` is the spec's luma proxy: the sRGB encoding of the linear luminance of the displayed pixel (`CV2-20-scripts/default-spot.mjs`, `grey`). `R/B` is the mean red over the mean blue of the patch. Repeat runs agree within about 1 level per channel; desktop and iPhone WebKit agree within 7 levels on any channel (mostly 2 or less).
- The default-spot colour factor is pinned in the probe: `DEFAULT_SPOT_COLOR_TEMP = 3000` (imported from the scene engine), light colour `kelvinToHex(3000) = #ffb16e`, no luminance factor yet (the resolved lights carry `color #ffb16e`).

## 3. Summary (desktop Chromium; iPhone WebKit in section 5 agrees)

|                                                 | template (11 spots)                                                  | over-budget 6 x 5 (20 spots)                                      |
| ----------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------- |
| lit / merged / glow-only ids (6 light slots)    | all 11 lit, 10 of them inside 5 merged lights, 1 single, glow-only 0 | all 20 lit inside 6 merged lights (4, 4, 4, 4, 2, 2), glow-only 0 |
| night floor grid Lp min / avg, min/avg          | 134 / 146, 0.916                                                     | 126 / 138, 0.910                                                  |
| day floor grid Lp min / avg, min/avg            | 141 / 164, 0.861 (sun patch `F-SC` Lp 203)                           | 131 / 142, 0.924                                                  |
| R/B floor under the default spot, night / day   | 3.63 / 2.87                                                          | 2.92 / 2.84                                                       |
| R/B neutral 6500 K reference, same point, night | 1.40                                                                 | 1.29                                                              |
| R/B of the white wall W0 at 1.2 m, night / day  | 2.1 / 2.1                                                            | 2.2 / 2.0                                                         |
| wall W0 at 0.6 / 1.2 / 2.0 m, night, Lp         | 128 / 161 / 67                                                       | 132 / 155 / 20                                                    |
| ceiling point, night / day Lp                   | 32 / 114 (window fill)                                               | 19 / 41                                                           |

## 4. Surprises against the spec's computed numbers

1. Default spot counts: the template places 11 and the 6 x 5 m room 20 (spec 14.15.2 estimated 15 from the lux count; a 4 x 5 m room places 12, `default-spots.spec.ts`). The spec's worked examples assume 6 spots in 20 m2 (`default-spot.mjs`, P3b numbers): the real rooms carry about twice that, so the P3b flux (b = min(0.25, 0.06 SumPhi / A)) will sit on the 0.25 cap in both probe rooms, not 0.218.
2. Glow-only is empty. 14.15.2 expected lit, merged and glow-only ids. With 6 slots and `SPOT_MERGE_RADIUS_XZ = 1.5` every one of the 11 and 20 spots is absorbed by a merge: 20 spots become 6 lights (I = 10.8 cd for a group of 4, 7.64 cd for a pair, cone 60 deg = 50 + 10 widen; a single spot stays 5.4 cd, 50 deg), so the walls and floor are lit by 7.6 to 10.8 cd lights, not the 5.4 cd of the spec's single-spot numbers. No spot is dropped to a glow-only body in either room, on either tier. P6b's premise ("the 4 outermost are merged or cut") is true only as "merged"; any slot-order test needs a room with more spots than this one (or a smaller merge radius).
3. Touch (iPhone WebKit) resolves the SAME 6 lights as desktop; only the shadow budget differs (desktop slots 0 and 1 cast, touch slot 0 only). Pixels agree with desktop (section 2). The touch run therefore confirms the tier-independent count of 14.3.
4. The floor is orange oak, so R/B across the night grid is 2.9 to 4.5 and 2.9 to 3.6 straight under a spot (spec 14.15.2: "today about 2.2", the number that follows from a GREY floor in day). On the neutral white wall (W0 at 1.2 m) the ratio is 2.0 to 2.2 in night and day, which matches the 2.2. A white lamp (6500 K) on this floor gives 1.27 to 1.42 under the spot and 1.32 to 1.56 over the grid. P8's target "R/B of the floor under a default spot <= 1.35" is at or below what a neutral lamp gives on the default floor, so it cannot be met by any warm colour; the acceptance has to be relative (for example the ratio under the spot divided by the neutral-reference ratio, today 3.6 / 1.4 = 2.6 in the template night) or read on the white wall.
5. Sealed room ceiling (over-budget): night 19, day 41 (spec 18 and 39, albedo 0.8, ambient 0.07 / 0.15): the computed ambient-only numbers hold. The template ceiling reads 32 / 114 because its window adds the 57-A rectangular fill light (0.295 night, 2.95 day) on top: the template is not a sealed-room reference.
6. The template day pass is not ambient-only: the sun enters the window (`F-SC` Lp 203, R/B 1.57) and lifts every day number (day grid uniformity 0.86). The 6 x 5 room is sealed, so its day pass (ambient 0.15 + directional 1.6 outside) is the clean one: night grid 138, day 142, i.e. the spots dominate the floor both times.
7. Floor uniformity under the real (merged) lighting is already high: min/avg 0.91 in both rooms at night. P9's acceptance "min/avg not below P0" starts from 0.91 (template 0.916, over-budget 0.910), so P9 must keep the pools overlapping.
8. Walls: at 1.2 m the white wall reads Lp 99 to 161 at night next to a spot item. At 2.0 m the sealed room's wall reads Lp 20 at night and 42 by day, which is the ambient wall alone: the wall point is only 0.4 m from a spot item, but the merged light that lights it stands at its group's centroid 1.28 m away and 0.7 m below the ceiling at the wall point's height, 61 deg off axis, just outside its 60 deg cone. So the merge, not the spot's own cone, leaves the top of the wall dark. The short template walls beside the notch (W3 to W5, 0.4 to 0.7 m from a spot item and inside a cone) reach Lp 191 to 208 at 2.0 m. These are the numbers P2 and P9 (washers) have to raise or keep.
9. Probe pitfalls found and handled (so a later rerun does not repeat them): a canvas screenshot also captures the editor's buttons and the walkthrough hint card (hidden before every reading); a ceiling spot body or a room-side wall face can sit between the orbit camera and a floor point (the floor camera moves sideways until none does).

## 5. Results tables (generated by `CV2-20-scripts/baseline-table.mjs`)

Lp as defined above; each patch is the mean of a 5 x 5 block. Floor positions are (x, z) in metres. Rows named `F-NW` ... `F-SE` are the 3 x 3 grid (N small z, W small x).

#### desktop / over-budget (desktop-over-budget.json)

tier desktop; room 6 x 5 m, ceiling 2.7 m, 4 walls; default spots 20: lit 20 (6 lights, 20 spots in merged lights), glow-only 0.

Resolved lights: slot 0 merge[ds07+ds08+ds02+ds03] I=10.8 cone=60° shadow=true; slot 1 merge[ds12+ds13+ds17+ds18] I=10.8 cone=60° shadow=true; slot 2 merge[ds06+ds05+ds01+ds00] I=10.8 cone=60° shadow=false; slot 3 merge[ds11+ds10+ds16+ds15] I=10.8 cone=60° shadow=false; slot 4 merge[ds09+ds04] I=7.637 cone=60° shadow=false; slot 5 merge[ds14+ds19] I=7.637 cone=60° shadow=false

Finishes (store): floor floor/oak-light, default wall wall/paint-white

Glow-only ids: none

Floor camera: {"pos":[3,9,7.5],"target":[3,0,2.5],"offset":[0,0],"conflicts":0}; grid points pulled inward: none

| floor point  | at (x,z)  | night R,G,B (luma)  | night R/B | day R,G,B (luma)    | day R/B |
| ------------ | --------- | ------------------- | --------- | ------------------- | ------- |
| F-NW         | 1, 0.833  | 185,106,41 (Lp 126) | 4.52      | 189,113,48 (Lp 131) | 3.96    |
| F-NC         | 3, 0.833  | 199,121,49 (Lp 139) | 4.08      | 202,126,55 (Lp 143) | 3.69    |
| F-NE         | 5, 0.833  | 189,110,43 (Lp 129) | 4.4       | 192,115,49 (Lp 134) | 3.94    |
| F-MW         | 1, 2.5    | 197,119,48 (Lp 138) | 4.08      | 198,122,52 (Lp 140) | 3.8     |
| F-MC         | 3, 2.5    | 213,137,60 (Lp 154) | 3.56      | 214,140,64 (Lp 156) | 3.32    |
| F-ME         | 5, 2.5    | 202,124,52 (Lp 143) | 3.93      | 204,129,57 (Lp 146) | 3.6     |
| F-SW         | 1, 4.167  | 192,115,47 (Lp 133) | 4.06      | 193,119,52 (Lp 136) | 3.72    |
| F-SC         | 3, 4.167  | 205,129,56 (Lp 147) | 3.67      | 206,132,61 (Lp 149) | 3.4     |
| F-SE         | 5, 4.167  | 196,119,50 (Lp 137) | 3.95      | 197,123,55 (Lp 141) | 3.58    |
| F-underSpot  | 3, 1.8    | 224,156,77 (Lp 170) | 2.92      | 222,155,78 (Lp 169) | 2.84    |
| F-underLight | 3.65, 1.1 | 215,141,64 (Lp 157) | 3.33      | 216,145,70 (Lp 161) | 3.08    |

night floor grid (9 points): min 126, avg 138.4, min/avg uniformity 0.910

day floor grid (9 points): min 131, avg 141.8, min/avg uniformity 0.924

| wall                     | nearest lit light (xz m) | nearest spot item (xz m) | mode  | 0.6 m               | 1.2 m                | 2.0 m            |
| ------------------------ | ------------------------ | ------------------------ | ----- | ------------------- | -------------------- | ---------------- |
| W0 (6 m, point at 3 m)   | 1.278                    | 0.4                      | night | 175,121,72 (Lp 132) | 197,144,89 (Lp 155)  | 20,20,18 (Lp 20) |
| W0 (6 m, point at 3 m)   | 1.278                    | 0.4                      | day   | 180,130,86 (Lp 140) | 200,151,101 (Lp 160) | 43,42,40 (Lp 42) |
| W1 (5 m, point at 2.5 m) | 1.456                    | 0.806                    | night | 150,99,59 (Lp 111)  | 136,89,53 (Lp 99)    | 20,19,18 (Lp 19) |
| W1 (5 m, point at 2.5 m) | 1.456                    | 0.806                    | day   | 157,111,74 (Lp 121) | 144,102,70 (Lp 111)  | 43,42,40 (Lp 42) |
| W2 (6 m, point at 3 m)   | 1.278                    | 0.4                      | night | 175,121,72 (Lp 132) | 197,144,89 (Lp 154)  | 20,20,18 (Lp 20) |
| W2 (6 m, point at 3 m)   | 1.278                    | 0.4                      | day   | 180,130,86 (Lp 140) | 200,151,101 (Lp 160) | 43,42,40 (Lp 42) |
| W3 (5 m, point at 2.5 m) | 1.75                     | 0.806                    | night | 167,114,67 (Lp 125) | 185,131,80 (Lp 142)  | 20,19,18 (Lp 19) |
| W3 (5 m, point at 2.5 m) | 1.75                     | 0.806                    | day   | 172,124,82 (Lp 134) | 189,139,93 (Lp 149)  | 43,42,40 (Lp 42) |

Neutral reference (all default spots 6500 K #fffefa, night): under-spot 215,198,167 (Lp 200) R/B 1.29; under-light 209,191,156 (Lp 193) R/B 1.34; grid R/B 1.55 1.47 1.53 1.49 1.38 1.44 1.49 1.41 1.44

Ceiling point [1,2.695,2.5] (0.922 m from the nearest spot): night 20,19,18 (Lp 19), day 42,41,39 (Lp 41)

Base lights (night): DirectionalLight 0.16 #fffefa; AmbientLight 0.07 #ffffff; tone mapping 4, exposure 1; materials: (unnamed) #ffffff r0.7 map; (unnamed) #d9b98a r0.9; shell-ceiling #f2eee7 r0.95; shell-ceiling-edge #f2eee7 r0.9; (unnamed) #f3f0ea r0.9; (unnamed) #ffffff r0.95 map; Housing/Housing #6f6f76 r0.55; Glow/Glow #fffaed r1
Base lights (day): DirectionalLight 1.6 #fff6e6; AmbientLight 0.15 #ffffff

#### desktop / template (desktop-template.json)

tier desktop; room 4.2 x 4.5 m, ceiling 2.8 m, 6 walls; default spots 11: lit 11 (6 lights, 10 spots in merged lights), glow-only 0.

Resolved lights: slot 0 merge[ds05+ds04] I=7.637 cone=60° shadow=true; slot 1 merge[ds06+ds07] I=7.637 cone=60° shadow=true; slot 2 ds10 I=5.4 cone=50° shadow=false; slot 3 merge[ds01+ds00] I=7.637 cone=60° shadow=false; slot 4 merge[ds02+ds03] I=7.637 cone=60° shadow=false; slot 5 merge[ds09+ds08] I=7.637 cone=60° shadow=false

Finishes (store): floor floor/oak-light, default wall wall/paint-white

Glow-only ids: none

Floor camera: {"pos":[1.7,6.75,6.75],"target":[2.1,0,2.25],"offset":[-0.4,0],"conflicts":0}; grid points pulled inward: SW

| floor point  | at (x,z)    | night R,G,B (luma)  | night R/B | day R,G,B (luma)     | day R/B |
| ------------ | ----------- | ------------------- | --------- | -------------------- | ------- |
| F-NW         | 0.7, 0.75   | 193,115,47 (Lp 134) | 4.1       | 197,125,58 (Lp 141)  | 3.42    |
| F-NC         | 2.1, 0.75   | 205,129,56 (Lp 147) | 3.64      | 210,140,69 (Lp 155)  | 3.02    |
| F-NE         | 3.5, 0.75   | 196,119,50 (Lp 137) | 3.93      | 201,131,63 (Lp 147)  | 3.17    |
| F-MW         | 0.7, 2.25   | 205,130,57 (Lp 147) | 3.59      | 211,143,72 (Lp 158)  | 2.91    |
| F-MC         | 2.1, 2.25   | 218,147,69 (Lp 162) | 3.14      | 223,164,92 (Lp 175)  | 2.43    |
| F-ME         | 3.5, 2.25   | 205,131,58 (Lp 148) | 3.52      | 214,152,83 (Lp 164)  | 2.58    |
| F-SW         | 1.45, 2.946 | 202,126,54 (Lp 143) | 3.78      | 211,146,76 (Lp 160)  | 2.79    |
| F-SC         | 2.1, 3.75   | 210,143,73 (Lp 157) | 2.87      | 231,198,148 (Lp 203) | 1.57    |
| F-SE         | 3.5, 3.75   | 197,124,56 (Lp 141) | 3.52      | 214,161,98 (Lp 171)  | 2.18    |
| F-underSpot  | 2.1, 1.633  | 210,134,58 (Lp 151) | 3.63      | 215,148,75 (Lp 162)  | 2.87    |
| F-underLight | 2.1, 1.017  | 213,140,64 (Lp 156) | 3.32      | 216,150,77 (Lp 164)  | 2.79    |

night floor grid (9 points): min 134, avg 146.2, min/avg uniformity 0.916

day floor grid (9 points): min 141, avg 163.8, min/avg uniformity 0.861

| wall                        | nearest lit light (xz m) | nearest spot item (xz m) | mode  | 0.6 m                | 1.2 m                | 2.0 m                |
| --------------------------- | ------------------------ | ------------------------ | ----- | -------------------- | -------------------- | -------------------- |
| W0 (4.2 m, point at 2.65 m) | 1.156                    | 0.68                     | night | 168,117,73 (Lp 128)  | 202,152,98 (Lp 161)  | 88,60,42 (Lp 67)     |
| W0 (4.2 m, point at 2.65 m) | 1.156                    | 0.68                     | day   | 187,151,118 (Lp 158) | 211,175,137 (Lp 181) | 139,118,100 (Lp 122) |
| W1 (4.5 m, point at 2.25 m) | 1.296                    | 0.735                    | night | 168,117,73 (Lp 128)  | 152,104,66 (Lp 115)  | 33,32,30 (Lp 32)     |
| W1 (4.5 m, point at 2.25 m) | 1.296                    | 0.735                    | day   | 188,154,121 (Lp 160) | 182,151,123 (Lp 156) | 117,112,103 (Lp 113) |
| W2 (2.8 m, point at 0.35 m) | 1.017                    | 0.403                    | night | 148,98,58 (Lp 109)   | 187,134,82 (Lp 145)  | 192,138,85 (Lp 149)  |
| W2 (2.8 m, point at 0.35 m) | 1.017                    | 0.403                    | day   | 155,110,74 (Lp 119)  | 191,141,95 (Lp 151)  | 195,145,98 (Lp 155)  |
| W3 (1.3 m, point at 0.65 m) | 0.79                     | 0.743                    | night | 157,111,73 (Lp 120)  | 175,131,92 (Lp 140)  | 236,203,157 (Lp 208) |
| W3 (1.3 m, point at 0.65 m) | 0.79                     | 0.743                    | day   | 196,172,148 (Lp 176) | 216,200,183 (Lp 202) | 239,222,201 (Lp 224) |
| W4 (1.4 m, point at 0.7 m)  | 0.527                    | 0.527                    | night | 161,109,64 (Lp 120)  | 158,107,63 (Lp 118)  | 227,184,128 (Lp 191) |
| W4 (1.4 m, point at 0.7 m)  | 0.527                    | 0.527                    | day   | 167,119,80 (Lp 129)  | 164,118,78 (Lp 127)  | 227,188,136 (Lp 194) |
| W5 (3.2 m, point at 1.6 m)  | 0.589                    | 0.401                    | night | 165,114,70 (Lp 125)  | 176,123,76 (Lp 134)  | 232,193,139 (Lp 199) |
| W5 (3.2 m, point at 1.6 m)  | 0.589                    | 0.401                    | day   | 181,141,106 (Lp 148) | 189,149,112 (Lp 156) | 233,201,158 (Lp 206) |

Neutral reference (all default spots 6500 K #fffefa, night): under-spot 206,185,147 (Lp 188) R/B 1.4; under-light 207,188,153 (Lp 190) R/B 1.36; grid R/B 1.49 1.41 1.46 1.4 1.32 1.39 1.45 1.35 1.41

Ceiling point [3,2.795,2.25] (1.01 m from the nearest spot): night 33,32,29 (Lp 32), day 120,113,102 (Lp 114)

Base lights (night): DirectionalLight 0.16 #fffefa; AmbientLight 0.07 #ffffff; RectAreaLight 0.295 #fffefa; RectAreaLight 0 #ffffff; tone mapping 4, exposure 1; materials: (unnamed) #ffffff r0.7 map; (unnamed) #d9b98a r0.9; shell-ceiling #f2eee7 r0.95; shell-ceiling-edge #f2eee7 r0.9; (unnamed) #f3f0ea r0.9; (unnamed) #ffffff r0.95 map; Housing/Housing #6f6f76 r0.55; Glow/Glow #fffaed r1
Base lights (day): DirectionalLight 1.6 #fff6e6; AmbientLight 0.15 #ffffff; RectAreaLight 2.947 #fff6e6; RectAreaLight 0 #ffffff

#### iphone-webkit / over-budget (iphone-webkit-over-budget.json)

tier touch; room 6 x 5 m, ceiling 2.7 m, 4 walls; default spots 20: lit 20 (6 lights, 20 spots in merged lights), glow-only 0.

Resolved lights: slot 0 merge[ds07+ds08+ds02+ds03] I=10.8 cone=60° shadow=true; slot 1 merge[ds12+ds13+ds17+ds18] I=10.8 cone=60° shadow=false; slot 2 merge[ds06+ds05+ds01+ds00] I=10.8 cone=60° shadow=false; slot 3 merge[ds11+ds10+ds16+ds15] I=10.8 cone=60° shadow=false; slot 4 merge[ds09+ds04] I=7.637 cone=60° shadow=false; slot 5 merge[ds14+ds19] I=7.637 cone=60° shadow=false

Finishes (store): floor floor/oak-light, default wall wall/paint-white

Glow-only ids: none

Floor camera: {"pos":[3,9,7.5],"target":[3,0,2.5],"offset":[0,0],"conflicts":0}; grid points pulled inward: none

| floor point  | at (x,z)  | night R,G,B (luma)  | night R/B | day R,G,B (luma)    | day R/B |
| ------------ | --------- | ------------------- | --------- | ------------------- | ------- |
| F-NW         | 1, 0.833  | 184,106,40 (Lp 125) | 4.58      | 187,111,46 (Lp 129) | 4.05    |
| F-NC         | 3, 0.833  | 199,120,48 (Lp 139) | 4.12      | 200,124,53 (Lp 142) | 3.75    |
| F-NE         | 5, 0.833  | 189,110,43 (Lp 129) | 4.43      | 191,114,48 (Lp 133) | 4.01    |
| F-MW         | 1, 2.5    | 197,119,48 (Lp 137) | 4.1       | 198,121,52 (Lp 139) | 3.81    |
| F-MC         | 3, 2.5    | 213,137,60 (Lp 154) | 3.56      | 214,140,64 (Lp 156) | 3.34    |
| F-ME         | 5, 2.5    | 202,124,51 (Lp 142) | 3.93      | 204,129,57 (Lp 146) | 3.58    |
| F-SW         | 1, 4.167  | 188,112,46 (Lp 130) | 4.13      | 188,113,48 (Lp 131) | 3.9     |
| F-SC         | 3, 4.167  | 202,126,54 (Lp 143) | 3.73      | 201,127,57 (Lp 144) | 3.56    |
| F-SE         | 5, 4.167  | 192,115,48 (Lp 134) | 4.03      | 191,117,51 (Lp 134) | 3.79    |
| F-underSpot  | 3, 1.8    | 224,156,77 (Lp 170) | 2.91      | 224,158,81 (Lp 172) | 2.76    |
| F-underLight | 3.65, 1.1 | 215,143,65 (Lp 158) | 3.31      | 216,145,70 (Lp 160) | 3.09    |

night floor grid (9 points): min 125, avg 137.0, min/avg uniformity 0.912

day floor grid (9 points): min 129, avg 139.3, min/avg uniformity 0.926

| wall                     | nearest lit light (xz m) | nearest spot item (xz m) | mode  | 0.6 m               | 1.2 m                | 2.0 m            |
| ------------------------ | ------------------------ | ------------------------ | ----- | ------------------- | -------------------- | ---------------- |
| W0 (6 m, point at 3 m)   | 1.278                    | 0.4                      | night | 175,121,73 (Lp 133) | 197,144,89 (Lp 154)  | 20,19,18 (Lp 19) |
| W0 (6 m, point at 3 m)   | 1.278                    | 0.4                      | day   | 180,130,87 (Lp 140) | 199,151,101 (Lp 160) | 42,41,40 (Lp 41) |
| W1 (5 m, point at 2.5 m) | 1.456                    | 0.806                    | night | 149,99,58 (Lp 110)  | 135,88,52 (Lp 99)    | 20,19,18 (Lp 19) |
| W1 (5 m, point at 2.5 m) | 1.456                    | 0.806                    | day   | 156,110,74 (Lp 120) | 144,101,69 (Lp 110)  | 43,42,40 (Lp 42) |
| W2 (6 m, point at 3 m)   | 1.278                    | 0.4                      | night | 175,121,73 (Lp 133) | 197,144,89 (Lp 154)  | 20,19,18 (Lp 19) |
| W2 (6 m, point at 3 m)   | 1.278                    | 0.4                      | day   | 180,130,87 (Lp 140) | 199,150,101 (Lp 160) | 42,41,40 (Lp 41) |
| W3 (5 m, point at 2.5 m) | 1.75                     | 0.806                    | night | 166,113,67 (Lp 125) | 185,130,79 (Lp 142)  | 20,19,18 (Lp 19) |
| W3 (5 m, point at 2.5 m) | 1.75                     | 0.806                    | day   | 171,123,82 (Lp 133) | 188,139,93 (Lp 149)  | 43,42,40 (Lp 42) |

Neutral reference (all default spots 6500 K #fffefa, night): under-spot 216,201,170 (Lp 202) R/B 1.27; under-light 209,191,156 (Lp 193) R/B 1.34; grid R/B 1.56 1.48 1.55 1.49 1.38 1.43 1.52 1.43 1.48

Ceiling point [1,2.695,2.5] (0.922 m from the nearest spot): night 20,19,18 (Lp 19), day 42,41,39 (Lp 41)

Base lights (night): DirectionalLight 0.16 #fffefa; AmbientLight 0.07 #ffffff; tone mapping 4, exposure 1; materials: (unnamed) #ffffff r0.7 map; (unnamed) #d9b98a r0.9; shell-ceiling #f2eee7 r0.95; shell-ceiling-edge #f2eee7 r0.9; (unnamed) #f3f0ea r0.9; (unnamed) #ffffff r0.95 map; Housing/Housing #6f6f76 r0.55; Glow/Glow #fffaed r1
Base lights (day): DirectionalLight 1.6 #fff6e6; AmbientLight 0.15 #ffffff

#### iphone-webkit / template (iphone-webkit-template.json)

tier touch; room 4.2 x 4.5 m, ceiling 2.8 m, 6 walls; default spots 11: lit 11 (6 lights, 10 spots in merged lights), glow-only 0.

Resolved lights: slot 0 merge[ds05+ds04] I=7.637 cone=60° shadow=true; slot 1 merge[ds06+ds07] I=7.637 cone=60° shadow=false; slot 2 ds10 I=5.4 cone=50° shadow=false; slot 3 merge[ds01+ds00] I=7.637 cone=60° shadow=false; slot 4 merge[ds02+ds03] I=7.637 cone=60° shadow=false; slot 5 merge[ds09+ds08] I=7.637 cone=60° shadow=false

Finishes (store): floor floor/oak-light, default wall wall/paint-white

Glow-only ids: none

Floor camera: {"pos":[1.7,6.75,6.75],"target":[2.1,0,2.25],"offset":[-0.4,0],"conflicts":0}; grid points pulled inward: SW

| floor point  | at (x,z)    | night R,G,B (luma)  | night R/B | day R,G,B (luma)     | day R/B |
| ------------ | ----------- | ------------------- | --------- | -------------------- | ------- |
| F-NW         | 0.7, 0.75   | 189,112,45 (Lp 130) | 4.18      | 193,121,55 (Lp 137)  | 3.53    |
| F-NC         | 2.1, 0.75   | 205,130,57 (Lp 147) | 3.62      | 209,140,69 (Lp 155)  | 3.02    |
| F-NE         | 3.5, 0.75   | 195,118,49 (Lp 136) | 3.96      | 201,131,63 (Lp 146)  | 3.18    |
| F-MW         | 0.7, 2.25   | 199,123,53 (Lp 141) | 3.78      | 206,137,68 (Lp 152)  | 3.04    |
| F-MC         | 2.1, 2.25   | 215,143,66 (Lp 158) | 3.24      | 220,160,88 (Lp 171)  | 2.49    |
| F-ME         | 3.5, 2.25   | 202,127,56 (Lp 145) | 3.61      | 211,148,80 (Lp 161)  | 2.64    |
| F-SW         | 1.45, 2.946 | 203,126,54 (Lp 144) | 3.76      | 211,146,76 (Lp 159)  | 2.79    |
| F-SC         | 2.1, 3.75   | 210,142,73 (Lp 157) | 2.88      | 231,198,147 (Lp 202) | 1.56    |
| F-SE         | 3.5, 3.75   | 196,123,56 (Lp 140) | 3.52      | 214,161,99 (Lp 171)  | 2.17    |
| F-underSpot  | 2.1, 1.633  | 209,133,58 (Lp 151) | 3.64      | 214,146,73 (Lp 160)  | 2.94    |
| F-underLight | 2.1, 1.017  | 213,140,64 (Lp 156) | 3.34      | 216,150,78 (Lp 164)  | 2.79    |

night floor grid (9 points): min 130, avg 144.2, min/avg uniformity 0.901

day floor grid (9 points): min 137, avg 161.6, min/avg uniformity 0.848

| wall                        | nearest lit light (xz m) | nearest spot item (xz m) | mode  | 0.6 m                | 1.2 m                | 2.0 m                |
| --------------------------- | ------------------------ | ------------------------ | ----- | -------------------- | -------------------- | -------------------- |
| W0 (4.2 m, point at 2.65 m) | 1.156                    | 0.68                     | night | 168,117,72 (Lp 128)  | 202,151,98 (Lp 161)  | 92,62,42 (Lp 69)     |
| W0 (4.2 m, point at 2.65 m) | 1.156                    | 0.68                     | day   | 187,151,117 (Lp 157) | 211,174,136 (Lp 181) | 141,119,101 (Lp 123) |
| W1 (4.5 m, point at 2.25 m) | 1.296                    | 0.735                    | night | 168,117,73 (Lp 128)  | 152,104,66 (Lp 114)  | 33,32,30 (Lp 32)     |
| W1 (4.5 m, point at 2.25 m) | 1.296                    | 0.735                    | day   | 189,154,121 (Lp 160) | 181,151,123 (Lp 156) | 118,113,103 (Lp 113) |
| W2 (2.8 m, point at 0.35 m) | 1.017                    | 0.403                    | night | 149,98,58 (Lp 109)   | 188,134,82 (Lp 145)  | 193,140,86 (Lp 150)  |
| W2 (2.8 m, point at 0.35 m) | 1.017                    | 0.403                    | day   | 156,110,74 (Lp 120)  | 191,142,95 (Lp 152)  | 195,147,99 (Lp 156)  |
| W3 (1.3 m, point at 0.65 m) | 0.79                     | 0.743                    | night | 157,110,73 (Lp 120)  | 174,129,91 (Lp 138)  | 236,203,157 (Lp 208) |
| W3 (1.3 m, point at 0.65 m) | 0.79                     | 0.743                    | day   | 195,172,148 (Lp 176) | 215,199,182 (Lp 202) | 239,222,201 (Lp 224) |
| W4 (1.4 m, point at 0.7 m)  | 0.527                    | 0.527                    | night | 162,109,64 (Lp 120)  | 157,106,62 (Lp 117)  | 227,185,128 (Lp 192) |
| W4 (1.4 m, point at 0.7 m)  | 0.527                    | 0.527                    | day   | 167,120,80 (Lp 129)  | 163,116,77 (Lp 126)  | 228,188,136 (Lp 194) |
| W5 (3.2 m, point at 1.6 m)  | 0.589                    | 0.401                    | night | 166,114,70 (Lp 125)  | 176,123,76 (Lp 134)  | 232,193,139 (Lp 199) |
| W5 (3.2 m, point at 1.6 m)  | 0.589                    | 0.401                    | day   | 181,141,106 (Lp 149) | 189,149,112 (Lp 156) | 233,201,158 (Lp 206) |

Neutral reference (all default spots 6500 K #fffefa, night): under-spot 205,184,145 (Lp 186) R/B 1.42; under-light 207,189,153 (Lp 190) R/B 1.35; grid R/B 1.52 1.41 1.46 1.42 1.33 1.4 1.45 1.35 1.41

Ceiling point [3,2.795,2.25] (1.01 m from the nearest spot): night 33,32,29 (Lp 32), day 120,113,102 (Lp 114)

Base lights (night): DirectionalLight 0.16 #fffefa; AmbientLight 0.07 #ffffff; RectAreaLight 0.295 #fffefa; RectAreaLight 0 #ffffff; tone mapping 4, exposure 1; materials: (unnamed) #ffffff r0.7 map; (unnamed) #d9b98a r0.9; shell-ceiling #f2eee7 r0.95; shell-ceiling-edge #f2eee7 r0.9; (unnamed) #f3f0ea r0.9; (unnamed) #ffffff r0.95 map; Housing/Housing #6f6f76 r0.55; Glow/Glow #fffaed r1
Base lights (day): DirectionalLight 1.6 #fff6e6; AmbientLight 0.15 #ffffff; RectAreaLight 2.947 #fff6e6; RectAreaLight 0 #ffffff
