import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { type Mat4, undoCameraPitch, type Vec3 } from './gen-align';
import type { GenView } from './gen-chain';
import { PreviewUnavailable, sf3dLocalPreview } from './preview';
import { httpSf3dClient, sf3dServiceConfig } from './sf3d-client';
import { generatedBox, syntheticObject } from './__fixtures__/synthetic-room';

/** RS-05 (PR-4): the HTTP client of the staging SF3D service (fetch is mocked: no network, no model) and the gravity parity with the bench. */
const KEY = 'test-key-not-a-real-secret-0123456789';
const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('../../../gpu-sf3d/tests/fixtures/gravity-parity.json', import.meta.url)), 'utf8')) as {
  tiltAxis: Vec3; objects: { cameraToWorld: number[]; raw: number[]; level: number[] }[];
};

const obj = syntheticObject({ id: 'chair-1', category: 'chair', size: [0.5, 0.9, 0.55], at: [0, 0], yaw: 0.3, embeddings: [] });
const view = obj.views[0]!;

function f32(points: Float64Array): string {
  const b = Buffer.alloc(points.length * 4);
  points.forEach((v, i) => b.writeFloatLE(v, i * 4));
  return b.toString('base64');
}

function okBody(points = generatedBox([0.5, 0.9, 0.55])) {
  return { glb_b64: Buffer.from('glTF').toString('base64'), points_b64: f32(points), points: points.length / 3, levelled: true, tilt_axis: [-1, 0, 0], dimensions: [1, 2, 1] };
}

function mockFetch(status: number, body: unknown, seen: { url?: string; init?: RequestInit }[] = []): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
}

const crop = async () => new Uint8Array([0xff, 0xd8, 1, 2, 3]);

describe('RS-05 SF3D service config', () => {
  it('no URL = no client; a URL needs a key; defaults', () => {
    expect(sf3dServiceConfig({})).toBeNull();
    expect(() => sf3dServiceConfig({ ROOMSCAN_SF3D_URL: 'http://gpu-sf3d:8000' })).toThrow();
    expect(() => sf3dServiceConfig({ ROOMSCAN_SF3D_URL: 'ftp://x', ROOMSCAN_SF3D_KEY: KEY })).toThrow();
    expect(sf3dServiceConfig({ ROOMSCAN_SF3D_URL: 'http://gpu-sf3d:8000/', ROOMSCAN_SF3D_KEY: KEY })).toEqual({ url: 'http://gpu-sf3d:8000', key: KEY, timeoutMs: 120_000 });
  });
});

