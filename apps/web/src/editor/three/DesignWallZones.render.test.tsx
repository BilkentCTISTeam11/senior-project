// @vitest-environment jsdom
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SceneDocumentSchema, emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import type * as ReactModule from 'react';
import type * as EditorStoreModule from '../editor.store';
import type * as HoleSelectorsModule from '../ceilingHoleSelectors';
import { useEditorStore } from '../editor.store';
import { RoomShell } from './RoomShell';
import { BufferGeometry } from 'three';
import { DesignWallZones, treatedZoneDropsSkirting, wallFinishPieces } from './DesignWallZones';
import { DESIGN_WALL_LIFT, prismGeometry, wallQuadsGeometry } from './designWallGeometry';
import { designOf, effectiveRoom, wallsOf } from '@keyif/scene-engine';

// LV-8 ADR-1 stage 1b: RoomShell with a design layer (read-only render). Renderer-less, as roomShellSlide.test.tsx; effects' cleanups are collected.
const holes = vi.hoisted(() => ({ feed: new Map<string, unknown>() }));
const cleanups = vi.hoisted(() => [] as (() => void)[]);
vi.mock('react', async (original) => ({
  ...(await original<typeof ReactModule>()),
  useRef: (value: unknown) => ({ current: value }),
  useMemo: (compute: () => unknown) => compute(),
  useState: (value: unknown) => [typeof value === 'function' ? value() : value, vi.fn()],
  useEffect: (effect: () => void | (() => void)) => {
    const cleanup = effect();
    if (cleanup) cleanups.push(cleanup);
  },
  useLayoutEffect: vi.fn(),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));
vi.mock('../editor.store', async (original) => {
  const actual = await original<typeof EditorStoreModule>();
  return {
    ...actual,
    useEditorStore: Object.assign(
      (selector: (state: ReturnType<typeof actual.useEditorStore.getState>) => unknown) => selector(actual.useEditorStore.getState()),
      actual.useEditorStore,
    ),
  };
});
vi.mock('../ceilingHoleSelectors', async (original) => ({
  ...(await original<typeof HoleSelectorsModule>()),
  selectCeilingHoles: () => holes.feed,
}));
vi.mock('@react-three/fiber', () => ({ useThree: () => ({ camera: { position: {} }, gl: {} }), useFrame: vi.fn() }));
vi.mock('@react-three/drei', () => ({ Edges: () => null, Line: () => null, useGLTF: vi.fn() }));

const base = (w: number, d: number, over: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(w, d),
  ceilingHeight: 2.6,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  structures: [],
  structureOpenings: [],
  ...over,
});
const scene = emptyScene('r');

const findAll = (node: ReactNode, predicate: (e: ReactElement) => boolean, out: ReactElement[] = []) => {
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) return;
    if (predicate(child)) out.push(child);
    findAll((child.props as { children?: ReactNode }).children, predicate, out);
  });
  return out;
};
const render = (room: RoomDocument, sceneIn = scene) => RoomShell({ room, scene: sceneIn }) as ReactElement;
const layerScene = (list: unknown[]) => SceneDocumentSchema.parse({ ...emptyScene('r'), designZones: list });


/** The DesignWallZones nodes with the key of the wall group they sit in (the shell's per-wall fade group, `key={index}`). */
const wallNodes = (root: ReactElement) => {
  const out: { wall: string | null; node: ReactElement }[] = [];
  const walk = (node: ReactNode, parentKey: string | null) => {
    Children.forEach(node, (child) => {
      if (!isValidElement(child)) return;
      const key = child.type === 'group' && child.key !== null ? String(child.key) : parentKey;
      if (typeof child.type === 'function' && child.type.name === 'DesignWallZones') out.push({ wall: parentKey, node: child });
      walk((child.props as { children?: ReactNode }).children, key);
    });
  };
  walk(root, null);
  return out;
};
const wallRoom = (over: Partial<RoomDocument> = {}) => base(4, 3, { walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }], ...over });
const wz = (extra: Record<string, unknown>) => ({ id: 'a', kind: 'WALL_ZONE', wallId: 'w0', from: 1, to: 3, ...extra });
const quadArea = (g: ReturnType<typeof wallQuadsGeometry>) => {
  const p = g.getAttribute('position');
  const idx = g.getIndex()!;
  let a = 0;
  for (let i = 0; i < idx.count; i += 3) {
    const [i0, i1, i2] = [idx.getX(i), idx.getX(i + 1), idx.getX(i + 2)];
    const u = [p.getX(i1) - p.getX(i0), p.getY(i1) - p.getY(i0), p.getZ(i1) - p.getZ(i0)];
    const v = [p.getX(i2) - p.getX(i0), p.getY(i2) - p.getY(i0), p.getZ(i2) - p.getZ(i0)];
    a += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
  }
  return a;
};

