import { describe, expect, it } from 'vitest';
import fixture from './__fixtures__/drape-rules-v4.json';
import {
  DRAPE_FLOOR_CLEARANCE,
  DRAPE_PENDING_LEAVES_BY_VERSION,
  DRAPE_RULES_BY_VERSION,
  DRAPE_UNDERSIZE_MAX,
  drapeDescribesBounds,
  drapeOf,
  drapedBeddingItemIds,
  drapeRuleFor,
  supportDimsOf,
  type DrapeMeta,
  type DrapeRule,
} from './drape';
import { beddingLayerOf } from './softHost';
import type { PlacedItem } from '@keyif/scene-schema';
import type { ProductDims } from './validation';
import { productDimsOf, type CurrentValidatedSource, type ProductDimsSource } from './productDims';

// §4.2b.1 measured table (outer w x l x h, down, side, foot); refW/refL derived from the support formulas (mattress sizes).
const BEDS = [
  { ref: 90, w: 1.331, d: 1.523, h: 0.227, down: 0.0967, side: 0.203, foot: 0.162, refW: 0.9, refL: 1.9 },
  { ref: 100, w: 1.412, d: 1.616, h: 0.222, down: 0.0929, side: 0.194, foot: 0.155, refW: 1.0, refL: 2.0 },
  { ref: 120, w: 1.62, d: 1.624, h: 0.224, down: 0.0948, side: 0.198, foot: 0.164, refW: 1.2, refL: 2.0 },
  { ref: 140, w: 1.829, d: 1.522, h: 0.224, down: 0.0945, side: 0.202, foot: 0.162, refW: 1.4, refL: 1.9 },
  { ref: 160, w: 2.029, d: 1.6275, h: 0.226, down: 0.0966, side: 0.202, foot: 0.167, refW: 1.6, refL: 2.0 },
  { ref: 180, w: 2.227, d: 1.625, h: 0.229, down: 0.0988, side: 0.201, foot: 0.164, refW: 1.8, refL: 2.0 },
];
const duvet = (b: (typeof BEDS)[number]) => ({
  bounds: { width: b.w, depth: b.d, height: b.h },
  drape: { version: 4, side: b.side, foot: b.foot, down: b.down, refW: b.refW, refL: b.refL } as DrapeMeta,
});
const duvetRule = DRAPE_RULES_BY_VERSION[4]!['yorgan-nevresim']!;
// carsaf is pending until E6 adds the leaf to the layer table: its row is read from the fixture (not accepted by the engine yet).
const { pending: _pending, ...sheetRule } = (fixture.rules['4'] as Record<string, DrapeRule & { pending?: boolean }>)['carsaf'];

describe('drape rules table (parity with the version-4 table shape)', () => {
  it('equals the accepted rows of the fixture and keeps yatak-ortusu pending', () => {
    const rows = fixture.rules['4'] as Record<string, Record<string, unknown>>;
    const accepted = Object.fromEntries(Object.entries(rows).filter(([, r]) => r.pending !== true));
    expect(DRAPE_RULES_BY_VERSION[4]).toEqual(accepted);
    expect(DRAPE_PENDING_LEAVES_BY_VERSION[4]).toEqual(Object.entries(rows).filter(([, r]) => r.pending === true).map(([k]) => k));
    expect(rows['yatak-ortusu']!.headOffsetM).toBe(0.55);
    expect(Object.keys(DRAPE_RULES_BY_VERSION)).toEqual(['4']);
  });

  it('accepts a rule only for a leaf the bedding layer table knows (guard for E6: add the leaf there before accepting its row)', () => {
    for (const leaf of Object.keys(DRAPE_RULES_BY_VERSION[4]!)) expect(beddingLayerOf(leaf), leaf).not.toBeNull();
    expect(DRAPE_PENDING_LEAVES_BY_VERSION[4]).toContain('carsaf');
  });

  it('exposes the contract constants', () => {
    expect(DRAPE_UNDERSIZE_MAX).toBe(0.12);
    expect(DRAPE_FLOOR_CLEARANCE).toBe(0.02);
  });

  it('looks a rule up by version and leaf, failing closed on unknown versions, pending and other leaves', () => {
    expect(drapeRuleFor(4, 'yorgan-nevresim')).toBe(duvetRule);
    expect(drapeRuleFor(4, 'carsaf')).toBeNull(); // pending until E6
    expect(drapeRuleFor(4, 'yatak-ortusu')).toBeNull();
    expect(drapeRuleFor(3, 'yorgan-nevresim')).toBeNull();
    expect(drapeRuleFor(99, 'yorgan-nevresim')).toBeNull();
    expect(drapeRuleFor(4, 'kanepe')).toBeNull();
    expect(drapeRuleFor(4, 'constructor')).toBeNull();
    expect(drapeRuleFor(4, undefined)).toBeNull();
  });
});

