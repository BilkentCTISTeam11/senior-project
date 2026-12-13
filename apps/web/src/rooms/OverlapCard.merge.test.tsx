// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { ApiError } from '../api/client';
import { OverlapCard } from './OverlapCard';
import type { HomeDetail } from './homes.api';

/** P3-4d S3: "Tek oda yap" on the overlap card (docs/tasks/mobile/P3-4d-nested-rooms-to-zones.md §8). */
const apiMock = vi.hoisted(() => ({ fn: undefined as unknown }));
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../api/client');
  return { ...actual, api: (...args: unknown[]) => (apiMock.fn as (...a: unknown[]) => unknown)(...args) };
});
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown>) => (o ? `${k}${JSON.stringify(o)}` : k),
    i18n: { resolvedLanguage: 'tr' },
  }),
}));
vi.mock('./rooms.api', () => ({ useDeleteRoom: () => ({ mutateAsync: vi.fn(), isPending: false }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const rect = (w: number, d: number) => [[0, 0], [w, 0], [w, d], [0, d]];
const space = (id: string, name: string, poly: number[][], x = 0, z = 0) => ({
  id, kind: 'ROOM', levelId: 'l1', roomType: null, x, z, rotationY: 0, elevation: 0, placed: true,
  room: { id: `r-${id}`, name, ceilingHeight: 2.6, floorPolygon: poly, invalid: false, openings: [], structureOpenings: [], structures: [] },
});
const UPDATED = '2026-11-15T10:00:00.000Z';
const make = (spaces: ReturnType<typeof space>[], connections: unknown[] = []) =>
  ({ id: 'h1', name: 'Evim', customName: null, levels: [{ id: 'l1', name: 'Zemin', elevation: 0, sortOrder: 0 }], spaces, connections, createdAt: UPDATED, updatedAt: UPDATED }) as unknown as HomeDetail;
// Corridor 6 x 4, Stairs 3 x 4 scanned inside it: NESTED (share 1, ratio 0.5).
const nested = (connections: unknown[] = []) => make([space('s-a', 'Koridor', rect(6, 4)), space('s-b', 'Merdiven', rect(3, 4), 1)], connections);
// The same pair, but the small room has the smaller id: the request still names the LARGE room as the target.
const nestedSmallFirst = () => make([space('s-a', 'Merdiven', rect(3, 4), 1), space('s-z', 'Koridor', rect(6, 4))]);
// 4 x 4 sticking out of the corridor by half: PARTIAL. Same size: DUPLICATE.
const partial = () => make([space('s-a', 'Koridor', rect(6, 4)), space('s-b', 'Salon', rect(4, 4), 4)]);
const duplicate = () => make([space('s-a', 'Koridor', rect(6, 4)), space('s-b', 'Koridor 2', rect(6, 4))]);
const stair = (a: string, b: string) => ({ id: 'c1', kind: 'STAIR', spaceAId: a, spaceBId: b, openingAId: null, openingBId: null, params: null, source: 'USER', stale: false });

const summary = {
  intoSpaceId: 's-a', removedSpaceId: 's-b', zone: { id: 'zm_s-b', name: 'Merdiven', area: 4.246 }, clippedArea: 0.18, floorDelta: 0.074,
  ceilingChange: { from: 4.97, to: 2.98 }, ceilingWarning: true, moved: { objects: 3, structures: 1, structureOpenings: 0, openings: 2 },
  dropped: { openings: 1, structures: 2, structureOpenings: 0 }, matchedOpenings: 0, duplicates: 1, bZones: { kept: 0, dropped: 0 }, mergedHasCapturedStair: true,
  connections: { removed: 1, repointed: 2, stale: 0 },
};
const refusal = (statusCode: number, code: string, details?: unknown, message = code) => new ApiError({ statusCode, code, message, details });
/** What an API without the merge route answers: Nest's own 404 for an unknown route (the filter gives it code NOT_FOUND and no details). */
const noRoute = () => refusal(404, 'NOT_FOUND', undefined, 'Cannot POST /homes/h1/spaces/s-b/merge');
/** What the merge service answers for a home that is gone (the same code and no details, another message). */
const homeGone = () => refusal(404, 'NOT_FOUND', undefined, 'Home not found.');
const T2 = '2026-11-15T11:00:00.000Z';
const T3 = '2026-11-15T12:00:00.000Z';
const at = (h: HomeDetail, updatedAt: string) => ({ ...h, updatedAt }) as HomeDetail;
const summary2 = { ...summary, zone: { id: 'zm_s-b', name: 'Merdiven', area: 5.5 }, moved: { objects: 7, structures: 0, structureOpenings: 0, openings: 0 } };

let qc: QueryClient;
let invalidate: ReturnType<typeof vi.spyOn>;
function mount(home: HomeDetail) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  const render = (h: HomeDetail) => act(() => { root.render(<QueryClientProvider client={qc}><OverlapCard home={h} /></QueryClientProvider>); });
  render(home);
  return { el, render, done: () => { act(() => root.unmount()); el.remove(); } };
}
const btn = (el: Element, text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
const click = async (e: Element | undefined) => { await act(async () => { e!.dispatchEvent(new MouseEvent('click', { bubbles: true })); }); };
const dialog = () => document.querySelector('[data-testid="merge-dialog"]');
const calls = () => (apiMock.fn as ReturnType<typeof vi.fn>).mock.calls as [string, { method: string; body: Record<string, unknown> }][];

beforeEach(() => {
  window.localStorage.clear();
  qc = new QueryClient();
  invalidate = vi.spyOn(qc, 'invalidateQueries');
  apiMock.fn = vi.fn().mockResolvedValue({ merge: summary });
  document.body.innerHTML = '';
});

describe('the action', () => {
  it('is offered for a NESTED pair, with the nested sentence naming the small room first', () => {
    const { el, done } = mount(nested());
    expect(btn(el, 'homes.merge.action')).toBeDefined();
    expect(el.textContent).toContain('homes.merge.nested{"a":"Koridor","b":"Merdiven"}');
    // The existing actions stay.
    expect(btn(el, 'homes.overlap.deleteOne')).toBeDefined();
    expect(btn(el, 'homes.overlap.keep')).toBeDefined();
    done();
  });
  it('is offered for a PARTIAL pair too (UNION), with its own sentence; the smaller room is the one merged in', async () => {
    const { el, done } = mount(partial());
    expect(btn(el, 'homes.merge.action')).toBeDefined();
    expect(el.textContent).toContain('homes.merge.partial{"a":"Koridor","b":"Salon"}');
    expect(el.textContent).not.toContain('homes.merge.nested');
    await click(btn(el, 'homes.merge.action'));
    expect(calls()[0]![0]).toBe('/homes/h1/spaces/s-b/merge');
    expect(calls()[0]![1]).toMatchObject({ body: { intoSpaceId: 's-a', dryRun: true } });
    done();
  });
  it.each([['DUPLICATE', duplicate]])('is not offered for a %s pair (today\'s actions only)', (_n, build) => {
    const { el, done } = mount(build());
    expect(el.querySelector('[data-testid="home-overlap-row"]')).not.toBeNull();
    expect(btn(el, 'homes.merge.action')).toBeUndefined();
    expect(el.textContent).not.toContain('homes.merge.nested');
    expect(btn(el, 'homes.overlap.deleteOne')).toBeDefined();
    done();
  });
  it('sends the LARGE room as the target whichever id sorts first', async () => {
    const { el, done } = mount(nestedSmallFirst());
    await click(btn(el, 'homes.merge.action'));
    expect(calls()).toHaveLength(1);
    expect(calls()[0]![0]).toBe('/homes/h1/spaces/s-a/merge');
    expect(calls()[0]![1]).toMatchObject({ method: 'POST', body: { intoSpaceId: 's-z', dryRun: true } });
    done();
  });
});

describe('the dry run and its confirmation', () => {
  it('posts dryRun only, then lists what the summary says and the irreversible line', async () => {
    const { el, done } = mount(nested([stair('s-b', 'up')]));
    await click(btn(el, 'homes.merge.action'));
    expect(calls()).toHaveLength(1);
    expect(calls()[0]![0]).toBe('/homes/h1/spaces/s-b/merge');
    expect(calls()[0]![1]).toEqual({ method: 'POST', body: { intoSpaceId: 's-a', dryRun: true } });
    expect(invalidate).not.toHaveBeenCalled();
    const d = dialog()!;
    expect(d).not.toBeNull();
    const text = d.textContent!;
    expect(text).toContain('homes.merge.title');
    expect(text).toContain('homes.merge.lines.zone{"a":"Koridor","b":"Merdiven","zone":"Merdiven","area":"4,25"}');
    expect(text).toContain('homes.merge.lines.ceiling{"a":"Koridor","b":"Merdiven","from":"4,97","to":"2,98"}');
    expect(text).toContain('homes.merge.lines.floorDelta{"cm":7}');
    expect(text).toContain('homes.merge.lines.movedObjects{"count":3,"a":"Koridor"}');
    expect(text).toContain('homes.merge.lines.movedStructures{"count":1,"a":"Koridor"}');
    expect(text).toContain('homes.merge.lines.movedOpenings{"count":2,"a":"Koridor"}');
    expect(text).toContain('homes.merge.lines.droppedOpenings{"count":1}');
    expect(text).toContain('homes.merge.lines.droppedStructures{"count":2,"a":"Koridor"}');
    expect(text).toContain('homes.merge.lines.duplicates{"count":1}');
    expect(text).toContain('homes.merge.lines.connectionsRemoved{"count":1}');
    expect(text).toContain('homes.merge.lines.connectionsRepointed{"count":2,"a":"Koridor"}');
    expect(text).toContain('homes.merge.lines.irreversible');
    expect(btn(d, 'homes.merge.confirm')).toBeDefined();
    expect(btn(d, 'common.cancel')).toBeDefined();
    done();
  });
  it('leaves out the lines that do not apply, and says why no zone is created', async () => {
    apiMock.fn = vi.fn().mockResolvedValue({
      merge: { ...summary, zone: null, zoneSkipped: 'TOO_SMALL', floorDelta: 0.001, ceilingWarning: false, ceilingChange: undefined,
        moved: { objects: 0, structures: 0, structureOpenings: 0, openings: 0 }, dropped: { openings: 0, structures: 0, structureOpenings: 0 }, duplicates: 0, connections: { removed: 0, repointed: 0, stale: 0 } },
    });
    const { el, done } = mount(nested());
    await click(btn(el, 'homes.merge.action'));
    const text = dialog()!.textContent!;
    expect(text).toContain('homes.merge.lines.noZone{"a":"Koridor","b":"Merdiven","reason":"homes.merge.zoneSkipped.TOO_SMALL"}');
    for (const gone of ['lines.zone{', 'lines.ceiling', 'lines.floorDelta', 'lines.moved', 'lines.dropped', 'lines.duplicates', 'lines.connections']) expect(text).not.toContain(gone);
    expect(text).toContain('homes.merge.lines.irreversible');
    done();
  });
  it('says the stair rise changes only when a stair touches the merged room', async () => {
    const { el, done } = mount(nested());
    await click(btn(el, 'homes.merge.action'));
    expect(dialog()!.textContent).not.toContain('lines.floorDelta');
    done();
  });
  it('closes on Vazgeç without a second request', async () => {
    const { el, done } = mount(nested());
    await click(btn(el, 'homes.merge.action'));
    await click(btn(dialog()!, 'common.cancel'));
    expect(dialog()).toBeNull();
    expect(calls()).toHaveLength(1);
    expect(btn(el, 'homes.merge.action')).toBeDefined();
    done();
  });
  it('a double tap on the action sends one dry run', async () => {
    let resolve!: (v: unknown) => void;
    apiMock.fn = vi.fn().mockReturnValue(new Promise((r) => { resolve = r; }));
    const { el, done } = mount(nested());
    const action = btn(el, 'homes.merge.action')!;
    await click(action);
    await click(action);
    expect(calls()).toHaveLength(1);
    expect((btn(el, 'homes.merge.action') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { resolve({ merge: summary }); });
    done();
  });
});

describe('UNION dry run', () => {
  const union = { ...summary, mode: 'UNION', newArea: 33.5, edgesChanged: 3, openingsReattached: 2, openingsDropped: 1, coloursLost: 4, clippedArea: 0 };
  it('lists the union lines that are non-zero, then the irreversible line', async () => {
    apiMock.fn = vi.fn().mockResolvedValue({ merge: union });
    const { el, done } = mount(partial());
    await click(btn(el, 'homes.merge.action'));
    const text = dialog()!.textContent!;
    expect(text).toContain('homes.merge.lines.union{"area":"33,50"}');
    expect(text).toContain('homes.merge.lines.unionEdges{"count":3}');
    expect(text).toContain('homes.merge.lines.unionReattached{"count":2}');
    expect(text).toContain('homes.merge.lines.unionDropped{"count":1}');
    expect(text).toContain('homes.merge.lines.unionColours{"count":4}');
    expect(text).not.toContain('homes.merge.lines.zone');
    expect(text.indexOf('lines.irreversible')).toBeGreaterThan(text.indexOf('lines.unionColours'));
    done();
  });
  it('leaves out zero union counts; a CLIP summary shows no union line', async () => {
    apiMock.fn = vi.fn().mockResolvedValue({ merge: { ...union, edgesChanged: 0, openingsReattached: 0, openingsDropped: 0, coloursLost: 0 } });
    const a = mount(partial());
    await click(btn(a.el, 'homes.merge.action'));
    const text = dialog()!.textContent!;
    expect(text).toContain('homes.merge.lines.union{');
    expect(text).not.toContain('unionEdges');
    expect(text).not.toContain('unionReattached');
    expect(text).not.toContain('unionDropped');
    expect(text).not.toContain('unionColours');
    a.done();
    apiMock.fn = vi.fn().mockResolvedValue({ merge: { ...summary, mode: 'CLIP', newArea: 24, edgesChanged: 0, openingsReattached: 0, openingsDropped: 0, coloursLost: 0 } });
    const b = mount(nested());
    await click(btn(b.el, 'homes.merge.action'));
    expect(dialog()!.textContent).not.toContain('lines.union');
    expect(dialog()!.textContent).toContain('homes.merge.lines.zone');
    b.done();
  });
  it('the real texts exist in both languages', () => {
    const get = (o: unknown, path: string) => path.split('.').reduce((x, k) => (x as Record<string, unknown>)?.[k], o);
    for (const lang of [tr, en]) {
      for (const k of ['homes.merge.partial', 'homes.merge.lines.union', 'homes.merge.lines.unionEdges_one', 'homes.merge.lines.unionEdges_other', 'homes.merge.lines.unionReattached_other', 'homes.merge.lines.unionDropped_other', 'homes.merge.lines.unionColours_other']) {
        expect(typeof get(lang, k), k).toBe('string');
      }
    }
    expect(get(tr, 'homes.merge.lines.union')).toBe('İki oda birleşip tek oda olur; yeni alan {{area}} m².');
    expect(get(tr, 'homes.merge.refusal.MERGE_NOT_ONE_PIECE')).toBe('Birleşince ortada boşluk kalıyor ya da iki parça oluyor; bu odalar birleştirilemez.');
    expect(get(tr, 'homes.merge.refusal.MERGE_TOO_LARGE')).toBe('Birleşik oda çok büyük olurdu (en çok 150 nesne ve 20 yapı).');
    expect(get(tr, 'homes.merge.refusal.MERGE_TOO_LARGE_CORNERS')).toBe('Birleşik oda çok karmaşık oluyor (40 köşeden fazla); birleştirilemez.');
  });
});

describe('refusals (no confirm button)', () => {
  const codes: [number, string, unknown?][] = [
    [409, 'ROOM_HAS_DESIGN', { roomId: 'r-s-b', name: 'Merdiven Odası', count: 2 }],
    [422, 'MERGE_FLOOR_MISMATCH'], [422, 'MERGE_HAS_AREAS'], [422, 'MERGE_NOT_NESTED'], [422, 'MERGE_TOO_LARGE'], [422, 'MERGE_KIND_MISMATCH'],
    [422, 'MERGE_NOT_ONE_PIECE'], [422, 'MERGE_INVALID', { code: 'X' }], [422, 'STAIR_ROOM_NOT_ELIGIBLE', { spaceId: 's-a' }], [400, 'OPENING_ABOVE_CEILING'],
  ];
  it.each(codes)('%i %s shows its own text and no confirm', async (status, code, details) => {
    apiMock.fn = vi.fn().mockRejectedValue(refusal(status, code, details));
    const { el, done } = mount(nested());
    await click(btn(el, 'homes.merge.action'));
    const d = dialog()!;
    expect(d).not.toBeNull();
    const expectedName = code === 'ROOM_HAS_DESIGN' ? '{"name":"Merdiven Odası"}' : '';
    expect(d.textContent).toContain(`homes.merge.refusal.${code}${expectedName}`);
    expect(btn(d, 'homes.merge.confirm')).toBeUndefined();
    expect(calls()).toHaveLength(1);
    await click(btn(d, 'common.close'));
    expect(dialog()).toBeNull();
    done();
  });
  it('MERGE_TOO_LARGE shows the corner text only when the server sent the vertex counts, else the object/structure cap text', async () => {
    for (const [details, key] of [
      [{ vertices: 42, maxVertices: 40 }, 'MERGE_TOO_LARGE_CORNERS'],
      [{ objects: 160, maxObjects: 150 }, 'MERGE_TOO_LARGE'],
    ] as const) {
      apiMock.fn = vi.fn().mockRejectedValue(refusal(422, 'MERGE_TOO_LARGE', details));
      const { el, done } = mount(nested());
      await click(btn(el, 'homes.merge.action'));
      expect(dialog()!.textContent).toContain(`homes.merge.refusal.${key}`);
      if (key === 'MERGE_TOO_LARGE') expect(dialog()!.textContent).not.toContain('CORNERS');
      await click(btn(dialog()!, 'common.close'));
      done();
    }
  });
  it('an unknown 422 code gets the generic refusal text', async () => {
    apiMock.fn = vi.fn().mockRejectedValue(refusal(422, 'SOMETHING_NEW'));
    const { el, done } = mount(nested());
    await click(btn(el, 'homes.merge.action'));
    expect(dialog()!.textContent).toContain('homes.merge.refusal.OTHER');
    expect(btn(dialog()!, 'homes.merge.confirm')).toBeUndefined();
    done();
  });
});

describe('confirm', () => {
  const confirm = async (el: Element) => { await click(btn(el, 'homes.merge.action')); await click(btn(dialog()!, 'homes.merge.confirm')); };
  it('posts the real merge once with the home\'s updatedAt, refreshes, drops the card and says what happened', async () => {
    apiMock.fn = vi.fn().mockResolvedValueOnce({ merge: summary }).mockResolvedValueOnce({ home: {}, merge: summary });
    const { el, render, done } = mount(nested([stair('s-b', 'up')]));
    await confirm(el);
    expect(calls()).toHaveLength(2);
    expect(calls()[1]![0]).toBe('/homes/h1/spaces/s-b/merge');
    expect(calls()[1]![1]).toEqual({ method: 'POST', body: { intoSpaceId: 's-a', baseUpdatedAt: UPDATED } });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['homes'] });
    expect(dialog()).toBeNull();
    expect(el.querySelector('[data-testid="home-overlap-row"]')).toBeNull();
    const notice = el.querySelector('[data-testid="home-merge-notice"]')!;
    expect(notice.textContent).toContain('homes.merge.done{"a":"Koridor","b":"Merdiven"}');
    expect(notice.textContent).toContain('homes.merge.fitHint');
    // The refetched home has no pair any more: the notice stays, the row stays gone.
    render(make([space('s-a', 'Koridor', rect(6, 4))]));
    expect(el.querySelector('[data-testid="home-overlap-row"]')).toBeNull();
    expect(el.querySelector('[data-testid="home-merge-notice"]')).not.toBeNull();
    done();
  });
  it('suggests Sığdır only when the merged room was the lower room of a stair', async () => {
    apiMock.fn = vi.fn().mockResolvedValueOnce({ merge: summary }).mockResolvedValueOnce({ home: {}, merge: summary });
    const { el, done } = mount(nested([stair('up', 's-b')]));
    await confirm(el);
    expect(el.querySelector('[data-testid="home-merge-notice"]')!.textContent).not.toContain('fitHint');
    done();
  });
  it('without a zone the notice names only the room', async () => {
    const noZone = { ...summary, zone: null, zoneSkipped: 'TOO_SMALL' };
    apiMock.fn = vi.fn().mockResolvedValueOnce({ merge: noZone }).mockResolvedValueOnce({ home: {}, merge: noZone });
    const { el, done } = mount(nested());
    await confirm(el);
    expect(el.querySelector('[data-testid="home-merge-notice"]')!.textContent).toContain('homes.merge.doneNoZone{"a":"Koridor"}');
    done();
  });
  it('a replay counts as success', async () => {
    apiMock.fn = vi.fn().mockResolvedValueOnce({ merge: summary }).mockResolvedValueOnce({ home: {}, replay: true });
    const { el, done } = mount(nested());
    await confirm(el);
    expect(el.querySelector('[data-testid="home-overlap-row"]')).toBeNull();
    expect(el.querySelector('[data-testid="home-merge-notice"]')!.textContent).toContain('homes.merge.done{"a":"Koridor","b":"Merdiven"}');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['homes'] });
    done();
  });
  it('disables both buttons while the merge is pending: a double tap sends one request', async () => {
    let resolve!: (v: unknown) => void;
    apiMock.fn = vi.fn().mockResolvedValueOnce({ merge: summary }).mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    const { el, done } = mount(nested());
    await click(btn(el, 'homes.merge.action'));
    const confirmBtn = btn(dialog()!, 'homes.merge.confirm') as HTMLButtonElement;
    await click(confirmBtn);
    await click(confirmBtn);
    expect(calls()).toHaveLength(2);
    expect(confirmBtn.disabled).toBe(true);
    expect((btn(dialog()!, 'common.cancel') as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { resolve({ home: {}, merge: summary }); });
    done();
  });
  it.each([['ROOM_CHANGED', 409]])('%s reloads the home and says to try again', async (code, status) => {
    apiMock.fn = vi.fn().mockResolvedValueOnce({ merge: summary }).mockRejectedValueOnce(refusal(status, code));
    const { el, done } = mount(nested());
    await confirm(el);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['homes', 'h1'] });
    expect(dialog()).toBeNull();
    expect(el.textContent).toContain('homes.merge.changed');
    expect(el.querySelector('[data-testid="home-overlap-row"]')).not.toBeNull();
    done();
  });
  it('P1: the confirm sends the version the dry run was made against, not the live updatedAt of a home that changed since', async () => {
    apiMock.fn = vi.fn().mockResolvedValueOnce({ merge: summary }).mockResolvedValueOnce({ home: {}, merge: summary });
    const { el, render, done } = mount(nested());
    await click(btn(el, 'homes.merge.action')); // the dry run: the home was at UPDATED
    render(at(nested(), T2)); // the page refetched: the home moved on while the dialog was open
    await click(btn(dialog()!, 'homes.merge.confirm'));
    expect(calls()[1]![1]).toEqual({ method: 'POST', body: { intoSpaceId: 's-a', baseUpdatedAt: UPDATED } });
    done();
  });
  it('P1: a 409 HOME_CHANGED at confirm re-runs the dry run on the reloaded home and shows the NEW summary before the user can confirm again', async () => {
    const seen: string[] = [];
    let realTries = 0;
    apiMock.fn = vi.fn(async (path: string, init?: { method?: string; body?: { dryRun?: boolean; baseUpdatedAt?: string } }) => {
      seen.push(`${init?.method ?? 'GET'} ${path}${init?.body?.dryRun ? ' dry' : ''}${init?.body?.baseUpdatedAt ? ` @${init.body.baseUpdatedAt}` : ''}`);
      if (path === '/homes/h1') return at(nested(), T3); // the reload
      if (init?.body?.dryRun) return { merge: seen.filter((x) => x.endsWith('dry')).length === 1 ? summary : summary2 };
      realTries += 1;
      if (realTries === 1) throw refusal(409, 'HOME_CHANGED');
      return { home: {}, merge: summary2 };
    });
    const { el, done } = mount(nested());
    await click(btn(el, 'homes.merge.action'));
    expect(dialog()!.textContent).toContain('"area":"4,25"');
    await click(btn(dialog()!, 'homes.merge.confirm')); // 409
    expect(seen).toEqual([`POST /homes/h1/spaces/s-b/merge dry`, `POST /homes/h1/spaces/s-b/merge @${UPDATED}`, 'GET /homes/h1', 'POST /homes/h1/spaces/s-b/merge dry']);
    expect(dialog()).not.toBeNull(); // still the dialog: nothing was merged
    expect(dialog()!.textContent).toContain('"area":"5,50"'); // the new summary
    expect(dialog()!.textContent).not.toContain('"area":"4,25"');
    expect(dialog()!.querySelector('[data-testid="merge-rechecked"]')!.textContent).toContain('homes.merge.rechecked');
    expect(el.textContent).not.toContain('homes.merge.changed');
    await click(btn(dialog()!, 'homes.merge.confirm')); // the user has seen it and confirms: against the version of the NEW dry run
    expect(seen.at(-1)).toBe(`POST /homes/h1/spaces/s-b/merge @${T3}`);
    expect(dialog()).toBeNull();
    expect(el.querySelector('[data-testid="home-merge-notice"]')).not.toBeNull();
    done();
  });
  it('P1: when the reloaded home no longer has the pair the dialog closes with "the home changed"', async () => {
    apiMock.fn = vi.fn(async (path: string, init?: { body?: { dryRun?: boolean } }) => {
      if (path === '/homes/h1') return at(make([space('s-a', 'Koridor', rect(6, 4)), space('s-b', 'Merdiven', rect(3, 4), 10)]), T3);
      if (init?.body?.dryRun) return { merge: summary };
      throw refusal(409, 'HOME_CHANGED');
    });
    const { el, done } = mount(nested());
    await click(btn(el, 'homes.merge.action'));
    await click(btn(dialog()!, 'homes.merge.confirm'));
    expect(dialog()).toBeNull();
    expect(el.textContent).toContain('homes.merge.changed');
    done();
  });
  it('a refusal at confirm time (a design appeared meanwhile) replaces the dialog body, without a confirm button', async () => {
    apiMock.fn = vi.fn().mockResolvedValueOnce({ merge: summary }).mockRejectedValueOnce(refusal(409, 'ROOM_HAS_DESIGN', { name: 'Merdiven', count: 1 }));
    const { el, done } = mount(nested());
    await confirm(el);
    expect(dialog()!.textContent).toContain('homes.merge.refusal.ROOM_HAS_DESIGN');
    expect(btn(dialog()!, 'homes.merge.confirm')).toBeUndefined();
    done();
  });
});