beforeEach(() => {
  useEditorStore.setState({
    readOnly: false, room: wallRoom(), scene, products: {}, cameraMode: 'ORBIT', orbiting: false, dragging: false, wallPick: false,
    surfacePick: null, sheet: null, selectedId: null, selectedCapturedId: null, selectedShell: null, hoveredShell: null,
    draftOpeningId: null, activeOpeningId: null, openDoors: {},
  });
});
afterEach(() => { cleanups.length = 0; });

describe('LV-8f: RoomShell with wall design (rendered whatever the edit flag says)', () => {
  it('without a layer, or with only floor zones, no wall design is mounted (identical shell)', () => {
    expect(wallNodes(render(wallRoom()))).toHaveLength(0);
    const floor = { id: 'f', kind: 'FLOOR_ZONE', polygon: [[1, 1], [2, 1], [2, 2], [1, 2]], finish: { key: 'floor/tile-grey' } };
    expect(wallNodes(render(wallRoom(), layerScene([floor])))).toHaveLength(0);
  });

  it('every wall mounts it as a child of ITS OWN wall group, so it fades with that wall only', () => {
    const nodes = wallNodes(render(wallRoom(), layerScene([wz({ finish: { key: 'wall/paint-white', colorHex: '#aa3322' } }), wz({ id: 'b', wallId: 'w2', finish: { key: 'wall/paint-white', colorHex: '#112233' } })])));
    expect(nodes.map((n) => [n.wall, (n.node.props as { wallIndex: number }).wallIndex])).toEqual(expect.arrayContaining([['0', 0], ['2', 2]]));
    for (const n of nodes) expect(n.wall).toBe(String((n.node.props as { wallIndex: number }).wallIndex));
  });

  it('the finish pieces: a free colour wins, the material is the shell surface material (wall mode), merged per finish and depth', () => {
    const scn = layerScene([wz({ finish: { key: 'wall/paint-white', colorHex: '#aa3322' } }), wz({ id: 'b', from: 3.2, to: 3.8, finish: { key: 'wall/paint-white', colorHex: '#aa3322' } }), wz({ id: 'c', wallId: 'w1', finish: { key: 'wall/paint-white', colorHex: '#112233' } })]);
    const { design } = (() => { const r = effectiveRoom(wallRoom(), scn); return { design: designOf(r) }; })();
    const pieces = wallFinishPieces(design, 0, []);
    expect(pieces).toHaveLength(1); // same finish and depth on wall 0 = one mesh
    expect(pieces[0]!.zoneIds).toEqual(['a', 'b']);
    expect(pieces[0]!.depth).toBeCloseTo(DESIGN_WALL_LIFT, 9);
    const [node] = wallNodes(render(wallRoom(), scn)).filter((n) => n.wall === '0');
    const material = (node!.node.props as { material: (f: unknown) => ReactElement }).material({ key: 'wall/paint-white', colorHex: '#aa3322' });
    expect(material.props).toMatchObject({ colorHex: '#aa3322', wall: true });
  });

  it('a finish zone over a scanned door skips the door area (piece area = rect - opening)', () => {
    const door = { id: 'd', wallIndex: 0, type: 'DOOR', offset: 1.2, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' };
    const room = wallRoom({ openings: [door] as never });
    const { design } = { design: designOf(effectiveRoom(room, layerScene([wz({ finish: { key: 'wall/paint-white' } })]))) };
    const pieces = wallFinishPieces(design, 0, [{ u0: 1.2, u1: 2.1, y0: 0, y1: 2.1 }]);
    const wall = wallsOf(room.floorPolygon)[0]!;
    const g = wallQuadsGeometry(wall, pieces.flatMap((p) => p.rects), 0.003);
    expect(quadArea(g)).toBeCloseTo(2 * 2.6 - 0.9 * 2.1, 6);
  });

  it('the overlay quad lies 3 mm in front of the wall face, faces the room and takes the wall uv (metres)', () => {
    const wall = wallsOf(base(4, 3).floorPolygon)[0]!; // along z = 0, the room at z > 0
    const g = wallQuadsGeometry(wall, [{ u0: 1, u1: 3, y0: 0.5, y1: 2 }], DESIGN_WALL_LIFT);
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) expect(p.getZ(i)).toBeCloseTo(wall.inwardNormal[1] * DESIGN_WALL_LIFT, 9);
    expect(g.getAttribute('normal').getZ(0)).toBe(wall.inwardNormal[1]);
    expect(g.getAttribute('uv').getX(1)).toBe(3);
    // winding faces the room: the geometric normal agrees with the inward normal
    const idx = g.getIndex()!;
    const [a, b, c] = [idx.getX(0), idx.getX(1), idx.getX(2)];
    const u = [p.getX(b) - p.getX(a), p.getY(b) - p.getY(a), p.getZ(b) - p.getZ(a)];
    const v = [p.getX(c) - p.getX(a), p.getY(c) - p.getY(a), p.getZ(c) - p.getZ(a)];
    expect(u[0]! * v[1]! - u[1]! * v[0]! + (u[1]! * v[2]! - u[2]! * v[1]!) * 0 + (u[2]! * v[0]! - u[0]! * v[2]!) * wall.inwardNormal[1]).toBeGreaterThan(0);
  });

  it('a lining draws its finish face at protrusion + lift; a partial lining also draws the box returns, a full-height one is a structure only', () => {
    const partial = layerScene([wz({ top: 1.2, protrusion: 0.1, finish: { key: 'wall/paint-white', colorHex: '#abcdef' } })]);
    const d = designOf(effectiveRoom(wallRoom(), partial));
    expect(wallFinishPieces(d, 0, [])[0]!.depth).toBeCloseTo(0.1 + DESIGN_WALL_LIFT, 9);
    const props = (wallNodes(render(wallRoom(), partial)).find((n) => n.wall === '0')!.node.props) as { design: { obstacles: { kind: string }[] } };
    expect(props.design.obstacles).toMatchObject([{ kind: 'lining' }]);
    const full = designOf(effectiveRoom(wallRoom(), layerScene([wz({ protrusion: 0.1, finish: { key: 'wall/paint-white' } })])));
    expect(full.obstacles).toHaveLength(0);
    expect(effectiveRoom(wallRoom(), layerScene([wz({ protrusion: 0.1 })])).structures).toHaveLength(1);
  });

  it('a niche mounts its back (finish or the wall colour) and adds no face overlay; the extrusion gets the capped depth', () => {
    const scn = layerScene([wz({ bottom: 0.5, top: 2, niche: 0.12, finish: { key: 'wall/paint-white', colorHex: '#556677' } })]);
    const d = designOf(effectiveRoom(wallRoom(), scn));
    expect(wallFinishPieces(d, 0, [])).toEqual([]);
    const node = wallNodes(render(wallRoom(), scn)).find((n) => n.wall === '0')!.node;
    const backs = (node.props as { nicheBacks: { zoneId: string }[] }).nicheBacks;
    expect(backs).toEqual([expect.objectContaining({ zoneId: 'a' })]);
    expect(d.wallZones[0]).toMatchObject({ niche: 0.12, nicheDepth: 0.08 });
  });

  it('joinery: a box in the wall group, its heights read from the obstacle (base-floor y), unpriced colour, no pointer', () => {
    const box = { id: 'j', kind: 'JOINERY', wallId: 'w0', from: 1, to: 2.6, depth: 0.4, height: 0.55, baseY: 0.3, type: 'tv-unit', finish: { key: 'wall/paint-white', colorHex: '#334455' } };
    const scn = layerScene([box]);
    const d = designOf(effectiveRoom(wallRoom(), scn));
    const tree = DesignWallZones({ design: d, wallIndex: 0, wall: wallsOf(wallRoom().floorPolygon)[0]!, room: effectiveRoom(wallRoom(), scn) as never, bodyColor: '#ccc', nicheBacks: [], material: () => null }) as ReactElement;
    const meshes = findAll(tree, (e) => e.type === 'mesh');
    expect(meshes).toHaveLength(1);
    expect((meshes[0]!.props as { name: string }).name).toBe('design-joinery:j');
    expect((meshes[0]!.props as { raycast: () => unknown }).raycast()).toBeNull();
    const mat = findAll(meshes[0]!, (e) => e.type === 'meshStandardMaterial')[0]!;
    expect(mat.props).toMatchObject({ color: '#334455', transparent: true, userData: { base: 1 } });
    const geo = (meshes[0]!.props as { geometry: ReturnType<typeof prismGeometry> }).geometry;
    const ys = Array.from({ length: geo.getAttribute('position').count }, (_, i) => geo.getAttribute('position').getY(i));
    expect(Math.min(...ys)).toBeCloseTo(0.3, 5);
    expect(Math.max(...ys)).toBeCloseTo(0.85, 5);
  });

  it('a box on a designed rise stands on top of it (its y range comes from the obstacle, not the level-relative numbers)', () => {
    const rise = { id: 'rise', kind: 'FLOOR_ZONE', polygon: [[0, 0], [4, 0], [4, 1], [0, 1]], elevation: 0.15, finish: { key: 'floor/tile-grey' } };
    const box = { id: 'j', kind: 'JOINERY', wallId: 'w0', from: 1, to: 2.6, depth: 0.4, height: 0.55, baseY: 0.3, type: 'tv-unit' };
    const scn = layerScene([rise, box]);
    const d = designOf(effectiveRoom(wallRoom(), scn));
    const o = d.obstacles.find((x) => x.zoneId === 'j')!;
    expect(o.baseY).toBeCloseTo(0.45, 9);
    const tree = DesignWallZones({ design: d, wallIndex: 0, wall: wallsOf(wallRoom().floorPolygon)[0]!, room: effectiveRoom(wallRoom(), scn) as never, bodyColor: '#ccc', nicheBacks: [], material: () => null }) as ReactElement;
    const geo = (findAll(tree, (e) => e.type === 'mesh')[0]!.props as { geometry: ReturnType<typeof prismGeometry> }).geometry;
    const ys = Array.from({ length: geo.getAttribute('position').count }, (_, i) => geo.getAttribute('position').getY(i));
    expect(Math.min(...ys)).toBeCloseTo(0.45, 5);
  });

  it('a new wall: the structure the shell draws takes the design finish (not the room default wall); a lining\'s structure keeps the default (its finish is the overlay face)', () => {
    const nw = { id: 'n', kind: 'NEW_WALL', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0, finish: { key: 'wall/paint-white', colorHex: '#990000' } };
    const d = designOf(effectiveRoom(wallRoom(), layerScene([nw])));
    expect(d.structureFinishes).toEqual([{ structureId: 'dz:n', material: { key: 'wall/paint-white', colorHex: '#990000' } }]);
    const root = render(wallRoom(), layerScene([nw]));
    const mats = findAll(root, (e) => typeof e.type === 'function' && (e.type as { name?: string }).name === 'SurfaceMaterial' && (e.props as { colorHex?: string }).colorHex === '#990000');
    expect(mats.length).toBeGreaterThan(0);
  });
});

