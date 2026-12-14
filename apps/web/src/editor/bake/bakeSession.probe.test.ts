import { describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, PlaneGeometry, Scene } from 'three';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import type { BakeAtlasTextures, BakeTracerApi } from '../render/renderTracerTypes';
import type { EncodedLightmap } from './atlasRasterizer';
import type { BakeManifestV2, DesignBakeRecord } from './bake.api';
import { runClientBake, type BakeSessionDeps } from './bakeSession';
import { DEFAULT_PROBE_ENCODING, encodeProbeByte, probeFaceOrigin } from './probeCodec';
import { isUsableProbeRecord } from './probeDecode';

/**
 * S7-07b part 2: the probe pass inside `runClientBake`, with a GPU-free tracer that knows its output size (atlas or view)
 * and returns a constant radiance per atlas pass and per probe face.
 */

const webp = (chunk: 'VP8L' | 'VP8 ') =>
  new Blob([new Uint8Array([82, 73, 70, 70, 8, 0, 0, 0, 87, 69, 66, 80, ...[...chunk].map((c) => c.charCodeAt(0))])], { type: 'image/webp' });

const room = (): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  floorPolygon: [
    [0, 0],
    [5, 0],
    [5, 4],
    [0, 4],
  ],
});

const sceneDoc = (lit: boolean): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'r1',
  floor: { key: 'oak-warm' },
  defaultWall: { key: 'white-warm' },
  walls: [],
  openings: [],
  lighting: {
    preset: 'DAYLIGHT',
    fixtureItemId: null,
    exterior: { azimuth: 140, elevation: 45, intensity: 1, mode: 'SUN' },
    fixtures: lit ? [{ itemId: 'lamp-1', on: true, intensity: 1 }] : [],
  },
  items: lit
    ? [{ id: 'lamp-1', productId: 'prod-lamp', variantId: null, assetVersion: 1, anchor: 'CEILING', origin: 'MANUAL', position: { x: 2.5, y: 2.6, z: 2 }, rotationY: 0 }]
    : [],
});

const products = { 'prod-lamp': { id: 'prod-lamp', fixtureType: 'SPOT', width: 0.2, depth: 0.2, height: 0.1 } as never };

/** A 5 × 4 m floor and a wall: the floor alone is 420 × 336 texels at 84 tpm, so the plan is 512 or 1024 with a block. */
function liveScene(): Scene {
  const scene = new Scene();
  const wall = new Mesh(new BoxGeometry(5, 2.7, 0.2), new MeshStandardMaterial({ color: 0xdddddd }));
  wall.name = 'wall-0';
  scene.add(wall);
  const floor = new Mesh(new PlaneGeometry(5, 4), new MeshStandardMaterial({ color: 0xbbbbbb }));
  floor.name = 'floor-inner';
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);
  const item = new Group();
  item.name = 'placed-item-lamp-1';
  item.add(new Mesh(new BoxGeometry(0.3, 0.2, 0.3), new MeshStandardMaterial({ color: 0xcccccc })));
  scene.add(item);
  return scene;
}

/** Radiance of probe view number n (0-based over the bake): distinct per face and per time of day. */
const viewRadiance = (n: number): [number, number, number] => [0.02 * (n + 1), 0.015 * (n + 1), 0.01 * (n + 1)];

function sizedTracer(opts: { withView?: boolean; failViewAt?: number } = {}) {
  let w = 0;
  let h = 0;
  let avg = 0;
  let views = 0;
  let inView = false;
  const log: string[] = [];
  const atlas = (a: BakeAtlasTextures) => {
    w = a.width;
    h = a.height;
    avg = 0;
    inView = false;
  };
  const fill = (rgb: readonly [number, number, number]) => {
    const out = new Float32Array(w * h * 4);
    for (let i = 0; i < out.length; i += 4) out.set([rgb[0], rgb[1], rgb[2], 1], i);
    return out;
  };
  const setView = vi.fn((_camera: unknown, width: number, height: number) => {
    if (opts.failViewAt !== undefined && views === opts.failViewAt) throw new Error('view kernel failed');
    log.push(`view:${views}`);
    views++;
    w = width;
    h = height;
    avg = 0;
    inView = true;
  });
  const tracer: BakeTracerApi = {
    limits: [],
    build: vi.fn((_s, a: BakeAtlasTextures) => {
      log.push(`build:${a.width}`);
      atlas(a);
    }),
    setAtlas: vi.fn((a: BakeAtlasTextures) => {
      log.push(`atlas:${a.width}`);
      atlas(a);
    }),
    updateLights: vi.fn(() => {
      log.push('lights');
      avg = 0;
    }),
    sample: vi.fn(async () => {
      avg += 64;
    }),
    counts: vi.fn(async () => ({ min: avg, avg })),
    denoise: vi.fn(async () => (inView ? fill(viewRadiance(views - 1)) : fill([0.5, 0.45, 0.4]))),
    readHdr: vi.fn(async () => fill([0, 0, 0])),
    onFault: () => undefined,
    dispose: vi.fn(async () => undefined),
    ...(opts.withView === false ? {} : { setView }),
  };
  return { tracer, setView, log };
}

