/**
 * CV2-21d: the load-time panel split of a G3a curtain pair (owner decision B) on a synthetic pair built like the frozen GLBs: one mesh per material,
 * two overlapping panels per body or hem mesh, rings or carriers as small separate components.
 */
import { describe, expect, it } from 'vitest';
import { BoxGeometry, BufferAttribute, BufferGeometry, Group, Mesh, MeshStandardMaterial, PlaneGeometry, Quaternion, type Object3D } from 'three';
import { CURTAIN_OPEN_UNCOVER } from '@keyif/scene-engine';
import { applyCurtainPanels, MARK_TIE_METRES, openPanelBoxes, PANEL_OPEN_SHRINK, panelWidthFactor, splitCurtainPanels } from './curtainPanels';

const WIDTH = 1.4;
const OVERLAP = 0.03;
const HEIGHT = 2.3;

/** Two grid panels (x ranges [-w/2, overlap/2] and [-overlap/2, w/2]) merged into one indexed geometry. */
function panels(width = WIDTH, height = HEIGHT, cols = 20, y0 = 0): BufferGeometry {
  const parts = [[-width / 2, OVERLAP / 2], [-OVERLAP / 2, width / 2]].map(([a, b]) => {
    const g = new PlaneGeometry(b! - a!, height, cols, 4);
    g.translate((a! + b!) / 2, y0 + height / 2, 0);
    return g;
  });
  const position: number[] = [];
  const index: number[] = [];
  for (const g of parts) {
    const base = position.length / 3;
    position.push(...g.getAttribute('position').array);
    index.push(...Array.from(g.getIndex()!.array, (i) => i + base));
  }
  const merged = new BufferGeometry();
  merged.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  merged.setIndex(new BufferAttribute(new Uint16Array(index), 1));
  return merged;
}

