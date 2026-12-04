/**
 * CV3-09 §7.6 (09i) — the pure half of the interior editor: every edit of a storage module's `config.interior` (the bays and
 * zones grid, whole millimetres) as a function from the current interior to the next one, or a refusal. Nothing here reads the
 * scene or the store: the editor feeds it the resolved layout (`resolveStorageInteriorOf`) and writes the result through
 * `setModuleConfig({ interior })`, which has the last word (`resolveConfig`: bounds, drawer counts, the front rules).
 *
 * The edits keep the invariants of §3.2 themselves (exactly one remainder zone per bay, at least one free bay) and the R5 caps
 * (`STORAGE_ZONES_TOTAL_MAX` 24 zones, `STORAGE_INTERIOR_MAX_BYTES` 1.5 kB, the revision's own bay and zone limits); a divider
 * drag stays inside the bounds of the two zones (or bays) it moves. Nothing is clamped silently where the user did not ask for the
 * size: an edit that the engine would refuse is returned as is and the engine's reason is shown (see `interiorRefusalKey`).
 */
import {
  resolveStorageInteriorOf,
  storageClearOf,
  zoneMaxUnits,
  zoneMinUnits,
  UNITS_PER_MM,
  type ResolvedInterior,
  type TemplateCatalogEntry,
} from '@keyif/scene-engine';
import {
  STORAGE_BAY_W_MM,
  STORAGE_BAYS_MAX,
  STORAGE_ZONE_H_MM,
  STORAGE_ZONES_MAX,
  STORAGE_ZONES_TOTAL_MAX,
  isStorageModuleType,
  storageInteriorSizeIssues,
  type ConfigModuleType,
  type ConfigStorageInteriorDeclaration,
  type PlacedItem,
  type PlacedItemConfig,
  type StorageBay,
  type StorageInterior,
  type StorageZone,
  type StorageZoneFront,
  type StorageZoneKind,
} from '@keyif/scene-schema';

/** A divider drag moves in steps of this many millimetres (§7.6: snap 1 cm); keys and steppers move by `STEP_MM`. */
export const DRAG_SNAP_MM = 10;
export const STEP_MM = 10;
/** Phone targets (CV3-05 a11y rule). */
export const TARGET_PX = 44;

/** Why an edit was refused before the engine saw it (`editor.storage.interior.refuse.<reason>`). */
export type InteriorRefusal =
  | 'zones-cap'
  | 'size-cap'
  | 'bays-cap'
  | 'bay-zones-cap'
  | 'last-bay'
  | 'last-zone'
  | 'fixed-bays'
  | 'kind-unavailable'
  | 'front-unavailable'
  | 'count-range'
  | 'bounds'
  | 'nothing';
export const INTERIOR_REFUSALS: readonly InteriorRefusal[] = [
  'zones-cap', 'size-cap', 'bays-cap', 'bay-zones-cap', 'last-bay', 'last-zone', 'fixed-bays', 'kind-unavailable', 'front-unavailable', 'count-range', 'bounds', 'nothing',
];

export type InteriorEdit = { ok: true; interior: StorageInterior } | { ok: false; refusal: InteriorRefusal };
const ok = (interior: StorageInterior): InteriorEdit => ({ ok: true, interior });
const refuse = (refusal: InteriorRefusal): InteriorEdit => ({ ok: false, refusal });

/** 0-based address of a zone. */
export interface ZoneRef {
  bay: number;
  zone: number;
}
/** The engine's zone key (`b${bay}z${zone}`, 1-based). */
export const zoneKeyOf = (ref: ZoneRef): string => `b${ref.bay + 1}z${ref.zone + 1}`;

/** What the edits need to know about the module besides its interior. */
export interface InteriorContext {
  declared: ConfigStorageInteriorDeclaration;
  moduleType: ConfigModuleType;
  /** Clear height of the zones (below the top box), mm. */
  clearHmm: number;
  /** Divider thickness, mm. */
  panelMm: number;
}

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const zoneH = (z: { y0: number; y1: number }) => (z.y1 - z.y0) / UNITS_PER_MM;
const bayW = (b: { x0: number; x1: number }) => (b.x1 - b.x0) / UNITS_PER_MM;

export const baysMax = (ctx: InteriorContext) => Math.min(ctx.declared.bays.max, STORAGE_BAYS_MAX);
export const zonesMax = (ctx: InteriorContext) => Math.min(ctx.declared.zonesMax, STORAGE_ZONES_MAX);
const bayWidthBounds = (ctx: InteriorContext) => ({
  min: Math.max(ctx.declared.bayWidth.min, STORAGE_BAY_W_MM.min),
  max: Math.min(ctx.declared.bayWidth.max, STORAGE_BAY_W_MM.max),
});

