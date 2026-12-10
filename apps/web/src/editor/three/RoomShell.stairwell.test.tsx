// @vitest-environment jsdom
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BufferGeometry } from 'three';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { EMPTY_ROOM_STAIR_VIEW, roomStairView, type RoomStairView } from '@keyif/scene-engine';
import type * as ReactModule from 'react';
import type * as EditorStoreModule from '../editor.store';
import type * as HoleSelectorsModule from '../ceilingHoleSelectors';
import { useEditorStore } from '../editor.store';
import { testHome } from '../homeStairsTestKit';
import { RoomShell } from './RoomShell';

// P3-6i: RoomShell with and without stairwell rings. Renderer-less, as roomShellSlide.test.tsx; effects' cleanups are collected.
const holes = vi.hoisted(() => ({ feed: new Map<string, unknown>() }));
const cleanups = vi.hoisted(() => [] as (() => void)[]);
// StrictMode (development) runs every memo twice.
const strict = vi.hoisted(() => ({ on: false }));
vi.mock('react', async (original) => ({
  ...(await original<typeof ReactModule>()),
  useRef: (value: unknown) => ({ current: value }),
  useMemo: (compute: () => unknown) => {
    if (strict.on) compute();
    return compute();
  },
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
const lower = (over: Partial<RoomDocument> = {}) => base(4, 3, over); // space a, level 0
const upper = (over: Partial<RoomDocument> = {}) => base(3, 3, over); // space b, level 1
const scene = emptyScene('r');
const viewOf = (spaceId: string): RoomStairView => roomStairView(testHome(), spaceId);

const findAll = (node: ReactNode, predicate: (e: ReactElement) => boolean, out: ReactElement[] = []) => {
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) return;
    if (predicate(child)) out.push(child);
    findAll((child.props as { children?: ReactNode }).children, predicate, out);
  });
  return out;
};
/** Triangle area projected on XZ (positive whichever way the triangles wind). */
const areaXZ = (g: BufferGeometry): number => {
  const p = g.getAttribute('position');
  const idx = g.getIndex()!;
  let a = 0;
  for (let i = 0; i < idx.count; i += 3) {
    const [i0, i1, i2] = [idx.getX(i), idx.getX(i + 1), idx.getX(i + 2)];
    a += Math.abs((p.getX(i1) - p.getX(i0)) * (p.getZ(i2) - p.getZ(i0)) - (p.getZ(i1) - p.getZ(i0)) * (p.getX(i2) - p.getX(i0))) / 2;
  }
  return a;
};
const geometryOf = (e: ReactElement) => (e.props as { geometry: BufferGeometry }).geometry;
const meshNamed = (root: ReactElement, name: string) => findAll(root, (e) => e.type === 'mesh' && (e.props as { name?: string }).name === name);
const floorMesh = (root: ReactElement) => findAll(root, (e) => e.type === 'mesh')[0]!; // the first mesh of the shell is the floor
const casters = (root: ReactElement) => findAll(root, (e) => typeof e.type === 'function' && e.type.name === 'ShadowCaster');
const render = (room: RoomDocument, stairView?: RoomStairView) => RoomShell({ room, scene, ...(stairView ? { stairView } : {}) }) as ReactElement;

// The stair's opening is [1.45, 4.25] x [1, 2]: 1.55 m2 of it lies inside the 3 x 3 upper room, 2.55 m2 inside the 4 x 3 lower room.
const UPPER_RING_IN_ROOM = 1.55;
const LOWER_RING_IN_ROOM = 2.55;

beforeEach(() => {
  holes.feed = new Map();
  useEditorStore.setState({
    readOnly: false, room: lower(), scene, products: {}, cameraMode: 'ORBIT', orbiting: false, dragging: false, wallPick: false,
    surfacePick: null, sheet: null, selectedId: null, selectedCapturedId: null, selectedShell: null, hoveredShell: null,
    draftOpeningId: null, activeOpeningId: null, openDoors: {},
  });
});
afterEach(() => {
  cleanups.length = 0;
  strict.on = false;
});

describe('RoomShell without stairwell rings', () => {
  it('draws the shell exactly as before: no hole sides, whole floor and ceiling, one geometry for floor and ceiling', () => {
    for (const view of [undefined, EMPTY_ROOM_STAIR_VIEW]) {
      const root = render(lower(), view);
      expect(meshNamed(root, 'shell-floor-hole-sides')).toHaveLength(0);
      expect(meshNamed(root, 'shell-ceiling-hole-sides')).toHaveLength(0);
      expect(areaXZ(geometryOf(floorMesh(root)))).toBeCloseTo(12, 5);
      expect(areaXZ(geometryOf(meshNamed(root, 'shell-ceiling')[0]!))).toBeCloseTo(12, 5);
      // The cut floor IS the uncut floor: the floor and the ceiling share one geometry.
      expect(geometryOf(meshNamed(root, 'shell-ceiling')[0]!)).toBe(geometryOf(floorMesh(root)));
    }
  });
});

