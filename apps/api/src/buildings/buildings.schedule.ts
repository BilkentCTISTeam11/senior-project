import { commaNumber, NET_AREA_LABEL, PLAN_EXPORT_NOTICE, PLAN_EXPORT_TOLERANCE_NOTE, type RoomSummary } from '@keyif/scene-engine';
import type { HomeAreaEntry } from './buildings.areas';

/**
 * P3-8a §6 unit schedule (Rev 3 R3-4): computed server-side from the home's own area table (`homeAreaTable` on a slim per-home input,
 * cached per `(homeId, home.updatedAt)`, see `buildings.areas.ts`), never from room documents in the response. Per unit the net area is
 * the home table's total and the open area its OUTDOOR subtotal, so overlapping rooms are counted once and the stair and gallery voids
 * are off the upper room, exactly as in the home's own table. Per-level buckets sum the rows' counted areas by home level through the
 * unit's mapping. Overlap BETWEEN units is a placement warning (`buildingChecks`), never an area deduction.
 */
export const SCHEDULE_AREA_BASIS = 'HOME_AREA_TABLE' as const;
export const SCHEDULE_AREA_BASIS_NOTE =
  'Her bağımsız bölümün alanı evin kendi alan tablosuyla aynı kurallarla hesaplanır: taramadan net alan (çokgen alanı eksi odanın içindeki iç duvar ve kolon izleri), ' +
  'üst üste binen odalar bir kez sayılır, merdiven ve çift yükseklik boşlukları üst katta düşülür. ' +
  'Bağımsız bölümler arasındaki üst üste binme alandan düşülmez; yerleşim uyarısı olarak gösterilir.';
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
  /** The home is soft-deleted: no area is read, the row says "kaldırıldı". */
  removed: boolean;
  mappings: readonly { homeLevelId: string; buildingLevelId: string }[];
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
  /** m², the home area table's total (iç mekân + merdiven ve sirkülasyon), rounded to 0.01. */
  netArea: number;
  /** m², the home area table's OUTDOOR subtotal. */
  openArea: number;
  /** P3-2m: m², the home's garden subtotal; outside `netArea` and `openArea` and every level total. Present only when the unit has a garden. */
  gardenArea?: number;
  deedGrossArea: number | null;
  roomCount: number;
  unplacedRooms: number;
  /** The "3+1" hint from the room types (an estimate: shown as "3+1 (tahmini)", never a deed field); null when there is no room and no salon. */
  roomSummary: RoomSummary | null;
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
    /** P3-2m: the sum of the units' garden areas, outside every other total; present only when there is one. */
    gardenArea?: number;
    perLevel: ScheduleLevelTotal[];
    /** Rooms on a home level with no building level: in the unit rows and the building total, in no level total. */
    unmapped: { netArea: number; openArea: number };
    note: string;
  };
  toleranceNote: string;
  notice: string;
}

const cm2 = (v: number) => Math.round(v * 100) / 100;

const collator = new Intl.Collator('tr', { numeric: true });

