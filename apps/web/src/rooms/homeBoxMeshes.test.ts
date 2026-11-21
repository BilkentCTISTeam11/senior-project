// @vitest-environment jsdom
import { InstancedMesh, MeshStandardMaterial, Matrix4, Raycaster, Vector3, type BoxGeometry } from 'three';
import { expect, it, vi } from 'vitest';
import { homeBoxes } from '@keyif/scene-engine';
import { buildBoxSet, disposeBoxSet } from './homeBoxMeshes';
import { contentsL1, srgbToLinear } from './homeBoxesTestKit';
import { overviewRooms } from './overviewHome';
import type { HomeDetail } from './homes.api';

const square = [[0, 0], [4, 0], [4, 3], [0, 3]];
const space = (id: string, levelId: string, extra: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name: id, ceilingHeight: 2.6, floorPolygon: square, invalid: false, openings: [], structureOpenings: [], structures: [], raisedAreas: [] },
  ...extra,
});
// s-a is turned a quarter and lifted, so the matrices are not the identity-shaped ones.
const home = () => ({
  id: 'h1', name: 'Home', customName: null, createdAt: '', updatedAt: '2026-11-15T00:00:00Z',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 3, sortOrder: 1 }],
  spaces: [space('s-a', 'l1', { x: 3, z: -2, rotationY: Math.PI / 2, elevation: 0.1 }), space('s-b', 'l1', { x: 8 }), space('s-c', 'l2')], connections: [],
}) as unknown as HomeDetail;

const boxes = () => homeBoxes(overviewRooms(home()), contentsL1());

it('builds one InstancedMesh per room with the engine count, a material of its own and one shared unit box', () => {
  const b = boxes();
  expect(b.rooms.map((r) => [r.spaceId, r.count])).toEqual([['s-a', 3], ['s-b', 2]]);
  const set = buildBoxSet(b);
  expect([...set.rooms.keys()]).toEqual(['s-a', 's-b']);
  const [a, c] = [set.rooms.get('s-a')!, set.rooms.get('s-b')!];
  expect(a.mesh).toBeInstanceOf(InstancedMesh);
  expect(a.mesh.count).toBe(3);
  expect(c.mesh.count).toBe(2);
  expect(a.mesh.name).toBe('home-boxes-s-a');
  expect(a.material).not.toBe(c.material); // look() mutates colour and emissive per material: one per room
  expect(a.mesh.material).toBe(a.material);
  expect(a.mesh.geometry).toBe(c.mesh.geometry); // the unit box is shared
  expect(set.geometry).toBe(a.mesh.geometry);
  const g = set.geometry as BoxGeometry;
  expect([g.parameters.width, g.parameters.height, g.parameters.depth]).toEqual([1, 1, 1]);
});

it('every instance matrix is centre, yaw about Y and scale [w, h, d] of the engine arrays (numbers, not a snapshot)', () => {
  const b = boxes();
  const set = buildBoxSet(b);
  for (const room of b.rooms) {
    const mesh = set.rooms.get(room.spaceId)!.mesh;
    for (let k = 0; k < room.count; k++) {
      const m = new Matrix4();
      mesh.getMatrixAt(k, m);
      const [cx, cy, cz] = [room.centres[k * 3]!, room.centres[k * 3 + 1]!, room.centres[k * 3 + 2]!];
      const [sx, sy, sz] = [room.sizes[k * 3]!, room.sizes[k * 3 + 1]!, room.sizes[k * 3 + 2]!];
      const yaw = room.yaws[k]!;
      const expected = [sx * Math.cos(yaw), 0, -sx * Math.sin(yaw), 0, 0, sy, 0, 0, sz * Math.sin(yaw), 0, sz * Math.cos(yaw), 0, cx, cy, cz, 1];
      expected.forEach((v, i) => expect(m.elements[i]).toBeCloseTo(v, 4));
    }
  }
  // The first instance of s-a (the sofa) is lifted by the rotated room's own height and turned with the room: not at the origin.
  const first = new Matrix4();
  set.rooms.get('s-a')!.mesh.getMatrixAt(0, first);
  const p = new Vector3().setFromMatrixPosition(first);
  expect(p.y).toBeCloseTo(0.1 + 0.4, 3); // room elevation 0.1 + bottom 0 + half of 0.8
  expect(b.rooms[0]!.ids[0]).toBe('a-sofa');
});

it('colours are converted from sRGB to the linear working space three expects', () => {
  const b = boxes();
  const set = buildBoxSet(b);
  const room = b.rooms[0]!;
  const mesh = set.rooms.get('s-a')!.mesh;
  expect(mesh.instanceColor).not.toBeNull();
  const data = mesh.instanceColor!.array;
  // The sofa has colorHex #808080: sRGB 128/255 is about 0.2159 linear, clearly not 0.502.
  expect(room.colours[0]).toBeCloseTo(128 / 255, 4);
  expect(data[0]).toBeCloseTo(srgbToLinear(128 / 255), 4);
  expect(data[0]).toBeLessThan(0.25);
  for (let i = 0; i < room.count * 3; i++) expect(data[i]).toBeCloseTo(srgbToLinear(room.colours[i]!), 4);
});

it('is not pickable (raycast finds nothing even through a box), not culled by the unit box bounds, casts no shadow, and carries the look() flags', () => {
  const set = buildBoxSet(boxes());
  const { mesh, material } = set.rooms.get('s-a')!;
  mesh.updateMatrixWorld(true);
  const first = new Matrix4();
  mesh.getMatrixAt(0, first);
  const centre = new Vector3().setFromMatrixPosition(first);
  const ray = new Raycaster(new Vector3(centre.x, centre.y + 5, centre.z), new Vector3(0, -1, 0));
  expect(ray.intersectObject(mesh, true)).toEqual([]);
  expect(mesh.frustumCulled).toBe(false);
  expect(mesh.castShadow).toBe(false);
  expect(mesh.userData.contents).toBe(true); // the stage's `contents` fraction fades the boxes (look())
  expect(material.userData.noCut).toBe(true); // the room's low-wall cut plane must not slice a standing box
});

it('disposeBoxSet frees every mesh, every material and the shared geometry', () => {
  const set = buildBoxSet(boxes());
  const spies = [...set.rooms.values()].flatMap((r) => [vi.spyOn(r.mesh, 'dispose'), vi.spyOn(r.material, 'dispose')]);
  const geo = vi.spyOn(set.geometry, 'dispose');
  disposeBoxSet(set);
  for (const s of spies) expect(s).toHaveBeenCalledTimes(1);
  expect(geo).toHaveBeenCalledTimes(1);
  expect(set.rooms.get('s-a')!.material).toBeInstanceOf(MeshStandardMaterial);
});

it('an empty result builds nothing', () => {
  const set = buildBoxSet({ rooms: [], truncated: 0, skipped: { hidden: 0, role: 0, ceiling: 0, size: 0, footprint: 0, outside: 0, aboveCeiling: 0 } });
  expect(set.rooms.size).toBe(0);
});
