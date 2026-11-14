import pc from 'polygon-clipping';
import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import { ceilingElevationAt } from './ceilingAreas';
import { homePlan, type HomePlanInput, type HomePlanSpace } from './homePlan';
import { homeStairs } from './homeStairs';
import { homeViewAngle } from './homeView';
import { minAreaRect, pointInPolygon, polygonArea } from './polygon';
import {
  commaNumber,
  hasPlanPolygon,
  NET_AREA_LABEL,
  PLAN_EXPORT_NOTICE,
  PLAN_EXPORT_TOLERANCE_NOTE,
  planLevels,
  planRoomNumbers,
} from './planCommon';
import { raisedOutline } from './raisedAreas';

/**
 * P3-8c §4: the net area table of a home (pure). Rows per room, three groups with subtotals and a total; the figures are
 * "taramadan net alan" (`PlanRoom.netArea`), never gross areas.
 */

export const AREA_TABLE_GROUPS = [
  { key: 'INDOOR', title: 'İç mekân' },
  { key: 'OUTDOOR', title: 'Açık alan' },
  { key: 'CIRCULATION', title: 'Merdiven ve sirkülasyon' },
] as const;
export type AreaGroupKey = (typeof AREA_TABLE_GROUPS)[number]['key'];

/** The head of the table, in order (the 1,80 m column sits before "Not"). */
export const AREA_TABLE_COLUMNS = ['No', 'Oda', 'Tür', 'Kat', 'Net m²', 'Net h (m)', 'Kısa kenar (m)', '1,80 m altı m²', 'Not'] as const;

/** Passage height below which a space is closed off (app rule, cf. PAİY 31). */
export const LOW_HEADROOM = 1.8;
/** Value of the 1,80 m column when the room has no sloped or lowered ceiling data. */
export const BELOW_UNKNOWN = 'bilinmiyor';

/** PAİY 29 minimums (docs/agents/building-architect.md, verified 2026-11-04): narrow side (m), net area (m²). Notes only. */
export const PAIY29_MINIMUMS: Readonly<Record<string, { label: string; short?: number; area?: number }>> = {
  LIVING: { label: 'oturma odası', short: 3.0, area: 12 },
  BEDROOM: { label: 'yatak odası', short: 2.5, area: 9 },
  KIDS: { label: 'yatak odası', short: 2.5, area: 9 },
  KITCHEN: { label: 'mutfak', short: 1.5, area: 3.3 },
  BATHROOM: { label: 'banyo', short: 1.5, area: 3.0 },
  WC: { label: 'WC', short: 1.0, area: 1.2 },
  HALLWAY: { label: 'hol/koridor', short: 1.2 },
};

const TYPE_LABEL: Readonly<Record<string, string>> = {
  BATHROOM: 'Banyo', BEDROOM: 'Yatak odası', DINING: 'Yemek odası', HALLWAY: 'Koridor', KIDS: 'Çocuk odası', KITCHEN: 'Mutfak',
  LAUNDRY: 'Çamaşır odası', LIVING: 'Salon', OFFICE: 'Ofis', OUTDOOR: 'Açık alan', RETAIL: 'Mağaza', STUDY: 'Çalışma odası', WC: 'WC',
};
export function roomKindLabel(kind: string, roomType: string | null): string {
  if (kind === 'STAIR_HALL') return 'Merdiven holü';
  if (kind === 'OUTDOOR') return 'Açık alan';
  if (kind === 'CORRIDOR') return 'Koridor';
  if (roomType && TYPE_LABEL[roomType]) return TYPE_LABEL[roomType]!;
  return kind === 'OTHER' ? 'Diğer' : 'Oda';
}
export function areaGroupOf(kind: string, roomType: string | null): AreaGroupKey {
  if (kind === 'OUTDOOR' || roomType === 'OUTDOOR') return 'OUTDOOR';
  if (kind === 'STAIR_HALL') return 'CIRCULATION';
  return 'INDOOR';
}

