/**
 * LV-8i-0a: the live output of `resolveFixtureLights` is BYTE-IDENTICAL after the stage split. `__fixtures__/lightingBefore8i0TestKit.ts` is a
 * frozen copy of lighting.ts from before the split; both run on the same seeded random scenes (spots over the slot budget so they merge,
 * mixed explicit and legacy looks, OVAL/WASH with `cookieOptics` on and off, PANEL/LINEAR short and long on ceiling and wall, captured
 * lights over the cap / inside the beam guard / de-duped against default spots, both switches, `defaults` absent and present, desktop and
 * touch) and the outputs are compared as JSON strings (key order and stray `undefined` keys count).
 */
import { describe, expect, it } from 'vitest';
import * as before from './__fixtures__/lightingBefore8i0TestKit';
import * as after from './lighting';
import { kitFixtures, randomScene } from './renderLightsTestKit';

const SEEDS = 400;
const same = (a: unknown, b: unknown) => expect(JSON.stringify(a)).toBe(JSON.stringify(b));

describe('resolveFixtureLights after the LV-8i-0 stage split', () => {
  it('is byte-identical to the frozen pre-split copy on generated scenes', () => {
    const seen = { lights: 0, merged: 0, cookies: 0, captured: 0, area: 0, legacy: 0 };
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const { room, scene } = randomScene(seed);
      for (const tier of ['desktop', 'touch'] as const) {
        for (const cookieOptics of [false, true]) {
          for (const defaults of [undefined, { color: '#fff2d6', intensity: 6 }, { intensity: 3.5 }]) {
            const input = { room, scene, fixtures: kitFixtures, ...(defaults ? { defaults } : {}), ...(cookieOptics ? { cookieOptics } : {}) };
            const old = before.resolveFixtureLights({ ...input, budget: before.lightBudget(tier) });
            const now = after.resolveFixtureLights({ ...input, budget: after.lightBudget(tier) });
            same(now, old);
            if (tier === 'desktop' && cookieOptics && !defaults) {
              seen.lights += now.length;
              seen.merged += now.filter((l) => l.members).length;
              seen.cookies += now.filter((l) => l.cookie).length;
              seen.captured += now.filter((l) => l.captured).length;
              seen.area += now.filter((l) => l.area).length;
            }
          }
        }
        same(
          after.resolveFixtureLights({ room, scene, fixtures: kitFixtures, budget: after.lightBudget(tier), capturedLights: false }),
          before.resolveFixtureLights({ room, scene, fixtures: kitFixtures, budget: before.lightBudget(tier), capturedLights: false }),
        );
        same([...after.litFixtureIds({ room, scene, fixtures: kitFixtures, budget: after.lightBudget(tier) })], [...before.litFixtureIds({ room, scene, fixtures: kitFixtures, budget: before.lightBudget(tier) })]);
        same(
          after.emittingCapturedLightIds({ room, scene, fixtures: kitFixtures, budget: after.lightBudget(tier) }),
          before.emittingCapturedLightIds({ room, scene, fixtures: kitFixtures, budget: before.lightBudget(tier) }),
        );
      }
      for (const respectSwitches of [false, true])
        for (const freeSlots of [undefined, 0, 1, 3]) {
          const options = { respectSwitches, ...(freeSlots === undefined ? {} : { freeSlots }) };
          same(after.emittingCapturedLights({ room, scene }, options), before.emittingCapturedLights({ room, scene }, options));
        }
      seen.legacy += scene.lighting.fixtureItemId ? 1 : 0;
    }
    // The generator must reach the interesting paths, or the identity above proves little.
    expect(seen.lights).toBeGreaterThan(500);
    expect(seen.merged).toBeGreaterThan(20);
    expect(seen.cookies).toBeGreaterThan(10);
    expect(seen.captured).toBeGreaterThan(20);
    expect(seen.area).toBeGreaterThan(20);
    expect(seen.legacy).toBeGreaterThan(10);
  });
});