/** Clear-height bounds of a zone of this kind and count, whole millimetres (the engine's `zoneMinUnits`/`zoneMaxUnits`, and the schema's). */
export function zoneBoundsMm(kind: StorageZoneKind, n: number, panelMm: number): { min: number; max: number } {
  const min = Math.ceil(zoneMinUnits(kind, n, Math.round(panelMm * UNITS_PER_MM)) / UNITS_PER_MM);
  const maxU = zoneMaxUnits(kind, n);
  return {
    min: Math.max(min, STORAGE_ZONE_H_MM.min),
    max: Math.min(maxU === null ? Infinity : Math.floor(maxU / UNITS_PER_MM), STORAGE_ZONE_H_MM.max),
  };
}

/** Whether `kind` takes a count and which. */
export const countRange = (kind: StorageZoneKind): { min: number; max: number } | null =>
  kind === 'SHELVES' ? { min: 0, max: 8 } : kind === 'DRAWERS' ? { min: 1, max: 5 } : null;

/** The R5 size bound as a refusal (too many zones, too many bytes). */
function sized(next: StorageInterior): InteriorEdit {
  const issues = storageInteriorSizeIssues(next);
  if (issues.includes('too-many-zones')) return refuse('zones-cap');
  if (issues.includes('too-large')) return refuse('size-cap');
  return ok(next);
}

export const zoneTotal = (interior: StorageInterior) => interior.bays.reduce((sum, b) => sum + b.zones.length, 0);

/** A zone's fixed height pulled into the bounds of its (new) kind and count. */
function fitHeight(zone: StorageZone, panelMm: number): void {
  if (zone.h === undefined) return;
  const b = zoneBoundsMm(zone.kind, zone.n ?? 0, panelMm);
  if (b.min <= b.max) zone.h = clamp(zone.h, b.min, b.max);
}

/** The shelf cells of a SHELVES zone: under its top and under each shelf. */
export const ledCellCount = (zone: StorageZone): number => (zone.n ?? 0) + 1;
/** Whether cell `cell` (from the top, 0-based) of a zone is lit while the module's LED option is on. */
export const cellLit = (zone: StorageZone, cell: number): boolean => zone.led !== false && !(((zone.ledOff ?? 0) >> cell) & 1);

/** The zone's LED keys made canonical for its kind and count: no stale bits, and every cell off is `led: false`. */
function fitLed(zone: StorageZone): void {
  if (zone.kind === 'DRAWERS') delete zone.led;
  if (zone.kind !== 'SHELVES' || zone.led === false) delete zone.ledOff;
  if (zone.ledOff === undefined) return;
  const all = (1 << ledCellCount(zone)) - 1;
  const mask = zone.ledOff & all;
  if (mask === 0 || mask === all) delete zone.ledOff;
  else zone.ledOff = mask;
  if (mask === all) zone.led = false;
}

// ───────────────────────────── one zone ─────────────────────────────

export function setKind(interior: StorageInterior, ref: ZoneRef, kind: StorageZoneKind, ctx: InteriorContext): InteriorEdit {
  if (!ctx.declared.zoneKinds.includes(kind)) return refuse('kind-unavailable');
  const next = clone(interior);
  const z = next.bays[ref.bay]?.zones[ref.zone];
  if (!z) return refuse('nothing');
  if (z.kind === kind) return ok(interior);
  const was = z.n;
  z.kind = kind;
  if (kind === 'HANG') delete z.n;
  else if (kind === 'DRAWERS') z.n = was !== undefined && was >= 1 ? Math.min(was, 5) : 2;
  else z.n = was ?? 2;
  if (!ctx.declared.fronts.includes(z.front)) z.front = ctx.declared.fronts[0]!;
  fitHeight(z, ctx.panelMm);
  fitLed(z);
  return sized(next);
}

export function setCount(interior: StorageInterior, ref: ZoneRef, n: number, ctx: InteriorContext): InteriorEdit {
  const next = clone(interior);
  const z = next.bays[ref.bay]?.zones[ref.zone];
  const range = z && countRange(z.kind);
  if (!z || !range) return refuse('nothing');
  if (!Number.isInteger(n) || n < range.min || n > range.max) return refuse('count-range');
  if (z.n === n) return ok(interior);
  z.n = n;
  fitHeight(z, ctx.panelMm);
  fitLed(z);
  return sized(next);
}

/** A corner's fronts are all one value (§3.2), so a front change there is the whole module's. */
export function setFront(interior: StorageInterior, ref: ZoneRef, front: StorageZoneFront, ctx: InteriorContext): InteriorEdit {
  if (!ctx.declared.fronts.includes(front)) return refuse('front-unavailable');
  const next = clone(interior);
  const z = next.bays[ref.bay]?.zones[ref.zone];
  if (!z) return refuse('nothing');
  if (ctx.moduleType === 'STORAGE_CORNER') for (const bay of next.bays) for (const zone of bay.zones) zone.front = front;
  else z.front = front;
  return sized(next);
}

