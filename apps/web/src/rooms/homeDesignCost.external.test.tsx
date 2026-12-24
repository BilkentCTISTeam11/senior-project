// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { PlanFurnitureItem } from '@keyif/scene-engine';
import { mount } from '../buildings/testkit';
import { testI18n } from '../test-i18n';
import { labelExternalFurniture } from './externalFurniture';
import { HomeDesignCostSheet } from './HomeDesignCostSheet';
import { buildCostCsv } from './homeDesignCostCsv';
import type { HomeDesignCost } from './homeDesigns.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roomLines = {
  lines: [
    { productId: 'external:1', name: 'Sehpa', quantity: 2, unitPrice: 1000, total: 2000 },
    { productId: 'external:2', name: null, quantity: 1, unitPrice: null, total: null },
  ],
};
const plain: HomeDesignCost = {
  homeDesignId: 'h', currency: 'TRY', total: 20000, itemCount: 1, rooms: [{ roomId: 'r1', spaceId: 's', designId: 'd', itemCount: 1, total: 20000 }],
  vendors: [{ vendorId: 'v', vendorSlug: 'v', companyName: 'Satıcı', itemCount: 1, subtotal: 20000 }],
  lines: [{ productId: 'sofa', name: 'Koltuk', vendorId: 'v', unitPrice: 20000, quantity: 1, subtotal: 20000, roomIds: ['r1'] }],
  surfaceLines: [], configuredLines: [], runLines: [], unpriced: [],
};
const mixed: HomeDesignCost = {
  ...plain,
  itemCount: 2, total: 25000,
  rooms: [
    { ...plain.rooms[0]!, cost: { external: { ...roomLines, subtotal: 2000, unpricedCount: 1 } } },
    { roomId: 'r2', spaceId: 's2', designId: 'd2', itemCount: 1, total: 5000, cost: {} },
  ],
  external: {
    lines: [
      { productId: 'external:1', name: '=HYPERLINK("https://kotu.test")', quantity: 2, unitPrice: 1000, total: 2000, roomIds: ['r1'] },
      { productId: 'external:2', name: null, quantity: 1, unitPrice: null, total: null, roomIds: ['r1'] },
    ],
    subtotal: 2000,
    unpricedCount: 1,
  },
};
const roomName = (id: string) => (id === 'r2' ? 'Mutfak' : 'Salon');
const show = async (cost: HomeDesignCost) => (await mount([{ path: '/', element: <HomeDesignCostSheet cost={cost} roomName={roomName} csvName="x.csv" /> }], '/', 'tr')).element;
const csv = async (cost: HomeDesignCost) => buildCostCsv(cost, roomName, (await testI18n('tr')).t, () => '').split('\r\n');

describe('home cost sheet and CSV with off-platform products (PRO-V1-8)', () => {
  it('a room row shows the full amount and count, and names what has no price; a room without any stays as it was', async () => {
    const host = await show(mixed);
    const rows = [...host.querySelectorAll('[data-testid="home-design-cost-room"]')].map((r) => r.textContent!);
    expect(rows[0]).toContain('4 ürün');
    expect(rows[0]).toContain('22.000');
    expect(rows[0]).toContain('1 ürünün fiyatı girilmedi, toplama dahil değil.');
    expect(rows[1]).toContain('1 ürün');
    expect(rows[1]).toContain('5.000');
    expect(rows[1]).not.toContain('girilmedi');
    const room = (await csv(mixed)).slice(1, 3);
    expect(room).toEqual(['Odalara göre;Salon;;Salon;4;"1 ürünün fiyatı girilmedi, toplama dahil değil.";22000', 'Odalara göre;Mutfak;;Mutfak;1;;5000']);
    expect((await csv(plain))[1]).toBe('Odalara göre;Salon;;Salon;1;;20000');
  });
  it('shows both sums and the group with its rooms', async () => {
    const host = await show(mixed);
    const at = (id: string) => host.querySelector(`[data-testid="${id}"]`)!.textContent!;
    expect(at('cost-external')).toContain('Platform dışı ürün');
    expect(at('cost-external')).toContain('Fiyat girilmedi');
    expect(at('cost-external')).toContain('Salon');
    expect(at('home-design-cost-renoda')).toContain('25.000');
    expect(at('home-design-cost-total')).toContain('27.000');
  });
  it('stays as it was without any', async () => {
    const host = await show(plain);
    expect(host.querySelector('[data-testid="cost-external"]')).toBeNull();
    expect(host.querySelector('[data-testid="home-design-cost-renoda"]')).toBeNull();
    expect((await csv(plain)).at(-2)).toBe('Toplam;;;;;;20000');
  });
  it('writes the group into the CSV, a typed formula as text and no price as words', async () => {
    const rows = await csv(mixed);
    expect(rows.slice(-5, -1)).toEqual([
      `Platform dışı ürünler;"'=HYPERLINK(""https://kotu.test"")";Platform dışı;Salon;2;1000;2000`,
      'Platform dışı ürünler;Platform dışı ürün;Platform dışı;Salon;1;Fiyat girilmedi;',
      'Renoda toplamı;;;;;;25000',
      'Genel toplam;;;;;;27000',
    ]);
  });
  it('labels the furniture plan: the vendor column and the name of a deleted product', async () => {
    const { t } = await testI18n('tr');
    const item = (patch: Partial<PlanFurnitureItem>) => ({ name: 'Koltuk', vendorName: 'Satıcı', ...patch }) as PlanFurnitureItem;
    const out = labelExternalFurniture([item({}), item({ name: 'Sehpa', vendorName: null, external: true }), item({ name: '', vendorName: null, external: true })], t);
    expect(out.map((i) => [i.name, i.vendorName])).toEqual([['Koltuk', 'Satıcı'], ['Sehpa', 'Platform dışı'], ['Platform dışı ürün', 'Platform dışı']]);
  });
});
