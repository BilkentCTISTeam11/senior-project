/**
 * CV3-09 §4.2 — interior resolution. `resolveInterior` turns the interior grid of a storage module (integer millimetres,
 * §3.2) into the exact layout the generators draw: bays left to right, zones bottom to top, every boundary an integer
 * in 0.1 mm units. It rejects, never clamps (CV3-00 §4.2): a shape that breaks the revision's declared bounds or a size
 * rule is a list of `CarcassIssue`s, surfaced by `resolveConfig` as `CONFIG_INVALID` rejections.
 * `fitInterior` is the editor's helper for a width or height change; the server never calls it.
 *
 * Frame: every coordinate is relative to the clear box (x = 0 at the inner face of the left side, y = 0 at the top face
 * of the bottom panel), in 0.1 mm units. Callers add their own offsets. Dividers (vertical between bays, horizontal
 * between zones) are `panelT` thick and are taken out of the clear size before the bays and zones are laid out.
 */
import {
  STORAGE_BAY_W_MM,
  STORAGE_ZONE_H_MM,
  isStorageModuleType,
  storageInteriorSizeIssues,
  type ConfigModuleType,
  type ConfigStorageInteriorDeclaration,
  type StorageInterior,
  type StorageZoneFront,
  type StorageZoneKind,
} from '@keyif/scene-schema';
import { type LineCarcass } from '../carcass/constants';
import type { CarcassIssue } from '../carcass/partFormat';
import { DRAWERS_N_RANGE, SHELVES_N_RANGE, UNITS_PER_MM, zoneMaxUnits, zoneMinUnits } from './constants';

export interface ResolvedZone {
  /** `b${bay}z${zone}`, 1-based; independent of the module width. */
  key: string;
  kind: StorageZoneKind;
  front: StorageZoneFront;
  /** Shelves (SHELVES) or drawers (DRAWERS); 0 for HANG. */
  n: number;
  /** Clear span in units, bottom (`y0`) to top (`y1`), relative to the clear box. */
  y0: number;
  y1: number;
  /** All of the zone's LED strips are switched off (only matters with the interior's `led`; absent = lit). */
  ledOff?: true;
  /** SHELVES: single cells switched off, bit i = cell i counted from the top (the schema's `ledOff`). */
  ledCellsOff?: number;
}

export interface ResolvedBay {
  /** 1-based. */
  index: number;
  /** Clear span in units, relative to the left inner face. */
  x0: number;
  x1: number;
  zones: ResolvedZone[];
  hinge: 'L' | 'R';
}

export interface ResolvedInterior {
  bays: ResolvedBay[];
  /** The top box span in units (same frame, above the zones and one divider), or null. */
  topBox: [number, number] | null;
  /** CV3-09r-6: the LED strip option is on (absent = off). */
  led?: true;
}

export interface ResolveInteriorInput {
  moduleType: ConfigModuleType;
  /** The revision's declared interior bounds (payload v2). */
  declared: ConfigStorageInteriorDeclaration | undefined;
  /** The config's interior; absent takes `declared.default`. */
  interior: StorageInterior | undefined;
  /**
   * Units. Between the two sides, dividers not yet taken out (`STORAGE`, `STORAGE_SLIDING`). For `STORAGE_CORNER` one
   * clear length per leg `[A, B]`: each bay is a leg (09c: the leg lengths of `cornerLegsOf`).
   */
  clearW: number | readonly [number, number];
  /** Units. Between the bottom and the top panel, below the top box; zone dividers not yet taken out. */
  clearH: number;
  /** Panel thickness in units (`LineCarcass.panelT`, even units). */
  panelT: number;
  /** Units; the height of the top box above the zones (0 or absent = none). */
  topBox?: number;
}

export type ResolveInteriorResult = { ok: true; interior: ResolvedInterior } | { ok: false; issues: CarcassIssue[] };

/** Millimetres to units, exactly (an integer in, an integer out). */
export const mmToUnits = (mm: number): number => mm * UNITS_PER_MM;

/** `panelT` of a line in even 0.1 mm units, as `frameOf` rounds it. */
export const panelUnitsOf = (line: Pick<LineCarcass, 'panelT'>): number => 2 * Math.round((line.panelT * 10_000) / 2);

/** The clear box a storage envelope leaves between its panels, in units (`width`, `height` in metres). */
export function storageClearOf(
  envelope: { width: number; height: number },
  line: Pick<LineCarcass, 'panelT' | 'plinthH'>,
  topBoxMm = 0,
): { clearW: number; clearH: number; topBox: number; panelT: number } {
  const pT = panelUnitsOf(line);
  const even = (m: number) => 2 * Math.round((m * 10_000) / 2);
  const topBox = mmToUnits(topBoxMm);
  const clearW = even(envelope.width) - 2 * pT;
  // Bottom and top panel; a top box sits above one more divider.
  const clearH = even(envelope.height) - even(line.plinthH) - 2 * pT - (topBox > 0 ? topBox + pT : 0);
  return { clearW, clearH, topBox, panelT: pT };
}