export interface AreaTableRow {
  spaceId: string;
  /** `Z-01`; null for a room that is not placed (never numbered, never counted). */
  number: string | null;
  name: string;
  typeLabel: string;
  levelId: string;
  levelName: string;
  group: AreaGroupKey;
  placed: boolean;
  invalid: boolean;
  /** Net area as counted in the table, m² (rounded to 0.01): `netAreaScan` minus any stair void above a stair. */
  netArea: number;
  /** `PlanRoom.netArea` as scanned, m² (rounded to 0.01). */
  netAreaScan: number;
  /** Stair void taken off this room because the stair is counted on the level below, m² (0 when none). */
  stairVoid: number;
  /** Metres from `ceilingHeight`; null when unknown. */
  netHeight: number | null;
  /** Short side of the room's smallest bounding rectangle, metres; null without a polygon. */
  shortSide: number | null;
  /** m² below 1,80 m clear height, or null when the room has no sloped or lowered ceiling data ('bilinmiyor'). */
  below180: number | null;
  notes: string[];
  /** In the subtotals and the total (placed); see `nested`. */
  counted: boolean;
  /**
   * Lies wholly inside another counted room of the level: its floor is already part of that room's area, so the row keeps its own
   * area but is left out of the subtotal and the total.
   */
  nested: boolean;
}
export interface AreaTableGroup {
  key: AreaGroupKey;
  title: string;
  rows: AreaTableRow[];
  /** Sum of the counted, non-nested rows, m² (the printed rows add up exactly). */
  subtotal: number;
}
export interface AreaTable {
  columns: readonly string[];
  groups: AreaTableGroup[];
  rows: AreaTableRow[];
  /** iç mekân + merdiven ve sirkülasyon; the open areas are listed but never folded in. */
  total: number;
  placedCount: number;
  roomCount: number;
  totalLabel: string;
  notes: string[];
  notice: string;
  toleranceNote: string;
  areaLabel: string;
}
export interface AreaTableOptions {
  zeroLevelId?: string | null;
}

const cm2 = (v: number) => Math.round(v * 100) / 100;
type Ring = [number, number][];
const ring = (r: readonly Vec2[]): Ring => r.map(([x, z]) => [Math.round(x * 1000) / 1000, Math.round(z * 1000) / 1000] as [number, number]);

/** m² of `room` below `LOW_HEADROOM`, by sampling a grid (<= 2 cm); null when the room carries no ceiling data to judge. */
export function areaBelowHeadroom(room: HomePlanSpace['room'], limit = LOW_HEADROOM): number | null {
  const h = room.ceilingHeight;
  if (typeof h !== 'number' || !Number.isFinite(h)) return null;
  const areas = room.ceilingAreas ?? [];
  const raised = room.raisedAreas ?? [];
  const poly = room.floorPolygon.map((p) => [p[0], p[1]] as Vec2);
  if (h < limit) return polygonArea(poly);
  if (areas.length === 0 && !room.ceilingFrame && raised.length === 0) return null;
  const xs = poly.map((p) => p[0]), zs = poly.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  const step = Math.max(0.02, Math.sqrt(((x1 - x0) * (z1 - z0)) / 160000));
  const raisedRings = raised.map((a) => ({ ring: raisedOutline(a), elevation: a.elevation }));
  const doc = { ceilingHeight: h, ceilingAreas: [...areas], floorPolygon: poly, ceilingFrame: room.ceilingFrame };
  let hits = 0;
  for (let x = x0 + step / 2; x < x1; x += step) {
    for (let z = z0 + step / 2; z < z1; z += step) {
      if (!pointInPolygon([x, z], poly)) continue;
      let clear = ceilingElevationAt(doc, x, z);
      for (const r of raisedRings) if (pointInPolygon([x, z], r.ring)) clear -= r.elevation;
      if (clear < limit) hits++;
    }
  }
  return hits * step * step;
}

const inTotals = (g: AreaGroupKey) => g !== 'OUTDOOR';

/** Space ids whose floor lies wholly inside another placed, valid room of the same level (and the same totalling class). */
function nestedRooms(input: HomePlanInput, rooms: ReadonlyMap<string, Vec2[]>): Set<string> {
  const out = new Set<string>();
  const cand = input.spaces.filter((s) => rooms.has(s.id) && !s.room.invalid);
  for (const inner of cand) {
    const ip = rooms.get(inner.id)!;
    const ia = polygonArea(ip);
    for (const outer of cand) {
      if (outer === inner || outer.levelId !== inner.levelId) continue;
      if (inTotals(areaGroupOf(outer.kind, outer.roomType)) !== inTotals(areaGroupOf(inner.kind, inner.roomType))) continue;
      const op = rooms.get(outer.id)!;
      const oa = polygonArea(op);
      if (ia > oa + 1e-6 || (Math.abs(ia - oa) <= 1e-6 && inner.id < outer.id)) continue;
      try {
        const rest = pc.difference([[ring(ip)]], [[ring(op)]]);
        let a = 0;
        for (const poly of rest) poly.forEach((r, i) => (a += (i === 0 ? 1 : -1) * polygonArea(r as Vec2[])));
        if (a < 0.005) { out.add(inner.id); break; }
      } catch {
        /* a failed clip leaves both rooms counted */
      }
    }
  }
  return out;
}