/**
 * The clear height of a zone becomes `targetMm`. A fixed zone takes it; the remainder zone cannot be set directly, so the zone
 * next to it (above, else below) gives or takes the difference and the remainder follows.
 */
export function setZoneHeight(interior: StorageInterior, resolved: ResolvedInterior, ref: ZoneRef, targetMm: number): InteriorEdit {
  const next = clone(interior);
  const zones = next.bays[ref.bay]?.zones;
  const z = zones?.[ref.zone];
  const rz = resolved.bays[ref.bay]?.zones[ref.zone];
  if (!zones || !z || !rz) return refuse('nothing');
  const target = Math.round(targetMm);
  if (z.h !== undefined) {
    if (target < STORAGE_ZONE_H_MM.min || target > STORAGE_ZONE_H_MM.max) return refuse('bounds');
    if (z.h === target) return ok(interior);
    z.h = target;
    return sized(next);
  }
  const neighbour = zones[ref.zone + 1] ?? zones[ref.zone - 1];
  const rn = resolved.bays[ref.bay]!.zones[ref.zone + 1] ?? resolved.bays[ref.bay]!.zones[ref.zone - 1];
  if (!neighbour || !rn) return refuse('nothing');
  const h = Math.round(zoneH(rn) - (target - zoneH(rz)));
  if (h < STORAGE_ZONE_H_MM.min || h > STORAGE_ZONE_H_MM.max) return refuse('bounds');
  if (neighbour.h === h) return ok(interior);
  neighbour.h = h;
  return sized(next);
}

/** `deltaMm` more or less clear height for a zone (the stepper's press). */
export function stepZoneHeight(interior: StorageInterior, resolved: ResolvedInterior, ref: ZoneRef, deltaMm: number): InteriorEdit {
  const rz = resolved.bays[ref.bay]?.zones[ref.zone];
  if (!rz) return refuse('nothing');
  return setZoneHeight(interior, resolved, ref, Math.round(zoneH(rz)) + deltaMm);
}

// ───────────────────────────── dividers ─────────────────────────────

/** `lo..hi` made whole: the smallest integer not below `lo` and the largest not above `hi`, or null when none exists. */
const wholeRange = (lo: number, hi: number): [number, number] | null => {
  const a = Math.ceil(lo - 1e-9);
  const b = Math.floor(hi + 1e-9);
  return a <= b ? [a, b] : null;
};
const snapTo = (v: number, snap: number) => (snap > 1 ? Math.round(v / snap) * snap : Math.round(v));

/**
 * Moves the divider above zone `k` of a bay by `deltaMm` (positive = up), measured from the layout `resolved` of `interior`.
 * The two zones it separates change; a remainder zone absorbs. The move snaps to `snap` mm and stops at the bounds of both zones.
 */
export function moveZoneDivider(
  interior: StorageInterior,
  resolved: ResolvedInterior,
  bay: number,
  k: number,
  deltaMm: number,
  ctx: InteriorContext,
  snap = 1,
): InteriorEdit {
  const next = clone(interior);
  const zones = next.bays[bay]?.zones;
  const rzs = resolved.bays[bay]?.zones;
  const a = zones?.[k];
  const b = zones?.[k + 1];
  const ra = rzs?.[k];
  const rb = rzs?.[k + 1];
  if (!zones || !a || !b || !ra || !rb) return refuse('nothing');
  const [ha, hb] = [zoneH(ra), zoneH(rb)];
  const total = ha + hb;
  const ba = zoneBoundsMm(ra.kind, ra.n, ctx.panelMm);
  const bb = zoneBoundsMm(rb.kind, rb.n, ctx.panelMm);
  // `written` is the fixed zone whose height the move sets; the other one (the remainder, or the second fixed zone) takes the rest.
  const lowerWritten = b.h === undefined || a.h !== undefined;
  if (a.h === undefined && b.h === undefined) return refuse('nothing');
  const [written, bw, other, bo, hw, sign] = lowerWritten ? [a, ba, b, bb, ha, 1] : [b, bb, a, ba, hb, -1];
  const range = wholeRange(Math.max(bw.min, total - bo.max), Math.min(bw.max, total - bo.min));
  if (!range) return refuse('bounds');
  const target = clamp(snapTo(hw + sign * deltaMm, snap), range[0], range[1]);
  written.h = target;
  if (other.h !== undefined) other.h = total - target;
  return sized(next);
}

