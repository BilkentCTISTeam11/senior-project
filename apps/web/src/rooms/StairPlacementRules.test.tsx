// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type * as HomesApi from './homes.api';
import type { HomeDetail } from './homes.api';
import { StairEditorPanel, type StairEditorCloseReason } from './StairEditorPanel';

/** P3-6k: no overlap, only in a stair room (web editor). */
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
const straight = (origin: [number, number]) => ({ version: 1, type: 'STRAIGHT', origin, direction: 0, width: 0.9, riserCount: 14, treadDepth: 0.25 });
const row = (id: string, params: unknown) => ({ id, kind: 'STAIR', spaceAId: 's-a', spaceBId: 's-b', openingAId: null, openingBId: null, stale: false, params, source: 'USER' });
const homeOf = (connections: unknown[] = [], spaces?: unknown[]) => ({
  id: 'h1', name: 'Flat', customName: null, createdAt: '', updatedAt: 'T0',
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'First', elevation: 2.8, sortOrder: 1 }],
  spaces: spaces ?? [space('s-a', 'l1', 'Hall', { kind: 'STAIR_HALL' }), space('s-b', 'l2', 'Bedroom')],
  connections,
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
const saveOff = () => (q('stair-save') as HTMLButtonElement).disabled;

it('an overlapping stair is an error naming the other stair and Save is off with the reason; moving it away enables Save', async () => {
  await mount(homeOf([row('c1', straight([1, 1])), row('c2', straight([1.4, 1.3]))]), 'c2');
  expect(q('stair-warning-STAIR_OVERLAP')!.textContent).toBe('homes.stairs.editor.overlapWith|homes.stairs.rowTitle');
  expect(q('stair-issue-STAIR_OVERLAP')!.textContent).toBe('homes.stairs.editor.issueOverlap');
  expect(saveOff()).toBe(true);
  for (let i = 0; i < 40 && q('stair-issue-STAIR_OVERLAP'); i++) await click(q('stair-down'));
  expect(q('stair-issue-STAIR_OVERLAP')).toBeNull();
  expect(saveOff()).toBe(false);
});

it('a new stair starts beside the existing one, not on it', async () => {
  const home = homeOf([row('c1', straight([0.1, 4]))]);
  await mount(home, null);
  expect(q('stair-issue-STAIR_OVERLAP')).toBeNull();
  expect(q('stair-warning-STAIR_OVERLAP')).toBeNull();
});

it('a stair in a plain room is an error; Merdiven odası yap confirms first, then sets the kind with the home base', async () => {
  const plain = homeOf([row('c1', straight([1, 1]))], [space('s-a', 'l1', 'Hall'), space('s-b', 'l2', 'Bedroom')]);
  await mount(plain, 'c1');
  expect(q('stair-issue-STAIR_ROOM_NOT_ELIGIBLE')!.textContent).toBe('homes.stairs.editor.issueRoomNotEligible');
  expect(q('stair-warning-STAIR_ROOM_NOT_ELIGIBLE')!.textContent).toContain('homes.stairs.editor.notEligibleNote');
  expect(saveOff()).toBe(true);
  await click(q('stair-make-hall'));
  expect(q('stair-confirm')!.textContent).toContain('homes.stairs.editor.hallTitle|Hall');
  expect(api.space).not.toHaveBeenCalled();
  await click(q('stair-confirm-yes'));
  expect(api.space).toHaveBeenCalledWith(expect.anything(), 'h1', 's-a', { kind: 'STAIR_HALL', baseUpdatedAt: 'T0' });
});

it('the lower picker marks rooms without stairs and lists stair rooms first; a home with none says so', async () => {
  const mixed = homeOf([], [space('s-p', 'l1', 'Aaa plain'), space('s-h', 'l1', 'Zzz hall', { kind: 'STAIR_HALL' }), space('s-b', 'l2', 'Bedroom')]);
  await mount(mixed, null);
  const options = [...q('stair-space-lower')!.querySelectorAll('option')].map((o) => o.textContent);
  expect(options.slice(1, 3)).toEqual(['Zzz hall', 'Aaa plain — homes.stairs.editor.noStairHere']);
  expect((q('stair-space-lower') as HTMLSelectElement).value).toBe('s-h');
  expect(q('stair-no-stair-room')).toBeNull();
  act(() => root.unmount()); el.remove();
  await mount(homeOf([], [space('s-a', 'l1', 'Hall'), space('s-b', 'l2', 'Bedroom')]), null);
  expect(q('stair-no-stair-room')).not.toBeNull();
  expect((q('stair-space-lower') as HTMLSelectElement).value).toBe('s-a');
  expect(q('stair-issue-STAIR_ROOM_NOT_ELIGIBLE')).not.toBeNull();
  expect(q('stair-make-hall')).not.toBeNull();
});

it('a room where a stair was scanned is a stair room without marking', async () => {
  await mount(homeOf([row('c1', straight([1, 1]))], [space('s-a', 'l1', 'Hall', {}, { hasCapturedStairs: true }), space('s-b', 'l2', 'Bedroom')]), 'c1');
  expect(q('stair-issue-STAIR_ROOM_NOT_ELIGIBLE')).toBeNull();
  expect(q('stair-no-stair-room')).toBeNull();
});

it('server answers: 409 STAIR_OVERLAP and 422 STAIR_ROOM_NOT_ELIGIBLE show their own texts (not the reload message)', async () => {
  await mount(homeOf([row('c1', straight([1, 1]))]), 'c1');
  await click(q('stair-down'));
  api.update.mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'STAIR_OVERLAP', message: 'x', details: { otherId: 'c9' } }));
  await click(q('stair-save'));
  expect(q('stair-error')!.textContent).toBe('homes.stairs.editor.errorOverlap');
  api.update.mockRejectedValueOnce(new ApiError({ statusCode: 422, code: 'STAIR_ROOM_NOT_ELIGIBLE', message: 'x', details: { spaceId: 's-a' } }));
  await click(q('stair-save'));
  expect(q('stair-error')!.textContent).toBe('homes.stairs.editor.errorRoomNotEligible');
  expect(closed).toEqual([]);
});
