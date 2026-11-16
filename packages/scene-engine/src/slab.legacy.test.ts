import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { CeilingArea, CeilingFrame, Vec2 } from '@keyif/scene-schema';
import { ceilingElevationAt, droppedCeilingWallCaps, validateCeilingAreas } from './ceilingAreas';
import { ceilingFaces } from './ceilingSurface';
import { extrudeRoom, type MeshData } from './extrude';
import { ceilingRecessHostAt } from './recessCeiling';

// LV-8d-3: a room WITHOUT `thickness` must keep its faces, meshes, wall caps, issues, heights and recess planes exactly. The expected
// values were captured from the code BEFORE the slab primitive was added; do not regenerate them.

const H = 2.7;
const RECT: Vec2[] = [[0, 0], [5, 0], [5, 4], [0, 4]];
const L: Vec2[] = [[0, 0], [6, 0], [6, 2.5], [3, 2.5], [3, 5], [0, 5]];

const AREAS: Record<string, CeilingArea[]> = {
  rect: [{ id: 'a', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3 }],
  wallFlush: [{ id: 'a', x: 0, z: 0, width: 2, depth: 4, elevation: 0.3 }],
  polygon: [{ id: 'p', x: 1, z: 1, width: 2, depth: 2, elevation: 0.25, polygon: [[1, 1], [3, 1], [3, 2], [2, 3], [1, 3]] }],
  chamfer: [{ id: 'c', x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3, transition: { kind: 'CHAMFER', run: 0.3 } }],
  twoAreas: [
    { id: 'a', x: 0.5, z: 0.5, width: 1.5, depth: 1.2, elevation: 0.2 },
    { id: 'b', x: 3, z: 1.5, width: 1.2, depth: 1.2, elevation: 0.3, transition: { kind: 'CHAMFER', run: 0.2 } },
  ],
  ring: [{ id: 'r', x: 0.5, z: 0.5, width: 4, depth: 3, elevation: 0.3, polygon: [[0.5, 0.5], [4.5, 0.5], [4.5, 3.5], [0.5, 3.5]], holes: [[[1.5, 1.2], [3.5, 1.2], [3.5, 2.8], [1.5, 2.8]]] }],
};
const FRAMES: Record<string, CeilingFrame> = {
  plain: { width: 0.4, elevation: 0.2 },
  salon: { width: 0.7, elevation: 0.2, profile: [{ run: 0.4, drop: 0.2 }, { run: 0.3, drop: 0.2 }] },
  coveShape: { width: 0.57, elevation: 0.2, profile: [{ run: 0, drop: 0.2 }, { run: 0.5, drop: 0.2 }, { run: 0.07, drop: 0.2 }] },
  double: { width: 0.6, elevation: 0.25, profile: [{ run: 0, drop: 0.12 }, { run: 0.3, drop: 0.12 }, { run: 0, drop: 0.25 }, { run: 0.3, drop: 0.25 }] },
};

const r = (n: number) => Math.round(n * 1e9) / 1e9 + 0;
const hash = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 16);
const meshSig = (ms: MeshData[]) =>
  `${ms.length}:${hash(ms.map((m) => [Array.from(m.positions, (x) => Math.round(x * 1e6)), Array.from(m.normals, (x) => Math.round(x * 1e6)), Array.from(m.uvs, (x) => Math.round(x * 1e6)), Array.from(m.indices)]))}`;
const POINTS: Vec2[] = [[0.1, 0.1], [0.3, 2], [0.45, 2], [1.5, 1.5], [2.5, 2], [4.9, 3.9], [3.5, 3], [1.5, 4.5], [4, 2.2], [3.6, 2]];

