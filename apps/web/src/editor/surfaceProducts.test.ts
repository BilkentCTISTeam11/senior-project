import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { fetchProductsBatch } from './editor.api';
import { useEditorStore } from './editor.store';
import {
  ceilingColorOf,
  editorProductIds,
  productSurfaceRef,
  resolveSurface,
  surfaceRef,
  wallBodyColorOf,
} from './surfaceProducts';
import { DEFAULT_CEILING_KEY, materialByKey } from './materials';
import { oak, paint, surfaceRoom, surfaceScene } from './surfaceProducts.fixtures';

vi.mock('../api/client', () => ({ api: vi.fn() }));
vi.mock('../lib/device', () => ({ deviceTier: () => 'desktop' }));

beforeEach(() => {
  useEditorStore
    .getState()
    .load({
      designId: 'design',
      roomId: 'room',
      name: 'Design',
      version: 1,
      room: surfaceRoom,
      scene: surfaceScene(),
      products: [oak, paint],
    });
});

describe('surface store picks', () => {
  it('keeps the fallback key and records one undo entry per product and library pick', () => {
    const s = useEditorStore.getState();
    const ref = productSurfaceRef(s.scene!.floor, oak.id, oak.variants[0]!.id);
    s.setFloor(ref);
    expect(useEditorStore.getState().past).toHaveLength(1);
    expect(useEditorStore.getState().scene!.floor).toEqual({
      key: 'floor/oak-light',
      productId: oak.id,
      variantId: oak.variants[0]!.id,
    });
    s.setFloor('floor/oak-dark');
    expect(useEditorStore.getState().past).toHaveLength(2);
    expect(useEditorStore.getState().scene!.floor).toEqual({ key: 'floor/oak-dark' });
    s.undo();
    expect(useEditorStore.getState().scene!.floor).toEqual(ref);
    s.undo();
    expect(useEditorStore.getState().scene!.floor).toEqual({ key: 'floor/oak-light' });
    s.redo();
    expect(useEditorStore.getState().scene!.floor).toEqual(ref);
  });
  it('a per-wall pick changes only that wall and all-wall picks clear overrides in one step', () => {
    const s = useEditorStore.getState();
    s.setWall('wall/paint-sage', 1);
    const before = useEditorStore.getState().scene!;
    const ref = productSurfaceRef(before.defaultWall, paint.id);
    s.setWall(ref, 0);
    const scene = useEditorStore.getState().scene!;
    expect(scene.walls.find((w) => w.wallIndex === 1)).toEqual(before.walls[0]);
    expect(scene.defaultWall).toEqual(before.defaultWall);
    expect(useEditorStore.getState().past).toHaveLength(2);
    expect(surfaceRef(scene, 'WALL', 0)).toEqual(ref);
    expect(surfaceRef(scene, 'WALL', 2)).toEqual(before.defaultWall);
    s.setWall(ref);
    expect(useEditorStore.getState().past).toHaveLength(3);
    expect(useEditorStore.getState().scene!.walls).toEqual([]);
    s.undo();
    expect(useEditorStore.getState().scene!.walls).toEqual(scene.walls);
  });
  it('ceiling picks keep the resolved fallback and library picks remove the product', () => {
    const s = useEditorStore.getState();
    const fallback = surfaceRef(s.scene!, 'CEILING');
    s.setCeiling(productSurfaceRef(fallback, paint.id));
    expect(useEditorStore.getState().scene!.ceiling).toEqual({ ...fallback, productId: paint.id });
    s.setCeiling(fallback.key);
    expect(useEditorStore.getState().past).toHaveLength(2);
    expect(useEditorStore.getState().scene!.ceiling).toEqual(fallback);
  });
});

