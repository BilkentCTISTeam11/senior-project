// @vitest-environment jsdom
/** GENEL-14: which handles a door/window has and when, where they stand on the screen, and the live size next to it. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CircleGeometry, Group, Mesh, PerspectiveCamera, Raycaster, Vector2, Vector3 } from 'three';
import { interiorWallFaces, wallsOf } from '@keyif/scene-engine';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { HIT_PX, metresPerPxAt } from '../areaEdit/areaEdit3d';
import { useEditorStore } from '../editor.store';
import { previewOpeningMove, resetOpeningMove, useOpeningMove, withOpeningMove } from '../openingMove';
import { MIN_REACH_PX, OpeningResizeHandles, openingEdges, placeHandles, raycastHandle } from './OpeningResizeHandles';

const mocks = vi.hoisted(() => ({ camera: null as unknown, unit: 'cm' }));
vi.mock('../../lib/lengthUnit', () => ({ useLengthUnit: () => ({ unit: mocks.unit, canChoose: true, setUnit: () => undefined }) }));
vi.mock('@react-three/fiber', () => ({
  useFrame: () => undefined,
  useThree: (select: (state: unknown) => unknown) => select({ camera: mocks.camera, size: { width: 390, height: 844 } }),
}));
vi.mock('./DimensionLine', () => ({ DimensionLine: ({ label, testId }: { label: string; testId: string }) => <i data-testid={testId}>{label}</i> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const room = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 2.7, floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
  openings: [
    { id: 'win', wallIndex: 0, type: 'WINDOW', width: 1, height: 1.2, sillHeight: 0.9, offset: 1 },
    { id: 'door', wallIndex: 1, type: 'DOOR', width: 0.9, height: 2.1, offset: 1 },
  ],
  structures: [{ id: 'iw', kind: 'WALL', shape: 'RECT', x: 2, z: 2.5, width: 3, depth: 0.1, rotationY: 0 }],
  structureOpenings: [{ id: 'inner', structureId: 'iw', type: 'DOOR', width: 0.8, height: 2, offset: 0.2, swing: 'NONE' }],
});
/** A small window on the wall to the left. */
const small = { id: 'small', wallIndex: 3, type: 'WINDOW' as const, width: 0.5, height: 0.5, sillHeight: 1.2, offset: 1.5, swing: 'NONE' as const };
const state = () => useEditorStore.getState();
let root: Root;
let host: HTMLDivElement;
const render = (editable = true) => act(() => root.render(<OpeningResizeHandles room={withOpeningMove(room, useOpeningMove.getState().live)} editable={editable} />));
const handles = () => [...host.querySelectorAll('group[name^="opening-handle-"]')].map((el) => el.getAttribute('name')!.replace('opening-handle-', ''));
const text = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent;
const select = (id: string | null) => act(() => useEditorStore.setState({ selectedShell: id ? { kind: 'opening', id } : null }));

beforeEach(() => {
  vi.stubEnv('VITE_OPENING_RESIZE_3D', '1');
  mocks.camera = new PerspectiveCamera(50, 390 / 844, 0.05, 200);
  resetOpeningMove();
  state().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene: emptyScene('r'), products: [] });
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null, sheetSnap: 'half' as never });
  host = document.createElement('div');
  root = createRoot(host);
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // R3F intrinsics are inert DOM elements here
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  useEditorStore.setState({ presenting: false, surfacePick: null, draftOpeningId: null });
});

