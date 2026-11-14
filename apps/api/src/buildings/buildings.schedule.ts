import { RoomStructureSchema, Vec2Schema, type RoomStructure, type Vec2 } from '@keyif/scene-schema';
import { areaGroupOf, commaNumber, NET_AREA_LABEL, PLAN_EXPORT_NOTICE, PLAN_EXPORT_TOLERANCE_NOTE, polygonArea, roomNetArea } from '@keyif/scene-engine';
import { z } from 'zod';

/**
 * P3-8a §6 unit schedule, computed server-side from slim data: the rooms' `floor_polygon` and the `structures` slice of the
 * document (never a whole room document). Per room it is P3-8c's "taramadan net alan": the polygon area minus the interior
 * walls and columns standing inside it (`roomNetArea`), counted for placed rooms only.
 *
 * `areaBasis` says what this is and is not: it is the per-room scan net area WITHOUT the two adjustments `homeAreaTable`
 * makes on top (a stair's void above a stair is not taken off the upper room, and a room lying wholly inside another counted
 * room is not left out), because both need every room of the home in the home frame. Such a unit can read a little high.
 */
export const SCHEDULE_AREA_BASIS = 'SCAN_NET_PER_ROOM' as const;
export const SCHEDULE_AREA_BASIS_NOTE =
  'Oda başına taramadan net alan (çokgen alanı eksi odanın içindeki iç duvar ve kolon izleri). ' +
  'Alan tablosundaki merdiven boşluğu düşümü ve iç içe oda ayıklaması uygulanmaz; bu yüzden değer biraz yüksek olabilir.';
export const SCHEDULE_COMMON_NOTE = 'Ortak alanlar dahil değildir.';

export const UNIT_KIND_LABEL: Readonly<Record<string, string>> = {
  FLAT: 'Daire', SHOP: 'Dükkan', OFFICE: 'Ofis', STORAGE: 'Depo', PARKING: 'Otopark', COMMON: 'Ortak alan', TECHNICAL: 'Teknik oda', OTHER: 'Diğer',
};

export interface ScheduleLevelIn {
  id: string;
  name: string;
  sortOrder: number;
}
export interface ScheduleUnitIn {
  homeId: string;
  name: string;
  kind: string;
  unitNo: string | null;
  bbNo: string | null;
  deedGrossArea: number | null;
  /** The home is soft-deleted: no rooms are read, the row says "kaldırıldı". */
  removed: boolean;
  mappings: readonly { homeLevelId: string; buildingLevelId: string }[];
}
/** One live room of a live unit home, as the slim query returns it. */
export interface ScheduleRoomIn {
  homeId: string;
  /** The home level of the room's space. */
  levelId: string;
  spaceKind: string;
  roomType: string | null;
  placed: boolean;
  floorPolygon: unknown;
  /** `document->'structures'`, or null when the room has none. */
  structures: unknown;
}

export interface ScheduleRow {
  homeId: string;
  blockName: string | null;
  unitNo: string | null;
  bbNo: string | null;
  name: string;
  kind: string;
  kindLabel: string;
  levelIds: string[];
  levelNames: string[];
  /** m², iç mekân + merdiven ve sirkülasyon of the placed rooms, rounded to 0.01. */
  netArea: number;
  /** m², OUTDOOR spaces. */
  openArea: number;
  deedGrossArea: number | null;
  roomCount: number;
  unplacedRooms: number;
  removed: boolean;
  notes: string[];
}
export interface ScheduleLevelTotal {
  levelId: string;
  name: string;
  netArea: number;
  openArea: number;
}
export interface Schedule {
  areaBasis: typeof SCHEDULE_AREA_BASIS;
  areaBasisNote: string;
  areaLabel: string;
  rows: ScheduleRow[];
  totals: {
    unitCount: number;
    removedCount: number;
    netArea: number;
    openArea: number;
    perLevel: ScheduleLevelTotal[];
    /** Rooms on a home level with no building level: in the unit rows and the building total, in no level total. */
    unmapped: { netArea: number; openArea: number };
    note: string;
  };
  toleranceNote: string;
  notice: string;
}

