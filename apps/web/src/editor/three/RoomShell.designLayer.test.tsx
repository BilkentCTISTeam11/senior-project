// @vitest-environment jsdom
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BufferGeometry } from 'three';
import { SceneDocumentSchema, emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import type * as ReactModule from 'react';
import type * as EditorStoreModule from '../editor.store';
import type * as HoleSelectorsModule from '../ceilingHoleSelectors';
import { useEditorStore } from '../editor.store';
import { RoomShell } from './RoomShell';
import { designFloorFinishGeometry } from './DesignFloorZones';
import { regionTriangles } from '@keyif/scene-engine';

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
const floorMesh = (root: ReactElement) => findAll(root, (e) => e.type === 'mesh')[0]!; // the first mesh of the shell is the floor
const render = (room: RoomDocument, sceneIn = scene) => RoomShell({ room, scene: sceneIn }) as ReactElement;


const layerScene = (list: unknown[]) => SceneDocumentSchema.parse({ ...emptyScene('r'), designZones: list });
const sq = (x: number, z: number, w: number, d = w): [number, number][] => [[x, z], [x + w, z], [x + w, z + d], [x, z + d]];
const finishes = (root: ReactElement) => findAll(root, (e) => typeof e.type === 'function' && e.type.name === 'DesignFloorZones');
const keyed = (root: ReactElement, prefix: string) => findAll(root, (e) => typeof e.key === 'string' && e.key.startsWith(prefix));

beforeEach(() => {
  holes.feed = new Map();
  useEditorStore.setState({
    readOnly: false, room: base(4, 3), scene, products: {}, cameraMode: 'ORBIT', orbiting: false, dragging: false, wallPick: false,
    surfacePick: null, sheet: null, selectedId: null, selectedCapturedId: null, selectedShell: null, hoveredShell: null,
    draftOpeningId: null, activeOpeningId: null, openDoors: {},
  });
});
afterEach(() => { cleanups.length = 0; });

describe('RoomShell without a layer is unchanged', () => {
  it('draws no design floor zones and the plain floor', () => {
    const root = render(base(4, 3));
    expect(finishes(root)).toHaveLength(0);
    expect(areaXZ(geometryOf(floorMesh(root)))).toBeCloseTo(12, 5);
    expect(keyed(root, 'raised-top-')).toHaveLength(0);
  });
});

describe('RoomShell renders a design layer read-only (stage 1b)', () => {
  it('a finish-only floor zone is drawn as an overlay of its own region (hole excluded), with its colour; the floor stays whole', () => {
    const zone = { id: 'tile', kind: 'FLOOR_ZONE', polygon: sq(1, 1, 2), holes: [sq(1.5, 1.5, 0.5)], finish: { key: 'floor/tile-grey', colorHex: '#336699' } };
    const root = render(base(4, 3), layerScene([zone]));
    const [overlay] = finishes(root);
    const list = (overlay!.props as { finishes: { zoneId: string; elevation: number; finish: { colorHex?: string } }[] }).finishes;
    expect(list).toEqual([expect.objectContaining({ zoneId: 'tile', elevation: 0, finish: expect.objectContaining({ colorHex: '#336699' }) })]);
    expect(areaXZ(geometryOf(floorMesh(root)))).toBeCloseTo(12, 5);
    expect(keyed(root, 'raised-top-')).toHaveLength(0);
    const geometry = designFloorFinishGeometry((overlay!.props as { finishes: never[] }).finishes[0]!);
    const position = geometry.getAttribute('position');
    let area = 0;
    for (let i = 0; i < position.count; i += 3)
      area += Math.abs((position.getX(i + 1) - position.getX(i)) * (position.getZ(i + 2) - position.getZ(i)) - (position.getZ(i + 1) - position.getZ(i)) * (position.getX(i + 2) - position.getX(i))) / 2;
    expect(area).toBeCloseTo(4 - 0.25, 6);
    expect(position.getY(0)).toBeCloseTo(0.003, 6);
  });

  it('a designed rise appears as a raised top (the effective room feeds the extrusion) and its finish is drawn at the rise height', () => {
    const zone = { id: 'rise', kind: 'FLOOR_ZONE', polygon: sq(2, 0, 2, 3), elevation: 0.15, finish: { key: 'floor/tile-grey' } };
    const root = render(base(4, 3), layerScene([zone]));
    expect(keyed(root, 'raised-top-')).toHaveLength(1);
    const [overlay] = finishes(root);
    const geometry = designFloorFinishGeometry((overlay!.props as { finishes: never[] }).finishes[0]!);
    expect(geometry.getAttribute('position').getY(0)).toBeCloseTo(0.153, 6);
    expect(regionTriangles({ outline: sq(2, 0, 2, 3), holes: [] }).length).toBeGreaterThan(0);
  });

  it('a conflicting zone (outside the room) draws nothing', () => {
    const root = render(base(4, 3), layerScene([{ id: 'out', kind: 'FLOOR_ZONE', polygon: sq(3.5, 1, 2), finish: { key: 'floor/tile-grey' } }]));
    expect(finishes(root)).toHaveLength(0);
  });

  it('wall zones, new walls and joinery do not render in stage 1b (their capabilities are not declared by this build)', () => {
    const root = render(base(4, 3, { walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }] }), layerScene([{ id: 'wz', kind: 'WALL_ZONE', wallId: 'w0', from: 0, to: 1, finish: { key: 'wall/paint-white' } }, { id: 'j', kind: 'JOINERY', wallId: 'w0', from: 1, to: 2, depth: 0.3, height: 0.5, baseY: 0, type: 'tv-unit' }]));
    expect(finishes(root)).toHaveLength(0);
  });
});