/** Moves the divider right of bay `k` by `deltaMm` (positive = right); bays without a width are fixed at their present size first, the last free one stays free. */
export function moveBayDivider(
  interior: StorageInterior,
  resolved: ResolvedInterior,
  k: number,
  deltaMm: number,
  ctx: InteriorContext,
  snap = 1,
): InteriorEdit {
  if (ctx.moduleType === 'STORAGE_CORNER') return refuse('fixed-bays');
  const next = clone(interior);
  const a = next.bays[k];
  const b = next.bays[k + 1];
  if (!a || !b) return refuse('nothing');
  const lastFree = next.bays.map((x) => x.w === undefined).lastIndexOf(true);
  next.bays.forEach((bay, i) => {
    if (bay.w === undefined && i !== lastFree) bay.w = Math.round(bayW(resolved.bays[i]!));
  });
  const ra = resolved.bays[k]!;
  const rb = resolved.bays[k + 1]!;
  const wa = a.w ?? bayW(ra);
  const wb = b.w ?? bayW(rb);
  const total = wa + wb;
  const bounds = bayWidthBounds(ctx);
  const lowerWritten = b.w === undefined || a.w !== undefined;
  const [written, hw, other, sign] = lowerWritten ? [a, wa, b, 1] : [b, wb, a, -1];
  const range = wholeRange(Math.max(bounds.min, total - bounds.max), Math.min(bounds.max, total - bounds.min));
  if (!range) return refuse('bounds');
  const target = clamp(snapTo(hw + sign * deltaMm, snap), range[0], range[1]);
  written.w = target;
  if (other.w !== undefined) other.w = total - target;
  return sized(next);
}

/** `deltaMm` more or less clear width for a bay (the phone stepper): the divider to its right moves, else the one on its left. */
export function stepBayWidth(interior: StorageInterior, resolved: ResolvedInterior, bay: number, deltaMm: number, ctx: InteriorContext): InteriorEdit {
  if (interior.bays.length < 2) return refuse('nothing');
  if (bay < interior.bays.length - 1) return moveBayDivider(interior, resolved, bay, deltaMm, ctx);
  return moveBayDivider(interior, resolved, bay - 1, -deltaMm, ctx);
}

// ───────────────────────────── bays ─────────────────────────────

export function canAddBay(interior: StorageInterior, ctx: InteriorContext): InteriorRefusal | null {
  if (interior.bays.length >= baysMax(ctx)) return 'bays-cap';
  const probe = sized({ bays: [...interior.bays, clone(interior.bays[interior.bays.length - 1]!)] });
  return probe.ok ? null : probe.refusal;
}

/** A new bay at the right end, with the zones of the last bay and a share of the free width. */
export function addBay(interior: StorageInterior, ctx: InteriorContext): InteriorEdit {
  const cap = canAddBay(interior, ctx);
  if (cap) return refuse(cap);
  const next = clone(interior);
  const { zones, hinge } = next.bays[next.bays.length - 1]!;
  next.bays.push({ zones: clone(zones), ...(hinge ? { hinge } : {}) });
  return ok(next);
}

export function canRemoveBay(interior: StorageInterior, ctx: InteriorContext): InteriorRefusal | null {
  return interior.bays.length <= ctx.declared.bays.min || interior.bays.length <= 1 ? 'last-bay' : null;
}

export function removeBay(interior: StorageInterior, bay: number, ctx: InteriorContext): InteriorEdit {
  const cap = canRemoveBay(interior, ctx);
  if (cap) return refuse(cap);
  const next = clone(interior);
  if (!next.bays[bay]) return refuse('nothing');
  next.bays.splice(bay, 1);
  // At least one bay stays free: a removed free bay hands that to its neighbour.
  if (ctx.moduleType !== 'STORAGE_CORNER' && next.bays.every((b) => b.w !== undefined)) delete next.bays[Math.min(bay, next.bays.length - 1)]!.w;
  return ok(next);
}

/** One bay becomes two side by side with the same zones; a fixed width is shared (less the divider between them). */
export function splitBay(interior: StorageInterior, bay: number, ctx: InteriorContext): InteriorEdit {
  const cap = canAddBay(interior, ctx);
  if (cap) return refuse(cap);
  const next = clone(interior);
  const src = next.bays[bay];
  if (!src) return refuse('nothing');
  const twin: StorageBay = clone(src);
  if (src.w !== undefined) {
    const whole = src.w;
    const left = Math.floor((whole - ctx.panelMm) / 2);
    src.w = left;
    twin.w = whole - ctx.panelMm - left;
  }
  next.bays.splice(bay + 1, 0, twin);
  return sized(next);
}

/** "Eşit dağıt": every bay shares the width equally. */
export function equalizeBays(interior: StorageInterior, ctx: InteriorContext): InteriorEdit {
  if (ctx.moduleType === 'STORAGE_CORNER') return refuse('fixed-bays');
  if (interior.bays.every((b) => b.w === undefined)) return ok(interior);
  const next = clone(interior);
  for (const b of next.bays) delete b.w;
  return ok(next);
}

