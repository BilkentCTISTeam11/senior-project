import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, emptyScene, type CapturedObject, type RoomDocument } from '@keyif/scene-schema';
import {
  CAPTURE_CHECK_THRESHOLDS,
  CAPTURE_RULES_VERSION,
  captureChecks,
  captureReport,
  captureStatus,
  type CaptureReport,
} from './captureChecks';
import { capturedPairOverlaps } from './capturedPairs';
import { ownerRoom } from './kitchenFromScan/ownerRoomBd1f.fixture';
import { validateScene } from './validation';

const room = (capturedObjects: CapturedObject[] = []): RoomDocument =>
  RoomDocumentSchema.parse({
    schemaVersion: 1,
    source: 'CAPTURE',
    originClass: 'A',
    floorPolygon: [
      [0, 0],
      [8, 0],
      [8, 8],
      [0, 8],
    ],
    ceilingHeight: 3,
    capturedObjects,
  });
const box = (id: string, category: string, extra: Partial<CapturedObject> = {}): CapturedObject => ({
  id,
  category,
  position: { x: 3, y: 0, z: 3 },
  width: 1,
  depth: 1,
  height: 1,
  rotationY: 0,
  visible: true,
  userCorrected: false,
  ...extra,
});
const overlaps = (r: RoomDocument) => captureChecks(r).items.filter((i) => i.code === 'OBJECT_OVERLAP');
const ids = (r: RoomDocument) => overlaps(r).map((i) => i.key.split(':').slice(2).join('+'));

