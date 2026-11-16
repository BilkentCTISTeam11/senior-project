import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { type Vec2 } from '@keyif/scene-schema';
import { extrudeRoom } from './extrude';

// LV-8c: the wall caps are NEW top-level arrays. The main hash leaves exactly these two out, so every pre-existing part stays
// pinned byte for byte by the old hashes; the caps are pinned separately (empty, or by their own hash).
/** Hashes of the caps of the fixtures that have some (new in LV-8c); fixtures not listed have none. */
const CAP_HASHES: Record<string, string> = {
  raisedWallFlush: '8b1dbff30bfd9039e20a34f62c23e6934b92456a33390ea3c533da82c4f012ac',
  raisedLRoom: 'e3886ab0a037642353b2b5c1b8dee0ce47948c2aa4b12be179bca6f390242f8c',
  raisedAndCeilingArea: '444c9076eb66974274f36da9949502cf1ebc538ba7d59d868d86a7b0ca90c748',
};
const CAP_KEYS = ['raisedWallCaps', 'droppedCeilingWallCaps'];
function hashCaps(geo: ReturnType<typeof extrudeRoom>): string {
  const h = createHash('sha256');
  for (const k of CAP_KEYS) {
    h.update(k);
    for (const m of geo[k as 'raisedWallCaps'])
      for (const a of [m.positions, m.normals, m.uvs, m.indices]) h.update(Buffer.from(a.buffer, a.byteOffset, a.byteLength));
  }
  return h.digest('hex');
}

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
      for (const k of Object.keys(v).sort().filter((k) => key !== 'g' || !CAP_KEYS.includes(k))) visit((v as Record<string, unknown>)[k], `${key}.${k}`);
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
    it(`${name} wall caps are pinned`, () => {
      const g = extrudeRoom(room);
      const pinned = CAP_HASHES[name];
      if (pinned) expect(hashCaps(g)).toBe(pinned);
      else {
        expect(g.raisedWallCaps).toHaveLength(0);
        expect(g.droppedCeilingWallCaps).toHaveLength(0);
      }
    });
  }
});
