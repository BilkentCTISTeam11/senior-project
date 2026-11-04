import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoColorSpace, RepeatWrapping, Texture } from 'three';
import { type EditorProduct } from '../editor.api';
import {
  isPaintProduct,
  loadPaintRelief,
  PAINT_NORMAL_SCALE,
  PAINT_NORMAL_URL,
  PAINT_ROUGHNESS_URL,
  paintReliefRepeat,
  paintReliefTiles,
  resetPaintReliefForTests,
} from './paintRelief';

afterEach(() => resetPaintReliefForTests());

const product = (surface: EditorProduct['surface']) => ({ surface }) as EditorProduct;

describe('paint relief (CV2-16b1a)', () => {
  it('uses a subtle normal scale and the committed maps', () => {
    expect(PAINT_NORMAL_SCALE).toBe(0.15);
    expect(PAINT_NORMAL_URL).toBe('/textures/paint/plaster-normal.png');
    expect(PAINT_ROUGHNESS_URL).toBe('/textures/paint/plaster-roughness.png');
  });

  it('tiles 1 m × 0.5 m per texture over metre UVs', () => {
    expect(paintReliefRepeat()).toEqual([1, 2]);
    expect(paintReliefTiles(4, 2.5)).toEqual([4, 5]);
    expect(paintReliefTiles(3.2, 0.5)).toEqual([3.2, 1]);
  });

  it('applies to LITRE products only', () => {
    expect(isPaintProduct(product({ priceUnit: 'LITRE' } as EditorProduct['surface']))).toBe(true);
    expect(isPaintProduct(product({ priceUnit: 'M2' } as EditorProduct['surface']))).toBe(false);
    expect(isPaintProduct(product(null))).toBe(false);
    expect(isPaintProduct(undefined)).toBe(false);
  });

  it('loads both maps once, as repeated non-colour data', async () => {
    const loader = { loadAsync: vi.fn(async (_url: string) => new Texture()) };
    const [a, b] = await Promise.all([loadPaintRelief(loader), loadPaintRelief(loader)]);
    expect(a).toBe(b);
    expect(loader.loadAsync.mock.calls.map((c) => c[0])).toEqual([
      PAINT_NORMAL_URL,
      PAINT_ROUGHNESS_URL,
    ]);
    for (const texture of [a.normalMap, a.roughnessMap]) {
      expect(texture.wrapS).toBe(RepeatWrapping);
      expect(texture.wrapT).toBe(RepeatWrapping);
      expect(texture.colorSpace).toBe(NoColorSpace);
      expect([texture.repeat.x, texture.repeat.y]).toEqual([1, 2]);
    }
  });

  it('forgets a failed load so a later mount retries', async () => {
    const failing = {
      loadAsync: vi.fn(async (_url: string): Promise<Texture> => Promise.reject(new Error('404'))),
    };
    await expect(loadPaintRelief(failing)).rejects.toThrow('404');
    const ok = { loadAsync: vi.fn(async (_url: string) => new Texture()) };
    await expect(loadPaintRelief(ok)).resolves.toHaveProperty('normalMap');
    expect(ok.loadAsync).toHaveBeenCalledTimes(2);
  });
});
