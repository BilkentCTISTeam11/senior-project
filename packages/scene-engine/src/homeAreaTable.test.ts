import pc from 'polygon-clipping';
import { describe, expect, it } from 'vitest';
import type { RoomStructure, RoomZone, Vec2 } from '@keyif/scene-schema';
import type { DollhouseInput, DollhouseSpace } from './homeDollhouse';
import { areaTableToCsv, homeAreaTable, type AreaTable, type AreaTableRow } from './homeAreaTable';
import { LEVELS, STRAIGHT, rect, space, stairConn } from './roomStairTestKit';

/**
 * P3-8c §4: an overlapping floor is counted once, in the larger room. Layouts are axis-aligned on a 0.1 m grid, so every area
 * is an exact multiple of 0.01 m² and the table must equal the union of the floors.
 */

const home = (spaces: DollhouseSpace[]): DollhouseInput =>
  ({ levels: [{ ...LEVELS[0]!, name: 'Zemin' }, { ...LEVELS[1]!, name: 'Birinci kat' }], spaces, connections: [] }) as unknown as DollhouseInput;
const at = (id: string, w: number, d: number, x: number, z: number, over: Partial<DollhouseSpace> = {}) =>
  space(id, 'L0', { x, z, ...over, room: { name: id, floorPolygon: rect(w, d), ...(over.room ?? {}) } });
// The space id is the room name, so the tie-break on equal areas ("A" before "B") is stated by the name.
const rowOf = (t: AreaTable, id: string): AreaTableRow => t.rows.find((r) => r.name === id)!;
const sub = (t: AreaTable, key: string) => t.groups.find((g) => g.key === key)!.subtotal;
const OVERLAP_NOTE = 'Üst üste binen alanlar toplamda bir kez sayılmıştır';

/** Union area of the floors of `spaces` (home frame, no rotation), computed independently with the clipping library. */
function unionArea(spaces: readonly DollhouseSpace[]): number {
  const polys = spaces.map((s) => [[s.room.floorPolygon.map(([x, z]) => [x + s.x, z + s.z] as Vec2)]] as unknown as Parameters<typeof pc.union>[0]);
  if (polys.length === 0) return 0;
  const u = pc.union(polys[0]!, ...polys.slice(1));
  let a = 0;
  for (const poly of u) poly.forEach((r, i) => { let s = 0; r.forEach((p, k) => { const q = r[(k + 1) % r.length]!; s += p[0] * q[1] - q[0] * p[1]; }); a += (i === 0 ? 1 : -1) * Math.abs(s) / 2; });
  return a;
}

