# AI-29 step 1c results (bench arms A / B / C)

Run: `ai29-step1c-r5`. Offline scripted FakeAi, real pipeline, 25 scenes + D2 paired intents. No live calls, no DB.
Arms: **A** = HEAD, flag off. **B** = `AI_SEATING_GROUPS=1`, generator off (ghost fix only). **C** = flag on, generator on.
Reproduce: `cd apps/api && pnpm exec tsx`-equivalent: `TSX_TSCONFIG_PATH=test/placement-bench/tsconfig.json node --import tsx test/placement-bench/arms.ts --run-id ai29-step1c-r5`.
Sketch sheet for the owner (C results, 3-way rating control): `out/placement-bench/ai29-step1c-r5/index.html`.

## Summary

| Arm | Mandatory pass | New validator BLOCKs (sum) | coffeeOutsideComfort (living) | noGoodFocalSeat (living) | Product/count violations |
|---|---:|---:|---:|---:|---:|
| A | 22/25 | 0 | 6 | 6 | 0 |
| B | 23/25 | 0 | 6 | 6 | 0 |
| C | 22/25 | 0 | 7 | 0 | 0 |

Living scenes: 17 (A-flow 9, B-flow 8). B-flow scenes are FULL_ROOM: the group logic is a rearrange feature (PLACE_ONLY + allowMoveManual) and does not run there, so arms B/C equal A for them (step 2 covers FULL_ROOM).

- coffeeOutsideComfort, living scenes: A: a-owner, a-wide, b-owner, b-narrow, b-partly-furnished, a-capture-1 | B: a-owner, a-wide, b-owner, b-narrow, b-partly-furnished, a-capture-1 | C: a-owner, a-wide, a-balcony, b-owner, b-narrow, b-partly-furnished, a-capture-1
- noGoodFocalSeat, living scenes: A: a-owner, a-narrow, a-wide, a-partly-furnished, a-balcony, a-capture-1 | B: a-owner, a-narrow, a-wide, a-partly-furnished, a-balcony, a-capture-1 | C: none

## Fallback rate (arm C, generator decision)

- A-flow living scenes (eligible): 9; committed 6; ALREADY_GOOD (existing layout kept, arm A result) 3; fallback 0 = 0%.
- All 17 living scenes (B-flow counted as fallback because the group logic is out of scope there): 8/17 = 47%.
- Reasons: none.

## Per-scene, arm C (flag on with generator)

| Scene | Mandatory | Validator BLOCK / WARNING | Seating decision (fallback reason) | TV wall kept | Items moved | Placed | Path m | Coffee gaps m | Seat TV gap/angle | Flags (x coffee, F focal) |
|---|---|---|---|---|---|---:|---:|---|---|---|
| a-owner | PASS | - / - | COMMITTED | yes | 5/7 | 1.00 | 0.9 | 0.35, 0.7, 0.86 | loveseat:3.18m/0° loveseat:3.24m/0° | x |
| a-narrow | PASS | - / - | COMMITTED | yes | 3/4 | 1.00 | 0.9 | 0.35, 0.35 | item-1:2.55m/11° |  |
| a-wide | PASS | - / - | COMMITTED | yes | 5/6 | 1.00 | 0.9 | 0.7, 0.35, 0.7 | item-2:2.57m/0° | x |
| a-bedroom | PASS | - / - | FALLBACK NO_SEATING | n/a | 3/4 | 1.00 | 0.9 | - | - |  |
| a-small-bedroom | FAIL (proposalProduced) | - / - | FALLBACK NO_SEATING | n/a | 0/3 | 0.00 | 0.7 | - | - |  |
| a-dining-office | PASS | - / - | FALLBACK NO_SEATING | n/a | 6/6 | 1.00 | 0.9 | - | - |  |
| a-partly-furnished | PASS | - / - | COMMITTED | yes | 4/5 | 1.00 | 0.9 | 0.35, 0.35 | item-1:2.32m/0° |  |
| a-irregular | PASS | - / - | ALREADY_GOOD ALREADY_GOOD | yes | 5/5 | 1.00 | 0.9 | 0.45, 0.45 | item-1:1.64m/0° |  |
| a-balcony | PASS | - / - | COMMITTED | yes | 4/5 | 1.00 | 0.9 | 0.35, 1.2 | item-1:2.55m/0° | x |
| a-inward-door | PASS | - / - | ALREADY_GOOD ALREADY_GOOD | yes | 1/3 | 1.00 | 0.9 | 0.45 | item-1:3.14m/0° |  |
| a-outward-door | PASS | - / - | ALREADY_GOOD ALREADY_GOOD | yes | 1/3 | 1.00 | 0.9 | 0.45 | item-1:3.14m/0° |  |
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
| a-capture-1 | PASS | - / - | COMMITTED | NO | 23/23 | 1.00 | 0.9 | 0.35, 0.83, 0.86 | ai-b3194c871a-p1:2.18m/0° ai-b3194c871a-p1:2.24m/0° | x |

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

