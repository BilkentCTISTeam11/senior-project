import { describe, expect, it } from 'vitest';
import { captureSize, imageFilename } from './image';
import { shareStatus } from './share.api';

describe('image and share helpers', () => {
  it('makes portable Turkish filenames with a deterministic date and a safe fallback', () => {
    const date = new Date('2026-10-11T12:00:00Z');
    expect(imageFilename('Işık / Şık Oda!', date)).toBe('isik-sik-oda-2026-10-11.png');
    expect(imageFilename('???', date)).toBe('design-2026-10-11.png');
  });
  it('caps the long edge at 2048, preserves aspect ratio and never upscales', () => {
    expect(captureSize(4096, 2048)).toEqual({ width: 2048, height: 1024 });
    expect(captureSize(1200, 3000)).toEqual({ width: 819, height: 2048 });
    expect(captureSize(640, 480)).toEqual({ width: 640, height: 480 });
  });
  it('maps active, expired, revoked and used history correctly', () => {
    expect(shareStatus({ active: true })).toBe('active');
    expect(shareStatus({ active: false })).toBe('expired');
    expect(shareStatus({ active: false, revokedAt: 'date' })).toBe('revoked');
    expect(shareStatus({ active: false, usedAt: 'date' })).toBe('used');
  });
});
