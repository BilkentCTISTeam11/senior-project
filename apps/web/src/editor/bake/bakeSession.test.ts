import { describe, expect, it, vi } from 'vitest';
import { BoxGeometry, DataTexture, PlaneGeometry, Group, Mesh, MeshStandardMaterial, OrthographicCamera, RGBAFormat, Scene, UnsignedByteType } from 'three';
import { renderLighting } from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { buildRenderScene } from '../render/buildRenderScene';
import type { BakeTracerApi } from '../render/renderTracerTypes';
import type { BakeManifest, DesignBakeRecord } from './bake.api';
import { runClientBake } from './bakeSession';
import { BAKE_DISPLAY_TARGET, BAKE_K_MAX, BAKE_K_MIN } from './atlasRasterizer';
import { NIGHT_SHARE_MAX, NIGHT_SHARE_MIN, nightShare } from '../render/exposure';

/** A minimal RIFF/WEBP container header (the bake checks the encoder output before tracing). */
const fakeWebp = () =>
  new Blob([new Uint8Array([82, 73, 70, 70, 8, 0, 0, 0, 87, 69, 66, 80, 86, 80, 56, 76])], { type: 'image/webp' });

function makeRoom(): RoomDocument {
  return {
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
      [4, 0],
      [4, 3],
      [0, 3],
    ],
  };
}

function makeScene(withLitLamp: boolean): SceneDocument {
  return {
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
      fixtures: withLitLamp ? [{ itemId: 'lamp-1', on: true, intensity: 1 }] : [],
    },
    items: withLitLamp
      ? [
          {
            id: 'lamp-1',
            productId: 'prod-lamp',
            variantId: null,
            assetVersion: 1,
            anchor: 'CEILING',
            origin: 'MANUAL',
            position: { x: 2, y: 2.6, z: 1.5 },
            rotationY: 0,
          },
        ]
      : [],
  };
}

function makeLiveScene(): Scene {
  const scene = new Scene();
  const wall = new Mesh(new BoxGeometry(4, 2.7, 0.2), new MeshStandardMaterial({ color: 0xdddddd }));
  wall.name = 'wall-0';
  scene.add(wall);
  // A single-plane receiver (RoomShell's inner walls, floor and ceiling are planes like this one).
  const floor = new Mesh(new PlaneGeometry(4, 3), new MeshStandardMaterial({ color: 0xbbbbbb }));
  floor.name = 'floor-inner';
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);
  const itemGroup = new Group();
  itemGroup.name = 'placed-item-lamp-1';
  const body = new Mesh(new BoxGeometry(0.3, 0.2, 0.3), new MeshStandardMaterial({ color: 0xcccccc }));
  itemGroup.add(body);
  scene.add(itemGroup);
  return scene;
}

function makeFakeTracer(opts?: { sppStep?: number; stallOnSample?: boolean }) {
  let avg = 0;
  const step = opts?.sppStep ?? 16;
  const build = vi.fn(() => {
    avg = 0;
  });
  const setAtlas = vi.fn(() => {
    avg = 0;
  });
  const updateLights = vi.fn(() => {
    avg = 0;
  });
  const sample = vi.fn(async () => {
    if (opts?.stallOnSample) {
      await new Promise((r) => setTimeout(r, 20));
    }
    avg += step;
  });
  const counts = vi.fn(async () => ({ min: avg, max: avg, avg }));
  const denoise = vi.fn(async () => {
    const out = new Float32Array(256 * 256 * 4);
    for (let i = 0; i < out.length; i += 4) {
      out[i] = 0.5;
      out[i + 1] = 0.45;
      out[i + 2] = 0.4;
      out[i + 3] = 1;
    }
    return out;
  });
  const readHdr = vi.fn(async () => new Float32Array(256 * 256 * 4));
  const dispose = vi.fn(async () => undefined);

  const tracer: BakeTracerApi = {
    limits: [],
    build,
    setAtlas,
    updateLights,
    sample,
    counts,
    denoise,
    readHdr,
    onFault: () => () => undefined,
    dispose,
  };
  return { tracer, build, setAtlas, updateLights, sample, denoise, dispose };
}

