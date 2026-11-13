// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import type * as HomesApi from './homes.api';
import type * as ScenePkg from '@keyif/scene-engine';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, createContext, useContext, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { homePlan, placementPivot, placementToHome, rotatePlanPoint } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { ApiError } from '../api/client';
import { fit } from './HomePlanSvg';
import { HomePlacementPanel } from './HomePlacementPanel';
import type { HomeDetail } from './homes.api';
import { placementFitExtent, stripPoseOf } from './placementView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}${JSON.stringify(o)}` : key), i18n: { resolvedLanguage: 'en' } }),
}));
const api = vi.hoisted(() => ({ save: vi.fn(), refetch: vi.fn() }));
vi.mock('./homes.api', async (importOriginal) => ({
  ...(await importOriginal<typeof HomesApi>()),
  savePlacements: (...args: unknown[]) => api.save(...args),
  refetchHome: (...args: unknown[]) => api.refetch(...args),
}));

const align = vi.hoisted(() => ({ calls: [] as unknown[][], override: null as null | (() => unknown) }));
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const real = await importOriginal<typeof ScenePkg>();
  return {
    ...real,
    proposeAlignment: (...args: Parameters<typeof ScenePkg.proposeAlignment>) => {
      align.calls.push(args);
      return align.override ? (align.override() as ReturnType<typeof ScenePkg.proposeAlignment>) : real.proposeAlignment(...args);
    },
  };
});

type P = [number, number];
const W = 800, H = 520;
const RECT = { left: 0, top: 0, width: W, height: H, right: W, bottom: H, x: 0, y: 0, toJSON: () => ({}) };
const deg = (d: number) => (d * Math.PI) / 180;
const rect = (w: number, d: number): P[] => [[0, 0], [w, 0], [w, d], [0, d]];

const door = (id: string, wallIndex: number, offset: number) => ({ id, wallIndex, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset, swing: 'NONE' });
type SpaceOver = { x?: number; z?: number; rotationY?: number; placed?: boolean; levelId?: string; polygon?: P[]; openings?: unknown[]; scanPose?: { x: number; z: number; rotationY: number } | null; name?: string };
const space = (id: string, o: SpaceOver = {}) => ({
  id, levelId: o.levelId ?? 'l0', kind: 'ROOM', roomType: null, x: o.x ?? 0, z: o.z ?? 0, rotationY: o.rotationY ?? 0, elevation: 0, placed: o.placed ?? true, scanPose: o.scanPose ?? null,
  room: { id: `r-${id}`, name: o.name ?? id, ceilingHeight: 2.6, floorPolygon: o.polygon ?? rect(4, 3), invalid: false, openings: o.openings ?? [], structureOpenings: [], structures: [], raisedAreas: [] },
});
/** A (4 x 3 at the origin) and B (4 x 3, its left face 15 cm right of A's right face); a door between them when `doors`. */
function makeHome(o: { doors?: boolean; bX?: number; extra?: ReturnType<typeof space>[]; updatedAt?: string; bScan?: SpaceOver['scanPose'] } = {}): HomeDetail {
  const doors = o.doors ?? false;
  return {
    id: 'h1', name: 'Home', customName: null, createdAt: '', updatedAt: o.updatedAt ?? 'u1',
    levels: [{ id: 'l0', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l1', name: 'First', elevation: 2.8, sortOrder: 1 }],
    spaces: [
      space('a', { openings: doors ? [door('da', 1, 1.0)] : [] }),
      // B's door sits 8 cm off A's along the wall.
      space('b', { x: o.bX ?? 4.15, z: 0, openings: doors ? [door('db', 3, 1.02)] : [], scanPose: o.bScan ?? null }),
      space('up', { levelId: 'l1', polygon: rect(5, 4) }),
      ...(o.extra ?? []),
    ],
    connections: doors ? [{ id: 'c1', kind: 'DOOR', spaceAId: 'a', openingAId: 'da', spaceBId: 'b', openingBId: 'db', params: null, source: 'CAPTURE', stale: false }] : [],
  } as unknown as HomeDetail;
}

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLElement | undefined;
let frames: (() => void)[] = [];
let spyRect: { mockRestore: () => void } | undefined;
const onClose = vi.fn();
const onDirty = vi.fn();
let queryClient: QueryClient;

interface HostProps { home: HomeDetail; viewAngle: number; initialSelected: string | null; levelId: string }
const HostProps = createContext<HostProps>(null as unknown as HostProps);
/** The route element: the panel needs a data router (it blocks in-app navigation while the draft is dirty). */
function Host() {
  const { home, viewAngle, initialSelected, levelId } = useContext(HostProps);
  const [selected, setSelected] = useState<string | null>(initialSelected);
  return <HomePlacementPanel home={home} levelId={levelId} viewAngle={viewAngle} selectedSpaceId={selected} onSelect={setSelected} onClose={onClose} onDirtyChange={onDirty} />;
}
let router: ReturnType<typeof createMemoryRouter>;
const tree = (home: HomeDetail, viewAngle: number, initialSelected: string | null, levelId = 'l0') => (
  <QueryClientProvider client={queryClient}>
    <HostProps.Provider value={{ home, viewAngle, initialSelected, levelId }}>
      <RouterProvider router={router} />
    </HostProps.Provider>
  </QueryClientProvider>
);
async function mount(home: HomeDetail, viewAngle = 0, initialSelected: string | null = null) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  router = createMemoryRouter([{ path: '/', element: <Host /> }, { path: '/away', element: <p data-testid="away">away</p> }], { initialEntries: ['/'] });
  await act(async () => { root!.render(tree(home, viewAngle, initialSelected)); });
}
const rerender = async (home: HomeDetail, viewAngle = 0, levelId = 'l0') => { await act(async () => { root!.render(tree(home, viewAngle, null, levelId)); }); };

beforeEach(() => {
  queryClient = new QueryClient();
  frames = [];
  spyRect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(RECT);
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  api.save.mockReset();
  api.refetch.mockReset();
  align.calls = [];
  align.override = null;
  onClose.mockReset();
  onDirty.mockReset();
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  spyRect?.mockRestore();
  vi.unstubAllGlobals();
});

const q = (id: string) => host!.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const qa = (id: string) => [...host!.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const svg = () => host!.querySelector<SVGSVGElement>('[data-testid="home-plan"]')!;
const click = async (el: Element | null | undefined) => { await act(async () => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); };
const ptr = (type: string, c: P, o: { buttons?: number; alt?: boolean } = {}) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(c[0]), clientY: Math.round(c[1]), button: 0, buttons: o.buttons ?? 1, altKey: o.alt ?? false });
const flushFrames = async () => { await act(async () => { while (frames.length) frames.shift()!(); }); };
/** A key on the plan (where the shortcuts live) unless another target is given. */
const press = async (key: string, o: { shift?: boolean; ctrl?: boolean; alt?: boolean; meta?: boolean } = {}, target?: Element) => {
  await act(async () => {
    (target ?? svg()).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, shiftKey: o.shift, ctrlKey: o.ctrl, altKey: o.alt, metaKey: o.meta }));
  });
};

