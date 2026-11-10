import { describe, expect, it, vi } from 'vitest';
import { summarizeFps } from './PerfMeter';
import { MAX_HOST_MESSAGE_CHARS, parseHostToWeb, parseWebToHost } from './protocol';

describe('embed protocol', () => {
  it('accepts every host → web message, as object or JSON string', () => {
    expect(parseHostToWeb({ type: 'auth/token', accessToken: 'a.b.c' })).toEqual({
      type: 'auth/token',
      accessToken: 'a.b.c',
    });
    expect(parseHostToWeb({ type: 'auth/token', accessToken: null })).toEqual({
      type: 'auth/token',
      accessToken: null,
    });
    expect(parseHostToWeb('{"type":"host/back"}')).toEqual({ type: 'host/back' });
    expect(parseHostToWeb({ type: 'locale', lng: 'en' })).toEqual({ type: 'locale', lng: 'en' });
    expect(parseHostToWeb({ type: 'error', message: 'auth/refresh rate limit exceeded' }))
      .toEqual({ type: 'error', message: 'auth/refresh rate limit exceeded' });
  });

  it('rejects invalid host → web messages', () => {
    expect(parseHostToWeb(undefined)).toBeNull();
    expect(parseHostToWeb('not json')).toBeNull();
    expect(parseHostToWeb({ type: 'auth/token' })).toBeNull();
    expect(parseHostToWeb({ type: 'auth/token', accessToken: '' })).toBeNull();
    expect(parseHostToWeb({ type: 'locale', lng: 'de' })).toBeNull();
    expect(parseHostToWeb({ type: 'nav', path: '/rooms' })).toBeNull(); // web → host only
  });

  it('accepts every web → host message', () => {
    const valid = [
      { type: 'ready' },
      { type: 'auth/refresh', requestId: 'r1' },
      { type: 'nav', path: '/plans', state: { reason: 'quota' } },
      { type: 'nav', path: '/messages/new?design=abc' },
      { type: 'editor/state', dirty: true, saving: false, version: 3 },
      { type: 'perf', fps: { p50: 58, p10: 41.5, avg: 55.2 }, windowSec: 20, sample: 4 },
      { type: 'error', message: 'boom' },
    ];
    for (const message of valid) expect(parseWebToHost(JSON.stringify(message))).toEqual(message);
  });

  it('rejects invalid web → host messages', () => {
    expect(parseWebToHost({ type: 'nav', path: 'https://evil.example' })).toBeNull();
    expect(parseWebToHost({ type: 'nav', path: '//evil.example/x' })).toBeNull();
    expect(parseWebToHost({ type: 'editor/state', dirty: 'yes', saving: false, version: 1 })).toBeNull();
    expect(parseWebToHost({ type: 'perf', fps: { p50: 1 }, windowSec: 20, sample: 1 })).toBeNull();
    expect(parseWebToHost({ type: 'auth/refresh' })).toBeNull();
    expect(parseWebToHost({ type: 'host/back' })).toBeNull();
  });
});

describe('summarizeFps', () => {
  it('computes p50 / p10 / avg with nearest rank', () => {
    const buckets = [60, 60, 60, 60, 60, 60, 60, 60, 30, 20];
    expect(summarizeFps(buckets)).toEqual({ p50: 60, p10: 20, avg: 53 });
    expect(summarizeFps([])).toEqual({ p50: 0, p10: 0, avg: 0 });
  });
});


it('accepts a PNG bridge payload without a data prefix and rejects malformed image messages', () => {
  const message = { type: 'share/image', filename: 'room-2026-10-11.png', mimeType: 'image/png', dataBase64: 'iVBORw==' };
  expect(parseWebToHost(message)).toEqual(message);
  expect(parseWebToHost(JSON.stringify(message))).toEqual(message);
  for (const patch of [{ filename: '' }, { mimeType: 'image/jpeg' }, { dataBase64: 'data:image/png;base64,iVBORw==' }, { dataBase64: '' }, { dataBase64: '!invalid!' }]) expect(parseWebToHost({ ...message, ...patch })).toBeNull();
});

describe('placePending hand-off messages (M9-1f part 2)', () => {
  const id = '0192f0a1-7c3e-7000-8000-000000000001';
  const message = { type: 'placePending', designId: 'd-1', handoffId: 'h-1', productIds: [id], source: 'capture' };
  it('accepts a bounded host → web hand-off (object or JSON string, source optional) and the web → host ack', () => {
    expect(parseHostToWeb(message)).toEqual(message);
    expect(parseHostToWeb(JSON.stringify(message))).toEqual(message);
    const { source: _source, ...withoutSource } = message;
    expect(parseHostToWeb(withoutSource)).toEqual(withoutSource);
    expect(parseHostToWeb({ ...message, source: 'home', productIds: Array.from({ length: 8 }, () => id) })).not.toBeNull();
    expect(parseWebToHost({ type: 'placePendingAck', handoffId: 'h-1' })).toEqual({ type: 'placePendingAck', handoffId: 'h-1' });
  });
  it('rejects empty, oversized or malformed hand-offs and acks', () => {
    for (const bad of [
      { ...message, productIds: [] }, { ...message, productIds: Array.from({ length: 9 }, () => id) }, { ...message, productIds: ['not-a-uuid'] },
      { ...message, productIds: [3] }, { ...message, handoffId: '' }, { ...message, handoffId: 'x'.repeat(65) }, { ...message, designId: '' }, { ...message, designId: 'x'.repeat(65) }, (() => { const { designId: _d, ...rest } = message; return rest; })(), { ...message, source: 'url' }, { type: 'placePending' },
    ]) expect(parseHostToWeb(bad)).toBeNull();
    for (const bad of [{ type: 'placePendingAck' }, { type: 'placePendingAck', handoffId: '' }, { type: 'placePendingAck', handoffId: 'x'.repeat(65) }]) expect(parseWebToHost(bad)).toBeNull();
    expect(parseWebToHost(message)).toBeNull(); // host → web only
    expect(parseHostToWeb({ type: 'placePendingAck', handoffId: 'h' })).toBeNull(); // web → host only
  });
  it('the largest hand-off stays far under the 32 KB raw message cap', () => {
    const largest = JSON.stringify({ type: 'placePending', designId: 'x'.repeat(64), handoffId: 'x'.repeat(64), productIds: Array.from({ length: 8 }, () => id), source: 'capture' });
    expect(largest.length).toBeLessThan(1024);
    expect(parseHostToWeb(largest)).not.toBeNull();
  });
  it('ignores a raw host message over the 32 KB cap before parsing it, and accepts one at the cap', () => {
    expect(MAX_HOST_MESSAGE_CHARS).toBe(32 * 1024);
    const padded = (length: number) => JSON.stringify({ type: 'locale', lng: 'en' }).padEnd(length, ' ');
    expect(parseHostToWeb(padded(MAX_HOST_MESSAGE_CHARS))).toEqual({ type: 'locale', lng: 'en' });
    const parse = vi.spyOn(JSON, 'parse');
    expect(parseHostToWeb(padded(MAX_HOST_MESSAGE_CHARS + 1))).toBeNull();
    expect(parse).not.toHaveBeenCalled();
    parse.mockRestore();
    // an object (the Expo iframe path) is not a raw string and is checked by the schema only
    expect(parseHostToWeb({ type: 'locale', lng: 'en' })).not.toBeNull();
  });
});
