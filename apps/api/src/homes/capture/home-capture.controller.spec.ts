import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { HomeCaptureController } from './home-capture.controller';

/** Security review: both capture routes carry their own rate limit (RATE_LIMIT_ENABLED is off in dev/e2e). */
describe('HomeCaptureController throttling', () => {
  const meta = (method: keyof HomeCaptureController) => {
    const handler = HomeCaptureController.prototype[method];
    return { limit: Reflect.getMetadata('THROTTLER:LIMITdefault', handler), ttl: Reflect.getMetadata('THROTTLER:TTLdefault', handler) };
  };
  it('POST capture/rooms: 120 per minute (bursty per-room upload with replays)', () => {
    expect(meta('captureRoom')).toEqual({ limit: 120, ttl: 60_000 });
  });
  it('PUT capture-layout: 30 per minute', () => {
    expect(meta('captureLayout')).toEqual({ limit: 30, ttl: 60_000 });
  });
  it('PUT capture-blocks/:sessionKey/placement: 30 per minute', () => {
    expect(meta('placeCaptureBlock')).toEqual({ limit: 30, ttl: 60_000 });
  });
});
