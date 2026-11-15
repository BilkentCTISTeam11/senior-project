// @vitest-environment jsdom
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import type * as ReactModule from 'react';
import type * as EngineModule from '@keyif/scene-engine';
import type * as EditorStoreModule from '../editor.store';
import { extrudeRoom } from '@keyif/scene-engine';
import { useEditorStore } from '../editor.store';
import { RoomShell } from './RoomShell';

// LV-8k-1: RoomShell passes each wall's stored thickness to the extrusion only with VITE_WALL_THICKNESS, as one array computed inside the geometry memo.
// Renderer-less like RoomShell.designLayer.test.tsx, but `useMemo` here honours its dependencies (one slot per call, in call order) so memo stability shows.
const memo = vi.hoisted(() => ({ slots: [] as { deps: readonly unknown[] | undefined; value: unknown }[], next: 0 }));
vi.mock('react', async (original) => ({
  ...(await original<typeof ReactModule>()),
  useRef: (value: unknown) => ({ current: value }),
  useMemo: (compute: () => unknown, deps?: readonly unknown[]) => {
    const slot = memo.slots[memo.next];
    const same = slot && deps && slot.deps && deps.length === slot.deps.length && deps.every((d, i) => Object.is(d, slot.deps![i]));
    if (same) return memo.slots[memo.next++]!.value;
    const value = compute();
    memo.slots[memo.next++] = { deps, value };
    return value;
  },
  useState: (value: unknown) => [typeof value === 'function' ? value() : value, vi.fn()],
  useEffect: vi.fn(),
  useLayoutEffect: vi.fn(),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));
vi.mock('@keyif/scene-engine', async (original) => {
  const actual = await original<typeof EngineModule>();
  return { ...actual, extrudeRoom: vi.fn(actual.extrudeRoom) };
});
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
vi.mock('@react-three/fiber', () => ({ useThree: () => ({ camera: { position: {} }, gl: {} }), useFrame: vi.fn() }));
vi.mock('@react-three/drei', () => ({ Edges: () => null, Line: () => null, useGLTF: vi.fn() }));

const walls = (thickness: Record<number, number> = {}) => ['a', 'b', 'c', 'd'].map((id, i) => ({ id, ...(i in thickness ? { thickness: thickness[i] } : {}) }));
const base = (over: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.6,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  structures: [],
  structureOpenings: [],
  walls: walls(),
  ...over,
});
const scene = emptyScene('r');
const render = (room: RoomDocument) => {
  memo.next = 0;
  return RoomShell({ room, scene }) as ReactElement;
};
const findAll = (node: ReactNode, predicate: (e: ReactElement) => boolean, out: ReactElement[] = []) => {
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) return;
    if (predicate(child)) out.push(child);
    findAll((child.props as { children?: ReactNode }).children, predicate, out);
  });
  return out;
};
const calls = () => vi.mocked(extrudeRoom).mock.calls;
const window0 = { id: 'win', type: 'WINDOW', wallIndex: 0, width: 1, height: 1, sillHeight: 1, offset: 1, swing: 'NONE' } as never;

beforeEach(() => {
  memo.slots = [];
  vi.mocked(extrudeRoom).mockClear();
  useEditorStore.setState({
    readOnly: false, room: base(), scene, products: {}, cameraMode: 'ORBIT', orbiting: false, dragging: false, wallPick: false,
    surfacePick: null, sheet: null, selectedId: null, selectedCapturedId: null, selectedShell: null, hoveredShell: null,
    draftOpeningId: null, activeOpeningId: null, openDoors: {},
  });
});
afterEach(() => vi.unstubAllEnvs());

describe('stored data always renders, whatever VITE_WALL_THICKNESS says (the flag gates only the field and the PATCH)', () => {
  it.each([['off (the default)', ''], ['on', '1']])('flag %s: a stored thickness goes to the extrusion', (_name, value) => {
    vi.stubEnv('VITE_WALL_THICKNESS', value);
    render(base({ walls: walls({ 0: 0.25 }) }));
    expect(calls()).toHaveLength(1);
    expect(calls()[0]![2]).toEqual({ wallThicknesses: [0.25, 0.1, 0.1, 0.1] });
  });

  it('flag off: a room that stores none passes nothing (the legacy call, byte for byte)', () => {
    render(base());
    expect(calls()[0]![2]).toBeUndefined();
  });

  it('flag off: the opening outline spans the wall\'s own depth', () => {
    const outline = findAll(render(base({ openings: [window0], walls: walls({ 0: 0.25 }) })), (e) => typeof e.type === 'function' && e.type.name === 'OpeningOutline');
    expect((outline[0]!.props as { size: { depth: number } }).size.depth).toBeCloseTo(0.29, 9);
  });
});

describe('the shell with thicknesses', () => {
  beforeEach(() => vi.stubEnv('VITE_WALL_THICKNESS', '1'));

  it('passes one array, one value per edge, when a wall stores a thickness', () => {
    render(base({ walls: walls({ 0: 0.25 }) }));
    expect(calls()).toHaveLength(1);
    expect(calls()[0]![2]).toEqual({ wallThicknesses: [0.25, 0.1, 0.1, 0.1] });
  });

  it('a room that stores none passes nothing (also not an array of defaults)', () => {
    render(base());
    expect(calls()[0]![2]).toBeUndefined();
  });

  it('the array is stable: another render of the same room does not extrude again, and the array keeps its identity', () => {
    const room = base({ walls: walls({ 1: 0.3 }) });
    render(room);
    render(room);
    expect(calls()).toHaveLength(1);
    const first = (calls()[0]![2] as { wallThicknesses: number[] }).wallThicknesses;
    render({ ...room, walls: walls({ 1: 0.3 }) });
    expect(calls()).toHaveLength(2);
    expect((calls()[1]![2] as { wallThicknesses: number[] }).wallThicknesses).toEqual(first);
    expect((calls()[1]![2] as { wallThicknesses: number[] }).wallThicknesses).not.toBe(first);
  });

  it('only the thickness key is passed when the design has no niche', () => {
    const root = base({ walls: walls({ 0: 0.25 }) });
    render(root);
    expect(Object.keys(calls()[0]![2] as object)).toEqual(['wallThicknesses']);
  });

  it('the selection outline of a door or window spans its wall\'s own depth (25 cm) and 10 cm on a default wall', () => {
    const outline = (room: RoomDocument) =>
      findAll(render(room), (e) => typeof e.type === 'function' && e.type.name === 'OpeningOutline').map((e) => e.props as { size: { depth: number }; position: number[] });
    useEditorStore.setState({ room: base({ openings: [window0], walls: walls({ 0: 0.25 }) }) });
    const thick = outline(base({ openings: [window0], walls: walls({ 0: 0.25 }) }));
    expect(thick).toHaveLength(1);
    expect(thick[0]!.size.depth).toBeCloseTo(0.29, 9);
    expect(thick[0]!.position[2]).toBeCloseTo(-0.125, 9);
    memo.slots = [];
    const plain = outline(base({ openings: [window0] }));
    expect(plain[0]!.size.depth).toBeCloseTo(0.14, 9);
    expect(plain[0]!.position[2]).toBeCloseTo(-0.05, 9);
  });
});
