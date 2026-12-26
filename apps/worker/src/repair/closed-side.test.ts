/**
 * OC-07 07e: the closed-side measurements and rule on small synthetic models built here (no Blender, no file of the owner's).
 *
 * The fixture is a closed six-faced block, 1 m wide and deep, 1 m high on its shot face (+Z): its underside slopes up towards
 * the unseen face (-Z), so the corners on that side stand 0.3 m off the floor while those of the shot face touch it (a chair
 * whose rear legs came out as drips, in the simplest closed form). Faces are split by repeated centroid splits, which keep every
 * original edge whole, so the welded mesh stays closed however finely a face is split. The texture's left half is noise, its
 * right half one flat colour; a face's UVs choose its half.
 *
 * Side names are the review renders' (`VIEW_DIRECTIONS`): the render called "front" looks at the -Z face, so the fixture's
 * unseen -Z face is "front" and its shot +Z face is "back", whatever the product's own front is.
 *
 * Opt-in, read-only, on a real scan: CLOSED_SIDE_REAL_SCAN=/abs/path/normalised.glb (e.g. the eval's chair.glb, which stays
 * outside the repo) prints the measurements and expects the side the "front" render shows (the chair's own back, at -Z) to be
 * flagged.
 */
import { readFile } from 'node:fs/promises';
import { Document, NodeIO } from '@gltf-transform/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  CLOSED_SIDE_CONTRAST_RATIO, CLOSED_SIDE_DENSITY_RATIO, CLOSED_SIDE_MAX_TRIANGLES, closedSideRecord, fileSuspectedSide, measureClosedSide, phoneFact, SIDE_OF, type FileSignals,
} from './closed-side.js';
import { VIEW_DIRECTIONS } from './contracts.js';

type V = [number, number, number];
type Face = { corners: V[]; level: number; flat: boolean };

/** One triangle split into three at its centroid, `level` times; the outer edges stay whole. */
function split(tri: [V, V, V], level: number): [V, V, V][] {
  if (level === 0) return [tri];
  const [a, b, c] = tri;
  const m: V = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
  return [...split([a, b, m], level - 1), ...split([b, c, m], level - 1), ...split([c, a, m], level - 1)];
}

async function texture(): Promise<Uint8Array> {
  const size = 64;
  const raw = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    // Left half: a fine checker (strong local contrast); right half: one flat colour.
    const value = x < size / 2 ? (((x >> 1) + (y >> 1)) % 2 ? 230 : 40) : 128;
    raw.fill(value, (y * size + x) * 3, (y * size + x) * 3 + 3);
  }
  return new Uint8Array(await sharp(raw, { raw: { width: size, height: size, channels: 3 } }).png().toBuffer());
}

/**
 * The block. `backLevel`/`backFlat`: how its unseen face (-Z) is split and textured; `open`: leave that face out; `turn`:
 * radians about +Y; `textured`: give it the texture at all. (F/B in the corner names: the fixture's shot face at +Z and its
 * unseen face at -Z, not the render names.)
 */
async function block(options: { backLevel?: number; backFlat?: boolean; open?: boolean; turn?: number; textured?: boolean } = {}): Promise<Document> {
  const { backLevel = 0, backFlat = true, open = false, turn = 0, textured = true } = options;
  // Corners: the shot face at z = +0.5, the unseen one at z = -0.5; the underside slopes from y = 0 at +Z to y = 0.3 at -Z.
  const FL0: V = [-0.5, 0, 0.5], FR0: V = [0.5, 0, 0.5], BL0: V = [-0.5, 0.3, -0.5], BR0: V = [0.5, 0.3, -0.5];
  const FL1: V = [-0.5, 1, 0.5], FR1: V = [0.5, 1, 0.5], BL1: V = [-0.5, 1, -0.5], BR1: V = [0.5, 1, -0.5];
  // Each face counter-clockwise seen from outside, so the normals point out.
  const faces: Face[] = [
    { corners: [FL0, FR0, FR1, FL1], level: 4, flat: false }, // the shot face, +Z
    { corners: [FR0, BR0, BR1, FR1], level: 4, flat: false }, // right
    { corners: [BL0, FL0, FL1, BL1], level: 4, flat: false }, // left
    { corners: [FL1, FR1, BR1, BL1], level: 2, flat: false }, // top
    { corners: [FL0, BL0, BR0, FR0], level: 0, flat: false }, // underside
    ...(open ? [] : [{ corners: [BR0, BL0, BL1, BR1], level: backLevel, flat: backFlat }]), // the unseen face, -Z
  ];
  const c = Math.cos(turn), s = Math.sin(turn);
  const turned = (p: V): V => [p[0] * c + p[2] * s, p[1], -p[0] * s + p[2] * c];
  const positions: number[] = [];
  const uvs: number[] = [];
  for (const face of faces) {
    const [a, b, cc, d] = face.corners as [V, V, V, V];
    for (const tri of [...split([a, b, cc], face.level), ...split([a, cc, d], face.level)]) {
      for (const p of tri) {
        positions.push(...turned(p));
        // UVs inside the chosen half, varied over the face so the noise is sampled at many places.
        const along = (p[0] + p[2] + 1) / 2, up = p[1];
        uvs.push(face.flat ? 0.55 + 0.4 * Math.min(1, Math.max(0, along)) : 0.05 + 0.4 * Math.min(1, Math.max(0, along)), 0.05 + 0.9 * up);
      }
    }
  }
  const doc = new Document();
  const buffer = doc.createBuffer();
  const prim = doc.createPrimitive()
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(positions)).setBuffer(buffer))
    .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(uvs)).setBuffer(buffer));
  if (textured) {
    const image = doc.createTexture('base').setImage(await texture()).setMimeType('image/png');
    prim.setMaterial(doc.createMaterial('m').setBaseColorTexture(image));
  }
  const node = doc.createNode('block').setMesh(doc.createMesh('block').addPrimitive(prim));
  doc.createScene('scene').addChild(node);
  doc.getRoot().setDefaultScene(doc.getRoot().listScenes()[0]!);
  return doc;
}