/** The same projection the panel's plan uses (frozen base extent). */
const projection = (h: HomeDetail, viewAngle = 0) => {
  const extent = placementFitExtent(homePlan(h, 'l0'), viewAngle)!;
  return fit(extent, viewAngle);
};
const centreOf = (h: HomeDetail, id: string): Vec2 => {
  const s = h.spaces.find((x) => x.id === id)!;
  const c = placementPivot(s.room.floorPolygon.map((p) => [p[0], p[1]] as Vec2));
  if (s.placed) return placementToHome(s, c);
  const stripped = homePlan(h, 'l0').rooms.find((r) => r.spaceId === id)!;
  return placementToHome(stripPoseOf(stripped.polygon, s.room.floorPolygon), c);
};
/** Press on `from`, move to `to` (home metres), release there. */
async function drag(h: HomeDetail, from: Vec2, to: Vec2, o: { viewAngle?: number; alt?: boolean } = {}) {
  const f = projection(h, o.viewAngle ?? 0);
  const a = f.project(from), b = f.project(to);
  const mid: P = [a[0] + (b[0] - a[0]) / 2, a[1] + (b[1] - a[1]) / 2];
  await act(async () => { svg().dispatchEvent(ptr('pointerdown', a, { alt: o.alt })); });
  await act(async () => { svg().dispatchEvent(ptr('pointermove', mid, { alt: o.alt })); });
  await flushFrames();
  await act(async () => { svg().dispatchEvent(ptr('pointermove', b, { alt: o.alt })); });
  await flushFrames();
  await act(async () => { svg().dispatchEvent(ptr('pointerup', b, { buttons: 0, alt: o.alt })); });
}
const savedBody = () => api.save.mock.calls[0]![1] as { baseUpdatedAt: string; spaces: { id: string; x: number; z: number; rotationY: number }[] };
const saveButton = () => q('placement-save') as HTMLButtonElement;
const selectedId = () => host!.querySelector('[aria-pressed="true"][data-space-id]')?.getAttribute('data-space-id') ?? null;

it('shows the banner, the rescan line, the footer and keeps Kaydet off until something moved', async () => {
  await mount(makeHome());
  expect(q('placement-banner')?.textContent).toBe('homes.placement.banner');
  expect(q('placement-after-note')?.textContent).toBe('homes.placement.afterNote');
  expect(q('placement-footer')?.textContent).toBe('homes.placement.footer');
  expect(saveButton().disabled).toBe(true);
  expect((q('placement-rotate-left') as HTMLButtonElement).disabled).toBe(true);
  expect((q('placement-undo') as HTMLButtonElement).disabled).toBe(true);
  expect(q('placement-selected')).toBeNull();
  // The other level is a faint ghost, not a room of the plan.
  expect(qa('home-plan-ghost')).toHaveLength(1);
  expect(host!.querySelector('[data-space-id="up"]')).toBeNull();
});

it('a tap selects the room under the pointer and does not move it', async () => {
  const h = makeHome();
  await mount(h);
  const f = projection(h);
  const at = f.project(centreOf(h, 'a'));
  await act(async () => { svg().dispatchEvent(ptr('pointerdown', at)); });
  await act(async () => { svg().dispatchEvent(ptr('pointerup', at, { buttons: 0 })); });
  expect(selectedId()).toBe('a');
  expect(q('placement-shift')?.textContent).toContain('homes.placement.shiftNone');
  expect(saveButton().disabled).toBe(true);
  expect(onDirty).not.toHaveBeenCalledWith(true);
});

it('dragging moves a room (snapping off), shows the shift, and Kaydet sends ONE put with only that room', async () => {
  const h = makeHome();
  await mount(h);
  await click(q('placement-snap'));
  const c = centreOf(h, 'b');
  await drag(h, c, [c[0] + 0.6, c[1] + 0.3]);
  expect(selectedId()).toBe('b');
  expect(saveButton().disabled).toBe(false);
  expect(onDirty).toHaveBeenCalledWith(true);
  // "Kayma: 60 cm sağa, 30 cm aşağı" (the screen readout; centimetres).
  const shift = q('placement-shift')!.textContent!;
  expect(shift).toContain('homes.placement.moveRight');
  expect(shift).toContain('homes.placement.moveDown');
  expect(shift).toContain('\\"cm\\":60');
  expect(shift).toContain('\\"cm\\":30');
  // The plan carries the manual tag.
  expect(host!.textContent).toContain('homes.placement.manual');
  api.save.mockResolvedValue({ ...h, updatedAt: 'u2' });
  await click(saveButton());
  expect(api.save).toHaveBeenCalledTimes(1);
  const body = savedBody();
  expect(api.save.mock.calls[0]![0]).toBe('h1');
  expect(body.baseUpdatedAt).toBe('u1');
  expect(body.spaces).toHaveLength(1);
  expect(body.spaces[0]!.id).toBe('b');
  expect(body.spaces[0]!.x).toBeCloseTo(4.75, 1);
  expect(body.spaces[0]!.z).toBeCloseTo(0.3, 1);
  expect(body.spaces[0]!.rotationY).toBe(0);
  // Success: the cache gets the answer and the mode ends.
  expect(queryClient.getQueryData(['homes', 'h1'])).toMatchObject({ updatedAt: 'u2' });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('while a room is dragged it is drawn by transform only and its shared wall is hidden; at rest there is no transform', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  await click(q('placement-snap'));
  const walls = qa('home-plan-shared-wall').length;
  expect(walls).toBeGreaterThan(0);
  const f = projection(h);
  const c = centreOf(h, 'b');
  await act(async () => { svg().dispatchEvent(ptr('pointerdown', f.project(c))); });
  await act(async () => { svg().dispatchEvent(ptr('pointermove', f.project([c[0] + 0.12, c[1]]))); });
  await flushFrames();
  const moving = qa('home-plan-moving');
  expect(moving.length).toBeGreaterThan(0);
  expect(moving[0]!.getAttribute('transform')).toMatch(/^matrix\(/);
  expect(qa('home-plan-shared-wall')).toHaveLength(0);
  // The moving polygon, carried by the matrix, lands 0.12 m to the right of where it was drawn.
  const m = /matrix\(([^)]*)\)/.exec(moving[0]!.getAttribute('transform')!)![1]!.split(' ').map(Number);
  const pts = moving[0]!.querySelector('polygon')!.getAttribute('points')!.split(' ').map((s) => s.split(',').map(Number) as P);
  const p0 = pts[0]!;
  const shown: P = [m[0]! * p0[0] + m[2]! * p0[1] + m[4]!, m[1]! * p0[0] + m[3]! * p0[1] + m[5]!];
  const expected = f.project([4.15 + 0.12, 0]);
  // (the test pointer is whole pixels: 1 px of slack)
  expect(Math.abs(shown[0] - expected[0])).toBeLessThan(1.5);
  expect(Math.abs(shown[1] - expected[1])).toBeLessThan(1.5);
  await act(async () => { svg().dispatchEvent(ptr('pointerup', f.project([c[0] + 0.12, c[1]]), { buttons: 0 })); });
  expect(qa('home-plan-moving')).toHaveLength(0);
  // At rest the shared wall is back, drawn at the new 27 cm gap (a body exists up to 30 cm): the same single body as before.
  expect(qa('home-plan-shared-wall')).toHaveLength(walls);
});

it('arrow keys nudge 1 cm, Shift 5 cm, mapped through the view angle', async () => {
  const angle = deg(-16);
  const h = makeHome();
  await mount(h, angle, 'b');
  await press('ArrowRight');
  await press('ArrowDown', { shift: true });
  api.save.mockResolvedValue(h);
  await click(saveButton());
  const s = savedBody().spaces[0]!;
  // Screen right = home rotatePlanPoint([1, 0], -angle); screen down = rotatePlanPoint([0, 1], -angle).
  const right = rotatePlanPoint([0.01, 0], -angle), down = rotatePlanPoint([0, 0.05], -angle);
  expect(s.x).toBeCloseTo(4.15 + right[0] + down[0], 9);
  expect(s.z).toBeCloseTo(right[1] + down[1], 9);
});

it('[ and ] turn the selected room 1 degree about its centroid, also when AltGr is held (Turkish keyboard)', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  await press('[', { ctrl: true, alt: true });
  api.save.mockResolvedValue(h);
  await click(saveButton());
  const s = savedBody().spaces[0]!;
  expect(s.rotationY).toBeCloseTo(deg(1), 9);
  const b = h.spaces.find((x) => x.id === 'b')!;
  const c = placementPivot(b.room.floorPolygon.map((p) => [p[0], p[1]] as Vec2));
  const before = placementToHome(b, c), after = placementToHome(s, c);
  expect(after[0]).toBeCloseTo(before[0], 9);
  expect(after[1]).toBeCloseTo(before[1], 9);
});