describe('OBJECT_OVERLAP capture check (M9-1d C3)', () => {
  it('flags overlapping boxes as ASK on the smaller box, never REJECT, with numeric params', () => {
    const r = room([box('big', 'storage.cabinet', { width: 2, depth: 2 }), box('small', 'decor.plant', { width: 0.5, depth: 0.5 })]);
    const [check] = overlaps(r);
    expect(check).toMatchObject({
      code: 'OBJECT_OVERLAP',
      severity: 'ASK',
      target: { kind: 'object', id: 'small' },
      params: { otherIndex: 0, sharePct: 100 },
    });
    expect(captureStatus(captureChecks(r).items)).toBe('NEEDS_USER');
    expect(Object.values(check!.params).every((v) => typeof v === 'number')).toBe(true);
  });

  it('thresholds: share >= 25 % of the smaller footprint, vertical overlap > 5 cm', () => {
    const base = box('a', 'storage.cabinet');
    // a spans x 2.5..3.5; b is 0.5 wide, so its share inside a is (3.5 - (x - 0.25)) / 0.5.
    const at = (x: number, w = 0.5) => box('b', 'decor.plant', { width: w, depth: 1, position: { x, y: 0, z: 3 } });
    expect(ids(room([base, at(3.5)]))).toEqual(['a+b']); // 50 %
    expect(ids(room([base, at(3.625)]))).toEqual(['a+b']); // exactly 25 %
    expect(ids(room([base, at(3.65)]))).toEqual([]); // 20 %
    const up = (y: number) => box('b', 'decor.plant', { position: { x: 3, y, z: 3 } });
    expect(ids(room([base, up(0.95)]))).toEqual([]); // 5 cm inside: not more than 5 cm
    expect(ids(room([base, up(0.9)]))).toEqual(['a+b']); // 10 cm inside (8 cm or less is a contact)
    expect(CAPTURE_CHECK_THRESHOLDS).toMatchObject({ pairShareMin: 0.25, pairVerticalMin: 0.05, pairContactTolerance: 0.08, pairFlatTolerance: 0.1, pairDuplicateIou: 0.8, pairChairInsideMax: 0.9, pairMaxChecks: 8 });
  });

  it('exempts support contact, rugs and structure boxes; skips hidden boxes', () => {
    const table = box('table', 'tables.dining', { height: 0.75 });
    expect(ids(room([table, box('plant', 'decor.plant', { position: { x: 3, y: 0.75, z: 3 }, width: 0.3, depth: 0.3 })]))).toEqual([]);
    const plantAt = (y: number) => box('plant', 'decor.plant', { position: { x: 3, y, z: 3 }, width: 0.3, depth: 0.3 });
    expect(ids(room([table, plantAt(0.7)]))).toEqual([]); // 5 cm in
    expect(ids(room([table, plantAt(0.67)]))).toEqual([]); // 8 cm in: the contact tolerance (a TV on its unit is 5.2 cm in)
    expect(ids(room([table, plantAt(0.66)]))).toEqual(['plant+table']); // 9 cm in
    expect(ids(room([table, box('rug', 'textiles.rug', { height: 0.01, width: 3, depth: 3 })]))).toEqual([]);
    expect(ids(room([table, box('rug', 'textiles.rug', { height: 0.5 })]))).toEqual([]);
    expect(ids(room([table, box('wall', 'structure.bulkhead', { height: 2 })]))).toEqual([]);
    const sofa = box('sofa', 'seating.sofa');
    expect(ids(room([sofa, box('hidden', 'decor.plant', { visible: false })]))).toEqual([]);
    expect(ids(room([sofa, box('shown', 'decor.plant')]))).toEqual(['shown+sofa']);
  });

  it('exempts a wall-flat item resting on or just inside a lower box (within 10 cm), nothing else', () => {
    const console_ = box('console', 'storage.cabinet', { height: 1, depth: 0.5, position: { x: 3, y: 0, z: 3 } });
    const flat = (category: string, y: number) => box('flat', category, { width: 1, depth: 0.05, height: 1, position: { x: 3, y, z: 3 } });
    for (const category of ['decor.mirror', 'decor.wall_art', 'electronics.television']) {
      expect(ids(room([console_, flat(category, 0.92)]))).toEqual([]); // 8 cm inside
      expect(ids(room([console_, flat(category, 0.89)]))).toEqual(['console+flat']); // 11 cm inside
    }
    // Other categories get no flat exemption, however thin.
    expect(ids(room([console_, flat('decor.plant', 0.9)]))).toHaveLength(1);
    // The flat item must start above the lower box.
    const low = box('flat', 'decor.mirror', { position: { x: 3, y: 0, z: 3 }, width: 1, depth: 0.05, height: 1 });
    expect(ids(room([low, box('b', 'storage.cabinet', { height: 1, depth: 0.5, position: { x: 3, y: 0.05, z: 3 } })]))).toHaveLength(1);
  });

  it('rotated boxes use the real footprint, not the bounding box', () => {
    // Two 3 x 1 boxes crossing at +45 and -45 degrees overlap. A small box beside the rotated one does not, although
    // it sits inside its axis-aligned bounds; the same box along its long axis does.
    const long = (id: string, rotationY: number) =>
      box(id, id === 'a' ? 'storage.cabinet' : 'storage.bookcase', { width: 3, depth: 1, position: { x: 3, y: 0, z: 3 }, rotationY });
    const plant = (x: number, z: number) => box('b', 'decor.plant', { width: 0.4, depth: 0.4, position: { x, y: 0, z } });
    expect(ids(room([long('a', Math.PI / 4), long('c', -Math.PI / 4)]))).toEqual(['a+c']);
    expect(ids(room([long('a', Math.PI / 4), plant(3.8, 3.8)]))).toEqual([]);
    expect(ids(room([long('a', Math.PI / 4), plant(3.5, 2.5)]))).toEqual(['a+b']);
  });

  it('reports a same-category near-identical pair once as a duplicate', () => {
    const r = room([box('one', 'lighting.chandelier'), box('two', 'lighting.chandelier', { position: { x: 3.05, y: 0, z: 3 } })]);
    const items = overlaps(r);
    expect(items).toHaveLength(1);
    expect(items[0]!.params.duplicate).toBe(1);
    // Different categories at the same place are an ordinary overlap, not a duplicate.
    expect(overlaps(room([box('one', 'seating.sofa'), box('two', 'decor.plant')]))[0]!.params.duplicate).toBeUndefined();
    // Same category, IoU below 0.8: not a duplicate, a cluster of two.
    const near = overlaps(room([box('one', 'decor.plant'), box('two', 'decor.plant', { position: { x: 3.5, y: 0, z: 3 } })]));
    expect(near).toHaveLength(1);
    expect(near[0]!.params).toMatchObject({ count: 2, otherIndex: 1 });
    expect(near[0]!.params.duplicate).toBeUndefined();
  });

  it('a chair or stool against a table is exempt until the chair is more than 90 % inside the table', () => {
    const table = box('table', 'tables.dining', { width: 2, depth: 1, height: 0.75 });
    const chair = (z: number, category = 'seating.chair') => box('chair', category, { width: 0.5, depth: 0.6, height: 1.2, position: { x: 3, y: 0, z } });
    expect(ids(room([table, chair(2.7)]))).toEqual([]); // tucked in, backs out: 33 % inside
    expect(ids(room([table, chair(3)]))).toEqual(['chair+table']); // wholly inside the table box
    expect(ids(room([table, chair(2.7, 'seating.stool')]))).toEqual([]);
    expect(ids(room([table, chair(2.7, 'seating.sofa')]))).toEqual(['chair+table']); // only chairs and stools are tucked in
  });

  it('same-category overlaps are one check per cluster: first box, count and strongest share', () => {
    const lamp = (id: string, x: number) => box(id, 'lighting.chandelier', { width: 1, depth: 1, position: { x, y: 0, z: 3 } });
    // a-b and b-c overlap, a-c does not: one cluster of three; d is far away.
    const r = room([lamp('a', 2), lamp('b', 2.5), lamp('c', 3), lamp('d', 6)]);
    const items = overlaps(r);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ severity: 'ASK', target: { kind: 'object', id: 'a' }, key: 'OBJECT_OVERLAP:object:a:cluster', params: { count: 3, otherIndex: 1, sharePct: 50 } });
    // A different-category pair stays its own check.
    expect(overlaps(room([lamp('a', 2), lamp('b', 2.5), box('s', 'seating.sofa', { position: { x: 2, y: 0, z: 3 } })]))).toHaveLength(3);
  });

  it('lists at most 8 questions, strongest overlap first, and summarises the rest in one INFO', () => {
    // Ten cabinet/plant pairs in two columns; pair i shares (30 + 5 i) % of the plant's footprint with its cabinet.
    const objects = Array.from({ length: 10 }, (_, i) => {
      const x = 1 + (i % 2) * 4;
      const z = 1 + Math.floor(i / 2) * 1.5;
      const share = 0.3 + 0.05 * i;
      return [
        box(`cab${i}`, 'storage.cabinet', { width: 1, depth: 1, position: { x, y: 0, z } }),
        box(`plant${i}`, 'decor.plant', { width: 0.5, depth: 0.5, position: { x: x + 0.5 + 0.25 - share * 0.5, y: 0, z } }),
      ];
    }).flat();
    const wide = room(objects);
    const report = captureChecks(wide);
    const asks = report.items.filter((i) => i.code === 'OBJECT_OVERLAP');
    expect(asks).toHaveLength(8);
    const shares = asks.map((i) => i.params.sharePct!);
    expect([...shares].sort((x, y) => y - x)).toEqual(shares);
    const more = report.items.filter((i) => i.code === 'OBJECT_OVERLAP_MORE');
    expect(more).toEqual([expect.objectContaining({ severity: 'INFO', target: { kind: 'room' }, params: { count: 2 }, key: 'OBJECT_OVERLAP_MORE:room:room' })]);
    // Exactly 8: no summary. The editor advisory is not capped.
    expect(captureChecks(room(objects.slice(0, 16))).items.some((i) => i.code === 'OBJECT_OVERLAP_MORE')).toBe(false);
    expect(validateScene(wide, emptyScene('room'), new Map()).issues.filter((i) => i.code === 'CAPTURED_PAIR_OVERLAP')).toHaveLength(10);
  });

  it('one box overlapping two others gives two checks with distinct keys', () => {
    const r = room([
      box('mirror', 'decor.mirror', { width: 3, depth: 0.05, height: 1.4, position: { x: 3, y: 1, z: 3 } }),
      box('ac', 'climate.air_conditioner', { width: 0.9, depth: 0.3, height: 0.3, position: { x: 2, y: 1.5, z: 3 } }),
      box('shelf', 'storage.cabinet', { width: 0.9, depth: 0.3, height: 1.5, position: { x: 4, y: 0, z: 3 } }),
    ]);
    const items = overlaps(r);
    expect(items.map((i) => i.key).sort()).toEqual(['OBJECT_OVERLAP:object:ac:mirror', 'OBJECT_OVERLAP:object:mirror:shelf']);
    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
  });

  it('rules version 2; a confirmation survives unchanged geometry and a v1 report, and a moved box asks again', () => {
    expect(CAPTURE_RULES_VERSION).toBe(2);
    const r = room([box('sofa', 'seating.sofa'), box('plant', 'decor.plant')]);
    const first = captureChecks(r, null, '2026-11-09T10:00:00.000Z');
    expect(first.rulesVersion).toBe(2);
    const key = first.items.find((i) => i.code === 'OBJECT_OVERLAP')!.key;
    const confirmed: CaptureReport = {
      ...first,
      items: first.items.map((i) => (i.key === key ? { ...i, confirmedAt: '2026-11-09T10:05:00.000Z' } : i)),
    };
    // A stored v1 report: the confirmed unrelated ceiling question keeps its confirmation, and the old report has no pair yet.
    const tall = { ...r, ceilingHeight: 2 };
    const v1: CaptureReport = {
      ...captureChecks({ ...tall, capturedObjects: [] }),
      rulesVersion: 1,
    };
    const v1Confirmed: CaptureReport = { ...v1, items: v1.items.map((i) => ({ ...i, confirmedAt: '2026-11-08T09:00:00.000Z' })) };
    const upgraded = captureChecks(tall, v1Confirmed);
    expect(upgraded.rulesVersion).toBe(2);
    expect(upgraded.items.find((i) => i.code === 'CEILING_HEIGHT')!.confirmedAt).toBe('2026-11-08T09:00:00.000Z');
    expect(upgraded.items.find((i) => i.code === 'OBJECT_OVERLAP')!.confirmedAt).toBeUndefined();
    expect(captureStatus(upgraded.items)).toBe('NEEDS_USER');
    // Same geometry: confirmed stays confirmed. Moved box: new fingerprint, asked again.
    expect(captureChecks(r, confirmed).items.find((i) => i.key === key)!.confirmedAt).toBe('2026-11-09T10:05:00.000Z');
    const moved = room([box('sofa', 'seating.sofa'), box('plant', 'decor.plant', { position: { x: 3.2, y: 0, z: 3 } })]);
    expect(captureChecks(moved, confirmed).items.find((i) => i.key === key)!.confirmedAt).toBeUndefined();
    expect(captureReport(first.items, confirmed).items.find((i) => i.key === key)!.confirmedAt).toBeDefined();
  });
});

