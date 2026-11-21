/**
 * CV2-21d (owner decision B): the two panels of a G3a curtain pair, recovered at load time. The frozen GLBs (primary and mobile derivative) merge
 * everything by material (`Velvet`, `VelvetHem`, `Carrier`, ...), so a pair is three flat meshes. Each of body, hem and tape is exactly two connected
 * components (the two panels, overlapping 0 to 3 cm); every ring or carrier is a small separate component. `splitCurtainPanels` cuts the meshes into
 * those components once per loaded scene (cached, so per URL) as index arrays over the SAME vertex attributes; `applyCurtainPanels` gives an instance
 * two groups `panel0` / `panel1` whose origin is the panel's outer edge, so scaling a group along x gathers the fabric toward its stack side.
 * Anything that does not split exactly (a mesh that is one component, a rotated node, a nested node) is not split: the whole model squeezes instead
 * (fallback C). Pure three.js, no React; the cost is one union-find pass per mesh, linear in its triangles.
 */
import { BufferAttribute, BufferGeometry, Group, Mesh, type Object3D } from 'three';
import { CURTAIN_OPEN_UNCOVER } from '@keyif/scene-engine';

/** The uncovered share at `open` = 1 (spec 4.4, width factor `1 - open * 0.75`): the engine's daylight constant, so the picture and the light agree. */
export const PANEL_OPEN_SHRINK = CURTAIN_OPEN_UNCOVER;
/** A mark whose two panel distances differ by less than this is in the pair-centre strip: the sign of its x decides. */
export const MARK_TIE_METRES = 0.002;
/** Plausibility limits (a split that breaks them is not trusted: fallback C). */
export const MARK_MAX_METRES = 0.25;
export const MARK_MAX_PAIR_SHARE = 0.25;
export const PANEL_MIN_PAIR_SHARE = 0.25;
export const PANEL_MAX_RATIO = 3;

export const panelWidthFactor = (open: number): number => 1 - Math.min(1, Math.max(0, open)) * PANEL_OPEN_SHRINK;

interface SplitPart {
  /** The panel geometries (shared vertex attributes, own index) by panel 0 / 1. */
  geometry: [BufferGeometry, BufferGeometry];
}

export interface PanelSplit {
  /** One entry per mesh of the scene in traversal order; null for a mesh that is not part of the split (never happens: all or nothing). */
  parts: readonly SplitPart[];
  /** x of the outer edge of each panel in model space (panel 0 its left edge, panel 1 its right edge). */
  pivots: readonly [number, number];
  /** Measured once: how long the split took (ms) and how many triangles it cut. */
  stats: { ms: number; triangles: number; meshes: number; marks: number; ties: number };
}

const cache = new WeakMap<Object3D, PanelSplit | null>();

function meshesOf(root: Object3D): Mesh[] {
  const out: Mesh[] = [];
  root.traverse((o) => {
    if ((o as Mesh).isMesh) out.push(o as Mesh);
  });
  return out;
}

