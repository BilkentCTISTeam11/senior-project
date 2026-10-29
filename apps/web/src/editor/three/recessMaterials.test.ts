import { describe, expect, it, vi } from 'vitest';
import {
  BoxGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshDepthMaterial,
  MeshDistanceMaterial,
  MeshStandardMaterial,
  Raycaster,
  ShaderLib,
  ShaderMaterial,
  Vector3,
  type Intersection,
  type Material,
} from 'three';
import { RECESS_MAX_CUTOUTS, recessMaskContainsPoint, type RecessCutout } from '@keyif/scene-engine';
import {
  RECESS_DISCARD_GLSL,
  RECESS_PROGRAM_KEY,
  createRecessState,
  filterRecessRaycast,
  installRecessMasks,
  isRecessSupportedMaterial,
  materialsOf,
  packedMaskContains,
  patchRecessShader,
  recessOpeningHit,
  shouldRefreshLampShadows,
  writeRecessCutouts,
} from './recessMaterials';

const cutout = (over: Partial<RecessCutout> = {}): RecessCutout => ({
  guestId: 'g',
  cx: 1,
  cz: 2,
  hx: 0.3,
  hz: 0.2,
  rotationY: 0,
  yMin: 0.69,
  yMax: 0.901,
  ...over,
});

type Compile = (shader: unknown, renderer: unknown) => void;
const fakeShader = (kind: keyof typeof ShaderLib = 'standard') => ({
  vertexShader: ShaderLib[kind]!.vertexShader,
  fragmentShader: ShaderLib[kind]!.fragmentShader,
  uniforms: {} as Record<string, { value: unknown }>,
});
const compile = (material: Material, kind: keyof typeof ShaderLib = 'standard') => {
  const shader = fakeShader(kind);
  (material.onBeforeCompile as Compile)(shader, {});
  return shader;
};

describe('shared truth table: GLSL predicate == recessMaskContainsPoint (S-03, C20)', () => {
  const rotations = [0, Math.PI / 6, Math.PI / 2, -0.8, 2.4];
  // Every boundary the spec names: band edges, inset boundary on both local axes, centre, corners and just outside.
  const offsets = [-0.3001, -0.3, -0.2999, -0.1, 0, 0.1, 0.2999, 0.3, 0.3001];
  const ys = [0.6, 0.6899, 0.69, 0.6901, 0.8, 0.9, 0.901, 0.9011, 1.2];

  it('agrees on a dense grid of rotated rectangles including every exact edge', () => {
    let inside = 0;
    for (const rotationY of rotations) {
      const c = cutout({ rotationY, cx: -1.25, cz: 3.5 });
      const state = createRecessState();
      expect(writeRecessCutouts(state, [c])).toBe(true);
      const a = state.uniforms.a.value[0]!;
      const b = state.uniforms.b.value[0]!;
      const cos = Math.cos(rotationY);
      const sin = Math.sin(rotationY);
      for (const lx of offsets)
        for (const lz of offsets)
          for (const y of ys) {
            // Local (lx, lz) -> world with the footprint convention world = centre + (x*cos + z*sin, -x*sin + z*cos).
            const x = c.cx + lx * cos + lz * sin;
            const z = c.cz - lx * sin + lz * cos;
            const expected = recessMaskContainsPoint(c, { x, y, z });
            expect(packedMaskContains(a, b, x, y, z)).toBe(expected);
            if (expected) inside++;
          }
    }
    expect(inside).toBeGreaterThan(100);
  });

  it('the GLSL source is the same inequality set with inclusive comparisons and no extra epsilon', () => {
    expect(RECESS_DISCARD_GLSL).toContain('vRecessWorld.y < recessB.z || vRecessWorld.y > recessB.w');
    expect(RECESS_DISCARD_GLSL).toContain('abs( recessDx * recessB.x - recessDz * recessB.y ) <= recessA.z');
    expect(RECESS_DISCARD_GLSL).toContain('abs( recessDx * recessB.y + recessDz * recessB.x ) <= recessA.w');
    expect(RECESS_DISCARD_GLSL).not.toMatch(/epsilon|0\.0000|1e-/i);
  });
});