- a-owner: A moved [loveseat,coffee,wing,sofa,rug] coffee 0.17/0.45/0.53; B moved [loveseat,coffee,wing,sofa,rug] coffee 0.17/0.45/0.53; C moved [loveseat,coffee,wing,sofa,rug] coffee 0.35/0.7/0.86 (COMMITTED)
- a-narrow: A moved [item-2,item-3,item-4] coffee 0.45/0.45; B moved [item-2,item-3,item-4] coffee 0.45/0.45; C moved [item-1,item-2,item-3] coffee 0.35/0.35 (COMMITTED)
- a-wide: A moved [item-2,item-3,item-4,item-6] coffee 0.45/0.81/0.45; B moved [item-2,item-3,item-4,item-6] coffee 0.45/0.81/0.45; C moved [item-1,item-2,item-3,item-4,item-6] coffee 0.7/0.35/0.7 (COMMITTED)
- a-small-bedroom: A moved [] coffee -; B moved [item-1,item-2,item-3] coffee -; C moved [] coffee - (FALLBACK)
- a-partly-furnished: A moved [item-2,item-3,item-5] coffee 0.45/0.45; B moved [item-2,item-3,item-5] coffee 0.45/0.45; C moved [item-1,item-2,item-3,item-5] coffee 0.35/0.35 (COMMITTED)
- a-balcony: A moved [item-1,item-2,item-3,item-5] coffee 0.45/0.45; B moved [item-1,item-2,item-3,item-5] coffee 0.45/0.45; C moved [item-1,item-2,item-3,item-5] coffee 0.35/1.2 (COMMITTED)
- a-capture-1: A moved [2cec1262-c5d9-49b3-b194-7284438ef063-ds00,2cec1262-c5d9-49b3-b194-7284438ef063-ds01,2cec1262-c5d9-49b3-b194-7284438ef063-ds02,2cec1262-c5d9-49b3-b194-7284438ef063-ds03,2cec1262-c5d9-49b3-b194-7284438ef063-ds04,2cec1262-c5d9-49b3-b194-7284438ef063-ds05,2cec1262-c5d9-49b3-b194-7284438ef063-ds06,2cec1262-c5d9-49b3-b194-7284438ef063-ds07,2cec1262-c5d9-49b3-b194-7284438ef063-ds08,2cec1262-c5d9-49b3-b194-7284438ef063-ds09,2cec1262-c5d9-49b3-b194-7284438ef063-ds10,2cec1262-c5d9-49b3-b194-7284438ef063-ds11,2cec1262-c5d9-49b3-b194-7284438ef063-ds12,2cec1262-c5d9-49b3-b194-7284438ef063-ds13,2cec1262-c5d9-49b3-b194-7284438ef063-ds14,2cec1262-c5d9-49b3-b194-7284438ef063-ds15,ai-b3194c871a-p1,ai-b3194c871a-p3,ai-b3194c871a-p2,ai-c43654b4fe-s2,ai-c43654b4fe-s3,ai-c43654b4fe-s1,ai-c43654b4fe-s5] coffee 0.92/0.45/0.18; B moved [2cec1262-c5d9-49b3-b194-7284438ef063-ds00,2cec1262-c5d9-49b3-b194-7284438ef063-ds01,2cec1262-c5d9-49b3-b194-7284438ef063-ds02,2cec1262-c5d9-49b3-b194-7284438ef063-ds03,2cec1262-c5d9-49b3-b194-7284438ef063-ds04,2cec1262-c5d9-49b3-b194-7284438ef063-ds05,2cec1262-c5d9-49b3-b194-7284438ef063-ds06,2cec1262-c5d9-49b3-b194-7284438ef063-ds07,2cec1262-c5d9-49b3-b194-7284438ef063-ds08,2cec1262-c5d9-49b3-b194-7284438ef063-ds09,2cec1262-c5d9-49b3-b194-7284438ef063-ds10,2cec1262-c5d9-49b3-b194-7284438ef063-ds11,2cec1262-c5d9-49b3-b194-7284438ef063-ds12,2cec1262-c5d9-49b3-b194-7284438ef063-ds13,2cec1262-c5d9-49b3-b194-7284438ef063-ds14,2cec1262-c5d9-49b3-b194-7284438ef063-ds15,ai-b3194c871a-p1,ai-b3194c871a-p3,ai-b3194c871a-p2,ai-c43654b4fe-s2,ai-c43654b4fe-s3,ai-c43654b4fe-s1,ai-c43654b4fe-s5] coffee 2.41/0.45/0.09; C moved [2cec1262-c5d9-49b3-b194-7284438ef063-ds00,2cec1262-c5d9-49b3-b194-7284438ef063-ds01,2cec1262-c5d9-49b3-b194-7284438ef063-ds02,2cec1262-c5d9-49b3-b194-7284438ef063-ds03,2cec1262-c5d9-49b3-b194-7284438ef063-ds04,2cec1262-c5d9-49b3-b194-7284438ef063-ds05,2cec1262-c5d9-49b3-b194-7284438ef063-ds06,2cec1262-c5d9-49b3-b194-7284438ef063-ds07,2cec1262-c5d9-49b3-b194-7284438ef063-ds08,2cec1262-c5d9-49b3-b194-7284438ef063-ds09,2cec1262-c5d9-49b3-b194-7284438ef063-ds10,2cec1262-c5d9-49b3-b194-7284438ef063-ds11,2cec1262-c5d9-49b3-b194-7284438ef063-ds12,2cec1262-c5d9-49b3-b194-7284438ef063-ds13,2cec1262-c5d9-49b3-b194-7284438ef063-ds14,2cec1262-c5d9-49b3-b194-7284438ef063-ds15,ai-b3194c871a-p1,ai-b3194c871a-p3,ai-b3194c871a-p2,ai-c43654b4fe-s2,ai-c43654b4fe-s3,ai-c43654b4fe-s1,ai-c43654b4fe-s5] coffee 0.35/0.83/0.86 (COMMITTED)