interface Component {
  triangles: number[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  cx: number;
  cy: number;
  /** x, y of its vertices in model space (panel meshes only). */
  xy: number[];
}

/** Faces of one ring or carrier are separate components (their vertices are not shared): components whose boxes touch (within 1 mm) are one mark. */
const MARK_JOIN_METRES = 0.001;
function clusterMarks(parts: Component[]): Component[] {
  const parent = parts.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  for (let i = 0; i < parts.length; i++)
    for (let j = i + 1; j < parts.length; j++) {
      const a = parts[i]!, b = parts[j]!;
      if (a.minX - MARK_JOIN_METRES <= b.maxX && b.minX - MARK_JOIN_METRES <= a.maxX && a.minY - MARK_JOIN_METRES <= b.maxY && b.minY - MARK_JOIN_METRES <= a.maxY)
        parent[find(j)] = find(i);
    }
  const clusters = new Map<number, Component>();
  parts.forEach((c, i) => {
    const root = find(i);
    const k = clusters.get(root);
    if (!k) clusters.set(root, { ...c, triangles: [...c.triangles], xy: [] });
    else {
      for (let t = 0; t < c.triangles.length; t++) k.triangles.push(c.triangles[t]!);
      k.minX = Math.min(k.minX, c.minX);
      k.maxX = Math.max(k.maxX, c.maxX);
      k.minY = Math.min(k.minY, c.minY);
      k.maxY = Math.max(k.maxY, c.maxY);
    }
  });
  for (const k of clusters.values()) {
    k.cx = (k.minX + k.maxX) / 2;
    k.cy = (k.minY + k.maxY) / 2;
  }
  return [...clusters.values()];
}

/** The mesh's triangles grouped by connected component, with model-space x extents and centre; null when the mesh cannot be read. */
function componentsOf(mesh: Mesh): Component[] | null {
  const g = mesh.geometry;
  const index = g.getIndex();
  const pos = g.getAttribute('position');
  if (!index || !pos) return null;
  // Model space = the mesh's own transform (translation and scale only; checked by the caller): x' = a * x + tx, y' = d * y + ty.
  const e = mesh.matrixWorld.elements;
  const ax = e[0]!, tx = e[12]!, ay = e[5]!, ty = e[13]!;
  const n = pos.count;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]!]!;
      x = parent[x]!;
    }
    return x;
  };
  const idx = index.array;
  for (let t = 0; t < idx.length; t += 3) {
    const ra = find(idx[t]!);
    parent[find(idx[t + 1]!)] = ra;
    parent[find(idx[t + 2]!)] = ra;
  }
  const byRoot = new Map<number, Component>();
  const component = (root: number): Component => {
    let c = byRoot.get(root);
    if (!c) byRoot.set(root, (c = { triangles: [], minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, cx: 0, cy: 0, xy: [] }));
    return c;
  };
  const seen = new Uint8Array(n);
  const sums = new Map<number, { x: number; y: number; n: number }>();
  for (let t = 0; t < idx.length; t += 3) component(find(idx[t]!)).triangles.push(t);
  for (let t = 0; t < idx.length; t++) {
    const v = idx[t]!;
    if (seen[v]) continue;
    seen[v] = 1;
    const c = component(find(v));
    const x = pos.getX(v) * ax + tx;
    const y = pos.getY(v) * ay + ty;
    c.minX = Math.min(c.minX, x);
    c.maxX = Math.max(c.maxX, x);
    c.minY = Math.min(c.minY, y);
    c.maxY = Math.max(c.maxY, y);
    c.xy.push(x, y);
    const s = sums.get(find(v)) ?? { x: 0, y: 0, n: 0 };
    s.x += x;
    s.y += y;
    s.n++;
    sums.set(find(v), s);
  }
  for (const [root, c] of byRoot) {
    const s = sums.get(root)!;
    c.cx = s.x / s.n;
    c.cy = s.y / s.n;
  }
  return [...byRoot.values()];
}

const identity = (m: Mesh): boolean => {
  const q = m.quaternion;
  return Math.abs(q.x) < 1e-6 && Math.abs(q.y) < 1e-6 && Math.abs(q.z) < 1e-6 && Math.abs(q.w - 1) < 1e-6;
};

/**
 * Splits `scene` (a loaded G3a curtain, cached per scene object) into its two panels, or returns null when it does not split exactly (the caller
 * then squeezes the whole model, fallback C). The scene is never modified.
 */
