import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { CeilingFrame, Vec2 } from '@keyif/scene-schema';
import { ceilingElevationAt, validateCeilingAreas } from './ceilingAreas';
import { ceilingFaces } from './ceilingSurface';
import { extrudeRoom, type MeshData } from './extrude';
import { ceilingRecessHostAt } from './recessCeiling';

// LV-8d: a frame WITHOUT `profile` must keep its faces, meshes, issues, heights and recess planes exactly. The expected values
// below were captured from the code BEFORE the frame profile was added (HEAD 6711dbd9); do not regenerate them.

const H = 2.7;
const RECT: Vec2[] = [[0, 0], [5, 0], [5, 4], [0, 4]];
const L: Vec2[] = [[0, 0], [6, 0], [6, 2.5], [3, 2.5], [3, 5], [0, 5]];

const FRAMES: Record<string, CeilingFrame> = {
  plain: { width: 0.4, elevation: 0.2 },
  chamfer: { width: 0.5, elevation: 0.2, transition: { kind: 'CHAMFER', run: 0.25 } },
  full: { width: 0.5, elevation: 0.25, transition: { kind: 'FULL' } },
  wholeRoom: { width: 3, elevation: 0.2 },
  badChamfer: { width: 0.3, elevation: 0.2, transition: { kind: 'CHAMFER', run: 0.5 } },
};

const r = (n: number) => Math.round(n * 1e9) / 1e9 + 0;
const hash = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 16);
const meshSig = (ms: MeshData[]) =>
  `${ms.length}:${hash(ms.map((m) => [Array.from(m.positions, (x) => Math.round(x * 1e6)), Array.from(m.normals, (x) => Math.round(x * 1e6)), Array.from(m.uvs, (x) => Math.round(x * 1e6)), Array.from(m.indices)]))}`;

const POINTS: Vec2[] = [[0.1, 0.1], [0.3, 2], [0.45, 2], [0.6, 2], [2.5, 2], [4.9, 3.9], [5.5, 1], [3.5, 3], [1.5, 4.5], [4, 2.2]];

function captureLegacy(floor: Vec2[], frame: CeilingFrame) {
  const room = { floorPolygon: floor, ceilingHeight: H, ceilingAreas: [], raisedAreas: [], ceilingFrame: frame };
  const geo = extrudeRoom(room);
  return {
    faces: `${ceilingFaces(room).length}:${hash(ceilingFaces(room).map((f) => ({ ...f, outline: f.outline.map((p) => p.map(r)), y: f.y.map(r) })))}`,
    tops: meshSig(geo.ceilingFrameTops),
    risers: meshSig(geo.ceilingFrameRisers),
    issues: validateCeilingAreas(room).map((i) => i.code).join(' '),
    heights: POINTS.map(([x, z]) => r(ceilingElevationAt(room, x, z))).join(' '),
    planes: POINTS.map(([x, z]) => ceilingRecessHostAt(room, x, z).planeKey).join(' '),
  };
}

function captureAll() {
  const out: Record<string, unknown> = {};
  for (const [roomName, floor] of [['rect', RECT], ['L', L]] as const)
    for (const [name, frame] of Object.entries(FRAMES)) out[`${roomName}/${name}`] = captureLegacy(floor, frame);
  return out;
}

const EXPECTED: Record<string, unknown> = {
  'rect/plain': {
    faces: '4:873f8b065dbda592',
    tops: '4:e4f94d5de5860eac',
    risers: '8:927eaf952784b0a1',
    issues: '',
    heights: '2.5 2.5 2.7 2.7 2.7 2.5 2.5 2.7 2.5 2.7',
    planes: 'frame frame flat flat flat frame frame flat frame flat',
  },
  'rect/chamfer': {
    faces: '8:5eead8072b78e069',
    tops: '8:f46a88941ede4e68',
    risers: '4:41a5a074ac6a9e90',
    issues: '',
    heights: '2.5 2.54 2.66 2.7 2.7 2.5 2.7 2.7 2.7 2.7',
    planes: 'frame frame frame flat flat frame frame flat frame flat',
  },
  'rect/full': {
    faces: '4:e5315b9a45b5259a',
    tops: '4:8b86d60249e61e8d',
    risers: '4:eaf7321653d67377',
    issues: '',
    heights: '2.5 2.6 2.675 2.7 2.7 2.5 2.7 2.7 2.7 2.7',
    planes: 'frame frame frame flat flat frame frame flat frame flat',
  },
  'rect/wholeRoom': {
    faces: '1:93dffdf625835ef0',
    tops: '0:97d170e1550eee4a',
    risers: '0:97d170e1550eee4a',
    issues: 'CEILING_FRAME_TOO_WIDE',
    heights: '2.5 2.5 2.5 2.5 2.5 2.5 2.5 2.5 2.5 2.5',
    planes: 'frame frame frame frame frame frame frame frame frame frame',
  },
  'rect/badChamfer': {
    faces: '4:e3855dcf79c7bef1',
    tops: '4:c34e227674588297',
    risers: '8:72da4f35bb1e2ec3',
    issues: 'CEILING_TRANSITION_INVALID',
    heights: '2.5 2.5 2.7 2.7 2.7 2.5 2.7 2.7 2.7 2.7',
    planes: 'frame flat flat flat flat frame frame flat frame flat',
  },
  'L/plain': {
    faces: '6:577f6628b6ec7974',
    tops: '6:7ee05d35488cac5d',
    risers: '12:a5a8c9aeea674ab6',
    issues: '',
    heights: '2.5 2.5 2.7 2.7 2.7 2.5 2.7 2.5 2.7 2.5',
    planes: 'frame frame flat flat flat frame flat frame flat frame',
  },
  'L/chamfer': {
    faces: '12:3239834e14cf894c',
    tops: '12:b88a04539a08c512',
    risers: '6:942d75c73c47c221',
    issues: '',
    heights: '2.5 2.54 2.66 2.7 2.7 2.7 2.7 2.7 2.7 2.54',
    planes: 'frame frame frame flat flat frame flat frame flat frame',
  },
  'L/full': {
    faces: '6:3409a28b34b6b760',
    tops: '6:e62d217c826cebec',
    risers: '6:3e137227efb241fc',
    issues: '',
    heights: '2.5 2.6 2.675 2.7 2.7 2.7 2.7 2.7 2.7 2.6',
    planes: 'frame frame frame flat flat frame flat frame flat frame',
  },
  'L/wholeRoom': {
    faces: '1:d16090e3ebc2f9f5',
    tops: '0:97d170e1550eee4a',
    risers: '0:97d170e1550eee4a',
    issues: 'CEILING_FRAME_TOO_WIDE',
    heights: '2.5 2.5 2.5 2.5 2.5 2.5 2.5 2.5 2.5 2.5',
    planes: 'frame frame frame frame frame frame frame frame frame frame',
  },
  'L/badChamfer': {
    faces: '6:a4d75c9f682d2854',
    tops: '6:dd06600c8fbcbd96',
    risers: '12:1d9424122a63d6cf',
    issues: 'CEILING_TRANSITION_INVALID',
    heights: '2.5 2.5 2.7 2.7 2.7 2.7 2.7 2.7 2.7 2.5',
    planes: 'frame flat flat flat flat frame flat frame flat flat',
  },
};

describe('legacy frames are unchanged by LV-8d', () => {
  it('plain, CHAMFER, FULL, whole-room and invalid-transition frames give the same faces, meshes, issues, heights and recess planes', () => {
    expect(captureAll()).toEqual(EXPECTED);
  });
});
