// @vitest-environment jsdom
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SceneDocumentSchema, emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import type * as ReactModule from 'react';
import type * as EditorStoreModule from '../editor.store';
import type * as HoleSelectorsModule from '../ceilingHoleSelectors';
import { useEditorStore } from '../editor.store';
import { RoomShell } from './RoomShell';
import { ceilingZoneHoleFit, designCeilingZoneGeometry, DESIGN_CEILING_ZONE_LIFT } from './DesignCeilingZones';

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
const sq = (x: number, z: number, w: number, d = w): [number, number][] => [[x, z], [x + w, z], [x + w, z + d], [x, z + d]];
const ceilingZones = (root: ReactElement) => findAll(root, (e) => typeof e.type === 'function' && e.type.name === 'DesignCeilingZones');

beforeEach(() => {
  holes.feed = new Map();
  useEditorStore.setState({
    readOnly: false, room: base(4, 3), scene, products: {}, cameraMode: 'ORBIT', orbiting: false, dragging: false, wallPick: false,
    surfacePick: null, sheet: null, selectedId: null, selectedCapturedId: null, selectedShell: null, hoveredShell: null,
    draftOpeningId: null, activeOpeningId: null, openDoors: {},
  });
});
afterEach(() => { cleanups.length = 0; });

/** LV-8e-3: finish-only ceiling zones render on their plane (the web must render AND price them before DESIGN_ZONES_ENABLED can be on anywhere). */
describe('RoomShell renders finish-only ceiling zones', () => {
  it('without a layer, or with only floor zones, nothing is mounted (byte-identical shell)', () => {
    expect(ceilingZones(render(base(4, 3)))).toHaveLength(0);
    const floor = { id: 'f', kind: 'FLOOR_ZONE', polygon: sq(1, 1, 1), finish: { key: 'floor/tile-grey' } };
    expect(ceilingZones(render(base(4, 3), layerScene([floor])))).toHaveLength(0);
  });

  it('a ceiling zone mounts with its resolved plane, colour and the shell material (free colour wins), fading with the ceiling', () => {
    const zone = { id: 'c', kind: 'CEILING_ZONE', polygon: sq(1, 1, 2, 1), holes: [sq(1.5, 1.25, 0.25, 0.5)], finish: { key: 'ceiling/paint-white', colorHex: '#336699' } };
    const root = render(base(4, 3), layerScene([zone]));
    const [node] = ceilingZones(root);
    expect(node).toBeDefined();
    const props = node!.props as { zones: { zoneId: string; planeY: number; planeKey: string; area: number }[]; alpha: { current: number }; material: (z: unknown) => ReactElement };
    expect(props.zones).toEqual([expect.objectContaining({ zoneId: 'c', planeKey: 'flat', planeY: 2.6 })]);
    expect(props.zones[0]!.area).toBeCloseTo(2 - 0.125, 6);
    expect(props.alpha).toHaveProperty('current'); // the shell's ceiling alpha ref: the zone fades with the ceiling
    const material = props.material(props.zones[0]!);
    expect((material.props as { colorHex?: string; transparent?: boolean; doubleSided?: boolean })).toMatchObject({ colorHex: '#336699', transparent: true, doubleSided: true });
  });

  it('the geometry lies 3 mm under the plane, faces down and covers the net region (hole excluded)', () => {
    const geometry = designCeilingZoneGeometry({ polygon: sq(1, 1, 2, 1), holes: [sq(1.5, 1.25, 0.25, 0.5)], planeY: 2.6 });
    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    let area = 0;
    for (let i = 0; i < position.count; i += 3)
      area += Math.abs((position.getX(i + 1) - position.getX(i)) * (position.getZ(i + 2) - position.getZ(i)) - (position.getZ(i + 1) - position.getZ(i)) * (position.getX(i + 2) - position.getX(i))) / 2;
    expect(area).toBeCloseTo(2 - 0.125, 6);
    expect(position.getY(0)).toBeCloseTo(2.6 - DESIGN_CEILING_ZONE_LIFT, 6);
    expect(normal.getY(0)).toBe(-1);
    expect(geometry.getAttribute('uv')).toBeDefined();
  });

  it('a zone on a dropped ceiling area sits on that plane', () => {
    const room = base(4, 3, { ceilingAreas: [{ id: 'drop', x: 0, z: 0, width: 2, depth: 3, elevation: 0.3 }] });
    useEditorStore.setState({ room });
    const zone = { id: 'c', kind: 'CEILING_ZONE', polygon: sq(0.5, 0.5, 1), finish: { key: 'ceiling/paint-white' } };
    const [node] = ceilingZones(render(room, layerScene([zone])));
    const zones = (node!.props as { zones: { planeKey: string; planeY: number }[] }).zones;
    expect(zones[0]).toMatchObject({ planeKey: 'area:0' });
    expect(zones[0]!.planeY).toBeCloseTo(2.3, 6);
  });

  it('a ceiling zone straddling two planes is dropped by the layer and draws nothing', () => {
    const room = base(4, 3, { ceilingAreas: [{ id: 'drop', x: 0, z: 0, width: 2, depth: 3, elevation: 0.3 }] });
    useEditorStore.setState({ room });
    const zone = { id: 'c', kind: 'CEILING_ZONE', polygon: sq(1, 1, 2), finish: { key: 'ceiling/paint-white' } };
    expect(ceilingZones(render(room, layerScene([zone])))).toHaveLength(0);
  });
});

