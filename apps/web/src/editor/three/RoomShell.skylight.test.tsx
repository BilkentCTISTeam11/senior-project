// @vitest-environment jsdom
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BufferGeometry } from 'three';
import { SceneDocumentSchema, emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { ceilingHolePlanes, effectiveRoom, extrudeRoom, roomStairView } from '@keyif/scene-engine';
import type * as ReactModule from 'react';
import type * as EditorStoreModule from '../editor.store';
import type * as HoleSelectorsModule from '../ceilingHoleSelectors';
import { useEditorStore } from '../editor.store';
import { useSkylightStatus } from './skylight/skylightStatus';
import { testHome } from '../homeStairsTestKit';
import { RoomShell } from './RoomShell';
import { localCeilingGeometry } from './meshData';

// LV-8g-2: RoomShell with a skylight. Renderer-less, as RoomShell.stairwell.test.tsx; effects' cleanups are collected.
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

const base = (w: number, d: number): RoomDocument => ({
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
});
const sky = (id: string, over: object = {}) => ({ id, kind: 'CEILING_OPENING', x: 2, z: 1.5, width: 1, depth: 1, wellDepth: 0.3, host: 'ROOF', ...over });
const sceneWith = (list: unknown[]) => SceneDocumentSchema.parse({ ...emptyScene('r'), designZones: list });

const findAll = (node: ReactNode, predicate: (e: ReactElement) => boolean, out: ReactElement[] = []) => {
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) return;
    if (predicate(child)) out.push(child);
    findAll((child.props as { children?: ReactNode }).children, predicate, out);
  });
  return out;
};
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
const named = (root: ReactElement, fn: string) => findAll(root, (e) => typeof e.type === 'function' && e.type.name === fn);
const casters = (root: ReactElement) => named(root, 'ShadowCaster');
const yRange = (g: BufferGeometry): [number, number] => {
  const p = g.getAttribute('position');
  const ys = Array.from({ length: p.count }, (_, i) => p.getY(i));
  return [Math.min(...ys), Math.max(...ys)];
};
const feedOf = (room: RoomDocument, scene: ReturnType<typeof sceneWith>) => new Map(ceilingHolePlanes(effectiveRoom(room, scene), scene, new Map()));
const render = (room: RoomDocument, scene = emptyScene('r'), stairView?: ReturnType<typeof roomStairView>) => RoomShell({ room, scene, ...(stairView ? { stairView } : {}) }) as ReactElement;

beforeEach(() => {
  holes.feed = new Map();
  useEditorStore.setState({
    readOnly: false, room: base(4, 3), scene: emptyScene('r'), products: {}, cameraMode: 'ORBIT', orbiting: false, dragging: false, wallPick: false,
    surfacePick: null, sheet: null, selectedId: null, selectedCapturedId: null, selectedShell: null, hoveredShell: null,
    draftOpeningId: null, activeOpeningId: null, openDoors: {}, ceilingExposure: null,
  });
});
afterEach(() => { cleanups.length = 0; });

describe('RoomShell without a skylight', () => {
  it('is repeatable under StrictMode without moving the shared engine ceiling', () => {
    const room = base(4, 3);
    const { ceiling } = extrudeRoom(room);
    const original = ceiling.positions.slice();
    for (let i = 0; i < 2; i++) {
      const local = localCeilingGeometry(ceiling, room.ceilingHeight);
      expect(local.attributes.position!.getY(0)).toBeCloseTo(0, 5);
      expect(local.attributes.position!.array).not.toBe(ceiling.positions);
      expect(ceiling.positions).toEqual(original);
      local.dispose();
    }
  });

  it('keeps the floor facing up and the underside facing into the room at one ceiling height', () => {
    const root = render(base(4, 3));
    const ceiling = meshNamed(root, 'shell-ceiling')[0]!;
    const floor = findAll(root, (e) => e.type === 'mesh' && !!geometryOf(e))[0]!;
    expect(geometryOf(floor)).not.toBe(geometryOf(ceiling));
    expect((ceiling.props as { position: number[] }).position[1]).toBe(2.6);
    for (const [mesh, sign] of [[ceiling, -1], [floor, 1]] as const) {
      const g = geometryOf(mesh);
      const normal = g.getAttribute('normal');
      const p = g.getAttribute('position');
      for (let i = 0; i < p.count; i++) {
        expect(normal.getY(i)).toBe(sign);
        expect(p.getY(i)).toBeCloseTo(0, 5);
      }
      const idx = g.getIndex()!;
      for (let j = 0; j < idx.count; j += 3) {
        const a = idx.getX(j), b = idx.getX(j + 1), c = idx.getX(j + 2);
        const ny = (p.getZ(b) - p.getZ(a)) * (p.getX(c) - p.getX(a)) - (p.getX(b) - p.getX(a)) * (p.getZ(c) - p.getZ(a));
        expect(Math.sign(ny)).toBe(sign);
      }
    }
  });
  it('nothing of the skylight is mounted, the ceiling is whole, and (S1-03a) no shadow stand-in is mounted', () => {
    for (const scene of [emptyScene('r'), sceneWith([])]) {
      const room = base(4, 3);
      const root = render(room, scene);
      expect(named(root, 'SkylightWells')).toHaveLength(0);
      expect(named(root, 'SkylightSkyCard')).toHaveLength(0);
      expect(meshNamed(root, 'shell-ceiling-hole-sides')).toHaveLength(0);
      expect(areaXZ(geometryOf(meshNamed(root, 'shell-ceiling')[0]!))).toBeCloseTo(12, 5);
      expect(casters(root)).toEqual([]);
    }
  });
});