describe('surface resolution and batch loading', () => {
  it('loads item, floor, wall override/default and ceiling products together without duplicates', () => {
    const scene = surfaceScene();
    scene.items = [
      {
        id: 'item',
        productId: oak.id,
        variantId: null,
        assetVersion: 1,
        position: { x: 0, y: 0, z: 0 },
        rotationY: 0,
        anchor: 'FLOOR',
        origin: 'MANUAL',
      },
    ];
    scene.floor = productSurfaceRef(scene.floor, oak.id);
    scene.defaultWall = productSurfaceRef(scene.defaultWall, paint.id);
    scene.ceiling = { key: 'ceiling/white', productId: paint.id };
    scene.walls = [{ wallIndex: 99, material: { key: 'wall/paint-white', productId: 'ignored' } }];
    expect(editorProductIds(scene, surfaceRoom)).toEqual([oak.id, paint.id]);
  });
  it('resolves the saved floor product from the same batch response after loading the design', async () => {
    const scene = surfaceScene();
    scene.floor = productSurfaceRef(scene.floor, oak.id);
    vi.mocked(api).mockResolvedValueOnce([oak]);
    const products = await fetchProductsBatch(editorProductIds(scene, surfaceRoom));
    expect(api).toHaveBeenCalledWith(`/products/batch?ids=${oak.id}`, { anonymous: true });
    useEditorStore
      .getState()
      .load({
        designId: 'saved',
        roomId: 'room',
        name: 'Saved',
        version: 2,
        room: surfaceRoom,
        scene,
        products,
      });
    const loaded = useEditorStore.getState();
    expect(resolveSurface(loaded.scene!.floor, loaded.products, 'FLOOR').product).toEqual(oak);
    expect(loaded.scene!.floor.productId).toBe(oak.id);
  });
  it('splits large reference sets into requests within the 100-ID API limit', async () => {
    vi.mocked(api).mockClear().mockResolvedValue([]);
    const ids = Array.from({ length: 101 }, (_, i) => `product-${i}`);
    await fetchProductsBatch([...ids, ids[0]!]);
    expect(api).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api).mock.calls[1]?.[0]).toBe('/products/batch?ids=product-100');
  });
  it('resolves variants and falls back for missing, unavailable or wrong-target products', () => {
    const ref = productSurfaceRef({ key: 'floor/oak-dark' }, oak.id, oak.variants[0]!.id);
    expect(resolveSurface(ref, { [oak.id]: oak }, 'FLOOR')).toMatchObject({
      key: ref.key,
      product: oak,
      variant: oak.variants[0],
      unavailable: false,
    });
    for (const products of [
      {},
      { [oak.id]: { ...oak, available: false } },
      { [oak.id]: { ...oak, surface: { ...oak.surface!, targets: ['WALL'] as ['WALL'] } } },
    ]) {
      expect(resolveSurface(ref, products, 'FLOOR')).toMatchObject({
        key: ref.key,
        product: undefined,
        unavailable: true,
      });
    }
    expect(resolveSurface({ key: 'floor/oak-dark' }, {}, 'FLOOR').unavailable).toBe(false);
  });
});

describe('wall body colour (51-A slab edge)', () => {
  const sage = { ...paint, surface: { ...paint.surface!, paintHex: '#8a9a7b' } };
  const products = { [paint.id]: sage, [oak.id]: oak };

  it('is the library colour of the wall key without a product', () => {
    const scene = { ...surfaceScene(), defaultWall: { key: 'wall/paint-sage' } };
    expect(wallBodyColorOf(scene, products, 1)).toBe(materialByKey('wall/paint-sage').color);
  });

  it("follows a vendor paint on that wall, and only that wall", () => {
    const scene = {
      ...surfaceScene(),
      walls: [{ wallIndex: 2, material: productSurfaceRef({ key: 'wall/paint-white' }, paint.id) }],
    };
    expect(wallBodyColorOf(scene, products, 2)).toBe('#8a9a7b');
    expect(wallBodyColorOf(scene, products, 0)).toBe(materialByKey(scene.defaultWall.key).color);
  });

  it('keeps the fallback library colour for a textured or unusable product', () => {
    const scene = { ...surfaceScene(), defaultWall: productSurfaceRef({ key: 'wall/paint-white' }, oak.id) };
    expect(wallBodyColorOf(scene, products, 0)).toBe(materialByKey('wall/paint-white').color);
  });
});

describe('ceiling colour (57-C slab rim)', () => {
  const sage = { ...paint, surface: { ...paint.surface!, paintHex: '#8a9a7b' } };
  const products = { [paint.id]: sage, [oak.id]: oak };

  it('is the default ceiling colour without a ceiling ref, as the plane draws it', () => {
    expect(ceilingColorOf(surfaceScene(), products)).toBe(materialByKey(DEFAULT_CEILING_KEY).color);
  });

  it('follows a vendor ceiling paint', () => {
    const scene = { ...surfaceScene(), ceiling: productSurfaceRef({ key: DEFAULT_CEILING_KEY }, paint.id) };
    expect(ceilingColorOf(scene, products)).toBe('#8a9a7b');
  });

  it('keeps the library colour for a textured or unavailable product', () => {
    const scene = { ...surfaceScene(), ceiling: productSurfaceRef({ key: DEFAULT_CEILING_KEY }, oak.id) };
    expect(ceilingColorOf(scene, products)).toBe(materialByKey(DEFAULT_CEILING_KEY).color);
    const gone = { ...surfaceScene(), ceiling: productSurfaceRef({ key: DEFAULT_CEILING_KEY }, paint.id) };
    expect(ceilingColorOf(gone, { [paint.id]: { ...sage, available: false } })).toBe(
      materialByKey(DEFAULT_CEILING_KEY).color,
    );
  });
});
