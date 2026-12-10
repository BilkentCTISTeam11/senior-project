import { describe, expect, it, vi } from 'vitest';
import { BoxGeometry, DataTexture, Group, Mesh, MeshStandardMaterial, OrthographicCamera, RGBAFormat, Scene, UnsignedByteType } from 'three';
import { renderLighting } from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { buildRenderScene } from '../render/buildRenderScene';
import type { BakeTracerApi } from '../render/renderTracerTypes';
import type { BakeManifest, DesignBakeRecord } from './bake.api';
import { runClientBake } from './bakeSession';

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
  const itemGroup = new Group();
  itemGroup.userData.placedItemId = 'lamp-1';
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
        encodeWebp: async () => new Blob([new Uint8Array([82, 73, 70, 70])], { type: 'image/webp' }),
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
    expect(uploaded[0]!.manifest.nightHasLitFixtures).toBe(true);
    expect(phases).toContain('baking-day');
    expect(phases).toContain('baking-night');
    expect(phases).toContain('uploading');
    expect(phases).toContain('done');
  });

  it('produces a valid dark night lightmap with exposureScale=1 and nightDarkNotice when all lamps are off', async () => {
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
        encodeWebp: async () => new Blob([new Uint8Array([82, 73, 70, 70])], { type: 'image/webp' }),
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
    expect(result.bake.manifest.night.shellExposure).toBe(1);
    // Night GPU pass skipped when no interior lamps are lit
    expect(fake.updateLights).not.toHaveBeenCalled();
    expect(fake.dispose).toHaveBeenCalledTimes(1);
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
        encodeWebp: async () => new Blob([new Uint8Array([82, 73, 70, 70])], { type: 'image/webp' }),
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
        encodeWebp: async () => new Blob([new Uint8Array([82, 73, 70, 70])], { type: 'image/webp' }),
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