describe('RoomShell of the upper room (floor rings)', () => {
  const v = viewOf('b');
  it('cuts the floor, adds the hole sides, keeps the room\'s own ceiling whole', () => {
    expect(v.floorRings).toHaveLength(1);
    const root = render(upper(), v);
    expect(areaXZ(geometryOf(floorMesh(root)))).toBeCloseTo(9 - UPPER_RING_IN_ROOM, 3);
    expect(meshNamed(root, 'shell-floor-hole-sides')).toHaveLength(1);
    expect(areaXZ(geometryOf(meshNamed(root, 'shell-ceiling')[0]!))).toBeCloseTo(9, 5);
    expect(meshNamed(root, 'shell-ceiling-hole-sides')).toHaveLength(0);
  });

  it('S1-03a: the shell mounts no shadow stand-ins (the display key is shadowed by products only)', () => {
    expect(casters(render(upper(), v))).toEqual([]);
  });

  it('cuts the raised floor parts under the opening too (the live raised areas are used)', () => {
    const raised = upper({ raisedAreas: [{ id: 'r', x: 0, z: 0, width: 3, depth: 3, elevation: 0.15 }] });
    const plain = render(upper({ raisedAreas: raised.raisedAreas }));
    const cut = render(raised, v);
    const total = (root: ReactElement) => findAll(root, (e) => e.type === 'mesh').reduce((sum, m) => sum + areaXZ(geometryOf(m)), 0);
    expect(total(cut)).toBeLessThan(total(plain));
  });

  it('disposes the cut geometries on unmount', () => {
    const root = render(upper(), v);
    const cutFloor = geometryOf(floorMesh(root));
    const sides = geometryOf(meshNamed(root, 'shell-floor-hole-sides')[0]!);
    const spies = [vi.spyOn(cutFloor, 'dispose'), vi.spyOn(sides, 'dispose')];
    cleanups.forEach((c) => c());
    for (const s of spies) expect(s).toHaveBeenCalled();
  });
});

describe('RoomShell of the lower room (ceiling rings)', () => {
  const v = viewOf('a');
  it('cuts the ceiling, adds its hole sides and leaves the floor whole', () => {
    expect(v.ceilingRings).toHaveLength(1);
    const root = render(lower(), v);
    expect(areaXZ(geometryOf(meshNamed(root, 'shell-ceiling')[0]!))).toBeCloseTo(12 - LOWER_RING_IN_ROOM, 3);
    expect(meshNamed(root, 'shell-ceiling-hole-sides')).toHaveLength(1);
    expect(areaXZ(geometryOf(floorMesh(root)))).toBeCloseTo(12, 5);
    expect(meshNamed(root, 'shell-floor-hole-sides')).toHaveLength(0);
    // The ceiling mesh sits at the room height, so its geometry is in local coordinates (y 0).
    const ceiling = geometryOf(meshNamed(root, 'shell-ceiling')[0]!);
    expect(ceiling.getAttribute('position').getY(0)).toBeCloseTo(0, 5);
  });

  it('keeps the cut ceiling at the room height when StrictMode runs the memos twice', () => {
    strict.on = true;
    const ceiling = geometryOf(meshNamed(render(lower(), v), 'shell-ceiling')[0]!);
    expect(ceiling.getAttribute('position').getY(0)).toBeCloseTo(0, 5);
  });

  it('stays uncut when a dropped ceiling area is over the opening (all or nothing)', () => {
    const root = render(lower({ ceilingAreas: [{ id: 'd', x: 2, z: 0.5, width: 1.5, depth: 2, elevation: 0.2 }] }), v);
    expect(meshNamed(root, 'shell-ceiling-hole-sides')).toHaveLength(0);
    expect(areaXZ(geometryOf(meshNamed(root, 'shell-ceiling')[0]!))).toBeCloseTo(12, 5);
  });

  it('stays uncut when the room has recess holes', () => {
    holes.feed = new Map([['flat', { planeY: 2.6, outline: rectangularRoomPolygon(4, 3), innerHoles: [], holes: [{ polygon: [[0.3, 0.3], [0.5, 0.3], [0.5, 0.5], [0.3, 0.5]] }] }]]);
    const root = render(lower(), v);
    expect(meshNamed(root, 'shell-ceiling-hole-sides')).toHaveLength(0);
    // The ceiling is the recess plane (holes only), not the stairwell cut.
    expect(areaXZ(geometryOf(meshNamed(root, 'shell-ceiling')[0]!))).toBeCloseTo(12 - 0.04, 3);
  });

  it('warns (dev only) when recess holes leave the ceiling uncut over a stair, and stays quiet otherwise', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      render(lower(), v);
      expect(warn).not.toHaveBeenCalled();
      holes.feed = new Map([['flat', { planeY: 2.6, outline: rectangularRoomPolygon(4, 3), innerHoles: [], holes: [{ polygon: [[0.3, 0.3], [0.5, 0.3], [0.5, 0.5], [0.3, 0.5]] }] }]]);
      render(lower(), v);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain('[stairwell]');
    } finally {
      warn.mockRestore();
    }
  });

  it('disposes the cut ceiling geometries on unmount', () => {
    const root = render(lower(), v);
    const spies = [geometryOf(meshNamed(root, 'shell-ceiling')[0]!), geometryOf(meshNamed(root, 'shell-ceiling-hole-sides')[0]!)].map((g) => vi.spyOn(g, 'dispose'));
    cleanups.forEach((c) => c());
    for (const s of spies) expect(s).toHaveBeenCalled();
  });
});
