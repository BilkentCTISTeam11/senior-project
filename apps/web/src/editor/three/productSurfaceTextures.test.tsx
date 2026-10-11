// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Color, NoColorSpace, RepeatWrapping, SRGBColorSpace, Texture, TextureLoader } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type EditorProduct } from '../editor.api';
import { oak, paint } from '../surfaceProducts.fixtures';
import {
  productSurfaceRepeat,
  surfaceVariantAppearance,
  useProductSurfaceMaps,
  type ProductSurfaceMaps,
} from './productSurfaceTextures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement | undefined;
let result: ProductSurfaceMaps | null;
function Probe({ product, variantId }: { product: EditorProduct; variantId?: string }) {
  const maps = useProductSurfaceMaps(product, variantId);
  useEffect(() => {
    result = maps;
  }, [maps]);
  return null;
}
async function render(product: EditorProduct, variantId?: string) {
  if (!root) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  }
  await act(async () => {
    root!.render(<Probe product={product} variantId={variantId} />);
  });
}
function unmount() {
  act(() => root?.unmount());
  root = undefined;
  container?.remove();
}
afterEach(() => {
  unmount();
  vi.restoreAllMocks();
});

describe('product surface textures', () => {
  it('converts metre repeats to independent U/V scales', () => {
    expect(productSurfaceRepeat({ repeatWidth: 1, repeatHeight: 0.5 })).toEqual([1, 2]);
    expect(productSurfaceRepeat({ repeatWidth: 0.25, repeatHeight: 2 })).toEqual([4, 0.5]);
    expect(4 * productSurfaceRepeat({ repeatWidth: 1, repeatHeight: 1 })[0]).toBe(4);
  });
  it('uses colour tints, material URLs and ignores unsupported variants', () => {
    expect(surfaceVariantAppearance(oak, oak.variants[0]!.id)).toEqual({
      colorUrl: oak.surface!.colorMapUrl,
      tint: '#aa8877',
    });
    expect(surfaceVariantAppearance(oak, oak.variants[1]!.id).colorUrl).toBe(
      'https://example.test/alternate.jpg',
    );
    expect(surfaceVariantAppearance(oak, 'missing').tint).toBe('#ffffff');
    expect(
      surfaceVariantAppearance(
        { ...oak, variants: [{ ...oak.variants[0]!, value: 'red' }] },
        oak.variants[0]!.id,
      ).tint,
    ).toBe('red');
    expect(Color.NAMES.red).toBeDefined();
    expect(
      surfaceVariantAppearance(
        { ...oak, variants: [{ ...oak.variants[0]!, value: 'Natural oak' }] },
        oak.variants[0]!.id,
      ).tint,
    ).toBe('#ffffff');
  });
  it('caches by URL, clones repeat settings and uses sRGB only for the colour map', async () => {
    const source = new Texture<HTMLImageElement>();
    const load = vi.spyOn(TextureLoader.prototype, 'loadAsync').mockResolvedValue(source);
    const product = {
      ...oak,
      surface: {
        ...oak.surface!,
        colorMapUrl: '/maps/shared.jpg',
        normalMapUrl: '/maps/normal.png',
        roughnessMapUrl: '/maps/roughness.png',
      },
    };
    await render(product);
    expect(result!.map).not.toBe(source);
    expect(result!.map.colorSpace).toBe(SRGBColorSpace);
    expect(result!.normalMap!.colorSpace).toBe(NoColorSpace);
    expect(result!.roughnessMap!.colorSpace).toBe(NoColorSpace);
    expect(result!.map.wrapS).toBe(RepeatWrapping);
    expect(result!.map.wrapT).toBe(RepeatWrapping);
    expect(result!.map.anisotropy).toBe(8);
    expect(result!.map.repeat.toArray()).toEqual([1, 2]);
    const clone = result!.map;
    const dispose = vi.spyOn(clone, 'dispose');
    await render({ ...product, surface: { ...product.surface, repeatWidth: 0.5 } });
    expect(load).toHaveBeenCalledTimes(3);
    expect(result!.map.repeat.toArray()).toEqual([2, 2]);
    expect(source.repeat.toArray()).toEqual([1, 1]);
    expect(dispose).toHaveBeenCalledOnce();
  });
  it('keeps maps absent while loading, on failure and for paint', async () => {
    let resolve!: (texture: Texture<HTMLImageElement>) => void;
    vi.spyOn(TextureLoader.prototype, 'loadAsync')
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      )
      .mockRejectedValue(new Error('404'));
    const pending = { ...oak, surface: { ...oak.surface!, colorMapUrl: '/maps/pending.jpg' } };
    await render(pending);
    expect(result).toBeNull();
    await act(async () => {
      resolve(new Texture<HTMLImageElement>());
    });
    expect(result!.map).toBeDefined();
    await render({ ...oak, surface: { ...oak.surface!, colorMapUrl: '/maps/missing.jpg' } });
    expect(result).toBeNull();
    await render(paint);
    expect(result).toBeNull();
  });
  it('disposes unused source textures on cache eviction', async () => {
    const first = new Texture<HTMLImageElement>();
    const dispose = vi.spyOn(first, 'dispose');
    vi.spyOn(TextureLoader.prototype, 'loadAsync')
      .mockResolvedValueOnce(first)
      .mockImplementation(async () => new Texture<HTMLImageElement>());
    for (let i = 0; i < 33; i++) {
      await render({
        ...oak,
        surface: { ...oak.surface!, colorMapUrl: `/maps/eviction-${i}.jpg` },
      });
      unmount();
    }
    expect(dispose).toHaveBeenCalledOnce();
  });
});
