import { describe, expect, it } from 'vitest';
import { home, opening, room } from './__fixtures__/envelopeHomes';
import { buildEnvelope } from './envelopeFacade';
import type { DollhouseInput } from './homeDollhouse';
import type { HomePlanConnection } from './homePlan';

/**
 * Review 2 (minor): `entranceOf` must not depend on the order of `input.spaces`, and must prefer a door with an exterior connection
 * (a DOOR connection whose other side is nothing: the user's own "this door leads outside").
 */
const t = { wallThickness: 0.3, stairs: [] as const };
const door = (id: string) => opening(id, { wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, offset: 2, sillHeight: 0 });
const rooms = () => [
  room({ id: 'b', x: 6.1, z: 0, w: 6, d: 4, openings: [door('db')] }),
  room({ id: 'a', x: 0, z: 0, w: 6, d: 4, openings: [door('da')] }),
];
const exteriorLink = (spaceId: string, openingId: string): HomePlanConnection => ({ id: `c-${openingId}`, kind: 'DOOR', spaceAId: spaceId, spaceBId: null, openingAId: openingId, openingBId: null, stale: false }) as HomePlanConnection;
const withSpaces = (spaces: DollhouseInput['spaces'], connections: HomePlanConnection[] = []): DollhouseInput => ({ ...home(spaces, 1), connections });

describe('entranceOf', () => {
  it('does not depend on the order of the spaces', () => {
    const forward = buildEnvelope(withSpaces(rooms()), t).entrance;
    const backward = buildEnvelope(withSpaces([...rooms()].reverse()), t).entrance;
    expect(forward?.scannedOpeningId).toBeDefined();
    expect(backward?.scannedOpeningId).toBe(forward?.scannedOpeningId);
    expect(backward?.spaceId).toBe(forward?.spaceId);
  });
  it('a door with an exterior connection is the entrance, whichever room comes first', () => {
    for (const spaces of [rooms(), [...rooms()].reverse()]) {
      const env = buildEnvelope(withSpaces(spaces, [exteriorLink('b', 'db')]), t);
      expect(env.entrance?.scannedOpeningId).toBe('db');
    }
    // and the other one when the link is on the other door
    expect(buildEnvelope(withSpaces(rooms(), [exteriorLink('a', 'da')]), t).entrance?.scannedOpeningId).toBe('da');
  });
  it('a door the user marked EXTERIOR_DOOR still wins over an exterior connection', () => {
    const env = buildEnvelope(withSpaces(rooms(), [exteriorLink('b', 'db')]), { ...t, floorAboveGround: 15, doorAnswers: { da: 'EXTERIOR_DOOR' } });
    expect(env.entrance?.scannedOpeningId).toBe('da');
  });
});
