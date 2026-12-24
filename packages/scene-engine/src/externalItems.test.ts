import { describe, expect, it } from 'vitest';
import { emptyScene, externalProductId, RoomDocumentSchema, SceneDocumentSchema, type ExternalItemKind } from '@keyif/scene-schema';
import { summarizeCost, type PricedProduct } from './cost';
import { effectiveProduct, itemDims } from './itemDims';
import { externalItemIssues, stampExternalItems, withExternalDims, type ExternalProductFacts } from './externalItems';
import { homeItemBoxesOf } from './homeBoxes';
import { solveLayout } from './layout/solve';
import { groupCohesion } from './layout/cohesion';
import { validateScene, type ProductDims } from './validation';

const A = externalProductId('0a8f3f0e-6a0b-7c1d-8e2f-1234567890ab');
const B = externalProductId('0a8f3f0e-6a0b-7c1d-8e2f-1234567890ac');
const block = (over: object = {}) => ({ kind: 'GENERAL', width: 1, depth: 0.5, height: 0.8, ...over });
const item = (id: string, productId: string, over: object = {}) => ({
  id, productId, assetVersion: 1, anchor: 'FLOOR', position: { x: 2, y: 0, z: 2 }, rotationY: 0,
  ...(productId.startsWith('external:') ? { external: block() } : {}), ...over,
});
const sceneOf = (...items: object[]) => SceneDocumentSchema.parse({ ...emptyScene('r1'), items });
const room = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.8, floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]],
});
const facts = (over: Partial<ExternalProductFacts> = {}): ExternalProductFacts => ({ kind: 'GENERAL', anchor: 'FLOOR', width: 2, depth: 1, height: 0.9, ...over });
const chair: ProductDims = { productId: 'chair', width: 0.5, depth: 0.5, height: 0.9, anchorType: 'FLOOR', categorySlug: 'sandalye' };
const blocks = (scene: ReturnType<typeof sceneOf>, dims: ReadonlyMap<string, ProductDims>, options = {}) =>
  validateScene(room, scene, dims, { skipWalkway: true, ...options }).issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code);

describe('PRO-V1-8 sizes of an off-platform item', () => {
  it('falls back to the size block when the catalogue has no entry', () => {
    const [it1] = sceneOf(item('i1', A)).items;
    expect(itemDims(it1!, new Map<string, ProductDims>())).toMatchObject({ productId: A, width: 1, depth: 0.5, height: 0.8, anchorType: 'FLOOR' });
    expect(itemDims({ ...it1!, productId: 'gone', external: undefined }, new Map())).toBeUndefined();
    // The block never makes a catalogue product known.
    expect(itemDims({ ...it1!, productId: 'gone' }, new Map())).toBeUndefined();
  });

  it('the row wins over the block; effectiveProduct leaves the product alone', () => {
    const scene = sceneOf(item('i1', A));
    const dims = withExternalDims(new Map(), scene.items, new Map([[A, facts()]]));
    expect(itemDims(scene.items[0]!, dims)).toMatchObject({ width: 2, depth: 1, height: 0.9 });
    const product = { width: 2, depth: 1, height: 0.9, asset: null };
    expect(effectiveProduct(scene.items[0]!, product)).toBe(product);
  });

  it('withExternalDims returns the same map without such items, and never touches the given one', () => {
    const dims = new Map([['chair', chair]]);
    expect(withExternalDims(dims, sceneOf(item('c', 'chair')).items)).toBe(dims);
    const merged = withExternalDims(dims, sceneOf(item('i1', A), item('c', 'chair')).items);
    expect([...merged.keys()].sort()).toEqual(['chair', A].sort());
    expect(dims.size).toBe(1);
  });

  it.each<[ExternalItemKind, string | undefined]>([['GENERAL', undefined], ['RUG', 'hali'], ['TABLE', 'masa'], ['CHAIR', 'sandalye']])(
    'kind %s maps to the category %s', (kind, slug) => {
      const scene = sceneOf(item('i1', A, { external: block({ kind }) }));
      expect(withExternalDims<ProductDims>(new Map(), scene.items).get(A)?.categorySlug).toBe(slug);
    });

  it('a product without a row may hang where its stored items hang', () => {
    const scene = sceneOf(item('i1', A), item('i2', A, { anchor: 'CEILING', position: { x: 4, y: 2, z: 4 } }));
    expect(withExternalDims<ProductDims>(new Map(), scene.items).get(A)?.allowedAnchors).toEqual(['FLOOR', 'CEILING']);
    const rug = sceneOf(item('i1', A, { anchor: 'WALL', external: block({ kind: 'RUG' }) }));
    expect(withExternalDims<ProductDims>(new Map(), rug.items).get(A)?.allowedAnchors).toEqual(['FLOOR']);
  });

  it('the home view draws the box with the saved size', () => {
    const scene = sceneOf(item('i1', A));
    expect(homeItemBoxesOf(scene.items, new Map(), room).objects).toMatchObject([{ i: 'i1', w: 1, d: 0.5, h: 0.8 }]);
  });
});