it(']' + ' turns the other way and the shift line reports degrees', async () => {
  await mount(makeHome(), 0, 'b');
  await press(']');
  expect(q('placement-shift')!.textContent).toContain('homes.placement.turned');
  expect(q('placement-shift')!.textContent).toContain('\\"deg\\":\\"1\\"');
});

it('+-90 degrees sit under Gelişmiş and ask first', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  expect(q('placement-turn-left90')).toBeNull();
  await click(q('placement-advanced'));
  await click(q('placement-turn-left90'));
  expect(q('placement-dialog')).not.toBeNull();
  await click(q('placement-dialog-cancel'));
  expect(q('placement-dialog')).toBeNull();
  expect(saveButton().disabled).toBe(true);
  await click(q('placement-turn-left90'));
  await click(q('placement-dialog-confirm'));
  expect(saveButton().disabled).toBe(false);
  api.save.mockResolvedValue(h);
  await click(saveButton());
  expect(savedBody().spaces[0]!.rotationY).toBeCloseTo(Math.PI / 2, 9);
});

it('snap on holds the gap of a shared wall and turns parallel; off, or with Alt held, the room goes where the pointer is', async () => {
  const h = makeHome();
  // Snap on (default): B is dragged 5 cm further away from A; the 15 cm gap is held, so x stays.
  await mount(h);
  const c = centreOf(h, 'b');
  await drag(h, c, [c[0] + 0.05, c[1] + 0.2]);
  api.save.mockResolvedValue(h);
  await click(saveButton());
  expect(savedBody().spaces[0]!.x).toBeCloseTo(4.15, 1);
  expect(Math.abs(savedBody().spaces[0]!.x - 4.15)).toBeLessThan(0.006); // held to the pixel, not 5 cm away
  expect(savedBody().spaces[0]!.z).toBeCloseTo(0.2, 1);
  act(() => root!.unmount());
  host!.remove();

  // Alt held: the same drag is free.
  api.save.mockClear();
  await mount(h);
  await drag(h, c, [c[0] + 0.05, c[1] + 0.2], { alt: true });
  await click(saveButton());
  expect(savedBody().spaces[0]!.x).toBeCloseTo(4.2, 1);
  expect(savedBody().spaces[0]!.x - 4.15).toBeGreaterThan(0.03);
  act(() => root!.unmount());
  host!.remove();

  // Switch off: free as well.
  api.save.mockClear();
  await mount(h);
  await click(q('placement-snap'));
  await drag(h, c, [c[0] + 0.05, c[1] + 0.2]);
  await click(saveButton());
  expect(savedBody().spaces[0]!.x - 4.15).toBeGreaterThan(0.03);
});

it('door chips show the live status, and a door snap lines the doors up', async () => {
  const h = makeHome({ doors: true });
  await mount(h, 0, 'b');
  const chip = q('home-plan-door-chip-c1')!;
  expect(chip.textContent).toBe('homes.placement.doorOffset{"cm":8}');
  expect(chip.getAttribute('data-matched')).toBeNull();
  // Dragging B 7 cm the way that brings the doors closer (within the 10 cm snap radius) lines them up: 8 cm off -> matched.
  await click(q('placement-snap')); // off: the chip follows the free pose
  await click(q('placement-snap')); // on again
  const c = centreOf(h, 'b');
  await drag(h, c, [c[0], c[1] - 0.07]); // past the 4 px drag threshold, within the snap radius
  const after = q('home-plan-door-chip-c1')!;
  expect(after.textContent).toBe('homes.placement.doorMatched');
  expect(after.getAttribute('data-matched')).toBe('true');
  api.save.mockResolvedValue(h);
  await click(saveButton());
  expect(savedBody().spaces[0]!.z).toBeCloseTo(-0.08, 2);
});

it('undo (button and Ctrl/Cmd+Z) steps back one gesture at a time', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  await click(q('placement-snap'));
  const c = centreOf(h, 'b');
  await drag(h, c, [c[0] + 0.5, c[1]]);
  await press('ArrowUp');
  expect((q('placement-undo') as HTMLButtonElement).disabled).toBe(false);
  await click(q('placement-undo')); // the nudge
  api.save.mockResolvedValue(h);
  await click(saveButton());
  expect(savedBody().spaces[0]!.x).toBeCloseTo(4.65, 1);
  expect(savedBody().spaces[0]!.z).toBeCloseTo(0, 1);
  api.save.mockClear();
  await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })); });
  expect(saveButton().disabled).toBe(true); // back to the start: nothing moved
  expect((q('placement-undo') as HTMLButtonElement).disabled).toBe(true);
  expect(onDirty).toHaveBeenLastCalledWith(false);
  // Cmd+Z too, with nothing to undo it is harmless.
  await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true })); });
  expect(saveButton().disabled).toBe(true);
});

it('nudges of one burst share an undo step', async () => {
  await mount(makeHome(), 0, 'b');
  await press('ArrowRight');
  await press('ArrowRight');
  await press('ArrowRight');
  await click(q('placement-undo'));
  expect(saveButton().disabled).toBe(true);
});