const hallway = { schemaVersion: 1, userCompletedScanPass: false, shotsTaken: 23, scanPasses: 1, completedScanPasses: 0 };
const allRound = { schemaVersion: 1, userCompletedScanPass: true, shotsTaken: 60, scanPasses: 1, completedScanPasses: 1 };

describe('side names are the review renders\' (review M2 of 2026-11-16)', () => {
  it('each side is the face the render of that name looks at: its outward normal points to that render\'s camera', async () => {
    // The cameras as `render.py` places them (Blender axes), read from its source, against the shared table (glTF axes).
    const python = await readFile(new URL('./render.py', import.meta.url), 'utf8');
    const placed = Object.fromEntries([...python.matchAll(/\('(\w+)',\((-?\d),(-?\d),(-?\d)\)\)/g)].map((m) => [m[1]!, [Number(m[2]), Number(m[3]), Number(m[4])]]));
    const toBlender = ([x, y, z]: readonly number[]) => [x!, -z! || 0, y!];
    for (const view of ['front', 'back', 'left', 'right'] as const) expect(toBlender(VIEW_DIRECTIONS[view])).toEqual(placed[view]);
    expect(SIDE_OF).toEqual({ posZ: 'back', negZ: 'front', posX: 'right', negX: 'left' });
  });

  it.each([
    ['front', 0], ['back', Math.PI], ['left', Math.PI / 2], ['right', -Math.PI / 2],
  ] as const)('the unseen face turned towards the "%s" render\'s camera is flagged as %s', async (side, turn) => {
    // The unseen face's normal starts at -Z; `turn` about +Y brings it to the camera of `side` (VIEW_DIRECTIONS).
    const normal = [-Math.sin(turn) * 1, 0, -Math.cos(turn)].map((value) => Math.round(value));
    expect(normal.map((value) => value || 0)).toEqual([...VIEW_DIRECTIONS[side]]);
    expect(fileSuspectedSide((await measureClosedSide(await block({ turn })))!)).toBe(side);
  });
});