describe('a server without the route', () => {
  it('hides the action after a 404 without details (no capability reader on the web)', async () => {
    apiMock.fn = vi.fn().mockRejectedValue(noRoute());
    const { el, done } = mount(nested());
    await click(btn(el, 'homes.merge.action'));
    expect(dialog()).toBeNull();
    expect(btn(el, 'homes.merge.action')).toBeUndefined();
    expect(el.textContent).not.toContain('homes.merge.nested');
    expect(btn(el, 'homes.overlap.deleteOne')).toBeDefined();
    done();
  });
  it('a bare 404 that is a real "not found" of the service (home gone) reloads and says so; the action stays for the rest of the page\'s life', async () => {
    apiMock.fn = vi.fn().mockRejectedValueOnce(homeGone()).mockResolvedValue({ merge: summary });
    const { el, done } = mount(nested());
    await click(btn(el, 'homes.merge.action'));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['homes', 'h1'] });
    expect(el.textContent).toContain('homes.merge.changed');
    expect(btn(el, 'homes.merge.action')).toBeDefined(); // not taken for an old API
    await click(btn(el, 'homes.merge.action'));
    expect(dialog()).not.toBeNull(); // and it works again
    done();
  });
  it('a bare 404 at confirm time is not "no route" either', async () => {
    apiMock.fn = vi.fn().mockResolvedValueOnce({ merge: summary }).mockRejectedValueOnce(homeGone());
    const { el, done } = mount(nested());
    await click(btn(el, 'homes.merge.action'));
    await click(btn(dialog()!, 'homes.merge.confirm'));
    expect(btn(el, 'homes.merge.action')).toBeDefined();
    expect(el.textContent).toContain('homes.merge.changed');
    done();
  });
  it('a 404 that names a space is "the home changed": reload and try again', async () => {
    apiMock.fn = vi.fn().mockRejectedValue(refusal(404, 'NOT_FOUND', { spaceId: 's-b' }));
    const { el, done } = mount(nested());
    await click(btn(el, 'homes.merge.action'));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['homes', 'h1'] });
    expect(el.textContent).toContain('homes.merge.changed');
    expect(btn(el, 'homes.merge.action')).toBeDefined();
    done();
  });
});

