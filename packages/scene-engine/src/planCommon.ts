import { spaceToHome, type Vec2 } from '@keyif/scene-schema';
import type { HomePlanInput, HomePlanSpace } from './homePlan';
import { rotatePlanPoint } from './homeView';
import { levelFloorReference } from './levelFloor';

/**
 * P3-8c shared helpers of the plan drawing and the area table: wording, Turkish number formats, the room numbers and
 * the relative level marks (kot). Pure.
 */

/** §8 of the P3-8c spec, verbatim: on every DXF (note layer) and on the area table. */
export const PLAN_EXPORT_NOTICE =
  'Tarama ile üretilmiş rölöve taslağı. Ölçülmüş rölöve, mimari proje veya ruhsat belgesi değildir; imzasız ve onaysızdır. ' +
  'Resmi işlemlerde (iskan, ruhsat/tadilat, tapu, kat mülkiyeti, sigorta, satış) kullanılamaz. Ölçüler ve alanlar doğrulanmalıdır. ' +
  'Alanlar tapu/iskan alanı değildir.';
/** Printed until the laser-meter check of §8 exists. */
export const PLAN_EXPORT_TOLERANCE_NOTE = 'Tolerans doğrulanmadı.';
export const PLAN_EXPORT_OUTER_WALL_NOTE = 'Dış duvar kalınlığı tahminidir.';
export const PLAN_EXPORT_KOT_NOTE = 'Kotlar bağıl kottur; mutlak kot verilmez.';
/** What the app calls areas wherever they are shown. */
export const NET_AREA_LABEL = 'taramadan net alan';

/** 12.4 -> "12,40"; never "-0,00". */
export function commaNumber(value: number, digits = 2): string {
  const s = (Math.abs(value) < 0.5 * 10 ** -digits ? 0 : value).toFixed(digits);
  return s.replace('.', ',');
}
export const formatArea = (m2: number): string => `${commaNumber(m2, 2)} m²`;
/** A relative level mark: "±0,00", "+2,85", "-2,85" (metres, centimetre precision). */
export function formatKot(metres: number): string {
  const cm = Math.round(metres * 100);
  if (cm === 0) return '±0,00';
  return `${cm > 0 ? '+' : '-'}${commaNumber(Math.abs(cm) / 100, 2)}`;
}

export const hasPlanPolygon = (s: HomePlanSpace): boolean =>
  !s.room.invalid &&
  s.room.floorPolygon.length >= 3 &&
  s.room.floorPolygon.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])) &&
  (!s.placed || (Number.isFinite(s.x) && Number.isFinite(s.z) && Number.isFinite(s.rotationY)));

export interface PlanLevelInfo {
  id: string;
  name: string;
  /** Room-number prefix: Z (the ±0,00 level), 1, 2 ... above it, B, B2 ... below it. */
  prefix: string;
  /** Finished floor relative to the ±0,00 level, metres. */
  kot: number;
}

/** The level marked ±0,00: `zeroLevelId` if known, else the level with an entrance connection, else the lowest level at or above 0. */
export function planZeroLevel(input: HomePlanInput, zeroLevelId?: string | null): string | null {
  const levels = [...input.levels].sort((a, b) => a.sortOrder - b.sortOrder);
  if (levels.length === 0) return null;
  if (zeroLevelId && levels.some((l) => l.id === zeroLevelId)) return zeroLevelId;
  const spaceLevel = new Map(input.spaces.map((s) => [s.id, s.levelId]));
  const entranceLevels = new Set<string>();
  for (const c of input.connections) {
    if (c.kind === 'STAIR' || c.stale || c.spaceBId !== null || c.openingAId === null) continue;
    const l = spaceLevel.get(c.spaceAId);
    if (l) entranceLevels.add(l);
  }
  const entrance = levels.find((l) => entranceLevels.has(l.id));
  if (entrance) return entrance.id;
  return (levels.find((l) => l.elevation >= -1e-6) ?? levels[0]!).id;
}

const floorOf = (input: HomePlanInput, levelId: string): number => {
  const lvl = input.levels.find((l) => l.id === levelId)!;
  return lvl.elevation + (levelFloorReference(input, levelId, null) ?? 0);
};

/** Level prefixes and relative marks, in level order. */
export function planLevels(input: HomePlanInput, zeroLevelId?: string | null): PlanLevelInfo[] {
  const levels = [...input.levels].sort((a, b) => a.sortOrder - b.sortOrder);
  const zero = planZeroLevel(input, zeroLevelId);
  if (zero === null) return [];
  const zi = levels.findIndex((l) => l.id === zero);
  const zeroFloor = floorOf(input, zero);
  return levels.map((l, i) => {
    const rank = i - zi;
    const prefix = rank === 0 ? 'Z' : rank > 0 ? String(rank) : rank === -1 ? 'B' : `B${-rank}`;
    return { id: l.id, name: l.name?.trim() || (rank === 0 ? 'Zemin kat' : `Kat ${prefix}`), prefix, kot: floorOf(input, l.id) - zeroFloor };
  });
}

/**
 * Room numbers `Z-01`, `1-03`, `B-02`: placed, valid rooms only, per level in reading order of the turned plan (rows of
 * 0.5 m from the top, then left to right, then id). `angle` is `homeViewAngle(input)`. Stable for the same data.
 */
export function planRoomNumbers(input: HomePlanInput, angle: number, zeroLevelId?: string | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const level of planLevels(input, zeroLevelId)) {
    const rooms = input.spaces
      .filter((s) => s.levelId === level.id && s.placed && hasPlanPolygon(s))
      .map((s) => {
        const pts = s.room.floorPolygon.map((p) => {
          const h = spaceToHome(s, 0, p);
          return rotatePlanPoint([h.x, h.z], angle);
        });
        return { id: s.id, x: Math.min(...pts.map((p: Vec2) => p[0])), y: Math.min(...pts.map((p: Vec2) => p[1])) };
      })
      .sort((a, b) => Math.round(a.y * 2) - Math.round(b.y * 2) || a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    rooms.forEach((r, i) => out.set(r.id, `${level.prefix}-${String(i + 1).padStart(2, '0')}`));
  }
  return out;
}
