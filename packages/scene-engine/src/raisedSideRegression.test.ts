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

// Hashes recorded from HEAD (before LV-4m-1b): rooms without a raised polygon must not change.
const fixtures: Record<string, { room: Parameters<typeof extrudeRoom>[0]; hash: string }> = {
  raisedRect: {
    room: { ...base, raisedAreas: [{ id: 'r', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3 }] },
    hash: 'd016a6c3807470670623775b894cb1494a1ec66566429bc70d5147da0855f70e',
  },
  raisedWallFlush: {
    room: { ...base, raisedAreas: [{ id: 'r', x: 3, z: 0, width: 2, depth: 4, elevation: 0.3 }] },
    hash: '6237e019d2a3b7e2e5d7dc2662609cf34b91de872f9351f486d58a11dd4819be',
  },
  raisedLRoom: {
    room: {
      floorPolygon: [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]],
      ceilingHeight: 2.7,
      raisedAreas: [{ id: 'r', x: 0, z: 0, width: 3, depth: 2, elevation: 0.2 }],
    },
    hash: '2338ec88c8daa599e53f1c11dbd97b65b161f68594114fafb5044bf138222e36',
  },
  raisedCwFloor: {
    room: {
      floorPolygon: [...rectRoom].reverse(),
      ceilingHeight: 2.7,
      raisedAreas: [{ id: 'r', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3 }],
    },
    hash: 'd016a6c3807470670623775b894cb1494a1ec66566429bc70d5147da0855f70e',
  },
  raisedAndCeilingArea: {
    room: {
      ...base,
      raisedAreas: [{ id: 'r', x: 0, z: 0, width: 2, depth: 4, elevation: 0.3 }],
      ceilingAreas: [{ id: 'a', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3 }],
    },
    hash: '22a2eb65f05d88fd5ddad7d73f9771b76120e57318c416cf194842d2f6b0effa',
  },
};

describe('extrudeRoom without a raised polygon (LV-4m regression)', () => {
  for (const [name, { room, hash }] of Object.entries(fixtures)) {
    it(`${name} output is unchanged`, () => {
      expect(hashGeometry(extrudeRoom(room))).toBe(hash);
    });
  }
});
