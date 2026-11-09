import { parseHostToWeb, parseWebToHost } from '../editor/protocol';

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
