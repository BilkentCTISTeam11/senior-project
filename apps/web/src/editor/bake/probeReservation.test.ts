import { describe, expect, it } from 'vitest';
import { type BufferGeometry, Matrix4 } from 'three';
import {
  extrudeRoom,
  planLightmapAtlasWithProbe,
  PROBE_MAX_DENSITY_LOSS,
  SHELL_ROOM_TEXELS_PER_METRE,
  type MeshData,
  type PackedAtlasChart,
} from '@keyif/scene-engine';
import type { RoomOpening } from '@keyif/scene-schema';
import { toGeometry } from '../three/meshData';
import { DEFAULT_DILATION_PASSES, encodeLightmap, rasterizeAtlasGBuffer, recoverIrradiance, type RasterizeMeshInput } from './atlasRasterizer';
import type { LightmapChart } from './bake.api';
import { computeReceiverUv1, planReceiverChart, type LightmapClass } from './receiverUv';

/**
 * S7-07b part 2 (§8 B4): the probe block reservation on the S7-06 reference room (5 × 4 × 2.7 m, a door and a window), the
 * receivers RoomShell draws, planned exactly like `bakeSession` (and `receiverUv.test.ts`).
 */
const nonIndexed = (g: BufferGeometry): BufferGeometry => (g.index ? g.toNonIndexed() : g.clone());

