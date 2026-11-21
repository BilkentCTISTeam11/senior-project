// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultStairParams } from '@keyif/scene-engine';
import type * as HomesApi from './homes.api';
import type { HomeDetail } from './homes.api';
import { StairEditorPanel, type StairEditorCloseReason } from './StairEditorPanel';

/** P3-6l: "Taramadaki merdivene oturt" (web editor). Synthetic boxes only. */
const api = vi.hoisted(() => ({ add: vi.fn(), update: vi.fn(), del: vi.fn(), space: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o?.name !== undefined ? `${key}|${String(o.name)}` : o?.other !== undefined ? `${key}|${String(o.other)}` : key), i18n: { resolvedLanguage: 'en' } }),
}));
vi.mock('./homes.api', async (importOriginal) => ({
  ...(await importOriginal<typeof HomesApi>()),
  addStair: (...a: unknown[]) => api.add(...a),
  updateStair: (...a: unknown[]) => api.update(...a),
  deleteStair: (...a: unknown[]) => api.del(...a),
  updateSpace: (...a: unknown[]) => api.space(...a),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const big = [[0, 0], [8, 0], [8, 8], [0, 8]];
const space = (id: string, levelId: string, name: string, extra: Record<string, unknown> = {}, roomExtra: Record<string, unknown> = {}) => ({
  id, levelId, kind: 'ROOM', roomType: null, x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name, ceilingHeight: 2.6, floorPolygon: big, invalid: false, openings: [], structureOpenings: [], structures: [], raisedAreas: [], ...roomExtra },
  ...extra,
});
const homeOf = (spaces: unknown[]) => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '', updatedAt: 'T0',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 2.8, sortOrder: 1 }],
  spaces,
  connections: [],
}) as unknown as HomeDetail;