describe('drapeOf / supportDimsOf', () => {
  it('reads the drape of dims and derives the support size', () => {
    const b = duvet(BEDS[4]!);
    const dims = { width: b.bounds.width, depth: b.bounds.depth, drape: b.drape };
    expect(drapeOf(dims)).toBe(b.drape);
    const s = supportDimsOf(dims);
    expect(s.width).toBeCloseTo(1.625, 6);
    expect(s.depth).toBeCloseTo(1.4605, 6);
  });
  it('gives the dims themselves when there is no drape', () => {
    expect(drapeOf({})).toBeNull();
    expect(drapeOf(null)).toBeNull();
    expect(supportDimsOf({ width: 2, depth: 1 })).toEqual({ width: 2, depth: 1 });
  });
});

describe('drapeDescribesBounds: duvet (yorgan-nevresim)', () => {
  it.each(BEDS)('accepts the measured $ref bed', (b) => {
    const d = duvet(b);
    expect(drapeDescribesBounds(duvetRule, d.bounds, d.drape)).toBe(true);
  });
  it('rejects a width, depth or height that the metadata does not describe', () => {
    const d = duvet(BEDS[4]!);
    expect(drapeDescribesBounds(duvetRule, { ...d.bounds, width: d.bounds.width + 0.006 }, d.drape)).toBe(false);
    expect(drapeDescribesBounds(duvetRule, { ...d.bounds, depth: d.bounds.depth + 0.006 }, d.drape)).toBe(false);
    expect(drapeDescribesBounds(duvetRule, { ...d.bounds, height: d.drape.down + 0.04 }, d.drape)).toBe(false);
    expect(drapeDescribesBounds(duvetRule, { ...d.bounds, height: d.drape.down + 0.21 }, d.drape)).toBe(false);
    expect(drapeDescribesBounds(duvetRule, d.bounds, { ...d.drape, refL: d.drape.refL - 0.55 })).toBe(false); // no head offset applied
  });
  it('rejects non-finite or impossible numbers', () => {
    const d = duvet(BEDS[4]!);
    expect(drapeDescribesBounds(duvetRule, d.bounds, { ...d.drape, side: Number.NaN })).toBe(false);
    expect(drapeDescribesBounds(duvetRule, d.bounds, { ...d.drape, down: d.bounds.height })).toBe(false);
    expect(drapeDescribesBounds(duvetRule, { ...d.bounds, width: Infinity }, d.drape)).toBe(false);
  });
});

describe('drapeDescribesBounds: float noise at the range edge', () => {
  it('accepts height - down at exactly the rule max despite float error (rounded to 1e-6)', () => {
    const rule = { ...sheetRule };
    const sheet = { width: 1.614, depth: 2.014, height: 0.0165 + 0.00000000001 };
    const drape = { version: 4, side: 0, foot: 0, down: 0.0075, refW: 1.6, refL: 2.0 } as DrapeMeta; // 0.0165 - 0.0075 = 0.009
    expect(drapeDescribesBounds(rule, sheet, drape)).toBe(true);
  });
});

describe('drapeDescribesBounds: fitted sheet (carsaf)', () => {
  const sheet = { bounds: { width: 1.614, depth: 2.014, height: 0.0165 }, drape: { version: 4, side: 0, foot: 0, down: 0.0095, refW: 1.6, refL: 2.0 } as DrapeMeta };
  it('accepts side = foot = 0 and a 7 mm skin', () => {
    expect(drapeDescribesBounds(sheetRule, sheet.bounds, sheet.drape)).toBe(true);
  });
  it('rejects an overhang, a wrong size or a wrong thickness', () => {
    expect(drapeDescribesBounds(sheetRule, sheet.bounds, { ...sheet.drape, side: 0.01 })).toBe(false);
    expect(drapeDescribesBounds(sheetRule, sheet.bounds, { ...sheet.drape, foot: 0.01 })).toBe(false);
    expect(drapeDescribesBounds(sheetRule, { ...sheet.bounds, width: 1.62 }, sheet.drape)).toBe(false);
    expect(drapeDescribesBounds(sheetRule, { ...sheet.bounds, depth: 2.02 }, sheet.drape)).toBe(false);
    expect(drapeDescribesBounds(sheetRule, { ...sheet.bounds, height: sheet.drape.down + 0.0095 }, sheet.drape)).toBe(false);
  });
});

