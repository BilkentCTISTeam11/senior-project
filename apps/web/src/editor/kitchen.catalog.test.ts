import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { api } from '../api/client';
import { useEditorStore } from './editor.store';
import { LINE_ID, RENODA_LINE, lineCatalog, lineProducts, productIdOf } from './three/cabinetTestKit';

/** CV3-05a §5.2 `loadKitchenCatalog` (C8): the palette, the template products and the line options, merged. */
vi.mock('../api/client', () => ({ api: vi.fn(), isApiError: () => false }));
const mockedApi = vi.mocked(api);

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(3, 2.4), ceilingHeight: 2.6,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
};
const s = () => useEditorStore.getState();
/** The base unit's current revision moves to 2 on the server (same payload). */
const BUMPED = productIdOf('alt-dolap');

function payloadOf(t: (typeof RENODA_LINE.templates)[number]) {
  const { slots, ...rest } = t.payload;
  return slots ? { ...rest, slots: slots.map((x) => ({ key: x.key, kind: x.kind, acceptsCategoryIds: x.acceptsCategorySlugs.map((slug) => `slug:${slug}`) })) } : rest;
}
function serve() {
  const products = lineProducts().map((p) => (p.id === BUMPED ? { ...p, configTemplate: { ...p.configTemplate!, currentRev: 2 } } : p));
  mockedApi.mockImplementation(async (path: string) => {
    if (path === '/config-lines/renoda-standart')
      return {
        id: LINE_ID, carcassDefaults: RENODA_LINE.line.carcassDefaults, options: RENODA_LINE.line.options,
        templates: RENODA_LINE.templates.map((t) => ({ productId: productIdOf(t.seedKey), currentRev: productIdOf(t.seedKey) === BUMPED ? 2 : 1, payloadVersion: 1, payload: payloadOf(t) })),
      } as never;
    if (path.startsWith('/products/batch')) return products as never;
    if (path === `/config-lines/${LINE_ID}/options`) return { id: LINE_ID, options: RENODA_LINE.line.options, carcassDefaults: RENODA_LINE.line.carcassDefaults } as never;
    throw new Error(`unexpected ${path}`);
  });
}

// A block body: a returned function would run as the hook's teardown.
beforeEach(() => {
  mockedApi.mockReset();
});

describe('loadKitchenCatalog', () => {
  it('merges the palette into the catalogue (pinned revisions kept), adds the products; a new kitchen has no template issue', async () => {
    serve();
    // A stored design pinned at revision 1 of the base unit (its catalogue from the design reads).
    s().load({ designId: 'd', roomId: 'r', name: 'K', version: 1, room, scene: emptyScene('r'), products: [], templates: lineCatalog(), customFurnitureEnabled: true });
    expect(s().kitchenCatalog.status).toBe('idle');
    await expect(s().loadKitchenCatalog()).resolves.toBe(true);
    expect(s().kitchenCatalog).toEqual({ status: 'ready', lineId: LINE_ID });
    expect(mockedApi.mock.calls.map(([path]) => path.split('?')[0])).toEqual(['/config-lines/renoda-standart', '/products/batch', `/config-lines/${LINE_ID}/options`]);
    const entry = s().templates.get(BUMPED)!;
    expect(entry.currentRev).toBe(2);
    expect([...entry.revisions.keys()].sort()).toEqual([1, 2]);
    expect(s().customFurnitureBaseline.templates).toBe(s().templates);
    expect(Object.keys(s().products)).toContain(BUMPED);
    const r = s().createKitchen({ picks: [{ wallId: 'w3' }, { wallId: 'w0' }], fridge: { kind: 'SOLO', width: 0.7 } });
    expect(r.ok).toBe(true);
    expect(s().validation!.issues.filter((i) => i.code.startsWith('CONFIG_'))).toEqual([]);
    expect(s().scene!.items.filter((i) => i.productId === BUMPED).every((i) => i.config!.templateRev === 2)).toBe(true);
  });

  it('a failed read leaves the tool unavailable; with the flag off nothing is asked', async () => {
    mockedApi.mockRejectedValue(new Error('404'));
    s().load({ designId: 'd', roomId: 'r', name: 'K', version: 1, room, scene: emptyScene('r'), products: [], customFurnitureEnabled: true });
    await expect(s().loadKitchenCatalog()).resolves.toBe(false);
    expect(s().kitchenCatalog.status).toBe('unavailable');
    expect(s().createKitchen({ picks: [{ wallId: 'w0' }], fridge: { kind: 'NONE' } })).toMatchObject({ ok: false, refusal: { key: 'editor.kitchen.unavailable' } });
    mockedApi.mockClear();
    s().load({ designId: 'd', roomId: 'r', name: 'K', version: 1, room, scene: emptyScene('r'), products: [], customFurnitureEnabled: false });
    await expect(s().loadKitchenCatalog()).resolves.toBe(false);
    expect(mockedApi).not.toHaveBeenCalled();
  });

  it('mn7: concurrent calls share one read; a design loaded meanwhile drops the answer', async () => {
    serve();
    s().load({ designId: 'd', roomId: 'r', name: 'K', version: 1, room, scene: emptyScene('r'), products: [], customFurnitureEnabled: true });
    const first = s().loadKitchenCatalog();
    const second = s().loadKitchenCatalog();
    expect(second).toBe(first);
    await first;
    expect(mockedApi).toHaveBeenCalledTimes(3);
    mockedApi.mockClear();
    s().load({ designId: 'd', roomId: 'r', name: 'K', version: 1, room, scene: emptyScene('r'), products: [], customFurnitureEnabled: true });
    const inFlight = s().loadKitchenCatalog();
    s().load({ designId: 'other', roomId: 'r', name: 'K2', version: 1, room, scene: emptyScene('r'), products: [], customFurnitureEnabled: true });
    await expect(inFlight).resolves.toBe(false);
    expect(s().kitchenCatalog.status).toBe('idle');
    expect(s().templates.size).toBe(0);
  });
});
