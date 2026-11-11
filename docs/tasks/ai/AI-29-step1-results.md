# AI-29 step 1c results (bench arms A / B / C)

Run: `ai29-step1c-r4`. Offline scripted FakeAi, real pipeline, 25 scenes + D2 paired intents. No live calls, no DB.
Arms: **A** = HEAD, flag off. **B** = `AI_SEATING_GROUPS=1`, generator off (ghost fix only). **C** = flag on, generator on.
Reproduce: `cd apps/api && pnpm exec tsx`-equivalent: `TSX_TSCONFIG_PATH=test/placement-bench/tsconfig.json node --import tsx test/placement-bench/arms.ts --run-id ai29-step1c-r4`.
Sketch sheet for the owner (C results, 3-way rating control): `out/placement-bench/ai29-step1c-r4/index.html`.

## Summary

| Arm | Mandatory pass | New validator BLOCKs (sum) | coffeeOutsideComfort (living) | noGoodFocalSeat (living) | Product/count violations |
|---|---:|---:|---:|---:|---:|
| A | 22/25 | 0 | 6 | 6 | 0 |
| B | 23/25 | 0 | 6 | 6 | 0 |
| C | 22/25 | 0 | 5 | 0 | 0 |

Living scenes: 17 (A-flow 9, B-flow 8). B-flow scenes are FULL_ROOM: the group logic is a rearrange feature (PLACE_ONLY + allowMoveManual) and does not run there, so arms B/C equal A for them (step 2 covers FULL_ROOM).

- coffeeOutsideComfort, living scenes: A: a-owner, a-wide, b-owner, b-narrow, b-partly-furnished, a-capture-1 | B: a-owner, a-wide, b-owner, b-narrow, b-partly-furnished, a-capture-1 | C: a-owner, a-wide, b-owner, b-narrow, b-partly-furnished
- noGoodFocalSeat, living scenes: A: a-owner, a-narrow, a-wide, a-partly-furnished, a-balcony, a-capture-1 | B: a-owner, a-narrow, a-wide, a-partly-furnished, a-balcony, a-capture-1 | C: none

## Fallback rate (arm C, generator decision)

- A-flow living scenes (eligible): 9; committed 9; fallback 0 = 0%.
- All 17 living scenes (B-flow counted as fallback because the group logic is out of scope there): 8/17 = 47%.
- Reasons: none.

## Per-scene, arm C (flag on with generator)