describe('runClientBake', () => {
  it('refuses to run when capability check reports PHONE', async () => {
    const controller = new AbortController();
    await expect(
      runClientBake({
        designId: 'd1',
        designVersion: 1,
        room: makeRoom(),
        scene: makeScene(true),
        products: {},
        liveScene: makeLiveScene(),
        maxResolution: 256,
        samplesPerTexel: 16,
        signal: controller.signal,
        onProgress: () => undefined,
        deps: {
          checkCapability: async () => ({ ok: false, reason: 'PHONE' }),
        },
      }),
    ).rejects.toThrow(/PHONE/);
  });

  it('stops before GPU allocation or upload if the product changes during IES resolution', async () => {
    let current = true;
    const upload = vi.fn();
    const openBakeTracer = vi.fn();
    await expect(runClientBake({
      designId: 'd', designVersion: 1, room: makeRoom(), scene: makeScene(true), liveScene: makeLiveScene(),
      products: { 'prod-lamp': { id: 'prod-lamp', fixtureType: 'CHANDELIER', width: 0.6, height: 0.5,
        depth: 0.6, anchorType: 'CEILING', lightSpec: { customIes: { url: '/ies/fixture' } } } as never },
      maxResolution: 256, signal: new AbortController().signal, onProgress() {}, isCurrent: () => current,
      deps: {
        upload, openBakeTracer, checkCapability: async () => ({ ok: true }), encodeWebp: async () => fakeWebp(),
        fetchIesText: async () => { current = false; return 'invalid'; },
      },
    })).rejects.toMatchObject({ code: 'BAKE_SCENE_CHANGED' });
    expect(current).toBe(false);
    expect(openBakeTracer).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it.each(['invalid GPU pass', 'zero progress', 'nonfinite count', 'stale', 'loading placeholder', 'failed fixture', 'failed furniture and zero progress'] as const)(
    'does not upload a partial atlas after %s', async (issue) => {
      const fake = makeFakeTracer({ sppStep: issue.endsWith('zero progress') ? 0 : issue === 'nonfinite count' ? NaN : 8 });
      const live = makeLiveScene();
      if (issue === 'loading placeholder' || issue.startsWith('failed')) {
        const box = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
        box.userData.renderPlaceholder = issue === 'failed fixture' ? 'failed-fixture' : issue === 'loading placeholder' ? 'loading' : 'failed-model';
        live.add(box);
      }
      let fault = () => {};
      let current = true;
      fake.tracer.onFault = (listener) => { fault = () => listener({ kind: 'GPU_ERROR', message: 'invalid atlas' }); };
      fake.tracer.sample = async () => {
        if (issue === 'invalid GPU pass') fault();
        if (issue === 'stale') current = false;
        await fake.sample();
      };
      const upload = vi.fn();
      const code = issue === 'failed fixture' ? 'BAKE_MODEL_FAILED' : issue === 'stale' ? 'BAKE_SCENE_CHANGED' : issue === 'loading placeholder' ? 'BAKE_MODEL_LOADING' : 'BAKE_GPU_ERROR';
      await expect(runClientBake({
        designId: 'd', designVersion: 1, room: makeRoom(), scene: makeScene(false), liveScene: live, products: {},
        maxResolution: 256, signal: new AbortController().signal, isCurrent: () => current, onProgress() {},
        deps: { checkCapability: async () => ({ ok: true }), encodeWebp: async () => fakeWebp(), upload,
          openBakeTracer: async () => ({ ok: true, tracer: fake.tracer }) },
      })).rejects.toMatchObject({ code });
      expect(upload).not.toHaveBeenCalled();
      if (issue !== 'loading placeholder' && issue !== 'failed fixture') expect(fake.dispose).toHaveBeenCalledTimes(1);
      if (issue === 'stale' || issue === 'invalid GPU pass') expect(fake.sample).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps the moon-only pass distinct from lamp light and accepts a save of the identical design', async () => {
    const fake = makeFakeTracer();
    const room = makeRoom();
    room.openings = [{ type: 'WINDOW', id: 'w0', wallIndex: 0, width: 1, height: 1, offset: 1, sillHeight: 0.8, swing: 'NONE' }];
    const result = await runClientBake({
      designId: 'd', designVersion: 1, currentVersion: () => 2,
      room, scene: makeScene(false), liveScene: makeLiveScene(), products: {},
      maxResolution: 256, signal: new AbortController().signal, isCurrent: () => true, onProgress() {},
      deps: { checkCapability: async () => ({ ok: true }), encodeWebp: async () => fakeWebp(),
        upload: async (input) => ({ ...input, id: 'moon' }) as unknown as DesignBakeRecord,
        openBakeTracer: async () => ({ ok: true, tracer: fake.tracer }) },
    });
    expect(result.bake.designVersion).toBe(2);
    expect(result.bake.manifest).toMatchObject({ nightHasSky: true, nightHasLitFixtures: false });
    expect(fake.updateLights).toHaveBeenCalledTimes(1);
    expect(result.nightDarkNotice).toBe(false);
  });

  it('builds BVH once, traces day & night on same BVH, calls denoise directly, and uploads', async () => {
    const fake = makeFakeTracer({ sppStep: 16 });
    const uploaded: { manifest: BakeManifest; resolution: number }[] = [];
    const controller = new AbortController();
    const phases: string[] = [];

    const result = await runClientBake({
      designId: 'd1',
      designVersion: 3,
      room: makeRoom(),
      scene: makeScene(true),
      products: {
        'prod-lamp': {
          id: 'prod-lamp',
          fixtureType: 'SPOT',
          width: 0.2,
          depth: 0.2,
          height: 0.1,
        } as never,
      },
      liveScene: makeLiveScene(),
      maxResolution: 256,
      samplesPerTexel: 16,
      signal: controller.signal,
      onProgress: (p) => phases.push(p),
      deps: {
        checkCapability: async () => ({ ok: true }),
        openBakeTracer: async () => ({ ok: true, tracer: fake.tracer }),
        encodeWebp: async () => fakeWebp(),
        upload: async (input) => {
          uploaded.push({ manifest: input.manifest, resolution: input.resolution });
          return {
            id: 'b1',
            designId: input.designId,
            designVersion: input.designVersion,
            sceneSignature: input.sceneSignature,
            resolution: input.resolution,
            itemResolution: input.itemResolution,
            manifest: input.manifest,
            dayShellUrl: 'https://s3.test/day-shell.webp',
            nightShellUrl: 'https://s3.test/night-shell.webp',
            dayItemsUrl: 'https://s3.test/day-items.webp',
            nightItemsUrl: 'https://s3.test/night-items.webp',
            totalBytes: 4096,
            createdAt: '2026-12-08T00:00:00.000Z',
          } satisfies DesignBakeRecord;
        },
      },
    });

    expect(result.nightDarkNotice).toBe(false);
    expect(fake.build).toHaveBeenCalledTimes(1);
    expect(fake.updateLights).toHaveBeenCalledTimes(1);
    expect(fake.denoise).toHaveBeenCalled();
    expect(fake.dispose).toHaveBeenCalledTimes(1);
    expect(uploaded).toHaveLength(1);
    const manifest = uploaded[0]!.manifest;
    expect(manifest.nightHasLitFixtures).toBe(true);
    // S7-06: manifest v2 with the shared headroom encoding and per-chart uv modes.
    expect(manifest.version).toBe(2);
    if (manifest.version === 2) {
      expect(manifest.encoding).toEqual({ headroom: 64, knee: 24 });
      expect(manifest.day.displayExposure).toBeGreaterThan(0);
      expect(manifest.shellCharts.length).toBeGreaterThan(0);
      for (const c of [...manifest.shellCharts, ...manifest.itemCharts]) {
        expect(c.uv).toBeDefined();
        expect(c.vc).toBeGreaterThan(0);
        expect(c.u1).toBeGreaterThan(c.u0);
        expect(c.v1).toBeGreaterThan(c.v0);
      }
      // The plane gets a planar chart; the box wall (six faces) is unwrapped so its faces never share texels.
      expect(manifest.shellCharts.find((c) => c.key.startsWith('shell:floor-inner'))?.uv).toBe('planar');
      expect(manifest.shellCharts.find((c) => c.key.startsWith('shell:wall-0'))?.uv).toBe('charts');
      expect(manifest.itemCharts.length).toBeGreaterThan(0);
      expect(manifest.itemCharts.every((c) => c.uv === 'charts')).toBe(true);
      // S7-07a: per time of day the adaptation share, the displayed log-average and the baked white balance.
      expect(manifest.day.adaptation).toBe(1);
      expect(manifest.day.displayLogLuminance).toBeGreaterThan(0);
      expect(manifest.day.whiteBalance).toHaveLength(3);
      // S7-07c: the night share (0.15..1.6) is the camera's; night texels keep the day key (k · E_key = 2.0).
      expect(manifest.night.adaptation).toBeGreaterThanOrEqual(NIGHT_SHARE_MIN);
      expect(manifest.night.adaptation).toBeLessThanOrEqual(NIGHT_SHARE_MAX);
      expect(manifest.night.adaptation).toBe(nightShare(manifest.night.keyIrradiance));
      // The fixture's night is unclamped, so the k · E_key check always runs.
      expect(manifest.night.displayExposure).toBeLessThan(BAKE_K_MAX);
      expect(manifest.night.displayExposure).toBeGreaterThan(BAKE_K_MIN);
      expect(manifest.night.displayExposure * manifest.night.keyIrradiance).toBeCloseTo(BAKE_DISPLAY_TARGET, 6);
      expect(manifest.night.displayLogLuminance).toBeGreaterThan(0);
      // A fixed white point preserves the contrast between a warm lamp and daylight.
      expect(manifest.day.whiteBalance).toEqual([1, 1, 1]);
      expect(manifest.night.whiteBalance).toEqual([1, 1, 1]);
    }
    expect(phases).toContain('baking-day');
    expect(phases).toContain('baking-night');
    expect(phases).toContain('uploading');
    expect(phases).toContain('done');
  });

  it('produces a black night lightmap (k = 1) and nightDarkNotice when all lamps are off', async () => {
    const fake = makeFakeTracer({ sppStep: 16 });
    const controller = new AbortController();

    const result = await runClientBake({
      designId: 'd1',
      designVersion: 1,
      room: makeRoom(),
      scene: makeScene(false),
      products: {},
      liveScene: makeLiveScene(),
      maxResolution: 256,
      samplesPerTexel: 16,
      signal: controller.signal,
      onProgress: () => undefined,
      deps: {
        checkCapability: async () => ({ ok: true }),
        openBakeTracer: async () => ({ ok: true, tracer: fake.tracer }),
        encodeWebp: async () => fakeWebp(),
        upload: async (input) => ({
          id: 'b2',
          designId: input.designId,
          designVersion: input.designVersion,
          sceneSignature: input.sceneSignature,
          resolution: input.resolution,
          itemResolution: input.itemResolution,
          manifest: input.manifest,
          dayShellUrl: 'https://s3.test/day-shell.webp',
          nightShellUrl: 'https://s3.test/night-shell.webp',
          dayItemsUrl: null,
          nightItemsUrl: null,
          totalBytes: 2048,
          createdAt: '2026-12-08T00:00:00.000Z',
        }),
      },
    });

    expect(result.nightDarkNotice).toBe(true);
    expect(result.bake.manifest.nightHasLitFixtures).toBe(false);
    const manifest = result.bake.manifest;
    expect(manifest.version).toBe(2);
    if (manifest.version === 2) {
      expect(manifest.night.displayExposure).toBe(1);
      expect(manifest.night.keyIrradiance).toBe(0);
      // S7-07a: a black night records no adaptation and a neutral balance; the baked camera then uses the day's exposure.
      expect(manifest.night.adaptation).toBe(0);
      expect(manifest.night.displayLogLuminance).toBe(0);
      expect(manifest.night.whiteBalance).toEqual([1, 1, 1]);
    }
    // Night GPU pass skipped when no interior lamps are lit
    expect(fake.updateLights).not.toHaveBeenCalled();
    expect(fake.dispose).toHaveBeenCalledTimes(1);
  });

  it('refuses before tracing when the browser cannot encode WebP (Safari writes PNG)', async () => {
    const fake = makeFakeTracer({ sppStep: 16 });
    const png = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])], { type: 'image/png' });
    await expect(
      runClientBake({
        designId: 'd1',
        designVersion: 1,
        room: makeRoom(),
        scene: makeScene(false),
        products: {},
        liveScene: makeLiveScene(),
        maxResolution: 256,
        samplesPerTexel: 16,
        signal: new AbortController().signal,
        onProgress: () => undefined,
        deps: {
          checkCapability: async () => ({ ok: true }),
          openBakeTracer: async () => ({ ok: true, tracer: fake.tracer }),
          encodeWebp: async () => png,
          upload: async () => {
            throw new Error('must not upload');
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'BAKE_WEBP_UNSUPPORTED' });
    // The encoder check runs before the tracer is even opened.
    expect(fake.sample).not.toHaveBeenCalled();
    expect(fake.build).not.toHaveBeenCalled();
  });

  it('aborts cleanly and disposes GPU resources when AbortSignal fires mid-bake', async () => {
    const fake = makeFakeTracer({ sppStep: 4, stallOnSample: true });
    const controller = new AbortController();

    const promise = runClientBake({
      designId: 'd1',
      designVersion: 1,
      room: makeRoom(),
      scene: makeScene(true),
      products: {},
      liveScene: makeLiveScene(),
      maxResolution: 256,
      samplesPerTexel: 32,
      signal: controller.signal,
      onProgress: (phase) => {
        if (phase === 'baking-day') controller.abort();
      },
      deps: {
        checkCapability: async () => ({ ok: true }),
        openBakeTracer: async () => ({ ok: true, tracer: fake.tracer }),
        encodeWebp: async () => fakeWebp(),
      },
    });

    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(fake.dispose).toHaveBeenCalledTimes(1);
  });

  it('never mutates live scene BufferGeometry objects in place and handles empty scenes without looping', async () => {
    const liveScene = makeLiveScene();
    const wall = liveScene.children[0] as Mesh;
    expect(wall.geometry.getAttribute('uv1')).toBeUndefined();

    const fake = makeFakeTracer({ sppStep: 16 });
    const controller = new AbortController();

    await runClientBake({
      designId: 'd1',
      designVersion: 1,
      room: makeRoom(),
      scene: makeScene(false),
      products: {},
      liveScene,
      maxResolution: 256,
      samplesPerTexel: 16,
      signal: controller.signal,
      onProgress: () => undefined,
      deps: {
        checkCapability: async () => ({ ok: true }),
        openBakeTracer: async () => ({ ok: true, tracer: fake.tracer }),
        encodeWebp: async () => fakeWebp(),
        upload: async (input) => ({
          id: 'b3',
          designId: input.designId,
          designVersion: input.designVersion,
          sceneSignature: input.sceneSignature,
          resolution: input.resolution,
          itemResolution: input.itemResolution,
          manifest: input.manifest,
          dayShellUrl: 'https://s3.test/day-shell.webp',
          nightShellUrl: 'https://s3.test/night-shell.webp',
          dayItemsUrl: null,
          nightItemsUrl: null,
          totalBytes: 1024,
          createdAt: '2026-12-08T00:00:00.000Z',
        }),
      },
    });

    // Live geometry must remain untouched
    expect(wall.geometry.getAttribute('uv1')).toBeUndefined();

    // Empty scene (0 valid texels) must terminate cleanly without calling tracer.sample()
    const emptyFake = makeFakeTracer({ sppStep: 0 });
    await runClientBake({
      designId: 'd1',
      designVersion: 1,
      room: makeRoom(),
      scene: makeScene(false),
      products: {},
      liveScene: new Scene(),
      maxResolution: 256,
      samplesPerTexel: 16,
      signal: new AbortController().signal,
      onProgress: () => undefined,
      deps: {
        checkCapability: async () => ({ ok: true }),
        openBakeTracer: async () => ({ ok: true, tracer: emptyFake.tracer }),
        encodeWebp: async () => fakeWebp(),
        upload: async (input) => ({
          id: 'b4',
          designId: input.designId,
          designVersion: input.designVersion,
          sceneSignature: input.sceneSignature,
          resolution: input.resolution,
          itemResolution: input.itemResolution,
          manifest: input.manifest,
          dayShellUrl: 'https://s3.test/day-shell.webp',
          nightShellUrl: 'https://s3.test/night-shell.webp',
          dayItemsUrl: null,
          nightItemsUrl: null,
          totalBytes: 512,
          createdAt: '2026-12-08T00:00:00.000Z',
        }),
      },
    });
    expect(emptyFake.sample).not.toHaveBeenCalled();
  });

  it('buildRenderScene with bakeMode flattens opaque material.map to mean linear colour and accepts OrthographicCamera', () => {
    const live = new Scene();
    // 2x2 dark brown wood DataTexture (sRGB ~128, 64, 32)
    const texData = new Uint8Array([
      128, 64, 32, 255, 128, 64, 32, 255,
      128, 64, 32, 255, 128, 64, 32, 255,
    ]);
    const map = new DataTexture(texData, 2, 2, RGBAFormat, UnsignedByteType);
    map.colorSpace = 'srgb';
    const mat = new MeshStandardMaterial({ color: 0xffffff, map, roughness: 0.2, metalness: 0.8 });
    const floor = new Mesh(new BoxGeometry(4, 0.1, 3), mat);
    floor.name = 'floor';
    live.add(floor);

    const orthoCam = new OrthographicCamera(-5, 5, 5, -5, 0.1, 100);
    const room = makeRoom();
    const scene = makeScene(false);
    const lighting = renderLighting({ room, scene, fixtures: new Map() });
    const built = buildRenderScene(live, { camera: orthoCam, room, lighting, bakeMode: true });
    expect(built.ok).toBe(true);
    if (built.ok) {
      let clonedFloor: Mesh | null = null;
      built.scene.traverse((o) => {
        if ((o as Mesh).isMesh && o.name === 'floor') clonedFloor = o as Mesh;
      });
      expect(clonedFloor).not.toBeNull();
      const clonedMat = (clonedFloor as unknown as Mesh).material as MeshStandardMaterial;
      expect(clonedMat.map).toBeNull();
      expect(clonedMat.roughness).toBe(1);
      expect(clonedMat.metalness).toBe(0);
      // Mean linear colour must be significantly darker than white (not 1,1,1)
      expect(clonedMat.color.r).toBeLessThan(0.3);
      expect(clonedMat.color.g).toBeLessThan(0.1);
      expect(clonedMat.color.b).toBeLessThan(0.05);
      built.dispose();
    }
    map.dispose();
  });
});