## Scenes that passed the mandatory checks in A (direct-use candidates; owner ratings are in AI-28-F0-ratings-owner.json) and whether C changed their layout

- a-owner: CHANGED
- a-narrow: CHANGED
- a-wide: CHANGED
- a-bedroom: unchanged (identical item poses)
- a-dining-office: unchanged (identical item poses)
- a-partly-furnished: CHANGED
- a-irregular: unchanged (identical item poses)
- a-balcony: CHANGED
- a-inward-door: unchanged (identical item poses)
- a-outward-door: unchanged (identical item poses)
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
- a-irregular: unchanged (identical item poses)
- a-inward-door: unchanged (identical item poses)
- a-outward-door: unchanged (identical item poses)
- b-narrow: unchanged (identical item poses)
- b-bedroom: unchanged (identical item poses)
- b-small-bedroom: unchanged (identical item poses)
- b-irregular: unchanged (identical item poses)
- b-inward-door: unchanged (identical item poses)
- b-outward-door: unchanged (identical item poses)

Changed: none (0/10). A changed layout is a risk, not an improvement.

## The 4 unusable A-flow living scenes under arm C (must change)

- a-owner: changed (COMMITTED)
- a-wide: changed (COMMITTED)
- a-capture-1: changed (COMMITTED)
- a-balcony: changed (COMMITTED)