it('Vazgeç closes at once without changes, and asks when there are changes', async () => {
  await mount(makeHome(), 0, 'b');
  await click(q('placement-cancel'));
  expect(onClose).toHaveBeenCalledTimes(1);
  onClose.mockClear();
  await press('ArrowRight');
  await click(q('placement-cancel'));
  expect(onClose).not.toHaveBeenCalled();
  expect(q('placement-dialog')).not.toBeNull();
  await click(q('placement-dialog-cancel')); // "Düzenlemeye devam et"
  expect(q('placement-dialog')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  await click(q('placement-cancel'));
  await click(q('placement-dialog-confirm'));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(api.save).not.toHaveBeenCalled();
});

it('crossings are drawn red and warned about on save; the user can still save', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  await click(q('placement-snap'));
  const c = centreOf(h, 'b');
  await drag(h, c, [c[0] - 0.3, c[1]]); // B's left face is now 15 cm inside A
  // The analysis is throttled (~120 ms trailing) but the release recomputes at once.
  expect(qa('home-plan-crossing').length).toBeGreaterThan(0);
  expect(q('placement-crossing')?.textContent).toContain('homes.placement.crossing');
  expect(q('placement-crossing')?.textContent).toContain('"cm":15');
  await click(saveButton());
  expect(api.save).not.toHaveBeenCalled();
  expect(q('placement-dialog')!.textContent).toContain('homes.placement.saveWarnTitle{"count":1}');
  await click(q('placement-dialog-cancel'));
  expect(api.save).not.toHaveBeenCalled();
  api.save.mockResolvedValue(h);
  await click(saveButton());
  await click(q('placement-dialog-confirm'));
  expect(api.save).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalled();
});

it('a move over 1 m asks before saving', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  await click(q('placement-snap'));
  const c = centreOf(h, 'b');
  await drag(h, c, [c[0] + 1.4, c[1]]);
  await click(saveButton());
  expect(api.save).not.toHaveBeenCalled();
  expect(qa('placement-far')[0]!.textContent).toContain('homes.placement.farMove');
  api.save.mockResolvedValue(h);
  await click(q('placement-dialog-confirm'));
  expect(api.save).toHaveBeenCalledTimes(1);
});

it('thickness chips on a selected shared wall move the selected room only when clicked', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  expect(q('placement-walls')!.textContent).toContain('homes.placement.sharedWall{"cm":15}');
  expect(q('placement-thickness')).toBeNull();
  const row = host!.querySelector('[data-testid^="placement-wall-"] button') as HTMLElement;
  await click(row);
  expect(q('placement-thickness')).not.toBeNull();
  expect(saveButton().disabled).toBe(true); // showing the chips changed nothing
  expect(qa('home-plan-shared-wall').some((el) => el.getAttribute('data-active') === 'true')).toBe(true);
  await click(q('placement-thickness-25'));
  expect(saveButton().disabled).toBe(false);
  api.save.mockResolvedValue(h);
  await click(saveButton());
  expect(savedBody().spaces).toHaveLength(1);
  expect(savedBody().spaces[0]!.x).toBeCloseTo(4.25, 9);
  expect(savedBody().spaces[0]!.z).toBeCloseTo(0, 9);
});

it('a gap over 20 cm carries the load-bearing note; over 30 cm it says thick wall, void or chimney', async () => {
  await mount(makeHome({ bX: 4.22 }), 0, 'b');
  expect(q('placement-walls')!.textContent).toContain('homes.placement.loadBearing');
  act(() => root!.unmount());
  host!.remove();
  await mount(makeHome({ bX: 4.45 }), 0, 'b');
  expect(q('placement-thick')?.textContent).toContain('homes.placement.thickGap{"cm":45}');
  expect(q('placement-walls')).toBeNull();
});

it('Taramadaki yere dön: offered when the scan pose differs, restores it and survives save', async () => {
  const h = makeHome({ bScan: { x: 4.4, z: 0.25, rotationY: 0 } });
  await mount(h, 0, 'b');
  // The room carries "elle yerleştirildi" and the rescan note because it was placed by hand (it has a scan pose).
  expect(q('placement-manual')!.textContent).toContain('homes.placement.rescanNote');
  const button = q('placement-restore-scan')!;
  await click(button);
  expect(q('placement-restore-scan')).toBeNull();
  api.save.mockResolvedValue(h);
  await click(saveButton());
  expect(savedBody().spaces[0]).toEqual({ id: 'b', x: 4.4, z: 0.25, rotationY: 0 });
});

it('an unplaced room is dragged out of the frozen strip into the plan and is saved with its pose', async () => {
  const u = space('u', { placed: false, polygon: rect(2, 2), name: 'Strip room' });
  const h = makeHome({ extra: [u] });
  await mount(h);
  await click(q('placement-snap'));
  const stripBefore = host!.querySelector('[data-space-id="u"] polygon')!.getAttribute('points');
  const base = homePlan(h, 'l0').rooms.find((r) => r.spaceId === 'u')!;
  const c = centreOf(h, 'u');
  // Moving a PLACED room first does not shuffle the strip.
  const cb = centreOf(h, 'b');
  await drag(h, cb, [cb[0], cb[1] + 0.2]);
  expect(host!.querySelector('[data-space-id="u"] polygon')!.getAttribute('points')).toBe(stripBefore);
  api.save.mockClear();
  await drag(h, c, [c[0] - 6, c[1] + 0.5]);
  expect(host!.querySelector('[data-space-id="u"] polygon')!.getAttribute('points')).not.toBe(stripBefore);
  api.save.mockResolvedValue(h);
  await click(saveButton());
  const body = savedBody();
  expect(body.spaces.map((s) => s.id).sort()).toEqual(['b', 'u']);
  const us = body.spaces.find((s) => s.id === 'u')!;
  expect(us.rotationY).toBe(0);
  expect(us.x).toBeCloseTo(base.polygon[0]![0] - 6, 1);
  expect(us.z).toBeCloseTo(base.polygon[0]![1] + 0.5, 1);
});

it('409: the home is refetched, the draft is kept for rooms whose base transform did not change, and the user is told', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  await press('ArrowRight'); // B draft
  await click(q('placement-snap'));
  const ca = centreOf(h, 'a');
  await drag(h, ca, [ca[0] - 0.3, ca[1]]); // A draft too
  api.save.mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'HOME_CHANGED', message: 'x' }));
  // The home changed elsewhere: A was moved by someone else, B was not.
  const fresh = makeHome({ updatedAt: 'u2' });
  fresh.spaces[0] = { ...fresh.spaces[0]!, x: 0.7 } as HomeDetail['spaces'][number];
  api.refetch.mockResolvedValue(fresh);
  await click(saveButton());
  expect(api.save).toHaveBeenCalledTimes(1);
  expect(api.refetch).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
  await rerender(fresh);
  expect(q('placement-notice')!.textContent).toBe('homes.placement.reloadedDropped{"count":1}');
  // B's nudge survived; A's draft was dropped; Kaydet works against the new base.
  api.save.mockResolvedValueOnce(fresh);
  await click(saveButton());
  expect(api.save).toHaveBeenCalledTimes(2);
  const second = api.save.mock.calls[1]![1] as { baseUpdatedAt: string; spaces: { id: string; x: number }[] };
  expect(second.baseUpdatedAt).toBe('u2');
  expect(second.spaces.map((s) => s.id)).toEqual(['b']);
  expect(second.spaces[0]!.x).toBeCloseTo(4.16, 9);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('409 when nothing the draft touched changed keeps everything and says so', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  await press('ArrowRight');
  await rerender({ ...h, updatedAt: 'u9' });
  expect(q('placement-notice')!.textContent).toBe('homes.placement.reloaded');
  expect(saveButton().disabled).toBe(false);
});

it('a stair overlap answer keeps the draft and shows its own text', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  await press('ArrowRight');
  api.save.mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'STAIR_OVERLAP', message: 'x' }));
  await click(saveButton());
  expect(q('placement-error')!.textContent).toBe('homes.placement.errors.stairOverlap');
  expect(api.refetch).not.toHaveBeenCalled();
  expect(saveButton().disabled).toBe(false);
  expect(onClose).not.toHaveBeenCalled();
});

