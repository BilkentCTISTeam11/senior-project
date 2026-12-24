import { describe, expect, it, vi } from 'vitest';
import { summarizeFps } from './PerfMeter';
import { IMAGE_CHUNK_BYTES, IMAGE_CHUNK_CHARS, MAX_HOST_MESSAGE_CHARS, MAX_IMAGE_BYTES, MAX_WEB_MESSAGE_CHARS, parseHostToWeb, parseWebToHost } from './protocol';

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

  it('validates homeStair/view', () => {
    const view = { type: 'homeStair/view', levelId: 'l1', mode: 'only', focus: 'lower' };
    expect(parseHostToWeb(view)).toEqual(view);
    expect(parseHostToWeb(JSON.stringify(view))).toEqual(view);
    for (const ok of [{ levelId: null }, { mode: 'upTo' }, { focus: 'pair' }, { focus: 'upper' }, { levelId: 'x'.repeat(64) }])
      expect(parseHostToWeb({ ...view, ...ok })).toEqual({ ...view, ...ok });
    for (const bad of [{ levelId: '' }, { levelId: 'x'.repeat(65) }, { levelId: 3 }, { levelId: undefined }, { mode: 'all' }, { mode: undefined }, { focus: 'both' }, { focus: undefined }])
      expect(parseHostToWeb({ ...view, ...bad })).toBeNull();
    expect(parseHostToWeb({ ...view, pad: 'x'.repeat(33 * 1024) })).toBeNull(); // 32 KB limit
    expect(parseWebToHost(view)).toBeNull(); // host → web only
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
      { type: 'homeRoom/selected', spaceId: 'space-1', action: 'design' },
      { type: 'homeRoom/selected', spaceId: 'space-1', action: 'menu' },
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
    expect(parseWebToHost({ type: 'homeRoom/selected', spaceId: 'a', action: 'open' })).toBeNull();
    expect(parseWebToHost({ type: 'homeRoom/selected', spaceId: 'a', action: '' })).toBeNull();
    expect(parseWebToHost({ type: 'homeRoom/selected', spaceId: 'a', action: 1 })).toBeNull();
    expect(parseWebToHost({ type: 'homeRoom/selected', spaceId: 'a', action: null })).toBeNull();
    expect(parseWebToHost({ type: 'homeRoom/unknown', spaceId: 'a' })).toBeNull();
  });
});

describe('homeRoom/deselect and homeRoom/cleared (P3-6q: the host closes the open room)', () => {
  it('host -> web homeRoom/deselect takes no fields, as object or JSON string; web -> host homeRoom/cleared likewise', () => {
    expect(parseHostToWeb({ type: 'homeRoom/deselect' })).toEqual({ type: 'homeRoom/deselect' });
    expect(parseHostToWeb('{"type":"homeRoom/deselect"}')).toEqual({ type: 'homeRoom/deselect' });
    expect(parseWebToHost({ type: 'homeRoom/cleared' })).toEqual({ type: 'homeRoom/cleared' });
    expect(parseWebToHost('{"type":"homeRoom/cleared"}')).toEqual({ type: 'homeRoom/cleared' });
  });
  it('each direction rejects the other and near misses', () => {
    expect(parseWebToHost({ type: 'homeRoom/deselect' })).toBeNull(); // host -> web only
    expect(parseHostToWeb({ type: 'homeRoom/cleared' })).toBeNull(); // web -> host only
    for (const type of ['homeRoom/deselected', 'HomeRoom/deselect', 'home/deselect', 'homeRoom/deselect ', 'homeRoom/']) expect(parseHostToWeb({ type })).toBeNull();
    for (const type of ['homeRoom/clear', 'homeRoom/cleared ', 'HomeRoom/cleared']) expect(parseWebToHost({ type })).toBeNull();
    expect(parseHostToWeb({ type: 'homeRoom/deselect', pad: 'x'.repeat(33 * 1024) })).toBeNull(); // 32 KB limit
    expect(parseHostToWeb('{"type":"homeRoom/deselect"')).toBeNull();
  });
});

describe('buildingUnit/open (P3-8a R3-8: the read-only building view asks the host to open one unit\'s home)', () => {
  const open = { type: 'buildingUnit/open', homeId: '3f6c1c52-8a41-4d38-9b64-0d9f5a7b2c10' };
  it('web -> host carries one safe home id, as object or JSON string', () => {
    expect(parseWebToHost(open)).toEqual(open);
    expect(parseWebToHost(JSON.stringify(open))).toEqual(open);
    expect(parseWebToHost({ ...open, homeId: 'h_1-A' })).toEqual({ ...open, homeId: 'h_1-A' });
    expect(parseWebToHost({ ...open, homeId: 'x'.repeat(64) })).not.toBeNull();
  });
  it('rejects a missing, empty, long, odd-character or non-string id, extra keys are stripped and a near-miss type is ignored', () => {
    for (const homeId of [undefined, '', 'x'.repeat(65), 'a/b', '../x', 'a b', 'a?b', 'h\n1', 5, null, ['h1']]) expect(parseWebToHost({ type: 'buildingUnit/open', homeId })).toBeNull();
    expect(parseWebToHost({ type: 'buildingUnit/open' })).toBeNull();
    for (const type of ['buildingUnit/opened', 'buildingUnit/open ', 'BuildingUnit/open', 'buildingUnit/', 'building/open']) expect(parseWebToHost({ type, homeId: 'h1' })).toBeNull();
    expect(parseWebToHost({ ...open, pad: 'x'.repeat(33 * 1024) })).toBeNull(); // 32 KB limit
    expect(parseWebToHost('{"type":"buildingUnit/open","homeId":"h1"')).toBeNull();
  });
  it('is a page -> host message only', () => {
    expect(parseHostToWeb(open)).toBeNull();
  });
});

