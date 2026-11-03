import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { recordClickForTest } from './clickGesture';
import { RoomShell } from './RoomShell';
import { shellFade } from './shellFade';
import { shellHandlers } from './shellPointer';
import type * as ReactModule from 'react';
import type * as EditorStoreModule from '../editor.store';

// Inspect RoomShell's actual R3F handlers without a renderer (as surfacePickGuards.test.tsx does).
vi.mock('react', async (original) => ({
  ...(await original<typeof ReactModule>()),
  useRef: (value: unknown) => ({ current: value }),
  useMemo: (compute: () => unknown) => compute(),
  useState: (value: unknown) => [typeof value === 'function' ? value() : value, vi.fn()],
  useEffect: vi.fn(),
  useLayoutEffect: vi.fn(),
}));
vi.mock('../editor.store', async (original) => {
  const actual = await original<typeof EditorStoreModule>();
  return {
    ...actual,
    useEditorStore: Object.assign(
      (selector: (state: ReturnType<typeof actual.useEditorStore.getState>) => unknown) =>
        selector(actual.useEditorStore.getState()),
      actual.useEditorStore,
    ),
  };
});
vi.mock('@react-three/fiber', () => ({ useThree: () => ({ camera: { position: {} }, gl: {} }), useFrame: vi.fn() }));
vi.mock('@react-three/drei', () => ({ Edges: () => null, Line: () => null, useGLTF: vi.fn() }));

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(6, 5),
  ceilingHeight: 2.7,
  openings: [
    { id: 'door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' },
    { id: 'draft', wallIndex: 1, type: 'WINDOW', width: 1, height: 1, sillHeight: 1, offset: 1, swing: 'NONE' },
  ],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  structures: [{ id: 'iw', kind: 'WALL', shape: 'RECT', x: 3, z: 2.5, width: 2, depth: 0.1, rotationY: 0 }],
  structureOpenings: [
    { id: 'inner-door', structureId: 'iw', type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.5, swing: 'NONE' },
  ],
};
const scene = emptyScene('r');

const state = () => useEditorStore.getState();
const target = { id: 'target' };
const behind = { id: 'behind' };

/** A fake ThreeEvent hitting `eventObject`, with `first` the nearest hit. */
function event(patch: Record<string, unknown> = {}, first: unknown = target) {
  return {
    eventObject: target,
    intersections: [{ eventObject: first }, { eventObject: behind }],
    stopPropagation: vi.fn(),
    pointerType: 'mouse',
    button: 0,
    altKey: false,
    clientX: 40,
    clientY: 40,
    ...patch,
  };
}

beforeEach(() => {
  useEditorStore.setState({
    readOnly: false,
    room,
    scene,
    products: {},
    cameraMode: 'ORBIT',
    orbiting: false,
    dragging: false,
    wallPick: false,
    surfacePick: null,
    sheet: null,
    selectedId: 'some-item',
    selectedCapturedId: null,
    selectedShell: null,
    hoveredShell: null,
    draftOpeningId: null,
    activeOpeningId: null,
  });
});
afterEach(() => {
  recordClickForTest(null);
  shellFade.walls.length = 0;
});

describe('shellHandlers', () => {
  const wall = { kind: 'wall' as const, index: 2 };

  it('hovers for the mouse only, when frontmost, and leaves on pointer out', () => {
    const h = shellHandlers(wall);
    const touch = event({ pointerType: 'touch' });
    h.onPointerOver(touch);
    expect(state().hoveredShell).toBeNull();
    expect(touch.stopPropagation).not.toHaveBeenCalled();
    const hidden = event({}, { id: 'item-in-front' });
    h.onPointerOver(hidden);
    expect(state().hoveredShell).toBeNull();
    const over = event();
    h.onPointerOver(over);
    expect(state().hoveredShell).toEqual(wall);
    expect(over.stopPropagation).toHaveBeenCalled();
    // Moving onto an item in front of the wall drops the wall hover.
    h.onPointerMove(event({}, { id: 'item-in-front' }));
    expect(state().hoveredShell).toBeNull();
    h.onPointerMove(event({ nativeEvent: { pointerType: 'mouse' }, pointerType: undefined }));
    expect(state().hoveredShell).toEqual(wall);
    h.onPointerOut();
    expect(state().hoveredShell).toBeNull();
  });

  it.each([
    ['orbiting', { orbiting: true }],
    ['dragging', { dragging: true }],
    ['wall pick', { wallPick: true }],
    ['surface pick', { surfacePick: {} }],
    ['read-only', { readOnly: true }],
    ['walkthrough', { cameraMode: 'WALKTHROUGH' }],
  ])('shows no hover while %s', (_name, patch) => {
    useEditorStore.setState(patch as never);
    shellHandlers(wall).onPointerOver(event());
    expect(state().hoveredShell).toBeNull();
  });

  it('selects on a click gesture only, frontmost, and consumes it', () => {
    const h = shellHandlers(wall);
    const drag = event();
    h.onClick(drag); // no click recorded: the press was an orbit/pan drag
    expect(state().selectedShell).toBeNull();
    expect(drag.stopPropagation).not.toHaveBeenCalled();

    recordClickForTest({ x: 40, y: 40 });
    h.onClick(event({}, { id: 'item-in-front' }));
    expect(state().selectedShell).toBeNull();
    h.onClick(event({ button: 2 }));
    expect(state().selectedShell).toBeNull();

    const click = event();
    h.onClick(click);
    expect(state()).toMatchObject({ selectedShell: wall, selectedId: null });
    expect(click.stopPropagation).toHaveBeenCalled();
    state().select(null);
    h.onClick(event()); // the same click is not taken twice
    expect(state().selectedShell).toBeNull();
  });

  it('ignores a click in a pick mode or a faded wall (B1)', () => {
    recordClickForTest({ x: 40, y: 40 });
    useEditorStore.setState({ wallPick: true });
    shellHandlers(wall).onClick(event());
    expect(state().selectedShell).toBeNull();
    useEditorStore.setState({ wallPick: false });
    const faded = event();
    shellHandlers(wall, { enabled: () => false }).onClick(faded);
    expect(state().selectedShell).toBeNull();
    expect(faded.stopPropagation).not.toHaveBeenCalled();
    shellHandlers(wall, { enabled: () => false }).onPointerOver(event());
    expect(state().hoveredShell).toBeNull();
  });
});