it('the key handlers ignore keys while a dialog is open and arrows without a selection', async () => {
  const h = makeHome();
  await mount(h);
  await press('ArrowRight', {}, svg());
  expect(saveButton().disabled).toBe(true);
  act(() => root!.unmount());
  host!.remove();
  await mount(h, 0, 'b');
  await press('ArrowRight');
  await click(q('placement-cancel'));
  await press('ArrowRight', {}, q('placement-dialog')!);
  await click(q('placement-dialog-cancel'));
  api.save.mockResolvedValue(h);
  await click(saveButton());
  expect(savedBody().spaces[0]!.x).toBeCloseTo(4.16, 9); // one nudge, not two
});

// ---- review fixes (P3-3d web layout mode) --------------------------------------------------------------------------------------
const key = async (k: string, o: { shift?: boolean; ctrl?: boolean; meta?: boolean } = {}, target: Element | Document = document) => {
  await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, shiftKey: o.shift, ctrlKey: o.ctrl, metaKey: o.meta })); });
};
const withId = <T extends Event>(event: T, id: number): T => { Object.defineProperty(event, 'pointerId', { value: id }); return event; };
const px = (h: HomeDetail, p: Vec2, viewAngle = 0): P => projection(h, viewAngle).project(p);
const down = async (at: P) => { await act(async () => { svg().dispatchEvent(ptr('pointerdown', at)); }); };
const move = async (at: P) => { await act(async () => { svg().dispatchEvent(ptr('pointermove', at)); }); await flushFrames(); };
const up = async (at: P) => { await act(async () => { svg().dispatchEvent(ptr('pointerup', at, { buttons: 0 })); }); };

it('a drag at a view angle moves the room the way the screen shows (right and down on screen, not in the home frame)', async () => {
  const angle = deg(-16);
  const h = makeHome();
  await mount(h, angle);
  await click(q('placement-snap'));
  const c = centreOf(h, 'b');
  const delta = rotatePlanPoint([0.6, 0.3], -angle); // 60 cm right and 30 cm down on screen, as a home-frame step
  await drag(h, c, [c[0] + delta[0], c[1] + delta[1]], { viewAngle: angle });
  const shift = q('placement-shift')!.textContent!;
  expect(shift).toContain('homes.placement.moveRight');
  expect(shift).toContain('homes.placement.moveDown');
  expect(shift).toContain('\\"cm\\":60');
  expect(shift).toContain('\\"cm\\":30');
  api.save.mockResolvedValue(h);
  await click(saveButton());
  const s = savedBody().spaces[0]!;
  expect(s.x).toBeCloseTo(4.15 + delta[0], 1);
  expect(s.z).toBeCloseTo(delta[1], 1);
});

it('a press that stays under the drag threshold only selects: no gesture, no draft, no transform', async () => {
  const h = makeHome();
  await mount(h);
  const at = px(h, centreOf(h, 'b'));
  await down(at);
  await move([at[0] + 2, at[1] + 1]);
  expect(qa('home-plan-moving')).toHaveLength(0);
  await up([at[0] + 2, at[1] + 1]);
  expect(selectedId()).toBe('b');
  expect(saveButton().disabled).toBe(true);
  expect(onDirty).not.toHaveBeenCalledWith(true);
});

it('pointercancel reverts the drag to where it started and commits nothing', async () => {
  const h = makeHome();
  await mount(h);
  await click(q('placement-snap'));
  const c = centreOf(h, 'b');
  await down(px(h, c));
  await move(px(h, [c[0] + 0.7, c[1]]));
  expect(qa('home-plan-moving').length).toBeGreaterThan(0);
  await act(async () => { svg().dispatchEvent(ptr('pointercancel', px(h, [c[0] + 0.7, c[1]]), { buttons: 0 })); });
  expect(qa('home-plan-moving')).toHaveLength(0);
  expect(saveButton().disabled).toBe(true);
  expect(q('placement-shift')!.textContent).toContain('homes.placement.shiftNone');
  expect(onDirty).not.toHaveBeenCalledWith(true);
  // Late pointer events of the dead gesture change nothing.
  await move(px(h, [c[0] + 1, c[1]]));
  await up(px(h, [c[0] + 1, c[1]]));
  expect(saveButton().disabled).toBe(true);
});

it('Escape cancels the drag in progress: the room is back at the gesture start and nothing is committed', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  await click(q('placement-snap'));
  const c = centreOf(h, 'b');
  await down(px(h, c));
  await move(px(h, [c[0] + 0.7, c[1]]));
  expect(qa('home-plan-moving').length).toBeGreaterThan(0);
  expect((q('placement-undo') as HTMLButtonElement).disabled).toBe(true);
  await key('Escape');
  expect(qa('home-plan-moving')).toHaveLength(0);
  expect(q('placement-shift')!.textContent).toContain('homes.placement.shiftNone');
  await move(px(h, [c[0] + 1.2, c[1]]));
  await up(px(h, [c[0] + 1.2, c[1]]));
  expect(saveButton().disabled).toBe(true);
  expect(onDirty).not.toHaveBeenCalledWith(true);
  // Escape without a drag does nothing.
  await key('Escape');
  expect(saveButton().disabled).toBe(true);
});

it('a second pointer going down during a drag is ignored, and its moves and release do not touch the drag', async () => {
  const h = makeHome();
  await mount(h);
  await click(q('placement-snap'));
  const cb = centreOf(h, 'b'), ca = centreOf(h, 'a');
  await down(px(h, cb));
  await move(px(h, [cb[0] + 0.5, cb[1]]));
  await act(async () => { svg().dispatchEvent(withId(ptr('pointerdown', px(h, ca)), 2)); });
  expect(selectedId()).toBe('b');
  await act(async () => { svg().dispatchEvent(withId(ptr('pointermove', px(h, [ca[0] - 1, ca[1]])), 2)); });
  await flushFrames();
  await act(async () => { svg().dispatchEvent(withId(ptr('pointerup', px(h, [ca[0] - 1, ca[1]]), { buttons: 0 }), 2)); });
  expect(qa('home-plan-moving').length).toBeGreaterThan(0); // still dragging with the first pointer
  await up(px(h, [cb[0] + 0.5, cb[1]]));
  api.save.mockResolvedValue(h);
  await click(saveButton());
  expect(savedBody().spaces.map((s) => s.id)).toEqual(['b']);
  expect(savedBody().spaces[0]!.x).toBeCloseTo(4.65, 1);
});

it('while a room is dragged Ctrl/Cmd+Z and the arrow keys do nothing to the history', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  await click(q('placement-snap'));
  await press('ArrowRight'); // history step 1: x 4.16
  const c = centreOf(h, 'b');
  await down(px(h, c));
  await move(px(h, [c[0] + 0.5, c[1]]));
  await key('z', { ctrl: true });
  await key('z', { meta: true });
  await press('ArrowLeft');
  await up(px(h, [c[0] + 0.5, c[1]]));
  // One undo of the drag lands on the nudge, which the mid-drag keys did not touch.
  await click(q('placement-undo'));
  api.save.mockResolvedValue(h);
  await click(saveButton());
  expect(savedBody().spaces[0]!.x).toBeCloseTo(4.16, 9);
});