describe('PRO-V1-8 validation', () => {
  it('knows the item with or without a row', () => {
    const scene = sceneOf(item('i1', A));
    expect(blocks(scene, new Map())).toEqual([]);
    expect(blocks(scene, withExternalDims(new Map(), scene.items, new Map([[A, facts()]])))).toEqual([]);
    expect(blocks(sceneOf(item('i1', 'gone')), new Map())).toEqual(['UNKNOWN_PRODUCT']);
  });

  it('a grown product blocks and is recovered by moving, removing or shrinking', () => {
    const scene = sceneOf(item('i1', A, { position: { x: 0.6, y: 0, z: 2 } }));
    const grown = new Map([[A, facts({ width: 3 })]]);
    expect(blocks(scene, withExternalDims(new Map(), scene.items, grown))).toContain('ROOM_BOUNDARY');
    const moved = sceneOf(item('i1', A, { position: { x: 3, y: 0, z: 2 } }));
    expect(blocks(moved, withExternalDims(new Map(), moved.items, grown))).toEqual([]);
    expect(blocks(scene, withExternalDims(new Map(), scene.items, new Map([[A, facts({ width: 1 })]])))).toEqual([]);
  });

  it('overlap follows the kind: a box collides, a rug does not, a chair tucks under a table', () => {
    const other = item('c', 'chair', { position: { x: 2, y: 0, z: 2.35 } });
    const run = (kind: ExternalItemKind, height = 0.75) => {
      const scene = sceneOf(item('i1', A, { external: block({ kind, height }) }), other);
      return validateScene(room, scene, new Map([['chair', chair]]), { skipWalkway: true }).issues.map((i) => i.code);
    };
    expect(run('GENERAL')).toContain('ITEM_OVERLAP');
    expect(run('RUG', 0.02)).not.toContain('ITEM_OVERLAP');
    expect(run('TABLE')).not.toContain('ITEM_OVERLAP');
  });

  it('nothing stands on an off-platform item', () => {
    const vase: ProductDims = { productId: 'vase', width: 0.1, depth: 0.1, height: 0.2, anchorType: 'SURFACE' };
    const scene = sceneOf(item('i1', A), item('v', 'vase', { anchor: 'SURFACE', parentItemId: 'i1', position: { x: 2, y: 0.8, z: 2 } }));
    expect(blocks(scene, new Map([['vase', vase]])).length).toBeGreaterThan(0);
  });

  it.each([
    ['an id without the block', { external: undefined }, 'block-missing'],
    ['the block on a catalogue product', { productId: 'chair' }, 'external+product'],
    ['a variant', { variantId: 'v1' }, 'external+variantId'],
    ['a surface parent', { parentItemId: 'c' }, 'external+parentItemId'],
    ['a run', { runId: 'r' }, 'external+runId'],
    ['a run offset', { runOffset: 1 }, 'external+runOffset'],
    ['a composition', { compositionId: 'k' }, 'external+compositionId'],
    ['a fold', { fold: true }, 'external+fold'],
    ['a stretched size', { params: { widthM: 1 } }, 'external+params'],
    ['a surface anchor', { anchor: 'SURFACE' }, 'anchor'],
    ['another asset version', { assetVersion: 2 }, 'assetVersion'],
    ['a rug on a wall', { anchor: 'WALL', external: block({ kind: 'RUG' }) }, 'anchor'],
    ['a malformed id', { productId: 'external:1' }, 'id'],
  ])('%s is a BLOCK', (_, over, clash) => {
    const raw = { ...item('i1', A), variantId: null, origin: 'MANUAL', ...over } as never;
    const issues = externalItemIssues({ items: [raw] });
    expect(issues).toMatchObject([{ code: 'EXTERNAL_ITEM_INVALID', severity: 'BLOCK', itemIds: ['i1'] }]);
    expect(issues[0]!.details!.clashes).toContain(clash);
    expect(validateScene(room, { ...emptyScene('r1'), items: [raw] }, new Map([['chair', chair]]), { skipWalkway: true }).issues.map((i) => i.code)).toContain('EXTERNAL_ITEM_INVALID');
  });

  it('a valid item and an ordinary scene have no such issue', () => {
    expect(externalItemIssues(sceneOf(item('i1', A), item('c', 'chair')))).toEqual([]);
  });
});