function referenceRoomReceivers() {
  const door: RoomOpening = { id: 'door-1', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'NONE' };
  const window: RoomOpening = { id: 'window-1', wallIndex: 1, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE' };
  const g = extrudeRoom({
    floorPolygon: [
      [0, 0],
      [5, 0],
      [5, 4],
      [0, 4],
    ],
    ceilingHeight: 2.7,
    openings: [door, window],
  });
  const receivers: { key: string; cls: LightmapClass; mesh: MeshData }[] = [];
  const add = (key: string, cls: LightmapClass, mesh: MeshData | undefined) => {
    if (mesh && mesh.positions.length > 0) receivers.push({ key, cls, mesh });
  };
  add('floor', 'room', g.floor);
  add('ceiling', 'room', g.ceiling);
  add('floorBottom', 'hidden', g.floorBottom);
  add('floorEdge', 'hidden', g.floorEdge);
  add('ceilingEdge', 'hidden', g.ceilingEdge);
  g.walls.forEach((w, i) => {
    add(`wall-${i}-inner`, 'room', w);
    add(`wall-${i}-reveals`, 'room', w.reveals);
    add(`wall-${i}-outer`, 'hidden', w.outer);
    add(`wall-${i}-cap`, 'hidden', w.cap);
    add(`wall-${i}-start`, 'hidden', w.startCap);
    add(`wall-${i}-end`, 'hidden', w.endCap);
  });
  g.roofBands.forEach((b, i) => {
    add(`roof-${i}`, 'hidden', b.mesh);
    add(`roof-side-${i}`, 'hidden', b.side);
  });
  g.floorBands.forEach((b, i) => {
    add(`floorband-${i}`, 'hidden', b.mesh);
    add(`floorband-side-${i}`, 'hidden', b.side);
  });
  g.corners.forEach((c, i) => {
    for (const [part, mesh] of Object.entries({
      prev: c.prev,
      next: c.next,
      roof: c.roof,
      roofPrevSide: c.roofPrevSide,
      roofNextSide: c.roofNextSide,
      floor: c.floor,
      floorPrevSide: c.floorPrevSide,
      floorNextSide: c.floorNextSide,
    })) {
      add(`corner-${i}-${part}`, 'hidden', mesh);
    }
  });
  const identity = new Matrix4();
  return receivers.map(({ key, cls, mesh }) => {
    const geom = nonIndexed(toGeometry(mesh));
    return { key, geom, planned: planReceiverChart(key, 'shell', cls, geom, identity)! };
  });
}

const chartOf = (p: ReturnType<typeof referenceRoomReceivers>[number], packed: PackedAtlasChart): LightmapChart => {
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
  return {
    key: packed.key,
    u0: r6(packed.u0),
    v0: r6(packed.v0),
    u1: r6(packed.u1),
    v1: r6(packed.v1),
    uv: p.planned.uv.uv,
    ...(p.planned.uv.uv === 'planar' ? { axisU: p.planned.uv.axisU, axisV: p.planned.uv.axisV } : {}),
    pw: packed.pw,
    ph: packed.ph,
    vc: p.planned.vc,
  };
};

describe('S7-07b probe reservation on the reference room (§8 B4)', () => {
  it('1024: the largest face within 5 % density loss (P = 64 today: 128 needs 6.3 %); the encoder (raster + 4 px dilation) never writes a byte of the block', async () => {
    const prepared = referenceRoomReceivers();
    const result = planLightmapAtlasWithProbe(
      prepared.map((p) => p.planned.input),
      { maxResolution: 1024, targetTexelsPerMetre: SHELL_ROOM_TEXELS_PER_METRE },
    );
    const { plan, probe, base, densityLoss } = result;
    console.info(
      `[S7-07b reference room] atlas ${plan.width}, base density ${base.texelsPerMetre.toFixed(2)} tpm, with probe ` +
        `${plan.texelsPerMetre.toFixed(2)} tpm (loss ${(densityLoss * 100).toFixed(2)} %), block ${JSON.stringify(probe)}`,
    );
    expect(base.width).toBe(1024);
    expect(plan.width).toBe(1024);
    expect(densityLoss).toBeLessThanOrEqual(PROBE_MAX_DENSITY_LOSS);
    // B4 picks the largest face that fits within the 5 % cap. Measured 2026-12-14 with the shelf packer: P = 128 needs
    // 6.3 % (84 → 78.7 tpm), so this room gets P = 64 at no loss. Should the packer or the cap change so that 128 fits,
    // the policy must pick it: the two checks below follow whichever is true.
    const only128 = planLightmapAtlasWithProbe(
      prepared.map((p) => p.planned.input),
      { maxResolution: 1024, targetTexelsPerMetre: SHELL_ROOM_TEXELS_PER_METRE, faceSizes: [128] },
    );
    expect(probe?.face).toBe(only128.probe ? 128 : 64);
    const generous = planLightmapAtlasWithProbe(
      prepared.map((p) => p.planned.input),
      { maxResolution: 1024, targetTexelsPerMetre: SHELL_ROOM_TEXELS_PER_METRE, faceSizes: [128], maxDensityLoss: 0.1 },
    );
    expect(generous.probe?.face).toBe(128);
    console.info(`[S7-07b reference room] P = 128 would cost ${(generous.densityLoss * 100).toFixed(2)} % density`);

    // Rasterize every chart the way the bake does, then dilate and encode: no texel of the block may be touched.
    const byKey = new Map(plan.charts.map((c) => [c.key, c]));
    const inputs: RasterizeMeshInput[] = prepared.map((p) => {
      const uv1 = computeReceiverUv1(p.geom, chartOf(p, byKey.get(p.key)!))!;
      const pos = p.geom.getAttribute('position').array as Float32Array;
      const normals = new Float32Array(pos.length);
      for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
      return { worldPositions: pos, worldNormals: normals, uv1, indices: null, albedoRgb: [0.8, 0.8, 0.8] };
    });
    const gbuf = await rasterizeAtlasGBuffer(inputs, plan.width, plan.height);
    const radiance = new Float32Array(plan.width * plan.height * 4).fill(1);
    const rec = recoverIrradiance(radiance, gbuf.albedoData, gbuf.posData, plan.width, plan.height, DEFAULT_DILATION_PASSES);
    const encoded = encodeLightmap(rec, 0.01);
    const { x, y, face } = probe!;
    let touched = 0;
    let near = 0;
    for (let row = y - DEFAULT_DILATION_PASSES; row < y + 2 * face + DEFAULT_DILATION_PASSES; row++) {
      for (let col = x - DEFAULT_DILATION_PASSES; col < x + 3 * face + DEFAULT_DILATION_PASSES; col++) {
        const i = row * plan.width + col;
        const inBlock = row >= y && row < y + 2 * face && col >= x && col < x + 3 * face;
        // Valid (rasterized) texels may not come within the dilation margin of the block.
        if (gbuf.posData[i * 4 + 3]! > 0) near++;
        // Dilated texels are non-zero after encoding: none inside the block.
        if (inBlock && encoded.srgbRgba[i * 4]! > 0) touched++;
      }
    }
    expect(near).toBe(0);
    expect(touched).toBe(0);
  });

  it('a 512-capped plan gets P = 64 or no probe, a 256-capped plan none; the atlas never grows for the probe', () => {
    const prepared = referenceRoomReceivers();
    for (const maxResolution of [512, 256]) {
      const result = planLightmapAtlasWithProbe(
        prepared.map((p) => p.planned.input),
        { maxResolution, targetTexelsPerMetre: SHELL_ROOM_TEXELS_PER_METRE },
      );
      expect(result.plan.width).toBe(result.base.width);
      expect(result.plan.width).toBeLessThanOrEqual(maxResolution);
      if (maxResolution === 512) expect(result.probe === null || result.probe.face === 64).toBe(true);
      else expect(result.probe).toBeNull();
      if (!result.probe) expect(result.plan).toBe(result.base);
      else expect(result.densityLoss).toBeLessThanOrEqual(PROBE_MAX_DENSITY_LOSS);
    }
  });
});