/** Every pair the rule finds on the owner's room (64 visible boxes), sorted ids. The editor advisory shows all of them. */
const OWNER_PAIRS: string[] = [
  '08017b23+d779b7b3',
  '09e17de1+37ccc975',
  '09e17de1+64f101c1',
  '1979eaac+852aa2f6',
  '1db8c703+719baada',
  '1db8c703+a5162ba4',
  '1fbfc9e4+e2073dbd',
  '2dc51502+5ef713ba',
  '4235da46+a57e40bb',
  '4d7a6fb0+620bd042',
  '4d7a6fb0+ae967e07',
  '58c8a757+7b06b211',
  '719baada+a5162ba4',
  '719baada+d779b7b3',
  '73262603+7b06b211',
  '7b06b211+ecf05882',
  '852aa2f6+acf05637',
  '8b2c0d7b+d9491a8a',
  '99100dff+db4ee959',
  '99100dff+e2073dbd',
  'a5162ba4+d779b7b3',
  'db4ee959+e2073dbd',
];

describe('owner room 01a1bd1f', () => {
  const objects = ownerRoom().capturedObjects;
  const pairs = capturedPairOverlaps(objects).map((p) => [objects[p.small]!.id, objects[p.other]!.id].sort().join('+'));
  const has = (a: string, b: string) => pairs.includes([a, b].sort().join('+'));

  it('flags the pairs the rule covers', () => {
    expect(has('1979eaac', '852aa2f6')).toBe(true); // plant inside the TV cabinet
    expect(has('d9491a8a', '8b2c0d7b')).toBe(true); // 2.15 m mirror over the AC
    expect(has('2dc51502', '5ef713ba')).toBe(true); // curtain box over the bookcase
  });

  it('exempts the TV on its unit (support contact within 8 cm: it is 5.2 cm inside)', () => {
    expect(has('a639a1a9', '852aa2f6')).toBe(false);
  });

  it('chairs tucked under the dining table are no longer reported', () => {
    expect(pairs.some((p) => p.includes('f156c3df'))).toBe(false);
  });

  it('mirror over the console: its bottom is 25.7 cm inside the 1.30 m console, beyond the 10 cm flat tolerance, so it is flagged', () => {
    expect(has('719baada', 'a5162ba4')).toBe(true);
  });

  it('mirror d9491a8a / plant ae967e07 is exempt (mirror bottom 5.6 cm inside the plant top); plant 019bdcef / tall cabinet is 20.5 % < 25 %', () => {
    expect(has('d9491a8a', 'ae967e07')).toBe(false);
    expect(has('019bdcef', 'aad23b5f')).toBe(false);
  });

  it('the complete pair set is pinned (any rule change is deliberate)', () => {
    expect(pairs.sort()).toEqual(OWNER_PAIRS);
  });

  it('the capture check lists 8 questions (19 groups: the chandelier chain is one cluster), 11 more in one INFO', () => {
    const report = captureChecks(ownerRoom());
    const items = report.items.filter((i) => i.code === 'OBJECT_OVERLAP');
    expect(items).toHaveLength(8);
    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
    expect(items.every((i) => i.severity === 'ASK')).toBe(true);
    expect(report.items.find((i) => i.code === 'OBJECT_OVERLAP_MORE')).toMatchObject({ severity: 'INFO', params: { count: 11 } });
    expect(captureStatus(report.items)).toBe('NEEDS_USER');
  });
});