export function buildSchedule(input: {
  blockName: string | null;
  levels: readonly ScheduleLevelIn[];
  units: readonly ScheduleUnitIn[];
  /** The cached area entry per live unit home (`HomeAreaEntry`); a missing entry reads as "not computed". */
  areas: ReadonlyMap<string, HomeAreaEntry>;
}): Schedule {
  const levelById = new Map(input.levels.map((l) => [l.id, l]));
  const perLevel = new Map<string, { net: number; open: number }>(input.levels.map((l) => [l.id, { net: 0, open: 0 }]));
  const unmapped = { net: 0, open: 0 };

  const rows: ScheduleRow[] = input.units.map((u) => {
    const notes: string[] = [];
    const mapOf = new Map(u.mappings.map((m) => [m.homeLevelId, m.buildingLevelId]));
    const entry = u.removed ? undefined : input.areas.get(u.homeId);
    let unplaced = 0;
    let unmappedRooms = 0;
    let unreadable = 0;
    let overlap = 0;
    let voids = 0;
    let garden = 0;
    for (const room of entry?.rows ?? []) {
      if (room.invalid) {
        unreadable++;
        continue;
      }
      if (!room.placed) {
        unplaced++;
        continue;
      }
      // P3-2m: a garden is a yard piece: its own subtotal, in no net, open or level bucket.
      if (room.group === 'GARDEN') {
        garden += room.countedArea;
        continue;
      }
      overlap += room.netArea - room.countedArea;
      voids += room.stairVoid + room.galleryVoid;
      const open_ = room.group === 'OUTDOOR';
      const levelId = mapOf.get(room.levelId);
      const bucket = levelId ? perLevel.get(levelId) : undefined;
      const area = room.countedArea;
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
    if (!u.removed && !entry) notes.push('alan hesaplanamadı');
    if (unmappedRooms > 0) notes.push(`${unmappedRooms} oda eşlenmemiş katta`);
    if (unplaced > 0) notes.push(`${unplaced} oda yerleştirilmemiş, hesaba katılmadı`);
    if (unreadable > 0) notes.push(`${unreadable} odanın alanı okunamadı`);
    if (cm2(overlap) > 0) notes.push(`üst üste binen oda alanı bir kez sayıldı (${commaNumber(cm2(overlap))} m²)`);
    if (cm2(voids) > 0) notes.push(`merdiven ve çift yükseklik boşluğu düşüldü (${commaNumber(cm2(voids))} m²)`);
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
      netArea: entry?.net ?? 0,
      openArea: entry?.open ?? 0,
      ...(cm2(garden) > 0 ? { gardenArea: cm2(garden) } : {}),
      deedGrossArea: u.deedGrossArea,
      roomCount: entry?.roomCount ?? 0,
      unplacedRooms: unplaced,
      roomSummary: entry?.roomSummary ?? null,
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
      ...(rows.some((r) => (r.gardenArea ?? 0) > 0) ? { gardenArea: cm2(rows.reduce((s, r) => s + (r.gardenArea ?? 0), 0)) } : {}),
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

/** "Daire 3+1 (tahmini)": the unit kind and the estimated room summary (an estimate, never a deed field). */
export const typeLabel = (r: { kindLabel: string; roomSummary: RoomSummary | null }): string => (r.roomSummary ? `${r.kindLabel} ${r.roomSummary.label} (tahmini)` : r.kindLabel);

/** The schedule as CSV for Excel in a Turkish locale: UTF-8 with a BOM, `;` separated, decimal comma, CRLF. */
export function scheduleToCsv(schedule: Schedule): string {
  const n = SCHEDULE_COLUMNS.length;
  const lines: string[] = [SCHEDULE_COLUMNS.map(csvCell).join(';')];
  const num = (v: number | null) => (v === null ? '' : commaNumber(v, 2));
  const pad = (cells: string[]) => [...cells, ...Array.from({ length: Math.max(0, n - cells.length) }, () => '')].map(csvCell).join(';');
  for (const r of schedule.rows) {
    lines.push([
      csvCell(r.blockName ?? ''), csvCell(r.unitNo ?? ''), csvCell(r.bbNo ?? ''), csvCell(r.name), csvCell(r.levelNames.join(' / ')), csvCell(typeLabel(r)),
      r.removed ? '' : num(r.netArea), r.removed ? '' : num(r.openArea), num(r.deedGrossArea), csvCell(r.notes.join('; ')),
    ].join(';'));
  }
  for (const l of schedule.totals.perLevel) lines.push(pad([`${l.name} toplamı`, '', '', '', '', '', num(l.netArea), num(l.openArea)]));
  if (schedule.totals.unmapped.netArea > 0 || schedule.totals.unmapped.openArea > 0) {
    lines.push(pad(['Eşlenmemiş katlar', '', '', '', '', '', num(schedule.totals.unmapped.netArea), num(schedule.totals.unmapped.openArea)]));
  }
  lines.push(pad([`Bina toplamı (${schedule.totals.unitCount} bağımsız bölüm)`, '', '', '', '', '', num(schedule.totals.netArea), num(schedule.totals.openArea)]));
  // P3-2m: the gardens, outside the building total.
  if (schedule.totals.gardenArea !== undefined) lines.push(pad(['Bahçe (bina toplamına dahil değil)', '', '', '', '', '', '', '', '', `${num(schedule.totals.gardenArea)} m²`]));
  for (const t of [schedule.totals.note, `Alanlar ${schedule.areaLabel}dır.`, schedule.areaBasisNote, schedule.toleranceNote, schedule.notice]) lines.push(pad([t]));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