describe('overlapping rooms are counted once', () => {
  it('case A: a stair hall scanned 7 cm out of a corridor adds only the part outside the corridor', () => {
    const spaces = [
      at('Koridor', 5, 3, 0, 0, { kind: 'CORRIDOR' }),
      at('Hol', 2.99, 1.64, 2.08, 0.5, { kind: 'STAIR_HALL' }),
    ];
    const t = homeAreaTable(home(spaces));
    const corridor = rowOf(t, 'Koridor'), hall = rowOf(t, 'Hol');
    expect(corridor.netArea).toBe(15);
    expect(hall.netArea).toBe(4.9);
    expect(corridor.overlapArea).toBe(0);
    expect(corridor.countedArea).toBe(15);
    // 2.92 x 1.64 = 4.7888 inside the corridor; 0.07 x 1.64 = 0.1148 sticks out.
    expect(hall.overlapArea).toBe(4.79);
    expect(hall.countedArea).toBe(0.11);
    expect(hall.nested).toBe(false);
    expect(hall.notes).toContain('üst üste biniyor: 4,79 m² toplamda bir kez sayıldı');
    expect(sub(t, 'INDOOR')).toBe(15);
    expect(sub(t, 'CIRCULATION')).toBeCloseTo(0.11, 9);
    expect(t.total).toBeCloseTo(15.11, 2);
    expect(Math.abs(t.total - unionArea(spaces))).toBeLessThan(0.01);
    expect(t.notes).toContain(`${OVERLAP_NOTE} (4,79 m² düşüldü).`);
  });

  it('a thin sliver along a shared wall (1 cm x 3 m) is counted once without a row note; the table note states it', () => {
    const spaces = [at('A', 4, 3, 0, 0), at('B', 3, 3, 3.99, 0)];
    const t = homeAreaTable(home(spaces));
    const b = rowOf(t, 'B');
    expect([b.netArea, b.overlapArea, b.countedArea]).toEqual([9, 0.03, 8.97]);
    expect(b.notes.some((n) => n.includes('üst üste'))).toBe(false);
    expect(t.total).toBeCloseTo(20.97, 2);
    expect(t.notes).toContain(`${OVERLAP_NOTE} (0,03 m² düşüldü).`);
  });

  it('case B: two 4 x 3 rooms overlapping by 25 % count 21 m², with a note on the smaller id', () => {
    const spaces = [at('A', 4, 3, 0, 0), at('B', 4, 3, 3, 0)];
    const t = homeAreaTable(home(spaces));
    const a = rowOf(t, 'A'), b = rowOf(t, 'B');
    expect([a.netArea, a.overlapArea, a.countedArea]).toEqual([12, 0, 12]);
    expect([b.netArea, b.overlapArea, b.countedArea]).toEqual([12, 3, 9]);
    expect(b.notes).toContain('üst üste biniyor: 3,00 m² toplamda bir kez sayıldı');
    expect(a.notes.some((n) => n.startsWith('üst üste biniyor'))).toBe(false);
    expect(sub(t, 'INDOOR')).toBe(21);
    expect(t.total).toBe(21);
    expect(t.total).toBeCloseTo(unionArea(spaces), 9);
    expect(t.notes).toContain(`${OVERLAP_NOTE} (3,00 m² düşüldü).`);
  });

  it('three rooms where C overlaps both A and B, and A and B overlap each other, add up to the union', () => {
    const spaces = [at('A', 4, 4, 0, 0), at('B', 4, 3.5, 3, 1), at('C', 3, 3, 2, 2.5)];
    const t = homeAreaTable(home(spaces));
    // Inclusion-exclusion by hand: 16 + 14 + 9 - (3 + 3 + 4) + 1.5 = 30.5 (A and B share 3, A and C 3, B and C 4, all three 1.5).
    expect(unionArea(spaces)).toBeCloseTo(30.5, 9);
    expect(t.total).toBeCloseTo(30.5, 9);
    expect(rowOf(t, 'A').countedArea).toBe(16);
    expect([rowOf(t, 'B').overlapArea, rowOf(t, 'B').countedArea]).toEqual([3, 11]);
    // C meets A and B but the part they share is deducted once, not twice: 3 + 4 - 1.5.
    expect([rowOf(t, 'C').overlapArea, rowOf(t, 'C').countedArea]).toEqual([5.5, 3.5]);
  });

  it('keeps the old nested behaviour for a room wholly inside another (countedArea 0, the old note), also when covered by two rooms', () => {
    const spaces = [
      at('Salon', 5, 4, 0, 0),
      at('Niş', 1.5, 1.5, 0.5, 0.5),
      // Covered by the union of Mutfak (x 5..8) and Salon (x 0..5), not by either alone.
      at('Mutfak', 3, 4, 5, 0),
      at('Köprü', 2, 1, 4, 1),
    ];
    const t = homeAreaTable(home(spaces));
    const nish = rowOf(t, 'Niş');
    expect([nish.nested, nish.countedArea, nish.netArea]).toEqual([true, 0, 2.25]);
    expect(nish.notes).toContain('üst üste biniyor, toplama dahil değil');
    expect(nish.notes.some((n) => n.includes('bir kez sayıldı'))).toBe(false);
    const bridge = rowOf(t, 'Köprü');
    expect([bridge.nested, bridge.countedArea]).toEqual([true, 0]);
    expect(bridge.notes).toContain('üst üste biniyor, toplama dahil değil');
    expect(rowOf(t, 'Salon').nested).toBe(false);
    expect(t.total).toBe(32);
    expect(t.total).toBeCloseTo(unionArea(spaces), 9);
  });

  it('never deducts across levels or across totalling classes', () => {
    const spaces = [
      at('Salon', 5, 4, 0, 0),
      space('Üst', 'L1', { x: 1, z: 1, room: { name: 'Üst', floorPolygon: rect(3, 2) } }),
      at('Teras', 3, 2, 1, 1, { kind: 'OUTDOOR' }),
      at('Bahçe', 4, 3, 0, 5, { roomType: 'OUTDOOR' }),
      at('Bahçe2', 2, 2, 1, 5.5, { roomType: 'OUTDOOR' }),
    ];
    const t = homeAreaTable(home(spaces));
    for (const n of ['Salon', 'Üst', 'Teras', 'Bahçe']) {
      expect(rowOf(t, n).overlapArea).toBe(0);
      expect(rowOf(t, n).countedArea).toBe(rowOf(t, n).netArea);
    }
    expect(sub(t, 'INDOOR')).toBe(26);
    expect(t.total).toBe(26);
    // Within the OUTDOOR class the same rule applies: Bahçe2 lies wholly inside Bahçe; the total never moves.
    expect(rowOf(t, 'Bahçe2').nested).toBe(true);
    expect(sub(t, 'OUTDOOR')).toBe(6 + 12);
    expect(t.notes.some((n) => n.startsWith(OVERLAP_NOTE))).toBe(false);
  });

  it('an unplaced or invalid room neither deducts nor is deducted', () => {
    const spaces = [
      at('Salon', 5, 4, 0, 0),
      at('Gezgin', 6, 6, 0, 0, { placed: false }),
      at('Bozuk', 6, 6, 0, 0, { room: { name: 'Bozuk', floorPolygon: rect(6, 6), invalid: true } }),
      at('Mutfak', 3, 4, 4, 0),
    ];
    const t = homeAreaTable(home(spaces));
    for (const n of ['Gezgin', 'Bozuk']) {
      expect(rowOf(t, n).counted).toBe(false);
      expect(rowOf(t, n).overlapArea).toBe(0);
      expect(rowOf(t, n).countedArea).toBe(0);
    }
    // Only Salon x Mutfak overlap (1 x 4 = 4 m²); the big unplaced and invalid rooms play no part.
    expect(rowOf(t, 'Salon').countedArea).toBe(20);
    expect(rowOf(t, 'Mutfak').overlapArea).toBe(4);
    expect(rowOf(t, 'Mutfak').countedArea).toBe(8);
    expect(t.total).toBe(28);
  });

  it('is exactly as before for a home without overlap', () => {
    const t = homeAreaTable(home([
      at('Salon', 5, 4, 0, 0),
      at('Hol', 2, 2, 6, 0, { kind: 'STAIR_HALL' }),
      at('Teras', 3, 2, 10, 0, { kind: 'OUTDOOR' }),
      space('Üst', 'L1', { room: { name: 'Üst', floorPolygon: rect(3, 3) } }),
    ]));
    const shape = (n: string) => { const r = rowOf(t, n); return [r.netArea, r.overlapArea, r.countedArea, r.nested, r.notes]; };
    expect(shape('Salon')).toEqual([20, 0, 20, false, []]);
    expect(shape('Hol')).toEqual([4, 0, 4, false, []]);
    expect(shape('Teras')).toEqual([6, 0, 6, false, []]);
    expect(shape('Üst')).toEqual([9, 0, 9, false, []]);
    expect(t.groups.map((g) => [g.key, g.subtotal])).toEqual([['INDOOR', 29], ['OUTDOOR', 6], ['CIRCULATION', 4]]);
    expect(t.total).toBe(33);
    expect(t.notes).toEqual(['Açık alan toplama dahil değildir.', 'Her alan taramadan net alandır; brüt alan verilmez.']);
  });

  it('writes the CSV rows with each room\'s own net area, the new subtotal and total, and the note', () => {
    const t = homeAreaTable(home([at('A', 4, 3, 0, 0), at('B', 4, 3, 3, 0)]));
    const csv = areaTableToCsv(t);
    const lines = csv.split('\r\n');
    const row = (name: string) => lines.find((l) => l.split(';')[1] === name)!.split(';');
    expect(row('A')[4]).toBe('12,00');
    expect(row('B')[4]).toBe('12,00');
    expect(row('B')[8]).toContain('üst üste biniyor: 3,00 m² toplamda bir kez sayıldı');
    expect(lines.find((l) => l.startsWith('İç mekân ara toplam'))!.split(';')[4]).toBe('21,00');
    expect(lines.find((l) => l.startsWith('Toplam'))!.split(';')[4]).toBe('21,00');
    expect(csv).toContain(`${OVERLAP_NOTE} (3,00 m² düşüldü).`);
    expect(lines[0]!.split(';')).toHaveLength(9);
  });
});

