import { describe, expect, it } from 'vitest';
import { roomSummary } from '@keyif/scene-engine';
import type { HomeAreaEntry, HomeAreaRow } from './buildings.areas';
import { buildSchedule, csvCell, SCHEDULE_AREA_BASIS, SCHEDULE_AREA_BASIS_NOTE, SCHEDULE_COLUMNS, scheduleToCsv } from './buildings.schedule';

const cm2 = (v: number) => Math.round(v * 100) / 100;
let n = 0;
const row = (over: Partial<HomeAreaRow> = {}): HomeAreaRow => {
  const area = over.countedArea ?? over.netArea ?? 12;
  return {
    spaceId: `s${n++}`, levelId: 'hl0', group: 'INDOOR', placed: true, invalid: false, nested: false,
    netArea: area, countedArea: area, overlapArea: 0, stairVoid: 0, galleryVoid: 0, ...over,
  };
};
/** An area entry as `homeAreaEntry` returns it: net = INDOOR + CIRCULATION counted areas, open = OUTDOOR. */
const entryOf = (rows: HomeAreaRow[], types: (string | null)[] = []): HomeAreaEntry => ({
  rows,
  net: cm2(rows.filter((r) => r.group !== 'OUTDOOR' && r.group !== 'GARDEN').reduce((s, r) => s + r.countedArea, 0)),
  open: cm2(rows.filter((r) => r.group === 'OUTDOOR').reduce((s, r) => s + r.countedArea, 0)),
  roomSummary: roomSummary(types),
  roomCount: rows.length,
});
const levels = [{ id: 'b0', name: 'Zemin', sortOrder: 0 }, { id: 'b1', name: '1. Kat', sortOrder: 1 }];
const unit = (over: Record<string, unknown> = {}) => ({
  homeId: 'h1', name: 'Daire 1', kind: 'FLAT', unitNo: '1', bbNo: null, deedGrossArea: null, removed: false,
  mappings: [{ homeLevelId: 'hl0', buildingLevelId: 'b0' }], ...over,
});
const areas = (entry: HomeAreaEntry, homeId = 'h1') => new Map([[homeId, entry]]);

describe('buildSchedule on the home area table (§6, R3.2 decision 11)', () => {
  it('the unit’s net is the home’s own table total and its open area the OUTDOOR subtotal; unplaced rooms are noted, not counted', () => {
    const s = buildSchedule({
      blockName: 'A Blok', levels, units: [unit()],
      areas: areas(entryOf([row({ netArea: 12 }), row({ group: 'OUTDOOR', netArea: 3 }), row({ group: 'CIRCULATION', netArea: 4 }), row({ placed: false, countedArea: 0, netArea: 9 })], ['LIVING', 'BEDROOM'])),
    });
    const r = s.rows[0]!;
    expect(r).toMatchObject({ netArea: 16, openArea: 3, unplacedRooms: 1, roomCount: 4, blockName: 'A Blok', levelNames: ['Zemin'], kindLabel: 'Daire' });
    expect(r.notes).toEqual(['1 oda yerleştirilmemiş, hesaba katılmadı']);
    expect(r.roomSummary).toEqual({ rooms: 1, salons: 1, label: '1+1' });
    expect(s.totals).toMatchObject({ unitCount: 1, netArea: 16, openArea: 3, note: 'Ortak alanlar dahil değildir.' });
    expect(s.totals.perLevel).toEqual([{ levelId: 'b0', name: 'Zemin', netArea: 16, openArea: 3 }, { levelId: 'b1', name: '1. Kat', netArea: 0, openArea: 0 }]);
  });

  it('says what is applied: the basis is HOME_AREA_TABLE and its note names overlap-once, the stair and gallery voids and that unit overlap is only a warning', () => {
    expect(SCHEDULE_AREA_BASIS).toBe('HOME_AREA_TABLE');
    const s = buildSchedule({ blockName: null, levels, units: [unit()], areas: areas(entryOf([row()])) });
    expect(s.areaBasis).toBe('HOME_AREA_TABLE');
    expect(s.areaBasisNote).toBe(SCHEDULE_AREA_BASIS_NOTE);
    expect(SCHEDULE_AREA_BASIS_NOTE).toMatch(/üst üste binen odalar bir kez/);
    expect(SCHEDULE_AREA_BASIS_NOTE).toMatch(/merdiven/);
    expect(SCHEDULE_AREA_BASIS_NOTE).toMatch(/çift yükseklik/);
    expect(SCHEDULE_AREA_BASIS_NOTE).toMatch(/uyarı/);
    expect(SCHEDULE_AREA_BASIS_NOTE).not.toMatch(/uygulanmaz/);
    expect(s.areaLabel).toBe('taramadan net alan');
  });

  it('the deductions of the home table reach the unit: an overlap counted once and a stair void off the upper room are noted per unit', () => {
    const s = buildSchedule({
      blockName: null, levels, units: [unit()],
      areas: areas(entryOf([row({ netArea: 20 }), row({ netArea: 8, overlapArea: 2, countedArea: 6 }), row({ netArea: 10, stairVoid: 3, galleryVoid: 1 })])),
    });
    expect(s.rows[0]!.netArea).toBe(36);
    expect(s.rows[0]!.notes).toEqual(['üst üste binen oda alanı bir kez sayıldı (2,00 m²)', 'merdiven ve çift yükseklik boşluğu düşüldü (4,00 m²)']);
  });

  it('puts rooms of a home level without a mapping in the unit and building totals, in no level, and says so', () => {
    const s = buildSchedule({ blockName: null, levels, units: [unit()], areas: areas(entryOf([row({ levelId: 'hl-unmapped' })])) });
    expect(s.rows[0]!.netArea).toBe(12);
    expect(s.rows[0]!.notes).toContain('1 oda eşlenmemiş katta');
    expect(s.totals.perLevel.every((l) => l.netArea === 0)).toBe(true);
    expect(s.totals.unmapped).toEqual({ netArea: 12, openArea: 0 });
  });

  it('per-level totals follow the mapping; a unit split over two building levels lists both, lowest first', () => {
    const s = buildSchedule({
      blockName: null, levels,
      units: [unit({ mappings: [{ homeLevelId: 'hl1', buildingLevelId: 'b1' }, { homeLevelId: 'hl0', buildingLevelId: 'b0' }] })],
      areas: areas(entryOf([row(), row({ levelId: 'hl1', netArea: 4 })])),
    });
    expect(s.rows[0]!.levelNames).toEqual(['Zemin', '1. Kat']);
    expect(s.totals.perLevel.map((l) => l.netArea)).toEqual([12, 4]);
    expect(s.rows[0]!.netArea).toBe(16);
  });

  it('counts an unreadable room (invalid) in the note only, and a home without an area entry as a note, never a throw', () => {
    const s = buildSchedule({ blockName: null, levels, units: [unit(), unit({ homeId: 'h2', unitNo: '2' })], areas: areas(entryOf([row(), row({ invalid: true, placed: false, countedArea: 0, netArea: 0 })])) });
    expect(s.rows.find((r) => r.homeId === 'h1')!.notes).toEqual(['1 odanın alanı okunamadı']);
    expect(s.rows.find((r) => r.homeId === 'h2')).toMatchObject({ netArea: 0, openArea: 0, notes: expect.arrayContaining(['alan hesaplanamadı']) });
  });

  it('shows a removed unit as removed with no area, and ignores any entry it still has', () => {
    const s = buildSchedule({ blockName: null, levels, units: [unit({ removed: true })], areas: areas(entryOf([row()])) });
    expect(s.rows[0]).toMatchObject({ removed: true, netArea: 0, roomCount: 0, notes: ['kaldırıldı'], roomSummary: null });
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
      areas: new Map(),
    });
    expect(s.rows.map((r) => r.homeId)).toEqual(['c', 'b', 'a']);
  });
});