describe('texts', () => {
  const leaves = (o: unknown, p = ''): string[] => (o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => leaves(v, p ? `${p}.${k}` : k)) : [p]);
  const norm = (keys: string[]) => [...new Set(keys.map((k) => k.replace(/_(one|other)$/, '')))].sort();
  it('has the same homes.merge keys in tr and en, and the owner\'s Turkish wording', () => {
    const t = tr.homes.merge as Record<string, unknown>;
    expect(norm(leaves(t))).toEqual(norm(leaves(en.homes.merge)));
    expect(t.action).toBe('Tek oda yap');
    expect(t.title).toBe('Tek oda yapılsın mı?');
    expect((t.lines as Record<string, string>).irreversible).toBe('Bu işlem geri alınamaz.');
    expect((t.refusal as Record<string, string>).ROOM_HAS_DESIGN).toBe('{{name}} odasında tasarım var. Önce eşyaları kaldır ya da tasarımı sil.');
    expect(t.changed).toBe('Ev değişti, yeniden deneyin');
    for (const code of ['MERGE_FLOOR_MISMATCH', 'MERGE_HAS_AREAS', 'MERGE_NOT_NESTED', 'MERGE_TOO_LARGE', 'MERGE_KIND_MISMATCH', 'MERGE_INVALID', 'STAIR_ROOM_NOT_ELIGIBLE', 'OPENING_ABOVE_CEILING', 'OTHER'])
      expect((t.refusal as Record<string, string>)[code], code).toBeTruthy();
  });
});
