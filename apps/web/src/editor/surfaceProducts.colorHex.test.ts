import { emptyScene } from '@keyif/scene-schema';
import { expect, it } from 'vitest';
import { materialByKey } from './materials';
import { ceilingColorOf, refColorOf, wallBodyColorOf } from './surfaceProducts';

/** LV-8 ADR-1 1a: a free colour wins over the library key in the solid colours; without it nothing changes. */
it('refColorOf: colorHex wins, else the key colour', () => {
  expect(refColorOf({ key: 'wall/paint-white', colorHex: '#336699' })).toBe('#336699');
  expect(refColorOf({ key: 'wall/paint-white' })).toBe(materialByKey('wall/paint-white').color);
});

it('wall body and ceiling colours follow the colour; plain scenes are unchanged', () => {
  const plain = emptyScene('r');
  const coloured = {
    ...plain,
    defaultWall: { key: 'wall/paint-white', colorHex: '#336699' },
    walls: [{ wallIndex: 1, material: { key: 'wall/paint-white', colorHex: '#aa0000' } }],
    ceiling: { key: 'ceiling/white', colorHex: '#00aa00' },
  };
  expect(wallBodyColorOf(coloured, {}, 0)).toBe('#336699');
  expect(wallBodyColorOf(coloured, {}, 1)).toBe('#aa0000');
  expect(ceilingColorOf(coloured, {})).toBe('#00aa00');
  expect(wallBodyColorOf(plain, {}, 0)).toBe(materialByKey(plain.defaultWall.key).color);
});