describe('uniform writes', () => {
  it('writes in place without allocating and never slices a longer list', () => {
    const state = createRecessState();
    const a0 = state.uniforms.a.value[0]!;
    const b3 = state.uniforms.b.value[3]!;
    const four = [0, 1, 2, 3].map((i) => cutout({ guestId: `g${i}`, cx: i }));
    writeRecessCutouts(state, four);
    expect(state.uniforms.count.value).toBe(4);
    expect(state.uniforms.a.value[0]).toBe(a0);
    expect(state.uniforms.b.value[3]).toBe(b3);
    expect(a0.x).toBe(0);
    expect(state.uniforms.a.value[3]!.x).toBe(3);
    expect(state.cutouts).toBe(four);
    writeRecessCutouts(state, four.slice(0, 1));
    expect(state.uniforms.count.value).toBe(1);
    // More than the fixed capacity is a caller bug: nothing is drawn, nothing is truncated or reordered here.
    expect(writeRecessCutouts(state, [...four, cutout({ guestId: 'g4' })])).toBe(false);
    expect(state.uniforms.count.value).toBe(0);
    expect(state.cutouts).toEqual([]);
    expect(RECESS_MAX_CUTOUTS).toBe(4);
  });
});

describe('shader patch', () => {
  const kinds = ['basic', 'lambert', 'phong', 'standard', 'physical', 'toon', 'matcap', 'normal', 'depth', 'distance'] as const;
  it.each(kinds)('patches the %s program: world varying from the model matrix, discard first in main', (kind) => {
    const state = createRecessState();
    const shader = fakeShader(kind);
    expect(patchRecessShader(shader, state.uniforms)).toBe(true);
    expect(shader.vertexShader).toContain('varying vec3 vRecessWorld;');
    expect(shader.vertexShader).toMatch(/#include <project_vertex>\s+vec4 recessLocal = vec4\( transformed, 1\.0 \);/);
    expect(shader.vertexShader).toContain('vRecessWorld = ( modelMatrix * recessLocal ).xyz;');
    expect(shader.fragmentShader).toContain('uniform vec4 uRecessA[4];');
    expect(shader.fragmentShader).toContain('uniform int uRecessCount;');
    expect(shader.fragmentShader).toMatch(/void main\(\) \{\nfor \( int recessIndex/);
    expect(shader.uniforms.uRecessCount).toBe(state.uniforms.count);
    expect(shader.uniforms.uRecessA).toBe(state.uniforms.a);
    expect(shader.uniforms.uRecessB).toBe(state.uniforms.b);
  });

  it('refuses to guess when an anchor is missing', () => {
    const shader = { vertexShader: 'void main() {}', fragmentShader: 'void main() {}', uniforms: {} };
    expect(patchRecessShader(shader, createRecessState().uniforms)).toBe(false);
    expect(shader.vertexShader).toBe('void main() {}');
  });
});

const hostMesh = (material: Material | Material[] = new MeshStandardMaterial({ color: '#c9b9a0' })) => {
  const mesh = new Mesh(new BoxGeometry(2, 0.9, 0.6), material);
  mesh.castShadow = true;
  mesh.position.y = 0.45;
  return mesh;
};

describe('installRecessMasks', () => {
  it('hooks colour materials (arrays included) once, with a composed cache key and no recompile on pose changes', () => {
    const arrayHost = hostMesh([new MeshStandardMaterial(), new MeshStandardMaterial()]);
    const root = new Group().add(arrayHost);
    const state = createRecessState();
    const install = installRecessMasks(root, state);
    const [first, second] = arrayHost.material as Material[];
    for (const material of [first!, second!]) {
      expect(material.customProgramCacheKey()).toContain(RECESS_PROGRAM_KEY);
      expect(compile(material).vertexShader).toContain('vRecessWorld');
    }
    const version = first!.version;
    writeRecessCutouts(state, [cutout()]);
    writeRecessCutouts(state, [cutout({ cx: 5 }), cutout({ cx: 6, guestId: 'h' })]);
    writeRecessCutouts(state, []);
    expect(first!.version).toBe(version);
    expect(state.uniforms.count.value).toBe(0);
    install.dispose();
  });

  it('is idempotent per material and keeps the cache key stable across count changes', () => {
    const mesh = hostMesh();
    const state = createRecessState();
    installRecessMasks(mesh, state);
    const material = mesh.material as Material;
    const key = material.customProgramCacheKey();
    writeRecessCutouts(state, [cutout(), cutout({ guestId: 'h', cx: 9 })]);
    expect(material.customProgramCacheKey()).toBe(key);
    const version = material.version;
    installRecessMasks(mesh, state); // a second install must not re-hook or request another compile
    expect(material.version).toBe(version);
    expect(material.customProgramCacheKey()).toBe(key);
  });

  it('composes with inherited hooks: previous callback runs first and the previous key is part of the new key', () => {
    const order: string[] = [];
    const material = new MeshStandardMaterial();
    material.onBeforeCompile = (shader) => {
      order.push('previous');
      shader.fragmentShader = shader.fragmentShader.replace('void main() {', 'void main() { /* previous */');
    };
    material.customProgramCacheKey = () => 'previous-key';
    const mesh = hostMesh(material);
    installRecessMasks(mesh, createRecessState());
    const shader = fakeShader();
    (material.onBeforeCompile as Compile)(shader, {});
    expect(order).toEqual(['previous']);
    expect(shader.fragmentShader).toContain('/* previous */');
    expect(shader.fragmentShader).toContain('uRecessCount');
    expect(material.customProgramCacheKey()).toBe(`previous-key|${RECESS_PROGRAM_KEY}`);
  });

  it('a default cache key is independent of the wrapper text: two different hooks give two different keys', () => {
    const a = new MeshStandardMaterial();
    a.onBeforeCompile = () => undefined;
    const b = new MeshStandardMaterial();
    b.onBeforeCompile = () => 'different';
    installRecessMasks(hostMesh(a), createRecessState());
    installRecessMasks(hostMesh(b), createRecessState());
    expect(a.customProgramCacheKey()).not.toBe(b.customProgramCacheKey());
  });

  it('creates owned depth/distance materials with the discard and never shares uniforms between hosts', () => {
    const sourceMaterial = new MeshStandardMaterial();
    const first = hostMesh(sourceMaterial.clone());
    const second = hostMesh(sourceMaterial.clone()); // the same cached GLTF cloned into two hosts
    const stateA = createRecessState();
    const stateB = createRecessState();
    installRecessMasks(first, stateA);
    installRecessMasks(second, stateB);
    writeRecessCutouts(stateA, [cutout({ cx: 1 })]);
    writeRecessCutouts(stateB, [cutout({ cx: 7 }), cutout({ cx: 8, guestId: 'h' })]);
    for (const [mesh, count, x] of [
      [first, 1, 1],
      [second, 2, 7],
    ] as const) {
      expect(mesh.customDepthMaterial).toBeInstanceOf(MeshDepthMaterial);
      expect(mesh.customDistanceMaterial).toBeInstanceOf(MeshDistanceMaterial);
      for (const shadow of [mesh.customDepthMaterial, mesh.customDistanceMaterial]) {
        const shader = compile(shadow as Material, shadow instanceof MeshDepthMaterial ? 'depth' : 'distance');
        expect((shader.uniforms.uRecessCount!.value as number)).toBe(count);
        expect((shader.uniforms.uRecessA!.value as { x: number }[])[0]!.x).toBe(x);
      }
      const colour = compile(mesh.material as Material);
      expect(colour.uniforms.uRecessCount!.value).toBe(count);
    }
    expect(first.customDepthMaterial).not.toBe(second.customDepthMaterial);
    expect(sourceMaterial.onBeforeCompile).toBe(new MeshStandardMaterial().onBeforeCompile);
  });

  it('composes with an existing custom shadow material instead of overwriting it', () => {
    const custom = new MeshDepthMaterial();
    const calls: string[] = [];
    custom.onBeforeCompile = () => calls.push('custom');
    custom.customProgramCacheKey = () => 'custom-depth';
    const mesh = hostMesh();
    mesh.customDepthMaterial = custom;
    installRecessMasks(mesh, createRecessState());
    const owned = mesh.customDepthMaterial as MeshDepthMaterial;
    expect(owned).not.toBe(custom);
    compile(owned, 'depth');
    expect(calls).toEqual(['custom']);
    expect(owned.customProgramCacheKey()).toBe(`custom-depth|${RECESS_PROGRAM_KEY}`);
    // The original custom material is untouched.
    expect(custom.customProgramCacheKey()).toBe('custom-depth');
  });

  it('skips shadow materials for meshes that do not cast', () => {
    const mesh = hostMesh();
    mesh.castShadow = false;
    installRecessMasks(mesh, createRecessState());
    expect(mesh.customDepthMaterial).toBeUndefined();
    expect(mesh.customDistanceMaterial).toBeUndefined();
  });

  it('refuses hand-written shader materials visibly (counted, untouched)', () => {
    const shaderMaterial = new ShaderMaterial();
    expect(isRecessSupportedMaterial(shaderMaterial)).toBe(false);
    expect(isRecessSupportedMaterial(new MeshBasicMaterial())).toBe(true);
    const mesh = hostMesh(shaderMaterial);
    const state = createRecessState();
    installRecessMasks(mesh, state);
    expect(state.unsupported).toBe(1);
    expect(mesh.customDepthMaterial).toBeUndefined();
    expect(shaderMaterial.version).toBe(0);
  });

  it('disposes owned shadow materials and leaves shared geometry and the source materials alone', () => {
    const geometry = new BoxGeometry(1, 1, 1);
    const material = new MeshStandardMaterial();
    const mesh = new Mesh(geometry, material);
    mesh.castShadow = true;
    const geometryDispose = vi.fn();
    geometry.addEventListener('dispose', geometryDispose);
    const state = createRecessState();
    const install = installRecessMasks(mesh, state);
    const depth = mesh.customDepthMaterial as Material;
    const distance = mesh.customDistanceMaterial as Material;
    const disposed: Material[] = [];
    depth.addEventListener('dispose', () => disposed.push(depth));
    distance.addEventListener('dispose', () => disposed.push(distance));
    install.dispose();
    expect(disposed).toEqual([depth, distance]);
    expect(state.owned).toEqual([]);
    expect(mesh.customDepthMaterial).toBeUndefined();
    expect(mesh.raycast).toBe(Mesh.prototype.raycast);
    expect(geometryDispose).not.toHaveBeenCalled();
    expect(materialsOf(mesh)).toEqual([material]);
  });
});

describe('CPU picking filter (C16)', () => {
  const down = (x: number, z: number, y = 3) => new Raycaster(new Vector3(x, y, z), new Vector3(0, -1, 0));
  const hits = (raycaster: Raycaster, root: Group) => raycaster.intersectObject(root, true).map((h: Intersection) => h.point);
  /** Host body 2 x 0.9 x 0.6 whose top is y = 0.9, behind nested and rotated parent transforms. */
  const build = (cutouts: RecessCutout[]) => {
    const outer = new Group();
    outer.position.set(4, 0, -1);
    outer.rotation.y = Math.PI / 5;
    const inner = new Group();
    inner.position.set(0.5, 0, 0.25);
    const mesh = hostMesh();
    inner.add(mesh);
    outer.add(inner);
    outer.updateMatrixWorld(true);
    const state = createRecessState();
    installRecessMasks(outer, state);
    writeRecessCutouts(state, cutouts);
    return { outer, mesh, state };
  };
  const worldTop = (outer: Group, lx: number, lz: number) => new Vector3(lx, 0.9, lz).applyMatrix4(outer.children[0]!.children[0]!.matrixWorld);

  it('drops the top hit inside an opening, keeps rim, side and everything when there are no openings', () => {
    const { outer } = build([]);
    const probe = worldTop(outer, 0.1, 0.07);
    expect(hits(down(probe.x, probe.z), outer)).toHaveLength(1);
    // Opening centred on that very point, in world space; the inset rectangle is 0.3 x 0.2 half extents.
    const c = cutout({ cx: probe.x, cz: probe.z, rotationY: Math.PI / 5 });
    const built = build([c]);
    expect(hits(down(probe.x, probe.z), built.outer)).toHaveLength(0);
    // Intact rim, 5 cm outside the inset edge along the local x axis.
    // world = centre + (x*cos + z*sin, -x*sin + z*cos): the local x axis is (cos, -sin)
    const rim = { x: c.cx + 0.35 * Math.cos(c.rotationY), z: c.cz - 0.35 * Math.sin(c.rotationY) };
    expect(hits(down(rim.x, rim.z), built.outer)).toHaveLength(1);
    // Just inside the inset edge is dropped, just outside is kept (the exact boundary is the shared table's job).
    const at = (distance: number) => ({ x: c.cx + distance * Math.cos(c.rotationY), z: c.cz - distance * Math.sin(c.rotationY) });
    expect(hits(down(at(0.2999).x, at(0.2999).z), built.outer)).toHaveLength(0);
    expect(hits(down(at(0.3001).x, at(0.3001).z), built.outer)).toHaveLength(1);
  });

  it('keeps the intact side: a horizontal ray below the band hits the body even through an opening column', () => {
    const { outer, mesh } = build([cutout({ cx: 4.4, cz: -0.8, rotationY: Math.PI / 5, yMin: 0.69, yMax: 0.901 })]);
    const centre = new Vector3();
    mesh.getWorldPosition(centre);
    const below = new Raycaster(new Vector3(centre.x - 6, 0.3, centre.z + 0.05), new Vector3(1, 0, 0));
    expect(below.intersectObject(outer, true).length).toBeGreaterThan(0);
  });

  it('grazing ray through the band edge: the hit exactly on yMax is dropped, one just above is kept', () => {
    const c = cutout({ cx: 0, cz: 0, hx: 0.5, hz: 0.5, rotationY: 0, yMin: 0.7, yMax: 0.95 });
    const mesh = hostMesh();
    mesh.geometry = new BoxGeometry(4, 0.9, 4);
    mesh.position.set(0, 0.45, 0);
    const root = new Group().add(mesh);
    root.updateMatrixWorld(true);
    const state = createRecessState();
    installRecessMasks(root, state);
    writeRecessCutouts(state, [c]);
    // Low sun-like ray through the opening centre that meets the top face (y = 0.9) at x = 0.4: inside band and rectangle.
    const slope = (origin: number, at: number) => new Vector3(at - origin, -(3 - 0.9), 0).normalize();
    const through = new Raycaster(new Vector3(-1.6, 3, 0), slope(-1.6, 0.4));
    expect(through.intersectObject(root, true)).toHaveLength(0);
    // The same ray meeting the top at x = 0.6 lands outside the rectangle (hx 0.5): kept.
    const outside = new Raycaster(new Vector3(-1.4, 3, 0), slope(-1.4, 0.6));
    expect(outside.intersectObject(root, true).length).toBeGreaterThan(0);
    // Raise the opening's band so the top face is just above it: the point (y = 0.9) leaves the band.
    writeRecessCutouts(state, [{ ...c, yMax: 0.8999 }]);
    expect(through.intersectObject(root, true).length).toBeGreaterThan(0);
  });

  it('drops the filter again once the openings are gone (no stale mask after cancel/undo)', () => {
    const { outer, state } = build([cutout({ cx: 4.4, cz: -0.8 })]);
    const probe = worldTop(outer, 0.1, 0.07);
    writeRecessCutouts(state, [cutout({ cx: probe.x, cz: probe.z })]);
    expect(hits(down(probe.x, probe.z), outer)).toHaveLength(0);
    writeRecessCutouts(state, []);
    expect(hits(down(probe.x, probe.z), outer)).toHaveLength(1);
  });

  it('filterRecessRaycast works on a stand-in box (touch hit box / proxy) and restores', () => {
    const box = new Mesh(new BoxGeometry(2, 0.9, 0.6), new MeshBasicMaterial({ visible: false }));
    box.position.y = 0.45;
    const group = new Group().add(box);
    group.updateMatrixWorld(true);
    let active: readonly RecessCutout[] = [cutout({ cx: 0, cz: 0 })];
    const restore = filterRecessRaycast(box, () => active);
    expect(down(0.05, 0.03).intersectObject(group, true)).toHaveLength(0);
    expect(down(0.8, 0.03).intersectObject(group, true)).toHaveLength(1);
    active = [];
    expect(down(0.05, 0.03).intersectObject(group, true)).toHaveLength(1);
    restore();
    expect(box.raycast).toBe(Mesh.prototype.raycast);
  });
});

describe('stand-in boxes: opening hits above the band floor (F2)', () => {
  // A worktop with a raised backsplash: the box is 1.05 m tall but the opening's support top is 0.9.
  const tall = (mode: 'band' | 'above') => {
    const box = new Mesh(new BoxGeometry(2, 1.05, 0.6), new MeshBasicMaterial({ visible: false }));
    box.position.y = 0.525;
    const group = new Group().add(box);
    group.updateMatrixWorld(true);
    filterRecessRaycast(box, () => [cutout({ cx: 0, cz: 0, yMin: 0.69, yMax: 0.901 })], mode);
    return group;
  };
  const down = (x: number, z: number) => new Raycaster(new Vector3(x, 5, z), new Vector3(0, -1, 0));

  it('band mode keeps the box top at 1.05 (outside the band); above mode drops it', () => {
    expect(down(0.05, 0.03).intersectObject(tall('band'), true)).toHaveLength(1);
    expect(down(0.05, 0.03).intersectObject(tall('above'), true)).toHaveLength(0);
  });

  it('above mode still keeps hits outside the rectangle and the side below the floor of the band', () => {
    const group = tall('above');
    expect(down(0.8, 0.03).intersectObject(group, true)).toHaveLength(1); // rim beside the opening
    const side = new Raycaster(new Vector3(-5, 0.3, 0.05), new Vector3(1, 0, 0)).intersectObject(group, true);
    expect(side.length).toBeGreaterThan(0); // below yMin: the cabinet body
  });

  it('the predicate: rectangle from the 09a2 math, height lower-bounded only in above mode', () => {
    const c = cutout({ cx: 0, cz: 0, hx: 0.3, hz: 0.2, yMin: 0.7, yMax: 0.9 });
    expect(recessOpeningHit(c, { x: 0, y: 1.5, z: 0 }, 'above')).toBe(true);
    expect(recessOpeningHit(c, { x: 0, y: 1.5, z: 0 }, 'band')).toBe(false);
    expect(recessOpeningHit(c, { x: 0, y: 0.69, z: 0 }, 'above')).toBe(false);
    expect(recessOpeningHit(c, { x: 0.3, y: 0.7, z: 0.2 }, 'above')).toBe(true); // inclusive corner
    expect(recessOpeningHit(c, { x: 0.31, y: 1, z: 0 }, 'above')).toBe(false);
  });
});

describe('lamp shadow refresh policy (F1)', () => {
  it('skips pose-only writes during a drag or a pick, keeps every discrete change', () => {
    const base = { first: false, countChanged: false, dragging: false, picking: false };
    expect(shouldRefreshLampShadows(base)).toBe(true); // an undone move outside any drag
    expect(shouldRefreshLampShadows({ ...base, dragging: true })).toBe(false);
    expect(shouldRefreshLampShadows({ ...base, picking: true })).toBe(false);
    expect(shouldRefreshLampShadows({ ...base, dragging: true, first: true })).toBe(true); // arm
    expect(shouldRefreshLampShadows({ ...base, picking: true, countChanged: true })).toBe(true); // delete, cancel, preview appears
  });
});

describe('install/dispose restore the object exactly (F5, F7) and batching is handled (F9)', () => {
  it('puts a pre-existing custom depth/distance material back and leaves no own raycast', () => {
    const mesh = hostMesh();
    const depth = new MeshDepthMaterial();
    const distance = new MeshDistanceMaterial();
    mesh.customDepthMaterial = depth;
    mesh.customDistanceMaterial = distance;
    const install = installRecessMasks(mesh, createRecessState());
    expect(mesh.customDepthMaterial).not.toBe(depth);
    expect(Object.prototype.hasOwnProperty.call(mesh, 'raycast')).toBe(true);
    install.dispose();
    expect(mesh.customDepthMaterial).toBe(depth);
    expect(mesh.customDistanceMaterial).toBe(distance);
    expect(Object.prototype.hasOwnProperty.call(mesh, 'raycast')).toBe(false);
  });

  it('keeps an own raycast the object arrived with', () => {
    const mesh = hostMesh();
    const own = () => undefined;
    mesh.raycast = own;
    installRecessMasks(mesh, createRecessState()).dispose();
    expect(mesh.raycast).toBe(own);
  });

  it('the world varying applies the batching matrix before the instance and model matrices', () => {
    const shader = fakeShader('standard');
    patchRecessShader(shader, createRecessState().uniforms);
    const body = shader.vertexShader.slice(shader.vertexShader.indexOf('vec4 recessLocal'));
    expect(body.indexOf('batchingMatrix * recessLocal')).toBeGreaterThan(0);
    expect(body.indexOf('batchingMatrix * recessLocal')).toBeLessThan(body.indexOf('instanceMatrix * recessLocal'));
    expect(body.indexOf('instanceMatrix * recessLocal')).toBeLessThan(body.indexOf('modelMatrix * recessLocal'));
  });
});