/** The zones of one bay copied to every other bay (their widths and hinges stay). */
export function copyBayToAll(interior: StorageInterior, bay: number): InteriorEdit {
  const src = interior.bays[bay];
  if (!src) return refuse('nothing');
  const next = clone(interior);
  next.bays.forEach((b, i) => {
    if (i !== bay) b.zones = clone(src.zones);
  });
  return sized(next);
}

export function setHinge(interior: StorageInterior, bay: number, hinge: 'L' | 'R'): InteriorEdit {
  if (!interior.bays[bay]) return refuse('nothing');
  if ((interior.bays[bay]!.hinge ?? 'L') === hinge && interior.bays[bay]!.hinge !== undefined) return ok(interior);
  const next = clone(interior);
  next.bays[bay]!.hinge = hinge;
  return ok(next);
}

// ───────────────────────────── zones of a bay ─────────────────────────────

export function canAddZone(interior: StorageInterior, bay: number, ctx: InteriorContext): InteriorRefusal | null {
  const b = interior.bays[bay];
  if (!b) return 'nothing';
  if (b.zones.length >= zonesMax(ctx)) return 'bay-zones-cap';
  if (zoneTotal(interior) + 1 > STORAGE_ZONES_TOTAL_MAX) return 'zones-cap';
  return null;
}

/** "Yatay böl": the zone is split in two; the new zone above takes the half (a hanging zone's new neighbour is a shelf zone). */
export function addZoneAbove(interior: StorageInterior, resolved: ResolvedInterior, ref: ZoneRef, ctx: InteriorContext): InteriorEdit {
  const cap = canAddZone(interior, ref.bay, ctx);
  if (cap) return refuse(cap);
  const next = clone(interior);
  const zones = next.bays[ref.bay]!.zones;
  const z = zones[ref.zone];
  const rz = resolved.bays[ref.bay]?.zones[ref.zone];
  if (!z || !rz) return refuse('nothing');
  const whole = z.h ?? Math.round(zoneH(rz));
  const lower = Math.floor((whole - ctx.panelMm) / 2);
  const upper: StorageZone = z.kind === 'HANG' ? { kind: 'SHELVES', n: 1, front: z.front } : clone(z);
  if (z.kind === 'HANG' && !ctx.declared.zoneKinds.includes('SHELVES')) upper.kind = z.kind;
  if (upper.kind === 'HANG') delete upper.n;
  if (z.h === undefined) {
    z.h = lower;
    delete upper.h;
  } else {
    z.h = lower;
    upper.h = whole - ctx.panelMm - lower;
  }
  zones.splice(ref.zone + 1, 0, upper);
  return sized(next);
}

export function removeZone(interior: StorageInterior, ref: ZoneRef): InteriorEdit {
  const next = clone(interior);
  const zones = next.bays[ref.bay]?.zones;
  const z = zones?.[ref.zone];
  if (!zones || !z) return refuse('nothing');
  if (zones.length <= 1) return refuse('last-zone');
  zones.splice(ref.zone, 1);
  // The remainder zone left with it: the one under (else over) it takes the rest.
  if (z.h === undefined) delete zones[Math.max(0, ref.zone - 1)]!.h;
  return ok(next);
}

// ───────────────────────────── presets ─────────────────────────────

export const BAY_PRESETS = ['longHang', 'doubleHang', 'shelves', 'drawersHang', 'bookcase', 'bookcaseDoors'] as const;
export type BayPreset = (typeof BAY_PRESETS)[number];

const shelfCount = (clearHmm: number, panelMm: number) => clamp(Math.floor((clearHmm - 120) / (120 + panelMm)), 0, 8);