export function splitCurtainPanels(scene: Object3D): PanelSplit | null {
  if (cache.has(scene)) return cache.get(scene)!;
  const started = performance.now();
  scene.updateMatrixWorld(true);
  const meshes = meshesOf(scene);
  const result = (() => {
    // All or nothing: every mesh is a direct child of the scene root, unrotated, indexed.
    if (meshes.length === 0 || scene.children.length !== meshes.length) return null;
    if (!meshes.every((m) => m.parent === scene && identity(m) && m.geometry.getIndex() && m.geometry.getAttribute('position'))) return null;
    const comps = meshes.map((m) => componentsOf(m));
    if (comps.some((c) => c === null)) return null;
    const all = comps as Component[][];
    // The pair's width: the widest mesh. A two-component mesh is a PANEL mesh only when both components are about half the pair; a small two-component
    // mesh (two rings) is a mark mesh. One component cannot be split.
    const extent = (c: Component[]) => Math.max(...c.map((k) => k.maxX)) - Math.min(...c.map((k) => k.minX));
    const pairWidth = Math.max(...all.map(extent));
    const panelMeshes = all.map((c) => c.length === 2 && c.every((k) => k.maxX - k.minX >= PANEL_MIN_PAIR_SHARE * pairWidth));
    const markMeshes = all.map((c, i) => !panelMeshes[i] && c.length >= 2);
    if (all.some((_c, i) => !panelMeshes[i] && !markMeshes[i])) return null;
    if (!panelMeshes.some(Boolean)) return null;
    // The two halves of a panel mesh are about the same size (within 3:1 in triangles and in x extent); otherwise this is not a pair.
    const balanced = (a: number, b: number) => Math.max(a, b) <= PANEL_MAX_RATIO * Math.max(Math.min(a, b), 1e-9);
    for (let i = 0; i < all.length; i++) {
      if (!panelMeshes[i]) continue;
      const [a, b] = all[i]!;
      if (!balanced(a!.triangles.length, b!.triangles.length) || !balanced(a!.maxX - a!.minX, b!.maxX - b!.minX)) return null;
    }
    // Left panel = smaller min x, per mesh; the reference panel vertices for the marks are the largest panel mesh's.
    const ordered = all.map((c, i) => (panelMeshes[i] ? ([...c].sort((a, b) => a.minX - b.minX) as Component[]) : c));
    const reference = ordered.reduce<Component[] | null>((best, c, i) => {
      if (!panelMeshes[i]) return best;
      const size = c[0]!.triangles.length + c[1]!.triangles.length;
      return best === null || size > best[0]!.triangles.length + best[1]!.triangles.length ? c : best;
    }, null)!;
    const nearest = (c: Component, panel: Component): number => {
      let best = Infinity;
      for (let k = 0; k < panel.xy.length; k += 2) best = Math.min(best, Math.hypot(panel.xy[k]! - c.cx, panel.xy[k + 1]! - c.cy));
      return best;
    };
    let marks = 0;
    let ties = 0;
    const perPanel = [0, 0];
    // Triangles of each mesh by panel. Panel meshes keep their own two components; mark meshes are sorted mark by mark.
    const halves: [number[], number[]][] = meshes.map(() => [[], []]);
    const maxMark = Math.min(MARK_MAX_METRES, MARK_MAX_PAIR_SHARE * pairWidth);
    for (let i = 0; i < meshes.length; i++) {
      if (panelMeshes[i]) {
        halves[i] = [ordered[i]![0]!.triangles, ordered[i]![1]!.triangles];
        continue;
      }
      for (const c of clusterMarks(ordered[i]!)) {
        // A mark is small: a cluster wider than 25 cm or a quarter of the pair is a mistake in the data, not a ring or carrier.
        if (c.maxX - c.minX > maxMark) return null;
        marks++;
        const d0 = nearest(c, reference[0]!);
        const d1 = nearest(c, reference[1]!);
        let panel: 0 | 1 = d0 <= d1 ? 0 : 1;
        if (Math.abs(d0 - d1) < MARK_TIE_METRES) {
          ties++;
          panel = c.cx <= 0 ? 0 : 1;
        }
        perPanel[panel]!++;
        for (let t = 0; t < c.triangles.length; t++) halves[i]![panel].push(c.triangles[t]!);
      }
    }
    // A pair has marks on both panels: all of them on one is a wrong attribution.
    if (marks >= 2 && (perPanel[0] === 0 || perPanel[1] === 0)) return null;
    let triangles = 0;
    const parts: SplitPart[] = meshes.map((mesh, i) => {
      const source = mesh.geometry.getIndex()!;
      triangles += source.count / 3;
      const geometry = halves[i]!.map((tris) => {
        const out = new (source.array.constructor as { new (n: number): Uint16Array | Uint32Array })(tris.length * 3);
        for (let k = 0; k < tris.length; k++) {
          const t = tris[k]!;
          out[k * 3] = source.array[t]!;
          out[k * 3 + 1] = source.array[t + 1]!;
          out[k * 3 + 2] = source.array[t + 2]!;
        }
        const g = new BufferGeometry();
        for (const name of Object.keys(mesh.geometry.attributes)) g.setAttribute(name, mesh.geometry.getAttribute(name));
        g.setIndex(new BufferAttribute(out, 1));
        return g;
      }) as [BufferGeometry, BufferGeometry];
      return { geometry };
    });
    const xs = (panel: 0 | 1, pick: (c: Component) => number, fold: (a: number, b: number) => number, init: number) =>
      ordered.reduce((acc, c, i) => (panelMeshes[i] ? fold(acc, pick(c[panel]!)) : acc), init);
    return {
      parts,
      pivots: [xs(0, (c) => c.minX, Math.min, Infinity), xs(1, (c) => c.maxX, Math.max, -Infinity)] as const,
      stats: { ms: 0, triangles, meshes: meshes.length, marks, ties },
    } satisfies PanelSplit;
  })();
  if (result) result.stats.ms = performance.now() - started;
  cache.set(scene, result);
  return result;
}

