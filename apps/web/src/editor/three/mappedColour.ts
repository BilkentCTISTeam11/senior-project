import { type Color, type Matrix3, MirroredRepeatWrapping, RepeatWrapping, SRGBColorSpace, type Texture, type Vector2 } from 'three';

/** Longest side of the downsampled copy of a map the albedo is read from. */
export const KEY_MAP_SIZE = 128;
export interface MapCopy {
  width: number;
  height: number;
  /** Linear RGB, 3 per texel, rows in the source's own order (`data` row 0 = texture t 0; an image's row 0 = its top). */
  rgb: Float32Array;
}

const srgbToLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

/** A downsampled linear copy of a map, or null when it cannot be read on the CPU. */
export function readMap(map: Texture): MapCopy | null {
  if ((map as { isCompressedTexture?: boolean }).isCompressedTexture) return null;
  const srgb = map.colorSpace === SRGBColorSpace;
  const image = map.image as { data?: ArrayLike<number>; width?: number; height?: number } | CanvasImageSource | undefined | null;
  if (!image) return null;
  if ('data' in image && image.data) {
    const { data } = image;
    const sw = image.width ?? 0;
    const sh = image.height ?? 0;
    if (!(sw > 0 && sh > 0)) return null;
    const stride = data.length / (sw * sh);
    if (stride !== 3 && stride !== 4) return null;
    const isFloat = data instanceof Float32Array;
    if (!isFloat && !(data instanceof Uint8Array || data instanceof Uint8ClampedArray)) return null; // half float etc.: not read
    const width = Math.min(KEY_MAP_SIZE, sw);
    const height = Math.min(KEY_MAP_SIZE, sh);
    const rgb = new Float32Array(width * height * 3);
    for (let ty = 0; ty < height; ty++) {
      const y0 = Math.floor((ty * sh) / height);
      const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * sh) / height));
      for (let tx = 0; tx < width; tx++) {
        const x0 = Math.floor((tx * sw) / width);
        const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * sw) / width));
        let r = 0;
        let g = 0;
        let b = 0;
        let n = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const o = (y * sw + x) * stride;
            const read = (c: number) => {
              const v = isFloat ? data[o + c]! : data[o + c]! / 255;
              return srgb ? srgbToLinear(v) : v;
            };
            r += read(0);
            g += read(1);
            b += read(2);
            n++;
          }
        }
        const t = (ty * width + tx) * 3;
        rgb[t] = r / n;
        rgb[t + 1] = g / n;
        rgb[t + 2] = b / n;
      }
    }
    return { width, height, rgb };
  }
  if (typeof document === 'undefined') return null;
  try {
    const source = image as CanvasImageSource & { width?: number; height?: number; naturalWidth?: number; naturalHeight?: number };
    const sw = source.naturalWidth || source.width || 0;
    const sh = source.naturalHeight || source.height || 0;
    if (!(sw > 0 && sh > 0)) return null;
    const width = Math.min(KEY_MAP_SIZE, sw);
    const height = Math.min(KEY_MAP_SIZE, sh);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    // The browser averages in sRGB while it scales down: a small, documented bias on strongly patterned maps.
    ctx.drawImage(source, 0, 0, width, height);
    const px = ctx.getImageData(0, 0, width, height).data;
    const rgb = new Float32Array(width * height * 3);
    for (let i = 0; i < width * height; i++) {
      for (let c = 0; c < 3; c++) {
        const v = px[i * 4 + c]! / 255;
        rgb[i * 3 + c] = srgb ? srgbToLinear(v) : v;
      }
    }
    return { width, height, rgb };
  } catch {
    return null; // a tainted (cross-origin) or broken image
  }
}

const wrap = (v: number, mode: number): number => {
  if (mode === RepeatWrapping) return v - Math.floor(v);
  if (mode === MirroredRepeatWrapping) return Math.abs(Math.floor(v) % 2) === 1 ? Math.ceil(v) - v : v - Math.floor(v);
  return Math.min(1, Math.max(0, v)); // ClampToEdgeWrapping
};

/** The map's texel (linear RGB) at a mesh UV, with the texture's transform, wrapping and flipY (three's `Texture.transformUv`). */
export function texelAt(map: Texture, copy: MapCopy, uv: Vector2, matrix: Matrix3, out: Color): Color {
  if (map.matrixAutoUpdate) matrix.setUvTransform(map.offset.x, map.offset.y, map.repeat.x, map.repeat.y, map.rotation, map.center.x, map.center.y);
  else matrix.copy(map.matrix);
  // Same UV transform as Vector2.applyMatrix3 without allocating a vector per triangle and map.
  const e = matrix.elements;
  const u = wrap(e[0] * uv.x + e[3] * uv.y + e[6], map.wrapS);
  let v = wrap(e[1] * uv.x + e[4] * uv.y + e[7], map.wrapT);
  if (map.flipY) v = 1 - v;
  const x = Math.min(copy.width - 1, Math.max(0, Math.floor(u * copy.width)));
  const y = Math.min(copy.height - 1, Math.max(0, Math.floor(v * copy.height)));
  const t = (y * copy.width + x) * 3;
  return out.setRGB(copy.rgb[t]!, copy.rgb[t + 1]!, copy.rgb[t + 2]!);
}