describe('CAPTURED_PAIR_OVERLAP editor advisory', () => {
  const r = room([box('sofa', 'seating.sofa'), box('plant', 'decor.plant', { width: 0.4, depth: 0.4 })]);
  const pair = (scene = emptyScene('room'), room_ = r) =>
    validateScene(room_, scene, new Map()).issues.filter((i) => i.code === 'CAPTURED_PAIR_OVERLAP');

  it('warns, never blocks, and names no placed item', () => {
    const [issue] = pair();
    expect(issue).toMatchObject({ severity: 'WARNING', itemIds: [], details: { key: 'plant:sofa', a: 'plant', b: 'sofa', sharePct: 100, nameEnA: 'Plant', nameTrA: expect.any(String) } });
    expect(validateScene(r, emptyScene('room'), new Map()).ok).toBe(true);
  });

  it('a moved box that clears the other drops the warning; hidden and replaced boxes drop it too', () => {
    const edits = (e: object) => ({ ...emptyScene('room'), capturedEdits: [{ capturedId: 'plant', ...e }] }) as never;
    const movable = room([box('sofa', 'seating.sofa'), box('plant', 'decor.plant', { width: 0.4, depth: 0.4 })]);
    expect(pair(edits({ hidden: true }), movable)).toHaveLength(0);
    expect(pair(edits({ move: { dx: 3, dz: 0, dRotationY: 0 } }), movable)).toHaveLength(0);
    expect(pair(edits({ move: { dx: 0.1, dz: 0, dRotationY: 0 } }), movable)).toHaveLength(1);
    expect(pair(emptyScene('room'), room([box('sofa', 'seating.sofa'), box('plant', 'decor.plant', { visible: false })]))).toHaveLength(0);
  });
});