describe('measureClosedSide', () => {
  it('measures a closed block with an unseen -Z face: closed, the corners there off the floor, that face coarse and plain; it is the "front" render\'s', async () => {
    const signals = (await measureClosedSide(await block()))!;
    expect(signals.closed).toBe(true);
    expect(signals.boundaryEdgeCount).toBe(0);
    expect(signals.yaw).toBeCloseTo(0, 6);
    expect(signals.height).toBeCloseTo(1, 6);
    expect(signals.corners['back-left']).toBeCloseTo(0, 6);
    expect(signals.corners['back-right']).toBeCloseTo(0, 6);
    // The lowest point of the -Z quarter: the sloping underside's lowest vertex in it, between 0.15 m (mid-depth) and 0.3 m.
    for (const corner of ['front-left', 'front-right'] as const) {
      expect(signals.corners[corner]).toBeGreaterThan(0.15);
      expect(signals.corners[corner]).toBeLessThanOrEqual(0.3 + 1e-6);
    }
    expect(signals.sides.back.triangles).toBe(2 * 3 ** 4);
    expect(signals.sides.front.triangles).toBe(2);
    expect(signals.sides.back.area).toBeCloseTo(1, 6);
    expect(signals.sides.front.area).toBeCloseTo(0.7, 6);
    expect(signals.sides.front.contrast).toBeCloseTo(0, 6);
    expect(signals.sides.back.contrast!).toBeGreaterThan(0.1);
    expect(fileSuspectedSide(signals)).toBe('front');
  });

  it('a block whose -Z face was shot like the rest is not flagged from the file', async () => {
    const signals = (await measureClosedSide(await block({ backLevel: 4, backFlat: false })))!;
    expect(signals.closed).toBe(true);
    expect(signals.sides.front.triangles).toBe(2 * 3 ** 4);
    expect(fileSuspectedSide(signals)).toBeNull();
  });

  it('a texture over the size limit is not decoded: no contrast, the other signals are still measured (review m4)', async () => {
    const doc = await block();
    const big = await sharp({ create: { width: 4097, height: 4096, channels: 3, background: '#808080' } }).png({ compressionLevel: 9 }).toBuffer();
    doc.getRoot().listTextures()[0]!.setImage(new Uint8Array(big));
    const signals = (await measureClosedSide(doc))!;
    expect(signals.closed).toBe(true);
    expect(signals.sides.front.contrast).toBeNull();
    expect(signals.sides.back.triangles).toBe(2 * 3 ** 4);
  });

  it('is not measured with more points than its largest triangle list can have (GENEL-27)', async () => {
    const doc = new Document(), buffer = doc.createBuffer();
    const points = doc.createAccessor().setType('VEC3').setArray(new Float32Array(3 * (3 * CLOSED_SIDE_MAX_TRIANGLES + 1))).setBuffer(buffer);
    const prim = doc.createPrimitive().setAttribute('POSITION', points).setIndices(doc.createAccessor().setArray(new Uint16Array([0, 1, 2])).setBuffer(buffer));
    doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
    expect(await measureClosedSide(doc)).toBeNull();
  });

  it('an open mesh is not "closed by the reconstruction": v2 handles openings', async () => {
    const signals = (await measureClosedSide(await block({ open: true })))!;
    expect(signals.closed).toBe(false);
    expect(signals.boundaryEdgeCount).toBe(4);
    expect(fileSuspectedSide(signals)).toBeNull();
  });

  it('without a texture there is no contrast, and the file alone flags nothing (under-flagging)', async () => {
    const signals = (await measureClosedSide(await block({ textured: false })))!;
    expect(signals.sides.front.contrast).toBeNull();
    expect(fileSuspectedSide(signals)).toBeNull();
  });

  it('works in the footprint frame: a block turned 30° is flagged on the same side', async () => {
    const signals = (await measureClosedSide(await block({ turn: Math.PI / 6 })))!;
    // The frame turns back by the same angle (the yaw is the frame's turn from the file's axes).
    expect(signals.yaw).toBeCloseTo(-Math.PI / 6, 3);
    expect(signals.closed).toBe(true);
    expect(fileSuspectedSide(signals)).toBe('front');
  });

  it('a block turned half round is flagged on the side the "back" render now shows: no side is assumed to be the product\'s front', async () => {
    const signals = (await measureClosedSide(await block({ turn: Math.PI })))!;
    expect(fileSuspectedSide(signals)).toBe('back');
  });

  it('an empty document has nothing to measure', async () => {
    const doc = new Document();
    doc.getRoot().setDefaultScene(doc.createScene('s'));
    expect(await measureClosedSide(doc)).toBeNull();
  });
});

describe('fileSuspectedSide: every signal must agree on one side', () => {
  let base: FileSignals;
  it.each([
    ['the mesh is open', (s: FileSignals) => { s.closed = false; }],
    ['the side stands on the floor', (s: FileSignals) => { s.corners['front-left'] = 0; s.corners['front-right'] = 0; }],
    ['the opposite side is off the floor too', (s: FileSignals) => { s.corners['back-left'] = 0.2; }],
    ['the side is barely coarser than its opposite', (s: FileSignals) => { s.sides.front.trianglesPerM2 = s.sides.back.trianglesPerM2! / (CLOSED_SIDE_DENSITY_RATIO * 0.99); }],
    ['the side is as detailed as its opposite', (s: FileSignals) => { s.sides.front.contrast = s.sides.back.contrast! * (CLOSED_SIDE_CONTRAST_RATIO * 1.01); }],
    ['the side is too small to compare', (s: FileSignals) => { s.sides.front.area = 0.01; }],
  ])('no flag when %s', async (_name, change) => {
    base ??= (await measureClosedSide(await block()))!;
    const signals: FileSignals = structuredClone(base);
    expect(fileSuspectedSide(signals)).toBe('front');
    change(signals);
    expect(fileSuspectedSide(signals)).toBeNull();
  });
});