| Scene | Mandatory | Validator BLOCK / WARNING | Seating decision (fallback reason) | TV wall kept | Items moved | Placed | Path m | Coffee gaps m | Seat TV gap/angle | Flags (x coffee, F focal) |
|---|---|---|---|---|---|---:|---:|---|---|---|
| a-owner | PASS | - / - | COMMITTED | yes | 5/7 | 1.00 | 0.9 | 0.35, 0.35, 0.86 | loveseat:3.18m/0° loveseat:3.24m/0° | x |
| a-narrow | PASS | - / - | COMMITTED | yes | 3/4 | 1.00 | 0.9 | 0.35, 0.35 | item-1:2.55m/11° |  |
| a-wide | PASS | - / - | COMMITTED | yes | 5/6 | 1.00 | 0.9 | 0.7, 0.35, 0.35 | item-2:1.82m/0° | x |
| a-bedroom | PASS | - / - | FALLBACK NO_SEATING | n/a | 3/4 | 1.00 | 0.9 | - | - |  |
| a-small-bedroom | FAIL (proposalProduced) | - / - | FALLBACK NO_SEATING | n/a | 0/3 | 0.00 | 0.7 | - | - |  |
| a-dining-office | PASS | - / - | FALLBACK NO_SEATING | n/a | 6/6 | 1.00 | 0.9 | - | - |  |
| a-partly-furnished | PASS | - / - | COMMITTED | yes | 4/5 | 1.00 | 0.9 | 0.35, 0.35 | item-1:1.82m/0° |  |
| a-irregular | PASS | - / - | COMMITTED | yes | 5/5 | 1.00 | 0.9 | 0.35, 0.39 | item-1:2.57m/0° |  |
| a-balcony | PASS | - / - | COMMITTED | yes | 4/5 | 1.00 | 0.9 | 0.35, 0.35 | item-1:2.57m/0° |  |
| a-inward-door | PASS | - / - | COMMITTED | yes | 2/3 | 1.00 | 0.9 | 0.35 | item-1:1.82m/0° |  |
| a-outward-door | PASS | - / - | COMMITTED | yes | 2/3 | 1.00 | 0.9 | 0.35 | item-1:1.82m/0° |  |
| a-cannot-fit | FAIL (proposalProduced,openingAccess) | DOOR_SWING,OPENING_FRAME_COLLISION,ROOM_BOUNDARY / ITEM_OVERLAP | FALLBACK NO_SEATING | n/a | 0/2 | 0.00 | 0.0 | - | - |  |
| b-owner | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.7 | 0.87, 0.45, 0.45 | ai-bowner000-s1-1:2.33m/14° ai-bowner000-s1-1:2.39m/14° | x |
| b-narrow | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | 0.45, 0.1 | ai-bnarrow00-s1:1.75m/0° | x |
| b-wide | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | 0.39, 0.45, 0.45 | ai-bwide0000-s1-1:1.75m/0° |  |
| b-bedroom | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | - | - |  |
| b-small-bedroom | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.8 | - | - |  |
| b-dining-office | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | - | - |  |
| b-partly-furnished | PASS | - / - | - | n/a | 0/1 | 1.00 | 0.9 | 0.12, 0.45 | ai-bpartlyfur-s1:2.62m/0° | x |
| b-irregular | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | 0.45, 0.45 | ai-birregular-s1:1.64m/0° |  |
| b-balcony | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | 0.45, 0.45 | ai-bbalcony0-s1:2.00m/0° |  |
| b-inward-door | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | 0.45 | ai-binwarddoo-s1:3.14m/0° |  |
| b-outward-door | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | 0.45 | ai-boutwarddo-s1:3.14m/0° |  |
| b-cannot-fit | FAIL (openingAccess) | - / - | - | n/a | 0/0 | 0.50 | 0.0 | - | - |  |
| a-capture-1 | PASS | - / - | COMMITTED | NO | 23/23 | 1.00 | 0.9 | 0.35, 0.35, 0.35 | ai-b3194c871a-p1:2.43m/0° ai-b3194c871a-p1:2.49m/0° |  |

## Per-scene, arm B (ghost fix only)

| Scene | Mandatory | Validator BLOCK / WARNING | Seating decision (fallback reason) | TV wall kept | Items moved | Placed | Path m | Coffee gaps m | Seat TV gap/angle | Flags (x coffee, F focal) |
|---|---|---|---|---|---|---:|---:|---|---|---|
| a-owner | PASS | - / - | GENERATOR_OFF | yes | 5/7 | 1.00 | 0.9 | 0.17, 0.45, 0.53 | sofa:4.22m/0° sofa:4.28m/0° | xF |
| a-narrow | PASS | - / - | GENERATOR_OFF | yes | 3/4 | 1.00 | 0.9 | 0.45, 0.45 | item-1:4.70m/4° | F |
| a-wide | PASS | - / - | GENERATOR_OFF | yes | 4/6 | 1.00 | 0.9 | 0.45, 0.81, 0.45 | item-1:4.64m/0° | xF |
| a-bedroom | PASS | - / - | GENERATOR_OFF | n/a | 3/4 | 1.00 | 0.9 | - | - |  |
| a-small-bedroom | PASS | - / - | GENERATOR_OFF | n/a | 3/3 | 1.00 | 0.8 | - | - |  |
| a-dining-office | PASS | - / - | GENERATOR_OFF | n/a | 6/6 | 1.00 | 0.9 | - | - |  |
| a-partly-furnished | PASS | - / - | GENERATOR_OFF | yes | 3/5 | 1.00 | 0.9 | 0.45, 0.45 | item-1:3.84m/0° | F |
| a-irregular | PASS | - / - | GENERATOR_OFF | yes | 5/5 | 1.00 | 0.9 | 0.45, 0.45 | item-1:1.64m/0° |  |
| a-balcony | PASS | - / - | GENERATOR_OFF | yes | 4/5 | 1.00 | 0.8 | 0.45, 0.45 | item-1:4.24m/3° | F |
| a-inward-door | PASS | - / - | GENERATOR_OFF | yes | 1/3 | 1.00 | 0.9 | 0.45 | item-1:3.14m/0° |  |
| a-outward-door | PASS | - / - | GENERATOR_OFF | yes | 1/3 | 1.00 | 0.9 | 0.45 | item-1:3.14m/0° |  |
| a-cannot-fit | FAIL (proposalProduced,openingAccess) | DOOR_SWING,OPENING_FRAME_COLLISION,ROOM_BOUNDARY / ITEM_OVERLAP | GENERATOR_OFF | n/a | 0/2 | 0.00 | 0.0 | - | - |  |
| b-owner | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.7 | 0.87, 0.45, 0.45 | ai-bowner000-s1-1:2.33m/14° ai-bowner000-s1-1:2.39m/14° | x |
| b-narrow | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | 0.45, 0.1 | ai-bnarrow00-s1:1.75m/0° | x |
| b-wide | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | 0.39, 0.45, 0.45 | ai-bwide0000-s1-1:1.75m/0° |  |
| b-bedroom | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | - | - |  |
| b-small-bedroom | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.8 | - | - |  |
| b-dining-office | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | - | - |  |
| b-partly-furnished | PASS | - / - | - | n/a | 0/1 | 1.00 | 0.9 | 0.12, 0.45 | ai-bpartlyfur-s1:2.62m/0° | x |
| b-irregular | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | 0.45, 0.45 | ai-birregular-s1:1.64m/0° |  |
| b-balcony | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | 0.45, 0.45 | ai-bbalcony0-s1:2.00m/0° |  |
| b-inward-door | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | 0.45 | ai-binwarddoo-s1:3.14m/0° |  |
| b-outward-door | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | 0.45 | ai-boutwarddo-s1:3.14m/0° |  |
| b-cannot-fit | FAIL (openingAccess) | - / - | - | n/a | 0/0 | 0.50 | 0.0 | - | - |  |
| a-capture-1 | PASS | - / - | GENERATOR_OFF | NO | 23/23 | 1.00 | 0.9 | 2.41, 0.45, 0.09 | ai-b3194c871a-p1:1.56m/43° ai-b3194c871a-p1:1.79m/43° | xF |