describe('PRO-V1-8 re-stamping the size block', () => {
  it('takes the size from the row and ignores what the client sent', () => {
    const next = stampExternalItems(sceneOf(item('i1', A, { external: block({ width: 9 }) })), sceneOf(), new Map([[A, facts({ kind: 'TABLE' })]]));
    expect(next.items[0]!.external).toEqual({ kind: 'TABLE', width: 2, depth: 1, height: 0.9 });
  });

  it('without a row keeps the stored block, also for a copy of the item', () => {
    const stored = sceneOf(item('i1', A, { external: block({ width: 1.5 }) }));
    const next = stampExternalItems(sceneOf(item('i1', A, { external: block({ width: 9 }) }), item('i2', A)), stored, new Map());
    expect(next.items.map((i) => i.external?.width)).toEqual([1.5, 1.5]);
  });

  it('returns the very same scene when nothing changes', () => {
    const plain = sceneOf(item('c', 'chair'));
    expect(stampExternalItems(plain, plain, new Map())).toBe(plain);
    const same = sceneOf(item('i1', A));
    expect(stampExternalItems(same, same, new Map())).toBe(same);
  });
});

describe('PRO-V1-8 cost', () => {
  const sofa: PricedProduct = { productId: 'sofa', name: 'Kanepe', price: 1000, currency: 'TRY', vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [] };
  const priced = new Map([['sofa', sofa]]);
  const plain = sceneOf(item('s', 'sofa'));
  const mixed = sceneOf(item('s', 'sofa'), item('i1', A), item('i2', A), item('i3', B));

  it('is a group of its own; every other figure stays as without it', () => {
    const { external, ...rest } = summarizeCost(mixed, priced, undefined, undefined, undefined, { external: new Map([[A, { name: 'Lamba', price: 250.5 }], [B, { name: 'Tablo', price: null }]]) });
    expect(rest).toEqual(summarizeCost(plain, priced));
    expect(external).toEqual({
      lines: [
        { productId: A, name: 'Lamba', quantity: 2, unitPrice: 250.5, total: 501 },
        { productId: B, name: 'Tablo', quantity: 1, unitPrice: null, total: null },
      ],
      subtotal: 501,
      unpricedCount: 1,
    });
  });

  it('a product without a row has no name and no price; without a map there is no group at all', () => {
    expect(summarizeCost(mixed, priced, undefined, undefined, undefined, { external: new Map() }).external).toMatchObject({
      lines: [{ name: null, unitPrice: null, quantity: 2 }, { name: null, unitPrice: null, quantity: 1 }], subtotal: 0, unpricedCount: 3,
    });
    const none = summarizeCost(mixed, priced);
    expect('external' in none).toBe(false);
    expect(none.unpriced).toEqual([]);
  });

  it('a scene without such items has no key, whatever is passed', () => {
    expect('external' in summarizeCost(plain, priced, undefined, undefined, undefined, { external: new Map([[A, { name: 'Lamba', price: 1 }]]) })).toBe(false);
  });
});

describe('PRO-V1-8 layout solver', () => {
  it('keeps clear of the box and does not break on it', () => {
    const small = RoomDocumentSchema.parse({ ...room, floorPolygon: [[0, 0], [3, 0], [3, 3], [0, 3]] });
    // The box fills the room but for a strip: the chair fits only beside it.
    const scene = sceneOf(item('i1', A, { external: block({ width: 3, depth: 2, height: 1 }), position: { x: 1.5, y: 0, z: 1 } }));
    const products = withExternalDims<ProductDims>(new Map([['chair', chair]]), scene.items);
    const result = solveLayout({
      room: small, scene, products, fixtures: new Map(),
      requests: [{ itemId: 'c', productId: 'chair', variantId: null, assetVersion: 1, anchor: 'FLOOR' }], relations: { items: [{ item: 'c' }] },
    });
    expect(result.placed).toHaveLength(1);
    for (const p of result.placed) expect(p.position.z - 0.25).toBeGreaterThanOrEqual(2 - 1e-6);
    expect(result.scene.items.find((i) => i.id === 'i1')).toEqual(scene.items[0]);
    expect(() => groupCohesion({ room: small, products }, result.scene, [])).not.toThrow();
  });

  it('a moved box keeps its size block (a request names none)', () => {
    const scene = sceneOf(item('i1', A, { position: { x: 3, y: 0, z: 2.5 } }));
    const result = solveLayout({
      room, scene, products: withExternalDims<ProductDims>(new Map(), scene.items), fixtures: new Map(), allowMoveManual: true,
      requests: [{ itemId: 'i1', productId: A, variantId: null, assetVersion: 1, anchor: 'FLOOR' }], relations: { items: [{ item: 'i1', against: { wallIndex: 0 } }] },
    });
    expect(result.placed).toHaveLength(1);
    expect(result.placed[0]!.position.z).toBeLessThan(1);
    expect(result.placed[0]!.external).toEqual(scene.items[0]!.external);
  });
});