/** The zones a preset puts in a bay of this context, or null when the module's kinds or zone limit do not offer it. */
export function presetZones(preset: BayPreset, ctx: InteriorContext, keepFront?: StorageZoneFront): StorageZone[] | null {
  const { declared, panelMm, clearHmm } = ctx;
  const front = (want: StorageZoneFront): StorageZoneFront =>
    ctx.moduleType === 'STORAGE_CORNER' && keepFront ? keepFront : declared.fronts.includes(want) ? want : declared.fronts[0]!;
  const has = (...kinds: StorageZoneKind[]) => kinds.every((k) => declared.zoneKinds.includes(k));
  let zones: StorageZone[];
  switch (preset) {
    case 'longHang':
      if (!has('HANG')) return null;
      zones = [{ kind: 'HANG', front: front('DOOR') }];
      break;
    case 'doubleHang':
      if (!has('HANG')) return null;
      zones = [{ kind: 'HANG', h: Math.floor((clearHmm - panelMm) / 2), front: front('DOOR') }, { kind: 'HANG', front: front('DOOR') }];
      break;
    case 'shelves':
      if (!has('SHELVES')) return null;
      zones = [{ kind: 'SHELVES', n: shelfCount(clearHmm, panelMm), front: front('DOOR') }];
      break;
    case 'drawersHang':
      if (!has('DRAWERS', 'HANG')) return null;
      zones = [{ kind: 'DRAWERS', n: 3, h: 600, front: front('OPEN') }, { kind: 'HANG', front: front('DOOR') }];
      break;
    case 'bookcase':
      if (!has('SHELVES')) return null;
      zones = [{ kind: 'SHELVES', n: shelfCount(clearHmm, panelMm), front: front('OPEN') }];
      break;
    case 'bookcaseDoors':
      if (!has('SHELVES')) return null;
      zones = [
        { kind: 'SHELVES', n: 2, h: clamp(Math.round((clearHmm * 0.35) / 10) * 10, 400, 800), front: front('DOOR') },
        { kind: 'SHELVES', n: shelfCount(clearHmm, panelMm), front: front('OPEN') },
      ];
      break;
  }
  return zones.length <= zonesMax(ctx) ? zones : null;
}

export function applyPreset(interior: StorageInterior, bay: number, preset: BayPreset, ctx: InteriorContext): InteriorEdit {
  const b = interior.bays[bay];
  if (!b) return refuse('nothing');
  const zones = presetZones(preset, ctx, b.zones[0]?.front);
  if (!zones) return refuse('kind-unavailable');
  const next = clone(interior);
  next.bays[bay]!.zones = zones;
  return sized(next);
}

/** The preset in every bay of the module (09m1: the creation flow's "İç düzen" step); the first bay that refuses refuses the whole edit. */
export function applyPresetToAll(interior: StorageInterior, preset: BayPreset, ctx: InteriorContext): InteriorEdit {
  let next = interior;
  for (let bay = 0; bay < interior.bays.length; bay++) {
    const edit = applyPreset(next, bay, preset, ctx);
    if (!edit.ok) return edit;
    next = edit.interior;
  }
  return ok(next);
}

// ───────────────────────────── several modules at once (09m2, "Tümü") ─────────────────────────────

/** The shape of an interior: its bay count and the zone count of each bay. Two interiors of one shape take the same zone and bay edits. */
export const interiorShapeOf = (interior: StorageInterior): number[] => [interior.bays.length, ...interior.bays.map((b) => b.zones.length)];
export const sameShape = (a: StorageInterior, b: StorageInterior): boolean => {
  const [x, y] = [interiorShapeOf(a), interiorShapeOf(b)];
  return x.length === y.length && x.every((n, i) => n === y[i]);
};

/**
 * The modules of a run that carry an interior, in the order given, split by whether they take the edits made on `reference` ("Tümü",
 * §5.5): the shape-compatible ones (the reference itself first-class) and the rest. A filler, an end panel or a member without a
 * resolvable interior is in neither list. `members` are the run's placed items; the reference is one of them.
 */
export function compatibleMembers(
  members: readonly Pick<PlacedItem, 'id' | 'productId' | 'config'>[],
  templates: { get(id: string): TemplateCatalogEntry | undefined },
  referenceId: string,
): { compatible: string[]; skipped: string[] } {
  const views = members.flatMap((m) => {
    const entry = templates.get(m.productId);
    const view = m.config && entry ? interiorViewOf(m.config, entry) : null;
    return view ? [{ id: m.id, view }] : [];
  });
  const ref = views.find((v) => v.id === referenceId)?.view;
  const compatible: string[] = [];
  const skipped: string[] = [];
  for (const v of views) (ref && sameShape(v.view.interior, ref.interior) ? compatible : skipped).push(v.id);
  return { compatible, skipped };
}

/** Whether every module in `views` has the very same interior and size (then one drag of a divider is the same move for all of them). */
export const allAlike = (views: readonly { interior: StorageInterior; width: number; height: number }[]): boolean =>
  views.every((v) => v.width === views[0]!.width && v.height === views[0]!.height && JSON.stringify(v.interior) === JSON.stringify(views[0]!.interior));

/** A zone named by what is in it: "Askı · 152 cm" (the `kind` and the clear height in cm). */
export const zoneTitle = (t: (key: string, options?: Record<string, unknown>) => string, kind: StorageZoneKind, cm: number): string =>
  t('editor.storage.interior.zoneTitleWords', { kind: t(`editor.storage.interior.kind.${kind}`), cm });

