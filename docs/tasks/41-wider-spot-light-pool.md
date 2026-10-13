# 41 — A wider, clearer spot light pool on the floor

Status: done (uncommitted on feature/editor). ClickUp: "Spot ışığının R'sini (etki yarıçapı) arttır" (`z8tj1hc2u1`).

Source: PR #6 manual test, step 6 (lighting). The spot lit only a small area of the floor.

## Cause

Under a 2.6–3 m ceiling, three values together made the pool small and faint:

- **Default cone half-angle:** 40°.
- **Soft edge (`SPOT_PENUMBRA`):** 0.4. The fully lit core was only 24° (60% of the cone), about 1.2 m radius on the
  floor. The rest faded out with no visible edge.
- **Gain:** 0.5. Half the chandelier's brightness, so even the core read as a smudge at night.

## Change (`packages/scene-engine/src/lighting.ts`)

| Value | Before | After |
| --- | --- | --- |
| `SPOT_DEFAULT_ANGLE_DEG` | 40° | 50° |
| `SPOT_PENUMBRA` | 0.4 | 0.25 |
| `FIXTURE_PROFILES.SPOT.gain` | 0.5 | 0.9 |
| `FIXTURE_PROFILES.SPOT.distance` | 6 m | 6 m (unchanged) |

- **Fully lit core:** now 37.5°, about 2.1 m radius under a 2.8 m ceiling (was about 1.2 m).
- **Cone edge:** about 3.3 m radius under a 2.8 m ceiling.
- **Brightness cap:** gain stays below the chandelier's (1.0).

Behaviour that does not change:

- **Range:** the cone is still 10–90°, and a per-spot angle the user has set is kept.
- **Default value only:** a spot saved without an angle override picks up the new 50° default.

## Tests

- **Unit test** (`lighting.test.ts`): a new test pins the core radius under 2.6 m and 3 m ceilings, that the 6 m range
  still reaches the floor at the cone edge, and that gain is above 0.5 and no higher than the chandelier's.
- **e2e** (`e2e/lighting.spec.ts`): the default angle the toolbar shows is now 50.

## Visual QA

Chrome, localhost, "Salon" template (5.4 × 4.2 m, 2.85 m ceiling), night mode.

- **Before:** a soft, small, dim patch under the spot.
- **After, at 50°:** the pool lights most of the floor and reaches the walls.
- **At 25°:** a sharp-edged, bright circle.

## Note for later

In a room this size, any angle from 40° to 50° fills the floor, so the pool has no visible edge. A clear circle with
an edge shows up below about 35°. The default can be lowered if the team prefers a tighter look.
