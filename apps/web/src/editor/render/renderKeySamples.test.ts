import { describe, expect, it, vi } from 'vitest';
import {
  BoxGeometry,
  Color,
  DataTexture,
  Group,
  InstancedMesh,
  type Material,
  Matrix4,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  type Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  RepeatWrapping,
  RGBAFormat,
  Scene,
  SRGBColorSpace,
  Vector3,
} from 'three';
import { acceleratedRaycast, MeshBVH } from 'three-mesh-bvh';
import { KEY_SAMPLE_GLOSSY, KEY_SAMPLE_SHELL, keyGridPixel, keySampleGrid, type KeySamples } from './exposure';
import { castKeySamples, KEY_INCIDENCE_FLOOR, type MeshRaycast } from './renderKeySamples';

/**
 * S7-07c Part B: the night key rays on a plain three box room (4 × 3 m, 2.6 m high; the camera inside, looking at the back wall
 * z = 0). Tests may import three-mesh-bvh (the import-graph rule covers source files): the BVH path must give the same arrays.
 */
const W = 4;
const D = 3;
const HGT = 2.6;
const std = (hex: number, extra: Partial<MeshStandardMaterial> = {}) => Object.assign(new MeshStandardMaterial({ color: hex, roughness: 0.8 }), extra);
const plane = (name: string, w: number, h: number, material: Material, at: [number, number, number], rot: [number, number, number] = [0, 0, 0]) => {
  const mesh = new Mesh(new PlaneGeometry(w, h), material);
  mesh.name = name;
  mesh.position.set(...at);
  mesh.rotation.set(...rot);
  return mesh;
};
const COLOURS = { back: 0xcccccc, front: 0xaaaaaa, left: 0xbbbbbb, right: 0x999999, floor: 0x3355aa, ceiling: 0xdd2222 } as const;
function room(options: { back?: Material; floor?: Material; holeInBack?: boolean } = {}) {
  const scene = new Scene();
  const shell = new Group();
  shell.name = 'room-shell';
  scene.add(shell);
  const back = options.back ?? std(COLOURS.back);
  if (options.holeInBack) {
    // A 1 × 1 m window hole in the middle of the back wall (x 1.5..2.5, y 0.8..1.8).
    shell.add(plane('wall-0-left', 1.5, HGT, back, [0.75, HGT / 2, 0]));
    shell.add(plane('wall-0-right', 1.5, HGT, back, [3.25, HGT / 2, 0]));
    shell.add(plane('wall-0-sill', 1, 0.8, back, [2, 0.4, 0]));
    shell.add(plane('wall-0-head', 1, HGT - 1.8, back, [2, (HGT + 1.8) / 2, 0]));
  } else shell.add(plane('wall-0', W, HGT, back, [W / 2, HGT / 2, 0]));
  shell.add(plane('wall-2', W, HGT, std(COLOURS.front), [W / 2, HGT / 2, D], [0, Math.PI, 0]));
  shell.add(plane('wall-3', D, HGT, std(COLOURS.left), [0, HGT / 2, D / 2], [0, Math.PI / 2, 0]));
  shell.add(plane('wall-1', D, HGT, std(COLOURS.right), [W, HGT / 2, D / 2], [0, -Math.PI / 2, 0]));
  shell.add(plane('floor', W, D, options.floor ?? std(COLOURS.floor), [W / 2, 0, D / 2], [-Math.PI / 2, 0, 0]));
  shell.add(plane('ceiling', W, D, std(COLOURS.ceiling), [W / 2, HGT, D / 2], [Math.PI / 2, 0, 0]));
  return scene;
}
const eye = (aspect = 16 / 9) => {
  const camera = new PerspectiveCamera(60, aspect, 0.05, 50);
  camera.position.set(2, 1.3, 2.8);
  camera.lookAt(2, 1.3, 0);
  camera.updateMatrixWorld(true);
  return camera;
};
const GRID = keySampleGrid(64, 36);
const linear = (hex: number) => new Color(hex);
const albedoOf = (s: KeySamples, i: number) => [s.albedo[i * 3]!, s.albedo[i * 3 + 1]!, s.albedo[i * 3 + 2]!];
const isColour = (s: KeySamples, i: number, hex: number) => albedoOf(s, i).every((v, c) => Math.abs(v - [linear(hex).r, linear(hex).g, linear(hex).b][c]!) < 1e-6);
const rowOf = (s: KeySamples, i: number) => Math.floor(s.pixel[i]! / GRID.width);
const colOf = (s: KeySamples, i: number) => s.pixel[i]! % GRID.width;
/** Sample indices by pixel. */
const byPixel = (s: KeySamples) => new Map(Array.from(s.pixel, (p, i) => [p, i] as const));

