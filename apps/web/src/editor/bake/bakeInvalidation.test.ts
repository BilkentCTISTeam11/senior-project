import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Mesh, MeshStandardMaterial, Scene } from 'three';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import type { BakeTracerApi } from '../render/renderTracerTypes';
import type { DesignBakeRecord } from './bake.api';
import { bakeFreshnessOf, MAX_LOCAL_BAKES, useBakeStore } from './bake.store';
import { runClientBake } from './bakeSession';

function makeBake(id: string, sig: string): DesignBakeRecord {
  return {
    id,
    designId: 'd1',
    designVersion: 1,
    sceneSignature: sig,
    resolution: 1024,
    itemResolution: 512,
    manifest: {
      version: 1,
      day: { shellExposure: 1, itemsExposure: 1 },
      night: { shellExposure: 1, itemsExposure: 1 },
      shellCharts: [],
      itemCharts: [],
      samplesPerTexel: 32,
      durationMs: 1000,
      nightHasLitFixtures: true,
    },
    dayShellUrl: `https://r2.test/${id}-day.webp`,
    nightShellUrl: `https://r2.test/${id}-night.webp`,
    dayItemsUrl: null,
    nightItemsUrl: null,
    totalBytes: 2048,
    createdAt: '2026-12-08T00:00:00.000Z',
  };
}

function dummyBlobs() {
  const blob = new Blob([new Uint8Array([82, 73, 70, 70, 8, 0, 0, 0, 87, 69, 66, 80, 86, 80, 56, 76])], { type: 'image/webp' });
  return { dayShell: blob, nightShell: blob, dayItems: null, nightItems: null };
}