/** Small boxes at the given (x, y) as separate components of one geometry (the Carrier / Ring mesh). */
function marks(at: [number, number][]): BufferGeometry {
  const position: number[] = [];
  const index: number[] = [];
  for (const [x, y] of at) {
    const box = new BoxGeometry(0.01, 0.01, 0.01);
    box.translate(x, y, 0);
    const base = position.length / 3;
    position.push(...box.getAttribute('position').array);
    index.push(...Array.from(box.getIndex()!.array, (i) => i + base));
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  g.setIndex(new BufferAttribute(new Uint16Array(index), 1));
  return g;
}

const mesh = (name: string, geometry: BufferGeometry) => {
  const m = new Mesh(geometry, new MeshStandardMaterial());
  m.name = name;
  return m;
};
const TOP = HEIGHT - 0.02;
/** A velvet pair: Velvet, VelvetHem and Carrier meshes, the carriers at `carriers` (x) along the top. */
function pair(carriers = [-0.6, -0.3, 0.3, 0.6]): Group {
  const scene = new Group();
  scene.add(mesh('Velvet', panels()), mesh('VelvetHem', panels(WIDTH, 0.09, 8)), mesh('Carrier', marks(carriers.map((x) => [x, TOP]))));
  return scene;
}
const triangles = (g: BufferGeometry) => g.getIndex()!.count / 3;

/** n grid components of the given x ranges merged into one indexed geometry. */
function grids(ranges: [number, number][], height = HEIGHT): BufferGeometry {
  const position: number[] = [];
  const index: number[] = [];
  for (const [a, b] of ranges) {
    const g = new PlaneGeometry(b - a, height, 8, 4);
    g.translate((a + b) / 2, height / 2, 0);
    const base = position.length / 3;
    const pos = g.getAttribute('position').array;
    for (let i = 0; i < pos.length; i++) position.push(pos[i]!);
    const idx = g.getIndex()!.array;
    for (let i = 0; i < idx.length; i++) index.push(idx[i]! + base);
  }
  const merged = new BufferGeometry();
  merged.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  merged.setIndex(new BufferAttribute(new Uint16Array(index), 1));
  return merged;
}

describe('splitCurtainPanels', () => {
  it('cuts body and hem into their two panels and every mesh keeps all its triangles on the SAME vertex attributes', () => {
    const scene = pair();
    const split = splitCurtainPanels(scene)!;
    expect(split).not.toBeNull();
    const meshes = scene.children as Mesh[];
    meshes.forEach((m, i) => {
      const [left, right] = split.parts[i]!.geometry;
      expect(triangles(left) + triangles(right)).toBe(triangles(m.geometry));
      expect(left.getAttribute('position')).toBe(m.geometry.getAttribute('position'));
      expect(right.getAttribute('position')).toBe(m.geometry.getAttribute('position'));
    });
    // The body halves are the two grids (20 x 4 x 2 triangles each).
    expect(triangles(split.parts[0]!.geometry[0])).toBe(160);
    expect(triangles(split.parts[0]!.geometry[1])).toBe(160);
    // The panel pivots are the outer edges.
    expect(split.pivots[0]).toBeCloseTo(-WIDTH / 2, 6);
    expect(split.pivots[1]).toBeCloseTo(WIDTH / 2, 6);
    expect(split.stats).toMatchObject({ meshes: 3, marks: 4 });
  });

  it('hands each mark to the panel whose vertices are nearest; in the centre strip, where the two are within 2 mm, the sign of x decides (x <= 0 is the left panel)', () => {
    // The left panel's inner edge vertices are at x = +0.015, the right panel's at -0.015.
    const owner = (marksAt: number[]) => {
      const scene = new Group();
      scene.add(mesh('Velvet', panels()), mesh('Carrier', marks(marksAt.map((x) => [x, HEIGHT]))));
      const split = splitCurtainPanels(scene)!;
      const side = (g: BufferGeometry) => [...new Set(Array.from(g.getIndex()!.array))].map((i) => g.getAttribute('position').getX(i));
      const [l, r] = split.parts[1]!.geometry;
      return { left: triangles(l) / 12, right: triangles(r) / 12, ties: split.stats.ties, l, r, side };
    };
    // On the left panel's own inner vertex (x = +0.015, right of the pair centre): the nearest wins, not the sign.
    expect(owner([0.015])).toMatchObject({ left: 1, right: 0, ties: 0 });
    expect(owner([-0.015])).toMatchObject({ left: 0, right: 1, ties: 0 });
    // Between the two inner vertices (both 15 mm away): a tie; x = 0 is the left panel, a hair to the right is the right panel.
    expect(owner([0])).toMatchObject({ left: 1, right: 0, ties: 1 });
    expect(owner([0.0005])).toMatchObject({ left: 0, right: 1, ties: 1 });
    expect(owner([-0.0005])).toMatchObject({ left: 1, right: 0, ties: 1 });
    // Away from the centre every mark is its own panel's, whole (a carrier's faces are one mark).
    const far = owner([-0.6, -0.3, 0.3, 0.6]);
    expect(far).toMatchObject({ left: 2, right: 2, ties: 0 });
    expect(MARK_TIE_METRES).toBe(0.002);
  });

  it('is cached per scene: the same object, and the scene is not modified', () => {
    const scene = pair();
    const before = scene.children.map((c) => (c as Mesh).geometry);
    const a = splitCurtainPanels(scene);
    expect(splitCurtainPanels(scene)).toBe(a);
    expect(scene.children.map((c) => (c as Mesh).geometry)).toEqual(before);
    expect(scene.children).toHaveLength(3);
  });

  it('rejects implausible splits (fallback C): a four-component body, unbalanced halves, all marks on one panel, a too-wide mark cluster', () => {
    const body = (g: BufferGeometry, extra: Mesh[] = []) => {
      const scene = new Group();
      scene.add(mesh('Velvet', g), ...extra);
      return scene;
    };
    // Four panels in one mesh: not a pair.
    expect(splitCurtainPanels(body(grids([[-0.7, -0.35], [-0.35, 0], [0, 0.35], [0.35, 0.7]])))).toBeNull();
    // Halves 6:1 wide: not a pair of panels.
    expect(splitCurtainPanels(body(grids([[-0.7, 0.5], [0.45, 0.7]])))).toBeNull();
    // A balanced pair is fine on its own ...
    const ok = body(grids([[-0.7, 0.015], [-0.015, 0.7]]), [mesh('Carrier', marks([[-0.4, TOP], [0.4, TOP]]))]);
    expect(splitCurtainPanels(ok)).not.toBeNull();
    // ... but all its marks on one panel is a wrong attribution.
    expect(splitCurtainPanels(body(grids([[-0.7, 0.015], [-0.015, 0.7]]), [mesh('Carrier', marks([[-0.6, TOP], [-0.4, TOP], [-0.2, TOP]]))]))).toBeNull();
    // A "mark" half a metre wide is not a ring or carrier.
    const bar = new BoxGeometry(0.5, 0.01, 0.01);
    bar.translate(-0.4, TOP, 0);
    const small = marks([[0.4, TOP]]);
    const positions = [...Array.from(bar.getAttribute('position').array), ...Array.from(small.getAttribute('position').array)];
    const barMarks = new BufferGeometry();
    barMarks.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
    barMarks.setIndex(new BufferAttribute(new Uint16Array([...Array.from(bar.getIndex()!.array), ...Array.from(small.getIndex()!.array, (i) => i + 24)]), 1));
    expect(splitCurtainPanels(body(grids([[-0.7, 0.015], [-0.015, 0.7]]), [mesh('Carrier', barMarks)]))).toBeNull();
  });

  it('a small two-component mesh (two carriers) is a mark mesh, never mistaken for a panel mesh', () => {
    const scene = new Group();
    scene.add(mesh('Velvet', panels()), mesh('Carrier', marks([[-0.5, TOP], [0.5, TOP]])));
    const split = splitCurtainPanels(scene)!;
    expect(split).not.toBeNull();
    // The carriers went one to each panel (marks), the body stayed a 160 / 160 pair.
    expect(split.stats.marks).toBe(2);
    expect(triangles(split.parts[1]!.geometry[0])).toBe(12);
    expect(triangles(split.parts[1]!.geometry[1])).toBe(12);
  });

  it('splits quantized geometry (normalized Int16 positions plus node scale and translation, as the mobile derivatives are) like the plain one', () => {
    const quantize = (geometry: BufferGeometry, m: Mesh, centre: [number, number, number]) => {
      const pos = geometry.getAttribute('position');
      let max = 0;
      for (let i = 0; i < pos.count; i++) max = Math.max(max, Math.abs(pos.getX(i) - centre[0]), Math.abs(pos.getY(i) - centre[1]), Math.abs(pos.getZ(i) - centre[2]));
      const q = new Int16Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        q[i * 3] = Math.round(((pos.getX(i) - centre[0]) / max) * 32767);
        q[i * 3 + 1] = Math.round(((pos.getY(i) - centre[1]) / max) * 32767);
        q[i * 3 + 2] = Math.round(((pos.getZ(i) - centre[2]) / max) * 32767);
      }
      const out = new BufferGeometry();
      out.setAttribute('position', new BufferAttribute(q, 3, true));
      out.setIndex(geometry.getIndex()!.clone());
      m.geometry = out;
      m.scale.set(max, max, max);
      m.position.set(...centre);
    };
    const plain = pair([-0.6, -0.3, 0.3, 0.6]);
    const quant = pair([-0.6, -0.3, 0.3, 0.6]);
    for (const m of quant.children as Mesh[]) quantize(m.geometry, m, [0, 1.15, 0]);
    const a = splitCurtainPanels(plain)!;
    const b = splitCurtainPanels(quant)!;
    expect(b).not.toBeNull();
    expect(b.pivots[0]).toBeCloseTo(a.pivots[0], 3);
    expect(b.pivots[1]).toBeCloseTo(a.pivots[1], 3);
    a.parts.forEach((part, i) => {
      expect(triangles(b.parts[i]!.geometry[0])).toBe(triangles(part.geometry[0]));
      expect(triangles(b.parts[i]!.geometry[1])).toBe(triangles(part.geometry[1]));
    });
    expect(b.stats.marks).toBe(a.stats.marks);
    // The instance opens the same way: the outer edges stay put.
    const root = quant.clone(true);
    const rig = applyCurtainPanels(root, quant);
    rig.set(1);
    expect(x(root, 0, 'min')).toBeCloseTo(-WIDTH / 2, 3);
    expect(x(root, 1, 'max')).toBeCloseTo(WIDTH / 2, 3);
  });

  it('does not split what is not exactly a pair: one component, no two-component mesh, a rotated or nested node, no index', () => {
    const one = new Group();
    one.add(mesh('Velvet', new PlaneGeometry(1, 1, 4, 4)));
    expect(splitCurtainPanels(one)).toBeNull();
    const onlyMarks = new Group();
    onlyMarks.add(mesh('Carrier', marks([[-0.3, 1], [0.3, 1], [0.6, 1]])));
    expect(splitCurtainPanels(onlyMarks)).toBeNull();
    const rotated = pair();
    (rotated.children[0] as Mesh).quaternion.copy(new Quaternion().setFromAxisAngle({ x: 0, y: 1, z: 0 } as never, 0.3));
    expect(splitCurtainPanels(rotated)).toBeNull();
    const nested = new Group();
    const inner = new Group();
    inner.add(mesh('Velvet', panels()));
    nested.add(inner);
    expect(splitCurtainPanels(nested)).toBeNull();
    const unindexed = new Group();
    unindexed.add(mesh('Velvet', panels().toNonIndexed()));
    expect(splitCurtainPanels(unindexed)).toBeNull();
    expect(splitCurtainPanels(new Group())).toBeNull();
  });
});

