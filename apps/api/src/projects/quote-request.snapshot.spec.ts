import { describe, expect, it } from 'vitest';
import {
  MAX_BODY,
  quoteBody,
  type QuoteRoom,
  type QuoteRoomCostInput,
  quoteStatus,
  splitByVendor,
} from './quote-request.snapshot';

const line = (
  productId: string,
  vendorId: string,
  unitPrice: number,
  variantName: string | null = null,
) => ({
  productId,
  name: `Ürün ${productId}`,
  variantName,
  unitPrice,
  vendorId,
});
const surface = (productId: string, vendorId: string, quantity: number) => ({
  productId,
  name: `Boya ${productId}`,
  variantName: null,
  quantity,
  unit: 'M2' as const,
  unitPrice: 10,
  total: quantity * 10,
  vendorId,
});

const costs: QuoteRoomCostInput[] = [
  {
    roomId: 'salon',
    cost: {
      lines: [
        line('a', 'v1', 100),
        line('a', 'v1', 100),
        line('b', 'v2', 50),
        line('a', 'v1', 100, 'Gri'),
      ],
      surfaceLines: [surface('p', 'v3', 12.5)],
    },
  },
  {
    roomId: 'yatak',
    cost: {
      lines: [line('c', 'v2', 30)],
      surfaceLines: [surface('p', 'v3', 4), surface('p', 'v3', 1.25)],
    },
  },
  { roomId: 'bos', cost: { lines: [], surfaceLines: [] } },
];
const names: Record<string, string> = { salon: 'Salon', yatak: 'Yatak odası', bos: 'Boş' };

describe('splitByVendor (PRO-V1-6 D2/D3)', () => {
  it('never sends an off-platform product to a vendor (PRO-V1-8)', () => {
    const external = { lines: [{ productId: 'external:x', name: 'Mermer sehpa', quantity: 1, unitPrice: 5, total: 5 }], subtotal: 5, unpricedCount: 0 };
    const withExternal = costs.map((c) => ({ ...c, cost: { ...c.cost, external } }));
    expect(splitByVendor(withExternal, (id) => names[id]!)).toEqual(splitByVendor(costs, (id) => names[id]!));
  });

  it('gives every vendor only its own rooms and items, with quantities', () => {
    const out = splitByVendor(costs, (id) => names[id]!);
    expect(out.map((v) => v.vendorId)).toEqual(['v1', 'v2', 'v3']);
    const [v1, v2, v3] = out;
    expect(v1!.rooms).toEqual([
      {
        name: 'Salon',
        items: [
          expect.objectContaining({
            productId: 'a',
            variantName: null,
            quantity: 2,
            unit: 'PIECE',
            total: 200,
          }),
          expect.objectContaining({ productId: 'a', variantName: 'Gri', quantity: 1 }),
        ],
      },
    ]);
    expect(v1!.itemCount).toBe(3);
    expect(v1!.total).toBe(300);
    expect(v1!.productIds).toEqual(['a']);
    expect(v2!.rooms.map((r) => r.name)).toEqual(['Salon', 'Yatak odası']);
    expect(v2!.productIds).toEqual(['b', 'c']);
    // A finish is one item per room; its area is summed.
    expect(v3!.rooms[1]!.items).toEqual([
      expect.objectContaining({ kind: 'surface', quantity: 5.25, unit: 'M2', total: 52.5 }),
    ]);
    expect(v3!.itemCount).toBe(2);
    expect(out.flatMap((v) => v.rooms).some((r) => r.name === 'Boş')).toBe(false);
  });

  it('leaves out the lines `include` refuses, and a vendor with none left', () => {
    const out = splitByVendor(
      costs,
      (id) => names[id]!,
      (id) => id !== 'b' && id !== 'p',
    );
    expect(out.map((v) => v.vendorId)).toEqual(['v1', 'v2']);
    expect(out[1]!.productIds).toEqual(['c']);
    expect(out[1]!.rooms.map((r) => r.name)).toEqual(['Yatak odası']);
  });
});

describe('quoteBody (PRO-V1-6 D5)', () => {
  const rooms: QuoteRoom[] = [
    {
      name: 'Salon',
      items: [
        {
          productId: 'a',
          kind: 'product',
          name: 'Koltuk',
          variantName: 'Gri',
          quantity: 2,
          unit: 'PIECE',
          unitPrice: 100,
          total: 200,
        },
        {
          productId: 'p',
          kind: 'surface',
          name: 'Boya',
          variantName: null,
          quantity: 12.5,
          unit: 'M2',
          unitPrice: 10,
          total: 125,
        },
      ],
    },
  ];

  it('lists the items per room with quantities and no prices, then the note', () => {
    const body = quoteBody(rooms, 'Teslim Mart sonu.');
    expect(body).toContain('Salon:\n- Koltuk (Gri): 2 adet\n- Boya: 12,5 m²');
    expect(body).not.toMatch(/100|200|125/);
    expect(body.endsWith('Not: Teslim Mart sonu.')).toBe(true);
  });

  it('cuts a long list to 4000 characters and says how many items are only in the attached list', () => {
    const many: QuoteRoom[] = [
      {
        name: 'Salon',
        items: Array.from({ length: 200 }, (_, i) => ({
          productId: `p${i}`,
          kind: 'product' as const,
          name: `Uzun bir ürün adı numarası ${i} `.repeat(2),
          variantName: null,
          quantity: 1,
          unit: 'PIECE' as const,
          unitPrice: 1,
          total: 1,
        })),
      },
    ];
    const body = quoteBody(many, 'Not metni');
    expect(body.length).toBeLessThanOrEqual(MAX_BODY);
    const shown = body.split('\n').filter((l) => l.startsWith('- ')).length;
    expect(body).toContain(`+${200 - shown} kalem daha ekteki listede.`);
    expect(body.endsWith('Not: Not metni')).toBe(true);
  });
});

describe('quoteStatus (PRO-V1-6 D7)', () => {
  it('is answered once the vendor side wrote', () => {
    expect(quoteStatus(null)).toBe('SENT');
    expect(quoteStatus(new Date())).toBe('ANSWERED');
  });
});