describe('productDimsOf: drape and fold', () => {
  const bed = duvet(BEDS[4]!);
  const fold = { boundsWidth: 1.2, boundsDepth: 0.9, boundsHeight: 0.2 };
  const validated = (extra: Partial<CurrentValidatedSource> = {}): CurrentValidatedSource => ({
    id: 'a1', version: 3, glbUrl: 'https://cdn/d.glb', boundsWidth: bed.bounds.width, boundsDepth: bed.bounds.depth, boundsHeight: bed.bounds.height,
    drape: bed.drape, fold, ...extra,
  });
  const src = (extra: Partial<ProductDimsSource> = {}, asset: Partial<CurrentValidatedSource> = {}): ProductDimsSource => {
    const cur = validated(asset);
    return { id: 'duvet', width: 2.0, depth: 2.2, height: 0.3, anchorType: 'SURFACE', categorySlug: 'yorgan-nevresim', asset: cur, currentValidatedAsset: cur, ...extra };
  };

  it('sets drape and fold with the flag on, from the validated asset', () => {
    const dims = productDimsOf(src({ drapeEnabled: true }));
    expect(dims.drape).toEqual(bed.drape);
    expect(dims.fold).toEqual({ width: 1.2, depth: 0.9, height: 0.2 });
    expect(dims.width).toBe(bed.bounds.width);
  });
  it('gives no fold bounds without a fold model, and none from anything but the validated asset', () => {
    expect(productDimsOf(src({ drapeEnabled: true }, { fold: null })).fold).toBeUndefined();
    expect(productDimsOf(src({ drapeEnabled: true }, { fold: { boundsWidth: 1.2, boundsDepth: 0, boundsHeight: 0.2 } })).fold).toBeUndefined();
    const noCurrent = src({ drapeEnabled: true, currentValidatedAsset: null });
    expect(productDimsOf(noCurrent).drape).toBeUndefined();
  });
  it('stays flat for flag unset or false, unknown version, vendor model, other leaves and a pending leaf', () => {
    const flat = productDimsOf(src());
    expect(flat).not.toHaveProperty('drape');
    expect(flat).not.toHaveProperty('fold');
    expect(productDimsOf(src({ drapeEnabled: false }))).toEqual(flat);
    expect(productDimsOf(src({ drapeEnabled: true }, { drape: { ...bed.drape, version: 99 } }))).toEqual(flat);
    expect(productDimsOf(src({ drapeEnabled: true }, { drape: { ...bed.drape, version: 3 } }))).toEqual(flat);
    expect(productDimsOf(src({ drapeEnabled: true }, { drape: null, fold: null }))).toEqual(flat); // vendor model: no metadata
    expect(productDimsOf(src({ drapeEnabled: true, categorySlug: 'kanepe' }))).toEqual({ ...flat, categorySlug: 'kanepe' });
    expect(productDimsOf(src({ drapeEnabled: true, categorySlug: 'yatak-ortusu' }))).toEqual({ ...flat, categorySlug: 'yatak-ortusu' });
    expect(productDimsOf(src({ drapeEnabled: true, categorySlug: undefined }))).toEqual({ ...flat, categorySlug: undefined });
  });
  it('stays flat when the metadata does not describe the bounds, the bounds are missing, or the displayed asset is not the validated one', () => {
    const flat = productDimsOf(src());
    expect(productDimsOf(src({ drapeEnabled: true }, { drape: { ...bed.drape, side: 0.3 } })).drape).toBeUndefined();
    expect(productDimsOf(src({ drapeEnabled: true }, { boundsDepth: null })).drape).toBeUndefined();
    expect(productDimsOf(src({ drapeEnabled: true }, { glbUrl: null })).drape).toBeUndefined();
    const older = src({ drapeEnabled: true, asset: { id: 'a0', glbUrl: 'x', boundsWidth: bed.bounds.width, boundsDepth: bed.bounds.depth, boundsHeight: bed.bounds.height } });
    expect(productDimsOf(older).drape).toBeUndefined();
    expect(flat).not.toHaveProperty('drape');
  });
  it('is byte-identical to the metadata-free source without drapeEnabled === true, over a broad fixture set', () => {
    const base = { width: 1, depth: 2, height: 3, anchorType: 'SURFACE' as const };
    const sources: ProductDimsSource[] = [
      { id: 'p', ...base },
      { id: 'w', ...base, anchorType: 'WALL', categorySlug: 'perde', curtain: { curtainType: 'BLACKOUT' as never } },
      { id: 'h', ...base, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], carriesItems: true, softHostGuests: ['kirlent'], softHostSeatFraction: 0.9, name: 'Yatak', categorySlug: 'yatak' },
      { id: 'c', ...base, categorySlug: 'tezgah', acceptsRecessed: true, resolvedRecessDepth: 0.05, recessEligible: true, currentValidatedAsset: { id: 'x', version: 1, recessShape: 'RECTANGLE' } },
      { id: 'o', ...base, opening: { openingType: 'DOOR', operation: 'SWING' } as never, available: false },
      src({ categorySlug: 'yorgan-nevresim' }),
      src({ categorySlug: 'carsaf' }),
      src({ categorySlug: 'yatak-ortusu' }),
      src({ categorySlug: 'kanepe' }),
    ];
    for (const s of sources) {
      const withMeta = productDimsOf(s);
      const stripped = productDimsOf({
        ...s,
        currentValidatedAsset: s.currentValidatedAsset ? { ...s.currentValidatedAsset, drape: undefined, fold: undefined } : s.currentValidatedAsset,
      });
      expect(JSON.stringify(withMeta)).toBe(JSON.stringify(stripped));
      expect(JSON.stringify(productDimsOf({ ...s, drapeEnabled: false }))).toBe(JSON.stringify(withMeta));
      expect(withMeta).not.toHaveProperty('drape');
      expect(withMeta).not.toHaveProperty('fold');
    }
  });
});

