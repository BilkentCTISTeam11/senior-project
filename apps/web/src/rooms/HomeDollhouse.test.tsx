// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { PerspectiveCamera, BufferGeometry } from 'three';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import HomeDollhouse from './HomeDollhouse';
import type { HomeDetail } from './homes.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const gl = vi.hoisted(() => ({ fail: false, invalidate: vi.fn(), camera: undefined as unknown as PerspectiveCamera, cameraProp: undefined as unknown }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, o?: { count?: number }) => (o?.count === undefined ? key : `${key}:${o.count}`) }),
}));
// Canvas renders its children as plain DOM elements (`mesh`, `group`, ...), which is enough to find floors and click them.
vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, frameloop, camera }: { children: ReactNode; frameloop?: string; camera?: unknown }) => {
    gl.cameraProp = camera;
    if (gl.fail) throw new Error('WebGL unavailable');
    return <div data-testid="canvas" data-frameloop={frameloop}>{children}</div>;
  },
  useThree: (select: (s: unknown) => unknown) => select({ camera: gl.camera, invalidate: gl.invalidate }),
}));
vi.mock('@react-three/drei', () => ({ OrbitControls: () => null }));

const square = [[0, 0], [4, 0], [4, 3], [0, 3]];
const space = (id: string, levelId: string, extra: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name: id, ceilingHeight: 2.6, floorPolygon: square, invalid: false, openings: [], structureOpenings: [], structures: [], raisedAreas: [] },
  ...extra,
});
const home = (spaces: unknown[] = [space('s-a', 'l1'), space('s-b', 'l1', { x: 6 }), space('s-c', 'l2')]) => ({
  id: 'h1', name: 'Home', customName: null, createdAt: '', updatedAt: '2026-11-09T00:00:00Z',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 3, sortOrder: 1 }],
  spaces, connections: [],
}) as unknown as HomeDetail;

let root: ReturnType<typeof createRoot> | undefined;
let element: HTMLElement;
async function render(h: HomeDetail, levelId: string, onSelect = vi.fn(), selected: string | null = null) {
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await act(async () => { root!.render(<HomeDollhouse home={h} levelId={levelId} selectedSpaceId={selected} onSelect={onSelect} />); });
  return onSelect;
}
beforeEach(() => { gl.fail = false; gl.camera = new PerspectiveCamera(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { act(() => root?.unmount()); root = undefined; element.remove(); vi.restoreAllMocks(); });

const floors = () => [...element.querySelectorAll('mesh[name^="floor-"]')].map((m) => m.getAttribute('name'));

it('draws the selected level and the lower ones, on a demand frame loop, with the room count as the label', async () => {
  await render(home(), 'l1');
  expect(floors()).toEqual(['floor-s-a', 'floor-s-b']);
  expect(element.querySelector('[data-testid="home-dollhouse"]')?.getAttribute('aria-label')).toBe('homes.dollhouse.label:2');
  expect(element.querySelector('[data-testid="canvas"]')?.getAttribute('data-frameloop')).toBe('demand');
  act(() => root!.unmount());
  element.remove();
  await render(home(), 'l2');
  expect(floors()).toEqual(['floor-s-a', 'floor-s-b', 'floor-s-c']);
  expect(element.querySelector('[data-testid="home-dollhouse"]')?.getAttribute('aria-label')).toBe('homes.dollhouse.label:3');
});

it('leaves out unplaced and invalid rooms', async () => {
  await render(home([space('s-a', 'l1'), space('s-x', 'l1', { placed: false }), space('s-bad', 'l1', { room: { ...space('x', 'l1').room, invalid: true, floorPolygon: [] } })]), 'l1');
  expect(floors()).toEqual(['floor-s-a']);
});

it('reports the clicked floor', async () => {
  const onSelect = await render(home(), 'l1');
  await act(async () => { element.querySelector('mesh[name="floor-s-b"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  expect(onSelect).toHaveBeenCalledExactlyOnceWith('s-b');
});

it('shows the unavailable message when WebGL cannot start', async () => {
  gl.fail = true;
  await render(home(), 'l1');
  expect(element.querySelector('[role="alert"]')?.textContent).toBe('homes.dollhouse.unavailable');
  expect(element.querySelector('[data-testid="canvas"]')).toBeNull();
});

it('shows an empty note when nothing is drawable', async () => {
  await render(home([space('s-x', 'l1', { placed: false })]), 'l1');
  expect(element.textContent).toBe('homes.dollhouse.empty');
});

it('has zoom and reset buttons outside the canvas group', async () => {
  await render(home(), 'l1');
  const labels = [...element.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
  expect(labels).toEqual(['homes.dollhouse.zoomIn', 'homes.dollhouse.zoomOut', 'homes.dollhouse.reset']);
  expect(element.querySelector('[data-testid="home-dollhouse"] button')).toBeNull();
});

it('disposes its geometries on unmount', async () => {
  const dispose = vi.spyOn(BufferGeometry.prototype, 'dispose');
  await render(home(), 'l1');
  expect(dispose).not.toHaveBeenCalled();
  act(() => root!.unmount());
  expect(dispose.mock.calls.length).toBeGreaterThanOrEqual(3 * 3);
});

const rerender = async (h: HomeDetail, levelId: string, selected: string | null) => {
  await act(async () => { root!.render(<HomeDollhouse home={h} levelId={levelId} selectedSpaceId={selected} onSelect={vi.fn()} />); });
};

it('never moves the camera when the selection changes or the home reloads with the same geometry', async () => {
  await render(home(), 'l1');
  const position = gl.camera.position.clone();
  const prop = gl.cameraProp;
  const set = vi.spyOn(gl.camera.position, 'set');
  await rerender(home(), 'l1', 's-b');
  await rerender(home(), 'l1', 's-a');
  await rerender({ ...home(), updatedAt: '2026-11-10T00:00:00Z' }, 'l1', 's-a');
  expect(gl.cameraProp).toBe(prop);
  expect(gl.camera.position.equals(position)).toBe(true);
  expect(set).not.toHaveBeenCalled();
  // A level switch changes the frame and does re-frame.
  await rerender(home(), 'l2', null);
  expect(set).toHaveBeenCalled();
});

it('keeps floors outside the wall groups that hide with the camera', async () => {
  await render(home(), 'l1');
  const walls = [...element.querySelectorAll('group[name^="wall-"]')];
  expect(walls.length).toBeGreaterThan(0);
  expect(element.querySelectorAll('group[name^="wall-"] mesh[name^="floor-"]')).toHaveLength(0);
  expect(floors()).toHaveLength(2);
});
