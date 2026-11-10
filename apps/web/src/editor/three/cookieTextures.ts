import {
  ClampToEdgeWrapping,
  DataTexture,
  LinearFilter,
  NoColorSpace,
  RGBAFormat,
  UnsignedByteType,
} from 'three';
import { COOKIE_SIZE, ovalCookieBytes, washCookieBytes, washCookieKey } from '@keyif/scene-engine';

/**
 * CV2-20 20b (spec 14.3): the procedural cookie textures. 64 x 64 RGBA8 `DataTexture`s (a 1 x 1 white for the padding), `NoColorSpace`, linear
 * filter, no mipmaps, clamp; uploaded once. Module-level, shared by every light and every viewport of the page: a texture is never rebuilt
 * per frame, and swapping a mapped light between them never recompiles a program (S0).
 */
function make(bytesRed: Uint8Array | null, size: number): DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i += 1) {
    const v = bytesRed ? bytesRed[i]! : 255;
    data[i * 4] = v;
    data[i * 4 + 1] = v;
    data[i * 4 + 2] = v;
    data[i * 4 + 3] = 255;
  }
  const texture = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  texture.minFilter = LinearFilter;
  texture.magFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.colorSpace = NoColorSpace;
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

let padTexture: DataTexture | null = null;
let ovalTexture: DataTexture | null = null;
const washTextures = new Map<string, DataTexture>();
/** A scene with many washers on many distances is bounded: the oldest wash texture goes first. */
const WASH_CACHE_LIMIT = 16;

function disposeLater(texture: DataTexture): void {
  if (typeof requestAnimationFrame === 'function')
    requestAnimationFrame(() => requestAnimationFrame(() => texture.dispose()));
  else setTimeout(() => texture.dispose(), 50);
}

/** The shared 1 x 1 white map of a padded slot: multiplies the light by exactly 1. */
export function padCookie(): DataTexture {
  return (padTexture ??= make(null, 1));
}

/** The oval cookie (a 2:1 ellipse; its long axis follows the target offset). */
export function ovalCookie(): DataTexture {
  return (ovalTexture ??= make(ovalCookieBytes(), COOKIE_SIZE));
}

/** The wash cookie of a light at `height` m with its wall `distance` m away and cone half-angle `halfAngle` (radians); cached by `washCookieKey`. */
export function washCookie(distance: number, height: number, halfAngle: number): DataTexture {
  const key = washCookieKey(distance, height, halfAngle);
  const cached = washTextures.get(key);
  if (cached) return cached;
  const texture = make(washCookieBytes(distance, height, halfAngle), COOKIE_SIZE);
  washTextures.set(key, texture);
  if (washTextures.size > WASH_CACHE_LIMIT) {
    const oldest = washTextures.keys().next().value as string;
    const evicted = washTextures.get(oldest);
    washTextures.delete(oldest);
    // The texture may still be bound to a light drawn this frame: its GPU copy is freed two frames later (a light that still needs it would
    // simply upload it again). Review L2.
    if (evicted) disposeLater(evicted);
  }
  return texture;
}
