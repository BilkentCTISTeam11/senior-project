import { buildingMassing, buildingMeshes, outlineCentroid, syntheticBuilding, unitAtFace, type BuildingMeshes } from '@keyif/scene-engine';
import { BufferGeometry, Mesh, MeshBasicMaterial, Raycaster, Vector3, type BufferAttribute } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { disposeLevelGeometries, levelGeometries, tintUnit, unitVertexSpan } from './buildingGeometry';
import { massingToEngine } from './buildingScene';
import { bodyOfSynthetic, smallBody } from './buildingView3dKit';

afterEach(() => vi.restoreAllMocks());

const meshesOf = (body = smallBody()): BuildingMeshes => buildingMeshes(buildingMassing(massingToEngine(body)));
const count = (g: { units: unknown; slab: unknown; edges: unknown }) => [g.units, g.slab, g.edges].filter(Boolean).length;

describe('levelGeometries: one units mesh, one slab and one edge line per level', () => {
  it('at most three draws per level, none for an empty part, and the geometry shares the engine\'s typed arrays', () => {
    const meshes = meshesOf();
    const geos = levelGeometries(meshes);
    expect(geos.map((g) => g.levelId)).toEqual(['L0', 'L1', 'L2']);
    for (const g of geos) expect(count(g)).toBeLessThanOrEqual(3);
    expect(geos.reduce((s, g) => s + count(g), 0)).toBe(meshes.stats.meshes);
    expect(geos[0]!.units!.getAttribute('position').array).toBe(meshes.levels[0]!.units.positions);
    expect(geos[0]!.units!.getAttribute('color').array).toBe(meshes.levels[0]!.units.colors);
    expect(geos[0]!.units!.getIndex()!.array).toBe(meshes.levels[0]!.units.indices);
    expect(geos[0]!.edges!.getAttribute('position').array).toBe(meshes.levels[0]!.edges);
    disposeLevelGeometries(geos);
  });

  it('a level without units has no geometry at all (nothing to draw, nothing to pick)', () => {
    const body = smallBody();
    body.levels.push({ id: 'L3', elevation: 9, kind: 'NORMAL', sortOrder: 3 });
    const geos = levelGeometries(meshesOf(body));
    const empty = geos.find((g) => g.levelId === 'L3')!;
    expect(empty.units).toBeNull();
    expect(empty.slab).toBeNull();
    expect(empty.edges).toBeNull();
    disposeLevelGeometries(geos);
  });

  it('disposes every geometry it made', () => {
    const dispose = vi.spyOn(BufferGeometry.prototype, 'dispose');
    const geos = levelGeometries(meshesOf());
    const made = geos.reduce((s, g) => s + count(g), 0);
    expect(dispose).not.toHaveBeenCalled();
    disposeLevelGeometries(geos);
    expect(dispose).toHaveBeenCalledTimes(made);
  });

  it('budget proxies of the synthetic 50 x 8 building through the API body: draws, triangles, build time', () => {
    const body = bodyOfSynthetic(syntheticBuilding(50, 8), 0.37);
    const t0 = performance.now();
    const meshes = meshesOf(body);
    const geos = levelGeometries(meshes);
    const ms = performance.now() - t0;
    const draws = geos.reduce((s, g) => s + count(g), 0) + 2; // + ground + north arrow
    const triangles = meshes.stats.triangles; // 4,218 for the R3.7 fixture (26 draws), 6,156 at the 32-vertex cap, measured 2026-11-15
    expect(geos).toHaveLength(8);
    expect(geos.every((g) => count(g) <= 3)).toBe(true);
    expect(draws).toBeLessThanOrEqual(30);
    expect(triangles).toBeLessThanOrEqual(90_000);
    expect(ms).toBeLessThan(450); // the engine gate is 150 ms with a 3x CI allowance
    disposeLevelGeometries(geos);
  });
});