## Per-scene, arm A (HEAD)

| Scene | Mandatory | Validator BLOCK / WARNING | Seating decision (fallback reason) | TV wall kept | Items moved | Placed | Path m | Coffee gaps m | Seat TV gap/angle | Flags (x coffee, F focal) |
|---|---|---|---|---|---|---:|---:|---|---|---|
| a-owner | PASS | - / - | - | yes | 5/7 | 1.00 | 0.9 | 0.17, 0.45, 0.53 | sofa:4.22m/0° sofa:4.28m/0° | xF |
| a-narrow | PASS | - / - | - | yes | 3/4 | 1.00 | 0.9 | 0.45, 0.45 | item-1:4.70m/4° | F |
| a-wide | PASS | - / - | - | yes | 4/6 | 1.00 | 0.9 | 0.45, 0.81, 0.45 | item-1:4.64m/0° | xF |
| a-bedroom | PASS | - / - | - | n/a | 3/4 | 1.00 | 0.9 | - | - |  |
| a-small-bedroom | FAIL (proposalProduced) | - / - | - | n/a | 0/3 | 0.00 | 0.7 | - | - |  |
| a-dining-office | PASS | - / - | - | n/a | 6/6 | 1.00 | 0.9 | - | - |  |
| a-partly-furnished | PASS | - / - | - | yes | 3/5 | 1.00 | 0.9 | 0.45, 0.45 | item-1:3.84m/0° | F |
| a-irregular | PASS | - / - | - | yes | 5/5 | 1.00 | 0.9 | 0.45, 0.45 | item-1:1.64m/0° |  |
| a-balcony | PASS | - / - | - | yes | 4/5 | 1.00 | 0.9 | 0.45, 0.45 | item-1:3.09m/66° | F |
| a-inward-door | PASS | - / - | - | yes | 1/3 | 1.00 | 0.9 | 0.45 | item-1:3.14m/0° |  |
| a-outward-door | PASS | - / - | - | yes | 1/3 | 1.00 | 0.9 | 0.45 | item-1:3.14m/0° |  |
| a-cannot-fit | FAIL (proposalProduced,openingAccess) | DOOR_SWING,OPENING_FRAME_COLLISION,ROOM_BOUNDARY / ITEM_OVERLAP | - | n/a | 0/2 | 0.00 | 0.0 | - | - |  |
| b-owner | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.7 | 0.87, 0.45, 0.45 | ai-bowner000-s1-1:2.33m/14° ai-bowner000-s1-1:2.39m/14° | x |
| b-narrow | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | 0.45, 0.1 | ai-bnarrow00-s1:1.75m/0° | x |
| b-wide | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | 0.39, 0.45, 0.45 | ai-bwide0000-s1-1:1.75m/0° |  |
| b-bedroom | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | - | - |  |
| b-small-bedroom | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.8 | - | - |  |
| b-dining-office | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | - | - |  |
| b-partly-furnished | PASS | - / - | - | n/a | 0/1 | 1.00 | 0.9 | 0.12, 0.45 | ai-bpartlyfur-s1:2.62m/0° | x |
| b-irregular | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | 0.45, 0.45 | ai-birregular-s1:1.64m/0° |  |
| b-balcony | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | 0.45, 0.45 | ai-bbalcony0-s1:2.00m/0° |  |
| b-inward-door | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | 0.45 | ai-binwarddoo-s1:3.14m/0° |  |
| b-outward-door | PASS | - / - | - | n/a | 0/0 | 1.00 | 0.9 | 0.45 | ai-boutwarddo-s1:3.14m/0° |  |
| b-cannot-fit | FAIL (openingAccess) | - / - | - | n/a | 0/0 | 0.50 | 0.0 | - | - |  |
| a-capture-1 | PASS | - / - | - | NO | 23/23 | 1.00 | 0.9 | 0.92, 0.45, 0.18 | ai-b3194c871a-p2:1.54m/47° ai-b3194c871a-p2:1.72m/47° | xF |