describe('S7-04 bake invalidation & two-tier cache', () => {
  const revoked: string[] = [];
  let urlCounter = 0;
  let origCreate: typeof URL.createObjectURL;
  let origRevoke: typeof URL.revokeObjectURL;

  beforeEach(() => {
    revoked.length = 0;
    urlCounter = 0;
    origCreate = URL.createObjectURL;
    origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => `blob:test-${++urlCounter}`);
    URL.revokeObjectURL = vi.fn((u: string) => {
      revoked.push(u);
    });
    useBakeStore.getState().reset();
  });

  afterEach(() => {
    useBakeStore.getState().reset();
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  });

  it('converges to fresh regardless of hydration ordering (signature-first vs hydrate-first)', () => {
    const b1 = makeBake('b1', 'a'.repeat(64));

    // Order 1: setCurrentSignature BEFORE hydrate
    useBakeStore.getState().setCurrentSignature(b1.sceneSignature);
    expect(bakeFreshnessOf(useBakeStore.getState())).toBe('none');
    useBakeStore.getState().hydrate([b1], { maxResolution: 1024, maxPerDesign: 2 });
    expect(useBakeStore.getState().activeBake?.id).toBe('b1');
    expect(bakeFreshnessOf(useBakeStore.getState())).toBe('fresh');

    // Order 2: hydrate BEFORE setCurrentSignature
    useBakeStore.getState().reset();
    useBakeStore.getState().hydrate([b1], { maxResolution: 1024, maxPerDesign: 2 });
    useBakeStore.getState().setCurrentSignature(b1.sceneSignature);
    expect(useBakeStore.getState().activeBake?.id).toBe('b1');
    expect(bakeFreshnessOf(useBakeStore.getState())).toBe('fresh');
  });

  it('transitions fresh -> stale on edit and restores cached bake on undo', () => {
    const sigA = '1'.repeat(64);
    const sigB = '2'.repeat(64);
    const bakeA = makeBake('bA', sigA);

    useBakeStore.getState().hydrate([bakeA], { maxResolution: 1024, maxPerDesign: 2 });
    useBakeStore.getState().setCurrentSignature(sigA);
    expect(bakeFreshnessOf(useBakeStore.getState())).toBe('fresh');

    // Move item -> sigB
    useBakeStore.getState().setCurrentSignature(sigB);
    expect(useBakeStore.getState().activeBake).toBeNull();
    expect(bakeFreshnessOf(useBakeStore.getState())).toBe('stale');

    // Undo -> sigA
    useBakeStore.getState().setCurrentSignature(sigA);
    expect(useBakeStore.getState().activeBake?.id).toBe('bA');
    expect(bakeFreshnessOf(useBakeStore.getState())).toBe('fresh');
  });

  it('restores FIFO-evicted bake from live localCache ObjectURLs and revokes URLs on LRU eviction & reset', () => {
    useBakeStore.getState().hydrate([], { maxResolution: 1024, maxPerDesign: 2 });

    const sigs = ['a', 'b', 'c', 'd', 'e'].map((c) => c.repeat(64));
    // Bake A, B, C under maxPerDesign=2 -> server bakes[] holds [C, B], A is evicted from server bakes[]
    for (let i = 0; i < 3; i++) {
      useBakeStore.getState().setCurrentSignature(sigs[i]!);
      useBakeStore.getState().finish(makeBake(`b${i}`, sigs[i]!), false, dummyBlobs());
    }
    expect(useBakeStore.getState().bakes.map((b) => b.id)).toEqual(['b2', 'b1']);

    // Undo back to A: restored from localCache with live blob: ObjectURLs (never dead R2 URLs)
    useBakeStore.getState().setCurrentSignature(sigs[0]!);
    const restored = useBakeStore.getState().activeBake;
    expect(restored?.id).toBe('b0');
    expect(restored?.dayShellUrl).toMatch(/^blob:test-/);
    expect(bakeFreshnessOf(useBakeStore.getState())).toBe('fresh');

    // Push D and E so localCache exceeds MAX_LOCAL_BAKES (4) -> oldest entry's ObjectURLs are revoked
    for (let i = 3; i < 5; i++) {
      useBakeStore.getState().setCurrentSignature(sigs[i]!);
      useBakeStore.getState().finish(makeBake(`b${i}`, sigs[i]!), false, dummyBlobs());
    }
    expect(useBakeStore.getState().localCache).toHaveLength(MAX_LOCAL_BAKES);
    expect(revoked.length).toBeGreaterThanOrEqual(2);

    // Reset revokes all remaining ObjectURLs
    const beforeReset = revoked.length;
    useBakeStore.getState().reset();
    expect(revoked.length).toBeGreaterThan(beforeReset);
    expect(useBakeStore.getState().localCache).toHaveLength(0);
    expect(useBakeStore.getState().activeBake).toBeNull();
  });

  it('does not mark an old-signature bake fresh if the user edited the scene mid-bake', () => {
    const sigStart = 'a'.repeat(64);
    const sigEdited = 'b'.repeat(64);

    useBakeStore.getState().setCurrentSignature(sigStart);
    // User edits mid-bake -> currentSignature advances to sigEdited
    useBakeStore.getState().setCurrentSignature(sigEdited);
    // Bake finishes with sigStart
    useBakeStore.getState().finish(makeBake('b-old', sigStart), false, dummyBlobs());

    // currentSignature must remain sigEdited, so activeBake is null and freshness is stale
    expect(useBakeStore.getState().currentSignature).toBe(sigEdited);
    expect(useBakeStore.getState().activeBake).toBeNull();
    expect(bakeFreshnessOf(useBakeStore.getState())).toBe('stale');
  });

  it('snapshots night light rig before day tracing so mid-bake liveScene mutations do not corrupt night pass', async () => {
    const room: RoomDocument = {
      schemaVersion: 1,
      source: 'CONFIGURATOR_RECT',
      originClass: 'C',
      ceilingHeight: 2.7,
      openings: [],
      capturedObjects: [],
      raisedAreas: [],
      ceilingAreas: [],
      floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]],
    };
    const scene: SceneDocument = {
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
        fixtures: [{ itemId: 'lamp-1', on: true, intensity: 1 }],
      },
      items: [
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
      ],
    };
    const liveScene = new Scene();
    const wall = new Mesh(new BoxGeometry(4, 2.7, 0.2), new MeshStandardMaterial({ color: 0xdddddd }));
    wall.name = 'wall-0';
    liveScene.add(wall);

    let avg = 0;
    let mutatedMidBake = false;
    const tracer: BakeTracerApi = {
      limits: [],
      build: vi.fn(() => {
        avg = 0;
      }),
      setAtlas: vi.fn(() => {
        avg = 0;
      }),
      updateLights: vi.fn(() => {
        avg = 0;
      }),
      sample: vi.fn(async () => {
        if (!mutatedMidBake) {
          mutatedMidBake = true;
          // Mutate liveScene mid-bake (remove all meshes)
          liveScene.clear();
        }
        avg += 16;
      }),
      counts: vi.fn(async () => ({ min: avg, max: avg, avg })),
      denoise: vi.fn(async () => new Float32Array(256 * 256 * 4)),
      readHdr: vi.fn(async () => new Float32Array(256 * 256 * 4)),
      onFault: () => () => undefined,
      dispose: vi.fn(async () => undefined),
    };

    const result = await runClientBake({
      designId: 'd1',
      designVersion: 1,
      room,
      scene,
      products: {
        'prod-lamp': { id: 'prod-lamp', fixtureType: 'SPOT', width: 0.2, depth: 0.2, height: 0.1 } as never,
      },
      liveScene,
      maxResolution: 256,
      samplesPerTexel: 16,
      signal: new AbortController().signal,
      onProgress: () => undefined,
      deps: {
        checkCapability: async () => ({ ok: true }),
        openBakeTracer: async () => ({ ok: true, tracer }),
        encodeWebp: async () => new Blob([new Uint8Array([82, 73, 70, 70, 8, 0, 0, 0, 87, 69, 66, 80, 86, 80, 56, 76])], { type: 'image/webp' }),
        upload: async (input) => makeBake('b-snap', input.sceneSignature),
      },
    });

    expect(mutatedMidBake).toBe(true);
    expect(result.bake.id).toBe('b-snap');
    expect(result.blobs.dayShell).toBeInstanceOf(Blob);
    expect(result.blobs.nightShell).toBeInstanceOf(Blob);
  });
});