describe('RS-05 httpSf3dClient', () => {
  it('sends the crop, the mask and the pose with the key; decodes the levelled samples and the GLB', async () => {
    const seen: { url?: string; init?: RequestInit }[] = [];
    const client = httpSf3dClient({ url: 'http://gpu-sf3d:8000', key: KEY, timeoutMs: 5000, loadCrop: crop, fetch: mockFetch(200, okBody(), seen) });
    const out = await client.reconstruct(view);
    expect(seen[0]!.url).toBe('http://gpu-sf3d:8000/v1/sf3d');
    expect((seen[0]!.init!.headers as Record<string, string>).Authorization).toBe(`Key ${KEY}`);
    const sent = JSON.parse(seen[0]!.init!.body as string);
    expect(Object.keys(sent).sort()).toEqual(['camera_to_world', 'image_b64', 'mask', 'points']);
    expect(sent.camera_to_world).toEqual([...view.meta.cameraToWorld]);
    expect(Buffer.from(sent.mask.data_b64, 'base64').length).toBe(view.mask!.width * view.mask!.height);
    expect(out!.levelled).toBe(true);
    expect(out!.points.length).toBe(generatedBox([0.5, 0.9, 0.55]).length);
    expect(out!.points[0]).toBeCloseTo(generatedBox([0.5, 0.9, 0.55])[0]!, 5);
    expect(Buffer.from(out!.glb!).toString()).toBe('glTF');
  });

  it('busy GPU / missing weights / other errors / malformed answers / no mask keep the box (PreviewUnavailable), never retried', async () => {
    const cases: [number, unknown, string][] = [
      [503, { error_type: 'insufficient_vram', detail: '' }, 'GPU_BUSY'],
      [503, { error_type: 'gpu_busy', detail: '' }, 'GPU_BUSY'],
      [503, { error_type: 'model_unavailable', detail: '' }, 'MODEL_UNAVAILABLE'],
      [401, { error_type: 'unauthorized', detail: '' }, 'CLIENT_FAILED'],
      [500, { error_type: 'internal', detail: '' }, 'CLIENT_FAILED'],
      [200, { ...okBody(), points: 7 }, 'CLIENT_FAILED'],
      [200, { nope: 1 }, 'CLIENT_FAILED'],
    ];
    for (const [status, body, reason] of cases) {
      const seen: unknown[] = [];
      const client = httpSf3dClient({ url: 'http://x:1', key: KEY, timeoutMs: 5000, loadCrop: crop, fetch: mockFetch(status, body, seen as never) });
      await expect(client.reconstruct(view)).rejects.toMatchObject({ reason });
      expect(seen).toHaveLength(1);
    }
    const client = httpSf3dClient({ url: 'http://x:1', key: KEY, timeoutMs: 5000, loadCrop: crop, fetch: mockFetch(200, okBody()) });
    const { mask: _m, ...noMask } = view;
    await expect(client.reconstruct(noMask as GenView)).rejects.toMatchObject({ reason: 'NO_MASK' });
    const noCrop = httpSf3dClient({ url: 'http://x:1', key: KEY, timeoutMs: 5000, loadCrop: async () => null, fetch: mockFetch(200, okBody()) });
    await expect(noCrop.reconstruct(view)).rejects.toBeInstanceOf(PreviewUnavailable);
  });

  it('through the adapter: a busy service surfaces GPU_BUSY (the session ends its background pass on it)', async () => {
    const client = httpSf3dClient({ url: 'http://x:1', key: KEY, timeoutMs: 5000, loadCrop: crop, fetch: mockFetch(503, { error_type: 'gpu_busy' }) });
    await expect(sf3dLocalPreview(client).preview(obj)).rejects.toMatchObject({ reason: 'GPU_BUSY' });
  });
});

describe('RS-05 gravity correction: one owner, same rotation as the bench', () => {
  it('undoCameraPitch about (-1, 0, 0) reproduces the bench\'s corrected SF3D samples (recorded output, 3 objects)', () => {
    for (const o of fixture.objects) {
      const got = undoCameraPitch(Float64Array.from(o.raw), o.cameraToWorld as Mat4, fixture.tiltAxis);
      o.level.forEach((v, i) => expect(got[i]).toBeCloseTo(v, 5));
    }
  });

  it('a levelled answer is not corrected twice: raw + adapter correction == service-levelled + no correction', async () => {
    const o = fixture.objects[1]!;
    const v: GenView = { ...view, meta: { ...view.meta, cameraToWorld: o.cameraToWorld as Mat4 } };
    const subject = { box: obj.box, views: [v] };
    const raw = await sf3dLocalPreview({ reconstruct: async () => ({ points: Float64Array.from(o.raw), tiltAxis: fixture.tiltAxis }) }).preview(subject);
    const lev = await sf3dLocalPreview({ reconstruct: async () => ({ points: Float64Array.from(o.level), tiltAxis: fixture.tiltAxis, levelled: true }) }).preview(subject);
    const twice = await sf3dLocalPreview({ reconstruct: async () => ({ points: Float64Array.from(o.level), tiltAxis: fixture.tiltAxis }) }).preview(subject);
    if (raw.kind !== 'mesh' || lev.kind !== 'mesh' || twice.kind !== 'mesh') throw new Error('mesh expected');
    lev.world.forEach((x, i) => expect(x).toBeCloseTo(raw.world[i]!, 4));
    expect(twice.world.some((x, i) => Math.abs(x - raw.world[i]!) > 1e-3)).toBe(true);
  });
});