## Scenes where C or B differ from A (moved items / seat-TV / coffee gaps / path)

- a-owner: A moved [loveseat,coffee,wing,sofa,rug] coffee 0.17/0.45/0.53; B moved [loveseat,coffee,wing,sofa,rug] coffee 0.17/0.45/0.53; C moved [loveseat,coffee,wing,sofa,rug] coffee 0.35/0.35/0.86 (COMMITTED)
- a-narrow: A moved [item-2,item-3,item-4] coffee 0.45/0.45; B moved [item-2,item-3,item-4] coffee 0.45/0.45; C moved [item-1,item-2,item-3] coffee 0.35/0.35 (COMMITTED)
- a-wide: A moved [item-2,item-3,item-4,item-6] coffee 0.45/0.81/0.45; B moved [item-2,item-3,item-4,item-6] coffee 0.45/0.81/0.45; C moved [item-1,item-2,item-3,item-4,item-6] coffee 0.7/0.35/0.35 (COMMITTED)
- a-small-bedroom: A moved [] coffee -; B moved [item-1,item-2,item-3] coffee -; C moved [] coffee - (FALLBACK)
- a-partly-furnished: A moved [item-2,item-3,item-5] coffee 0.45/0.45; B moved [item-2,item-3,item-5] coffee 0.45/0.45; C moved [item-1,item-2,item-3,item-5] coffee 0.35/0.35 (COMMITTED)
- a-irregular: A moved [item-1,item-2,item-3,item-4,item-5] coffee 0.45/0.45; B moved [item-1,item-2,item-3,item-4,item-5] coffee 0.45/0.45; C moved [item-1,item-2,item-3,item-4,item-5] coffee 0.35/0.39 (COMMITTED)
- a-balcony: A moved [item-1,item-2,item-3,item-5] coffee 0.45/0.45; B moved [item-1,item-2,item-3,item-5] coffee 0.45/0.45; C moved [item-1,item-2,item-3,item-5] coffee 0.35/0.35 (COMMITTED)
- a-inward-door: A moved [item-2] coffee 0.45; B moved [item-2] coffee 0.45; C moved [item-1,item-2] coffee 0.35 (COMMITTED)
- a-outward-door: A moved [item-2] coffee 0.45; B moved [item-2] coffee 0.45; C moved [item-1,item-2] coffee 0.35 (COMMITTED)
- a-capture-1: A moved [2cec1262-c5d9-49b3-b194-7284438ef063-ds00,2cec1262-c5d9-49b3-b194-7284438ef063-ds01,2cec1262-c5d9-49b3-b194-7284438ef063-ds02,2cec1262-c5d9-49b3-b194-7284438ef063-ds03,2cec1262-c5d9-49b3-b194-7284438ef063-ds04,2cec1262-c5d9-49b3-b194-7284438ef063-ds05,2cec1262-c5d9-49b3-b194-7284438ef063-ds06,2cec1262-c5d9-49b3-b194-7284438ef063-ds07,2cec1262-c5d9-49b3-b194-7284438ef063-ds08,2cec1262-c5d9-49b3-b194-7284438ef063-ds09,2cec1262-c5d9-49b3-b194-7284438ef063-ds10,2cec1262-c5d9-49b3-b194-7284438ef063-ds11,2cec1262-c5d9-49b3-b194-7284438ef063-ds12,2cec1262-c5d9-49b3-b194-7284438ef063-ds13,2cec1262-c5d9-49b3-b194-7284438ef063-ds14,2cec1262-c5d9-49b3-b194-7284438ef063-ds15,ai-b3194c871a-p1,ai-b3194c871a-p3,ai-b3194c871a-p2,ai-c43654b4fe-s2,ai-c43654b4fe-s3,ai-c43654b4fe-s1,ai-c43654b4fe-s5] coffee 0.92/0.45/0.18; B moved [2cec1262-c5d9-49b3-b194-7284438ef063-ds00,2cec1262-c5d9-49b3-b194-7284438ef063-ds01,2cec1262-c5d9-49b3-b194-7284438ef063-ds02,2cec1262-c5d9-49b3-b194-7284438ef063-ds03,2cec1262-c5d9-49b3-b194-7284438ef063-ds04,2cec1262-c5d9-49b3-b194-7284438ef063-ds05,2cec1262-c5d9-49b3-b194-7284438ef063-ds06,2cec1262-c5d9-49b3-b194-7284438ef063-ds07,2cec1262-c5d9-49b3-b194-7284438ef063-ds08,2cec1262-c5d9-49b3-b194-7284438ef063-ds09,2cec1262-c5d9-49b3-b194-7284438ef063-ds10,2cec1262-c5d9-49b3-b194-7284438ef063-ds11,2cec1262-c5d9-49b3-b194-7284438ef063-ds12,2cec1262-c5d9-49b3-b194-7284438ef063-ds13,2cec1262-c5d9-49b3-b194-7284438ef063-ds14,2cec1262-c5d9-49b3-b194-7284438ef063-ds15,ai-b3194c871a-p1,ai-b3194c871a-p3,ai-b3194c871a-p2,ai-c43654b4fe-s2,ai-c43654b4fe-s3,ai-c43654b4fe-s1,ai-c43654b4fe-s5] coffee 2.41/0.45/0.09; C moved [2cec1262-c5d9-49b3-b194-7284438ef063-ds00,2cec1262-c5d9-49b3-b194-7284438ef063-ds01,2cec1262-c5d9-49b3-b194-7284438ef063-ds02,2cec1262-c5d9-49b3-b194-7284438ef063-ds03,2cec1262-c5d9-49b3-b194-7284438ef063-ds04,2cec1262-c5d9-49b3-b194-7284438ef063-ds05,2cec1262-c5d9-49b3-b194-7284438ef063-ds06,2cec1262-c5d9-49b3-b194-7284438ef063-ds07,2cec1262-c5d9-49b3-b194-7284438ef063-ds08,2cec1262-c5d9-49b3-b194-7284438ef063-ds09,2cec1262-c5d9-49b3-b194-7284438ef063-ds10,2cec1262-c5d9-49b3-b194-7284438ef063-ds11,2cec1262-c5d9-49b3-b194-7284438ef063-ds12,2cec1262-c5d9-49b3-b194-7284438ef063-ds13,2cec1262-c5d9-49b3-b194-7284438ef063-ds14,2cec1262-c5d9-49b3-b194-7284438ef063-ds15,ai-b3194c871a-p1,ai-b3194c871a-p3,ai-b3194c871a-p2,ai-c43654b4fe-s2,ai-c43654b4fe-s3,ai-c43654b4fe-s1,ai-c43654b4fe-s5] coffee 0.35/0.35/0.35 (COMMITTED)

