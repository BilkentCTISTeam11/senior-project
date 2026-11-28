import { describe, expect, it } from 'vitest';
import valid from './__fixtures__/capture-manifest-v2.json';
import invalid from './__fixtures__/capture-manifest-v2.invalid.json';
import { CAPTURE_MAX_FRAMES, CAPTURE_SIDES, captureDepthFrames, captureManifestOf, parseCaptureManifest, toDepthFrame, type CaptureDepth } from './capture';
import { backProject } from './depth';

/** One invalid case: raw JSON text, or a path into the valid fixture set to `value` or deleted. */
interface Case { name: string; json?: string; path?: (string | number)[]; value?: unknown; delete?: boolean }

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function mutated(c: Case): string {
  if (c.json !== undefined) return c.json;
  const root = clone(valid) as unknown as Record<string | number, unknown>;
  let node: Record<string | number, unknown> = root;
  const path = c.path ?? [];
  for (const key of path.slice(0, -1)) node = node[key] as Record<string | number, unknown>;
  const last = path[path.length - 1]!;
  if (c.delete) delete node[last];
  else node[last] = c.value;
  return JSON.stringify(root);
}

describe('parseCaptureManifest (manifest v2, §12.3)', () => {
  it('accepts the shared fixture and returns it unchanged', () => {
    expect(parseCaptureManifest(JSON.stringify(valid))).toEqual(valid);
  });

  it('drops unknown keys', () => {
    const parsed = parseCaptureManifest(JSON.stringify({ ...valid, extra: 1, frames: valid.frames.map((f) => ({ ...f, extra: 2 })) }));
    expect(parsed).toEqual(valid);
    expect(parsed).not.toHaveProperty('extra');
    expect(parsed!.frames[0]).not.toHaveProperty('extra');
  });

  it('accepts a null declared size, a null box, empty lists and hints, 1 and 40 frames', () => {
    const base = clone(valid);
    expect(captureManifestOf({ ...base, declared: null, box: null, declaredUnseen: [], notShot: [], materialHints: {} })).toMatchObject({ declared: null, box: null });
    expect(captureManifestOf({ ...base, frames: [base.frames[0]] })?.frames).toHaveLength(1);
    const many = Array.from({ length: CAPTURE_MAX_FRAMES }, (_, i) => {
      const f = clone(base.frames[1]!);
      const s = String(i).padStart(3, '0');
      return { ...f, index: i, image: { ...f.image, file: `${s}.jpg` } };
    });
    expect(captureManifestOf({ ...base, frames: many })?.frames).toHaveLength(40);
    const tooMany = [...many, { ...many[0]!, index: 40, image: { ...many[0]!.image, file: '040.jpg' } }];
    expect(captureManifestOf({ ...base, frames: tooMany })).toBeNull();
  });

  it('§21.2/§21.4/§21.9: face, faceConfidence, productYaw, turnEpoch, productShift and captureMode are optional; an older manifest without them reads unchanged', () => {
    const older = clone(valid) as unknown as { captureMode?: unknown; droppedRequests?: unknown; frames: Record<string, unknown>[] };
    delete older.captureMode;
    delete older.droppedRequests;
    for (const frame of older.frames) {
      delete frame.face; delete frame.faceConfidence; delete frame.productYaw; delete frame.turnEpoch; delete frame.productShift;
      delete frame.turnPivot; delete frame.turnUnresolved;
    }
    const parsed = captureManifestOf(older);
    expect(parsed).toEqual(older);
    expect(parsed).not.toHaveProperty('captureMode');
    expect(parsed).not.toHaveProperty('droppedRequests');
    for (const frame of parsed!.frames) for (const key of ['face', 'faceConfidence', 'productYaw', 'turnEpoch', 'productShift', 'turnPivot', 'turnUnresolved']) expect(frame).not.toHaveProperty(key);
    // A label without the AI's confidence (the phone's own estimate), unknown, and any finite yaw are read.
    const own = clone(valid) as unknown as { frames: Record<string, unknown>[] };
    delete own.frames[0]!.turnUnresolved;
    Object.assign(own.frames[0]!, { face: 'unknown', productYaw: -7.5 });
    delete own.frames[2]!.faceConfidence;
    expect(captureManifestOf(own)?.frames[0]).toMatchObject({ face: 'unknown', productYaw: -7.5 });
    expect(captureManifestOf(own)?.frames[2]).not.toHaveProperty('faceConfidence');
  });

  it('§23 P1 follow-up 2: droppedRequests is kept as the phone wrote it (a unique list of sides), any side and the empty list read', () => {
    const parsed = captureManifestOf(clone(valid));
    expect(parsed?.droppedRequests).toEqual(['bottom', 'left']);
    expect(parsed?.declaredUnseen).toEqual(['back']);
    for (const side of CAPTURE_SIDES) expect(captureManifestOf({ ...clone(valid), droppedRequests: [side] })?.droppedRequests).toEqual([side]);
    expect(captureManifestOf({ ...clone(valid), droppedRequests: [...CAPTURE_SIDES] })?.droppedRequests).toEqual([...CAPTURE_SIDES]);
    // The phone never writes an empty list, but its reader accepts one; so does this one (it mirrors the rule).
    expect(captureManifestOf({ ...clone(valid), droppedRequests: [] })?.droppedRequests).toEqual([]);
    for (const bad of [null, 'left', ['left', 'left'], ['side'], [1], {}]) expect(captureManifestOf({ ...clone(valid), droppedRequests: bad })).toBeNull();
  });

  it('§23 P1.7: bottom is a face the manifest reads (the AI may now label the underside)', () => {
    const under = clone(valid) as unknown as { frames: Record<string, unknown>[] };
    Object.assign(under.frames[2]!, { face: 'bottom', faceConfidence: 0.85 });
    expect(captureManifestOf(under)?.frames[2]).toMatchObject({ face: 'bottom', faceConfidence: 0.85 });
  });

  it('§21.9: the shared fixture carries captureMode, turnEpoch and productShift; each mode and any epoch ≥ 0 and finite shift are read', () => {
    const parsed = captureManifestOf(clone(valid));
    expect(parsed?.captureMode).toBe('both');
    expect(parsed?.frames[2]).toMatchObject({ productYaw: 0.42, turnEpoch: 0, productShift: [0.03, -0.02] });
    for (const mode of ['walk', 'turn', 'both'] as const) expect(captureManifestOf({ ...clone(valid), captureMode: mode })?.captureMode).toBe(mode);
    const other = clone(valid) as unknown as { frames: Record<string, unknown>[] };
    Object.assign(other.frames[0]!, { turnEpoch: 7, productShift: [-1.5, 2.25] });
    expect(captureManifestOf(other)?.frames[0]).toMatchObject({ turnEpoch: 7, productShift: [-1.5, 2.25] });
  });

  it('§21.10: the shared fixture carries turnPivot (frame 2) and turnUnresolved (frame 0); any finite pivot is read, only the literal true', () => {
    const parsed = captureManifestOf(clone(valid));
    expect(parsed?.frames[2]).toMatchObject({ turnPivot: [0.12, -1.85] });
    expect(parsed?.frames[0]).toMatchObject({ turnUnresolved: true });
    expect(parsed?.frames[1]).not.toHaveProperty('turnPivot');
    expect(parsed?.frames[1]).not.toHaveProperty('turnUnresolved');
    const other = clone(valid) as unknown as { frames: Record<string, unknown>[] };
    Object.assign(other.frames[1]!, { turnPivot: [-3.5, 0], turnUnresolved: true });
    expect(captureManifestOf(other)?.frames[1]).toMatchObject({ turnPivot: [-3.5, 0], turnUnresolved: true });
    const missingCoordinate = Array<number>(2);
    missingCoordinate[0] = 0.2;
    other.frames[1]!.turnPivot = missingCoordinate;
    expect(captureManifestOf(other)).toBeNull();
  });

  it.each((invalid as Case[]).map((c) => [c.name, c] as const))('rejects %s', (_name, c) => {
    expect(parseCaptureManifest(mutated(c))).toBeNull();
  });

  it('has the invalid cases the phone reader is tested with (one shared list)', () => {
    expect((invalid as Case[]).length).toBeGreaterThanOrEqual(110);
    expect(new Set((invalid as Case[]).map((c) => c.name)).size).toBe((invalid as Case[]).length);
  });
});