async function bake(tracer: BakeTracerApi, opts: { lit?: boolean; lossyShell?: boolean } = {}) {
  const encoded: EncodedLightmap[] = [];
  let resolution = 0;
  const deps: BakeSessionDeps = {
    checkCapability: async () => ({ ok: true }),
    // The tracer opens at the shell atlas size: later encodes of that width are the two shells.
    openBakeTracer: async (o) => {
      resolution = o.width;
      return { ok: true, tracer };
    },
    encodeWebp: async (e) => {
      encoded.push(e);
      return webp(opts.lossyShell && e.width === resolution && resolution > 0 ? 'VP8 ' : 'VP8L');
    },
    upload: async (input) =>
      ({
        id: 'b',
        designId: input.designId,
        designVersion: input.designVersion,
        sceneSignature: input.sceneSignature,
        resolution: input.resolution,
        itemResolution: input.itemResolution,
        manifest: input.manifest,
        dayShellUrl: 'https://s3.test/d.webp',
        nightShellUrl: 'https://s3.test/n.webp',
        dayItemsUrl: null,
        nightItemsUrl: null,
        totalBytes: 1,
        createdAt: '2026-12-14T00:00:00.000Z',
      }) satisfies DesignBakeRecord,
  };
  const result = await runClientBake({
    designId: 'd1',
    designVersion: 1,
    room: room(),
    scene: sceneDoc(opts.lit ?? true),
    products,
    liveScene: liveScene(),
    maxResolution: 1024,
    samplesPerTexel: 16,
    signal: new AbortController().signal,
    onProgress: () => undefined,
    deps,
  });
  const manifest = result.bake.manifest as BakeManifestV2;
  const shells = encoded.filter((e) => e.width === result.bake.resolution && e.height === result.bake.resolution);
  return { manifest, shells, resolution: result.bake.resolution };
}

describe('S7-07b bake: the probe pass (§8 B3, B4, B5)', () => {
  it('captures six views per time of day after the atlas passes, writes both blocks and records the probe', async () => {
    const { tracer, setView, log } = sizedTracer();
    const { manifest, shells, resolution } = await bake(tracer);
    const probe = manifest.probe!;
    expect(isUsableProbeRecord(probe)).toBe(true);
    expect([64, 128]).toContain(probe.face);
    expect(probe.encoding).toEqual(DEFAULT_PROBE_ENCODING);
    expect(probe.position[1]).toBe(1.5);
    expect(probe.box.yaw).toBe(0);
    expect(probe.box.center).toEqual([2.5, 1.35, 2]);
    expect(probe.box.halfExtents).toEqual([2.5, 1.35, 2]);
    expect(probe.fill).toBe(1);
    expect(probe.x + 3 * probe.face).toBeLessThanOrEqual(resolution);
    expect(probe.y + 2 * probe.face).toBeLessThanOrEqual(resolution);
    expect(setView).toHaveBeenCalledTimes(12);
    for (const call of setView.mock.calls) expect([call[1], call[2]]).toEqual([probe.face, probe.face]);
    // Order: day atlas passes, 6 day views, back to the shell atlas for the night, night passes, 6 night views last.
    const firstNightAtlas = log.indexOf('lights') - 1;
    expect(log[firstNightAtlas]).toBe(`atlas:${resolution}`);
    expect(log.slice(firstNightAtlas - 6, firstNightAtlas)).toEqual(['view:0', 'view:1', 'view:2', 'view:3', 'view:4', 'view:5']);
    expect(log.slice(-6)).toEqual(['view:6', 'view:7', 'view:8', 'view:9', 'view:10', 'view:11']);

    // The blocks hold x = gains ⊙ (k · L) per face, log-encoded, A = 255; day in the day shell, night in the night shell.
    expect(shells).toHaveLength(2);
    const [dayShell, nightShell] = shells as [EncodedLightmap, EncodedLightmap];
    for (const [image, mode, base] of [
      [dayShell, manifest.day, 0],
      [nightShell, manifest.night, 6],
    ] as const) {
      const k = mode.displayExposure;
      const gains = mode.whiteBalance!;
      for (let f = 0; f < 6; f++) {
        const L = viewRadiance(base + f);
        const o = probeFaceOrigin(f, probe.face);
        for (const [i, j] of [
          [0, 0],
          [probe.face - 1, probe.face - 1],
          [5, 9],
        ] as const) {
          const at = ((probe.y + o.y + j) * image.width + probe.x + o.x + i) * 4;
          for (let c = 0; c < 3; c++) expect(image.srgbRgba[at + c]).toBe(encodeProbeByte(gains[c]! * k * L[c]!));
          expect(image.srgbRgba[at + 3]).toBe(255);
        }
      }
    }
  });

  it('a dark night bakes the day probe only (the live view reuses it at intensity 0)', async () => {
    const { tracer, setView } = sizedTracer();
    const { manifest } = await bake(tracer, { lit: false });
    expect(manifest.nightHasLitFixtures).toBe(false);
    expect(manifest.probe).toBeDefined();
    expect(setView).toHaveBeenCalledTimes(6);
  });

  it('no probe, but a good bake, when the tracer has no view entry point or a view fails', async () => {
    const without = await bake(sizedTracer({ withView: false }).tracer);
    expect(without.manifest.probe).toBeUndefined();
    expect(without.manifest.shellCharts.length).toBeGreaterThan(0);

    const failing = sizedTracer({ failViewAt: 2 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failed = await bake(failing.tracer);
    expect(failed.manifest.probe).toBeUndefined();
    // The night pass skips its probe once the day probe is lost (one record covers both).
    expect(failing.setView).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('no probe when a shell would not be lossless WebP (upload-cap re-encode or an encoder ignoring quality 1)', async () => {
    const { manifest } = await bake(sizedTracer().tracer, { lossyShell: true });
    expect(manifest.probe).toBeUndefined();
  });
});
