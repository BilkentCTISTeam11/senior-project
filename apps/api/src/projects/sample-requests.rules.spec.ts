import { describe, expect, it } from 'vitest';
import {
  linesByVendor,
  refusalOf,
  type RuleProduct,
  sameLines,
  sampleBody,
  SAMPLE_MESSAGES,
  type SampleHistory,
} from './sample-requests.rules';

/** PRO-V1-25 (docs/tasks/pro/PRO-V1-25-sample-requests.md, section 5): the pure rules of a sample request. */
const product = (over: Partial<RuleProduct> = {}): RuleProduct => ({
  id: 'p1',
  name: 'Keten kumaş',
  sku: 'KT-1',
  kind: 'OBJECT',
  isBundle: false,
  offersSamples: true,
  vendorId: 'v1',
  vendor: { slug: 'moda-ev', companyName: 'Moda Ev', contactPrefs: {} },
  catalogSourceProduct: null,
  catalogSourceModel: null,
  variants: [
    { id: 'a', name: 'Ekru', sku: 'KT-1-E', available: true },
    { id: 'b', name: 'Gri', sku: null, available: false },
  ],
  ...over,
});
const none: SampleHistory = { blocked: new Set(), requestsToVendor: new Map() };
const history = (over: Partial<SampleHistory>): SampleHistory => ({ ...none, ...over });

describe('refusalOf', () => {
  it('accepts a public product that offers samples, with and without a variant', () => {
    expect(refusalOf(product(), { productId: 'p1', variantId: null }, none)).toBeNull();
    expect(refusalOf(product(), { productId: 'p1', variantId: 'a' }, none)).toBeNull();
    expect(
      refusalOf(product({ kind: 'SURFACE' }), { productId: 'p1', variantId: null }, none),
    ).toBeNull();
  });

  it.each([
    ['an unknown or hidden product', undefined, null, none, 'PRODUCT_UNAVAILABLE'],
    ['the marker off', product({ offersSamples: false }), null, none, 'NO_SAMPLES'],
    ['a bundle', product({ isBundle: true }), null, none, 'NO_SAMPLES'],
    [
      'a display-only source',
      product({ catalogSourceProduct: { source: 'abo' } }),
      null,
      none,
      'NO_SAMPLES',
    ],
    ['a variant that is gone', product(), 'zz', none, 'VARIANT_UNAVAILABLE'],
    ['a variant that is switched off', product(), 'b', none, 'VARIANT_UNAVAILABLE'],
    [
      'a vendor that takes no inquiries',
      product({ vendor: { slug: 's', companyName: 'S', contactPrefs: { inquiry: false } } }),
      null,
      none,
      'INQUIRY_DISABLED',
    ],
    [
      'the same product and variant asked before',
      product(),
      'a',
      history({ blocked: new Set(['p1|a']) }),
      'ALREADY_REQUESTED',
    ],
    [
      'three requests to this vendor in a day',
      product(),
      null,
      history({ requestsToVendor: new Map([['v1', 3]]) }),
      'VENDOR_LIMIT',
    ],
  ] as const)('refuses %s', (_name, p, variantId, h, reason) => {
    expect(refusalOf(p, { productId: 'p1', variantId }, h)).toBe(reason);
  });

  it('another variant of an asked product is not a repeat, and two requests a day are fine', () => {
    const h = history({ blocked: new Set(['p1|a']), requestsToVendor: new Map([['v1', 2]]) });
    expect(refusalOf(product(), { productId: 'p1', variantId: null }, h)).toBeNull();
  });
});

describe('linesByVendor', () => {
  it('groups the lines per vendor in first-seen order and freezes names and stock codes', () => {
    const other = product({ id: 'p2', name: 'Meşe', sku: null, vendorId: 'v2', variants: [] });
    const products = new Map([
      ['p1', product()],
      ['p2', other],
    ]);
    expect(
      linesByVendor(
        [
          { productId: 'p1', variantId: 'a' },
          { productId: 'p2', variantId: null },
          { productId: 'p1', variantId: null },
        ],
        products,
      ),
    ).toEqual([
      {
        vendorId: 'v1',
        items: [
          {
            productId: 'p1',
            variantId: 'a',
            productName: 'Keten kumaş',
            variantName: 'Ekru',
            sku: 'KT-1-E',
            kind: 'OBJECT',
          },
          {
            productId: 'p1',
            variantId: null,
            productName: 'Keten kumaş',
            variantName: null,
            sku: 'KT-1',
            kind: 'OBJECT',
          },
        ],
      },
      {
        vendorId: 'v2',
        items: [
          {
            productId: 'p2',
            variantId: null,
            productName: 'Meşe',
            variantName: null,
            sku: null,
            kind: 'OBJECT',
          },
        ],
      },
    ]);
  });

  it('falls back to the product stock code when the variant has none', () => {
    const p = product({ variants: [{ id: 'c', name: 'Bej', sku: null, available: true }] });
    expect(
      linesByVendor([{ productId: 'p1', variantId: 'c' }], new Map([['p1', p]]))[0]!.items[0]!.sku,
    ).toBe('KT-1');
  });
});

describe('sameLines', () => {
  it('compares products and variants whatever the order', () => {
    const a = [
      { productId: 'p1', variantId: null },
      { productId: 'p2', variantId: 'a' },
    ];
    expect(sameLines(a, [...a].reverse())).toBe(true);
    expect(sameLines(a, [a[0]!])).toBe(false);
    expect(sameLines(a, [a[0]!, { productId: 'p2', variantId: 'b' }])).toBe(false);
    expect(sameLines(a, [a[0]!, { productId: null, variantId: 'a' }])).toBe(false);
  });
});

describe('sampleBody', () => {
  it('lists the items and says where the address is, never what it is', () => {
    expect(
      sampleBody([
        { productName: 'Keten kumaş', variantName: 'Ekru' },
        { productName: 'Meşe parke', variantName: null },
      ]),
    ).toBe(
      'Merhaba, aşağıdaki ürünlerden numune rica ediyorum:\n\n- Keten kumaş (Ekru)\n- Meşe parke\n\n' +
        'Teslimat adresi, Renoda satıcı panelinde bu talebin içinde görünür.',
    );
  });

  it('cuts a list over 4000 characters and says how many items are left out', () => {
    const items = Array.from({ length: 20 }, (_, i) => ({
      productName: `${i}-`.padEnd(300, 'x'),
      variantName: null,
    }));
    const body = sampleBody(items);
    expect(body.length).toBeLessThanOrEqual(4000);
    const shown = body.split('\n').filter((l) => l.startsWith('- ')).length;
    expect(shown).toBeGreaterThan(5);
    expect(body).toContain(`+${20 - shown} ürün daha bu talebin listesinde.`);
    expect(
      body.endsWith('Teslimat adresi, Renoda satıcı panelinde bu talebin içinde görünür.'),
    ).toBe(true);
  });
});

it('the three closing messages', () => {
  expect(SAMPLE_MESSAGES).toEqual({
    SENT: 'Numuneler gönderildi.',
    DECLINED: 'Bu numuneleri gönderemiyoruz.',
    CANCELLED: 'Numune talebini iptal ettim.',
  });
});
