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

// Hashes recorded from the pre-LV-5e extrudeRoom: rooms without `transition` must not change.
const fixtures: Record<string, { room: Parameters<typeof extrudeRoom>[0]; hash: string }> = {
  rectArea: {
    room: { ...base, ceilingAreas: [{ id: 'a', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3 }] },
    hash: '4b56cae212e5d56759898a5b3d6ff0a5c171d79a74bb9eebf3d0d6577f7d6354',
  },
  wallFlushRect: {
    room: { ...base, ceilingAreas: [{ id: 'a', x: 0, z: 0, width: 2, depth: 4, elevation: 0.3 }] },
    hash: '97639bfb2c9f72661dd38736db234ca8a8916cefa94fdcb58cb42aaee6c0a74e',
  },
  polygonArea: {
    room: {
      ...base,
      ceilingAreas: [
        {
          id: 'p',
          x: 1,
          z: 1,
          width: 2,
          depth: 2,
          elevation: 0.25,
          polygon: [
            [1, 1],
            [3, 1],
            [3, 2],
            [2, 3],
            [1, 3],
          ],
        },
      ],
    },
    hash: 'b866ecfeb483042f58b0bf25cc9500eb2846301e59ee47e614081375496b0f31',
  },
  splitArea: {
    room: {
      ...base,
      ceilingAreas: [
        {
          id: 's',
          x: 0,
          z: 0,
          width: 5,
          depth: 4,
          elevation: 0.3,
          polygon: [
            [0, 0],
            [5, 4],
            [0, 4],
          ],
          split: { a: [0, 0], b: [5, 4], side: -1 },
        },
      ],
    },
    hash: '9264521be4957d5e5ddec7ee9a5620a425f016c10f1879b324a0d1f494d9053a',
  },
  frame: { room: { ...base, ceilingFrame: { width: 0.4, elevation: 0.2 } }, hash: '1c7b615350fcc6955b0321effe66e62b9f0ffbb5d16c1a3e097a3b9f75a34311' },
  lRoomPartialEdge: {
    room: {
      floorPolygon: [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]],
      ceilingHeight: 2.7,
      ceilingAreas: [{ id: 'a', x: 0, z: 0, width: 3, depth: 2, elevation: 0.3 }],
    },
    hash: 'd5702e7575abaaeea48f7e563dd3ffa1cebe8e8b3e032008eb36bab31d01294d',
  },
  cwFloor: {
    room: {
      floorPolygon: [...rectRoom].reverse(),
      ceilingHeight: 2.7,
      ceilingAreas: [{ id: 'a', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3 }],
    },
    hash: '4b56cae212e5d56759898a5b3d6ff0a5c171d79a74bb9eebf3d0d6577f7d6354',
  },
  sharpCornerFrame: {
    room: {
      floorPolygon: [[0, 0], [6, 0], [6, 2.2], [5.5, 2.2]],
      ceilingHeight: 2.7,
      ceilingFrame: { width: 0.4, elevation: 0.2 },
    },
    hash: '0b878a58c14b1d74ffee946b33e5ceaccb5cc4fad1b3d523eb4729731894a784',
  },
  areaAndFrame: {
    room: {
      ...base,
      ceilingAreas: [{ id: 'a', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3 }],
      ceilingFrame: { width: 0.4, elevation: 0.2 },
    },
    hash: 'a84c76ceb20ea07e733ea4a092487863aa0f6ea2993612beb314f2e397d072d9',
  },
};

describe('extrudeRoom without a ceiling transition (LV-5e regression)', () => {
  for (const [name, { room, hash }] of Object.entries(fixtures)) {
    it(`${name} output is unchanged`, () => {
      expect(hashGeometry(extrudeRoom(room))).toBe(hash);
    });
  }
});
