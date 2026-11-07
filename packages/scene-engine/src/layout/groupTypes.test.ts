import { describe, expect, it } from 'vitest';
import { groupTypesOf } from './groups';

describe('AI-17b groupTypesOf', () => {
  it('reads the detectGroups tables per category slug', () => {
    expect(groupTypesOf('kanepe')).toEqual([{ type: 'seating', role: 'anchor' }]);
    expect(groupTypesOf('koltuk')).toEqual([{ type: 'seating', role: 'armchair' }]);
    expect(groupTypesOf('puf')).toEqual([{ type: 'seating', role: 'armchair' }]);
    expect(groupTypesOf('sehpa')).toEqual([{ type: 'seating', role: 'coffee' }]);
    expect(groupTypesOf('tv-unitesi')).toEqual([{ type: 'seating', role: 'focal' }]);
    expect(groupTypesOf('televizyon')).toEqual([{ type: 'seating', role: 'focal' }]);
    expect(groupTypesOf('yan-sehpa')).toEqual([{ type: 'seating', role: 'side' }]);
    expect(groupTypesOf('yemek-masasi')).toEqual([{ type: 'dining', role: 'anchor' }]);
    expect(groupTypesOf('toplanti-masasi')).toEqual([{ type: 'dining', role: 'anchor' }]);
    expect(groupTypesOf('sandalye')).toEqual([{ type: 'dining', role: 'seat' }, { type: 'desk', role: 'seat' }]);
    expect(groupTypesOf('misafir-sandalyesi')).toEqual([{ type: 'dining', role: 'seat' }, { type: 'desk', role: 'seat' }]);
    expect(groupTypesOf('calisma-masasi')).toEqual([{ type: 'desk', role: 'anchor' }]);
    for (const bed of ['yatak', 'ranza', 'cocuk-karyolasi', 'besik']) expect(groupTypesOf(bed)).toEqual([{ type: 'bed', role: 'anchor' }]);
    expect(groupTypesOf('komodin')).toEqual([{ type: 'bed', role: 'nightstand' }]);
    expect(groupTypesOf('hali')).toEqual([{ type: 'seating', role: 'rug' }, { type: 'dining', role: 'rug' }, { type: 'bed', role: 'rug' }]);
    expect(groupTypesOf('avize-sarkit')).toEqual([{ type: 'seating', role: 'pendant' }, { type: 'dining', role: 'pendant' }]);
    expect(groupTypesOf('lambader')).toEqual([]);
    expect(groupTypesOf('gardirop')).toEqual([]);
    expect(groupTypesOf('unknown-slug')).toEqual([]);
  });
});