describe('prismGeometry', () => {
  it('four outward sides, a top and (optionally) a bottom; normals point away from the centre', () => {
    const g = prismGeometry([[1, 0], [2.6, 0], [2.6, 0.4], [1, 0.4]], 0.3, 0.85, true);
    expect(g.getAttribute('position').count).toBe(6 * 4);
    const n = g.getAttribute('normal');
    const p = g.getAttribute('position');
    for (let i = 0; i < 16; i++) {
      const cx = 1.8, cz = 0.2;
      expect((p.getX(i) - cx) * n.getX(i) + (p.getZ(i) - cz) * n.getZ(i)).toBeGreaterThan(0);
    }
    expect(prismGeometry([[1, 0], [2.6, 0], [2.6, 0.4], [1, 0.4]], 0.3, 0.85).getAttribute('position').count).toBe(5 * 4);
  });
});

describe('geometry disposal', () => {
  it('the pieces, lining returns and joinery boxes are disposed by their effect cleanups (a layer edit or unmount)', () => {
    const scn = layerScene([wz({ top: 1.2, protrusion: 0.1, finish: { key: 'wall/paint-white', colorHex: '#abcdef' } }), { id: 'j', kind: 'JOINERY', wallId: 'w0', from: 2.2, to: 3.4, depth: 0.4, height: 0.55, baseY: 0.3, type: 'custom' }]);
    const d = designOf(effectiveRoom(wallRoom(), scn));
    const spy = vi.spyOn(BufferGeometry.prototype, 'dispose');
    cleanups.length = 0;
    DesignWallZones({ design: d, wallIndex: 0, wall: wallsOf(wallRoom().floorPolygon)[0]!, room: effectiveRoom(wallRoom(), scn) as never, bodyColor: '#ccc', nicheBacks: [], material: () => null });
    expect(cleanups.length).toBe(3);
    cleanups.forEach((c) => c());
    // one finish piece + one lining return + one box
    expect(spy).toHaveBeenCalledTimes(3);
    spy.mockRestore();
  });
});