describe('counted areas add up (generated layouts)', () => {
  // A small deterministic generator: rooms on a 0.1 m grid over two levels and four floor classes.
  function layout(seed: number): DollhouseSpace[] {
    let s = seed;
    const rnd = (n: number) => { s = (s * 1664525 + 1013904223) >>> 0; return s % n; };
    const kinds: Partial<DollhouseSpace>[] = [{}, { kind: 'CORRIDOR' }, { kind: 'STAIR_HALL' }, { kind: 'OUTDOOR' }];
    const out: DollhouseSpace[] = [];
    const n = 5 + rnd(5);
    for (let i = 0; i < n; i++) {
      const w = (10 + rnd(30)) / 10, d = (10 + rnd(30)) / 10, x = rnd(40) / 10, z = rnd(40) / 10;
      out.push(space(`r${i}`, rnd(4) === 0 ? 'L1' : 'L0', { x, z, ...kinds[rnd(4)], placed: rnd(7) !== 0, room: { name: `r${i}`, floorPolygon: rect(w, d) } }));
    }
    return out;
  }
  const classOf = (s: DollhouseSpace) => (s.kind === 'OUTDOOR' ? 'OUTDOOR' : 'TOTAL');

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])('layout %i: rows sum to the subtotals, the total to the union', (seed) => {
    const spaces = layout(seed);
    const t = homeAreaTable(home(spaces));
    for (const g of t.groups) {
      expect(g.subtotal).toBeCloseTo(g.rows.filter((r) => r.counted).reduce((a, r) => a + r.countedArea, 0), 9);
    }
    for (const r of t.rows) {
      expect(r.countedArea).toBeLessThanOrEqual(r.netArea + 1e-9);
      expect(r.countedArea).toBeGreaterThanOrEqual(0);
      if (!r.counted) expect([r.overlapArea, r.countedArea]).toEqual([0, 0]);
      if (r.nested) expect(r.countedArea).toBe(0);
    }
    expect(t.total).toBeCloseTo(sub(t, 'INDOOR') + sub(t, 'CIRCULATION'), 9);
    for (const level of ['L0', 'L1']) {
      for (const cls of ['TOTAL', 'OUTDOOR']) {
        const placed = spaces.filter((s) => s.levelId === level && s.placed && classOf(s) === cls);
        const rows = t.rows.filter((r) => r.levelId === level && r.counted && (r.group === 'OUTDOOR') === (cls === 'OUTDOOR'));
        expect(rows.reduce((a, r) => a + r.countedArea, 0)).toBeCloseTo(unionArea(placed), 6);
      }
    }
  });
});