let root: ReturnType<typeof createRoot>;
let el: HTMLElement;
let closed: StairEditorCloseReason[];
async function mount(home: HomeDetail, connectionId: string | null = null) {
  el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  closed = [];
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><StairEditorPanel home={home} connectionId={connectionId} onClose={(r) => closed.push(r)} /></QueryClientProvider>); });
}
afterEach(() => { act(() => root.unmount()); el.remove(); vi.restoreAllMocks(); });
beforeEach(() => {
  api.add.mockReset().mockResolvedValue({});
  api.update.mockReset().mockResolvedValue({});
  api.space.mockReset().mockResolvedValue({});
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 800, height: 520, right: 800, bottom: 520, x: 0, y: 0, toJSON: () => ({}) });
});
const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (target: Element | null | undefined) => { await act(async () => { target!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); };

const HALF_PI = Math.PI / 2;
const box = (width: number, depth: number, height: number, x: number, y: number, z: number, rotationY = 0) => ({
  category: 'structure.stairs', width, depth, height, position: { x, y, z }, rotationY,
});
// An L: up along +z, then along +x; 16 risers over the 2.8 m of the level above, going 0.21 m (the scan refuses a tread under 0.20 m).
const L_BOXES = [box(1, 2, 1.4, 0.6, 0, 1), box(1, 2, 1.4, 2.1, 1.4, 2, -HALF_PI)];
// The same L with 1.6 m flights: the going would be 0.157 m, so nothing is suggested.
const L_STEEP = [box(1, 1.6, 1.4, 0.6, 0, 0.8), box(1, 1.6, 1.4, 1.9, 1.4, 1.6, -HALF_PI)];
const FOUR = [box(1, 1.6, 0.8, 0.6, 0, 0.8), box(1, 1.6, 0.8, 1.9, 0.8, 1.6, -HALF_PI), box(1, 1.6, 0.8, 3, 1.6, 0.8), box(1, 1.6, 0.8, 4.3, 2.4, 1.6, -HALF_PI)];
const scanned = (objects: unknown[] | undefined, polygon: number[][] = [[0, 0], [3.2, 0], [3.2, 2.5], [0, 2.5]]) =>
  homeOf([space('s-a', 'l1', 'Hall', { kind: 'STAIR_HALL' }, { floorPolygon: polygon, ...(objects ? { hasCapturedStairs: true, stairObjects: objects } : {}) }), space('s-b', 'l2', 'Bedroom')]);
const riserCount = () => (q('stair-stepper-riserCount') ?? q('stair-riserCount-value'))?.textContent;

it('the button shows only when the lower room has flight boxes', async () => {
  await mount(scanned(L_BOXES));
  expect(q('stair-scan-apply')).not.toBeNull();
  act(() => root.unmount()); el.remove();
  await mount(scanned(undefined));
  expect(q('stair-scan-apply')).toBeNull();
  act(() => root.unmount()); el.remove();
  await mount(scanned([box(1, 1, 0.2, 1, 0, 1)]));
  expect(q('stair-scan-apply')).toBeNull();
});

it('replaces the draft in one undo step, shows the checked-line, and the next edit clears it', async () => {
  await mount(scanned(L_BOXES));
  const before = riserCount();
  expect(q('stair-scan-applied')).toBeNull();
  await click(q('stair-scan-apply'));
  expect(q('stair-scan-applied')!.textContent).toContain('homes.stairs.editor.scan.applied');
  expect(q('stair-scan-mismatch')).toBeNull(); // the boxes add up to the 2.8 m
  expect(riserCount()).toContain('16');
  await click(q('stair-undo'));
  expect(q('stair-scan-applied')).toBeNull();
  expect(riserCount()).toBe(before);
  await click(q('stair-scan-apply'));
  await click(q('stair-down'));
  expect(q('stair-scan-applied')).toBeNull();
});

it('shows the rise mismatch over 10 cm after the press', async () => {
  const tall = [box(1, 2, 1.4, 0.6, 0, 1), box(1, 2, 1.8, 2.1, 1.4, 2, -HALF_PI)];
  await mount(scanned(tall));
  await click(q('stair-scan-apply'));
  expect(q('stair-scan-applied')).not.toBeNull();
  expect(q('stair-scan-mismatch')!.textContent).toBe('homes.stairs.editor.scan.mismatch');
});

it('a suggestion that does not fit the hall is not applied: the button is off, the not-recognised line explains, the draft stays', async () => {
  await mount(scanned(L_BOXES, [[0, 0], [1.2, 0], [1.2, 1.2], [0, 1.2]]));
  const before = riserCount();
  expect(q('stair-scan-apply')).not.toBeNull();
  expect((q('stair-scan-apply') as HTMLButtonElement).disabled).toBe(true);
  expect(q('stair-scan-none')!.textContent).toContain('homes.stairs.editor.scan.none');
  await click(q('stair-scan-apply'));
  expect(q('stair-scan-applied')).toBeNull();
  expect(riserCount()).toBe(before);
});

it('a reading with a tread under 0.20 m is not offered: the button is off and the not-recognised line shows', async () => {
  await mount(scanned(L_STEEP, [[0, 0], [2.8, 0], [2.8, 2.2], [0, 2.2]]));
  expect(q('stair-scan-none')!.textContent).toContain('homes.stairs.editor.scan.none');
  expect((q('stair-scan-apply') as HTMLButtonElement).disabled).toBe(true);
  await click(q('stair-scan-apply'));
  expect(q('stair-scan-applied')).toBeNull();
});

it('an unrecognised layout: the button stays (off) and the reason is shown', async () => {
  await mount(scanned(FOUR));
  expect(q('stair-scan-none')!.textContent).toContain('homes.stairs.editor.scan.none');
  expect((q('stair-scan-apply') as HTMLButtonElement).disabled).toBe(true);
  expect(q('stair-scan-applied')).toBeNull();
});

describe('a winder turn in a short hall (the owner-like stair hall, an existing 15-riser stair)', () => {
  const HALL = [[0, 0], [2.99, 0], [2.99, 0.19], [2.66, 0.19], [2.66, 1.64], [0, 1.64]];
  const TURN = [box(1.1, 1.64, 1.31, 0.55, 0, 0.82, Math.PI), box(0.99, 1.66, 1.28, 1.83, 1.33, 1.14, -HALF_PI), box(1.07, 0.64, 0.74, 2.13, 2.18, 0.79, 0)];
  const turnHome = () => ({
    ...scanned(TURN, HALL),
    levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 3.2, sortOrder: 1 }],
    connections: [{ id: 'c1', kind: 'STAIR', openingAId: null, openingBId: null, params: { ...defaultStairParams('STRAIGHT', 3.2), riserCount: 15, origin: [0.2, 0.3] }, source: 'USER', spaceAId: 's-a', spaceBId: 's-b', stale: false }],
  }) as unknown as HomeDetail;

  it('the button is on at the stair\'s own riser count (the default 19 would refuse the reading), and the press says the tread depth is a guess', async () => {
    await mount(turnHome(), 'c1');
    expect((q('stair-scan-apply') as HTMLButtonElement).disabled).toBe(false);
    expect(q('stair-scan-none')).toBeNull();
    await click(q('stair-scan-apply'));
    expect(q('stair-scan-applied')).not.toBeNull();
    expect(q('stair-scan-tread-estimated')!.textContent).toBe('homes.stairs.editor.scan.treadEstimated');
    expect(q('stair-scan-reasons')?.textContent ?? '').not.toContain('TREAD_ESTIMATED');
  });

  it('a new stair there (19 risers by default) is not offered: the reading follows the draft\'s riser count', async () => {
    await mount(turnHome());
    expect((q('stair-scan-apply') as HTMLButtonElement).disabled).toBe(true);
    expect(q('stair-scan-none')).not.toBeNull();
  });

  it('a suggestion with a measured-looking tread (the L of two boxes) shows no guess line', async () => {
    await mount(scanned(L_BOXES));
    await click(q('stair-scan-apply'));
    expect(q('stair-scan-tread-estimated')).toBeNull();
  });
});