type RoomIn = Parameters<typeof extrudeRoom>[0];
function capture(floor: Vec2[], extra: { ceilingAreas?: CeilingArea[]; ceilingFrame?: CeilingFrame }) {
  const room = { floorPolygon: floor, ceilingHeight: H, ceilingAreas: [], raisedAreas: [], ...extra } as RoomIn & { raisedAreas: [] };
  const geo = extrudeRoom(room);
  const meshes: Record<string, string> = {};
  for (const [k, v] of Object.entries(geo)) {
    if (k === 'slabTops') continue; // new in LV-8d-3 (empty without thickness, checked below)
    if (Array.isArray(v) && v.every((m) => m && typeof m === 'object' && 'positions' in m)) meshes[k] = meshSig(v as MeshData[]);
  }
  return {
    faces: `${ceilingFaces(room).length}:${hash(ceilingFaces(room).map((f) => ({ ...f, outline: f.outline.map((p) => p.map(r)), y: f.y.map(r) })))}`,
    meshes,
    caps: meshSig((extra.ceilingAreas ?? []).flatMap((a) => droppedCeilingWallCaps(floor, a, H)).map((c) => ({ positions: new Float32Array(c.points.flat()), normals: new Float32Array(0), uvs: new Float32Array(0), indices: new Uint32Array(0) }))),
    issues: validateCeilingAreas(room, { ceilingMax: 64 }).map((i) => `${i.code}${i.reason ? `/${i.reason}` : ''}`).join(' '),
    heights: POINTS.map(([x, z]) => r(ceilingElevationAt(room, x, z))).join(' '),
    planes: POINTS.map(([x, z]) => ceilingRecessHostAt(room, x, z).planeKey).join(' '),
    slabTops: ((geo as unknown as { slabTops?: unknown[] }).slabTops ?? []).length,
  };
}

function captureAll() {
  const out: Record<string, unknown> = {};
  for (const [roomName, floor] of [['rect', RECT], ['L', L]] as const) {
    for (const [name, areas] of Object.entries(AREAS)) out[`${roomName}/area:${name}`] = capture(floor, { ceilingAreas: areas });
    for (const [name, frame] of Object.entries(FRAMES)) out[`${roomName}/frame:${name}`] = capture(floor, { ceilingFrame: frame });
  }
  return out;
}