## Scenes that passed the mandatory checks in A (direct-use candidates; owner ratings are in AI-28-F0-ratings-owner.json) and whether C changed their layout

- a-owner: CHANGED
- a-narrow: CHANGED
- a-wide: CHANGED
- a-bedroom: unchanged (identical item poses)
- a-dining-office: unchanged (identical item poses)
- a-partly-furnished: CHANGED
- a-irregular: CHANGED
- a-balcony: CHANGED
- a-inward-door: CHANGED
- a-outward-door: CHANGED
- b-owner: unchanged (identical item poses)
- b-narrow: unchanged (identical item poses)
- b-wide: unchanged (identical item poses)
- b-bedroom: unchanged (identical item poses)
- b-small-bedroom: unchanged (identical item poses)
- b-dining-office: unchanged (identical item poses)
- b-partly-furnished: unchanged (identical item poses)
- b-irregular: unchanged (identical item poses)
- b-balcony: unchanged (identical item poses)
- b-inward-door: unchanged (identical item poses)
- b-outward-door: unchanged (identical item poses)
- a-capture-1: CHANGED

## The 10 owner-rated direct-use scenes (AI-28-F0-ratings-owner.json) under arm C

- a-small-bedroom: unchanged (identical item poses)
- a-irregular: CHANGED (COMMITTED; moved 5/5; mandatory PASS)
- a-inward-door: CHANGED (COMMITTED; moved 2/3; mandatory PASS)
- a-outward-door: CHANGED (COMMITTED; moved 2/3; mandatory PASS)
- b-narrow: unchanged (identical item poses)
- b-bedroom: unchanged (identical item poses)
- b-small-bedroom: unchanged (identical item poses)
- b-irregular: unchanged (identical item poses)
- b-inward-door: unchanged (identical item poses)
- b-outward-door: unchanged (identical item poses)