/** What `applyCurtainPanels` hands the animation: `set(open)` writes the panel (or whole-model) scale straight to three.js nodes. */
export interface PanelRig {
  /** 'split': two panel groups; 'squeeze': fallback C, the whole model. */
  kind: 'split' | 'squeeze';
  set: (open: number) => void;
  panels: readonly [Group, Group] | null;
}

/**
 * Prepares one instance's clone `root` (cloned from `source`, same traversal order) for opening: with a split, each merged mesh is replaced by its
 * two panel meshes inside groups `panel0` and `panel1` (origin on the panel's outer edge, the instance's own materials, the source geometry shared);
 * without one, the whole model squeezes along x. Call before the materials are cloned per instance.
 */
export function applyCurtainPanels(root: Object3D, source: Object3D): PanelRig {
  const split = splitCurtainPanels(source);
  if (!split) return { kind: 'squeeze', panels: null, set: (open) => void (root.scale.x = panelWidthFactor(open)) };
  const meshes = meshesOf(root);
  const groups = [new Group(), new Group()] as const;
  groups.forEach((g, p) => {
    g.name = `panel${p}`;
    g.position.x = split.pivots[p]!;
    root.add(g);
  });
  meshes.forEach((mesh, i) => {
    const part = split.parts[i];
    if (!part) return;
    mesh.removeFromParent();
    for (const p of [0, 1] as const) {
      const half = new Mesh(part.geometry[p], mesh.material);
      half.name = `${mesh.name}-panel${p}`;
      half.position.copy(mesh.position);
      half.position.x -= split.pivots[p]!;
      half.scale.copy(mesh.scale);
      half.castShadow = mesh.castShadow;
      half.receiveShadow = mesh.receiveShadow;
      half.userData = { ...mesh.userData };
      groups[p].add(half);
    }
  });
  return { kind: 'split', panels: groups, set: (open) => groups.forEach((g) => void (g.scale.x = panelWidthFactor(open))) };
}

/**
 * CV2-21d: the touch hit boxes of a curtain whose layer is open: one per panel, each `1 - open * 0.75` of its half of the pair, at its outer edge
 * (x is the box centre, in the item's frame). Null when closed (the single box of the whole pair stays).
 */
export function openPanelBoxes(pairWidth: number, open: number): [{ x: number; width: number }, { x: number; width: number }] | null {
  if (!(open > 0)) return null;
  const width = (pairWidth / 2) * panelWidthFactor(open);
  return [
    { x: -pairWidth / 2 + width / 2, width },
    { x: pairWidth / 2 - width / 2, width },
  ];
}