const EXPECTED: Record<string, unknown> = {
  "rect/area:rect": {
    "faces": "1:41bcef9018c2a86d",
    "meshes": {
      "walls": "4:cb9670c9d876082b",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "1:e5ca5d1f8df97402",
      "droppedCeilingRisers": "4:6308e9424154d125",
      "droppedCeilingWallCaps": "0:97d170e1550eee4a",
      "ceilingFrameTops": "0:97d170e1550eee4a",
      "ceilingFrameRisers": "0:97d170e1550eee4a",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "0:97d170e1550eee4a",
    "issues": "",
    "heights": "2.7 2.7 2.7 2.4 2.4 2.7 2.7 2.7 2.7 2.7",
    "planes": "flat flat flat area:0 area:0 flat flat flat flat flat",
    "slabTops": 0
  },
  "rect/area:wallFlush": {
    "faces": "1:2d507e279aaa3b97",
    "meshes": {
      "walls": "4:cb9670c9d876082b",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "1:4fd32fffb238d240",
      "droppedCeilingRisers": "1:b2737287a7477684",
      "droppedCeilingWallCaps": "3:45c3d017e378447c",
      "ceilingFrameTops": "0:97d170e1550eee4a",
      "ceilingFrameRisers": "0:97d170e1550eee4a",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "3:3847fd45172850ca",
    "issues": "",
    "heights": "2.4 2.4 2.4 2.4 2.7 2.7 2.7 2.7 2.7 2.7",
    "planes": "area:0 area:0 area:0 area:0 flat flat flat flat flat flat",
    "slabTops": 0
  },
  "rect/area:polygon": {
    "faces": "1:d9429898c729f905",
    "meshes": {
      "walls": "4:cb9670c9d876082b",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "1:18097598228a5abb",
      "droppedCeilingRisers": "5:85fc25a21632d9dd",
      "droppedCeilingWallCaps": "0:97d170e1550eee4a",
      "ceilingFrameTops": "0:97d170e1550eee4a",
      "ceilingFrameRisers": "0:97d170e1550eee4a",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "0:97d170e1550eee4a",
    "issues": "",
    "heights": "2.7 2.7 2.7 2.45 2.45 2.7 2.7 2.7 2.7 2.7",
    "planes": "flat flat flat area:0 area:0 flat flat flat flat flat",
    "slabTops": 0
  },
  "rect/area:chamfer": {
    "faces": "5:cf2711025c454770",
    "meshes": {
      "walls": "4:cb9670c9d876082b",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "5:cded4b2532b633b5",
      "droppedCeilingRisers": "0:97d170e1550eee4a",
      "droppedCeilingWallCaps": "0:97d170e1550eee4a",
      "ceilingFrameTops": "0:97d170e1550eee4a",
      "ceilingFrameRisers": "0:97d170e1550eee4a",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "0:97d170e1550eee4a",
    "issues": "",
    "heights": "2.7 2.7 2.7 2.4 2.4 2.7 2.7 2.7 2.7 2.7",
    "planes": "flat flat flat area:0 area:0 flat flat flat flat flat",
    "slabTops": 0
  },
  "rect/area:twoAreas": {
    "faces": "6:31afeba41ba83318",
    "meshes": {
      "walls": "4:cb9670c9d876082b",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "6:42016d53473e8826",
      "droppedCeilingRisers": "4:e6a633d391cdfb92",
      "droppedCeilingWallCaps": "0:97d170e1550eee4a",
      "ceilingFrameTops": "0:97d170e1550eee4a",
      "ceilingFrameRisers": "0:97d170e1550eee4a",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "0:97d170e1550eee4a",
    "issues": "",
    "heights": "2.7 2.7 2.7 2.5 2.7 2.7 2.7 2.7 2.4 2.4",
    "planes": "flat flat flat area:0 flat flat flat flat area:1 area:1",
    "slabTops": 0
  },
  "rect/area:ring": {
    "faces": "8:b1f6c7d3e0b7594a",
    "meshes": {
      "walls": "4:cb9670c9d876082b",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "1:7b83301d41b694b2",
      "droppedCeilingRisers": "8:76aa8bd05fb8b728",
      "droppedCeilingWallCaps": "0:97d170e1550eee4a",
      "ceilingFrameTops": "0:97d170e1550eee4a",
      "ceilingFrameRisers": "0:97d170e1550eee4a",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "0:97d170e1550eee4a",
    "issues": "",
    "heights": "2.7 2.7 2.7 2.4 2.7 2.7 2.4 2.7 2.4 2.4",
    "planes": "flat flat flat area:0 flat flat area:0 flat area:0 area:0",
    "slabTops": 0
  },
  "rect/frame:plain": {
    "faces": "4:873f8b065dbda592",
    "meshes": {
      "walls": "4:cb9670c9d876082b",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "0:97d170e1550eee4a",
      "droppedCeilingRisers": "0:97d170e1550eee4a",
      "droppedCeilingWallCaps": "0:97d170e1550eee4a",
      "ceilingFrameTops": "4:e4f94d5de5860eac",
      "ceilingFrameRisers": "8:927eaf952784b0a1",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "0:97d170e1550eee4a",
    "issues": "",
    "heights": "2.5 2.5 2.7 2.7 2.7 2.5 2.7 2.5 2.7 2.7",
    "planes": "frame frame flat flat flat frame flat frame flat flat",
    "slabTops": 0
  },
  "rect/frame:salon": {
    "faces": "8:bb5603527a159e89",
    "meshes": {
      "walls": "4:cb9670c9d876082b",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "0:97d170e1550eee4a",
      "droppedCeilingRisers": "0:97d170e1550eee4a",
      "droppedCeilingWallCaps": "0:97d170e1550eee4a",
      "ceilingFrameTops": "8:1f2be7c1afab365c",
      "ceilingFrameRisers": "4:18ce83996f0ecd71",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "0:97d170e1550eee4a",
    "issues": "",
    "heights": "2.65 2.55 2.5 2.7 2.7 2.65 2.7 2.7 2.7 2.7",
    "planes": "frame:0 frame:0 frame:1 flat flat frame:0 flat frame:0 flat flat",
    "slabTops": 0
  },
  "rect/frame:coveShape": {
    "faces": "8:42d174ad1e373503",
    "meshes": {
      "walls": "4:cb9670c9d876082b",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "0:97d170e1550eee4a",
      "droppedCeilingRisers": "0:97d170e1550eee4a",
      "droppedCeilingWallCaps": "0:97d170e1550eee4a",
      "ceilingFrameTops": "8:59048522eb185ae9",
      "ceilingFrameRisers": "8:b48501b54540682a",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "0:97d170e1550eee4a",
    "issues": "",
    "heights": "2.5 2.5 2.5 2.7 2.7 2.5 2.7 2.7 2.7 2.7",
    "planes": "frame:1 frame:1 frame:1 flat flat frame:1 flat frame:1 flat flat",
    "slabTops": 0
  },
  "rect/frame:double": {
    "faces": "8:757c031a431ae381",
    "meshes": {
      "walls": "4:cb9670c9d876082b",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "0:97d170e1550eee4a",
      "droppedCeilingRisers": "0:97d170e1550eee4a",
      "droppedCeilingWallCaps": "0:97d170e1550eee4a",
      "ceilingFrameTops": "8:2fe2d82d3b9a6675",
      "ceilingFrameRisers": "12:62c9c017c2cff5b5",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "0:97d170e1550eee4a",
    "issues": "",
    "heights": "2.58 2.45 2.45 2.7 2.7 2.58 2.7 2.7 2.7 2.7",
    "planes": "frame:1 frame:3 frame:3 flat flat frame:1 flat frame:1 flat flat",
    "slabTops": 0
  },
  "L/area:rect": {
    "faces": "1:41bcef9018c2a86d",
    "meshes": {
      "walls": "6:476d6cea71889946",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "1:e5ca5d1f8df97402",
      "droppedCeilingRisers": "4:6308e9424154d125",
      "droppedCeilingWallCaps": "0:97d170e1550eee4a",
      "ceilingFrameTops": "0:97d170e1550eee4a",
      "ceilingFrameRisers": "0:97d170e1550eee4a",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "0:97d170e1550eee4a",
    "issues": "",
    "heights": "2.7 2.7 2.7 2.4 2.4 2.7 2.7 2.7 2.7 2.7",
    "planes": "flat flat flat area:0 area:0 flat flat flat flat flat",
    "slabTops": 0
  },
  "L/area:wallFlush": {
    "faces": "1:2d507e279aaa3b97",
    "meshes": {
      "walls": "6:476d6cea71889946",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "1:4fd32fffb238d240",
      "droppedCeilingRisers": "2:4603ecee2cbbf66d",
      "droppedCeilingWallCaps": "2:52350a76daba0646",
      "ceilingFrameTops": "0:97d170e1550eee4a",
      "ceilingFrameRisers": "0:97d170e1550eee4a",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "2:84633fe082bc62af",
    "issues": "",
    "heights": "2.4 2.4 2.4 2.4 2.7 2.7 2.7 2.7 2.7 2.7",
    "planes": "area:0 area:0 area:0 area:0 flat flat flat flat flat flat",
    "slabTops": 0
  },
  "L/area:polygon": {
    "faces": "1:d9429898c729f905",
    "meshes": {
      "walls": "6:476d6cea71889946",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "1:18097598228a5abb",
      "droppedCeilingRisers": "5:85fc25a21632d9dd",
      "droppedCeilingWallCaps": "0:97d170e1550eee4a",
      "ceilingFrameTops": "0:97d170e1550eee4a",
      "ceilingFrameRisers": "0:97d170e1550eee4a",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "0:97d170e1550eee4a",
    "issues": "",
    "heights": "2.7 2.7 2.7 2.45 2.45 2.7 2.7 2.7 2.7 2.7",
    "planes": "flat flat flat area:0 area:0 flat flat flat flat flat",
    "slabTops": 0
  },
  "L/area:chamfer": {
    "faces": "5:cf2711025c454770",
    "meshes": {
      "walls": "6:476d6cea71889946",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "5:cded4b2532b633b5",
      "droppedCeilingRisers": "0:97d170e1550eee4a",
      "droppedCeilingWallCaps": "0:97d170e1550eee4a",
      "ceilingFrameTops": "0:97d170e1550eee4a",
      "ceilingFrameRisers": "0:97d170e1550eee4a",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "0:97d170e1550eee4a",
    "issues": "",
    "heights": "2.7 2.7 2.7 2.4 2.4 2.7 2.7 2.7 2.7 2.7",
    "planes": "flat flat flat area:0 area:0 flat flat flat flat flat",
    "slabTops": 0
  },
  "L/area:twoAreas": {
    "faces": "2:5c9dc394a23aabda",
    "meshes": {
      "walls": "6:476d6cea71889946",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "2:40bb797572abea25",
      "droppedCeilingRisers": "8:1de6b13fd5a71d20",
      "droppedCeilingWallCaps": "1:4866db4de040dff4",
      "ceilingFrameTops": "0:97d170e1550eee4a",
      "ceilingFrameRisers": "0:97d170e1550eee4a",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "1:09472af6036d7541",
    "issues": "CEILING_AREA_OUTSIDE",
    "heights": "2.7 2.7 2.7 2.5 2.7 2.7 2.7 2.7 2.4 2.4",
    "planes": "flat flat flat area:0 flat flat flat flat area:1 area:1",
    "slabTops": 0
  },
  "L/area:ring": {
    "faces": "8:b1f6c7d3e0b7594a",
    "meshes": {
      "walls": "6:476d6cea71889946",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "1:7b83301d41b694b2",
      "droppedCeilingRisers": "8:76aa8bd05fb8b728",
      "droppedCeilingWallCaps": "0:97d170e1550eee4a",
      "ceilingFrameTops": "0:97d170e1550eee4a",
      "ceilingFrameRisers": "0:97d170e1550eee4a",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "0:97d170e1550eee4a",
    "issues": "CEILING_AREA_OUTSIDE",
    "heights": "2.7 2.7 2.7 2.4 2.7 2.7 2.4 2.7 2.4 2.4",
    "planes": "flat flat flat area:0 flat flat area:0 flat area:0 area:0",
    "slabTops": 0
  },
  "L/frame:plain": {
    "faces": "6:577f6628b6ec7974",
    "meshes": {
      "walls": "6:476d6cea71889946",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "0:97d170e1550eee4a",
      "droppedCeilingRisers": "0:97d170e1550eee4a",
      "droppedCeilingWallCaps": "0:97d170e1550eee4a",
      "ceilingFrameTops": "6:7ee05d35488cac5d",
      "ceilingFrameRisers": "12:a5a8c9aeea674ab6",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "0:97d170e1550eee4a",
    "issues": "",
    "heights": "2.5 2.5 2.7 2.7 2.7 2.5 2.5 2.7 2.5 2.7",
    "planes": "frame frame flat flat flat frame frame flat frame flat",
    "slabTops": 0
  },
  "L/frame:salon": {
    "faces": "12:8405e4c98a5b2464",
    "meshes": {
      "walls": "6:476d6cea71889946",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "0:97d170e1550eee4a",
      "droppedCeilingRisers": "0:97d170e1550eee4a",
      "droppedCeilingWallCaps": "0:97d170e1550eee4a",
      "ceilingFrameTops": "12:8d2d01ee39ccf351",
      "ceilingFrameRisers": "6:85cc9b6560b1afd3",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "0:97d170e1550eee4a",
    "issues": "",
    "heights": "2.65 2.55 2.5 2.7 2.5 2.7 2.7 2.5 2.55 2.5",
    "planes": "frame:0 frame:0 frame:1 flat frame:1 frame:0 frame:0 frame:1 frame:0 frame:1",
    "slabTops": 0
  },
  "L/frame:coveShape": {
    "faces": "12:f326e8f8247c715f",
    "meshes": {
      "walls": "6:476d6cea71889946",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "0:97d170e1550eee4a",
      "droppedCeilingRisers": "0:97d170e1550eee4a",
      "droppedCeilingWallCaps": "0:97d170e1550eee4a",
      "ceilingFrameTops": "12:0a47e189f673ddf7",
      "ceilingFrameRisers": "12:999feb255bc7b89f",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "0:97d170e1550eee4a",
    "issues": "",
    "heights": "2.5 2.5 2.5 2.7 2.5 2.7 2.7 2.5 2.5 2.5",
    "planes": "frame:1 frame:1 frame:1 flat frame:2 frame:1 frame:1 frame:2 frame:1 frame:2",
    "slabTops": 0
  },
  "L/frame:double": {
    "faces": "12:3a005d58aedb67de",
    "meshes": {
      "walls": "6:476d6cea71889946",
      "raisedTops": "0:97d170e1550eee4a",
      "raisedRisers": "0:97d170e1550eee4a",
      "raisedWallCaps": "0:97d170e1550eee4a",
      "droppedCeilingTops": "0:97d170e1550eee4a",
      "droppedCeilingRisers": "0:97d170e1550eee4a",
      "droppedCeilingWallCaps": "0:97d170e1550eee4a",
      "ceilingFrameTops": "12:e0a0918ce4e9aa84",
      "ceilingFrameRisers": "18:f5fcd9a8af4c5353",
      "structures": "0:97d170e1550eee4a"
    },
    "caps": "0:97d170e1550eee4a",
    "issues": "",
    "heights": "2.58 2.45 2.45 2.7 2.45 2.7 2.7 2.45 2.45 2.45",
    "planes": "frame:1 frame:3 frame:3 flat frame:3 frame:1 frame:1 frame:3 frame:3 frame:3",
    "slabTops": 0
  }
};

describe('LV-8d-3 legacy byte identity (no thickness anywhere)', () => {
  it('faces, meshes, wall caps, issues, heights and recess planes equal the pre-slab capture; slabTops is empty', () => {
    expect(captureAll()).toEqual(EXPECTED);
  });
});
