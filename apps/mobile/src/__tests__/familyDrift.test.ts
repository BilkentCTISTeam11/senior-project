import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as mobile from '../catalog/family';
// The web copy of the same rules (apps/web has no shared package for them). This test fails when the two diverge.
import * as web from '../../../web/src/catalog/family';

/** Every value of the API's `FamilyAxis` union, read from the generated client schema so a new axis (e.g. CV2-12g `MOUNT`) fails here. */
const SCHEMA = resolve(__dirname, '../../../../packages/api-client/src/schema.d.ts');
const schemaAxes = (): string[] => {
  const line = /FamilyAxis: ([^;\n]+);/.exec(readFileSync(SCHEMA, 'utf8'))?.[1];
  return line ? [...line.matchAll(/"([A-Z_]+)"/g)].map((match) => match[1]!) : [];
};

describe('mobile family rules match the web copy (drift guard)', () => {
  const axes = schemaAxes();
  const probes = [...axes, 'MOUNT', 'UNKNOWN', '', null, undefined];

  it('reads the axis union from the generated schema', () => {
    expect(axes.length).toBeGreaterThanOrEqual(8);
    expect(axes).toContain('COLOUR_MATERIAL_SIZE');
  });

  it('agrees on the picker allow-list, flags and heading keys for every axis (and for MOUNT, unknown, empty, null)', () => {
    for (const axis of probes) {
      expect(mobile.isPickerMember(axis as string)).toBe(web.isPickerMember(axis as string));
      expect(mobile.familyAxisFlags(axis as string)).toEqual(web.familyAxisFlags(axis as string));
      expect(mobile.familyHeadingKeys(axis as string)).toEqual(web.familyHeadingKeys(axis as string));
    }
  });

  it('treats every schema axis as a picker axis or lists it as a deliberate exception', () => {
    const NOT_PICKER: string[] = []; // CV2-12g: a MOUNT axis would be added here (and to neither allow-list) on purpose
    const unclassified = axes.filter((axis) => !mobile.isPickerMember(axis) && !NOT_PICKER.includes(axis));
    expect(unclassified).toEqual([]);
  });

  it('agrees on pickerMembers and familyIsEffective', () => {
    const members = probes.map((axis, id) => ({ axis: axis as string, id }));
    expect(mobile.pickerMembers(members)).toEqual(web.pickerMembers(members));
    for (const take of [0, 1, 2, 3, members.length]) {
      expect(mobile.familyIsEffective({ members: members.slice(0, take) })).toBe(web.familyIsEffective({ members: members.slice(0, take) }));
    }
    expect(mobile.familyIsEffective(null)).toBe(web.familyIsEffective(null));
  });

  it('agrees on trAblativeSuffix for 0-1200, every round number up to 1e9 and a spread of others', () => {
    const numbers = new Set<number>();
    for (let n = 0; n <= 1200; n += 1) numbers.add(n);
    for (let power = 3; power <= 9; power += 1) for (let lead = 1; lead <= 9; lead += 1) numbers.add(lead * 10 ** power);
    for (const n of [1650, 19800, 58900, 99900, 123456, 1_234_567, 999_999_999, 1e9, -40, 40.4, 40.6]) numbers.add(n);
    for (const n of numbers) expect(mobile.trAblativeSuffix(n)).toBe(web.trAblativeSuffix(n));
  });

  it('agrees on priceDelta over a range, including equal and rounding-equal prices', () => {
    for (let a = 0; a <= 1500; a += 150) for (let b = 0; b <= 1500; b += 150) expect(mobile.priceDelta(a, b)).toBe(web.priceDelta(a, b));
    expect(mobile.priceDelta(100.4, 100)).toBe(web.priceDelta(100.4, 100));
    expect(mobile.priceDelta(100.6, 100)).toBe(web.priceDelta(100.6, 100));
  });
});