/** A bay by its place: "Sol" / "Orta" / "Sağ" when the module has at most three, else its 1-based number ("2. sütun"). */
export const bayName = (t: (key: string, options?: Record<string, unknown>) => string, bay: number, count: number): string =>
  count <= 3 && count > 1 ? t(`editor.storage.interior.bayPos.${count === 2 ? ['left', 'right'][bay] : ['left', 'middle', 'right'][bay]}`) : t('editor.storage.interior.bayNumber', { n: bay + 1 });

/**
 * CV3-09r-6: the priced LED strip option ("LED aydınlatma") on or off. Off drops the key (a saved interior without it is the same
 * interior); an unchanged value returns the interior itself (nothing to write).
 */
export function setLed(interior: StorageInterior, on: boolean): InteriorEdit {
  if ((interior.led === true) === on) return ok(interior);
  const { led: _led, ...rest } = clone(interior);
  return sized(on ? { ...rest, led: true } : rest);
}

/** All of one zone's LEDs on or off (the master `interior.led` stays). On drops the keys; a drawer zone has no strip. */
export function setZoneLed(interior: StorageInterior, ref: ZoneRef, on: boolean): InteriorEdit {
  const zone = interior.bays[ref.bay]?.zones[ref.zone];
  if (!zone || zone.kind === 'DRAWERS') return refuse('nothing');
  if (on ? zone.led !== false && zone.ledOff === undefined : zone.led === false) return ok(interior);
  const next = clone(interior);
  const z = next.bays[ref.bay]!.zones[ref.zone]!;
  delete z.ledOff;
  if (on) delete z.led;
  else z.led = false;
  return sized(next);
}

/** One shelf cell's LED, counted from the top (0-based). A zone of a "Tümü" bölüm without that cell stays as it is. */
export function setCellLed(interior: StorageInterior, ref: ZoneRef, cell: number, on: boolean): InteriorEdit {
  const zone = interior.bays[ref.bay]?.zones[ref.zone];
  if (!zone || zone.kind !== 'SHELVES') return refuse('nothing');
  if (cell < 0 || cell >= ledCellCount(zone) || cellLit(zone, cell) === on) return ok(interior);
  const next = clone(interior);
  const z = next.bays[ref.bay]!.zones[ref.zone]!;
  const mask = z.led === false ? (1 << ledCellCount(z)) - 1 : (z.ledOff ?? 0);
  delete z.led;
  z.ledOff = on ? mask & ~(1 << cell) : mask | (1 << cell);
  fitLed(z);
  return sized(next);
}

/** CV3-09r-6: whether a bölüm of this type takes the LED option (a corner draws no strip and prices none, so it never does). */
export const takesLed = (moduleType: string): boolean => moduleType !== 'STORAGE_CORNER';

/** The LED edit of one bölüm under "Tümü": a corner is never switched on (turning off still clears a stale one). */
export const setRunLed = (view: Pick<InteriorView, 'interior' | 'moduleType'>, on: boolean): InteriorEdit => setLed(view.interior, on && takesLed(view.moduleType));

/** The template's own interior, materialised ("Varsayılana dön"). */
export const defaultInterior = (ctx: InteriorContext): StorageInterior => clone(ctx.declared.default);

// ───────────────────────────── the module's view ─────────────────────────────

export interface InteriorView {
  ctx: InteriorContext;
  /** The interior now (the config's, else the revision default). */
  interior: StorageInterior;
  /** Null when it does not resolve at the module's size (a stale one; the editor then offers the reset). */
  resolved: ResolvedInterior | null;
  /** Total height of the elevation in mm, top box included, and the top box's. */
  topBoxMm: number;
  moduleType: ConfigModuleType;
  /** Plinth height, mm (the zones stand on it and the bottom panel). */
  plinthMm: number;
}

/** Everything the editor reads of a module: null for anything that carries no interior (filler, end panel, a kitchen module). */
export function interiorViewOf(config: PlacedItemConfig, entry: TemplateCatalogEntry, interior: StorageInterior | undefined = config.interior): InteriorView | null {
  if (!isStorageModuleType(entry.moduleType) || entry.moduleType === 'STORAGE_FILLER' || entry.moduleType === 'STORAGE_END_PANEL') return null;
  const payload = entry.revisions.get(config.templateRev);
  const declared = payload && 'interior' in payload ? payload.interior : undefined;
  if (!payload || !declared) return null;
  const topBoxMm = typeof config.options.topBox === 'number' ? config.options.topBox : 0;
  const shown = interior ?? declared.default;
  const clear = storageClearOf(config, entry.lineCarcass, topBoxMm);
  const result = resolveStorageInteriorOf(payload, entry.moduleType, entry.lineCarcass, { ...config, interior: shown });
  return {
    ctx: { declared, moduleType: entry.moduleType, clearHmm: clear.clearH / UNITS_PER_MM, panelMm: clear.panelT / UNITS_PER_MM },
    interior: shown,
    resolved: result.ok ? result.interior : null,
    topBoxMm,
    moduleType: entry.moduleType,
    plinthMm: Math.round(entry.lineCarcass.plinthH * 1000),
  };
}