describe('CV3-10-2: treated zones', () => {
  it('a lining with a panel or recesses is drawn by WallTreatmentZone (no finish overlay, no plain return); a floor-to-ceiling one hides its structure box', () => {
    const half = wz({ top: 1.1, protrusion: 0.04, finish: { key: 'wall/paint-white' }, panel: { style: 'SLAT', led: 'TOP' } });
    const full = { ...wz({ protrusion: 0.15, recesses: [{ id: 'r', from: 2.6, to: 3.2, bottom: 1, top: 1.6, depth: 0.1, shelves: 2 }] }), id: 'b', from: 2.4, to: 3.6 };
    const scn = layerScene([{ ...half, to: 2.2 }, full]);
    const room = effectiveRoom(wallRoom(), scn);
    const d = designOf(room);
    expect(d.wallZones.map((z) => z.zoneId)).toEqual(['a', 'b']);
    expect(wallFinishPieces(d, 0, [])).toEqual([]);
    const tree = DesignWallZones({ design: d, wallIndex: 0, wall: wallsOf(wallRoom().floorPolygon)[0]!, room: room as never, bodyColor: '#ccc', nicheBacks: [], material: () => null, ceilingHeight: 2.6 }) as ReactElement;
    expect(findAll(tree, (e) => e.type === 'mesh')).toHaveLength(0);
    const treated = findAll(tree, (e) => typeof e.type === 'function' && (e.type as { name?: string }).name === 'WallTreatmentZone');
    expect(treated.map((e) => (e.props as { zone: { zoneId: string } }).zone.zoneId)).toEqual(['a', 'b']);
    // The full-height lining's structure box stays (picking, collision) but is hidden and kept out of the render.
    const root = render(wallRoom(), scn);
    const box = findAll(root, (e) => e.type === 'mesh' && (e.props as { userData?: { renderReason?: string } }).userData?.renderReason === 'pick-box' && (e.props as { visible?: boolean }).visible === false);
    expect(box).toHaveLength(1);
  });
  it('a floor-standing treated lining drops its skirting only where the skirting would cover a bottom LED or a low recess', () => {
    const lining = { protrusion: 0.15 };
    expect(treatedZoneDropsSkirting({ ...lining, panel: { led: 'BOTTOM' } }, 0.08)).toBe(true);
    expect(treatedZoneDropsSkirting({ ...lining, panel: { led: 'BOTH' } }, 0.08)).toBe(true);
    expect(treatedZoneDropsSkirting({ ...lining, panel: { led: 'TOP' } }, 0.08)).toBe(false);
    expect(treatedZoneDropsSkirting({ ...lining, recesses: [{ bottom: 0.05 }] }, 0.08)).toBe(true);
    expect(treatedZoneDropsSkirting({ ...lining, recesses: [{ bottom: 0.9 }] }, 0.08)).toBe(false);
    expect(treatedZoneDropsSkirting({ ...lining, bottom: 0.3, panel: { led: 'BOTTOM' } }, 0.08)).toBe(false);
    expect(treatedZoneDropsSkirting({ protrusion: 0.15 }, 0.08)).toBe(false);
  });
});
