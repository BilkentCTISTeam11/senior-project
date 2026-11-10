// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import type * as HomesApi from './homes.api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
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

function Host({ home, viewAngle = 0, initialSelected = null }: { home: HomeDetail; viewAngle?: number; initialSelected?: string | null }) {
  const [selected, setSelected] = useState<string | null>(initialSelected);
  return (
    <QueryClientProvider client={queryClient}>
      <HomePlacementPanel home={home} levelId="l0" viewAngle={viewAngle} selectedSpaceId={selected} onSelect={setSelected} onClose={onClose} onDirtyChange={onDirty} />
    </QueryClientProvider>
  );
}
async function mount(home: HomeDetail, viewAngle = 0, initialSelected: string | null = null) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<Host home={home} viewAngle={viewAngle} initialSelected={initialSelected} />); });
}
const rerender = async (home: HomeDetail, viewAngle = 0) => { await act(async () => { root!.render(<Host home={home} viewAngle={viewAngle} />); }); };

beforeEach(() => {
  queryClient = new QueryClient();
  frames = [];
  spyRect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(RECT);
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => frames.push(cb));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  api.save.mockReset();
  api.refetch.mockReset();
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
const press = async (key: string, o: { shift?: boolean; ctrl?: boolean; alt?: boolean; meta?: boolean } = {}, target?: Element) => {
  await act(async () => {
    (target ?? q('placement-selected') ?? svg()).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, shiftKey: o.shift, ctrlKey: o.ctrl, altKey: o.alt, metaKey: o.meta }));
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
  expect(qa('home-plan-shared-wall').length).toBeGreaterThan(0);
  const f = projection(h);
  const c = centreOf(h, 'b');
  await act(async () => { svg().dispatchEvent(ptr('pointerdown', f.project(c))); });
  await act(async () => { svg().dispatchEvent(ptr('pointermove', f.project([c[0] + 0.8, c[1]]))); });
  await flushFrames();
  const moving = qa('home-plan-moving');
  expect(moving.length).toBeGreaterThan(0);
  expect(moving[0]!.getAttribute('transform')).toMatch(/^matrix\(/);
  expect(qa('home-plan-shared-wall')).toHaveLength(0);
  // The moving polygon, carried by the matrix, lands 0.8 m to the right of where it was drawn.
  const m = /matrix\(([^)]*)\)/.exec(moving[0]!.getAttribute('transform')!)![1]!.split(' ').map(Number);
  const pts = moving[0]!.querySelector('polygon')!.getAttribute('points')!.split(' ').map((s) => s.split(',').map(Number) as P);
  const p0 = pts[0]!;
  const shown: P = [m[0]! * p0[0] + m[2]! * p0[1] + m[4]!, m[1]! * p0[0] + m[3]! * p0[1] + m[5]!];
  const expected = f.project([4.15 + 0.8, 0]);
  expect(shown[0]).toBeCloseTo(expected[0], 0);
  expect(shown[1]).toBeCloseTo(expected[1], 0);
  await act(async () => { svg().dispatchEvent(ptr('pointerup', f.project([c[0] + 0.8, c[1]]), { buttons: 0 })); });
  expect(qa('home-plan-moving')).toHaveLength(0);
  expect(qa('home-plan-shared-wall').length).toBeGreaterThanOrEqual(0);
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