/** The reasons `resolveConfig` gave for an interior that does not resolve (for the inline text when no edit is under way). */
export function interiorReasons(config: PlacedItemConfig, entry: TemplateCatalogEntry): string[] {
  const payload = entry.revisions.get(config.templateRev);
  if (!payload || !isStorageModuleType(entry.moduleType)) return [];
  const result = resolveStorageInteriorOf(payload, entry.moduleType, entry.lineCarcass, config);
  return result.ok ? [] : [...new Set(result.issues.map((i) => i.reason))];
}

/** A draft's own validity at the module's size: the engine reasons, no scene involved. */
export function draftReasons(item: Pick<PlacedItem, 'config'>, entry: TemplateCatalogEntry, draft: StorageInterior): string[] {
  return item.config ? interiorReasons({ ...item.config, interior: draft }, entry) : [];
}

// ───────────────────────────── geometry of the elevation ─────────────────────────────

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The tappable box of a zone drawn as `box` px: at least `min` px each way, centred on the zone (a zone drawn smaller gets an
 * enlarged invisible hit box, §7.6), kept inside `0..frame`.
 */
export function hitBox(box: Box, frame: { w: number; h: number }, min = TARGET_PX): Box {
  const w = Math.max(box.w, min);
  const h = Math.max(box.h, min);
  return {
    x: clamp(box.x - (w - box.w) / 2, 0, Math.max(0, frame.w - w)),
    y: clamp(box.y - (h - box.h) / 2, 0, Math.max(0, frame.h - h)),
    w,
    h,
  };
}

/** Selection by arrow keys: up and down walk the bay's zones (top of the screen is the last zone), left and right the bays. */
export function moveSelection(interior: StorageInterior, ref: ZoneRef, dir: 'up' | 'down' | 'left' | 'right'): ZoneRef {
  const bays = interior.bays;
  if (dir === 'up') return { bay: ref.bay, zone: Math.min(ref.zone + 1, (bays[ref.bay]?.zones.length ?? 1) - 1) };
  if (dir === 'down') return { bay: ref.bay, zone: Math.max(ref.zone - 1, 0) };
  const bay = clamp(ref.bay + (dir === 'right' ? 1 : -1), 0, bays.length - 1);
  return { bay, zone: Math.min(ref.zone, (bays[bay]?.zones.length ?? 1) - 1) };
}

/** A selection that still points at a zone of `interior`, else the first one. */
export function validRef(interior: StorageInterior, ref: ZoneRef | null): ZoneRef | null {
  if (!ref) return null;
  return interior.bays[ref.bay]?.zones[ref.zone] ? ref : null;
}

/** The i18n key of an engine reason (`interior-shape`, `zone-height`, ...), under `editor.storage.interior.reason`. */
export const interiorReasonKey = (reason: string) => `editor.storage.interior.reason.${reason}`;
export const INTERIOR_REASONS = ['interior-shape', 'zone-kind', 'zone-front', 'zone-height', 'zone-count'] as const;

/**
 * Where the camera looks to see a zone's front: the zone's centre on the module front in world metres, the front's direction and the
 * width the view must hold (`kitchenCamera.frameCamera`). A module stands on its position at floor level with its front towards local +z.
 * A corner has no single front plane: it frames the module's centre at the zone's height.
 */
export function zoneFrameOf(
  item: Pick<PlacedItem, 'position' | 'rotationY'>,
  config: Pick<PlacedItemConfig, 'width' | 'depth'>,
  view: InteriorView,
  ref: ZoneRef,
): { target: [number, number, number]; normal: [number, number]; span: number } | null {
  const bay = view.resolved?.bays[ref.bay];
  const zone = bay?.zones[ref.zone];
  if (!bay || !zone) return null;
  const U = 10_000;
  const panel = view.ctx.panelMm / 1000;
  const corner = view.moduleType === 'STORAGE_CORNER';
  const lx = corner ? 0 : -config.width / 2 + panel + (bay.x0 + bay.x1) / 2 / U;
  const ly = view.plinthMm / 1000 + panel + (zone.y0 + zone.y1) / 2 / U;
  const lz = config.depth / 2;
  const [sin, cos] = [Math.sin(item.rotationY), Math.cos(item.rotationY)];
  const span = Math.max(((zone.y1 - zone.y0) / U) * 1.3, ((bay.x1 - bay.x0) / U) * 1.2, 0.6);
  return {
    target: [item.position.x + lx * cos + lz * sin, item.position.y + ly, item.position.z - lx * sin + lz * cos],
    normal: [sin, cos],
    span: corner ? Math.max(span, config.width) : span,
  };
}
