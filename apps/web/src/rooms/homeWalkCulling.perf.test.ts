import { describe, expect, it } from 'vitest';
import type { BufferGeometry } from 'three';
import { buildHomeWalk, homeDollhouseRooms, homeWalkSpawn, walkVisibleSet, type DollhouseInput, type PortalView } from '@keyif/scene-engine';
import stress17 from '../../../../packages/scene-engine/src/__fixtures__/hStress17.json'; // = the corpus home h-stress17 (checked by the engine's homePortals.test)
import { buildGeos } from './HomeDollhouse';

/**
 * P3-7 S7 / S11e measurement (unit side): triangles of the rooms the walk draws on the corpus home `h-stress17`, before (every room of the
 * walker's level, both levels on a stair: what S11d drew) and after portal culling, over a pose in every room and 8 headings. The draw-call and
 * triangle counts of the real renderer come from `?perf=1` (+ `?cull=0` for "before") on the Playwright villa; here the room meshes are counted
 * from the very geometry builders the walk scene uses. Walls, floors, raised areas and structures are included; shared bodies, caps, stairs, guards and
 * contents boxes are NOT: these numbers are a room-only ESTIMATE of the saving, not the renderer's triangle count (`?perf=1` is).
 */
const tris = (g: BufferGeometry): number => (g.index ? g.index.count : (g.getAttribute('position')?.count ?? 0)) / 3;

describe('walk portal culling, ROOM-ONLY triangle estimate on h-stress17', () => {
  const input = structuredClone(stress17) as unknown as DollhouseInput;
  const walk = buildHomeWalk(input);
  const geos = new Map(homeDollhouseRooms(input).rooms.map((r) => [r.spaceId, buildGeos(r)]));
  const trisOf = new Map([...geos].map(([id, g]) => [id, g.all.reduce((n, x) => n + tris(x), 0)]));

  it('culling draws fewer ROOM-ONLY triangles (an estimate, no shells/bodies/stairs) than the whole level in every pose, with a lower worst case', () => {
    let before = 0, after = 0, poses = 0, worstBefore = 0, worstAfter = 0;
    for (const room of walk.rooms) {
      const spawn = homeWalkSpawn(walk, { spaceId: room.spaceId });
      if (!spawn) continue;
      for (let k = 0; k < 8; k++) {
        const view: PortalView = { x: spawn.x, z: spawn.z, yaw: (k * Math.PI) / 4 };
        const set = walkVisibleSet(walk, spawn, view);
        const levels = new Set([spawn.levelId, ...(spawn.stairId ? walk.stairs.filter((s) => s.connectionId === spawn.stairId).flatMap((s) => [s.lowerLevelId, s.upperLevelId]) : [])]);
        const b = walk.rooms.filter((r) => levels.has(r.levelId)).reduce((n, r) => n + (trisOf.get(r.spaceId) ?? 0), 0);
        const a = set.full.reduce((n, id) => n + (trisOf.get(id) ?? 0), 0);
        before += b; after += a; poses++;
        worstBefore = Math.max(worstBefore, b); worstAfter = Math.max(worstAfter, a);
      }
    }
    console.info(`[S7 triangles] h-stress17 ${poses} poses, room triangles drawn: before avg ${(before / poses).toFixed(0)} worst ${worstBefore}; after avg ${(after / poses).toFixed(0)} worst ${worstAfter}`);
    expect(after).toBeLessThan(before);
    expect(worstAfter).toBeLessThanOrEqual(worstBefore);
  });
});