describe('summarizeFps', () => {
  it('computes p50 / p10 / avg with nearest rank', () => {
    const buckets = [60, 60, 60, 60, 60, 60, 60, 60, 30, 20];
    expect(summarizeFps(buckets)).toEqual({ p50: 60, p10: 20, avg: 53 });
    expect(summarizeFps([])).toEqual({ p50: 0, p10: 0, avg: 0 });
  });
});


describe('a picture in parts (GENEL-09)', () => {
  const begin = { type: 'image/begin', transferId: 'mh1-1', filename: 'room-2026-10-11.png', mimeType: 'image/png', totalBytes: 5_000_000 };
  const chunk = { type: 'image/chunk', transferId: 'mh1-1', index: 0, data: 'A'.repeat(IMAGE_CHUNK_CHARS) };
  it('accepts the messages and rejects malformed ones', () => {
    for (const message of [begin, chunk, { type: 'image/end', transferId: 'mh1-1', action: 'share' }, { type: 'image/end', transferId: 'mh1-1', action: 'cancel' }]) {
      expect(parseWebToHost(message)).toEqual(message);
      expect(parseWebToHost(JSON.stringify(message))).toEqual(message);
      expect(parseHostToWeb(message)).toBeNull();
    }
    for (const patch of [{ filename: '' }, { filename: '../a.png' }, { filename: 'A.png' }, { mimeType: 'image/jpeg' }, { totalBytes: 0 }, { totalBytes: MAX_IMAGE_BYTES + 1 }, { totalBytes: 1.5 }, { transferId: 'a b' }])
      expect(parseWebToHost({ ...begin, ...patch })).toBeNull();
    for (const patch of [{ data: 'data:image/png;base64,iVBORw==' }, { data: '' }, { data: '!invalid!' }, { data: 'A'.repeat(IMAGE_CHUNK_CHARS + 4) }, { index: -1 }])
      expect(parseWebToHost({ ...chunk, ...patch })).toBeNull();
    expect(parseWebToHost({ type: 'image/end', transferId: 'mh1-1', action: 'other' })).toBeNull();
    for (const state of ['ready', 'received', 'failed', 'busy']) expect(parseHostToWeb({ type: 'image/state', transferId: 'mh1-1', state })).not.toBeNull();
    expect(parseHostToWeb({ type: 'image/state', transferId: 'mh1-1', state: 'other' })).toBeNull();
  });
  it('a full part stays under the message limit and joins without padding', () => {
    expect(JSON.stringify({ ...chunk, transferId: 'x'.repeat(64), index: 99_999 }).length).toBeLessThan(MAX_WEB_MESSAGE_CHARS);
    expect(IMAGE_CHUNK_BYTES % 3).toBe(0);
  });
  it('the old single message with the whole picture is gone', () => {
    expect(parseWebToHost({ type: 'share/image', filename: 'a.png', mimeType: 'image/png', dataBase64: 'iVBORw==' })).toBeNull();
  });
});

