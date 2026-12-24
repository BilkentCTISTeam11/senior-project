import { expect, it } from 'vitest';
import { setContents } from './setContents';

it('OC-42: one line per product in the set order, repeats counted', () => {
  const m = (id: string, offsetX: number) => ({ offsetX, product: { id } });
  expect(setContents([m('module', 0), m('cushion', 1), m('chair', 2), m('cushion', 3)]).map((l) => [l.member.product.id, l.member.offsetX, l.count]))
    .toEqual([['module', 0, 1], ['cushion', 1, 2], ['chair', 2, 1]]);
  expect(setContents([])).toEqual([]);
});
