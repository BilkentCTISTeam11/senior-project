// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { MeshStandardMaterial } from 'three';
import { AO_MIN, type Part } from '@keyif/scene-engine';
import { createCabinetMaterial } from './cabinetMaterials';
import { cabinetLookOf } from '../materials';
import { toGeometry } from './meshData';
import { buildClosed, buildOpen, type VariantMaterials } from './storageMeshes';

// A 0.6 x 0.8 x 0.4 m open box, thickness 18 mm (0.1 mm units): two sides, top, bottom, back, all carcass panels.
const t = 180;
const W = 6000;
const H = 8000;
const D = 4000;
const panel = (key: string, role: Part['role'], size: [number, number, number], position: [number, number, number], axis: Part['thicknessAxis']): Part => ({ key, role, kind: 'PANEL', visible: true, sizeMm: size, thicknessAxis: axis, positionMm: position, slot: 'carcass', grainAlongLength: null });
const box: Part[] = [
  panel('side-l', 'SIDE', [H, D, t], [t / 2, H / 2, D / 2], 'x'),
  panel('side-r', 'SIDE', [H, D, t], [W - t / 2, H / 2, D / 2], 'x'),
  panel('bottom', 'BOTTOM', [W - 2 * t, D, t], [W / 2, t / 2, D / 2], 'y'),
  panel('top', 'TOP', [W - 2 * t, D, t], [W / 2, H - t / 2, D / 2], 'y'),
  panel('back', 'BACK', [H - 2 * t, W - 2 * t, t], [W / 2, H / 2, t / 2], 'z'),
];
const carcassMaterial = () => createCabinetMaterial(cabinetLookOf('carcass', { materialKey: 'carcass.white-matt' }), null, true);

describe('baked cavity occlusion in the storage meshes (09r-3)', () => {
  it('the open carcass mesh carries a white-to-grey colour attribute inside [AO_MIN, 1]; its material uses vertex colours', () => {
    const materials: VariantMaterials = { carcass: carcassMaterial() };
    const build = buildOpen(box, [], materials);
    const color = build.geometries[0]!.getAttribute('color');
    expect(color.itemSize).toBe(3);
    const values = Array.from(color.array);
    expect(Math.min(...values)).toBeGreaterThanOrEqual(AO_MIN - 1e-6);
    expect(Math.max(...values)).toBe(1);
    expect(Math.min(...values)).toBeLessThan(0.75);
    expect(materials.carcass!.vertexColors).toBe(true);
    expect(materials.carcass!.userData.bakedAo).toBe(true);
  });

  it('a carcass geometry without any cavity still gets a white colour attribute (a vertex-colour material never reads black)', () => {
    const geometry = toGeometry({ positions: new Float32Array(9), normals: new Float32Array(9), uvs: new Float32Array(6), indices: new Uint32Array([0, 1, 2]) }, true);
    expect(Array.from(geometry.getAttribute('color').array)).toEqual(new Array(9).fill(1));
    expect(toGeometry({ positions: new Float32Array(9), normals: new Float32Array(9), uvs: new Float32Array(6), indices: new Uint32Array([0, 1, 2]) }).getAttribute('color')).toBeUndefined();
  });

  it('closed and open builds keep the same part ranges per variant; a plain material has no vertex colours', () => {
    const plain = new MeshStandardMaterial();
    expect(createCabinetMaterial(cabinetLookOf('carcass', { materialKey: 'carcass.white-matt' })).vertexColors).toBe(false);
    const open = buildOpen(box, [], { carcass: carcassMaterial() });
    const closed = buildClosed(box, (p) => p.visible, { carcass: carcassMaterial() });
    expect(open.meshes[0]!.userData.storagePick.ranges.map((r: { key: string }) => r.key)).toEqual(closed.meshes[0]!.userData.storagePick.ranges.map((r: { key: string }) => r.key));
    expect(plain.vertexColors).toBe(false);
  });
});