describe('homeStair draft messages (P3-6g)', () => {
  const draft = { type: 'homeStair/draft', rev: 3, connectionId: null, params: { version: 2, type: 'L' }, spaceAId: 'a', spaceBId: 'b' };
  it('accepts a draft as object or string, with a connection id or null', () => {
    expect(parseHostToWeb(draft)).toEqual(draft);
    expect(parseHostToWeb(JSON.stringify({ ...draft, connectionId: 'c1' }))).toEqual({ ...draft, connectionId: 'c1' });
  });
  it('rejects bad rev, ids and over-long ids', () => {
    for (const patch of [{ rev: -1 }, { rev: 1.5 }, { connectionId: '' }, { connectionId: 'x'.repeat(65) }, { spaceAId: '' }, { spaceBId: 'x'.repeat(65) }, { spaceAId: undefined }])
      expect(parseHostToWeb({ ...draft, ...patch })).toBeNull();
  });
  it('ignores a host message over 32 KB before parsing (string and object)', () => {
    const big = { ...draft, params: { pad: 'x'.repeat(33 * 1024) } };
    expect(parseHostToWeb(JSON.stringify(big))).toBeNull();
    expect(parseHostToWeb(big)).toBeNull();
    expect(parseHostToWeb({ ...draft, params: { pad: 'x'.repeat(20 * 1024) } })).not.toBeNull();
  });
  it('host → web draft: optional homeUpdatedAt (non-empty string, at most 64 chars)', () => {
    const draft = { type: 'homeStair/draft', rev: 1, connectionId: null, params: {}, spaceAId: 'a', spaceBId: 'b' };
    expect(parseHostToWeb(draft)).toEqual(draft);
    expect(parseHostToWeb({ ...draft, homeUpdatedAt: '2026-11-10T00:00:00.000Z' })).toEqual({ ...draft, homeUpdatedAt: '2026-11-10T00:00:00.000Z' });
    for (const bad of ['', 'x'.repeat(65), 5, null]) expect(parseHostToWeb({ ...draft, homeUpdatedAt: bad })).toBeNull();
  });

  it('web → host camera azimuth', () => {
    expect(parseWebToHost('{"type":"homeStair/camera","azimuth":-2.356}')).toEqual({ type: 'homeStair/camera', azimuth: -2.356 });
    expect(parseWebToHost({ type: 'homeStair/camera', azimuth: 0 })).toEqual({ type: 'homeStair/camera', azimuth: 0 });
    expect(parseWebToHost({ type: 'homeStair/camera' })).toBeNull();
    expect(parseWebToHost({ type: 'homeStair/camera', azimuth: '1' })).toBeNull();
    expect(parseWebToHost({ type: 'homeStair/camera', azimuth: Number.NaN })).toBeNull();
    expect(parseWebToHost({ type: 'homeStair/camera', azimuth: Infinity })).toBeNull();
  });

  it('web → host stair drag (3B)', () => {
    const drag = { type: 'homeStair/drag', phase: 'move', point: [1.25, -3] };
    expect(parseWebToHost(drag)).toEqual(drag);
    expect(parseWebToHost(JSON.stringify(drag))).toEqual(drag);
    for (const phase of ['start', 'move', 'end', 'cancel']) expect(parseWebToHost({ ...drag, phase })).toEqual({ ...drag, phase });
    for (const bad of [{ ...drag, phase: 'drop' }, { ...drag, phase: undefined }, { ...drag, point: [1] }, { ...drag, point: [1, 2, 3] }, { ...drag, point: ['1', 2] }, { ...drag, point: [Number.NaN, 2] }, { ...drag, point: [1, Infinity] }, { ...drag, point: undefined }, { type: 'homeStair/drag' }])
      expect(parseWebToHost(bad)).toBeNull();
    expect(parseHostToWeb(drag)).toBeNull(); // web → host only
  });

  it('web → host draftApplied', () => {
    expect(parseWebToHost('{"type":"homeStair/draftApplied","rev":2}')).toEqual({ type: 'homeStair/draftApplied', rev: 2 });
    expect(parseWebToHost({ type: 'homeStair/draftApplied', rev: -1 })).toBeNull();
    expect(parseWebToHost({ type: 'homeStair/draftApplied' })).toBeNull();
  });
});

describe('web → host message limits (P3-prep B)', () => {
  const nav = { type: 'nav', path: '/rooms' };
  it('rejects a raw page message over 32 KB before parsing (string and object); the same message under it passes', () => {
    const big = { ...nav, state: { pad: 'x'.repeat(33 * 1024) } };
    expect(parseWebToHost(JSON.stringify(big))).toBeNull();
    expect(parseWebToHost(big)).toBeNull();
    expect(parseWebToHost('x'.repeat(33 * 1024))).toBeNull();
    const ok = { ...nav, state: { pad: 'x'.repeat(20 * 1024) } };
    expect(parseWebToHost(ok)).toEqual(ok);
    expect(parseWebToHost(JSON.stringify(ok))).toEqual(ok);
    expect(MAX_WEB_MESSAGE_CHARS).toBe(32 * 1024);
  });
  it('rejects an unserialisable object', () => {
    const cyclic: Record<string, unknown> = { type: 'ready' };
    cyclic.self = cyclic;
    expect(parseWebToHost(cyclic)).toBeNull();
  });
  it('limits free strings: nav.path 2048, error.message 2000, requestId 128', () => {
    expect(parseWebToHost({ type: 'nav', path: `/${'a'.repeat(2047)}` })).not.toBeNull();
    expect(parseWebToHost({ type: 'nav', path: `/${'a'.repeat(2048)}` })).toBeNull();
    expect(parseWebToHost({ type: 'error', message: 'e'.repeat(2000) })).not.toBeNull();
    expect(parseWebToHost({ type: 'error', message: 'e'.repeat(2001) })).toBeNull();
    expect(parseWebToHost({ type: 'auth/refresh', requestId: 'r'.repeat(128) })).not.toBeNull();
    expect(parseWebToHost({ type: 'auth/refresh', requestId: 'r'.repeat(129) })).toBeNull();
  });
  it('no message type is excepted from the 32 KB limit', () => {
    expect(parseWebToHost({ type: 'error', message: 'e', pad: 'x'.repeat(40 * 1024) })).toBeNull();
    expect(parseWebToHost({ ...nav, state: { pad: 'x'.repeat(40 * 1024) } })).toBeNull();
  });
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
