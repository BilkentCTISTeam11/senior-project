import { describe, expect, it } from 'vitest';
import { homeDollhouseRooms, type DollhouseInput } from './homeDollhouse';
import { sharedWalls } from './sharedWalls';
import evim from './__fixtures__/evimStairHome.json';

/**
 * E31 (owner): in the home views a scanned wall is a wall, a scanned opening an opening and a scanned door a door; nothing is
 * invented. The real Evim scan: every recorded door, window and opening is cut out of the wall it was recorded on (out of the
 * room's own wall piece, or out of the shared body that replaces it), and the Stairs hall, which has none recorded, stays closed.
 */
describe('Evim: recorded openings are drawn, none is invented', () => {
  const input = evim as never as DollhouseInput;
  const shared = sharedWalls(input);
  const { rooms } = homeDollhouseRooms(input, { sharedWalls: shared });

  it('every wall with a recorded door, window or opening has a hole (in the room wall or in the shared body that replaces it)', () => {
    let walls = 0;
    for (const space of evim.spaces) {
      const room = rooms.find((r) => r.spaceId === space.id)!;
      for (const wallIndex of new Set(space.room.openings.map((o) => o.wallIndex))) {
        walls++;
        const own = room.parts.walls.find((w) => w.wallIndex === wallIndex)!.reveals.indices.length > 0;
        const viaBody = shared.bodies.some((b) => [b.a, b.b].some((s) => s.spaceId === space.id && s.wallIndex === wallIndex) && b.openings.length > 0);
        expect(own || viaBody, `${space.room.name} wall ${wallIndex}`).toBe(true);
      }
    }
    expect(walls).toBeGreaterThan(15);
  });

  it('the Stairs hall has no opening recorded and none is drawn or inferred (a rescan adds them)', () => {
    const stairs = evim.spaces.find((s) => s.room.name === 'Stairs')!;
    expect(stairs.room.openings).toEqual([]);
    const room = rooms.find((r) => r.spaceId === stairs.id)!;
    for (const w of room.parts.walls) expect(w.reveals.indices.length).toBe(0);
    expect(room.shared).toBeUndefined();
    expect(shared.inferred).toEqual([]);
    expect(shared.emptyStairHalls).toContain(stairs.id);
  });
});