describe('closedSideRecord: the phone\'s fact is the strong basis', () => {
  it('the phone alone flags, whatever the file shows', async () => {
    const seen = (await measureClosedSide(await block({ backLevel: 4, backFlat: false })))!;
    const record = closedSideRecord(seen, hallway);
    expect(record).toMatchObject({ schemaVersion: 1, code: 'CLOSED_SIDE_SUSPECTED', basis: ['PHONE_NO_SCAN_PASS'], side: null, phone: 'NO_SCAN_PASS' });
    // Also when the file could not be measured (Blender off or not, a failed measurement, a huge input).
    expect(closedSideRecord(null, hallway)).toMatchObject({ code: 'CLOSED_SIDE_SUSPECTED', basis: ['PHONE_NO_SCAN_PASS'], file: null });
  });
  it('the file alone flags an old app\'s scan, and both bases are recorded when both hold', async () => {
    const unseen = (await measureClosedSide(await block()))!;
    expect(closedSideRecord(unseen, null)).toMatchObject({ code: 'CLOSED_SIDE_SUSPECTED', basis: ['FILE_SIGNALS'], side: 'front', phone: 'UNKNOWN' });
    expect(closedSideRecord(unseen, hallway)).toMatchObject({ basis: ['PHONE_NO_SCAN_PASS', 'FILE_SIGNALS'], side: 'front' });
    // A completed pass does not hide what the file shows.
    expect(closedSideRecord(unseen, allRound)).toMatchObject({ basis: ['FILE_SIGNALS'], phone: 'SCAN_PASS' });
  });
  it('nothing suspected: the record says so and keeps the measurements', async () => {
    const seen = (await measureClosedSide(await block({ backLevel: 4, backFlat: false })))!;
    const record = closedSideRecord(seen, allRound);
    expect(record).toMatchObject({ code: null, basis: [], side: null, phone: 'SCAN_PASS' });
    expect(record.file?.sides.front.triangles).toBe(2 * 3 ** 4);
    expect(JSON.parse(JSON.stringify(record))).toEqual(record);
  });
  it('missing or foreign facts are UNKNOWN, never "complete"', () => {
    for (const facts of [null, undefined, 'x', [], {}, { schemaVersion: 3, userCompletedScanPass: false }, { schemaVersion: 1, userCompletedScanPass: 'false' },
      { schemaVersion: 2, userCompletedScanPass: 'false' }]) {
      expect(phoneFact(facts)).toBe('UNKNOWN');
    }
    expect(phoneFact(hallway)).toBe('NO_SCAN_PASS');
    expect(phoneFact(allRound)).toBe('SCAN_PASS');
    expect(closedSideRecord(null, undefined)).toEqual({ schemaVersion: 1, code: null, basis: [], side: null, phone: 'UNKNOWN', file: null });
  });
  it('captureFacts version 2 (with frame poses) is read like version 1', () => {
    const poses = { framePosesStatus: 'RECORDED', framePoses: [{ index: 0, transform: Array(16).fill(0) }] };
    expect(phoneFact({ ...hallway, schemaVersion: 2, ...poses })).toBe('NO_SCAN_PASS');
    expect(phoneFact({ ...allRound, schemaVersion: 2, ...poses })).toBe('SCAN_PASS');
    expect(phoneFact({ ...allRound, schemaVersion: 2 })).toBe('SCAN_PASS');
    expect(closedSideRecord(null, { ...hallway, schemaVersion: 2, ...poses })).toMatchObject({ code: 'CLOSED_SIDE_SUSPECTED', basis: ['PHONE_NO_SCAN_PASS'] });
  });
});

const realScan = process.env.CLOSED_SIDE_REAL_SCAN;
describe.skipIf(!realScan)('a real scan (opt-in, read-only)', () => {
  it('measures it and names the side', async () => {
    const doc = await new NodeIO().readBinary(new Uint8Array(await readFile(realScan!)));
    const signals = (await measureClosedSide(doc))!;
    console.log(JSON.stringify({ side: fileSuspectedSide(signals), signals }, null, 1));
    expect(signals.closed).toBe(true);
    // The chair's own back is at -Z (OC-07-eval.md, "front is +Z"): the render called "front" shows it.
    expect(fileSuspectedSide(signals)).toBe('front');
  });
});