describe('S7-07c key rays (renderKeySamples)', () => {
  it('a closed room: every ray gives a room-facing shell sample; row 0 = top (ceiling up, floor down)', () => {
    const s = castKeySamples(room(), eye(), GRID);
    expect(s.rays).toBe(64 * 36);
    expect(s.count).toBe(s.rays);
    expect(Array.from(s.flags).every((f) => f === KEY_SAMPLE_SHELL)).toBe(true);
    const at = (col: number, row: number) => {
      const p = keyGridPixel(GRID, col, row);
      return byPixel(s).get(p.y * GRID.width + p.x)!;
    };
    expect(isColour(s, at(32, 0), COLOURS.ceiling)).toBe(true);
    expect(isColour(s, at(32, GRID.rows - 1), COLOURS.floor)).toBe(true);
    expect(isColour(s, at(32, 18), COLOURS.back)).toBe(true);
    // The output pixel indices are the grid's cell centres.
    expect(s.pixel[0]).toBe(keyGridPixel(GRID, 0, 0).y * GRID.width + keyGridPixel(GRID, 0, 0).x);
  });

  it('a placed item in front of the wall occludes it: those rays give furniture samples (no shell flag), never the wall behind', () => {
    const scene = room();
    const item = new Group();
    item.name = 'placed-item-sofa-1';
    const body = new Mesh(new BoxGeometry(1.2, 1, 0.6), std(0x335533));
    body.position.set(2, 0.5, 1);
    item.add(body);
    scene.add(item);
    const plain = castKeySamples(room(), eye(), GRID);
    const s = castKeySamples(scene, eye(), GRID);
    const furniture = Array.from({ length: s.count }, (_, i) => i).filter((i) => s.flags[i] === 0);
    expect(furniture.length).toBeGreaterThan(20);
    expect(furniture.every((i) => isColour(s, i, 0x335533))).toBe(true);
    expect(s.count).toBe(plain.count); // same rays, the shell ones behind the sofa became furniture ones
  });

  it('a transmissive first hit (glass, a shade) drops the sample; it does not see through to the wall', () => {
    const scene = room();
    const glass = plane('pane', 1, 1, new MeshPhysicalMaterial({ color: 0xffffff, transmission: 1, roughness: 0 }), [2, 1.3, 1.5]);
    scene.add(glass);
    const s = castKeySamples(scene, eye(), GRID);
    expect(s.count).toBeLessThan(s.rays);
    const kept = byPixel(s);
    const centre = keyGridPixel(GRID, 32, 18);
    expect(kept.has(centre.y * GRID.width + centre.x)).toBe(false);
  });

  it('a hidden shell surface occludes but gives no sample; an invisible mesh is skipped (the tracer skips it too)', () => {
    const scene = room();
    const hidden = plane('cap', 1, 1, std(0x000000), [2, 1.3, 1.5]);
    hidden.userData.lightmapClass = 'hidden';
    scene.add(hidden);
    const centre = keyGridPixel(GRID, 32, 18);
    const centrePixel = centre.y * GRID.width + centre.x;
    const s = castKeySamples(scene, eye(), GRID);
    expect(byPixel(s).has(centrePixel)).toBe(false);
    hidden.visible = false;
    const t = castKeySamples(scene, eye(), GRID);
    expect(t.count).toBe(t.rays);
    expect(isColour(t, byPixel(t).get(centrePixel)!, COLOURS.back)).toBe(true);
  });

  it('a window opening gives no sample (nothing behind it, or only a hidden outer surface)', () => {
    const scene = room({ holeInBack: true });
    const s = castKeySamples(scene, eye(), GRID);
    const centre = keyGridPixel(GRID, 32, 18);
    expect(byPixel(s).has(centre.y * GRID.width + centre.x)).toBe(false);
    const outside = plane('outer-ground', 20, 20, std(0x556644), [2, 1.3, -3]);
    outside.userData.lightmapClass = 'hidden';
    scene.add(outside);
    const t = castKeySamples(scene, eye(), GRID);
    expect(t.count).toBe(s.count);
  });

  it('albedo: the colour times the map texel at the hit UV, with repeat and sRGB decoding; an unreadable map counts as white', () => {
    // 2 × 1 map: left texel white, right texel 0.2 (stored linear), repeated twice across the wall.
    const data = new Uint8Array([255, 255, 255, 255, 51, 51, 51, 255]);
    const map = new DataTexture(data, 2, 1, RGBAFormat);
    map.colorSpace = NoColorSpace;
    map.wrapS = RepeatWrapping;
    map.repeat.set(2, 1);
    map.needsUpdate = true;
    const back = std(0x808080, { map } as Partial<MeshStandardMaterial>);
    const s = castKeySamples(room({ back }), eye(), GRID);
    const base = linear(0x808080).r;
    const backSamples = Array.from({ length: s.count }, (_, i) => i).filter((i) => Math.abs(s.albedo[i * 3]! - base) < 1e-6 || Math.abs(s.albedo[i * 3]! - base * 0.2) < 1e-6);
    const bright = backSamples.filter((i) => Math.abs(s.albedo[i * 3]! - base) < 1e-6);
    const dark = backSamples.filter((i) => Math.abs(s.albedo[i * 3]! - base * 0.2) < 1e-6);
    expect(bright.length).toBeGreaterThan(50);
    expect(dark.length).toBeGreaterThan(50);
    // Four bands across the wall (repeat 2): a bright and a dark sample alternate along a row of the back wall.
    const centreRow = keyGridPixel(GRID, 0, 18).y;
    const bands = backSamples
      .filter((i) => rowOf(s, i) === centreRow)
      .sort((a, b) => colOf(s, a) - colOf(s, b))
      .map((i) => (bright.includes(i) ? 'B' : 'D'))
      .join('')
      .replace(/(.)\1+/g, '$1');
    expect(bands).toBe('BDBD');

    // sRGB: a stored 0.5 is linear 0.214.
    const srgb = new DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, RGBAFormat);
    srgb.colorSpace = SRGBColorSpace;
    srgb.needsUpdate = true;
    const t = castKeySamples(room({ back: std(0xffffff, { map: srgb } as Partial<MeshStandardMaterial>) }), eye(), GRID);
    const centre = keyGridPixel(GRID, 32, 18);
    expect(albedoOf(t, byPixel(t).get(centre.y * GRID.width + centre.x)!)[0]).toBeCloseTo(Math.pow((128 / 255 + 0.055) / 1.055, 2.4), 5);

    // A map the CPU cannot read (half float here) leaves the colour alone.
    const half = new DataTexture(new Uint16Array([0, 0, 0, 0]), 1, 1, RGBAFormat);
    const u = castKeySamples(room({ back: std(0x808080, { map: half } as Partial<MeshStandardMaterial>) }), eye(), GRID);
    expect(albedoOf(u, byPixel(u).get(centre.y * GRID.width + centre.x)!)[0]).toBeCloseTo(base, 6);
  });

  it('glossy surfaces (metal, smooth, clearcoat) are flagged, not dropped', () => {
    for (const floor of [std(COLOURS.floor, { metalness: 0.9 }), std(COLOURS.floor, { roughness: 0.1 }), new MeshPhysicalMaterial({ color: COLOURS.floor, roughness: 0.8, clearcoat: 1 })]) {
      const s = castKeySamples(room({ floor }), eye(), GRID);
      const floorSamples = Array.from({ length: s.count }, (_, i) => i).filter((i) => isColour(s, i, COLOURS.floor));
      expect(floorSamples.length).toBeGreaterThan(0);
      expect(floorSamples.every((i) => s.flags[i] === (KEY_SAMPLE_SHELL | KEY_SAMPLE_GLOSSY))).toBe(true);
    }
  });

  it('weights: t² on the view axis; a grazing hit uses the incidence floor (0.2)', () => {
    const one = keySampleGrid(1, 1);
    const s = castKeySamples(room(), eye(1), one);
    expect(s.count).toBe(1);
    expect(s.weight[0]).toBeCloseTo(2.8 * 2.8, 5);
    const ground = new Scene();
    ground.add(plane('floor', 200, 200, std(0x888888), [0, 0, 0], [-Math.PI / 2, 0, 0]));
    const camera = new PerspectiveCamera(40, 1, 0.05, 500);
    camera.position.set(0, 1, 0);
    camera.rotation.set((-5 * Math.PI) / 180, 0, 0);
    camera.updateMatrixWorld(true);
    const g = castKeySamples(ground, camera, one);
    const t = 1 / Math.sin((5 * Math.PI) / 180);
    expect(g.weight[0]).toBeCloseTo((t * t) / KEY_INCIDENCE_FLOOR, 3);
  });

  it('deterministic: the same scene, camera and grid give identical arrays; the BVH raycast gives the same arrays as three\'s', () => {
    const scene = room({ holeInBack: true });
    const sofa = new Mesh(new BoxGeometry(1.2, 1, 0.6), std(0x335533));
    sofa.name = 'placed-item-sofa-1';
    sofa.position.set(1.5, 0.5, 1);
    scene.add(sofa);
    const a = castKeySamples(scene, eye(), GRID);
    const b = castKeySamples(scene, eye(), GRID);
    for (const key of ['pixel', 'albedo', 'weight', 'flags'] as const) expect(Array.from(b[key])).toEqual(Array.from(a[key]));

    // The tracer's path: a per-geometry MeshBVH and acceleratedRaycast per mesh (no prototype patch).
    const calls = vi.fn();
    const raycast: MeshRaycast = (mesh, raycaster, out) => {
      calls();
      acceleratedRaycast.call(mesh, raycaster, out);
    };
    scene.traverse((o: Object3D) => {
      const mesh = o as Mesh;
      // Cast: drei's older three-mesh-bvh also augments `boundsTree` with its own type.
      if (mesh.isMesh) (mesh.geometry as unknown as { boundsTree?: unknown }).boundsTree = new MeshBVH(mesh.geometry);
    });
    const c = castKeySamples(scene, eye(), GRID, { raycast });
    expect(calls).toHaveBeenCalled();
    expect(Mesh.prototype.raycast).not.toBe(acceleratedRaycast);
    expect(Array.from(c.pixel)).toEqual(Array.from(a.pixel));
    expect(Array.from(c.flags)).toEqual(Array.from(a.flags));
    expect(Array.from(c.albedo)).toEqual(Array.from(a.albedo));
    c.weight.forEach((w, i) => expect(w).toBeCloseTo(a.weight[i]!, 3));
  });

  it('an instanced fill (books on an open shelf) occludes per instance, on the plain and on the BVH path; no phantom hit at its origin', () => {
    const build = () => {
      const scene = room();
      const shelf = new Group();
      shelf.name = 'placed-item-shelf-1';
      // The instanced mesh sits at x = 0.5 (left part of the view); its instances stand around x = 2.5..3.1, in front of the back wall.
      const books = new InstancedMesh(new BoxGeometry(0.15, 0.5, 0.3), std(0x772211), 5);
      books.position.set(0.5, 1.3, 0.6);
      for (let i = 0; i < 5; i++) books.setMatrixAt(i, new Matrix4().makeTranslation(2 + i * 0.15, 0, 0));
      books.instanceMatrix.needsUpdate = true;
      shelf.add(books);
      scene.add(shelf);
      return scene;
    };
    const bookPixel = (() => {
      // The ray through the middle of the third book: world (3.0, 1.3, 0.75) seen from the eye.
      const p = new Vector3(3.0, 1.3, 0.75).project(eye());
      const col = Math.min(GRID.cols - 1, Math.floor(((p.x + 1) / 2) * GRID.cols));
      const row = Math.min(GRID.rows - 1, Math.floor(((1 - p.y) / 2) * GRID.rows));
      return keyGridPixel(GRID, col, row);
    })();
    const originPixel = (() => {
      const p = new Vector3(0.5, 1.3, 0.6).project(eye());
      const col = Math.min(GRID.cols - 1, Math.floor(((p.x + 1) / 2) * GRID.cols));
      const row = Math.min(GRID.rows - 1, Math.floor(((1 - p.y) / 2) * GRID.rows));
      return keyGridPixel(GRID, col, row);
    })();
    const plain = build();
    const bvh = build();
    bvh.traverse((o: Object3D) => {
      const mesh = o as Mesh;
      if (mesh.isMesh) (mesh.geometry as unknown as { boundsTree?: unknown }).boundsTree = new MeshBVH(mesh.geometry);
    });
    const bvhRaycast: MeshRaycast = (mesh, raycaster, out) => acceleratedRaycast.call(mesh, raycaster, out);
    for (const s of [castKeySamples(plain, eye(), GRID), castKeySamples(bvh, eye(), GRID, { raycast: bvhRaycast })]) {
      const book = byPixel(s).get(bookPixel.y * GRID.width + bookPixel.x);
      expect(book).toBeDefined();
      expect(s.flags[book!]).toBe(0); // a furniture sample, not the wall behind
      expect(isColour(s, book!, 0x772211)).toBe(true);
      const origin = byPixel(s).get(originPixel.y * GRID.width + originPixel.x)!;
      expect(isColour(s, origin, 0x772211)).toBe(false); // nothing stands at the instanced mesh's own origin
      expect(s.flags[origin]! & KEY_SAMPLE_SHELL).toBe(KEY_SAMPLE_SHELL);
      const books = Array.from({ length: s.count }, (_, i) => i).filter((i) => isColour(s, i, 0x772211));
      expect(books.length).toBeGreaterThan(5);
      expect(books.every((i) => s.flags[i] === 0)).toBe(true);
    }
  });

  it('a stale copied bounding box cannot hide a mesh: the bounds are recomputed', () => {
    const scene = room();
    const box = new Mesh(new BoxGeometry(1, 1, 0.2), std(0x113355));
    box.name = 'placed-item-panel-1';
    box.position.set(2, 1.3, 1);
    box.geometry.computeBoundingBox();
    box.geometry.boundingBox!.set(new Vector3(50, 50, 50), new Vector3(51, 51, 51)); // stale, far away
    box.geometry.computeBoundingSphere();
    box.geometry.boundingSphere!.center.set(50, 50, 50);
    scene.add(box);
    const s = castKeySamples(scene, eye(), GRID);
    const centre = keyGridPixel(GRID, 32, 18);
    expect(isColour(s, byPixel(s).get(centre.y * GRID.width + centre.x)!, 0x113355)).toBe(true);
  });
});
