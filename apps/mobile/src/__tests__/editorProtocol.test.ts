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