const even = (n: number) => n - (n % 2);

export function resolveInterior(input: ResolveInteriorInput): ResolveInteriorResult {
  const { moduleType, declared, clearH, panelT } = input;
  const issues: CarcassIssue[] = [];
  const issue = (reason: CarcassIssue['reason'], part?: string) => {
    if (!issues.some((i) => i.reason === reason && i.part === part)) issues.push(part === undefined ? { reason } : { reason, part });
  };
  // Filler and end panel carry no interior at all.
  if (moduleType === 'STORAGE_FILLER' || moduleType === 'STORAGE_END_PANEL' || !isStorageModuleType(moduleType)) {
    if (input.interior !== undefined) issue('interior-shape');
    return issues.length ? { ok: false, issues } : { ok: true, interior: { bays: [], topBox: null } };
  }
  const interior = input.interior ?? declared?.default;
  if (!declared || !interior) return { ok: false, issues: [{ reason: 'interior-shape' }] };

  // The size bound of §3.2 (R5): too many zones or too many bytes. Also enforced by the schema; here it is the
  // engine's own `CONFIG_INVALID` path.
  if (storageInteriorSizeIssues(interior).length) issue('interior-shape');
  const bays = interior.bays;
  const corner = moduleType === 'STORAGE_CORNER';
  if (bays.length < declared.bays.min || bays.length > declared.bays.max || (corner && bays.length !== 2)) issue('interior-shape');
  if (!bays.length) return { ok: false, issues };

  // Bay widths: fixed ones in units, the rest share what is left; at least one must be free (not for a corner leg). The
  // first failure ends the width step: later checks would only compute on a width that is already wrong.
  const legs = typeof input.clearW === 'number' ? null : input.clearW;
  const minW = mmToUnits(declared.bayWidth.min);
  const maxW = mmToUnits(declared.bayWidth.max);
  const widths: (number | null)[] = bays.map((bay) => (bay.w === undefined ? null : mmToUnits(bay.w)));
  const free = widths.filter((w) => w === null).length;
  let bayW: number[] = bays.map(() => 0);
  const widthIssue = () => {
    issue('interior-shape');
    return false;
  };
  const widthsOk = (): boolean => {
    if (!corner && free === 0) return widthIssue();
    if (widths.some((w) => w !== null && (w < minW || w > maxW))) return widthIssue();
    if (corner) {
      // Each leg is one bay; a fixed width must equal its leg.
      if (!legs) return widthIssue();
      bayW = bays.map((_, i) => legs[i] ?? 0);
      return widths.every((w, i) => w === null || w === bayW[i]) || widthIssue();
    }
    if (typeof input.clearW !== 'number') return widthIssue();
    const avail = input.clearW - (bays.length - 1) * panelT;
    const fixed = widths.reduce<number>((sum, w) => sum + (w ?? 0), 0);
    const rest = avail - fixed;
    if (free && rest <= 0) return widthIssue();
    const share = free ? even(Math.floor(rest / free)) : 0;
    const lastFree = widths.lastIndexOf(null);
    bayW = widths.map((w, i) => w ?? (i === lastFree ? rest - share * (free - 1) : share));
    return !bayW.some((w, i) => widths[i] === null && (w < minW || w > maxW)) || widthIssue();
  };
  widthsOk();

  // Zones of every bay.
  const resolvedBays: ResolvedBay[] = [];
  let x = 0;
  bays.forEach((bay, bi) => {
    const bayKey = `b${bi + 1}`;
    const zones = bay.zones;
    if (!zones.length || zones.length > declared.zonesMax) issue('interior-shape', bayKey);
    const remainders = zones.filter((z) => z.h === undefined).length;
    if (remainders !== 1) issue('interior-shape', bayKey);
    const fixed = zones.map((z) => (z.h === undefined ? null : mmToUnits(z.h)));
    const avail = clearH - Math.max(zones.length - 1, 0) * panelT;
    const rest = avail - fixed.reduce<number>((sum, h) => sum + (h ?? 0), 0);
    const resolvedZones: ResolvedZone[] = [];
    let y = 0;
    zones.forEach((zone, zi) => {
      const key = `${bayKey}z${zi + 1}`;
      if (!declared.zoneKinds.includes(zone.kind)) issue('zone-kind', key);
      if (!declared.fronts.includes(zone.front)) issue('zone-front', key);
      if (moduleType === 'STORAGE_SLIDING' && zone.front !== 'OPEN') issue('zone-front', key);
      const range = zone.kind === 'SHELVES' ? SHELVES_N_RANGE : zone.kind === 'DRAWERS' ? DRAWERS_N_RANGE : null;
      const nOk = range ? zone.n !== undefined && zone.n >= range.min && zone.n <= range.max : zone.n === undefined;
      if (!nOk) issue('zone-count', key);
      const n = zone.n ?? 0;
      const h = fixed[zi] ?? (remainders === 1 ? rest : 0);
      if (fixed[zi] === null && rest <= 0) issue('zone-height', key);
      if (nOk) {
        const max = zoneMaxUnits(zone.kind, n);
        if (h < zoneMinUnits(zone.kind, n, panelT) || (max !== null && h > max)) issue('zone-height', key);
      }
      resolvedZones.push({ key, kind: zone.kind, front: zone.front, n, y0: y, y1: y + h, ...(zone.led === false ? { ledOff: true as const } : {}), ...(zone.kind === 'SHELVES' && zone.ledOff ? { ledCellsOff: zone.ledOff } : {}) });
      y += h + panelT;
    });
    const w = bayW[bi] ?? 0;
    resolvedBays.push({ index: bi + 1, x0: x, x1: x + w, zones: resolvedZones, hinge: bay.hinge ?? 'L' });
    x += w + panelT;
  });
  // A corner's fronts are all open or all doors (GLASS has no corner front).
  if (corner) {
    const fronts = new Set(bays.flatMap((b) => b.zones.map((z) => z.front)));
    if (fronts.has('GLASS') || fronts.size > 1) {
      for (const bay of resolvedBays) for (const z of bay.zones) issue('zone-front', z.key);
    }
  }
  if (issues.length) return { ok: false, issues };
  const topBox = input.topBox && input.topBox > 0 ? ([clearH + panelT, clearH + panelT + input.topBox] as [number, number]) : null;
  return { ok: true, interior: { bays: resolvedBays, topBox, ...(interior.led ? { led: true as const } : {}) } };
}

