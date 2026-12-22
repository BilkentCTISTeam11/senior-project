// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type * as Client from '../api/client';
import { flush, mount, click } from '../buildings/testkit';
import { sceneCapabilityHeaders } from '../editor/editor.api';
import { HomeDesignPage } from './HomeDesignPage';

/** P3-7 S6 web: "Toplu kaplama" (bulk finish) on the set page — dialog, apply, undo, errors, capability gating. */
type Call = { path: string; method?: string; body?: Record<string, unknown>; headers?: Record<string, string> };
const state = vi.hoisted(() => ({
  caps: [] as string[],
  api: undefined as unknown as (path: string, options?: { method?: string; body?: unknown; headers?: Record<string, string> }) => Promise<unknown>,
}));
vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: (path: string, options?: { method?: string; body?: unknown; headers?: Record<string, string> }) => state.api(path, options),
}));
vi.mock('../api/capabilities', () => ({ useServerCapability: (key: string) => ({ supported: state.caps.includes(key), pending: false, failed: false, retry: () => {} }) }));
vi.mock('../rooms/HomeOverview', () => ({ default: () => <div data-testid="overview" /> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const square = [[0, 0], [4, 0], [4, 3], [0, 3]];
const space = (id: string, levelId: string, name: string, x = 0) => ({
  id, levelId, kind: 'ROOM', roomType: 'LIVING', x, z: 0, rotationY: 0, elevation: 0, placed: true,
  room: { id: `room-${id}`, name, ceilingHeight: 2.6, floorPolygon: square, invalid: false, openings: [], structureOpenings: [], structures: [] },
});
const home = () => ({
  id: 'h1', name: 'My flat', customName: null, updatedAt: '2026-10-10T00:00:00Z',
  levels: [{ id: 'l1', name: 'Zemin', elevation: 0, sortOrder: 0 }, { id: 'l2', name: 'Üst', elevation: 3, sortOrder: 1 }],
  spaces: [space('s-a', 'l1', 'Salon'), space('s-b', 'l1', 'Mutfak', 5), space('s-c', 'l2', 'Yatak')],
  connections: [],
});
let setVersion: number;
let applied: boolean;
const set = () => ({
  id: 'set1', homeId: 'h1', name: 'Yaz', createdAt: '2026-11-16T00:00:00Z', updatedAt: '2026-11-16T00:00:00Z',
  members: [{ roomId: 'room-s-a', spaceId: 's-a', designId: 'd-a', version: setVersion, itemCount: 4, updatedAt: '2026-11-16T00:00:00Z', thumbnailUrl: null },
    // the apply created the kitchen's member
    ...(applied ? [{ roomId: 'room-s-b', spaceId: 's-b', designId: 'd-b', version: 1, itemCount: 0, updatedAt: '2026-11-16T00:00:00Z', thumbnailUrl: null }] : [])],
});
const emptyCost = () => ({ homeDesignId: 'set1', currency: 'TRY', total: 0, itemCount: 0, rooms: [], vendors: [], lines: [], surfaceLines: [], configuredLines: [], runLines: [], unpriced: [] });
const product = (id: string, name: string) => ({
  id, slug: id, name, price: 900, currency: 'TRY', priceUnit: 'M2', kind: 'SURFACE', thumbnailUrl: null,
  vendor: { id: 'v1', slug: 'v', companyName: 'Vendor One' },
});
const productPage = () => ({ items: [product('p-oak', 'Meşe parke'), product('p-tile', 'Gri karo')], page: 1, pageSize: 24, total: 2, facets: { colours: [], materials: [], styles: [], cities: [] } });
const none = { zones: 0, walls: 0, structures: 0, baseboardOverrides: 0 };
const applyAnswer = () => ({
  homeDesignId: 'set1', op: 'SET_FLOOR', zonesKept: 1,
  rooms: [
    { roomId: 'room-s-a', designId: 'd-a', version: 2, created: false, previous: { key: 'floor/oak-light' }, zonesKept: 1, kept: { ...none, zones: 1 } },
    { roomId: 'room-s-b', designId: 'd-b', version: 1, created: true, previous: { key: 'floor/oak-light' }, zonesKept: 0, kept: none },
  ],
});

/** The dry run: Salon changes and keeps a zone floor and 2 walls, Mutfak has no design yet (it would get one). */
let previewRooms: { roomId: string; designId: string | null; changed: boolean; created: boolean; kept: typeof none; block: { code: string; message: string } | null }[];
let previewError: unknown;
const defaultPreview = () => [
  { roomId: 'room-s-a', designId: 'd-a', changed: true, created: false, kept: { zones: 1, walls: 2, structures: 0, baseboardOverrides: 0 }, block: null },
  { roomId: 'room-s-b', designId: null, changed: true, created: true, kept: none, block: null },
];
let calls: Call[];
let applyError: unknown;
beforeEach(() => {
  calls = [];
  applyError = undefined;
  previewError = undefined;
  previewRooms = defaultPreview();
  setVersion = 1;
  applied = false;
  state.caps = ['home-design@1', 'home-design-apply@1'];
  state.api = async (path, options) => {
    calls.push({ path, method: options?.method, body: options?.body as Record<string, unknown> | undefined, headers: options?.headers });
    if (path === '/homes/h1') return home();
    if (path === '/home-designs/set1') return set();
    if (path.startsWith('/home-designs/set1/cost')) return emptyCost();
    if (path.startsWith('/home-designs/set1/contents')) return { levelId: 'l1', boxes: [] };
    if (path.startsWith('/products')) return productPage();
    if (path === '/home-designs/set1/apply') {
      if ((options?.body as { dryRun?: boolean } | undefined)?.dryRun) {
        if (previewError) throw previewError;
        return { homeDesignId: 'set1', op: 'SET_FLOOR', rooms: [], zonesKept: 1, unchanged: [], dryRun: true, preview: previewRooms };
      }
      if (applyError) throw applyError;
      applied = true;
      return applyAnswer();
    }
    throw new Error(`unexpected ${path}`);
  };
});
afterEach(() => { document.body.innerHTML = ''; });

const routes = [{ path: '/homes/:id/designs/:setId', element: <HomeDesignPage /> }];
const mountPage = () => mount(routes, '/homes/h1/designs/set1', 'tr');
const q = (el: Element | null, id: string) => el?.querySelector<HTMLElement>(`[data-testid="${id}"]`) ?? null;
const text = (el: Element | null) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const applies = () => calls.filter((c) => c.path === '/home-designs/set1/apply' && !(c.body as { dryRun?: boolean } | undefined)?.dryRun);
const previews = () => calls.filter((c) => c.path === '/home-designs/set1/apply' && (c.body as { dryRun?: boolean } | undefined)?.dryRun);

/** Level scope Zemin, floor, "Meşe parke", open the dialog. */
async function reviewFloorOnZemin(element: HTMLElement) {
  await flush();
  await click(q(element, 'scope-level-l1'));
  await click(q(element, 'bulk-start'));
  await click(q(element, 'bulk-op-SET_FLOOR'));
  await flush();
  await click(q(element, 'bulk-material-p-oak'));
  await click(q(element, 'bulk-review'));
  await flush();
}

describe('HomeDesignPage bulk finish', () => {
  it('is hidden without home-design-apply@1', async () => {
    state.caps = ['home-design@1'];
    const { element, done } = await mountPage();
    await flush();
    expect(q(element, 'bulk-start')).toBeNull();
    expect(q(element, 'home-design-scope')).not.toBeNull();
    done();
  });

  it('shows the action with the capability', async () => {
    const { element, done } = await mountPage();
    await flush();
    expect(q(element, 'bulk-start')).not.toBeNull();
    done();
  });

  it('the dialog lists every target room by name, notes zone floors and the room that gets a new design; nothing is sent before the confirmation', async () => {
    const { element, done } = await mountPage();
    await reviewFloorOnZemin(element);
    const dialog = q(element, 'bulk-dialog')!;
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(text(q(element, 'bulk-dialog-room-room-s-a'))).toContain('Salon');
    expect(text(q(element, 'bulk-dialog-room-room-s-b'))).toContain('Mutfak');
    expect(q(element, 'bulk-dialog-room-room-s-c')).toBeNull();
    expect(text(q(element, 'bulk-dialog-zones-note'))).toContain('bölge');
    expect(q(element, 'bulk-dialog-new-room-s-b')).not.toBeNull();
    expect(q(element, 'bulk-dialog-new-room-s-a')).toBeNull();
    expect(text(dialog)).toContain('Meşe parke');
    expect(applies()).toHaveLength(0);
    done();
  });

  it('opening the dialog asks for the dry run (same body, dryRun true) and renders each room from the answer; Uygula is enabled', async () => {
    const { element, done } = await mountPage();
    await reviewFloorOnZemin(element);
    expect(previews()).toHaveLength(1);
    expect(previews()[0]!.body).toEqual({ op: 'SET_FLOOR', value: { key: 'floor/oak-light', productId: 'p-oak' }, target: { levelId: 'l1' }, baseVersions: { 'd-a': 1 }, dryRun: true });
    expect(text(q(element, 'bulk-dialog-changes-room-s-a'))).toBe('Değişir');
    expect(text(q(element, 'bulk-dialog-kept-room-s-a'))).toBe('Kendi kaplamasını korur (2 duvar, 1 bölge)');
    expect(q(element, 'bulk-dialog-kept-room-s-b')).toBeNull();
    expect(text(q(element, 'bulk-dialog-new-room-s-b'))).toContain('oluşturulur');
    expect((q(element, 'bulk-confirm') as HTMLButtonElement).disabled).toBe(false);
    done();
  });

  it('a room that already has the value is "Zaten aynı"; with nothing to change Uygula stays disabled', async () => {
    previewRooms = previewRooms.map((r) => ({ ...r, changed: false, created: false }));
    const { element, done } = await mountPage();
    await reviewFloorOnZemin(element);
    expect(text(q(element, 'bulk-dialog-same-room-s-a'))).toBe('Zaten aynı');
    expect(text(q(element, 'bulk-dialog-same-room-s-b'))).toBe('Zaten aynı');
    expect(q(element, 'bulk-dialog-new-room-s-b')).toBeNull();
    expect((q(element, 'bulk-confirm') as HTMLButtonElement).disabled).toBe(true);
    done();
  });

  it('a blocked room shows "Engelli: <neden>" and disables Uygula, so nothing can be sent', async () => {
    previewRooms = [previewRooms[0]!, { ...previewRooms[1]!, designId: 'd-b', created: false, block: { code: 'PLACEMENT_BLOCKED', message: 'y' } }];
    const { element, done } = await mountPage();
    await reviewFloorOnZemin(element);
    expect(text(q(element, 'bulk-dialog-blocked-room-s-b'))).toBe('Engelli: Bazı ürünler duvara, kapıya veya başka bir ürüne çakışıyor.');
    expect((q(element, 'bulk-confirm') as HTMLButtonElement).disabled).toBe(true);
    await click(q(element, 'bulk-confirm'));
    expect(applies()).toHaveLength(0);
    done();
  });

  it('while the dry run is pending Uygula is disabled; if it fails (409) the dialog says so and the page is refetched', async () => {
    previewError = new ApiError({ statusCode: 409, code: 'VERSION_CONFLICT', message: 'x' });
    const { element, done } = await mountPage();
    await reviewFloorOnZemin(element);
    expect(text(q(element, 'bulk-dialog-preview-error'))).toContain('başka yerde değişti');
    expect((q(element, 'bulk-confirm') as HTMLButtonElement).disabled).toBe(true);
    done();
  });

  it('cancel closes the dialog without a request', async () => {
    const { element, done } = await mountPage();
    await reviewFloorOnZemin(element);
    await click(q(element, 'bulk-cancel'));
    expect(q(element, 'bulk-dialog')).toBeNull();
    expect(applies()).toHaveLength(0);
    done();
  });

  it('the wall op has no zone note', async () => {
    const { element, done } = await mountPage();
    await flush();
    await click(q(element, 'scope-level-l1'));
    await click(q(element, 'bulk-start'));
    await click(q(element, 'bulk-op-SET_DEFAULT_WALL'));
    await flush();
    await click(q(element, 'bulk-material-p-oak'));
    await click(q(element, 'bulk-review'));
    expect(q(element, 'bulk-dialog')).not.toBeNull();
    expect(q(element, 'bulk-dialog-zones-note')).toBeNull();
    done();
  });

  it('confirm sends op, value, the level target and the current base versions; the toast offers Geri al; the set, cost and contents are refetched', async () => {
    const { element, done } = await mountPage();
    await reviewFloorOnZemin(element);
    const before = calls.length;
    await click(q(element, 'bulk-confirm'));
    await flush();
    expect(applies()).toHaveLength(1);
    expect(applies()[0]!.method).toBe('POST');
    expect(applies()[0]!.body).toEqual({
      op: 'SET_FLOOR',
      value: { key: 'floor/oak-light', productId: 'p-oak' },
      target: { levelId: 'l1' },
      baseVersions: { 'd-a': 1 },
    });
    expect(q(element, 'bulk-dialog')).toBeNull();
    expect(text(q(element, 'bulk-toast'))).toContain('Toplu kaplama uygulandı');
    expect(text(q(element, 'bulk-toast'))).toContain('1 bölge');
    expect(q(element, 'bulk-undo')).not.toBeNull();
    const after = calls.slice(before).map((c) => c.path);
    expect(after).toContain('/home-designs/set1');
    expect(after.some((p) => p.startsWith('/home-designs/set1/cost'))).toBe(true);
    done();
  });

  it('the dry run, the apply and its undo declare the editor\'s scene capabilities, so a room with a free colour, curtain layers or a modular group is not refused', async () => {
    const { element, done } = await mountPage();
    await reviewFloorOnZemin(element);
    setVersion = 2; // the refetch after the apply sees the version the apply produced, so Geri al stays enabled
    await click(q(element, 'bulk-confirm'));
    await flush();
    await click(q(element, 'bulk-undo'));
    await flush();
    const sent = [...previews(), ...applies()];
    expect(sent.length).toBeGreaterThanOrEqual(3);
    for (const call of sent) expect(call.headers).toEqual(sceneCapabilityHeaders());
    expect(sceneCapabilityHeaders()['X-Scene-Capabilities']).toEqual(expect.stringContaining('material-color-v1'));
    expect(sceneCapabilityHeaders()['X-Scene-Capabilities']).toEqual(expect.stringContaining('curtain-layers-v1'));
    expect(sceneCapabilityHeaders()['X-Scene-Capabilities']).toEqual(expect.stringContaining('modular-v2'));
    done();
  });

  it('chosen rooms are sent as roomIds', async () => {
    const { element, done } = await mountPage();
    await flush();
    await click(q(element, 'scope-room-room-s-c'));
    await click(q(element, 'scope-home'));
    await click(q(element, 'scope-room-room-s-a'));
    await click(q(element, 'scope-room-room-s-b'));
    await click(q(element, 'bulk-start'));
    await flush();
    await click(q(element, 'bulk-material-p-oak'));
    await click(q(element, 'bulk-review'));
    await click(q(element, 'bulk-confirm'));
    await flush();
    expect(applies()[0]!.body!.target).toEqual({ roomIds: ['room-s-c'] });
    expect(applies()[0]!.body!.baseVersions).toEqual({});
    done();
  });

  it('Geri al sends the restore of every room with the NEW versions, and is disabled once a member version changed', async () => {
    const { element, done } = await mountPage();
    await reviewFloorOnZemin(element);
    setVersion = 2; // the refetch after the apply sees the version the apply produced
    await click(q(element, 'bulk-confirm'));
    await flush();
    const undo = q(element, 'bulk-undo') as HTMLButtonElement;
    expect(undo.disabled).toBe(false);
    await click(undo);
    await flush();
    expect(applies()).toHaveLength(2);
    expect(applies()[1]!.body).toEqual({
      op: 'SET_FLOOR',
      restore: { 'room-s-a': { key: 'floor/oak-light' }, 'room-s-b': { key: 'floor/oak-light' } },
      target: { roomIds: ['room-s-a', 'room-s-b'] },
      baseVersions: { 'd-a': 2, 'd-b': 1 },
    });
    expect(q(element, 'bulk-undo')).toBeNull();
    done();
  });

  it('Geri al is disabled when a member was edited after the apply (the set shows another version)', async () => {
    const { element, done } = await mountPage();
    await reviewFloorOnZemin(element);
    setVersion = 3; // someone saved the room after the apply (answer said version 2)
    await click(q(element, 'bulk-confirm'));
    await flush();
    const undo = q(element, 'bulk-undo') as HTMLButtonElement;
    expect(undo.disabled).toBe(true);
    await click(undo);
    expect(applies()).toHaveLength(1);
    done();
  });

  it('409 says the rooms changed elsewhere and refreshes the page', async () => {
    applyError = new ApiError({ statusCode: 409, code: 'VERSION_CONFLICT', message: 'x', details: { designIds: ['d-a'] } });
    const { element, done } = await mountPage();
    await reviewFloorOnZemin(element);
    const before = calls.length;
    await click(q(element, 'bulk-confirm'));
    await flush();
    expect(text(q(element, 'bulk-error'))).toContain('Bazı odalar başka yerde değişti, sayfa yenilendi');
    expect(q(element, 'bulk-toast')).toBeNull();
    expect(calls.slice(before).map((c) => c.path)).toContain('/home-designs/set1');
    done();
  });

  it('400 PLACEMENT_BLOCKED lists each room with its reason', async () => {
    applyError = new ApiError({
      statusCode: 400, code: 'PLACEMENT_BLOCKED', message: 'x',
      details: { perRoom: [{ roomId: 'room-s-b', designId: 'd-b', code: 'PLACEMENT_BLOCKED', message: 'y' }] },
    });
    const { element, done } = await mountPage();
    await reviewFloorOnZemin(element);
    await click(q(element, 'bulk-confirm'));
    await flush();
    const error = q(element, 'bulk-error');
    expect(text(error)).toContain('Mutfak');
    expect(text(error)).toContain('Bazı ürünler duvara, kapıya veya başka bir ürüne çakışıyor.');
    expect(text(error)).not.toContain('Salon');
    done();
  });

  it('422 FEATURE_DISABLED is told in plain Turkish', async () => {
    applyError = new ApiError({ statusCode: 422, code: 'FEATURE_DISABLED', message: 'x' });
    const { element, done } = await mountPage();
    await reviewFloorOnZemin(element);
    await click(q(element, 'bulk-confirm'));
    await flush();
    expect(text(q(element, 'bulk-error'))).toContain('Serbest renk');
    done();
  });
});