const cm2 = (v: number) => Math.round(v * 100) / 100;
const PolygonSchema = z.array(Vec2Schema).min(3);

/** The net area of one room, m² (rounded); null when it has no usable polygon. A malformed structure is skipped, never fatal. */
export function roomScheduleArea(floorPolygon: unknown, structures: unknown): number | null {
  const parsed = PolygonSchema.safeParse(floorPolygon);
  if (!parsed.success) return null;
  const poly: Vec2[] = parsed.data;
  const area = polygonArea(poly);
  let list: RoomStructure[] = [];
  if (Array.isArray(structures)) {
    list = structures.flatMap((s) => {
      const r = RoomStructureSchema.safeParse(s);
      return r.success ? [r.data] : [];
    });
  }
  try {
    return cm2(roomNetArea(poly, list, area));
  } catch {
    return cm2(area);
  }
}

const collator = new Intl.Collator('tr', { numeric: true });

export function buildSchedule(input: {
  blockName: string | null;
  levels: readonly ScheduleLevelIn[];
  units: readonly ScheduleUnitIn[];
  rooms: readonly ScheduleRoomIn[];
}): Schedule {
  const levelById = new Map(input.levels.map((l) => [l.id, l]));
  const perLevel = new Map<string, { net: number; open: number }>(input.levels.map((l) => [l.id, { net: 0, open: 0 }]));
  const unmapped = { net: 0, open: 0 };
  const roomsByHome = new Map<string, ScheduleRoomIn[]>();
  for (const r of input.rooms) (roomsByHome.get(r.homeId) ?? roomsByHome.set(r.homeId, []).get(r.homeId)!).push(r);

  const rows: ScheduleRow[] = input.units.map((u) => {
    const notes: string[] = [];
    const mapOf = new Map(u.mappings.map((m) => [m.homeLevelId, m.buildingLevelId]));
    let net = 0;
    let open = 0;
    let unplaced = 0;
    let unmappedRooms = 0;
    let unreadable = 0;
    const rooms = u.removed ? [] : roomsByHome.get(u.homeId) ?? [];
    for (const room of rooms) {
      if (!room.placed) {
        unplaced++;
        continue;
      }
      const area = roomScheduleArea(room.floorPolygon, room.structures);
      if (area === null) {
        unreadable++;
        continue;
      }
      const open_ = areaGroupOf(room.spaceKind, room.roomType) === 'OUTDOOR';
      if (open_) open += area;
      else net += area;
      const levelId = mapOf.get(room.levelId);
      const bucket = levelId ? perLevel.get(levelId) : undefined;
      if (bucket) {
        if (open_) bucket.open += area;
        else bucket.net += area;
      } else {
        unmappedRooms++;
        if (open_) unmapped.open += area;
        else unmapped.net += area;
      }
    }
    const levelIds = [...new Set(u.mappings.map((m) => m.buildingLevelId))]
      .filter((id) => levelById.has(id))
      .sort((a, b) => levelById.get(a)!.sortOrder - levelById.get(b)!.sortOrder);
    if (u.removed) notes.push('kaldırıldı');
    if (!u.removed && u.mappings.length === 0) notes.push('kat eşlemesi yok');
    if (unmappedRooms > 0) notes.push(`${unmappedRooms} oda eşlenmemiş katta`);
    if (unplaced > 0) notes.push(`${unplaced} oda yerleştirilmemiş, hesaba katılmadı`);
    if (unreadable > 0) notes.push(`${unreadable} odanın alanı okunamadı`);
    return {
      homeId: u.homeId,
      blockName: input.blockName,
      unitNo: u.unitNo,
      bbNo: u.bbNo,
      name: u.name,
      kind: u.kind,
      kindLabel: UNIT_KIND_LABEL[u.kind] ?? 'Diğer',
      levelIds,
      levelNames: levelIds.map((id) => levelById.get(id)!.name),
      netArea: cm2(net),
      openArea: cm2(open),
      deedGrossArea: u.deedGrossArea,
      roomCount: rooms.length,
      unplacedRooms: unplaced,
      removed: u.removed,
      notes,
    };
  });

  const levelRank = (r: ScheduleRow) => (r.levelIds.length ? levelById.get(r.levelIds[0]!)!.sortOrder : Number.MAX_SAFE_INTEGER);
  rows.sort((a, b) => levelRank(a) - levelRank(b) || collator.compare(a.unitNo ?? '￿', b.unitNo ?? '￿') || collator.compare(a.name, b.name));

  return {
    areaBasis: SCHEDULE_AREA_BASIS,
    areaBasisNote: SCHEDULE_AREA_BASIS_NOTE,
    areaLabel: NET_AREA_LABEL,
    rows,
    totals: {
      unitCount: rows.filter((r) => !r.removed).length,
      removedCount: rows.filter((r) => r.removed).length,
      netArea: cm2(rows.reduce((s, r) => s + r.netArea, 0)),
      openArea: cm2(rows.reduce((s, r) => s + r.openArea, 0)),
      perLevel: [...input.levels]
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((l) => ({ levelId: l.id, name: l.name, netArea: cm2(perLevel.get(l.id)!.net), openArea: cm2(perLevel.get(l.id)!.open) })),
      unmapped: { netArea: cm2(unmapped.net), openArea: cm2(unmapped.open) },
      note: SCHEDULE_COMMON_NOTE,
    },
    toleranceNote: PLAN_EXPORT_TOLERANCE_NOTE,
    notice: PLAN_EXPORT_NOTICE,
  };
}

