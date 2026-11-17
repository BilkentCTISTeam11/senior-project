// @vitest-environment jsdom
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SceneDocumentSchema, emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import type * as ReactModule from 'react';
import type * as EditorStoreModule from '../editor.store';
import type * as EngineModule from '@keyif/scene-engine';
import { useEditorStore } from '../editor.store';
import { RoomShell } from './RoomShell';

// LV-8f-4: RoomShell with a designed wall opening. Renderer-less, as RoomShell.designLayer.test.tsx.
const cleanups = vi.hoisted(() => [] as (() => void)[]);
const spies = vi.hoisted(() => ({ extrude: [] as unknown[][], baseboard: [] as unknown[][] }));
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
vi.mock('@keyif/scene-engine', async (original) => {
  const actual = await original<typeof EngineModule>();
  return {
    ...actual,
    extrudeRoom: (...args: Parameters<typeof actual.extrudeRoom>) => {
      spies.extrude.push(args);
      return actual.extrudeRoom(...args);
    },
    baseboardGeometry: (...args: Parameters<typeof actual.baseboardGeometry>) => {
      spies.baseboard.push(args);
      return actual.baseboardGeometry(...args);
    },
  };
});
vi.mock('@react-three/fiber', () => ({ useThree: () => ({ camera: { position: {} }, gl: {} }), useFrame: vi.fn() }));
vi.mock('@react-three/drei', () => ({ Edges: () => null, Line: () => null, useGLTF: vi.fn() }));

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
  walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
  ...over,
});
const zone = (over: object = {}) => ({ id: 'wo1', kind: 'WALL_OPENING', wallId: 'w0', type: 'WINDOW', along: 2, width: 1.2, height: 1.2, sillHeight: 0.9, ...over });
const withZones = (zones: unknown[], extra: object = {}) => SceneDocumentSchema.parse({ ...emptyScene('r'), designZones: zones, ...extra });

const findAll = (node: ReactNode, predicate: (e: ReactElement) => boolean, out: ReactElement[] = []) => {
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) return;
    if (predicate(child)) out.push(child);
    findAll((child.props as { children?: ReactNode }).children, predicate, out);
  });
  return out;
};
const render = (room: RoomDocument, scene = emptyScene('r')) => RoomShell({ room, scene }) as ReactElement;
const openingGroups = (root: ReactElement) => findAll(root, (e) => e.type === 'group' && (e.props as { userData?: { editorInteraction?: string } }).userData?.editorInteraction === 'opening');
const named = (root: ReactElement, name: string) => findAll(root, (e) => typeof e.type === 'function' && e.type.name === name);

beforeEach(() => {
  spies.extrude.length = 0;
  spies.baseboard.length = 0;
  useEditorStore.setState({
    readOnly: false, room: base(), scene: emptyScene('r'), products: {}, cameraMode: 'ORBIT', orbiting: false, dragging: false, wallPick: false,
    surfacePick: null, sheet: null, selectedId: null, selectedCapturedId: null, selectedShell: null, hoveredShell: null,
    draftOpeningId: null, activeOpeningId: null, openDoors: {},
  });
});
afterEach(() => { cleanups.length = 0; });

describe('RoomShell draws a designed wall opening like a scanned opening without a product', () => {
  it('cuts the hole (the extrusion gets the dz: opening) and draws one opening group with the generic frame and glass', () => {
    const root = render(base(), withZones([zone()]));
    const lastExtrude = spies.extrude.at(-1)!;
    expect((lastExtrude[0] as RoomDocument).openings.map((o) => o.id)).toEqual(['dz:wo1']);
    const groups = openingGroups(root);
    expect(groups.map((g) => g.key)).toEqual(['dz:wo1']);
    expect(named(groups[0]!, 'OpeningTransition')).toHaveLength(1);
    expect(named(groups[0]!, 'OpeningOutline')).toHaveLength(1);
  });

  it('is not selectable in slice 1: no shell handlers on the group', () => {
    const [group] = openingGroups(render(base(), withZones([zone()])));
    const props = group!.props as Record<string, unknown>;
    expect(props.onClick).toBeUndefined();
    expect(props.onPointerDown).toBeUndefined();
    expect(props.onPointerOver).toBeUndefined();
    // a scanned opening of the same room still has them
    const scanned = { id: 'o1', wallIndex: 1, type: 'WINDOW' as const, width: 1, height: 1, sillHeight: 1, offset: 1, swing: 'NONE' as const };
    const both = openingGroups(render(base({ openings: [scanned] }), withZones([zone()])));
    const handlers = (id: string) => both.find((g) => g.key === id)!.props as Record<string, unknown>;
    expect(typeof handlers('o1').onClick).toBe('function');
    expect(handlers('dz:wo1').onClick).toBeUndefined();
  });

  it('a designed balcony door has no swing arc; baseboard strips are cut for it', () => {
    const scene = withZones([zone({ type: 'DOOR', sillHeight: 0, height: 2.1, along: 2, width: 1.5 })], { baseboard: { key: 'wall/paint-white', height: 0.1, thickness: 0.01 } });
    const root = render(base(), scene);
    expect(named(root, 'ArcOverlay')).toHaveLength(0);
    const cuts = (spies.baseboard.at(-1)![0] as RoomDocument).openings.map((o) => o.id);
    expect(cuts).toEqual(['dz:wo1']);
  });

  it('a room without a designed opening is unchanged: the same room object reaches the extrusion and the baseboard', () => {
    const room = base();
    render(room, SceneDocumentSchema.parse({ ...emptyScene('r'), baseboard: { key: 'wall/paint-white', height: 0.1, thickness: 0.01 } }));
    expect(spies.extrude.at(-1)![0]).toBe(room);
    expect(spies.baseboard.at(-1)![0]).toBe(room);
    expect(openingGroups(render(room))).toHaveLength(0);
  });

  it('a designed opening that the layer drops (overlaps a scanned one) draws nothing', () => {
    const scanned = { id: 'o1', wallIndex: 0, type: 'WINDOW' as const, width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE' as const };
    expect(openingGroups(render(base({ openings: [scanned] }), withZones([zone()]))).map((g) => g.key)).toEqual(['o1']);
  });
});