it('arrows nudge only from the plan: on a toolbar button or a chip they keep their own meaning', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  await press('ArrowRight', {}, q('placement-rotate-left')!);
  await press('ArrowDown', {}, q('placement-advanced')!);
  await press('ArrowUp', {}, q('placement-snap')!);
  await press('ArrowDown', {}, q('placement-save')!);
  expect(saveButton().disabled).toBe(true);
  // On a room of the plan they do.
  await press('ArrowRight', {}, host!.querySelector('[data-space-id="b"]')!);
  expect(saveButton().disabled).toBe(false);
});

it('[ and ] ignore Cmd (Cmd+[ is the browser back); R and Shift+R turn 1 degree each way; Ctrl+R does nothing', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  await press('[', { meta: true });
  await press('r', { ctrl: true });
  await press('r', { meta: true });
  expect(saveButton().disabled).toBe(true);
  await press('r'); // left, like [
  await press('R', { shift: true });
  await press('R', { shift: true }); // right, like ]
  api.save.mockResolvedValue(h);
  await click(saveButton());
  expect(savedBody().spaces[0]!.rotationY).toBeCloseTo(-deg(1), 9);
});

it('a saved rotation is normalised: five quarter turns save as one', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  await click(q('placement-advanced'));
  for (let i = 0; i < 5; i++) {
    await click(q('placement-turn-left90'));
    await click(q('placement-dialog-confirm'));
  }
  api.save.mockResolvedValue(h);
  await click(saveButton());
  expect(savedBody().spaces[0]!.rotationY).toBeCloseTo(Math.PI / 2, 9);
});

it('the selected-room section is a polite live region with the shift, the door status and the notes as text', async () => {
  const h = makeHome({ doors: true });
  await mount(h, 0, 'b');
  const section = q('placement-selected')!;
  expect(section.getAttribute('aria-live')).toBe('polite');
  expect(section.getAttribute('aria-busy')).toBe('false');
  expect(section.closest('[aria-hidden="true"]')).toBeNull();
  expect(q('placement-doors')!.textContent).toBe('homes.placement.doorOffset{"cm":8}');
  expect(q('placement-shift')!.closest('[aria-hidden="true"]')).toBeNull();
  const c = centreOf(h, 'b');
  await down(px(h, c));
  await move(px(h, [c[0], c[1] + 0.3]));
  expect(q('placement-selected')!.getAttribute('aria-busy')).toBe('true'); // no announcements while the pointer moves
  await up(px(h, [c[0], c[1] + 0.3]));
  expect(q('placement-selected')!.getAttribute('aria-busy')).toBe('false');
});

it('the red walls of the dragged room ride the drag transform instead of lagging behind it', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  await click(q('placement-snap'));
  const c = centreOf(h, 'b');
  await down(px(h, c));
  await move(px(h, [c[0] - 0.3, c[1]])); // 15 cm into A: the first analysis runs at once
  await move(px(h, [c[0] - 0.4, c[1]])); // the pointer is ahead of the throttled analysis
  const ride = q('home-plan-moving-crossings')!;
  expect(ride).not.toBeNull();
  expect(ride.getAttribute('transform')).toMatch(/^matrix\(/);
  expect(ride.querySelector('[data-testid="home-plan-crossing"]')).not.toBeNull();
  await up(px(h, [c[0] - 0.4, c[1]]));
  expect(q('home-plan-moving-crossings')).toBeNull();
  expect(qa('home-plan-crossing').length).toBeGreaterThan(0); // at rest they are plain lines again
});

it('the toolbar is a plain group of buttons (no toolbar role that would promise arrow navigation)', async () => {
  await mount(makeHome());
  expect(host!.querySelector('[role="toolbar"]')).toBeNull();
  expect(host!.querySelector('[role="group"][aria-label="homes.placement.toolbar"]')).not.toBeNull();
});

it('in-app navigation away with an unsaved draft asks first: keep stays, discard goes; without changes it goes at once', async () => {
  const h = makeHome();
  await mount(h);
  await act(async () => { void router.navigate('/away'); });
  expect(router.state.location.pathname).toBe('/away'); // nothing to lose
  act(() => root!.unmount());
  host!.remove();

  await mount(h, 0, 'b');
  await press('ArrowRight');
  await act(async () => { void router.navigate('/away'); });
  expect(router.state.location.pathname).toBe('/');
  expect(q('placement-dialog')!.textContent).toContain('homes.placement.discardTitle');
  await click(q('placement-dialog-cancel'));
  expect(q('placement-dialog')).toBeNull();
  expect(router.state.location.pathname).toBe('/');
  expect(saveButton().disabled).toBe(false); // the draft is still there
  await act(async () => { void router.navigate('/away'); });
  await key('Escape'); // Escape keeps editing too
  expect(q('placement-dialog')).toBeNull();
  expect(router.state.location.pathname).toBe('/');
  await act(async () => { void router.navigate('/away'); });
  await click(q('placement-dialog-confirm'));
  expect(router.state.location.pathname).toBe('/away');
});

it('dialogs trap Tab, close on Escape and give the focus back to where it was', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  await press('ArrowRight');
  const cancel = q('placement-cancel') as HTMLButtonElement;
  cancel.focus();
  await click(cancel);
  const keep = q('placement-dialog-cancel')!, discard = q('placement-dialog-confirm')!;
  expect(document.activeElement).toBe(keep); // the safe button
  discard.focus();
  await key('Tab', {}, discard);
  expect(document.activeElement).toBe(keep); // forward from the last wraps to the first
  await key('Tab', { shift: true }, keep);
  expect(document.activeElement).toBe(discard); // backward from the first wraps to the last
  svg().focus();
  await key('Tab', {}, svg());
  expect(document.activeElement).toBe(keep); // focus that got out is pulled back in
  await key('Escape');
  expect(q('placement-dialog')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(cancel);
});

it('Ctrl/Cmd+Z does nothing while a dialog is open', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  await press('ArrowRight');
  await click(q('placement-cancel'));
  await key('z', { ctrl: true });
  await key('Escape');
  expect(saveButton().disabled).toBe(false);
  await key('z', { ctrl: true });
  expect(saveButton().disabled).toBe(true);
});

it('a level change starts the plan fresh: the zoom of the other level is not carried over', async () => {
  const h = makeHome();
  await mount(h);
  const camera = () => q('home-plan-camera')!.getAttribute('transform');
  const initial = camera();
  await click(host!.querySelector('[aria-label="homes.plan.zoomIn"]'));
  expect(camera()).not.toBe(initial);
  await rerender(h, 0, 'l1');
  expect(camera()).toBe(initial);
});

it('a room dragged past the edge of the plan stays in view: the fit grows with the draft, small moves do not rescale', async () => {
  const h = makeHome();
  await mount(h);
  await click(q('placement-snap'));
  const before = host!.querySelector('[data-space-id="a"] polygon')!.getAttribute('points');
  const cb = centreOf(h, 'b');
  await drag(h, cb, [cb[0], cb[1] + 0.2]); // inside the margin: the plan does not move
  expect(host!.querySelector('[data-space-id="a"] polygon')!.getAttribute('points')).toBe(before);
  await drag(h, [cb[0], cb[1] + 0.2], [cb[0] + 6, cb[1] + 0.2]);
  expect(host!.querySelector('[data-space-id="a"] polygon')!.getAttribute('points')).not.toBe(before);
  // B (4 m wide) sits entirely inside the new extent, so it is drawn inside the 800 x 520 view box.
  const xs = host!.querySelector('[data-space-id="b"] polygon')!.getAttribute('points')!.split(' ').map((p) => Number(p.split(',')[0]));
  expect(Math.max(...xs)).toBeLessThanOrEqual(800);
});

