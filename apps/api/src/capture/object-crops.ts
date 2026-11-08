import { createHash } from 'node:crypto';

/** M9-1b3 (§C2): limits and shapes shared by the crop upload endpoint, its service and the purge script. */
export const CROP_MAX_BYTES = 204_800;
export const CROP_MAX_PER_OBJECT = 8;
export const CROP_MAX_PER_ROOM = 200;
export const CROP_RETENTION_DAYS = 30;
/** Longest side the API accepts; the phone sends about 448 px. */
export const CROP_MAX_SIDE = 4096;
export const CROP_META_MAX_BYTES = 4096;
export const CROP_BINS = 8;

/** M9-1c2: GEN crops are generation photos (full-room scan): up to 4 per object (one per quadrant), 1 MB each. */
export type CropKind = 'MATCH' | 'GEN';
export const CROP_KINDS: readonly CropKind[] = ['MATCH', 'GEN'];
export const GEN_MAX_BYTES = 1_048_576;
export const GEN_MAX_PER_OBJECT = 4;
export const GEN_MAX_PER_ROOM = 400;
export const GEN_META_MAX_BYTES = 8192;
export const GEN_BINS = 4;

export const cropLimits = (kind: CropKind) =>
  kind === 'GEN'
    ? { maxBytes: GEN_MAX_BYTES, maxPerObject: GEN_MAX_PER_OBJECT, maxPerRoom: GEN_MAX_PER_ROOM, metaMaxBytes: GEN_META_MAX_BYTES, bins: GEN_BINS }
    : { maxBytes: CROP_MAX_BYTES, maxPerObject: CROP_MAX_PER_OBJECT, maxPerRoom: CROP_MAX_PER_ROOM, metaMaxBytes: CROP_META_MAX_BYTES, bins: CROP_BINS };

export const UUID_LOWER = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const roomCropPrefix = (userId: string, roomId: string): string => `u/${userId}/rooms/${roomId}/crops/`;
export const cropStorageKey = (userId: string, roomId: string, objectRef: string, index: number, kind: CropKind = 'MATCH'): string =>
  `${roomCropPrefix(userId, roomId)}${objectRef}/${kind === 'GEN' ? 'gen-' : ''}${index}.jpg`;

export const sha256Hex = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');

export interface JpegInfo {
  width: number;
  height: number;
}

/**
 * Reads the size of a baseline or progressive JPEG from its start-of-frame marker and checks the magic bytes (FF D8 FF) and
 * the end-of-image marker. Returns null for anything else. Nothing is decoded.
 */
export function inspectJpeg(data: Uint8Array): JpegInfo | null {
  const n = data.length;
  if (n < 4 || data[0] !== 0xff || data[1] !== 0xd8 || data[2] !== 0xff) return null;
  if (data[n - 2] !== 0xff || data[n - 1] !== 0xd9) return null;
  let i = 2;
  while (i + 3 < n) {
    if (data[i] !== 0xff) return null;
    let marker = data[i + 1]!;
    while (marker === 0xff && i + 2 < n) {
      i += 1;
      marker = data[i + 1]!;
    }
    i += 2;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // no length
    if (marker === 0xd9 || marker === 0xda) return null; // image end or scan before any frame header
    if (i + 2 > n) return null;
    const length = (data[i]! << 8) | data[i + 1]!;
    if (length < 2) return null;
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      if (length < 8 || i + 7 > n) return null;
      const height = (data[i + 3]! << 8) | data[i + 4]!;
      const width = (data[i + 5]! << 8) | data[i + 6]!;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += length;
  }
  return null;
}