/** m² of each upper-level room taken up by a stair opening (the stair is counted on its lower level). */
function stairVoids(input: HomePlanInput, rooms: ReadonlyMap<string, Vec2[]>): Map<string, number> {
  const out = new Map<string, number>();
  const spacesOf = new Map<string, HomePlanSpace[]>();
  for (const s of input.spaces) spacesOf.set(s.levelId, [...(spacesOf.get(s.levelId) ?? []), s]);
  for (const st of homeStairs(input)) {
    if (!st.upperLevelId || st.stairwell.length === 0) continue;
    for (const s of spacesOf.get(st.upperLevelId) ?? []) {
      const poly = rooms.get(s.id);
      if (!poly) continue;
      try {
        const hole = pc.intersection([[ring(poly)]], st.stairwell.map((r) => [ring(r)] as [Ring]));
        let a = 0;
        for (const p of hole) p.forEach((r, i) => (a += (i === 0 ? 1 : -1) * polygonArea(r as Vec2[])));
        if (a > 0.005) out.set(s.id, (out.get(s.id) ?? 0) + a);
      } catch {
        /* a failed clip leaves the room as scanned */
      }
    }
  }
  return out;
}

export function homeAreaTable(input: HomePlanInput, options: AreaTableOptions = {}): AreaTable {
  const levels = planLevels(input, options.zeroLevelId);
  const levelOf = new Map(levels.map((l) => [l.id, l]));
  const numbers = planRoomNumbers(input, homeViewAngle(input), options.zeroLevelId);
  const homeRooms = new Map<string, Vec2[]>();
  const planRoomOf = new Map<string, ReturnType<typeof homePlan>['rooms'][number]>();
  for (const l of input.levels) for (const r of homePlan(input, l.id).rooms) planRoomOf.set(r.spaceId, r);
  for (const s of input.spaces) {
    if (s.placed && hasPlanPolygon(s)) homeRooms.set(s.id, s.room.floorPolygon.map((p) => { const h = spaceToHome(s, 0, p); return [h.x, h.z] as Vec2; }));
  }
  const voids = stairVoids(input, homeRooms);
  const nested = nestedRooms(input, homeRooms);

  const rows: AreaTableRow[] = [];
  const levelOrder = new Map(levels.map((l, i) => [l.id, i]));
  for (const s of input.spaces) {
    const pr = planRoomOf.get(s.id);
    if (!pr) continue;
    const lvl = levelOf.get(s.levelId);
    const placed = s.placed && hasPlanPolygon(s);
    const scan = cm2(pr.netArea);
    const stairVoid = placed ? cm2(Math.min(voids.get(s.id) ?? 0, scan)) : 0;
    const net = cm2(scan - stairVoid);
    const rect = pr.polygon.length >= 3 ? minAreaRect(pr.polygon) : null;
    const shortSide = rect ? rect.width : null;
    const notes: string[] = [];
    if (s.room.invalid) notes.push('geçersiz oda, alan yok');
    else if (!s.placed) notes.push('yerleştirilmemiş, toplama girmez');
    if (nested.has(s.id)) notes.push('üst üste biniyor, toplama dahil değil');
    else if (pr.overlaps) notes.push('üst üste biniyor');
    if (stairVoid > 0) notes.push(`boşluk: merdiven ${commaNumber(stairVoid)} m² (alt katta sayıldı)`);
    const min = s.kind === 'CORRIDOR' ? PAIY29_MINIMUMS.HALLWAY : s.roomType ? PAIY29_MINIMUMS[s.roomType] : undefined;
    if (min && !s.room.invalid) {
      if (min.area !== undefined && net < min.area - 0.005) notes.push(`PAİY 29 ${min.label} asgarisi ${commaNumber(min.area)} m² altında`);
      if (min.short !== undefined && shortSide !== null && shortSide < min.short - 0.005) notes.push(`PAİY 29 ${min.label} kısa kenar asgarisi ${commaNumber(min.short)} m altında`);
    }
    const below = placed ? areaBelowHeadroom(s.room) : null;
    rows.push({
      spaceId: s.id,
      number: placed ? numbers.get(s.id) ?? null : null,
      name: s.room.name,
      typeLabel: roomKindLabel(s.kind, s.roomType),
      levelId: s.levelId,
      levelName: lvl?.name ?? '',
      group: areaGroupOf(s.kind, s.roomType),
      placed: s.placed,
      invalid: s.room.invalid,
      netArea: net,
      netAreaScan: scan,
      stairVoid,
      netHeight: typeof s.room.ceilingHeight === 'number' && Number.isFinite(s.room.ceilingHeight) ? s.room.ceilingHeight : null,
      shortSide,
      below180: below === null ? null : cm2(below),
      notes,
      counted: placed,
      nested: nested.has(s.id),
    });
  }
  rows.sort((a, b) => (levelOrder.get(a.levelId) ?? 0) - (levelOrder.get(b.levelId) ?? 0)
    || (a.number === null ? 1 : 0) - (b.number === null ? 1 : 0)
    || (a.number ?? '').localeCompare(b.number ?? '') || a.name.localeCompare(b.name, 'tr') || (a.spaceId < b.spaceId ? -1 : 1));

  const groups: AreaTableGroup[] = AREA_TABLE_GROUPS.map((g) => {
    const gr = rows.filter((r) => r.group === g.key);
    return { key: g.key, title: g.title, rows: gr, subtotal: cm2(gr.filter((r) => r.counted && !r.nested).reduce((sum, r) => sum + r.netArea, 0)) };
  });
  const sub = (k: AreaGroupKey) => groups.find((g) => g.key === k)!.subtotal;
  const eligible = rows.filter((r) => !r.invalid);
  const placedCount = eligible.filter((r) => r.counted).length;
  const total = cm2(sub('INDOOR') + sub('CIRCULATION'));
  return {
    columns: AREA_TABLE_COLUMNS,
    groups,
    rows,
    total,
    placedCount,
    roomCount: eligible.length,
    totalLabel: `Toplam (yerleştirilmiş ${placedCount}/${eligible.length} oda)`,
    notes: ['Açık alan toplama dahil değildir.', 'Her alan taramadan net alandır; brüt alan verilmez.'],
    notice: PLAN_EXPORT_NOTICE,
    toleranceNote: PLAN_EXPORT_TOLERANCE_NOTE,
    areaLabel: NET_AREA_LABEL,
  };
}

