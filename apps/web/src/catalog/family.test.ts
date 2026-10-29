import { describe, expect, it } from 'vitest';
import {
  familyAxisFlags,
  familyHeadingKeys,
  familyIsEffective,
  isPickerMember,
  pickerMembers,
  priceDelta,
  trAblativeSuffix,
} from './family';

describe('family helpers (CV2-05v-3a)', () => {
  it('isPickerMember is an allow-list of the eight picker axes', () => {
    for (const axis of [
      'COLOUR',
      'SIZE',
      'COLOUR_SIZE',
      'MATERIAL',
      'COLOUR_MATERIAL',
      'MATERIAL_SIZE',
      'COLOUR_MATERIAL_SIZE',
      'OTHER',
    ])
      expect(isPickerMember(axis), axis).toBe(true);
    // a future MOUNT (CV2-12g), an unknown axis and a missing one all fail closed
    for (const axis of ['MOUNT', 'WHATEVER', '', null, undefined])
      expect(isPickerMember(axis as string)).toBe(false);
  });

  it('keeps only picker members, in the API order', () => {
    const members = [
      { axis: 'COLOUR', id: 1 },
      { axis: 'MOUNT', id: 2 },
      { axis: 'SIZE', id: 3 },
    ];
    expect(pickerMembers(members).map((m) => m.id)).toEqual([1, 3]);
    expect(familyIsEffective({ members })).toBe(true);
    expect(familyIsEffective({ members: [members[0]!, members[1]!] })).toBe(false);
    expect(familyIsEffective(null)).toBe(false);
  });

  it('derives the flags and the heading keys for all eight axes (fixed order colour, material, size)', () => {
    const cases: [string, string[]][] = [
      ['COLOUR', ['colour']],
      ['MATERIAL', ['material']],
      ['SIZE', ['size']],
      ['COLOUR_SIZE', ['colour', 'size']],
      ['COLOUR_MATERIAL', ['colour', 'material']],
      ['MATERIAL_SIZE', ['material', 'size']],
      ['COLOUR_MATERIAL_SIZE', ['colour', 'material', 'size']],
      ['OTHER', ['options']],
    ];
    for (const [axis, parts] of cases)
      expect(familyHeadingKeys(axis), axis).toEqual(parts.map((p) => `catalog.family.${p}`));
    expect(familyAxisFlags('MATERIAL_SIZE')).toEqual({ colour: false, material: true, size: true });
  });

  it('shows a price delta only when the prices differ', () => {
    expect(priceDelta(1500, 1500)).toBeNull();
    expect(priceDelta(2500, 1000)).toBe(1500);
    expect(priceDelta(900, 1000)).toBe(-100);
  });

  it('picks the Turkish ablative suffix from the last spoken word', () => {
    const cases: [number, string][] = [
      [58900, 'den'], // yüz
      [19800, 'den'],
      [1650, 'den'], // elli
      [1000, 'den'], // bin
      [10, 'dan'], // on
      [20, 'den'], // yirmi
      [40, 'tan'], // kırk
      [70, 'ten'], // yetmiş
      [3, 'ten'], // üç
      [6, 'dan'], // altı
      [9, 'dan'], // dokuz
      [1_000_000, 'dan'], // milyon
    ];
    for (const [n, suffix] of cases) expect(trAblativeSuffix(n), String(n)).toBe(suffix);
  });
});
