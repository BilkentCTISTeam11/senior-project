import { useEffect, useState } from 'react';
import {
  Color,
  RepeatWrapping,
  SRGBColorSpace,
  NoColorSpace,
  TextureLoader,
  type Texture,
} from 'three';
import { type EditorProduct } from '../editor.api';
import { type SurfaceSpec } from '../surfaceProducts';

const MAX_CACHED_URLS = 32;
interface CachedTexture {
  promise: Promise<Texture>;
  texture?: Texture;
  users: number;
}
const cache = new Map<string, CachedTexture>();
const loader = new TextureLoader();

/** UVs are metres, so a one-metre tile repeats four times over a four-metre wall. */
export function productSurfaceRepeat(
  spec: Pick<SurfaceSpec, 'repeatWidth' | 'repeatHeight'>,
): [number, number] {
  return [1 / spec.repeatWidth, 1 / spec.repeatHeight];
}

function evictUnused() {
  for (const [url, entry] of cache) {
    if (cache.size <= MAX_CACHED_URLS) break;
    if (entry.users || !entry.texture) continue;
    entry.texture.dispose();
    cache.delete(url);
  }
}

function acquire(url: string) {
  let entry = cache.get(url);
  if (!entry) {
    const created: CachedTexture = { users: 0, promise: loader.loadAsync(url) };
    created.promise = created.promise
      .then((texture) => {
        created.texture = texture;
        evictUnused();
        return texture;
      })
      .catch((error: unknown) => {
        if (cache.get(url) === created) cache.delete(url);
        throw error;
      });
    entry = created;
    cache.set(url, entry);
  } else {
    // Refresh insertion order for least-recently-used eviction.
    cache.delete(url);
    cache.set(url, entry);
  }
  entry.users++;
  const held = entry;
  return {
    promise: entry.promise,
    release: () => {
      held.users--;
      evictUnused();
    },
  };
}

export function surfaceVariantAppearance(product: EditorProduct, variantId?: string) {
  const variant = product.variants.find((v) => v.id === variantId);
  const textureUrl =
    variant?.type === 'MATERIAL' && /^(https?:\/\/|\/(?!\/))/i.test(variant.value)
      ? variant.value
      : undefined;
  // Catalogue colours may be labels; only actual hex values are renderer colours.
  const tint =
    variant?.type === 'COLOUR' &&
    (/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(variant.value) ||
      Object.hasOwn(Color.NAMES, variant.value.toLowerCase()))
      ? variant.value
      : '#ffffff';
  return { colorUrl: textureUrl ?? product.surface?.colorMapUrl ?? undefined, tint };
}

export interface ProductSurfaceMaps {
  map: Texture;
  normalMap?: Texture;
  roughnessMap?: Texture;
}

/** Cache source textures by URL; each material owns clones so products sharing an image can use different repeat sizes. */
export function useProductSurfaceMaps(
  product?: EditorProduct,
  variantId?: string,
): ProductSurfaceMaps | null {
  const spec = product?.surface;
  const appearance = product ? surfaceVariantAppearance(product, variantId) : undefined;
  const color = spec?.priceUnit === 'M2' ? appearance?.colorUrl : undefined;
  const normal = color ? spec?.normalMapUrl : undefined;
  const roughness = color ? spec?.roughnessMapUrl : undefined;
  const width = spec?.repeatWidth ?? 1;
  const height = spec?.repeatHeight ?? 1;
  const key = JSON.stringify([color, normal, roughness, width, height]);
  const [loaded, setLoaded] = useState<{ key: string; maps: ProductSurfaceMaps } | null>(null);
  useEffect(() => {
    if (!color) return;
    const requests = [color, normal, roughness].map((url) => (url ? acquire(url) : undefined));
    let cancelled = false;
    let clones: Texture[] = [];
    void Promise.all(requests.map((request) => request?.promise))
      .then((textures) => {
        if (cancelled) return;
        const maps = textures.map((source, index) => {
          if (!source) return undefined;
          const texture = source.clone();
          texture.colorSpace = index === 0 ? SRGBColorSpace : NoColorSpace;
          texture.wrapS = texture.wrapT = RepeatWrapping;
          texture.anisotropy = 8;
          texture.repeat.set(...productSurfaceRepeat({ repeatWidth: width, repeatHeight: height }));
          texture.needsUpdate = true;
          return texture;
        });
        clones = maps.filter((texture): texture is Texture => Boolean(texture));
        setLoaded({ key, maps: { map: maps[0]!, normalMap: maps[1], roughnessMap: maps[2] } });
      })
      .catch(() => {
        /* Keep the library material visible on any load failure. */
      });
    return () => {
      cancelled = true;
      clones.forEach((texture) => texture.dispose());
      requests.forEach((request) => request?.release());
    };
  }, [color, normal, roughness, width, height, key]);
  return loaded?.key === key ? loaded.maps : null;
}
