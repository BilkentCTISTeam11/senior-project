import { describe, expect, it } from 'vitest';
import { BoxGeometry, type BufferGeometry, Matrix4, Mesh, MeshStandardMaterial, PlaneGeometry } from 'three';
import {
  extrudeRoom,
  planLightmapAtlas,
  SHELL_ROOM_TEXELS_PER_METRE,
  type MeshData,
} from '@keyif/scene-engine';
import type { RoomOpening } from '@keyif/scene-schema';
import { toGeometry } from '../three/meshData';
import type { BakeManifestV2, LightmapChart } from './bake.api';
import { computeReceiverUv1, createReceiverUvCache, planReceiverChart, type LightmapClass } from './receiverUv';

const nonIndexed = (g: BufferGeometry): BufferGeometry => (g.index ? g.toNonIndexed() : g.clone());

/** Planned chart + packed rectangle → the manifest chart, exactly as `bakeSession.bindCharts` writes it. */
function manifestChart(
  planned: NonNullable<ReturnType<typeof planReceiverChart>>,
  packed: { key: string; u0: number; v0: number; u1: number; v1: number; pw: number; ph: number },
): LightmapChart {
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
  return {
    key: packed.key,
    u0: r6(packed.u0),
    v0: r6(packed.v0),
    u1: r6(packed.u1),
    v1: r6(packed.v1),
    uv: planned.uv.uv,
    ...(planned.uv.uv === 'planar' ? { axisU: planned.uv.axisU, axisV: planned.uv.axisV } : {}),
    pw: packed.pw,
    ph: packed.ph,
    vc: planned.vc,
  };
}

/** Texels whose centre lies inside a uv1 triangle, per chart, on a width × height atlas. */
function rasterCoverage(uv: Float32Array, width: number, height: number, owner: Int32Array, id: number): number {
  let overlaps = 0;
  for (let t = 0; t + 5 < uv.length; t += 6) {
    const ax = uv[t]! * width;
    const ay = uv[t + 1]! * height;
    const bx = uv[t + 2]! * width;
    const by = uv[t + 3]! * height;
    const cx = uv[t + 4]! * width;
    const cy = uv[t + 5]! * height;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-12) continue;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy)));
    const y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy)));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
        const w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const i = y * width + x;
        if (owner[i] !== -1 && owner[i] !== id) overlaps++;
        owner[i] = id;
      }
    }
  }
  return overlaps;
}