/** A CSV cell: quoted when it holds `;`, `"`; line breaks flattened; text starting with `= + - @` or a tab/CR gets a leading apostrophe (user-typed names and numbers). */
export function csvCell(value: string): string {
  let v = value.replace(/[\r\n]+/g, ' ');
  if (/^[=+@\t\r]/.test(v) || /^-(?![\d\s])/.test(v)) v = `'${v}`;
  return /[;"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export const SCHEDULE_COLUMNS = ['Blok', 'Bağımsız bölüm / daire no', 'BB no', 'Ad', 'Kat', 'Tür', 'Net m²', 'Açık alan m²', 'Tapu brüt m²', 'Not'] as const;

/** The schedule as CSV for Excel in a Turkish locale: UTF-8 with a BOM, `;` separated, decimal comma, CRLF. */
export function scheduleToCsv(schedule: Schedule): string {
  const n = SCHEDULE_COLUMNS.length;
  const lines: string[] = [SCHEDULE_COLUMNS.map(csvCell).join(';')];
  const num = (v: number | null) => (v === null ? '' : commaNumber(v, 2));
  const pad = (cells: string[]) => [...cells, ...Array.from({ length: Math.max(0, n - cells.length) }, () => '')].map(csvCell).join(';');
  for (const r of schedule.rows) {
    lines.push([
      csvCell(r.blockName ?? ''), csvCell(r.unitNo ?? ''), csvCell(r.bbNo ?? ''), csvCell(r.name), csvCell(r.levelNames.join(' / ')), csvCell(r.kindLabel),
      r.removed ? '' : num(r.netArea), r.removed ? '' : num(r.openArea), num(r.deedGrossArea), csvCell(r.notes.join('; ')),
    ].join(';'));
  }
  for (const l of schedule.totals.perLevel) lines.push(pad([`${l.name} toplamı`, '', '', '', '', '', num(l.netArea), num(l.openArea)]));
  if (schedule.totals.unmapped.netArea > 0 || schedule.totals.unmapped.openArea > 0) {
    lines.push(pad(['Eşlenmemiş katlar', '', '', '', '', '', num(schedule.totals.unmapped.netArea), num(schedule.totals.unmapped.openArea)]));
  }
  lines.push(pad([`Bina toplamı (${schedule.totals.unitCount} bağımsız bölüm)`, '', '', '', '', '', num(schedule.totals.netArea), num(schedule.totals.openArea)]));
  for (const t of [schedule.totals.note, `Alanlar ${schedule.areaLabel}dır.`, schedule.areaBasisNote, schedule.toleranceNote, schedule.notice]) lines.push(pad([t]));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