Changed: a-irregular, a-inward-door, a-outward-door. These need the owner's eyes (sketch sheet); a changed layout is a risk, not an improvement.

## Flag off is byte-identical (arm A vs the stored F0 baseline run `f0-baseline-20261110`)

25 scenes compared field by field (finalScene, unplaced, measurements, inputScene, solver input and result): all identical.

## Determinism (arm C, two runs per scene)

All scenes replay identically (finalScene, unplaced, measurements).

## D2 paired intents (a-owner, a-wide, a-narrow; scripted A5 per intent)

| Room | Intent | Arm | Seating decision | TV edge m / angle deg (main seat) | Mean worst seat-pair facing deg | Coffee gaps m | Mandatory | BLOCK |
|---|---|---|---|---|---|---|---|---|
| a-owner | tv | A | - | 1.48 / 90 | 157 | 0.98, 1.50, 0.45 | PASS | - |
| a-owner | conversation | A | - | 1.39 / 90 | 65 | 0.59, 0.01, 0.45 | PASS | - |
| a-narrow | tv | A | - | 3.01 / 2 | 49 | 0.21, 0.45 | PASS | - |
| a-narrow | conversation | A | - | 1.26 / 162 | 0 | 0.21, 0.45 | PASS | - |
| a-wide | tv | A | - | 1.23 / 7 | 56 | 0.97, 2.92, 0.45 | PASS | - |
| a-wide | conversation | A | - | 1.23 / 179 | 50 | 0.98, 0.00, 0.45 | PASS | - |
| a-owner | tv | B | GENERATOR_OFF | 1.90 / 155 | 101 | 0.03, 0.02, 1.11 | PASS | - |
| a-owner | conversation | B | GENERATOR_OFF | 1.90 / 180 | 59 | 0.03, 0.45, 1.11 | PASS | - |
| a-narrow | tv | B | GENERATOR_OFF | 1.85 / 0 | 158 | 0.45, 1.41 | PASS | - |
| a-narrow | conversation | B | GENERATOR_OFF | 1.74 / 80 | 75 | 0.45, 0.95 | PASS | - |
| a-wide | tv | B | GENERATOR_OFF | 2.15 / 141 | 77 | 0.45, 0.59, 0.45 | PASS | - |
| a-wide | conversation | B | GENERATOR_OFF | 2.11 / 180 | 61 | 1.35, 0.22, 0.45 | PASS | - |
| a-owner | tv | C | COMMITTED | 1.73 / 57 | 37 | 0.35, 0.35, 0.86 | PASS | - |
| a-owner | conversation | C | COMMITTED | 0.35 / 60 | 35 | 0.35, 0.35, 0.50 | PASS | - |
| a-narrow | tv | C | COMMITTED | 2.55 / 11 | 52 | 0.35, 0.35 | PASS | - |
| a-narrow | conversation | C | COMMITTED | 2.55 / 11 | 52 | 0.35, 0.35 | PASS | - |
| a-wide | tv | C | COMMITTED | 0.55 / 39 | 35 | 0.70, 0.35, 0.35 | PASS | - |
| a-wide | conversation | C | COMMITTED | 0.55 / 39 | 35 | 0.70, 0.35, 0.35 | PASS | - |