describe('picking: a ray over the real merged geometry, mapped through the range table', () => {
  const ray = (mesh: Mesh, x: number, y: number, z: number) => {
    mesh.updateMatrixWorld();
    const r = new Raycaster(new Vector3(x, y, z), new Vector3(0, -1, 0));
    return r.intersectObject(mesh, false)[0] ?? null;
  };

  it('every unit of every level of the synthetic building is hit above its own centre and maps to itself', () => {
    const massing = buildingMassing(massingToEngine(bodyOfSynthetic(syntheticBuilding(50, 8), 0.37)));
    const meshes = buildingMeshes(massing);
    const geos = levelGeometries(meshes);
    let checked = 0;
    massing.levels.forEach((level, li) => {
      const mesh = new Mesh(geos[li]!.units!, new MeshBasicMaterial());
      for (const prism of level.prisms) {
        const c = outlineCentroid(prism.outline);
        if (!c) continue;
        const hit = ray(mesh, c[0], prism.y1 + 5, c[1]);
        if (!hit) continue; // a centroid inside a courtyard hole: no hit is the right answer there
        expect(unitAtFace(geos[li]!.ranges, hit.faceIndex!), `${prism.homeId} on ${level.id}`).toBe(prism.homeId);
        checked++;
      }
    });
    expect(checked).toBeGreaterThanOrEqual(40);
    disposeLevelGeometries(geos);
  });

  it('a ray beside the building, and one through a courtyard hole, hit nothing', () => {
    const massing = buildingMassing(massingToEngine(bodyOfSynthetic(syntheticBuilding(8, 1), 0)));
    const geos = levelGeometries(buildingMeshes(massing));
    const mesh = new Mesh(geos[0]!.units!, new MeshBasicMaterial());
    expect(ray(mesh, -50, 20, -50)).toBeNull();
    // Unit i = 3 is the L shape with a courtyard hole at home (2..4, 1.5..3.5): its middle is open sky.
    const l = massing.levels[0]!.prisms.find((p) => p.homeId === 'H003')!;
    const hole = l.outline[0]![1]!;
    const hx = hole.reduce((s, p) => s + p[0], 0) / hole.length, hz = hole.reduce((s, p) => s + p[1], 0) / hole.length;
    expect(ray(mesh, hx, 30, hz)).toBeNull();
    disposeLevelGeometries(geos);
  });

  it('a face index outside every range maps to no unit', () => {
    const geos = levelGeometries(meshesOf());
    expect(unitAtFace(geos[0]!.ranges, 10_000)).toBeNull();
    expect(unitAtFace(geos[0]!.ranges, -1)).toBeNull();
    disposeLevelGeometries(geos);
  });
});

describe('selection highlight: the colours of one unit change in place, the geometry is never rebuilt', () => {
  it('unitVertexSpan is the contiguous vertex block of one range', () => {
    const meshes = meshesOf();
    const level = meshes.levels[0]!;
    const spans = level.ranges.map((r) => unitVertexSpan(level.units.indices, r)!);
    expect(spans[0]![0]).toBe(0);
    expect(spans[1]![0]).toBe(spans[0]![1]); // the second prism starts where the first ends
    expect(spans[1]![1]).toBe(level.units.positions.length / 3);
    expect(unitVertexSpan(level.units.indices, { triStart: 0, triCount: 0 })).toBeNull();
  });

  it('tints only the picked unit, restores it, keeps every buffer and bumps the attribute version', () => {
    const meshes = meshesOf();
    const geos = levelGeometries(meshes);
    const g = geos[0]!;
    const color = g.units!.getAttribute('color') as BufferAttribute;
    const position = g.units!.getAttribute('position');
    const base = Float32Array.from(color.array);
    const span = unitVertexSpan(meshes.levels[0]!.units.indices, g.ranges[0]!)!;
    const version = color.version;
    const restore = tintUnit(g.units!, g.ranges, 'H1', [1, 0, 0])!;
    expect(restore).toBeTypeOf('function');
    expect(color.version).toBeGreaterThan(version);
    for (let v = 0; v < color.count; v++) {
      const inside = v >= span[0] && v < span[1];
      const rgb = [color.getX(v), color.getY(v), color.getZ(v)];
      if (inside) expect(rgb).not.toEqual([base[v * 3], base[v * 3 + 1], base[v * 3 + 2]]);
      else expect(rgb).toEqual([base[v * 3], base[v * 3 + 1], base[v * 3 + 2]]);
    }
    expect(g.units!.getAttribute('color')).toBe(color); // same attribute object, same array
    expect(g.units!.getAttribute('position')).toBe(position);
    restore();
    expect(Array.from(color.array)).toEqual(Array.from(base));
    disposeLevelGeometries(geos);
  });

  it('a unit that is not on the level changes nothing and returns null', () => {
    const geos = levelGeometries(meshesOf());
    const color = geos[0]!.units!.getAttribute('color') as BufferAttribute;
    const version = color.version;
    expect(tintUnit(geos[0]!.units!, geos[0]!.ranges, 'H3', [1, 0, 0])).toBeNull();
    expect(color.version).toBe(version);
    disposeLevelGeometries(geos);
  });
});
