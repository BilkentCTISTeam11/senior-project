import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { type Vec2 } from '@keyif/scene-schema';
import { extrudeRoom } from './extrude';

// LV-8c: the wall caps are NEW top-level arrays. The main hash leaves exactly these two out, so every pre-existing part stays
// pinned byte for byte by the old hashes; the caps are pinned separately (empty, or by their own hash).
/** Hashes of the caps of the fixtures that have some (new in LV-8c); fixtures not listed have none. */
const CAP_HASHES: Record<string, string> = {
  wallFlushRect: 'b478aab7791f543311d28eb34a4e9fff65c977dd088f4fab5bd117a6e99807d6',
  splitArea: '14ff606a5decf23c33fd2fbbd1ce18a7d647e65445290fa6c55d29881e723a37',
  lRoomPartialEdge: '7b70a150a58392bd983124f3a2acf4bbb06870625b9a7a44f5b7ca2a226a393d',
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

// Hashes recorded from the pre-LV-5e extrudeRoom: rooms without `transition` must not change.
// Re-baselined at the merge with main (2026-11-10) for main's 61-G slab geometry (closed roof boxes, `ceilingEdge`): everything else
// in the geometry was verified byte-identical to the pre-merge branch output, and the non-polygon fixtures to main's own output.
const fixtures: Record<string, { room: Parameters<typeof extrudeRoom>[0]; hash: string }> = {
  rectArea: {
    room: { ...base, ceilingAreas: [{ id: 'a', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3 }] },
    hash: '675fbb5b6f9d8b68ead24626bf13f9517e2534a94c2286c348d9184144b63e51',
  },
  wallFlushRect: {
    room: { ...base, ceilingAreas: [{ id: 'a', x: 0, z: 0, width: 2, depth: 4, elevation: 0.3 }] },
    hash: '8100e5f59bea915ddaa678f496decffed2194b120be26e89cbb9ba7412c3efac',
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
    hash: 'f284faa4352c00a336a1269412b1394c2774834dac0bdc7689832f496f364931',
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
    hash: '105b223c8ff17b98f73ddee7cb48679f625076e654b06957ba05a7ada1d7d04c',
  },
  frame: { room: { ...base, ceilingFrame: { width: 0.4, elevation: 0.2 } }, hash: 'b1d9a7c7facfe37cf9b391e02236545339b1f54474ffc769fbf42977b5c6ddbb' },
  lRoomPartialEdge: {
    room: {
      floorPolygon: [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]],
      ceilingHeight: 2.7,
      ceilingAreas: [{ id: 'a', x: 0, z: 0, width: 3, depth: 2, elevation: 0.3 }],
    },
    hash: '1165699ab27bd579e0fa459dd44ee3a3a207473ed7938230a61d336d534f93d6',
  },
  cwFloor: {
    room: {
      floorPolygon: [...rectRoom].reverse(),
      ceilingHeight: 2.7,
      ceilingAreas: [{ id: 'a', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3 }],
    },
    hash: '675fbb5b6f9d8b68ead24626bf13f9517e2534a94c2286c348d9184144b63e51',
  },
  sharpCornerFrame: {
    room: {
      floorPolygon: [[0, 0], [6, 0], [6, 2.2], [5.5, 2.2]],
      ceilingHeight: 2.7,
      ceilingFrame: { width: 0.4, elevation: 0.2 },
    },
    hash: '7a54bca98822345b6f75cf18168ae9adca0b312cd1f06db4c9e60424a0a10224',
  },
  areaAndFrame: {
    room: {
      ...base,
      ceilingAreas: [{ id: 'a', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3 }],
      ceilingFrame: { width: 0.4, elevation: 0.2 },
    },
    hash: 'e6231e7f43680e892a32587d3d58dd00e228e11d34310c38c9ca2346b72bfa0e',
  },
  // E22c/E22g: rooms with openings (none stacked) keep the sequential wall faces; hashes recorded from the HEAD (pre-E22g) implementation.
  doorOnly: {
    room: { ...base, openings: [{ id: 'd', wallIndex: 0, type: 'door', offset: 1, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' }] },
    hash: 'f125b8286d58dd6688a64b30bc03ebaaf5f788ced998f52e10e9cfc9fa6ff976',
  },
  windowOnly: {
    room: { ...base, openings: [{ id: 'w', wallIndex: 1, type: 'window', offset: 1, width: 1.2, height: 1.2, sillHeight: 0.9, swing: 'NONE' }] },
    hash: '807e896cd1d243bb0b194c0e97f0b11c5db5670c75df711eebdcd2c9724eedee',
  },
  doorAndWindow: {
    room: {
      ...base,
      openings: [
        { id: 'd', wallIndex: 0, type: 'door', offset: 0.5, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' },
        { id: 'w', wallIndex: 0, type: 'window', offset: 2, width: 1.2, height: 1.2, sillHeight: 0.9, swing: 'NONE' },
        { id: 'w2', wallIndex: 2, type: 'window', offset: 1, width: 1, height: 1, sillHeight: 1, swing: 'NONE' },
      ],
    },
    hash: '82c47416d23b67707fc392f6e61257e8f31317f75aaf892a9dc359700a4a5cef',
  },
};

describe('extrudeRoom without a ceiling transition (LV-5e regression)', () => {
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