Changed: 4/4.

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
| a-owner | tv | C | COMMITTED | 1.73 / 57 | 39 | 0.35, 0.70, 0.86 | PASS | - |
| a-owner | conversation | C | COMMITTED | 0.35 / 60 | 31 | 0.70, 0.35, 0.50 | PASS | - |
| a-narrow | tv | C | COMMITTED | 2.55 / 11 | 52 | 0.35, 0.35 | PASS | - |
| a-narrow | conversation | C | FALLBACK REST_SOLVE_BASELINE_BLOCKED | 1.26 / 162 | 0 | 0.21, 0.45 | PASS | - |
| a-wide | tv | C | COMMITTED | 0.99 / 51 | 37 | 0.70, 0.35, 0.70 | PASS | - |
| a-wide | conversation | C | COMMITTED | 1.43 / 57 | 37 | 0.70, 0.35, 0.63 | PASS | - |

Direction check (arm C):
- a-owner: layouts differ; tv main-seat angle 57 (tv) vs 60 (conv) -> tv-intent better: true; mean seat-pair angle 39 (tv) vs 31 (conv) -> conversation better: true
- a-wide: layouts differ; tv main-seat angle 51 (tv) vs 57 (conv) -> tv-intent better: true; mean seat-pair angle 37 (tv) vs 37 (conv) -> conversation better: false
- a-narrow: layouts differ; tv main-seat angle 11 (tv) vs 162 (conv) -> tv-intent better: true; mean seat-pair angle 52 (tv) vs 0 (conv) -> conversation better: true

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
  "runId": "ai29-step1c-r5",
  "gitHead": "f5a711b2888da297627af4b1790b1cb74a355d16",
  "capturedAt": "2026-11-11T22:25:32.714Z",
  "arms": {
    "A": "flag off",
    "B": "AI_SEATING_GROUPS=1 AI_SEATING_GENERATOR=0",
    "C": "AI_SEATING_GROUPS=1"
  },
  "scenes": 25
}
```

## What changed from r4 to r5 (step 1c refinement)

1. **ALREADY_GOOD gate** (`seating-group.ts`, `pipeline.ts`). Before committing a generated group the pipeline runs today's solver once (the arm A result) and scores two existing layouts with `evaluateSeatingLayout` (same cost terms, same `validateScene` + walkway raster): the INPUT scene and the SOLVER result. If either is valid and its cost is within `ALREADY_GOOD_MARGIN` (5 points) of the best generated candidate, the arm A result is returned unchanged (outcome `ALREADY_GOOD`, trace field `gate` with both evaluations). Existing layouts are judged, not rejected, for a seat facing neither table nor TV (+2.5) and a rug that breaks the new rug rule (+3); a generated group can never contain either. Other group gates (seat overlap, seat closer than 0.3 m to the table, no seat within 30 deg of the TV) stay hard: such a layout is "not evaluable" and is regenerated. The solver result is scored too because the owner's direct-use ratings (a-irregular) are for the solver OUTPUT, whose input is poor (cost 25.9 vs best 8.0).
2. **Rug** (generator): hard rule for generated groups: rug no larger than seats+table bounding box + 0.3 m in either dimension, no side sticking out more than 0.45 m, and never reaching more than 0.35 m into a seat from its front edge. When the inventory's rug is too big for compact groups they are rejected (a-owner: no 0.35 m-gap group exists, the family keeps 0.7 m+ gaps); the generator test that wanted compact groups now uses an inventory without the rug.
3. **TV distance / centring** (generator): inside the rulebook band 1.5-2.5 x diagonal the cost now has a slope towards 2.0 x diagonal (1.5 points per diagonal; weighted by the intent), plus a `centring` term (0.8 per m of difference between the air in front of the group and behind it beyond 0.5 m, capped at 2, only when the free depth is under 6.5 m). The TV axis weight went from 3 to 5 points per m.
4. **Intents**: conversation weights tv 0.2 (was 0.3), facing 2 (1.5), perp 1 (0.9), axis 0.2 (0.5), tvGap 0.2 (0.3).

### Calibration of the margin (not tuned per scene)

Cost of the existing layout minus the best generated candidate (the smaller of input and solver evaluation; "n/e" = not evaluable because a hard group gate fails, the layout is regenerated):

| Scene | Rating | input | solver | decision |
|---|---|---:|---:|---|
| a-irregular | direct-use | +17.9 | -2.0 | ALREADY_GOOD |
| a-inward-door | direct-use | +4.2 | +3.3 | ALREADY_GOOD |
| a-outward-door | direct-use | +4.2 | +3.3 | ALREADY_GOOD |
| a-partly-furnished | small-fix | +13.5 | +6.5 | generated |
| a-narrow | small-fix | +11.5 | n/e | generated |
| a-balcony | unusable | +10.1 | n/e | generated |
| a-wide | unusable | +51.3 | +24.1 | generated |
| a-owner, a-capture-1 | unusable | n/e | n/e | generated |

The three direct-use A-flow scenes need a margin above 3.3; the nearest scene that must change with an evaluable layout is a-balcony at +10.1 (a-partly-furnished, small-fix, +6.5). The margin 5 is one "serious defect" in the generator's cost scale (header: 1 point mild, >= 5 serious), inside the gap 3.3 to 6.5, rounded, one value for all scenes. The other 6 direct-use scenes (a-small-bedroom and the b-flow scenes) never reach the generator (NO_SEATING or FULL_ROOM), so they are identical to A by construction. The margin is a weak spot: the cost model gives the owner-approved a-inward-door +3.3 against a compact alternative the owner dislikes; any new rated scene should be added to this table before the margin is trusted.

### D (paired intents)

a-owner splits again (tv: main seat 1.73 m from the TV, mean seat-pair facing angle 39 deg; conversation: 31 deg). a-wide: layouts differ (tv main-seat angle 51 vs 57) but mutual facing is equal (37 deg both): the two sofas and the chair face each other at 2.4-2.5 m in every feasible candidate, which already is the middle of the 2.1-3.0 m ideal, so conversation weights cannot tighten the group without leaving the band (the rug rule forbids a tighter group around this rug). Documented, not forced. a-narrow (one sofa, one armchair): tv layout kept, conversation intent commits a generated group whose rest-solve is baseline-blocked, so it falls back to arm A (REST_SOLVE_BASELINE_BLOCKED); it does not produce a second distinct generated layout.

## Visual verdict r5 (arm C sketches via Playwright screenshots of `out/placement-bench/ai29-step1c-r5/index.html`)

Written by the implementing agent; honest, not an owner rating.

- a-owner: U-open (sofa on the left wall, loveseat below the table facing the TV, wing chair right), group about 3.2 m from the TV, horizontally centred in the room and clear of the window. Rug under all three, loveseat on the rug's front edge. The south third of the room is empty; the TV (diagonal 1.07 m) limits the viewing distance, so the group cannot move south without leaving the rulebook band. Coffee gaps 0.35 / 0.7 / 0.86: flagged `x`.
- a-wide: group centred under the TV, rug under table and the seat fronts, no more overlap of the rug and a sofa body beyond the front legs. The lower 40 % of the 6.8 x 6 m room stays empty (same TV limit); NEEDS_SECOND_ZONE did not fire (unused depth under 4.5 m). Coffee gaps 0.7 / 0.35 / 0.7: flagged `x`.
- a-narrow: armchair + sofa L under the TV, sofa floating mid-room 2.5 m from the TV, lower half of the 2.8 x 6 m room empty. Plausible, not exciting.
- a-partly-furnished: floating sofa group centred under the TV with the floor lamp beside the table; lower 40 % empty; no rug in this inventory.
- a-balcony: group centred under the TV, balcony door clear. The rug now satisfies the size rule but sits towards the TV (about 0.45 m beyond the table on the TV side, 0.3 m beyond the sofa and 0.4 m on the left): still looks a bit large for the group. Armchair gap 1.2 m (flagged `x`) because the rug rule forbids a tighter one.
- a-irregular, a-inward-door, a-outward-door: ALREADY_GOOD, byte-identical to arm A: the sofa stays on the far wall, no big empty area created by the generator. The a-irregular arm A layout has its own quirks (rug under the sofa fully, group squeezed into the right lobe of the L), unchanged from what the owner rated.
- a-capture-1: TV unit moves to the south wall (capture has no TV wall, so every wall counts as current), sofa and wing chair around a centred table 2.2 m from the TV; valid and large change; the sketch shows the ceiling spots overlapping the labels of the sofa (a drawing artefact of the sheet, not placement). TV wall not kept: owner should judge.
- Fallback scenes (NO_SEATING): a-bedroom, a-small-bedroom, a-dining-office, a-cannot-fit unchanged from A.
- Ugly leftovers: dead floor behind the group in a-owner, a-wide, a-narrow, a-partly-furnished (TV-size limited); coffeeOutsideComfort rose from 5 (r4) to 7 in the living summary (A-flow scenes flagged: 2 in r4, 4 in r5: a-owner, a-wide, a-balcony, a-capture-1; the b-* flags are baseline and untouched) because the rug rule and the mid-band slope prefer wider seat-to-table gaps than 0.35-0.5 m; the 0.35 m group of r4 had a rug that overhung.
- Cost: every committed attempt now runs today's solver once more (the gate needs its result), i.e. one extra relations (A5) model call per committed rearrange; the other cases already ran it on fallback.

## r4 (previous run, kept for comparison)

Run `ai29-step1c-r4` (commit f5a711b2, before the gate / rug / centring changes).

## Summary

| Arm | Mandatory pass | New validator BLOCKs (sum) | coffeeOutsideComfort (living) | noGoodFocalSeat (living) | Product/count violations |
|---|---:|---:|---:|---:|---:|
| A | 22/25 | 0 | 6 | 6 | 0 |
| B | 23/25 | 0 | 6 | 6 | 0 |
| C | 22/25 | 0 | 5 | 0 | 0 |

Living scenes: 17 (A-flow 9, B-flow 8). B-flow scenes are FULL_ROOM: the group logic is a rearrange feature (PLACE_ONLY + allowMoveManual) and does not run there, so arms B/C equal A for them (step 2 covers FULL_ROOM).

- coffeeOutsideComfort, living scenes: A: a-owner, a-wide, b-owner, b-narrow, b-partly-furnished, a-capture-1 | B: a-owner, a-wide, b-owner, b-narrow, b-partly-furnished, a-capture-1 | C: a-owner, a-wide, b-owner, b-narrow, b-partly-furnished
- noGoodFocalSeat, living scenes: A: a-owner, a-narrow, a-wide, a-partly-furnished, a-balcony, a-capture-1 | B: a-owner, a-narrow, a-wide, a-partly-furnished, a-balcony, a-capture-1 | C: none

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

## r6 (run `ai29-step1c-r6`): window-front cost term

Same change as step 2 r2 (see `AI-29-step2-results.md`, section r2): soft `windowBlock` cost in the generator and in `evaluateSeatingLayout`, gate rule for seats blocking a window, metric `windowBlockedSeats`. HEAD for r6 also contains the step 2 wiring, so the B-flow (FULL_ROOM) rows differ from r5 because of step 2, not because of this term.

| Arm / run | Mandatory | BLOCKs | coffeeOutsideComfort (living) | noGoodFocalSeat (living) | windowBlockedSeats |
|---|---:|---:|---:|---|---|
| C r5 | 22/25 | 0 | 7 | 0 | 4 (a-owner, a-narrow, a-capture-1, b-wide; measured afterwards) |
| A r6 (flag off) | 22/25 | 0 | 6 | 6 | 1 (b-wide) |
| B r6 | 23/25 | 0 | 6 | 6 | 1 (b-wide) |
| C r6 | 22/25 | 0 | 6 | 2 (a-narrow, b-narrow) | 0 |

- Flag off is byte-identical to the stored F0 baseline (25/25 compared).
- A-flow scenes that changed vs r5 (arm C): a-owner (blocked seat 1 -> 0), a-capture-1 (blocked seat 1 -> 0) and a-narrow. All other A-flow scenes have identical poses, including the owner-rated direct-use a-small-bedroom, a-irregular, a-inward-door, a-outward-door.
- **a-narrow regressed**: r5 COMMITTED (coffee gaps 0.35 / 0.35, seat-to-TV 2.55 m / 11 deg, one seat blocked 1) is now FALLBACK `REST_SOLVE_BASELINE_BLOCKED`: the new top candidate (windowBlock 0.32, i.e. it clips the window edge) cannot be completed by the rest-solve, and the pipeline falls back to today's path (seat-to-TV 4.70 m, `noGoodFocalSeat`). The pipeline only tries the best candidate; trying the next candidate on a blocked rest-solve would likely fix it but is not part of this change. A-flow fallback rate is now 1/9 = 11%.
- The B-flow scenes that differ from r5 (b-owner, b-narrow, b-wide, b-partly-furnished) are the step 2 results; the b-wide blocked seat of r5 is gone because step 2 handles it.
- Rating sheet: `out/placement-bench/ai29-step1c-r6/index.html`.

## r7 (run `ai29-step1c-r7`): try the next candidate when the rest-solve fails

Change: when the rest-solve of the committed candidate is `BASELINE_BLOCKED`, `INVALID_INPUT` or loses a moved item, the pipeline tries the next feasible candidate in rank order, 3 candidates in total (same reason codes, no per-scene tuning), in both `arrangeAndSolve` (rearrange) and `arrangeFullRoom`. Only after all tried candidates fail does it fall back to today's path (fallback reason = the first candidate's reason). `planSeatingGroup` exposes the next candidates' items as `alternatives` (rank 2, 3); the trace record gets `committedRank` and `attempts` (`[{rank, reason?}]`, skipped ones carry the reason). Flag off: nothing of this runs. Cost: every extra attempt is one more rest-solve with its relations (A5) call, so at most 2 extra A5 calls per proposal (cap 3 attempts; a blocked attempt in the rearrange wrapper already re-solved once with the other moved items removed, so the worst case is 6 solver runs instead of 2, only in the failing case). In the bench only a-narrow needed an extra attempt.

| Arm / run | Mandatory | BLOCKs | coffeeOutsideComfort (living) | noGoodFocalSeat (living) | windowBlockedSeats |
|---|---:|---:|---:|---|---|
| A r7 (flag off) | 22/25 | 0 | 6 | 6 | 1 (b-wide) |
| B r7 | 23/25 | 0 | 6 | 6 | 1 (b-wide) |
| C r7 | 22/25 | 0 | 6 | 1 (b-narrow) | 1 (a-narrow) |

- Flag off is byte-identical to the stored F0 baseline (25/25 compared, no differences). Arm C is deterministic.
- Changed vs r6 (arm C): only **a-narrow**. All 24 other scenes have identical item poses.
- Fallback rate (A-flow living, arm C): 0 of 9 FALLBACK (r6: 1/9 = 11%). a-narrow is now COMMITTED with `committedRank = 2`, attempts `[{1, REST_SOLVE_BASELINE_BLOCKED}, {2}]`. Every other COMMITTED scene commits rank 1.
- a-narrow (screenshot of `out/placement-bench/ai29-step1c-r7/index.html`): sofa centred in the room facing the TV unit, coffee table north of it, berjer on the window (east) wall side. Coffee gaps 0.35 / 0.35, seat-to-TV 3.3 m / 9 deg (r6 fallback 4.70 m, r5 2.55 m), `noGoodFocalSeat` no longer fires (r6: fired). Rank 2 has the same windowBlock cost as rank 1 (0.317, a clip of the window edge), and the bench metric `windowBlockedSeats` counts the berjer as overlapping the window span: 1 blocked seat, as in r5, 0 in r6 only because r6 fell back. So windowBlockedSeats C goes 0 -> 1 through this scene; the owner should judge whether the berjer at the window is acceptable.
- Mandatory unchanged (22/25, the same 3 scenes as r6). Rating sheet: `out/placement-bench/ai29-step1c-r7/index.html`.
- Tests: `test/placement-bench/seating-attempts.spec.ts` (candidate 2 used when candidate 1's rest-solve is blocked, fallback only after 3 failures, for rearrange and FULL_ROOM, through the real pipeline with the solver step forced), `src/ai/propose/seating-gate.spec.ts` (windowBlock >= 3 is not ALREADY_GOOD while the best candidate has less; decided by cost when every candidate blocks).