export interface FitSize {
  /** Units, as `ResolveInteriorInput` (a single clear width). */
  clearW: number;
  clearH: number;
}

/**
 * The interior a width or height change turns into: fixed `w` and `h` values scale by the change of the clear size,
 * round to whole millimetres and stay inside the declared and schema bounds (a drawer zone also inside its count's bounds); bays and zones without a size (the
 * remainder) absorb the rest. Nothing is dropped or added. The result may still fail `resolveInterior` (a zone no
 * longer has room); the editor then refuses the resize with that issue. Never returns a size outside the declared
 * bounds.
 */
export function fitInterior(interior: StorageInterior, from: FitSize, to: FitSize, declared: ConfigStorageInteriorDeclaration): StorageInterior {
  const rw = from.clearW > 0 ? to.clearW / from.clearW : 1;
  const rh = from.clearH > 0 ? to.clearH / from.clearH : 1;
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
  return {
    ...(interior.led ? { led: interior.led } : {}),
    bays: interior.bays.map((bay) => {
      const { w, zones, ...rest } = bay;
      return {
        ...rest,
        ...(w === undefined ? {} : { w: clamp(Math.round(w * rw), Math.max(declared.bayWidth.min, STORAGE_BAY_W_MM.min), Math.min(declared.bayWidth.max, STORAGE_BAY_W_MM.max)) }),
        zones: zones.map((zone) => {
          const { h, ...zrest } = zone;
          if (h === undefined) return zrest;
          // A drawer zone is also bounded by its count (`n × 0.12 m` to `n × 0.32 m`): scaling past it would leave the interior
          // infeasible for a reason the user never touched (the vestiyer's one-drawer zone at any height above its default).
          const kindMin = zone.kind === 'DRAWERS' ? zoneMinUnits('DRAWERS', zone.n ?? 0, 0) / UNITS_PER_MM : STORAGE_ZONE_H_MM.min;
          const kindMax = zone.kind === 'DRAWERS' ? (zoneMaxUnits('DRAWERS', zone.n ?? 0) ?? Infinity) / UNITS_PER_MM : STORAGE_ZONE_H_MM.max;
          const lo = Math.max(STORAGE_ZONE_H_MM.min, kindMin);
          const hi = Math.max(lo, Math.min(STORAGE_ZONE_H_MM.max, kindMax));
          return { ...zrest, h: clamp(Math.round(h * rh), lo, hi) };
        }),
      };
    }),
  };
}