/** A CSV cell: quoted when it holds `;`, `"` or a line break; text starting with `= + - @` gets a leading apostrophe. */
function cell(value: string, text: boolean): string {
  let v = value.replace(/[\r\n]+/g, ' ');
  if (text && /^[=+\-@\t]/.test(v)) v = `'${v}`;
  return /[;"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/**
 * The table as CSV for Excel in a Turkish locale: UTF-8 with a byte order mark, `;` separated, decimal comma, CRLF.
 * Group headings, subtotals, the total and the §8 wording follow the rows.
 */
export function areaTableToCsv(table: AreaTable): string {
  const lines: string[] = [];
  const line = (cells: (string | null)[], textFrom = 0) => lines.push(cells.map((c, i) => cell(c ?? '', i >= textFrom || c === null)).join(';'));
  line([...table.columns]);
  const n = table.columns.length;
  const pad = (a: (string | null)[]) => [...a, ...Array.from({ length: n - a.length }, () => '')];
  const num = (v: number | null) => (v === null ? '' : commaNumber(v, 2));
  for (const g of table.groups) {
    if (g.rows.length === 0) continue;
    line(pad([g.title]));
    for (const r of g.rows) {
      lines.push([
        cell(r.number ?? '', true), cell(r.name, true), cell(r.typeLabel, true), cell(r.levelName, true),
        num(r.netArea), num(r.netHeight), num(r.shortSide), r.below180 === null ? BELOW_UNKNOWN : num(r.below180),
        cell(r.notes.join('; '), true),
      ].join(';'));
    }
    line(pad([`${g.title} ara toplam`, '', '', '', num(g.subtotal)]));
  }
  line(pad([table.totalLabel, '', '', '', num(table.total)]));
  for (const t of [...table.notes, table.areaLabel === NET_AREA_LABEL ? 'Alanlar taramadan net alandır.' : '', table.toleranceNote, table.notice]) {
    if (t) line(pad([t]));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