it('the history base follows the new home even when there was no draft: undoing back to the new stored pose is "no change"', async () => {
  const h = makeHome();
  await mount(h, 0, 'b');
  const fresh = makeHome({ bX: 4.25, updatedAt: 'u2' });
  await rerender(fresh);
  await press('ArrowRight');
  await press('ArrowLeft'); // back on B's new stored pose: the burst cancels out and leaves no undo step
  expect(saveButton().disabled).toBe(true);
  expect((q('placement-undo') as HTMLButtonElement).disabled).toBe(true);
});

it('the throttle timer is cleared when the panel unmounts mid-drag', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const h = makeHome();
    await mount(h);
    await click(q('placement-snap'));
    const baseline = vi.getTimerCount();
    const c = centreOf(h, 'b');
    await down(px(h, c));
    await move(px(h, [c[0] + 0.3, c[1]]));
    await move(px(h, [c[0] + 0.5, c[1]])); // a pending analysis behind the running timer
    expect(vi.getTimerCount()).toBeGreaterThan(baseline);
    act(() => root!.unmount());
    root = undefined;
    expect(vi.getTimerCount()).toBe(baseline);
  } finally {
    vi.useRealTimers();
  }
});

// ---- "Kaymalari duzelt" (spec section 7) ------------------------------------------------------------------------------------

const alignText = (id: string) => q(id)?.textContent ?? '';
/** The proposal runs in a 0 ms timer after the press (so "Hesaplanıyor…" can paint): let it run. */
const flushTimers = async () => { await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 0)); }); };
const runAlign = async (id: string) => { await click(q(id)); await flushTimers(); };
const roomPose = (x: number) => ({ x, z: 0, rotationY: 0 });
/** B only 5 cm from A (the band is 11 to 29 cm): the solver moves B right by about 6 cm; A, the larger-or-first room, stays. */
const tightHome = () => makeHome({ bX: 4.05 });

it('Kaymalari duzelt turns the proposal into the draft in ONE undo step; Kaydet sends only the moved room; nothing is saved before', async () => {
  const h = tightHome();
  await mount(h);
  expect(q('placement-align')).not.toBeNull();
  await runAlign('placement-align');
  expect(api.save).not.toHaveBeenCalled();
  // This level only: the engine is asked for the level of the plan.
  expect(align.calls).toHaveLength(1);
  expect(align.calls[0]![2]).toMatchObject({ levelIds: ['l0'], pinned: [] });
  expect(saveButton().disabled).toBe(false);
  expect(onDirty).toHaveBeenCalledWith(true);
  const move = alignText('placement-align-move-b');
  expect(move).toContain('homes.placement.align.moveLine');
  expect(move).toContain('homes.placement.moveRight');
  expect(q('placement-align-summary')).not.toBeNull();
  expect(alignText('placement-align-fixed')).toContain('a');
  // One step back reverts the whole proposal.
  await click(q('placement-undo'));
  expect(saveButton().disabled).toBe(true);
  expect((q('placement-undo') as HTMLButtonElement).disabled).toBe(true);
  expect(q('placement-align-summary')).toBeNull();
  // Again, then save: ONE put with only the moved room.
  await runAlign('placement-align');
  api.save.mockResolvedValue({ ...h, updatedAt: 'u2' });
  await click(saveButton());
  expect(api.save).toHaveBeenCalledTimes(1);
  expect(savedBody().spaces.map((x) => x.id)).toEqual(['b']);
  expect(savedBody().spaces[0]!.x).toBeGreaterThan(4.05);
});

it('"Tüm ev" asks the engine for every level', async () => {
  await mount(tightHome());
  await runAlign('placement-align-all');
  expect(align.calls).toHaveLength(1);
  expect(align.calls[0]![2]).not.toHaveProperty('levelIds');
  expect(alignText('placement-align-summary')).toContain('homes.placement.align.scopeHome');
});

it('a pinned room is passed in the options and never moves: the neighbour moves instead', async () => {
  const h = tightHome();
  await mount(h, 0, 'b');
  const pin = q('placement-pin') as HTMLButtonElement;
  expect(pin.getAttribute('aria-pressed')).toBe('false');
  await click(pin);
  expect(pin.getAttribute('aria-pressed')).toBe('true');
  expect(q('placement-pinned-note')).not.toBeNull();
  await runAlign('placement-align');
  expect(align.calls[0]![2]).toMatchObject({ pinned: ['b'] });
  api.save.mockResolvedValue({ ...h, updatedAt: 'u2' });
  await click(saveButton());
  expect(savedBody().spaces.map((x) => x.id)).toEqual(['a']);
  expect(q('placement-align-move-b')).toBeNull();
});

it('with nothing to fix it says so and changes nothing', async () => {
  await mount(makeHome());
  await runAlign('placement-align');
  expect(alignText('placement-align-none')).toBe('homes.placement.align.none');
  expect(saveButton().disabled).toBe(true);
  expect((q('placement-undo') as HTMLButtonElement).disabled).toBe(true);
  expect(q('placement-align-moves')).toBeNull();
});

it('a big real proposal (over 15 cm) is highlighted, a small one is not', async () => {
  // B overlaps A by 6 cm: it has to move 17 cm.
  await mount(makeHome({ bX: 3.94 }));
  await runAlign('placement-align');
  expect(q('placement-align-big-b')?.textContent).toBe('homes.placement.align.big');
  act(() => root?.unmount());
  host?.remove();
  await mount(tightHome());
  await runAlign('placement-align');
  expect(q('placement-align-move-b')).not.toBeNull();
  expect(q('placement-align-big-b')).toBeNull();
});

