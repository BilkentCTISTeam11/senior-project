import { MAX_WEB_MESSAGE_CHARS, parseHostToWeb, parseWebToHost } from '../editor/protocol';

const draft = { type: 'homeStair/draft', rev: 3, connectionId: null, params: { version: 2, type: 'L' }, spaceAId: 'a', spaceBId: 'b' };

it('accepts the stair draft and its ack, rejects bad shapes', () => {
  expect(parseHostToWeb(draft)).toEqual(draft);
  expect(parseHostToWeb(JSON.stringify({ ...draft, connectionId: 'c1' }))).toEqual({ ...draft, connectionId: 'c1' });
  for (const patch of [{ rev: -1 }, { rev: 1.5 }, { connectionId: '' }, { connectionId: 'x'.repeat(65) }, { spaceAId: '' }, { spaceBId: 'x'.repeat(65) }])
    expect(parseHostToWeb({ ...draft, ...patch })).toBeNull();
  expect(parseWebToHost('{"type":"homeStair/draftApplied","rev":2}')).toEqual({ type: 'homeStair/draftApplied', rev: 2 });
  expect(parseWebToHost({ type: 'homeStair/draftApplied', rev: -1 })).toBeNull();
});
it('ignores a host message over 32 KB', () => {
  const big = { ...draft, params: { pad: 'x'.repeat(33 * 1024) } };
  expect(parseHostToWeb(JSON.stringify(big))).toBeNull();
  expect(parseHostToWeb(big)).toBeNull();
});

it('accepts the stair view message and rejects bad shapes (same samples as the web copy)', () => {
  const view = { type: 'homeStair/view', levelId: 'l1', mode: 'only', focus: 'lower' };
  expect(parseHostToWeb(view)).toEqual(view);
  expect(parseHostToWeb(JSON.stringify({ ...view, levelId: null, mode: 'upTo', focus: 'pair' }))).toEqual({ ...view, levelId: null, mode: 'upTo', focus: 'pair' });
  for (const patch of [{ levelId: '' }, { levelId: 'x'.repeat(65) }, { levelId: 3 }, { mode: 'all' }, { focus: 'both' }, { mode: undefined }, { focus: undefined }])
    expect(parseHostToWeb({ ...view, ...patch })).toBeNull();
  expect(parseHostToWeb({ type: 'homeStair/view', mode: 'only', focus: 'lower' })).toBeNull();
  expect(parseWebToHost(view)).toBeNull(); // host → web only
});

it('accepts the 3B camera azimuth and rejects bad shapes (same samples as the web copy)', () => {
  expect(parseWebToHost('{"type":"homeStair/camera","azimuth":-2.356}')).toEqual({ type: 'homeStair/camera', azimuth: -2.356 });
  expect(parseWebToHost({ type: 'homeStair/camera', azimuth: 0 })).toEqual({ type: 'homeStair/camera', azimuth: 0 });
  for (const bad of [{ type: 'homeStair/camera' }, { type: 'homeStair/camera', azimuth: '1' }, { type: 'homeStair/camera', azimuth: Number.NaN }, { type: 'homeStair/camera', azimuth: Infinity }])
    expect(parseWebToHost(bad)).toBeNull();
});

it('accepts the 3B stair drag and rejects bad shapes (same samples as the web copy)', () => {
  const drag = { type: 'homeStair/drag', phase: 'move', point: [1.25, -3] };
  expect(parseWebToHost(drag)).toEqual(drag);
  expect(parseWebToHost(JSON.stringify(drag))).toEqual(drag);
  for (const phase of ['start', 'move', 'end', 'cancel']) expect(parseWebToHost({ ...drag, phase })).toEqual({ ...drag, phase });
  for (const bad of [{ ...drag, phase: 'drop' }, { ...drag, phase: undefined }, { ...drag, point: [1] }, { ...drag, point: [1, 2, 3] }, { ...drag, point: ['1', 2] }, { ...drag, point: [Number.NaN, 2] }, { ...drag, point: [1, Infinity] }, { ...drag, point: undefined }, { type: 'homeStair/drag' }])
    expect(parseWebToHost(bad)).toBeNull();
  expect(parseHostToWeb(drag)).toBeNull(); // web → host only
});

it('accepts an optional homeUpdatedAt on the stair draft and rejects bad values', () => {
  expect(parseHostToWeb({ ...draft, homeUpdatedAt: '2026-11-10T00:00:00.000Z' })).toEqual({ ...draft, homeUpdatedAt: '2026-11-10T00:00:00.000Z' });
  for (const bad of ['', 'x'.repeat(65), 5, null]) expect(parseHostToWeb({ ...draft, homeUpdatedAt: bad })).toBeNull();
});

it('ignores a page message over 32 KB before parsing (string and object), and an unserialisable one', () => {
  const nav = { type: 'nav', path: '/vendor/products' };
  const big = { ...nav, state: { pad: 'x'.repeat(33 * 1024) } };
  expect(parseWebToHost(JSON.stringify(big))).toBeNull();
  expect(parseWebToHost(big)).toBeNull();
  expect(parseWebToHost('x'.repeat(33 * 1024))).toBeNull();
  expect(parseWebToHost({ ...nav, state: { pad: 'x'.repeat(20 * 1024) } })).not.toBeNull();
  expect(parseWebToHost(JSON.stringify({ ...nav, state: { pad: 'x'.repeat(20 * 1024) } }))).not.toBeNull();
  const cyclic: Record<string, unknown> = { type: 'ready' };
  cyclic.self = cyclic;
  expect(parseWebToHost(cyclic)).toBeNull();
  expect(MAX_WEB_MESSAGE_CHARS).toBe(32 * 1024);
});

it('limits the free strings of page messages: nav.path 2048, error.message 2000, requestId 128', () => {
  expect(parseWebToHost({ type: 'nav', path: `/${'a'.repeat(2047)}` })).not.toBeNull();
  expect(parseWebToHost({ type: 'nav', path: `/${'a'.repeat(2048)}` })).toBeNull();
  expect(parseWebToHost({ type: 'error', message: 'e'.repeat(2000) })).not.toBeNull();
  expect(parseWebToHost({ type: 'error', message: 'e'.repeat(2001) })).toBeNull();
  expect(parseWebToHost({ type: 'auth/refresh', requestId: 'r'.repeat(128) })).not.toBeNull();
  expect(parseWebToHost({ type: 'auth/refresh', requestId: 'r'.repeat(129) })).toBeNull();
});

it('parses the vendor panel scan request: productId must be a uuid', () => {
  const id = '0f8c3a52-1b2d-4c3e-9f00-a1b2c3d4e5f6';
  expect(parseWebToHost({ type: 'scan', productId: id })).toEqual({ type: 'scan', productId: id });
  expect(parseWebToHost(JSON.stringify({ type: 'scan', productId: id.toUpperCase() }))).toEqual({ type: 'scan', productId: id.toUpperCase() });
  for (const productId of ['new', '', `${id}x`, id.slice(1), 3, null, undefined]) expect(parseWebToHost({ type: 'scan', productId })).toBeNull();
  expect(parseWebToHost({ type: 'scan' })).toBeNull();
});