Direction check (arm C):
- a-owner: layouts differ; tv main-seat angle 57 (tv) vs 60 (conv) -> tv-intent better: true; mean seat-pair angle 37 (tv) vs 35 (conv) -> conversation better: true
- a-wide: IDENTICAL layouts; tv main-seat angle 39 (tv) vs 39 (conv) -> tv-intent better: false; mean seat-pair angle 35 (tv) vs 35 (conv) -> conversation better: false
- a-narrow: IDENTICAL layouts; tv main-seat angle 11 (tv) vs 11 (conv) -> tv-intent better: false; mean seat-pair angle 52 (tv) vs 52 (conv) -> conversation better: false

Direction check (arm A, for contrast):
- a-owner: layouts differ; tv main-seat angle 90 (tv) vs 90 (conv) -> tv-intent better: false; mean seat-pair angle 157 (tv) vs 65 (conv) -> conversation better: true
- a-wide: layouts differ; tv main-seat angle 7 (tv) vs 179 (conv) -> tv-intent better: true; mean seat-pair angle 56 (tv) vs 50 (conv) -> conversation better: true
- a-narrow: layouts differ; tv main-seat angle 2 (tv) vs 162 (conv) -> tv-intent better: true; mean seat-pair angle 49 (tv) vs 0 (conv) -> conversation better: true

## Notes and limits

- Fallback = today's path unchanged (arm A behaviour, no ghost fix), reason recorded in the proposal trace (`phase: seating`, with the generator's candidate costs) and in results.json.
- Any generator reason code (TV_WALL_MOVED, NEEDS_SECOND_ZONE, NO_SEATING, ...) is a fallback by decision; a rest-solve that is blocked or leaves a moved item unplaced also falls back (REST_SOLVE_*, REST_ITEM_UNPLACED).
- Metrics are diagnostic; a metric gain is not an improvement claim. See the visual verdict in the hand-off report.

Metadata:

```json
{
  "runId": "ai29-step1c-r4",
  "gitHead": "ce759817ecd54e9f2509c6528c520eea74ffaab5",
  "capturedAt": "2026-11-11T21:58:12.328Z",
  "arms": {
    "A": "flag off",
    "B": "AI_SEATING_GROUPS=1 AI_SEATING_GENERATOR=0",
    "C": "AI_SEATING_GROUPS=1"
  },
  "scenes": 25
}
```

## Visual verdict (arm C sketches, looked at via Playwright screenshots of `out/placement-bench/ai29-step1c-r4/index.html`)

Written by the implementing agent; honest, not a rating. Every living A-flow scene is a valid, TV-axis-centred U-open/L group (coffee table 0.35 m from the seat fronts, rug under the table). The metrics gain (noGoodFocalSeat 6 -> 0) is real but the sketches show systematic quirks that the owner should judge:

- a-owner: coherent U-open (sofa on the left wall, wing chair right, loveseat below the table facing the TV), closer to the owner's reference than A. Tight (0.35 m gaps), wing chair half off the rug, whole group pulled toward the TV wall.
- a-wide: valid but the group is packed into the top-left under the TV wall; the south half and east side stay empty (dead floor), no NEEDS_SECOND_ZONE fired. Likely a small-fix at best.
- a-narrow: L group (armchair + sofa) under the TV, sofa floats mid-room, lower half empty. Plausible for a 2.8 m wide room.
- a-balcony: compact U-open centred under the TV, balcony door clear, large rug overhanging the group by ~0.8 m. Plausible; rug oversized.
- a-irregular, a-partly-furnished: same pattern (group close to the TV wall, rest of the room empty).
- a-inward-door / a-outward-door (owner-rated direct-use): the sofa leaves the far wall and floats about 1.5 m from the table near the TV. Closer TV distance, but a regression risk against a direct-use rating.
- a-capture-1: the TV unit moves from the freestanding position on the north side to the west wall (the capture has no TV wall, so every wall is "current"); seating reorganised around it. Valid, large change, TV wall not kept.
- Fallback scenes (NO_SEATING): a-bedroom, a-small-bedroom, a-dining-office, a-cannot-fit unchanged from A.

Two scenes where the geometric gates pass but the owner may still reject (floating/dead-floor, rug overhang): a-wide, a-inward-door / a-outward-door. This is below the spec's "3 scenes" stop line only if the owner agrees; the owner should rate the sheet before step 2.
