import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { type Vec2 } from '@keyif/scene-schema';
import { extrudeRoom } from './extrude';

/** SHA-256 over every mesh in the geometry (key order fixed), so any byte change shows up. */
function hashGeometry(geo: ReturnType<typeof extrudeRoom>): string {
  const h = createHash('sha256');
  const visit = (v: unknown, key: string) => {
    if (v && typeof v === 'object' && 'positions' in v) {
      const m = v as { positions: Float32Array; normals: Float32Array; uvs: Float32Array; indices: Uint32Array };
      h.update(key);
      for (const a of [m.positions, m.normals, m.uvs, m.indices]) {
        h.update(Buffer.from(a.buffer, a.byteOffset, a.byteLength));
      }
    } else if (Array.isArray(v)) v.forEach((x, i) => visit(x, `${key}[${i}]`));
    else if (v && typeof v === 'object') {
      for (const k of Object.keys(v).sort()) visit((v as Record<string, unknown>)[k], `${key}.${k}`);
    }
  };
  visit(geo, 'g');
  return h.digest('hex');
}

const rectRoom: Vec2[] = [
  [0, 0],
  [5, 0],
  [5, 4],
  [0, 4],
];
const base = { floorPolygon: rectRoom, ceilingHeight: 2.7 };

// Hashes recorded from the merged tree WITHOUT the LV-4m engine edits (merge/p3-main 9cc3a44c, i.e. with main's
// 61-G slab fields): rooms without a raised polygon must not change. They replace the pre-merge branch values
// because main's slab fields alter every room's extrude output; the LV-4m engine reproduces these byte for byte.
const fixtures: Record<string, { room: Parameters<typeof extrudeRoom>[0]; hash: string }> = {
  raisedRect: {
    room: { ...base, raisedAreas: [{ id: 'r', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3 }] },
    hash: '7c4f2be0c281493c2a92799fff9e8421a9e3ac957cf3367200021924594e4a8c',
  },
  raisedWallFlush: {
    room: { ...base, raisedAreas: [{ id: 'r', x: 3, z: 0, width: 2, depth: 4, elevation: 0.3 }] },
    hash: 'c5c0bff4d591f27398a71f10c5fd3f03f5671b3b5c9103961062ec358cb6cd2f',
  },
  raisedLRoom: {
    room: {
      floorPolygon: [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]],
      ceilingHeight: 2.7,
      raisedAreas: [{ id: 'r', x: 0, z: 0, width: 3, depth: 2, elevation: 0.2 }],
    },
    hash: 'c310d754015defbe0b59256fe1bd99fd56731b6bfb44d07b5af84bb30a102561',
  },
  raisedCwFloor: {
    room: {
      floorPolygon: [...rectRoom].reverse(),
      ceilingHeight: 2.7,
      raisedAreas: [{ id: 'r', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3 }],
    },
    hash: '7c4f2be0c281493c2a92799fff9e8421a9e3ac957cf3367200021924594e4a8c',
  },
  raisedAndCeilingArea: {
    room: {
      ...base,
      raisedAreas: [{ id: 'r', x: 0, z: 0, width: 2, depth: 4, elevation: 0.3 }],
      ceilingAreas: [{ id: 'a', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3 }],
    },
    hash: 'b0ec16786606df9563844edd88b3b17248eb6f837326d459f4c5eb13ec3a0a64',
  },
};

describe('extrudeRoom without a raised polygon (LV-4m regression)', () => {
  for (const [name, { room, hash }] of Object.entries(fixtures)) {
    it(`${name} output is unchanged`, () => {
      expect(hashGeometry(extrudeRoom(room))).toBe(hash);
    });
  }
});