describe('the depth frames', () => {
  const depth: CaptureDepth = {
    file: '000.depth', width: 4, height: 3, intrinsics: [4, 4, 2, 1.5],
    transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 1, -2, 1], timestamp: 1,
  };
  const bytes = (values: number[]) => {
    const out = new Uint8Array(values.length * 4);
    const view = new DataView(out.buffer);
    values.forEach((v, i) => view.setFloat32(i * 4, v, true));
    return out;
  };

  it('decodes little-endian Float32 and keeps the depth pose, at scale 1', () => {
    const values = Array.from({ length: 12 }, (_, i) => 1 + i / 10);
    const frame = toDepthFrame(depth, bytes(values), new Uint8Array(12).fill(2));
    expect(Array.from(frame.depth)).toEqual(values.map((v) => Math.fround(v)));
    expect(frame).toMatchObject({ depthWidth: 4, depthHeight: 3, imageWidth: 4, imageHeight: 3, intrinsics: [4, 4, 2, 1.5], transform: depth.transform });
    expect(frame.confidence).toHaveLength(12);
    // The centre pixel's ray: (u + 0.5 - cx) / fx at u = 1 is -0.125, so the world x is 0.5 - 0.125 * d.
    const points = backProject(frame);
    expect(points).toHaveLength(12);
    expect(points[5]!.x).toBeCloseTo(0.5 - 0.125 * Math.fround(1.5), 6);
    expect(points[5]!.z).toBeCloseTo(-2 - Math.fround(1.5), 6);
  });

  it('refuses a file whose length does not match its size', () => {
    expect(() => toDepthFrame(depth, new Uint8Array(47), null)).toThrow('000.depth has 47 bytes, not 48');
    expect(() => toDepthFrame(depth, bytes(Array(12).fill(1)), new Uint8Array(11))).toThrow('not 12');
  });

  it('reads the fixture: frames with depth, skipping no-depth frames and missing files', () => {
    const manifest = parseCaptureManifest(JSON.stringify(valid))!;
    const files = new Map<string, Uint8Array>([
      ['000.depth', bytes(Array(256 * 192).fill(1.2))],
      ['000.conf', new Uint8Array(256 * 192).fill(2)],
      ['002.depth', bytes(Array(256 * 192).fill(0.9))],
    ]);
    const frames = captureDepthFrames(manifest, (name) => files.get(name));
    expect(frames.map((f) => f.index)).toEqual([0, 2]);
    expect(frames[0]!.frame.confidence).not.toBeNull();
    expect(frames[1]!.frame.confidence).toBeNull();
    expect(frames[1]!.frame.transform).toEqual(valid.frames[2]!.depth!.transform);
    files.delete('000.depth');
    expect(captureDepthFrames(manifest, (name) => files.get(name)).map((f) => f.index)).toEqual([2]);
  });
});