function findAll(node: ReactNode, predicate: (element: ReactElement) => boolean, out: ReactElement[] = []) {
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) return;
    if (predicate(child)) out.push(child);
    findAll((child.props as { children?: ReactNode }).children, predicate, out);
  });
  return out;
}
type Props = Record<string, unknown> & { userData?: Record<string, unknown> };
const openingGroups = (tree: ReactNode) =>
  findAll(tree, (e) => (e.props as Props).userData?.editorInteraction === 'opening').map((e) => e.props as Props);

describe('RoomShell shell handlers', () => {
  it('makes committed openings selectable, not the draft, and gates a faded wall’s openings out of the raycast', () => {
    useEditorStore.setState({ draftOpeningId: 'draft' });
    const tree = RoomShell({ room, scene });
    const groups = openingGroups(tree);
    expect(groups).toHaveLength(3);
    const [door, draft, inner] = groups as [Props, Props, Props];
    expect(typeof door.onClick).toBe('function');
    expect(draft.onClick).toBeUndefined();
    expect(typeof inner.onClick).toBe('function');
    expect(door.userData).toMatchObject({ shellOpening: true });
    expect(draft.userData).toMatchObject({ shellOpening: false });

    const gate = door.raycast as () => false | undefined;
    shellFade.walls[0] = 1;
    expect(gate()).toBeUndefined();
    shellFade.walls[0] = 0.3;
    expect(gate()).toBe(false); // three.js stops at `false`: no child of the opening is hit

    // A click on a faded wall's door selects nothing.
    recordClickForTest({ x: 40, y: 40 });
    (door.onClick as (e: unknown) => void)(event());
    expect(state().selectedShell).toBeNull();
    shellFade.walls[0] = 1;
    (door.onClick as (e: unknown) => void)(event());
    expect(state().selectedShell).toEqual({ kind: 'opening', id: 'door' });

    recordClickForTest({ x: 40, y: 40 });
    (inner.onClick as (e: unknown) => void)(event());
    expect(state().selectedShell).toEqual({ kind: 'opening', id: 'inner-door' });
  });

  it('a floor click selects the floor (with an item selected) and never in a read-only view', () => {
    const floor = findAll(RoomShell({ room, scene }), (e) => {
      const p = e.props as Props;
      return typeof p.onClick === 'function' && !p.userData && !('onPointerDown' in p) && 'geometry' in p;
    })[0]!.props as Props;
    recordClickForTest({ x: 40, y: 40 });
    (floor.onClick as (e: unknown) => void)(event({}, { id: 'chair' })); // the chair stands in front
    expect(state().selectedId).toBe('some-item');
    (floor.onClick as (e: unknown) => void)(event());
    expect(state()).toMatchObject({ selectedShell: { kind: 'floor' }, selectedId: null });

    useEditorStore.setState({ readOnly: true, selectedShell: null });
    // (The structure keeps its own click, which returns at once in a read-only view.)
    const readOnlyFloors = findAll(RoomShell({ room, scene }), (e) => {
      const p = e.props as Props;
      return 'geometry' in p && !('onPointerDown' in p) && typeof p.onClick === 'function';
    });
    expect(readOnlyFloors).toHaveLength(0);
  });
});
