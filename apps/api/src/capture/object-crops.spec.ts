import { describe, expect, it } from 'vitest';
import { tinyJpeg } from './object-crops.fixtures';
import { cropStorageKey, inspectJpeg, roomCropPrefix, UUID_LOWER } from './object-crops';

describe('inspectJpeg', () => {
  it('reads the size from the frame header', () => {
    expect(inspectJpeg(tinyJpeg(448, 300))).toEqual({ width: 448, height: 300 });
  });
  it('refuses wrong magic, a missing end marker, a scan before any frame and zero sizes', () => {
    expect(inspectJpeg(Buffer.from('GIF89a......'))).toBeNull();
    expect(inspectJpeg(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBeNull();
    expect(inspectJpeg(tinyJpeg().subarray(0, -2))).toBeNull();
    expect(inspectJpeg(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02, 0xff, 0xd9]))).toBeNull();
    expect(inspectJpeg(tinyJpeg(0, 10))).toBeNull();
    expect(inspectJpeg(Buffer.alloc(0))).toBeNull();
  });
});

describe('keys', () => {
  it('puts crops under the room prefix', () => {
    const ref = '0198f1a2-3b4c-7d5e-8f60-123456789abc';
    expect(roomCropPrefix('U', 'R')).toBe('u/U/rooms/R/crops/');
    expect(cropStorageKey('U', 'R', ref, 3)).toBe(`u/U/rooms/R/crops/${ref}/3.jpg`);
    expect(cropStorageKey('U', 'R', ref, 3, 'GEN')).toBe(`u/U/rooms/R/crops/${ref}/gen-3.jpg`);
    expect(UUID_LOWER.test(ref)).toBe(true);
    expect(UUID_LOWER.test(ref.toUpperCase())).toBe(false);
  });
});
