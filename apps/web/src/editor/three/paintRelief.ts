import { useEffect, useState } from 'react';
import { NoColorSpace, RepeatWrapping, type Texture, TextureLoader } from 'three';
import { type EditorProduct } from '../editor.api';

/**
 * CV2-16b1a §8: every LITRE (paint) product gets the shared ambientCG plaster relief (PaintedPlaster017, CC0, see
 * `public/textures/paint/LICENSE.txt`) as a normal and a roughness map; its colour stays `paintHex`. M2 finishes are
 * untouched (they bring their own maps).
 */
export const PAINT_NORMAL_URL = '/textures/paint/plaster-normal.png';
export const PAINT_ROUGHNESS_URL = '/textures/paint/plaster-roughness.png';
/** A subtle relief: paint must read as a flat wall with texture, not as plaster render. */
export const PAINT_NORMAL_SCALE = 0.15;
/** One texture tile (1024 × 512 px) covers 1 m × 0.5 m of wall. */
export const PAINT_TILE_METRES = { width: 1, height: 0.5 } as const;

export const isPaintProduct = (product: EditorProduct | undefined): boolean =>
  product?.surface?.priceUnit === 'LITRE';

/**
 * Texture repeats per UV unit. Surface UVs are in metres (`extrude.ts`), so a constant repeat gives every surface
 * `widthMetres / 1` tiles across and `heightMetres / 0.5` tiles up, whatever its size.
 */
export function paintReliefRepeat(): [number, number] {
  return [1 / PAINT_TILE_METRES.width, 1 / PAINT_TILE_METRES.height];
}

/** How many tiles a surface of this size shows (the repeat above applied to metre UVs). */
export function paintReliefTiles(widthMetres: number, heightMetres: number): [number, number] {
  const [u, v] = paintReliefRepeat();
  return [widthMetres * u, heightMetres * v];
}

export interface PaintReliefMaps {
  normalMap: Texture;
  roughnessMap: Texture;
}

let shared: Promise<PaintReliefMaps> | null = null;
let loaded: PaintReliefMaps | null = null;

function prepare(texture: Texture): Texture {
  texture.colorSpace = NoColorSpace;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.anisotropy = 8;
  texture.repeat.set(...paintReliefRepeat());
  texture.needsUpdate = true;
  return texture;
}

/**
 * Loads the two maps once for the whole app; every paint material shares them (the repeat is the same everywhere).
 * A failed load is forgotten, so a later mount retries; until then the paint renders as plain colour.
 */
export function loadPaintRelief(
  loader: { loadAsync: (url: string) => Promise<Texture> } = new TextureLoader(),
): Promise<PaintReliefMaps> {
  if (!shared) {
    shared = Promise.all([
      loader.loadAsync(PAINT_NORMAL_URL),
      loader.loadAsync(PAINT_ROUGHNESS_URL),
    ])
      .then(([normal, roughness]) => {
        loaded = { normalMap: prepare(normal), roughnessMap: prepare(roughness) };
        return loaded;
      })
      .catch((error: unknown) => {
        shared = null;
        throw error;
      });
  }
  return shared;
}

/** Test seam: forget the shared maps. */
export function resetPaintReliefForTests() {
  shared = null;
  loaded = null;
}

/** The shared relief maps for a paint surface, or null (not a paint, still loading, or the load failed). */
export function usePaintRelief(enabled: boolean): PaintReliefMaps | null {
  const [maps, setMaps] = useState<PaintReliefMaps | null>(null);
  useEffect(() => {
    if (!enabled || loaded) return;
    let cancelled = false;
    loadPaintRelief()
      .then((result) => {
        if (!cancelled) setMaps(result);
      })
      .catch(() => {
        /* Plain paint colour stays visible on any load failure. */
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  return enabled ? (maps ?? loaded) : null;
}