describe('S7-06b/c receiverUv', () => {
  it('computes byte-identical uv1 for the baker and the binder (fresh clone, with and without the cache)', () => {
    const cases: { kind: 'shell' | 'item'; cls: LightmapClass; geom: BufferGeometry }[] = [
      { kind: 'shell', cls: 'room', geom: new PlaneGeometry(4, 2.7) },
      { kind: 'shell', cls: 'room', geom: new BoxGeometry(0.2, 2.1, 0.9) },
      { kind: 'item', cls: 'room', geom: new BoxGeometry(0.8, 0.9, 0.5, 2, 3, 2) },
    ];
    const matrix = new Matrix4().makeScale(1, 1, 1);
    const cache = createReceiverUvCache();
    for (const { kind, cls, geom } of cases) {
      const bakerGeom = nonIndexed(geom);
      const planned = planReceiverChart('k', kind, cls, bakerGeom, matrix)!;
      const plan = planLightmapAtlas([planned.input], { maxResolution: 1024, targetTexelsPerMetre: 56 });
      const chart = manifestChart(planned, plan.charts[0]!);
      const baker = computeReceiverUv1(bakerGeom, chart)!;
      // The manifest travels as JSON: the binder sees the parsed copy.
      const parsed = JSON.parse(JSON.stringify(chart)) as LightmapChart;
      const binderFirst = computeReceiverUv1(nonIndexed(geom), parsed, cache, geom)!;
      const binderCached = computeReceiverUv1(nonIndexed(geom), parsed, cache, geom)!;
      expect(Array.from(binderFirst)).toEqual(Array.from(baker));
      expect(Array.from(binderCached)).toEqual(Array.from(baker));
    }
  });

  it('keeps v1 charts (no uv field) on the S7-03 box projection', () => {
    const geom = nonIndexed(new BoxGeometry(1, 1, 1));
    const uv = computeReceiverUv1(geom, { key: 'shell:x:0', u0: 0, v0: 0, u1: 1, v1: 1 })!;
    // Box projection: 3×2 tiles, every coordinate inside the rectangle.
    expect(uv.length).toBe(geom.getAttribute('position').count * 2);
    for (const v of uv) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it('reference room (5 × 4 × 2.7 m, door + window): room density ≥ 48 tpm, > 90% of texels room-facing, no shared texels', () => {
    const door: RoomOpening = {
      id: 'door-1',
      wallIndex: 0,
      type: 'DOOR',
      width: 0.9,
      height: 2.1,
      sillHeight: 0,
      offset: 1,
      swing: 'NONE',
    };
    const window: RoomOpening = {
      id: 'window-1',
      wallIndex: 1,
      type: 'WINDOW',
      width: 1.2,
      height: 1.2,
      sillHeight: 0.9,
      offset: 1.4,
      swing: 'NONE',
    };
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
    // The receivers RoomShell draws, with the classes it tags (S7-06b).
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
    const prepared = receivers.map(({ key, cls, mesh }) => {
      const geom = nonIndexed(toGeometry(mesh));
      return { key, cls, geom, planned: planReceiverChart(key, 'shell', cls, geom, identity)! };
    });
    const plan = planLightmapAtlas(
      prepared.map((p) => p.planned.input),
      { maxResolution: 1024, targetTexelsPerMetre: SHELL_ROOM_TEXELS_PER_METRE },
    );
    const byKey = new Map(plan.charts.map((c) => [c.key, c]));
    const owner = new Int32Array(plan.width * plan.height).fill(-1);
    let overlaps = 0;
    const charts: LightmapChart[] = [];
    let roomTexels = 0;
    prepared.forEach((p, id) => {
      const packed = byKey.get(p.key)!;
      expect(packed).toBeDefined();
      const chart = manifestChart(p.planned, packed);
      charts.push(chart);
      const uv = computeReceiverUv1(p.geom, chart)!;
      const before = owner.reduce((n, o) => n + (o !== -1 ? 1 : 0), 0);
      overlaps += rasterCoverage(uv, plan.width, plan.height, owner, id);
      if (p.cls === 'room') roomTexels += owner.reduce((n, o) => n + (o !== -1 ? 1 : 0), 0) - before;
    });
    const covered = owner.reduce((n, o) => n + (o !== -1 ? 1 : 0), 0);
    const coverage = covered / (plan.width * plan.height);
    const roomTpm = plan.texelsPerMetre;
    // Evidence for the report (the live baseline was 5.7% texels used).
    console.info(
      `[S7-06 reference room] atlas ${plan.width}x${plan.height}, charts ${plan.charts.length}, ` +
        `coverage ${(coverage * 100).toFixed(1)}%, room-facing texels ${((roomTexels / covered) * 100).toFixed(1)}% of used, ` +
        `room density ${roomTpm.toFixed(1)} tpm, overlapping texels ${overlaps}`,
    );
    expect(plan.width).toBeLessThanOrEqual(1024);
    // The ~85 m² of room-facing surface at 56 tpm is ~267k texels: too many for 512², a quarter of 1024². Square
    // power-of-two atlases cap coverage here (see S7-06 §8); the waste that mattered (box tiles, hidden faces) is gone.
    expect(coverage).toBeGreaterThan(0.2);
    expect(roomTexels / covered).toBeGreaterThan(0.9);
    expect(roomTpm).toBeGreaterThanOrEqual(48);
    expect(overlaps).toBe(0);

    // A large design's manifest stays well inside the API's 262,144-character cap.
    const manifest: BakeManifestV2 = {
      version: 2,
      encoding: { headroom: 8, knee: 4 },
        uvAlgo: 1,
      day: { displayExposure: 0.0041234, keyIrradiance: 512.345 },
      night: { displayExposure: 0.0234567, keyIrradiance: 88.123 },
      shellCharts: Array.from({ length: 300 }, (_, i) => ({ ...charts[i % charts.length]!, key: `shell:wall-${i}:${i}` })),
      itemCharts: Array.from({ length: 1200 }, (_, i) => ({
        key: `item:00000000-0000-4000-8000-${String(i).padStart(12, '0')}:mesh:${i % 9}`,
        u0: 0.123456,
        v0: 0.654321,
        u1: 0.223456,
        v1: 0.754321,
        uv: 'charts' as const,
        pw: 102,
        ph: 102,
        vc: 12345,
      })),
      samplesPerTexel: 32,
      durationMs: 123456,
      nightHasLitFixtures: true,
    };
    expect(JSON.stringify(manifest).length).toBeLessThan(262_144);
  });

  it('item charts: unwrapped uv1 stays inside the chart rectangle for a scaled GLB node', () => {
    const mesh = new Mesh(new BoxGeometry(80, 90, 50), new MeshStandardMaterial());
    mesh.scale.setScalar(0.01); // a GLB authored in centimetres
    mesh.updateWorldMatrix(true, false);
    const geom = nonIndexed(mesh.geometry);
    const planned = planReceiverChart('item:a:mesh:0', 'item', 'room', geom, mesh.matrixWorld)!;
    // World size, not local: ~sqrt(3.62 m² / 0.55) ≈ 2.57 m.
    expect(planned.input.widthM).toBeGreaterThan(2);
    expect(planned.input.widthM).toBeLessThan(3);
    const plan = planLightmapAtlas([planned.input], { maxResolution: 1024, targetTexelsPerMetre: 36 });
    const chart = manifestChart(planned, plan.charts[0]!);
    const uv = computeReceiverUv1(geom, chart)!;
    for (let i = 0; i < uv.length; i += 2) {
      expect(uv[i]!).toBeGreaterThanOrEqual(chart.u0 - 1e-6);
      expect(uv[i]!).toBeLessThanOrEqual(chart.u1 + 1e-6);
      expect(uv[i + 1]!).toBeGreaterThanOrEqual(chart.v0 - 1e-6);
      expect(uv[i + 1]!).toBeLessThanOrEqual(chart.v1 + 1e-6);
    }
  });
});
