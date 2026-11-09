import { describe, expect, it } from 'vitest';
import { summarizeFps } from './PerfMeter';
import { parseHostToWeb, parseWebToHost } from './protocol';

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
      { type: 'homeRoom/selected', spaceId: 'space-1' },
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
    expect(parseWebToHost({ type: 'homeRoom/selected' })).toBeNull();
    expect(parseWebToHost({ type: 'homeRoom/selected', spaceId: '' })).toBeNull();
    expect(parseWebToHost({ type: 'homeRoom/selected', spaceId: 'x'.repeat(65) })).toBeNull();
    expect(parseWebToHost({ type: 'homeRoom/selected', spaceId: 'x'.repeat(64) })).not.toBeNull();
    expect(parseWebToHost({ type: 'homeRoom/unknown', spaceId: 'a' })).toBeNull();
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