describe('ceiling openings stay open under a zone (review)', () => {
  const zone = { polygon: sq(1, 1, 2, 2), holes: [], planeKey: 'flat' };
  const feed = (holesList: [number, number][][], inner: [number, number][][] = []) =>
    new Map([['flat', { outline: sq(0, 0, 4, 3), innerHoles: inner, holes: holesList.map((polygon) => ({ polygon })) }]]) as never;
  const area = (g: ReturnType<typeof designCeilingZoneGeometry>) => {
    const p = g.getAttribute('position');
    let a = 0;
    for (let i = 0; i < p.count; i += 3) a += Math.abs((p.getX(i + 1) - p.getX(i)) * (p.getZ(i + 2) - p.getZ(i)) - (p.getZ(i + 1) - p.getZ(i)) * (p.getX(i + 2) - p.getX(i))) / 2;
    return a;
  };

  it('a recess spot wholly under the zone is cut out of its finish; the area drops by the spot', () => {
    const spot = sq(1.8, 1.8, 0.4, 0.4);
    const fit = ceilingZoneHoleFit(zone, feed([spot]));
    expect('holes' in fit && fit.holes).toHaveLength(1);
    expect(area(designCeilingZoneGeometry({ ...zone, planeY: 2.6 }, 'holes' in fit ? fit.holes : []))).toBeCloseTo(4 - 0.16, 6);
  });

  it('an opening elsewhere on the plane is ignored; a stairwell inner hole inside counts like a spot', () => {
    expect(ceilingZoneHoleFit(zone, feed([sq(3.3, 0.2, 0.4)]))).toEqual({ holes: [] });
    const fit = ceilingZoneHoleFit(zone, feed([], [sq(1.5, 1.5, 1, 1)]));
    expect('holes' in fit && fit.holes).toHaveLength(1);
  });

  it('an opening crossing the zone edge cannot be cut: the zone is skipped (and warned about when drawn)', () => {
    expect(ceilingZoneHoleFit(zone, feed([sq(2.8, 1.8, 0.4)]))).toEqual({ skip: true });
    expect(ceilingZoneHoleFit(zone, feed([sq(0.5, 0.5, 4, 4)]))).toEqual({ skip: true }); // swallows the zone
  });

  it('no plane in the feed (no openings): the zone is drawn whole', () => {
    expect(ceilingZoneHoleFit(zone, new Map())).toEqual({ holes: [] });
  });
});