describe('zones as informational sub-rows (P3-4 S3)', () => {
  const zone = (id: string, name: string, x0: number, z0: number, x1: number, z1: number, roomType: RoomZone['roomType'] = null): RoomZone =>
    ({ id, name, roomType, polygon: [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], source: 'USER' });
  const kitchen = zone('k', 'Mutfak', 0, 0, 3, 2.5, 'KITCHEN');
  const column = { id: 'c', kind: 'COLUMN', shape: 'RECT', x: 1, z: 1, width: 0.4, depth: 0.4, rotationY: 0 } as RoomStructure;
  const living = (zones: RoomZone[] | undefined, extra: Partial<DollhouseSpace['room']> = {}) =>
    at('Salon', 5, 6, 0, 0, { roomType: 'LIVING', room: { name: 'Salon', floorPolygon: rect(5, 6), ...(zones ? { zones } : {}), ...extra } });
  /** The table without the zone data: what the same home gives today. */
  const stripZones = (t: AreaTable): AreaTable => JSON.parse(JSON.stringify(t, (k, v) => (k === 'zoneRows' ? undefined : v)));

  it('lists the kitchen zone and the remainder under the room; the sub-rows sum to the room net area', () => {
    const row = rowOf(homeAreaTable(home([living([kitchen])])), 'Salon');
    expect(row.zoneRows).toEqual([
      { id: 'k', name: 'Mutfak', typeLabel: 'Mutfak', area: 7.5 },
      { id: row.spaceId, name: 'Salon', typeLabel: 'Salon', area: 22.5 },
    ]);
    expect(row.netAreaScan).toBe(30);
    expect(row.zoneRows!.reduce((a, z) => a + z.area, 0)).toBeCloseTo(row.netAreaScan, 9);
  });
  it('changes nothing else: totals, subtotals, counted areas, notes and counts equal the table of the same home without zones', () => {
    const withZones = homeAreaTable(home([living([kitchen]), at('Hol', 2, 2, 6, 0, { kind: 'STAIR_HALL' })]));
    const without = homeAreaTable(home([living(undefined), at('Hol', 2, 2, 6, 0, { kind: 'STAIR_HALL' })]));
    expect(stripZones(withZones)).toEqual(stripZones(without));
    expect(without.rows.some((r) => 'zoneRows' in r)).toBe(false);
    expect(rowOf(withZones, 'Hol').zoneRows).toBeUndefined();
  });
  it('takes a column inside a zone off that sub-row, not the remainder', () => {
    const row = rowOf(homeAreaTable(home([living([kitchen], { structures: [column] })])), 'Salon');
    expect(row.zoneRows!.map((z) => z.area)).toEqual([7.34, 22.5]);
    expect(row.netAreaScan).toBe(29.84);
  });
  it('puts the rounding rest on the last sub-row so the sub-rows add up exactly', () => {
    const zones = [zone('a', 'A', 0, 0, 1.5, 1.55), zone('b', 'B', 2, 0, 3.5, 1.55), zone('c', 'C', 0, 3, 1.5, 4.55)];
    const row = rowOf(homeAreaTable(home([living(zones)])), 'Salon');
    expect(row.zoneRows).toHaveLength(4);
    expect(Math.round(row.zoneRows!.reduce((a, z) => a + z.area, 0) * 100)).toBe(Math.round(row.netAreaScan * 100));
    for (const z of row.zoneRows!) expect(Math.round(z.area * 100) / 100).toBe(z.area);
  });
  it('has no remainder sub-row when the zones cover the room', () => {
    const row = rowOf(homeAreaTable(home([living([zone('all', 'Hepsi', 0, 0, 5, 6)])])), 'Salon');
    expect(row.zoneRows).toEqual([{ id: 'all', name: 'Hepsi', typeLabel: 'Salon', area: 30 }]);
  });
  it('ignores an invalid zone set', () => {
    const row = rowOf(homeAreaTable(home([living([zone('out', 'Dışarıda', 4, 0, 9, 3)])])), 'Salon');
    expect(row.zoneRows).toBeUndefined();
  });
  it('keeps the stair void on the parent row; the sub-rows sum to the net area of an upper room (the floor that exists; review 2: was the scanned net area)', () => {
    const upper = (zones: RoomZone[] | undefined) => space('Üst', 'L1', { room: { name: 'Üst', floorPolygon: rect(5, 4), ...(zones ? { zones } : {}) } });
    const lower = at('Alt', 5, 4, 0, 0);
    const homeOf2 = (zones: RoomZone[] | undefined) =>
      ({ levels: [{ ...LEVELS[0]!, name: 'Zemin' }, { ...LEVELS[1]!, name: 'Birinci kat' }], spaces: [lower, upper(zones)], connections: [stairConn(STRAIGHT, { spaceAId: 'Alt', spaceBId: 'Üst' })] }) as unknown as DollhouseInput;
    const zones = [zone('z', 'Çalışma', 0, 0, 3, 4)];
    const t = homeAreaTable(homeOf2(zones));
    const row = rowOf(t, 'Üst');
    expect(row.stairVoid).toBeGreaterThan(0);
    expect(row.netArea).toBeCloseTo(row.netAreaScan - row.stairVoid, 9);
    expect(row.notes.some((n) => n.startsWith('boşluk: merdiven'))).toBe(true);
    expect(row.zoneRows!.reduce((a, z) => a + z.area, 0)).toBeCloseTo(row.netArea, 9);
    expect(stripZones(t)).toEqual(stripZones(homeAreaTable(homeOf2(undefined))));
  });
  it('keeps the counted area of a partly overlapped room with zones', () => {
    const lap = (zones: RoomZone[] | undefined) => home([at('A', 4, 3, 0, 0), at('B', 4, 3, 3, 0, { room: { name: 'B', floorPolygon: rect(4, 3), ...(zones ? { zones } : {}) } })]);
    const t = homeAreaTable(lap([zone('z', 'Köşe', 0, 0, 2, 3)]));
    expect(rowOf(t, 'B').countedArea).toBe(9);
    expect(rowOf(t, 'B').overlapArea).toBe(3);
    expect(rowOf(t, 'B').zoneRows!.map((z) => z.area)).toEqual([6, 6]);
    expect(stripZones(t)).toEqual(stripZones(homeAreaTable(lap(undefined))));
  });
  it('writes one CSV line per sub-row after the room, escaping user text like a room name; totals stay as they are', () => {
    const zones = [zone('f', '=SUM(A1)', 0, 0, 3, 2.5, 'KITCHEN'), zone('s', 'Yemek; köşe', 3, 0, 5, 2.5)];
    const csv = areaTableToCsv(homeAreaTable(home([living(zones)])));
    const lines = csv.split('\r\n');
    const i = lines.findIndex((l) => l.split(';')[1] === 'Salon');
    expect(lines.slice(i + 1, i + 4)).toEqual([
      ";  – '=SUM(A1);Mutfak;;7,50;;;;",
      ';"  – Yemek; köşe";Salon;;5,00;;;;',
      ';  – Salon;Salon;;17,50;;;;',
    ]);
    // Everything but the sub-row lines is the CSV of the same home without zones.
    const plain = areaTableToCsv(homeAreaTable(home([living(undefined)])));
    expect([...lines.slice(0, i + 1), ...lines.slice(i + 4)].join('\r\n')).toBe(plain);
  });
});
