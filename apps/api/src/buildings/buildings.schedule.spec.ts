import { describe, expect, it } from 'vitest';
import { buildSchedule, csvCell, roomScheduleArea, SCHEDULE_COLUMNS, scheduleToCsv, type ScheduleRoomIn } from './buildings.schedule';

const rect = (w: number, d: number): [number, number][] => [[0, 0], [w, 0], [w, d], [0, d]];
const column = { id: 'c1', kind: 'COLUMN', shape: 'RECT', x: 2, z: 1.5, width: 0.4, depth: 0.4, rotationY: 0 };
const room = (over: Partial<ScheduleRoomIn> = {}): ScheduleRoomIn => ({
  homeId: 'h1', levelId: 'hl0', spaceKind: 'ROOM', roomType: 'LIVING', placed: true, floorPolygon: rect(4, 3), structures: null, ...over,
});
const levels = [{ id: 'b0', name: 'Zemin', sortOrder: 0 }, { id: 'b1', name: '1. Kat', sortOrder: 1 }];
const unit = (over: Record<string, unknown> = {}) => ({
  homeId: 'h1', name: 'Daire 1', kind: 'FLAT', unitNo: '1', bbNo: null, deedGrossArea: null, removed: false,
  mappings: [{ homeLevelId: 'hl0', buildingLevelId: 'b0' }], ...over,
});

describe('roomScheduleArea (P3-8c net area per room)', () => {
  it('is the polygon area without structures and minus a column standing inside the room', () => {
    expect(roomScheduleArea(rect(4, 3), null)).toBe(12);
    expect(roomScheduleArea(rect(4, 3), [column])).toBe(11.84);
  });
  it('skips a malformed structure instead of failing, and answers null for an unusable polygon', () => {
    expect(roomScheduleArea(rect(4, 3), [{ nonsense: true }, column])).toBe(11.84);
    expect(roomScheduleArea('x', null)).toBeNull();
    expect(roomScheduleArea([[0, 0], [1, 1]], null)).toBeNull();
  });
});

describe('buildSchedule (§6)', () => {
  it('sums placed indoor rooms, keeps open areas apart and notes unplaced rooms', () => {
    const s = buildSchedule({
      blockName: 'A Blok',
      levels,
      units: [unit()],
      rooms: [
        room(),
        room({ spaceKind: 'OUTDOOR', roomType: 'OUTDOOR', floorPolygon: rect(2, 1.5) }),
        room({ spaceKind: 'STAIR_HALL', roomType: null, floorPolygon: rect(2, 2) }),
        room({ placed: false, floorPolygon: rect(9, 9) }),
      ],
    });
    const row = s.rows[0]!;
    expect(row).toMatchObject({ netArea: 16, openArea: 3, unplacedRooms: 1, roomCount: 4, blockName: 'A Blok', levelNames: ['Zemin'], kindLabel: 'Daire' });
    expect(row.notes).toEqual(['1 oda yerleştirilmemiş, hesaba katılmadı']);
    expect(s.totals).toMatchObject({ unitCount: 1, netArea: 16, openArea: 3, note: 'Ortak alanlar dahil değildir.' });
    expect(s.totals.perLevel).toEqual([
      { levelId: 'b0', name: 'Zemin', netArea: 16, openArea: 3 },
      { levelId: 'b1', name: '1. Kat', netArea: 0, openArea: 0 },
    ]);
    expect(s.areaBasis).toBe('SCAN_NET_PER_ROOM');
    expect(s.areaLabel).toBe('taramadan net alan');
  });

  it('puts rooms of a home level without a mapping in the unit and building totals, in no level, and says so', () => {
    const s = buildSchedule({ blockName: null, levels, units: [unit()], rooms: [room({ levelId: 'hl-unmapped' })] });
    expect(s.rows[0]!.netArea).toBe(12);
    expect(s.rows[0]!.notes).toContain('1 oda eşlenmemiş katta');
    expect(s.totals.perLevel.every((l) => l.netArea === 0)).toBe(true);
    expect(s.totals.unmapped).toEqual({ netArea: 12, openArea: 0 });
  });

  it('splits a unit over two building levels and lists both, lowest first', () => {
    const s = buildSchedule({
      blockName: null, levels,
      units: [unit({ mappings: [{ homeLevelId: 'hl1', buildingLevelId: 'b1' }, { homeLevelId: 'hl0', buildingLevelId: 'b0' }] })],
      rooms: [room(), room({ levelId: 'hl1', floorPolygon: rect(2, 2) })],
    });
    expect(s.rows[0]!.levelNames).toEqual(['Zemin', '1. Kat']);
    expect(s.totals.perLevel.map((l) => l.netArea)).toEqual([12, 4]);
  });

  it('shows a removed unit as removed with no area, and ignores any rooms it still has', () => {
    const s = buildSchedule({ blockName: null, levels, units: [unit({ removed: true })], rooms: [room()] });
    expect(s.rows[0]).toMatchObject({ removed: true, netArea: 0, roomCount: 0, notes: ['kaldırıldı'] });
    expect(s.totals).toMatchObject({ unitCount: 0, removedCount: 1, netArea: 0 });
  });

  it('orders rows by the lowest level, then unit number numerically', () => {
    const s = buildSchedule({
      blockName: null, levels,
      units: [
        unit({ homeId: 'a', unitNo: '10', mappings: [{ homeLevelId: 'x', buildingLevelId: 'b1' }] }),
        unit({ homeId: 'b', unitNo: '2', mappings: [{ homeLevelId: 'y', buildingLevelId: 'b1' }] }),
        unit({ homeId: 'c', unitNo: '9' }),
      ],
      rooms: [],
    });
    expect(s.rows.map((r) => r.homeId)).toEqual(['c', 'b', 'a']);
  });
});

describe('scheduleToCsv', () => {
  const schedule = buildSchedule({
    blockName: 'A Blok', levels,
    units: [unit({ name: '=cmd|calc', unitNo: '-cmd', deedGrossArea: 98.5 })],
    rooms: [room()],
  });
  const csv = scheduleToCsv(schedule);
  it('is UTF-8 with a BOM, ; separated, CRLF, decimal comma, one head line with the columns', () => {
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.slice(1).split('\r\n');
    expect(lines[0]).toBe(SCHEDULE_COLUMNS.join(';'));
    expect(lines[1]!.split(';')).toHaveLength(SCHEDULE_COLUMNS.length);
    expect(lines[1]).toContain('12,00');
    expect(lines[1]).toContain('98,50');
  });
  it('guards user-typed text against spreadsheet formulas and carries the wording', () => {
    expect(csv).toContain("'=cmd|calc");
    expect(csv).toContain(";'-cmd;");
    expect(csv).toContain('Ortak alanlar dahil değildir.');
    expect(csv).toContain('Alanlar taramadan net alandır.');
    expect(csv).toContain('Tolerans doğrulanmadı.');
    expect(csv).toContain('Bina toplamı (1 bağımsız bölüm)');
  });
  it('quotes ; and " and flattens line breaks', () => {
    expect(csvCell('a;b')).toBe('"a;b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('l1\nl2')).toBe('l1 l2');
    expect(csvCell('@sum')).toBe("'@sum");
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(csvCell('-cmd')).toBe("'-cmd");
    expect(csvCell('-1. Kat')).toBe('-1. Kat');
    expect(csvCell('- x')).toBe('- x');
    expect(csvCell('-')).toBe("'-");
  });
});
