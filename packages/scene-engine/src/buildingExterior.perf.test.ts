import { describe, expect, it } from 'vitest';
import { balconies } from './envelopeBalconies';
import { envelopeMeshes } from './envelopeMeshes';
import { buildBuildingRoofs, resolveBuildingRoofSettings } from './envelopeRoof';
import { buildBuildingEnvelope, type BuildingExteriorSettings, type BuildingFacadeBody } from './buildingExterior';
import { SYNTHETIC_NOISE_HEAVY, SYNTHETIC_NOISE_ROOMS, syntheticBuildingRooms } from './buildingSynthetic';
import { perfBudget } from './testing/perfBudget';

/**
 * P3-8e S1 performance (client compute, option A of Rev 2): adapter + `buildBuildingEnvelope` + roofs + balconies + `envelopeMeshes` (LOW) on the
 * synthetic blocks. Best of 5 after a warm-up, on a fresh copy of the body. Gate (desktop): 400 ms for 6 storeys x 4 units (24 flats). The 50 homes x 30
 * rooms case is REPORT ONLY (the spec does not claim it fits; if it does not, the envelope moves to the API: option B).
 */
const bestOf = (make: () => BuildingFacadeBody, fn: (b: BuildingFacadeBody) => unknown, runs = 5): number => {
  fn(make());
  let best = Infinity;
  for (let i = 0; i < runs; i++) {
    const b = make();
    const t0 = performance.now();
    fn(b);
    best = Math.min(best, performance.now() - t0);
  }
  return best;
};

const whole = (settings: BuildingExteriorSettings) => (b: BuildingFacadeBody) => {
  const r = buildBuildingEnvelope(b, settings);
  const env = r.envelope!;
  const roofs = buildBuildingRoofs(env, resolveBuildingRoofSettings(null));
  const bal = balconies(r.dollhouse.input, env, { floorAboveGround: env.floorAboveGround });
  return envelopeMeshes(env, bal, roofs, null, 'LOW');
};

describe('building exterior: build time on the synthetic generator', () => {
  const block = () => syntheticBuildingRooms({ levels: 6, unitsPerLevel: 4, roomsPerUnit: 6, seed: 1 });

  it('24 flats (6 storeys x 4 units, 6 rooms each): the whole chain stays under the desktop gate of 400 ms', () => {
    const ask = bestOf(block, whole({ wallThickness: 0.3 }));
    const all = bestOf(block, whole({ wallThickness: 0.3, doorsDefault: 'BALCONY' }));
    console.info(`[perf] straight rows only: 24 flats, 144 rooms: ASK ${ask.toFixed(0)} ms, doorsDefault BALCONY (two envelope passes) ${all.toFixed(0)} ms`);
    expect(ask, `best of 5 = ${ask.toFixed(1)} ms`).toBeLessThan(perfBudget(400));
    expect(all, `best of 5 = ${all.toFixed(1)} ms`).toBeLessThan(perfBudget(400));
  });

  it('24 flats as scanned (12 cm partition walls, +-2 cm / +-0.1 deg unit placement, rooms +-0.3 deg) and HEAVY noise (+-4 cm / +-0.2 deg units, rooms +-0.5 deg, 1 cm corners): the same gate', () => {
    const real = () => syntheticBuildingRooms({ levels: 6, unitsPerLevel: 4, roomsPerUnit: 6, seed: 1, noise: SYNTHETIC_NOISE_ROOMS });
    const heavy = () => syntheticBuildingRooms({ levels: 6, unitsPerLevel: 4, roomsPerUnit: 6, seed: 1, noise: SYNTHETIC_NOISE_HEAVY });
    const a = bestOf(real, whole({ wallThickness: 0.3 }));
    const b = bestOf(heavy, whole({ wallThickness: 0.3 }));
    console.info(`[perf] noisy 24 flats: rooms +-0.3 deg ${a.toFixed(0)} ms, heavy ${b.toFixed(0)} ms`);
    expect(a, `best of 5 = ${a.toFixed(1)} ms`).toBeLessThan(perfBudget(400));
    expect(b, `best of 5 = ${b.toFixed(1)} ms`).toBeLessThan(perfBudget(400));
  });

  it('a harder 27-flat block: staggered units (notches everywhere) and a 3-storey wing beside the 6-storey rows: the same gate', () => {
    const stepped = () => syntheticBuildingRooms({ levels: 6, unitsPerLevel: 5, roomsPerUnit: 6, seed: 1, stagger: true, wingLevels: 3 });
    expect(stepped().units).toHaveLength(6 * 4 + 3);
    let cold: number;
    {
      const b = stepped();
      const t0 = performance.now();
      whole({ wallThickness: 0.3, doorsDefault: 'BALCONY' })(b);
      cold = performance.now() - t0;
    }
    const t = bestOf(stepped, whole({ wallThickness: 0.3, doorsDefault: 'BALCONY' }));
    console.info(`[perf] 27 flats staggered with a low wing: cold first call ${cold.toFixed(0)} ms, best of 5 ${t.toFixed(0)} ms (two envelope passes)`);
    expect(t, `best of 5 = ${t.toFixed(1)} ms`).toBeLessThan(perfBudget(400));
  });

  it('50 homes x 30 rooms (10 storeys x 5 units, 1500 rooms): measured and reported, not gated', () => {
    const big = () => syntheticBuildingRooms({ levels: 10, unitsPerLevel: 5, roomsPerUnit: 30, seed: 2 });
    const t = bestOf(big, whole({ wallThickness: 0.3 }), 2);
    const bigHeavy = () => syntheticBuildingRooms({ levels: 10, unitsPerLevel: 5, roomsPerUnit: 30, seed: 2, noise: SYNTHETIC_NOISE_HEAVY });
    const th = bestOf(bigHeavy, whole({ wallThickness: 0.3 }), 2);
    console.info(`[perf] 50 homes x 30 rooms (1500 rooms): exact ${t.toFixed(0)} ms, heavy noise ${th.toFixed(0)} ms (best of 2, report only)`);
    expect(Number.isFinite(th)).toBe(true);
    expect(Number.isFinite(t)).toBe(true);
  }, 120_000);
});
