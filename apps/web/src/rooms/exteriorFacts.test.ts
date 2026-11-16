import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as Engine from '@keyif/scene-engine';
import { buildEnvelope } from '@keyif/scene-engine';
import type { HomeExterior } from '@keyif/scene-schema';
import evimFixture from '../../../../packages/scene-engine/src/__fixtures__/evimStairHome.json';
import { analyseExterior } from './exteriorFacts';
import type { HomeDetail } from './homes.api';

const engine = vi.hoisted(() => ({ throws: false, calls: 0 }));
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof Engine>();
  return {
    ...actual,
    buildEnvelope: (...a: Parameters<typeof actual.buildEnvelope>) => {
      engine.calls++;
      if (engine.throws) throw new Error('boom');
      return actual.buildEnvelope(...a);
    },
  };
});
afterEach(() => { engine.throws = false; engine.calls = 0; vi.restoreAllMocks(); });

const EVIM = { ...(evimFixture as unknown as HomeDetail), id: 'h-evim', name: 'Evim', customName: null, createdAt: '', updatedAt: '2026-11-15T00:00:00Z' } as HomeDetail;
// The three doors of the owner's upper room that open to the outside of the closed outline with nothing scanned behind them (engine order).
const DOORS = ['4d7b2406-19e4-460d-983b-0e296f5d4634', '37db96db-a1e6-4565-ac87-5edcca275292', '4334d2f6-a8ad-44e1-b42a-05ec1c6aad14'];

describe('analyseExterior on the Evim fixture', () => {
  it('lists the three undecided doors, with the scan width, and no answer', () => {
    const f = analyseExterior(EVIM, null)!;
    expect(f).not.toBeNull();
    expect(f.doors.map((d) => d.openingId)).toEqual(DOORS);
    expect(f.doors.every((d) => d.answer === null)).toBe(true);
    expect(f.doors.every((d) => d.spaceId === '01a1920f-e666-7352-adb6-269f613f77b6')).toBe(true);
    expect(f.doors.map((d) => d.width.toFixed(2))).toEqual(['0.84', '0.71', '0.76']);
    expect(f.stale).toEqual([]);
    expect(f.thickness).toEqual({ value: 0.3, source: 'DEFAULT' });
    expect(f.refusal).toBeNull(); // the notched upper level gets a winged gable now
  });

  it('keeps answered doors in the list (all three kinds of answer), in the same order, and the engine agrees nothing is stale', () => {
    const ex: HomeExterior = { v: 1, doors: { [DOORS[0]!]: 'BALCONY', [DOORS[1]!]: 'UNSCANNED_ROOM', [DOORS[2]!]: 'EXTERIOR_DOOR' } };
    const f = analyseExterior(EVIM, ex)!;
    expect(f.doors.map((d) => [d.openingId, d.answer])).toEqual([[DOORS[0], 'BALCONY'], [DOORS[1], 'UNSCANNED_ROOM'], [DOORS[2], 'EXTERIOR_DOOR']]);
    expect(f.stale).toEqual([]);
    expect(buildEnvelope(EVIM, { doorAnswers: ex.doors }).staleDoorAnswers).toEqual([]);
  });

  it('names the answers that no longer apply (no such opening, a value the engine does not know) exactly as the engine does', () => {
    const doors = { [DOORS[0]!]: 'BALCONY', gone: 'BALCONY', 'not-a-door': 'EXTERIOR_DOOR' } as unknown as HomeExterior['doors'];
    const f = analyseExterior(EVIM, { v: 1, doors })!;
    expect(f.stale).toEqual(['gone', 'not-a-door']);
    expect(f.stale).toEqual(buildEnvelope(EVIM, { doorAnswers: doors }).staleDoorAnswers);
    // the stale keys are not rows; the live answered door and the two undecided ones are
    expect(f.doors.map((d) => d.openingId)).toEqual(DOORS);
    expect(f.doors.map((d) => d.answer)).toEqual(['BALCONY', null, null]);
  });

  it('a typed height above the ground can change which doors are asked (0.5 m ground step) and the roof choice does not', () => {
    expect(analyseExterior(EVIM, { v: 1, ground: { floorAboveGround: 6 } })!.doors).toHaveLength(3);
    expect(analyseExterior(EVIM, { v: 1, roof: { type: 'FLAT', scope: 'TOP' } })!.doors.map((d) => d.openingId)).toEqual(DOORS);
  });

  it('is deterministic and never mutates the home or the settings', () => {
    const ex: HomeExterior = { v: 1, doors: { [DOORS[0]!]: 'BALCONY' } };
    const before = JSON.stringify([EVIM, ex]);
    expect(analyseExterior(EVIM, ex)).toEqual(analyseExterior(EVIM, ex));
    expect(JSON.stringify([EVIM, ex])).toBe(before);
  });
});

describe('analyseExterior: the roof the engine refuses', () => {
  const triangle = (): HomeDetail => ({
    id: 'h-tri', name: 'Tri', customName: null, createdAt: '', updatedAt: '2026-11-15T00:00:00Z',
    levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }],
    spaces: [{
      id: 's1', levelId: 'l1', kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
      room: { id: 'r1', name: 'Tri', ceilingHeight: 2.6, floorPolygon: [[0, 0], [5, 0], [0, 4]], invalid: false, openings: [], structureOpenings: [], structures: [] },
    }],
    connections: [],
  }) as unknown as HomeDetail;

  it('a gable over a plan with a diagonal wall is refused with the engine\'s reason (flat roof shown), a flat roof is not', () => {
    expect(analyseExterior(triangle(), null)!.refusal).toBe('NOT_RECTILINEAR'); // the default roof is a gable
    expect(analyseExterior(triangle(), { v: 1, roof: { type: 'GABLE', scope: 'TOP' } })!.refusal).toBe('NOT_RECTILINEAR');
    expect(analyseExterior(triangle(), { v: 1, roof: { type: 'FLAT', scope: 'TOP' } })!.refusal).toBeNull();
  });
});

describe('analyseExterior: the engine fails', () => {
  it('returns null instead of throwing (the card then says it cannot show the details)', () => {
    engine.throws = true;
    expect(analyseExterior(EVIM, null)).toBeNull();
  });
});