const x = (root: Object3D, panel: 0 | 1, which: 'min' | 'max'): number => {
  root.updateMatrixWorld(true);
  const group = root.getObjectByName(`panel${panel}`)!;
  let out = which === 'min' ? Infinity : -Infinity;
  group.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh || m.name.startsWith('Carrier')) return;
    const pos = m.geometry.getAttribute('position');
    for (const i of new Set(Array.from(m.geometry.getIndex()!.array))) {
      const wx = pos.getX(i) * m.matrixWorld.elements[0]! + m.matrixWorld.elements[12]!;
      out = which === 'min' ? Math.min(out, wx) : Math.max(out, wx);
    }
  });
  return out;
};

describe('applyCurtainPanels', () => {
  it('replaces each merged mesh by its two halves in groups panel0 / panel1 whose origin is the panel outer edge; geometry is shared, materials are the instance\'s', () => {
    const source = pair();
    const root = source.clone(true);
    const rig = applyCurtainPanels(root, source);
    expect(rig.kind).toBe('split');
    expect(root.children.map((c) => c.name)).toEqual(['panel0', 'panel1']);
    const [p0, p1] = rig.panels!;
    expect(p0.position.x).toBeCloseTo(-WIDTH / 2, 6);
    expect(p1.position.x).toBeCloseTo(WIDTH / 2, 6);
    expect(p0.children.map((c) => c.name)).toEqual(['Velvet-panel0', 'VelvetHem-panel0', 'Carrier-panel0']);
    // Closed, the pair is where it was: x from -w/2 to +w/2.
    expect(x(root, 0, 'min')).toBeCloseTo(-WIDTH / 2, 5);
    expect(x(root, 1, 'max')).toBeCloseTo(WIDTH / 2, 5);
    // Every half draws from the source's vertex buffers.
    const sourceBody = (source.children[0] as Mesh).geometry.getAttribute('position');
    expect(((p0.children[0] as Mesh).geometry).getAttribute('position')).toBe(sourceBody);
  });

  it('open scales each panel about its OUTER edge by 1 - open * 0.75 (outer edges fixed, inner edges move toward the stack sides)', () => {
    const source = pair();
    const root = source.clone(true);
    const rig = applyCurtainPanels(root, source);
    const inner0 = x(root, 0, 'max');
    const inner1 = x(root, 1, 'min');
    for (const open of [0, 0.5, 1]) {
      rig.set(open);
      const f = panelWidthFactor(open);
      expect(f).toBeCloseTo(1 - open * PANEL_OPEN_SHRINK, 12);
      expect(x(root, 0, 'min')).toBeCloseTo(-WIDTH / 2, 5);
      expect(x(root, 1, 'max')).toBeCloseTo(WIDTH / 2, 5);
      expect(x(root, 0, 'max')).toBeCloseTo(-WIDTH / 2 + (inner0 + WIDTH / 2) * f, 5);
      expect(x(root, 1, 'min')).toBeCloseTo(WIDTH / 2 - (WIDTH / 2 - inner1) * f, 5);
    }
    rig.set(1);
    expect(x(root, 0, 'max')).toBeLessThan(-WIDTH / 2 + 0.4);
    expect(x(root, 1, 'min')).toBeGreaterThan(WIDTH / 2 - 0.4);
    rig.set(0);
    expect(x(root, 0, 'max')).toBeCloseTo(inner0, 5);
    // Out of range is clamped.
    expect(panelWidthFactor(2)).toBeCloseTo(0.25, 12);
    expect(panelWidthFactor(-1)).toBe(1);
  });

  it('fallback C: a model that does not split squeezes whole along x about its centre', () => {
    const source = new Group();
    source.add(mesh('Velvet', new PlaneGeometry(1.4, 2, 4, 4)));
    const root = source.clone(true);
    const rig = applyCurtainPanels(root, source);
    expect(rig.kind).toBe('squeeze');
    expect(rig.panels).toBeNull();
    expect(root.children).toHaveLength(1);
    rig.set(1);
    expect(root.scale.x).toBeCloseTo(0.25, 12);
    rig.set(0);
    expect(root.scale.x).toBe(1);
  });

  it('two instances of one URL share the split geometry (no per-instance vertex or index copy)', () => {
    const source = pair();
    const a = applyCurtainPanels(source.clone(true), source);
    const b = applyCurtainPanels(source.clone(true), source);
    expect((a.panels![0].children[0] as Mesh).geometry).toBe((b.panels![0].children[0] as Mesh).geometry);
  });
});

describe('open constants and touch boxes', () => {
  it('the panel width factor and the daylight rule share one constant (the picture and the light agree)', () => {
    expect(PANEL_OPEN_SHRINK).toBe(CURTAIN_OPEN_UNCOVER);
    expect(panelWidthFactor(1)).toBeCloseTo(1 - CURTAIN_OPEN_UNCOVER, 12);
  });

  it('openPanelBoxes: none when closed; two boxes at the outer edges, each (1 - open * 0.75) of its half, when open', () => {
    expect(openPanelBoxes(1.4, 0)).toBeNull();
    const [a, b] = openPanelBoxes(1.4, 1)!;
    expect(a.width).toBeCloseTo(0.175, 12);
    expect(a.x - a.width / 2).toBeCloseTo(-0.7, 12);
    expect(b.x + b.width / 2).toBeCloseTo(0.7, 12);
    expect(openPanelBoxes(2.8, 0.5)![0].width).toBeCloseTo(1.4 * 0.625, 12);
  });
});