describe('RoomShell with a skylight', () => {
  const room = base(4, 3);
  const scene = sceneWith([sky('s')]);

  it('cuts the ceiling plane; the well has 4 faces from the slab top to the glass, the glass is flat at the top', () => {
    holes.feed = feedOf(room, scene);
    const root = render(room, scene);
    expect(areaXZ(geometryOf(meshNamed(root, 'shell-ceiling')[0]!))).toBeCloseTo(11, 5);
    expect(meshNamed(root, 'shell-ceiling-hole-sides')).toHaveLength(1);
    expect(casters(root)).toEqual([]);
    const [wells] = named(root, 'SkylightWells');
    const { wellGeo, glassGeo } = wells!.props as { wellGeo: BufferGeometry; glassGeo: BufferGeometry };
    expect(wellGeo.getAttribute('position').count).toBe(16);
    expect(yRange(wellGeo).map((n) => Math.round(n * 1e6) / 1e6)).toEqual([2.7, 3.0]);
    expect(glassGeo.getAttribute('position').count).toBe(4);
    expect(yRange(glassGeo).map((n) => Math.round(n * 1e6) / 1e6)).toEqual([3.0, 3.0]);
  });

  it('mounts the sky card with the opening count and the exposure hint (the gate itself is skyCardVisible)', () => {
    holes.feed = feedOf(room, scene);
    useEditorStore.setState({ ceilingExposure: 'COVERED' });
    const [card] = named(render(room, scene), 'SkylightSkyCard');
    expect(card!.props).toMatchObject({ openings: 1, exposure: 'COVERED' });
  });

  it('a stored skylight + stairwell (spec 4.2.2): the stairwell cut does not vanish because skylight holes count, both are cut', () => {
    const lower = base(4, 3);
    const view = roomStairView(testHome(), 'a');
    expect(view.ceilingRings).toHaveLength(1);
    // a 0.3 x 0.3 skylight left of the stairwell ([1.45, 4.25] x [1, 2] in this room)
    const s = sceneWith([sky('s', { x: 0.8, z: 1.5, width: 0.3, depth: 0.3 })]);
    holes.feed = feedOf(lower, s);
    expect([...holes.feed.values()].flatMap((p) => (p as { holes: unknown[] }).holes)).toHaveLength(1);
    const root = render(lower, s, view);
    expect(areaXZ(geometryOf(meshNamed(root, 'shell-ceiling')[0]!))).toBeCloseTo(12 - 2.55 - 0.09, 3);
    expect(meshNamed(root, 'shell-ceiling-hole-sides')).toHaveLength(1);
    // without the skylight the stairwell alone cuts exactly as before
    holes.feed = new Map();
    expect(areaXZ(geometryOf(meshNamed(render(lower, emptyScene('r'), view), 'shell-ceiling')[0]!))).toBeCloseTo(12 - 2.55, 3);
  });

  it('a failed skylight cut (non-finite stair ring) reports it so the sky fill is skipped; a healthy cut does not', () => {
    const lower = base(4, 3);
    const s = sceneWith([sky('s', { x: 0.8, z: 1.5, width: 0.3, depth: 0.3 })]);
    holes.feed = feedOf(lower, s);
    const view = roomStairView(testHome(), 'a');
    render(lower, s, view);
    expect(useSkylightStatus.getState().cutFailed).toBe(false);
    const broken = { ...view, ceilingRings: [[[NaN, NaN], [1, 0], [1, 1]]] as never };
    render(lower, s, broken);
    expect(useSkylightStatus.getState().cutFailed).toBe(true);
  });
});

describe('the stairwell guard without a skylight is today\'s (recess holes own the ceiling)', () => {
  it('recess holes + stair rings and NO skylight: the stairwell stays uncut, the plane is the recess plane, no hole sides', () => {
    const lower = base(4, 3);
    const view = roomStairView(testHome(), 'a');
    const hole: [number, number][] = [[3, 0.6], [3, 0.4], [3.2, 0.4], [3.2, 0.6]];
    holes.feed = new Map([['flat', { outline: lower.floorPolygon, innerHoles: [], holes: [{ guestId: 'g', polygon: hole }], dropped: [], planeKey: 'flat', planeY: 2.6 }]]);
    const root = render(lower, emptyScene('r'), view);
    expect(areaXZ(geometryOf(meshNamed(root, 'shell-ceiling')[0]!))).toBeCloseTo(12 - 0.04, 3);
    expect(meshNamed(root, 'shell-ceiling-hole-sides')).toHaveLength(0);
    expect(useSkylightStatus.getState().cutFailed).toBe(false);
  });
});