it('the summary: moves through the view angle, fixed rooms, before to after, every residual in plain words, blocked rooms, big moves', async () => {
  const h = makeHome({ extra: [space('c', { x: 0, z: 3.45 })] });
  align.override = () => ({
    draft: { b: roomPose(4.21) },
    moves: [
      { spaceId: 'b', dx: 0.06, dz: -0.09, dRotationDeg: 0.1 },
      { spaceId: 'c', dx: 0.2, dz: 0, dRotationDeg: 0 },
    ],
    fixedSpaceIds: ['a'],
    before: { crossings: 6, flagged: 2, overlaps: 1 },
    after: { crossings: 1, flagged: 0, overlaps: 1 },
    residual: [
      { pairKey: 'a:1|b:3', spaceIds: ['a', 'b'], wallIndexes: [1, 3], d: 0.31, reason: 'THICK' },
      { pairKey: 'a:2|b:0', spaceIds: ['a', 'b'], wallIndexes: [2, 0], d: 0.31, reason: 'THICK' },
      { pairKey: 'a|c', spaceIds: ['a', 'c'], wallIndexes: null, d: null, reason: 'NESTED' },
      { pairKey: 'b:1|c:3', spaceIds: ['b', 'c'], wallIndexes: [1, 3], d: 0.01, reason: 'UNSOLVABLE' },
      { pairKey: 'door:c1', spaceIds: ['a', 'b'], wallIndexes: null, d: -0.034, reason: 'DOOR_OFFSET' },
      { pairKey: 'a:0|c:2', spaceIds: ['a', 'c'], wallIndexes: [0, 2], d: 0.02, reason: 'BOTH_FIXED' },
      { pairKey: 'b:0|c:2', spaceIds: ['b', 'c'], wallIndexes: [0, 2], d: 0.02, reason: 'LIMIT' },
    ],
    blocked: [{ spaceId: 'c', connectionId: 'st1' }],
  });
  // Turned half a circle: the screen's right is the home's left.
  await mount(h, Math.PI);
  await runAlign('placement-align');
  const b = alignText('placement-align-move-b');
  expect(b).toContain('homes.placement.moveLeft');
  expect(b).toContain('homes.placement.moveDown');
  expect(b).toContain('\\"cm\\":6');
  expect(b).toContain('\\"cm\\":9');
  expect(b).toContain('homes.placement.turned');
  expect(b).toContain('\\"deg\\":\\"0.1\\"');
  expect(q('placement-align-big-b')).toBeNull();
  expect(q('placement-align-big-c')?.textContent).toBe('homes.placement.align.big');
  expect(alignText('placement-align-fixed')).toContain('"names":"a"');
  expect(alignText('placement-align-count-crossings')).toContain('homes.placement.align.alignCrossings{"before":6,"after":1}');
  expect(alignText('placement-align-count-flagged')).toContain('"before":2,"after":0');
  expect(alignText('placement-align-count-overlaps')).toContain('alignOverlaps');
  expect(alignText('placement-align-residual-NESTED')).toContain('homes.placement.align.residualNested');
  expect(alignText('placement-align-residual-UNSOLVABLE')).toContain('homes.placement.align.residualUnsolvable');
  // The two wall pairs of a and b say it once.
  expect(qa('placement-align-residual-THICK')).toHaveLength(1);
  expect(alignText('placement-align-residual-THICK')).toContain('"cm":31');
  expect(alignText('placement-align-residual-DOOR_OFFSET')).toContain('"cm":3}');
  expect(alignText('placement-align-blocked')).toContain('homes.placement.align.blocked');
  // Both-fixed and limit have their own words, with the room names.
  expect(alignText('placement-align-residual-BOTH_FIXED')).toContain('homes.placement.align.residualBothFixed{"a":"a","b":"c"}');
  expect(alignText('placement-align-residual-LIMIT')).toContain('homes.placement.align.residualLimit{"a":"b","b":"c"}');
  expect(alignText('placement-align-residual-DOOR_OFFSET')).toContain('homes.placement.align.residualDoor{"a":"a","b":"b","cm":3}');
});

it('a change after the proposal hides its summary', async () => {
  await mount(tightHome(), 0, 'b');
  await runAlign('placement-align');
  expect(q('placement-align-summary')).not.toBeNull();
  await press('ArrowRight');
  expect(q('placement-align-summary')).toBeNull();
});

/** The timers of the pending proposal, run by hand: the order of "paint Hesaplanıyor…" and "solve" does not depend on the machine. */
const withFakeTimers = async (body: () => Promise<void>) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await body();
  } finally {
    vi.useRealTimers();
  }
};
const runPendingTimers = async () => { await act(async () => { vi.advanceTimersByTime(5); }); };

it('the proposal runs after the press, not in the click: "Hesaplanıyor…" shows first, the buttons and edits wait, then the summary', () => withFakeTimers(async () => {
  await mount(tightHome(), 0, 'b');
  await click(q('placement-align'));
  expect(align.calls).toHaveLength(0);
  expect(alignText('placement-align-computing')).toBe('homes.placement.align.computing');
  for (const id of ['placement-align', 'placement-align-all', 'placement-undo', 'placement-rotate-left', 'placement-pin', 'placement-cancel', 'placement-save']) expect((q(id) as HTMLButtonElement).disabled, id).toBe(true);
  // A second press while it waits does nothing; the arrow keys do not edit the draft either.
  await click(q('placement-align'));
  await press('ArrowRight');
  expect(vi.getTimerCount()).toBe(1);
  await runPendingTimers();
  expect(align.calls).toHaveLength(1);
  expect(q('placement-align-computing')).toBeNull();
  expect(q('placement-align-summary')).not.toBeNull();
  expect((q('placement-align') as HTMLButtonElement).disabled).toBe(false);
  // The arrow key was ignored: the only move in the proposal is the solver's (B moves right by the 6 cm the gap lacked).
  expect(alignText('placement-align-move-b')).toContain('homes.placement.moveRight');
  expect(alignText('placement-align-move-b')).toContain('\\"cm\\":6');
}));

it('unmounting while the proposal is pending clears the timer: it never runs', () => withFakeTimers(async () => {
  await mount(tightHome(), 0, 'b');
  await click(q('placement-align'));
  expect(vi.getTimerCount()).toBe(1);
  act(() => root?.unmount());
  root = undefined;
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(50);
  expect(align.calls).toHaveLength(0);
}));

it('a plan that changes under the pending proposal cancels it and says so', () => withFakeTimers(async () => {
  const h = tightHome();
  await mount(h, 0, 'b');
  await click(q('placement-align'));
  // Another version of the plan arrives before the timer runs: the proposal was for the old one.
  await rerender({ ...h, updatedAt: 'u2' } as HomeDetail);
  await runPendingTimers();
  expect(align.calls).toHaveLength(0);
  expect(q('placement-align-computing')).toBeNull();
  expect(q('placement-align-summary')).toBeNull();
  expect(q('placement-notice')?.textContent).toBe('homes.placement.align.cancelled');
  // With a draft, the reload tells its own story and the cancellation does not overwrite it.
  await press('ArrowRight');
  await click(q('placement-align'));
  await rerender({ ...h, updatedAt: 'u3' } as HomeDetail);
  await runPendingTimers();
  expect(align.calls).toHaveLength(0);
  expect(q('placement-notice')?.textContent).toContain('homes.placement.reloaded');
}));

it('"Tüm ev" is offered only when two floors have rooms', async () => {
  await mount(tightHome());
  expect(q('placement-align-all')).not.toBeNull();
  act(() => root?.unmount());
  host?.remove();
  const oneFloor = { ...tightHome(), spaces: tightHome().spaces.filter((s) => s.levelId === 'l0') } as HomeDetail;
  await mount(oneFloor);
  expect(q('placement-align')).not.toBeNull();
  expect(q('placement-align-all')).toBeNull();
});

it('a saved layout clears the pins', async () => {
  const h = tightHome();
  await mount(h, 0, 'b');
  await click(q('placement-pin'));
  expect(q('placement-pin')?.getAttribute('aria-pressed')).toBe('true');
  await runAlign('placement-align');
  api.save.mockResolvedValue({ ...h, updatedAt: 'u2' });
  await click(saveButton());
  expect(api.save).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalled();
  expect(q('placement-pin')?.getAttribute('aria-pressed')).toBe('false');
  expect(q('placement-align-summary')).toBeNull();
});