describe('drapedBeddingItemIds (66-E E1)', () => {
  const meta: DrapeMeta = { version: 4, side: 0.2, foot: 0.16, down: 0.09, refW: 1.6, refL: 2 };
  const dims = (categorySlug: string, drape: DrapeMeta | null) => ({ width: 2, depth: 1.6, height: 0.22, anchorType: 'SURFACE', categorySlug, drape }) as unknown as ProductDims;
  const catalogue = new Map<string, ProductDims>([
    ['duvet', dims('yorgan-nevresim', meta)],
    ['spread', dims('yatak-ortusu', meta)],
    ['flatDuvet', dims('yorgan-nevresim', null)],
    ['throw', dims('battaniye', meta)],
    ['pillow', dims('yastik', meta)],
  ]);
  const item = (id: string, productId: string, anchor: PlacedItem['anchor'] = 'SURFACE'): PlacedItem =>
    ({ id, productId, variantId: null, assetVersion: 1, position: { x: 0, y: 0, z: 0 }, rotationY: 0, anchor, origin: 'MANUAL' }) as PlacedItem;

  it('lists SURFACE items of layer-0 bedding leaves whose dims carry drape, and nothing else', () => {
    const items = [item('a', 'duvet'), item('b', 'spread'), item('c', 'flatDuvet'), item('d', 'throw'), item('e', 'pillow'), item('f', 'duvet', 'FLOOR'), item('g', 'missing')];
    expect([...drapedBeddingItemIds({ items }, catalogue)].sort()).toEqual(['a', 'b']);
  });

  it('returns [] while no dims carry a drape (flag off, vendor models, pinned older versions)', () => {
    const flat = new Map([...catalogue].map(([id, d]) => [id, { ...d, drape: null }] as const));
    expect([...drapedBeddingItemIds({ items: [item('a', 'duvet'), item('b', 'spread')] }, flat)]).toEqual([]);
    expect([...drapedBeddingItemIds({ items: [] }, catalogue)]).toEqual([]);
  });
});
