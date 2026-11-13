// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import type * as ReactModule from 'react';
import type * as EditorStoreModule from '../editor.store';
import type { EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { RoomShell } from './RoomShell';
import { inspectFade, shellFade } from './shellFade';

/**
 * INS-00 INS-4 (3.8): RoomShell's fade loop while inspecting. Renderer-less like RoomShell.stairwell.test.tsx: the component
 * function runs once with plain-object refs, and the captured `useFrame` callbacks are driven by hand with a camera we place.
 */
const frames = vi.hoisted(() => ({
  callbacks: [] as ((state: unknown, delta: number) => void)[],
  camera: { position: { x: 0, y: 0, z: 0 } },
  // Refs survive a re-render of the same mount, matched by call order, like React's own.
  refs: [] as { current: unknown }[],
  cursor: 0,
}));
vi.mock('react', async (original) => ({
  ...(await original<typeof ReactModule>()),
  useRef: (value: unknown) => (frames.refs[frames.cursor++] ??= { current: value }),
  useMemo: (compute: () => unknown) => compute(),
  useState: (value: unknown) => [typeof value === 'function' ? value() : value, vi.fn()],
  useEffect: vi.fn(),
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
vi.mock('@react-three/fiber', () => ({
  useThree: () => ({ camera: frames.camera, gl: {} }),
  useFrame: (callback: (state: unknown, delta: number) => void) => void frames.callbacks.push(callback),
}));
vi.mock('@react-three/drei', () => ({ Edges: () => null, Line: () => null, useGLTF: vi.fn() }));

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3), ceilingHeight: 2.6,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], structures: [], structureOpenings: [],
};
const product = (id: string, anchorType: string) =>
  ({
    id, slug: id, name: id, price: 0, currency: 'TRY', width: 0.6, depth: 0.5, height: 0.5, anchorType, fixtureType: 'NONE', thumbnailUrl: null,
    available: true, vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [], asset: null, assetVersions: [],
  }) as unknown as EditorProduct;
const item = (id: string, productId: string, anchor: PlacedItem['anchor'], x: number, y: number, z: number, wallIndex?: number): PlacedItem => ({
  id, productId, assetVersion: 1, variantId: null, anchor, origin: 'MANUAL', position: { x, y, z }, rotationY: 0,
  ...(wallIndex === undefined ? {} : { wallIndex }),
});
const floor = item('chair', 'chair', 'FLOOR', 2, 0, 1.5);
const shelf = item('shelf', 'shelf', 'WALL', 2, 1.4, 0.05, 0);
const lamp = item('lamp', 'lamp', 'CEILING', 2, 2.5, 1.5);

const scene = { ...emptyScene('r'), items: [floor, shelf, lamp] };
const products = { chair: product('chair', 'FLOOR'), shelf: product('shelf', 'WALL'), lamp: product('lamp', 'CEILING') };
const inspectOf = (id: string | null) =>
  id ? { itemId: id, kind: 'item' as const, compositionId: null, returnMode: 'DOLLHOUSE' as const, returnPose: null, switched: true, retargetedFrom: null } : null;

/** (Re)renders the mounted shell for `inspectedId`, so its frame callbacks read the new state. */
function render(inspectedId: string | null) {
  useEditorStore.setState({ room, scene, products, cameraMode: 'ORBIT', readOnly: false, selectedId: inspectedId, inspect: inspectOf(inspectedId) });
  frames.callbacks.length = 0;
  frames.cursor = 0;
  RoomShell({ room, scene });
}
/** `n` one-second frames with the camera at `at` (the fade is a damp, so 8 lands it). */
function frame(at: [number, number, number], n = 8) {
  frames.camera.position = { x: at[0], y: at[1], z: at[2] };
  for (let i = 0; i < n; i++) for (const callback of frames.callbacks) callback({}, 1);
}
/** A fresh mount of the shell, inspecting `inspectedId`, with the camera at `at`. */
function run(inspectedId: string | null, at: [number, number, number], n = 8) {
  frames.refs.length = 0;
  render(inspectedId);
  frame(at, n);
}

beforeEach(() => {
  frames.refs.length = 0;
  shellFade.walls = [];
  shellFade.ceiling = 1;
  inspectFade.ids = new Set();
});
afterEach(() => useEditorStore.setState({ inspect: null }));

// rectangularRoomPolygon(4, 3): wall 0 is the z = 0 side. A camera at z = -4 sees the chair through wall 0.
const OUTSIDE: [number, number, number] = [2, 1.6, -4];
const INSIDE: [number, number, number] = [2, 1.4, 2.8];

describe('RoomShell inspect treatment (3.8)', () => {
  it('a camera outside the room fades the wall it looks through and hides the ceiling', () => {
    run('chair', OUTSIDE);
    expect(shellFade.walls[0]).toBeLessThan(0.05);
    expect(shellFade.walls[1]).toBe(1);
    expect(shellFade.walls[2]).toBe(1);
    expect(shellFade.walls[3]).toBe(1);
    expect(shellFade.ceiling).toBe(0);
    expect([...inspectFade.ids]).toEqual(['chair']);
  });

  it('a camera inside the room cuts no wall and keeps the ceiling', () => {
    run('chair', INSIDE);
    expect(shellFade.walls.slice(0, 4)).toEqual([1, 1, 1, 1]);
    expect(shellFade.ceiling).toBe(1);
  });

  it('the wall a wall item hangs on is never cut away, even with the camera behind it', () => {
    run('shelf', OUTSIDE);
    expect(shellFade.walls[0]).toBe(1);
    expect(shellFade.ceiling).toBe(0);
  });

  it('the ceiling is not hidden for a ceiling item by the inspect rule: the camera-height fade stays in charge', () => {
    run('lamp', OUTSIDE); // outside the room, but below the ceiling height
    expect(shellFade.ceiling).toBe(1);
    expect(shellFade.walls[0]).toBeLessThan(0.05);
    run('lamp', [2, 3.4, 1.5]); // above the ceiling: the ordinary rule hides it
    expect(shellFade.ceiling).toBe(0);
  });

  it('leaving inspect restores the walls and the ceiling, and releases the inspected ids', () => {
    run('chair', OUTSIDE);
    expect(shellFade.ceiling).toBe(0);
    expect(shellFade.walls[0]).toBeLessThan(0.05);
    // The same mount: inspect ends and the camera is back inside (the rig's exit flight lands on the saved pose).
    render(null);
    frame(INSIDE);
    expect(shellFade.ceiling).toBe(1);
    expect(shellFade.walls.slice(0, 4)).toEqual([1, 1, 1, 1]);
    expect(inspectFade.ids.size).toBe(0);
  });
});