describe('which handles there are', () => {
  it('a window has four, a door none at the floor, also in an interior wall; one that is not selected has none', () => {
    render();
    expect(handles()).toEqual([]);
    select('win');
    expect(handles()).toEqual(['left', 'right', 'top', 'bottom']);
    select('door');
    expect(handles()).toEqual(['left', 'right', 'top']);
    select('inner');
    expect(handles()).toEqual(['left', 'right', 'top']);
  });
  it('none without the build flag', () => {
    vi.stubEnv('VITE_OPENING_RESIZE_3D', '');
    select('win');
    render();
    expect(host.innerHTML).toBe('');
  });
  it('none where the canvas is not editable, in presentation mode and while a surface is picked', () => {
    select('win');
    render(false);
    expect(handles()).toEqual([]);
    render();
    act(() => useEditorStore.setState({ presenting: true }));
    expect(handles()).toEqual([]);
    act(() => useEditorStore.setState({ presenting: false, surfacePick: {} as never }));
    expect(handles()).toEqual([]);
  });
  it('none with a fitted product', () => {
    useEditorStore.setState({
      scene: { ...emptyScene('r'), openings: [{ openingId: 'win', productId: 'p' }] } as never,
      products: { p: { id: 'p', available: true, opening: { openingType: 'WINDOW' } } } as never,
    });
    select('win');
    render();
    expect(handles()).toEqual([]);
  });
  it('the unconfirmed one has them without being selected', () => {
    useEditorStore.setState({ draftOpeningId: 'win' });
    render();
    expect(handles()).toHaveLength(4);
  });
});

describe('the live size', () => {
  const pull = (edge: 'right' | 'bottom', size: { width: number; height: number; sillHeight: number }) => {
    act(() => previewOpeningMove({ id: 'win', edge, offset: 1, ...size }));
    render();
  };
  it('shows the side that changes; for the bottom edge also its height above the floor', () => {
    select('win');
    render();
    expect(text('opening-resize-size')).toBeUndefined();
    pull('right', { width: 1.44, height: 1.2, sillHeight: 0.9 });
    expect(text('opening-resize-size')).toBe('144 cm');
    pull('bottom', { width: 1, height: 1.45, sillHeight: 0.65 });
    expect(text('opening-resize-size')).toBe('145 cm');
    expect(text('opening-resize-sill')).toBe('65 cm');
  });
  it('PRO-V2-14: with mm chosen it is in mm', () => {
    mocks.unit = 'mm';
    select('win');
    pull('bottom', { width: 1, height: 1.453, sillHeight: 0.647 });
    expect([text('opening-resize-size'), text('opening-resize-sill')]).toEqual(['1453 mm', '647 mm']);
    pull('right', { width: 1.4437, height: 1.2, sillHeight: 0.9 });
    expect(text('opening-resize-size')).toBe('1444 mm');
    mocks.unit = 'cm';
  });
  it('is left to the card where that is visible, and says nothing while the opening is only moved', () => {
    select('win');
    useEditorStore.setState({ sheet: 'openings' });
    pull('right', { width: 1.44, height: 1.2, sillHeight: 0.9 });
    expect(text('opening-resize-size')).toBeUndefined();
    act(() => useEditorStore.setState({ sheet: null }));
    expect(text('opening-resize-size')).toBe('144 cm');
    act(() => previewOpeningMove({ id: 'win', offset: 2, sillHeight: 0.9 }));
    render();
    expect(text('opening-resize-size')).toBeUndefined();
  });
});

