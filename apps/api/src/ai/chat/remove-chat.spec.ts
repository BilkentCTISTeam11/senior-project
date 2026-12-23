import { describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, type PlacedItem } from '@keyif/scene-schema';
import type { ProductsService } from '../../catalog/products.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { DesignsService } from '../../rooms/designs.service';
import { ChatDesignTools, LOOSE_TOOLS } from './design-tools';
import { REMOVE_ITEMS_MAX, resolveRemoval, restingOn } from './remove-items';

const designId = '019a1122-1234-7123-8123-123456789abc';
const roomId = '019a1122-1234-7123-8123-123456789abe';
const room = () => RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 2.7,
  openings: [{ id: 'door-1', type: 'DOOR', wallIndex: 0, offset: 0.5, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' }] });
const decode = (content: string) => JSON.parse(content.split('\n')[1]!) as Record<string, unknown>;
const item = (id: string, productId: string, x: number, z: number, extra: Partial<PlacedItem> = {}): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', ...extra }) as PlacedItem;
const priced = (productId: string, name: string, price: number, variants: { id: string; name: string; priceDelta: number }[] = []) =>
  [productId, { productId, name, price, currency: 'TRY', vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants }] as const;
const dim = (categorySlug: string) => ({ width: 1, depth: 0.5, height: 0.5, categorySlug });

function setup(items: PlacedItem[]) {
  const document = room();
  const detail = { id: designId, roomId, name: 'My design', itemCount: items.length, scene: { ...emptyScene(roomId), items }, cost: { total: 0 } };
  const catalogue = {
    dims: new Map([['p-ac', dim('klima')], ['p-tvu', dim('tv-unitesi')], ['p-tv', dim('televizyon')], ['p-chair', dim('berjer')], ['p-lamp', dim('lambader')]]),
    priced: new Map([priced('p-ac', 'Split klima', 4500), priced('p-tvu', 'TV unit', 3000), priced('p-tv', 'Smart TV', 12000), priced('p-chair', 'Berjer', 2000, [{ id: 'leather', name: 'Deri', priceDelta: 500 }]), priced('p-lamp', 'Lambader', 800)]),
  };
  const designs = { get: vi.fn().mockResolvedValue(detail), catalogFor: vi.fn().mockResolvedValue(catalogue), propose: vi.fn(), save: vi.fn() };
  const products = { detailForAiById: vi.fn() };
  const prisma = { product: { findMany: vi.fn().mockResolvedValue([{ id: 'p-ac', images: [{ url: 'https://img/ac.jpg' }] }]) }, room: { findFirst: vi.fn().mockResolvedValue({ id: roomId, name: 'Room', document }) } };
  const tools = new ChatDesignTools(prisma as unknown as PrismaService, designs as unknown as DesignsService, products as unknown as ProductsService);
  return { tools, designs, prisma, detail };
}
const livingRoom = () => [
  item('ac', 'p-ac', 2, 0.1, { anchor: 'WALL', wallIndex: 0 }),
  item('tvu', 'p-tvu', 3.8, 1.5),
  item('tv', 'p-tv', 3.8, 1.5, { anchor: 'SURFACE', parentItemId: 'tvu' }),
  item('chair-near', 'p-chair', 0.6, 0.5, { variantId: 'leather' }),
  item('chair-far', 'p-chair', 3.5, 2.8),
  item('lamp', 'p-lamp', 0.3, 2.8),
];

describe('propose_remove (chat removal)', () => {
  it('is a loose tool with a short description, so the strict-grammar budget is untouched', () => {
    const { tools } = setup([]);
    const definition = tools.definitions.find((d) => d.name === 'propose_remove')!;
    expect(definition.strict).toBe(false); expect(LOOSE_TOOLS.has('propose_remove')).toBe(true);
    expect(definition.input_schema.additionalProperties).toBe(false);
    expect(definition.description!.length).toBeLessThan(700);
    expect(Object.keys(definition.input_schema.properties as object).sort()).toEqual(['designId', 'itemIds', 'targets']);
  });
  it('resolves "the air conditioner" on its own, prices it and returns a pending card without changing the design', async () => {
    const { tools, detail, designs } = setup(livingRoom());
    const before = structuredClone(detail.scene);
    const result = await tools.execute('propose_remove', { designId, targets: [{ category: 'klima', selector: 'only' }] }, 'owner');
    expect(result.is_error).toBeUndefined();
    expect(result.placement).toEqual({ designId, kind: 'remove', items: [{ itemId: 'ac', name: 'Split klima', image: 'https://img/ac.jpg', price: 4500 }], saving: 4500, currency: 'TRY' });
    expect(decode(result.content)).toMatchObject({ kind: 'placement', pending: true, placement: { kind: 'remove' } });
    expect(detail.scene).toEqual(before); expect(designs.save).not.toHaveBeenCalled(); expect(designs.propose).not.toHaveBeenCalled();
  });
  it('lists what rests on a removed item and counts it in the saving', async () => {
    const { tools } = setup(livingRoom());
    const result = await tools.execute('propose_remove', { designId, itemIds: ['tvu'] }, 'owner');
    expect(result.placement).toMatchObject({ kind: 'remove', items: [{ itemId: 'tvu', price: 3000 }], alsoRemoved: [{ itemId: 'tv', name: 'Smart TV', price: 12000 }], saving: 15000, currency: 'TRY' });
    expect(decode(result.content).note).toContain('alsoRemoved');
  });
  it('folds an item that rests on another selected item into it, and prices a variant', async () => {
    const { tools } = setup(livingRoom());
    const result = await tools.execute('propose_remove', { designId, itemIds: ['tvu', 'tv', 'chair-near'] }, 'owner');
    expect(result.placement).toMatchObject({ items: [{ itemId: 'tvu' }, { itemId: 'chair-near', price: 2500 }], alsoRemoved: [{ itemId: 'tv' }], saving: 17500 });
  });
  it('asks instead of guessing when two items match, and measures nearest_door', async () => {
    const { tools } = setup(livingRoom());
    const several = await tools.execute('propose_remove', { designId, targets: [{ category: 'berjer', selector: 'only' }] }, 'owner');
    expect(several.is_error).toBe(true); expect(decode(several.content)).toMatchObject({ error: 'ITEM_AMBIGUOUS', reason: 'SEVERAL', hint: expect.stringContaining('one short question') });
    expect((decode(several.content).candidates as unknown[]).length).toBe(2);
    const near = await tools.execute('propose_remove', { designId, targets: [{ category: 'berjer', selector: 'nearest_door' }] }, 'owner');
    expect(near.placement).toMatchObject({ items: [{ itemId: 'chair-near' }] });
  });
  it('narrows a descriptor to one wall (wall number as the editor shows it)', async () => {
    const items = [item('c1', 'p-chair', 0.2, 1.5), item('c2', 'p-chair', 3.8, 1.5)];
    const { tools } = setup(items);
    const wall4 = await tools.execute('propose_remove', { designId, targets: [{ category: 'berjer', selector: 'only', wallNumber: 4 }] }, 'owner');
    expect(wall4.placement).toMatchObject({ items: [{ itemId: 'c1' }] });
    const wall2 = await tools.execute('propose_remove', { designId, targets: [{ category: 'berjer', selector: 'only', wallNumber: 2 }] }, 'owner');
    expect(wall2.placement).toMatchObject({ items: [{ itemId: 'c2' }] });
    const none = await tools.execute('propose_remove', { designId, targets: [{ category: 'berjer', selector: 'only', wallNumber: 1 }] }, 'owner');
    expect(decode(none.content)).toMatchObject({ error: 'TARGET_NOT_FOUND', category: 'berjer' });
  });
  it('refuses unknown ids, unknown categories, empty input, too many items and modular group members', async () => {
    const items = [...livingRoom(), item('m1', 'p-chair', 1, 1, { compositionId: 'comp-1' })];
    const { tools } = setup(items);
    expect(decode((await tools.execute('propose_remove', { designId, itemIds: ['nope'] }, 'owner')).content)).toMatchObject({ error: 'ITEM_NOT_FOUND', unknown: ['nope'] });
    expect(decode((await tools.execute('propose_remove', { designId, itemIds: ['ac', 'nope'] }, 'owner')).content)).toMatchObject({ error: 'ITEM_NOT_FOUND' });
    expect(decode((await tools.execute('propose_remove', { designId, targets: [{ category: 'piyano', selector: 'only' }] }, 'owner')).content)).toMatchObject({ error: 'TARGET_NOT_FOUND', categories: expect.arrayContaining(['klima']) });
    expect(decode((await tools.execute('propose_remove', { designId }, 'owner')).content)).toMatchObject({ error: 'INVALID_TOOL_INPUT' });
    expect(decode((await tools.execute('propose_remove', { designId, itemIds: Array.from({ length: REMOVE_ITEMS_MAX + 1 }, (_, i) => `x${i}`) }, 'owner')).content)).toMatchObject({ error: 'INVALID_TOOL_INPUT' });
    expect(decode((await tools.execute('propose_remove', { designId, itemIds: ['m1'] }, 'owner')).content)).toMatchObject({ error: 'ITEM_IN_MODULAR_GROUP', itemIds: ['m1'] });
    expect((await tools.execute('propose_remove', { designId, targets: [{ category: 'klima', selector: 'only' }], extra: 1 }, 'owner')).is_error).toBe(true);
  });
  it('treats empty values from the model as not given, and says so when the design is empty', async () => {
    const { tools } = setup(livingRoom());
    const result = await tools.execute('propose_remove', { designId, itemIds: [], targets: [{ category: 'klima', selector: 'only', wallNumber: 0 }] }, 'owner');
    expect(result.placement).toMatchObject({ items: [{ itemId: 'ac' }] });
    const empty = setup([]);
    expect(decode((await empty.tools.execute('propose_remove', { designId, itemIds: ['a'] }, 'owner')).content)).toEqual({ error: 'NOTHING_TO_REMOVE' });
  });
  it('is owner-only: anonymous calls never read anything', async () => {
    const { tools, designs } = setup(livingRoom());
    expect(decode((await tools.execute('propose_remove', { designId, itemIds: ['ac'] })).content)).toEqual({ error: 'NOT_FOUND' });
    expect(designs.get).not.toHaveBeenCalled();
  });
  it('leaves out saving and pictures when nothing is priced or the picture lookup fails', async () => {
    const { tools, designs, prisma } = setup(livingRoom());
    prisma.product.findMany.mockRejectedValue(new Error('db'));
    designs.catalogFor.mockResolvedValue({ dims: new Map([['p-ac', dim('klima')]]), priced: new Map() });
    const result = await tools.execute('propose_remove', { designId, itemIds: ['ac'] }, 'owner');
    expect(result.placement).toEqual({ designId, kind: 'remove', items: [{ itemId: 'ac', name: 'Unavailable product', image: null }] });
  });
});

describe('remove-items helpers', () => {
  it('restingOn follows parentItemId and slot hosts transitively', () => {
    const items = [item('a', 'p', 0, 0), item('b', 'p', 0, 0, { parentItemId: 'a' }), item('c', 'p', 0, 0, { parentItemId: 'b' }), item('d', 'p', 0, 0, { slot: { hostItemId: 'a', key: 'k' } } as Partial<PlacedItem>), item('e', 'p', 0, 0)];
    expect(restingOn(items, ['a']).map((i) => i.id).sort()).toEqual(['b', 'c', 'd']);
    expect(restingOn(items, ['e'])).toEqual([]);
  });
  it('resolveRemoval unions ids and descriptors without duplicates', () => {
    const items = livingRoom();
    const ctx = { room: room(), items, categoryOf: (i: PlacedItem) => ({ 'p-ac': 'klima', 'p-lamp': 'lambader' } as Record<string, string>)[i.productId] };
    expect(resolveRemoval(ctx, { itemIds: ['ac'], targets: [{ category: 'klima', selector: 'only' }, { category: 'lambader', selector: 'only' }] })).toEqual({ ok: true, itemIds: ['ac', 'lamp'] });
  });
});

describe('PRO-V1-8: an off-platform item in the chat', () => {
  it('has a neutral name in the design, on the card and everywhere else, never the typed one', async () => {
    const box = item('box', 'external:0a8f3f0e-6a0b-7c1d-8e2f-000000000001', 1, 1, { external: { kind: 'GENERAL', width: 1, depth: 0.5, height: 0.5 } });
    const { tools, designs } = setup([box, item('gone', 'p-gone', 2, 2)]);
    const read = decode((await tools.execute('get_my_design', { designId }, 'owner')).content) as { items: { itemId: string; name: string }[] };
    expect(read.items.map((i) => i.name)).toEqual(['Platform dışı ürün', 'Unavailable product']);
    const card = await tools.execute('propose_remove', { designId, itemIds: ['box'] }, 'owner');
    expect(card.placement).toMatchObject({ kind: 'remove', items: [{ itemId: 'box', name: 'Platform dışı ürün' }] });
    // The catalogue is always read without an owner: no name or price of the designer's row can reach the provider.
    for (const call of designs.catalogFor.mock.calls) expect(call[2]).toBeUndefined();
  });
});