describe('P3-2m: a garden has its own subtotal', () => {
  const entry = () => entryOf([row({ netArea: 12 }), row({ group: 'OUTDOOR', netArea: 6 }), row({ group: 'GARDEN', netArea: 80 }), row({ group: 'GARDEN', netArea: 20, placed: false, countedArea: 0 })]);

  it('is in no net, open or level bucket; unit and totals carry it apart, only when there is one', () => {
    const s = buildSchedule({ blockName: null, levels, units: [unit()], areas: areas(entry()) });
    expect(s.rows[0]).toMatchObject({ netArea: 12, openArea: 6, gardenArea: 80, unplacedRooms: 1 });
    expect(s.totals).toMatchObject({ netArea: 12, openArea: 6, gardenArea: 80 });
    expect(s.totals.perLevel[0]).toMatchObject({ netArea: 12, openArea: 6 });
    expect(s.totals.unmapped).toEqual({ netArea: 0, openArea: 0 });
    const plain = buildSchedule({ blockName: null, levels, units: [unit()], areas: areas(entryOf([row({ netArea: 12 })])) });
    expect('gardenArea' in plain.rows[0]!).toBe(false);
    expect('gardenArea' in plain.totals).toBe(false);
  });

  it('a garden on a level with no mapping is in no unmapped bucket either; the CSV has one garden line outside the building total', () => {
    const s = buildSchedule({ blockName: null, levels, units: [unit({ mappings: [] })], areas: areas(entry()) });
    expect(s.totals.unmapped).toMatchObject({ openArea: 6 });
    expect(s.totals.gardenArea).toBe(80);
    const csv = scheduleToCsv(s);
    expect(csv).toContain('Bahçe (bina toplamına dahil değil)');
    expect(csv).toContain('80,00 m²');
    expect(scheduleToCsv(buildSchedule({ blockName: null, levels, units: [unit()], areas: areas(entryOf([row()])) }))).not.toContain('Bahçe');
  });
});

describe('scheduleToCsv', () => {
  const schedule = buildSchedule({
    blockName: 'A Blok', levels,
    units: [unit({ name: '=cmd|calc', unitNo: '-cmd', deedGrossArea: 98.5 })],
    areas: areas(entryOf([row()], ['BEDROOM', 'BEDROOM', 'BEDROOM', 'LIVING'])),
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
  it('the "Tür" column is the unit kind and the estimated room summary', () => {
    expect(csv).toContain(';Daire 3+1 (tahmini);');
    const plain = scheduleToCsv(buildSchedule({ blockName: null, levels, units: [unit()], areas: areas(entryOf([row()], ['STUDY'])) }));
    expect(plain).toContain(';Daire;');
    expect(plain).not.toContain('tahmini');
  });
  it('guards user-typed text against spreadsheet formulas and carries the wording, including what is now applied', () => {
    expect(csv).toContain("'=cmd|calc");
    expect(csv).toContain(";'-cmd;");
    expect(csv).toContain('Ortak alanlar dahil değildir.');
    expect(csv).toContain('Alanlar taramadan net alandır.');
    expect(csv).toContain('Tolerans doğrulanmadı.');
    expect(csv).toContain('Bina toplamı (1 bağımsız bölüm)');
    expect(csv).toContain(SCHEDULE_AREA_BASIS_NOTE);
    expect(csv).not.toContain('uygulanmaz');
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
