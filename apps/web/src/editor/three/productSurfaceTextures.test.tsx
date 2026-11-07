// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Color, NoColorSpace, RepeatWrapping, SRGBColorSpace, Texture, TextureLoader } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type EditorProduct } from '../editor.api';
import { oak, paint } from '../surfaceProducts.fixtures';
import {
  __resetSurfaceTextureCacheForTests,
  __surfaceTextureCacheForTests,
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
/** jsdom has no matchMedia; `deviceTier()` reads it on every eviction. */
function setTier(tier: 'touch' | 'desktop') {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn(() => ({ matches: tier === 'touch' })),
  });
}
/** A second, independent surface (e.g. the floor) that keeps its textures in use. */
async function mountHeld(product: EditorProduct) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const heldRoot = createRoot(host);
  await act(async () => {
    heldRoot.render(<Probe product={product} />);
  });
  return () => {
    act(() => heldRoot.unmount());
    host.remove();
  };
}
/** Every load resolves to one texture per URL so tests can watch its disposal. */
function mockLoads() {
  const textures = new Map<string, Texture>();
  const load = vi.spyOn(TextureLoader.prototype, 'loadAsync').mockImplementation(async (url) => {
    const texture = new Texture<HTMLImageElement>();
    textures.set(url, texture);
    return texture;
  });
  return { load, textures };
}
const loadedUrls = (load: ReturnType<typeof mockLoads>['load']) =>
  load.mock.calls.map(([url]) => url);
afterEach(() => {
  unmount();
  __resetSurfaceTextureCacheForTests();
  delete (window as { matchMedia?: unknown }).matchMedia;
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

describe('product surface texture cache tiers (CV2-16b1b)', () => {
  const textured = (i: number): EditorProduct => ({
    ...oak,
    id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`,
    surface: {
      ...oak.surface!,
      colorMapUrl: `/maps/c-${i}.jpg`,
      normalMapUrl: `/maps/n-${i}.png`,
      roughnessMapUrl: `/maps/r-${i}.png`,
    },
  });
  const colourOnly = (i: number): EditorProduct => ({
    ...oak,
    surface: { ...oak.surface!, colorMapUrl: `/maps/only-${i}.jpg` },
  });

  it('caps the touch tier at 12 URLs and evicts unused entries only', async () => {
    setTier('touch');
    const { textures } = mockLoads();
    const unmountHeld = await mountHeld(textured(99));
    for (let i = 0; i < 10; i++) {
      await render(textured(i));
      expect(__surfaceTextureCacheForTests().size).toBeLessThanOrEqual(12);
      unmount();
    }
    await render(textured(9));
    expect(__surfaceTextureCacheForTests().size).toBe(12);
    unmount();
    const { size, urls } = __surfaceTextureCacheForTests();
    // The cap filled to 12; the released colour map of the last surface then left at once.
    expect(size).toBe(11);
    expect(urls).toEqual(
      expect.arrayContaining(['/maps/c-99.jpg', '/maps/n-99.png', '/maps/r-99.png']),
    );
    // Released colour maps left at once; the newest unused normal/roughness maps fill the rest.
    expect(urls.filter((url) => url.startsWith('/maps/c-'))).toEqual(['/maps/c-99.jpg']);
    expect(urls).toEqual(expect.arrayContaining(['/maps/n-9.png', '/maps/r-9.png']));
    expect(urls).not.toContain('/maps/n-0.png');
    expect(textures.get('/maps/c-99.jpg')!.version).toBe(0);
    unmountHeld();
  });

  it('caps the desktop tier at 32 URLs, keeping the textures in use', async () => {
    setTier('desktop');
    mockLoads();
    const unmountHeld = await mountHeld(colourOnly(99));
    for (let i = 0; i < 40; i++) {
      await render(colourOnly(i));
      unmount();
    }
    const { size, urls } = __surfaceTextureCacheForTests();
    expect(size).toBe(32);
    expect(urls).toContain('/maps/only-99.jpg');
    expect(urls).toContain('/maps/only-39.jpg');
    expect(urls).not.toContain('/maps/only-0.jpg');
    unmountHeld();
  });

  const chipped: EditorProduct = {
    ...oak,
    variants: [{ ...oak.variants[1]!, value: '/maps/variant.jpg' }],
    surface: {
      ...oak.surface!,
      colorMapUrl: '/maps/base.jpg',
      normalMapUrl: '/maps/shared-normal.png',
      roughnessMapUrl: '/maps/shared-roughness.png',
    },
  };

  it('touch: a chip change disposes the previous colour map and keeps the shared maps', async () => {
    setTier('touch');
    const { load, textures } = mockLoads();
    await render(chipped);
    const base = textures.get('/maps/base.jpg')!;
    const dispose = vi.spyOn(base, 'dispose');
    await render(chipped, chipped.variants[0]!.id);
    expect(result!.map).toBeDefined();
    expect(dispose).toHaveBeenCalledOnce();
    expect(__surfaceTextureCacheForTests().urls.sort()).toEqual([
      '/maps/shared-normal.png',
      '/maps/shared-roughness.png',
      '/maps/variant.jpg',
    ]);
    expect(loadedUrls(load)).toEqual([
      '/maps/base.jpg',
      '/maps/shared-normal.png',
      '/maps/shared-roughness.png',
      '/maps/variant.jpg',
    ]);
    // Flipping back re-downloads the base colour on touch (accepted), never the shared maps.
    await render(chipped);
    expect(loadedUrls(load).filter((url) => url.includes('shared'))).toHaveLength(2);
    expect(loadedUrls(load).filter((url) => url === '/maps/base.jpg')).toHaveLength(2);
  });

  it('touch: a colour map released while still loading is disposed when it arrives', async () => {
    setTier('touch');
    let resolve!: (texture: Texture<HTMLImageElement>) => void;
    vi.spyOn(TextureLoader.prototype, 'loadAsync')
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      )
      .mockImplementation(async () => new Texture<HTMLImageElement>());
    await render(chipped);
    await render(chipped, chipped.variants[0]!.id);
    expect(__surfaceTextureCacheForTests().urls).not.toContain('/maps/base.jpg');
    const late = new Texture<HTMLImageElement>();
    const dispose = vi.spyOn(late, 'dispose');
    await act(async () => {
      resolve(late);
    });
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('desktop: a chip change keeps the previous colour map cached', async () => {
    setTier('desktop');
    const { load, textures } = mockLoads();
    await render(chipped);
    const dispose = vi.spyOn(textures.get('/maps/base.jpg')!, 'dispose');
    await render(chipped, chipped.variants[0]!.id);
    await render(chipped);
    expect(dispose).not.toHaveBeenCalled();
    expect(__surfaceTextureCacheForTests().urls).toContain('/maps/base.jpg');
    expect(load).toHaveBeenCalledTimes(4);
  });
});