describe('where the handles stand', () => {
  const cameraAt = (from: [number, number, number], to: [number, number, number], view = { width: 390, height: 844 }) => {
    const camera = new PerspectiveCamera(50, view.width / view.height, 0.05, 200);
    camera.position.set(...from);
    camera.lookAt(new Vector3(...to));
    camera.updateMatrixWorld(true);
    return camera;
  };
  const place = (camera: PerspectiveCamera, id: 'win' | 'door' | 'inner' | 'small', view = { width: 390, height: 844 }) => {
    const opening = [...room.openings, ...room.structureOpenings!, small].find((o) => o.id === id)!;
    const interior = 'structureId' in opening;
    const wall = interior ? interiorWallFaces(room.structures![0]!)[0]! : wallsOf(room.floorPolygon)[opening.wallIndex]!;
    const { centre, edges } = openingEdges(opening, wall, interior ? 0.1 : 0);
    const px = (p: Vector3) => {
      const q = p.clone().project(camera);
      return new Vector3(((q.x + 1) * view.width) / 2, ((1 - q.y) * view.height) / 2, 0);
    };
    return placeHandles(edges, centre, wall, camera, view).map(({ edge, at, shown }, i) => ({
      edge, at, shown, moved: at.distanceTo(edges[i]!.at), px: px(at), reach: px(at).distanceTo(px(centre)),
    }));
  };

  it('near by they are on the edges', () => {
    const spots = place(cameraAt([1.5, 1.5, 2], [1.5, 1.5, 0]), 'win');
    expect(spots.map((s) => [s.shown, s.moved])).toEqual(Array(4).fill([true, 0]));
  });
  it.each(['win', 'inner'] as const)('of a small opening far away (%s) all stay usable: 44 px of it are free and none cover each other', (id) => {
    const spots = place(cameraAt([2.5, 3, 14], [2, 1.5, 0]), id);
    for (const spot of spots) {
      expect(spot.shown).toBe(true);
      expect(spot.reach).toBeGreaterThan(MIN_REACH_PX - 1);
      for (const other of spots) if (other !== spot) expect(spot.px.distanceTo(other.px)).toBeGreaterThan(2 * HIT_PX);
    }
  });
  describe('from anywhere around the room', () => {
    const screens = [{ width: 390, height: 844 }, { width: 1280, height: 800 }];
    const poses = screens.flatMap((view) =>
      [2, 5, 9, 14].flatMap((far) =>
        [5, 20, 35, 45, 55, 62].flatMap((pitch) =>
          Array.from({ length: 24 }, (_, i) => {
            const [turn, down] = [(i * 15 * Math.PI) / 180, (pitch * Math.PI) / 180];
            const from: [number, number, number] = [2.5 + far * Math.cos(down) * Math.sin(turn), 1.3 + far * Math.sin(down), 2 + far * Math.cos(down) * Math.cos(turn)];
            return { view, camera: cameraAt(from, [2.5, 1.3, 2], view) };
          }),
        ),
      ),
    );
    it.each(['win', 'small', 'door', 'inner'] as const)('no dot of %s stands on another handle, and a press on a dot takes that one', (id) => {
      for (const { view, camera } of poses) {
        const shown = place(camera, id, view).filter((s) => s.shown);
        for (const s of shown) for (const other of shown) if (other !== s) expect(s.px.distanceTo(other.px)).toBeGreaterThanOrEqual(HIT_PX);
        const all = new Group();
        for (const { edge, at } of shown) {
          const group = new Group();
          group.name = `opening-handle-${edge}`;
          group.position.copy(at);
          group.quaternion.copy(camera.quaternion);
          group.scale.setScalar(metresPerPxAt(camera, at, view.height));
          const disc = new Mesh(new CircleGeometry(HIT_PX, 24));
          disc.raycast = raycastHandle;
          group.add(disc);
          all.add(group);
        }
        all.updateMatrixWorld(true);
        for (const { edge, at } of shown) {
          const q = at.clone().project(camera);
          if (Math.abs(q.x) > 1 || Math.abs(q.y) > 1) continue; // off the screen
          const raycaster = new Raycaster();
          raycaster.setFromCamera(new Vector2(q.x, q.y), camera);
          // The middle of the disc belongs to several triangles.
          expect([...new Set(raycaster.intersectObject(all).map((hit) => hit.object.parent!.name))]).toEqual([`opening-handle-${edge}`]);
        }
      }
    });
  });
  it('from above only the sides; none for a wall seen from its end', () => {
    const shown = (camera: PerspectiveCamera) => place(camera, 'win').filter((s) => s.shown).map((s) => s.edge);
    expect(shown(cameraAt([1.5, 9, 0.3], [1.5, 0, 0.2]))).toEqual(['left', 'right']);
    expect(shown(cameraAt([5, 1.5, 0], [0, 1.5, 0]))).toEqual([]);
  });
});
