import { DetectionSummarySchema } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { jsonbTextBytes, resolveDetectionSummary } from './detection-summary';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const obj = (id: string, rawCategory: string | undefined, over: Record<string, unknown> = {}) => ({ id, rawCategory, visible: true, width: 1, depth: 0.5, ...over });
const objects = [obj('sofa-id', 'sofa', { width: 2, depth: 0.9 }), obj('table-id', 'table'), obj('door-id', undefined)];
const row = (cls: string, key: string, items: unknown[], count = items.length) => ({ cls, key, count, approx: false, items });
const input = (lane: unknown[]) => ({ version: 1, lane });
const item = (n: number, over: Record<string, unknown> = {}) => ({ id: uuid(n), size: [0.4, 0.4], ...over });

describe('resolveDetectionSummary (M9-4 P3)', () => {
  it('resolves carrierIndex to the created object id and keeps the carrier-local offset', () => {
    const r = resolveDetectionSummary(input([row('cushion', 'textiles.cushion', [item(1, { carrierIndex: 0, local: [0.5, 0.1] })])]), objects, 3);
    expect(r).toMatchObject({ linked: 1, unlinked: 0 });
    if ('reason' in r) throw new Error(r.reason);
    expect(r.summary.lane[0]!.items[0]).toEqual({ id: uuid(1), size: [0.4, 0.4], carrierId: 'sofa-id', local: [0.5, 0.1] });
    expect(DetectionSummarySchema.safeParse(JSON.parse(r.json)).success).toBe(true);
    expect(r.json).not.toContain('carrierIndex');
  });

  it('accepts the phone\'s full class limits: six cushions and six decorations are valid', () => {
    const six = (base: number, over: Record<string, unknown> = {}) => Array.from({ length: 6 }, (_, i) => item(base + i, over));
    const r = resolveDetectionSummary(input([row('cushion', 'textiles.cushion', six(1)), row('decoration', 'decor', six(10))]), objects, 3);
    expect('reason' in r).toBe(false);
  });

  it('drops a carrier (and its offset) when the object is hidden, the category is wrong for the class, or the offset is off the footprint', () => {
    const cases: Array<[string, unknown, typeof objects]> = [
      ['hidden carrier', item(1, { carrierIndex: 0, local: [0, 0] }), [{ ...objects[0]!, visible: false }, objects[1]!, objects[2]!]],
      ['a table under a cushion', item(1, { carrierIndex: 1, local: [0, 0] }), objects],
      ['a sofa under a decoration is for the decoration row', item(1, { carrierIndex: 0, local: [0, 0] }), objects],
      ['no rawCategory', item(1, { carrierIndex: 2, local: [0, 0] }), objects],
      ['index past the payload', item(1, { carrierIndex: 9, local: [0, 0] }), objects],
    ];
    for (const [name, it, objs] of cases) {
      const cls = name.includes('decoration') ? 'decoration' : 'cushion';
      const key = cls === 'cushion' ? 'textiles.cushion' : 'decor';
      const r = resolveDetectionSummary(input([row(cls, key, [it])]), objs, 3);
      if ('reason' in r) throw new Error(`${name}: ${r.reason}`);
      expect(r.summary.lane[0]!.items[0], name).toEqual({ id: uuid(1), size: [0.4, 0.4] });
      expect(r.unlinked, name).toBe(1);
    }
    // 2 m sofa: half 1.0 + 0.15 overhang is fine, 1.2 is not; depth 0.9: half 0.45 + 0.15.
    const edge = (local: [number, number]) => resolveDetectionSummary(input([row('cushion', 'textiles.cushion', [item(1, { carrierIndex: 0, local })])]), objects, 3);
    expect((edge([1.15, 0.6]) as { linked: number }).linked).toBe(1);
    expect((edge([1.2, 0]) as { linked: number }).linked).toBe(0);
    expect((edge([0, 0.61]) as { linked: number }).linked).toBe(0);
  });

  it('a table-top class links to table and storage carriers, a cushion also to bed and chair', () => {
    const objs = [obj('bed', 'bed'), obj('storage', 'storage'), obj('chair', 'chair')];
    const r = resolveDetectionSummary(input([row('cushion', 'textiles.cushion', [item(1, { carrierIndex: 0 }), item(2, { carrierIndex: 2 })]), row('table_lamp', 'lighting.table_lamp', [item(3, { carrierIndex: 1 })])]), objs, 3);
    expect(r).toMatchObject({ linked: 3, unlinked: 0 });
  });

  it('a carrier a class does not allow never links (a microwave on a bed)', () => {
    const r = resolveDetectionSummary(input([row('microwave', 'appliances.microwave', [item(2, { carrierIndex: 0 })])]), objects, 3);
    expect(r).toMatchObject({ linked: 0, unlinked: 1 });
  });

  it('S3: only candidate-class rows with items are stored (no hob, trash can, box, camera, detector, no count-only row), and no count or approx', () => {
    const r = resolveDetectionSummary(input([
      row('cushion', 'textiles.cushion', [item(1)], 4), row('table_lamp', 'lighting.table_lamp', [], 2), row('hob', 'appliances.hob', [item(2)]), row('trash_can', 'decor', [item(3)]),
      row('box', 'decor', [item(4)]), row('security_camera', 'electronics', [item(5)]), row('smoke_detector', 'electronics', [item(6)]), row('microwave', 'appliances.microwave', [item(7)]),
    ]), objects, 3);
    if ('reason' in r) throw new Error(r.reason);
    expect(r.summary.lane).toEqual([
      { cls: 'cushion', key: 'textiles.cushion', items: [{ id: uuid(1), size: [0.4, 0.4] }] },
      { cls: 'microwave', key: 'appliances.microwave', items: [{ id: uuid(7), size: [0.4, 0.4] }] },
    ]);
    expect(r.json).not.toMatch(/count|approx|hob|trash|smoke|camera/);
    // nothing usable left: dropped with its own reason, never stored as an empty summary
    expect(resolveDetectionSummary(input([row('hob', 'appliances.hob', [item(1)]), row('cushion', 'textiles.cushion', [], 3)]), objects, 3)).toEqual({ reason: 'no_items' });
    expect(resolveDetectionSummary(input([]), objects, 3)).toEqual({ reason: 'no_items' });
  });

  it('N2: item ids are stored in lowercase', () => {
    const r = resolveDetectionSummary(input([row('cushion', 'textiles.cushion', [{ id: uuid(1).replace(/0/g, 'A'), size: [0.4, 0.4] }])]), objects, 3);
    if ('reason' in r) throw new Error(r.reason);
    expect(r.summary.lane[0]!.items[0]!.id).toBe(uuid(1).replace(/0/g, 'a'));
    expect(r.json).not.toMatch(/[A-F]/);
  });

  it('N1: an inherited member name is not a lane class (malformed, never a lookup into Object.prototype)', () => {
    for (const cls of ['constructor', '__proto__', 'toString']) expect(resolveDetectionSummary(input([row(cls, 'decor', [item(1)])]), objects, 3)).toEqual({ reason: 'malformed' });
  });

  it('rounds sizes and offsets to millimetres', () => {
    const r = resolveDetectionSummary(input([row('cushion', 'textiles.cushion', [item(1, { size: [0.40049, 0.399501], carrierIndex: 0, local: [0.123456, -0.0004] })])]), objects, 3);
    if ('reason' in r) throw new Error(r.reason);
    expect(r.summary.lane[0]!.items[0]).toMatchObject({ size: [0.4, 0.4], local: [0.123, 0] });
  });

  it('refuses malformed input with a reason, never throws', () => {
    const bad: unknown[] = [
      null, 'x', 1, {}, { version: 2, lane: [] }, input([row('cushion', 'wrong.key', [])]), input([row('nope', 'decor', [])]),
      input([row('cushion', 'textiles.cushion', Array.from({ length: 7 }, (_, i) => item(i + 1)))]), // over the class limit
      input([row('cushion', 'textiles.cushion', [item(1, { extra: 1 })])]), // unknown key
      input([row('cushion', 'textiles.cushion', [{ id: 'not-a-uuid', size: [0.4, 0.4] }])]),
      input([row('cushion', 'textiles.cushion', [item(1, { size: [0, 0.4] })])]),
      input([row('cushion', 'textiles.cushion', [item(1, { size: [11, 0.4] })])]),
      input([row('cushion', 'textiles.cushion', [item(1, { carrierIndex: 150 })])]),
      input([row('cushion', 'textiles.cushion', []), row('cushion', 'textiles.cushion', [])]), // duplicate class
      input(Array.from({ length: 13 }, () => row('cushion', 'textiles.cushion', []))),
    ];
    for (const b of bad) expect(resolveDetectionSummary(b, objects, 3)).toEqual({ reason: 'malformed' });
  });

  it('refuses a total of more than 30 items', () => {
    const lane = [
      row('cushion', 'textiles.cushion', Array.from({ length: 6 }, (_, i) => item(i + 1))), row('decoration', 'decor', Array.from({ length: 6 }, (_, i) => item(i + 10))),
      row('table_lamp', 'lighting.table_lamp', Array.from({ length: 4 }, (_, i) => item(i + 20))), row('small_appliance', 'appliances.small', Array.from({ length: 3 }, (_, i) => item(i + 30))),
      row('trash_can', 'decor', [item(40), item(41)]), row('box', 'decor', [item(42), item(43), item(44)]), row('security_camera', 'electronics', [item(45), item(46)]),
      row('smoke_detector', 'electronics', [item(47), item(48)]), row('microwave', 'appliances.microwave', [item(49)]), row('hob', 'appliances.hob', [item(50)]),
    ]; // 6+6+4+3+2+3+2+2+1+1 = 30: valid
    expect('reason' in resolveDetectionSummary(input(lane), objects, 3)).toBe(false);
  });

  it('drops the summary when the created objects do not match the payload (the carrier indexes would point at the wrong object)', () => {
    expect(resolveDetectionSummary(input([row('cushion', 'textiles.cushion', [item(1, { carrierIndex: 0 })])]), objects.slice(0, 2), 3)).toEqual({ reason: 'index_mismatch' });
  });

  it('a size that rounds to zero millimetres drops that item only, and counts it; the rest of the summary is stored', () => {
    const r = resolveDetectionSummary(input([row('cushion', 'textiles.cushion', [item(1, { size: [0.0004, 0.4] }), item(2, { size: [0.4, 0.0004] }), item(3)], 3), row('table_lamp', 'lighting.table_lamp', [item(4)])]), objects, 3);
    if ('reason' in r) throw new Error(r.reason);
    expect(r.droppedItems).toBe(2);
    expect(r.summary.lane[0]).toMatchObject({ items: [{ id: uuid(3) }] });
    expect(r.summary.lane[1]!.items).toHaveLength(1);
    expect(DetectionSummarySchema.safeParse(r.summary).success).toBe(true);
    // all items of a row gone: the row goes too (S3); a summary left empty is dropped
    const rest = resolveDetectionSummary(input([row('cushion', 'textiles.cushion', [item(1, { size: [0.0004, 0.4] })]), row('table_lamp', 'lighting.table_lamp', [item(2)])]), objects, 3);
    if ('reason' in rest) throw new Error(rest.reason);
    expect(rest.summary.lane.map((l) => l.cls)).toEqual(['table_lamp']);
    expect(resolveDetectionSummary(input([row('cushion', 'textiles.cushion', [item(1, { size: [0.0004, 0.4] })])]), objects, 3)).toEqual({ reason: 'no_items' });
    expect(resolveDetectionSummary(input([row('cushion', 'textiles.cushion', [item(1)])]), objects, 3)).toMatchObject({ droppedItems: 0 });
  });

  it('a repeated item id is malformed (the shared schema refuses it)', () => {
    expect(resolveDetectionSummary(input([row('cushion', 'textiles.cushion', [item(1), item(1)])]), objects, 3)).toEqual({ reason: 'malformed' });
  });

  it('too_large: the stored text over the byte limit is dropped (the limit is a parameter here; the real maximum is about 6 KB)', () => {
    const lane = input([row('cushion', 'textiles.cushion', [item(1, { carrierIndex: 0, local: [0.1, 0.1] })])]);
    const fits = resolveDetectionSummary(lane, objects, 3);
    if ('reason' in fits) throw new Error(fits.reason);
    const size = jsonbTextBytes(fits.json);
    expect(resolveDetectionSummary(lane, objects, 3, size)).toMatchObject({ linked: 1 });
    expect(resolveDetectionSummary(lane, objects, 3, size - 1)).toEqual({ reason: 'too_large' });
  });

  it('measures the jsonb text form, which adds a space after every colon and comma', () => {
    expect(jsonbTextBytes('{"a":1,"b":[1,2]}')).toBe('{"a": 1, "b": [1, 2]}'.length);
  });

  it('the largest valid summary stays under the 16 KB column limit in jsonb text form', () => {
    const lane = [
      row('cushion', 'textiles.cushion', Array.from({ length: 6 }, (_, i) => item(i + 1, { carrierIndex: 0, local: [0.123, 0.123] }))), row('decoration', 'decor', Array.from({ length: 6 }, (_, i) => item(i + 10, { carrierIndex: 1, local: [-0.123, 0.123] }))),
      row('table_lamp', 'lighting.table_lamp', Array.from({ length: 4 }, (_, i) => item(i + 20, { carrierIndex: 1, local: [0.1, 0.1] }))), row('small_appliance', 'appliances.small', Array.from({ length: 3 }, (_, i) => item(i + 30, { carrierIndex: 1, local: [0.1, 0.1] }))),
      row('trash_can', 'decor', [item(40), item(41)]), row('box', 'decor', [item(42), item(43), item(44)]), row('security_camera', 'electronics', [item(45), item(46)]),
      row('smoke_detector', 'electronics', [item(47), item(48)]), row('microwave', 'appliances.microwave', [item(49, { carrierIndex: 1, local: [0, 0] })]), row('hob', 'appliances.hob', [item(50)]),
    ];
    const objs = [obj('0a1b2c3d-0000-4000-8000-000000000001', 'sofa', { width: 2, depth: 2 }), obj('0a1b2c3d-0000-4000-8000-000000000002', 'table', { width: 2, depth: 2 })];
    const r = resolveDetectionSummary(input(lane), objs, 2);
    if ('reason' in r) throw new Error(r.reason);
    expect(jsonbTextBytes(r.json)).toBeLessThan(16_384);
  });
});
