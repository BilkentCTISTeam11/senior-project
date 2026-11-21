/**
 * LV-8 ADR-1 stage 1b: the design layer's constants and pure helpers (`SceneDocument.designZones`, ADR §2).
 * Only TYPES are imported from './index' (erased at build), so `index.ts` can import this file without a cycle.
 */
import type { SceneDocument } from './index';

/** The kinds this build knows. Anything else parses as `UnknownDesignZone` and round-trips (ADR §5.5). */
export const DESIGN_ZONE_KINDS = ['FLOOR_ZONE', 'CEILING_PRESET', 'CEILING_ZONE', 'WALL_ZONE', 'NEW_WALL', 'JOINERY', 'CEILING_OPENING', 'WALL_OPENING'] as const;
export type DesignZoneKind = (typeof DESIGN_ZONE_KINDS)[number];

/** The container cap, also the only count the schema itself enforces (the others are validator / API checks, below). */
export const DESIGN_ZONES_MAX = 160;
/** A design's id pattern; no ':' (reserved for the synthetic `dz:` prefix of effective-room ids). */
export const DESIGN_ZONE_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The synthetic id prefix of everything a design adds to an effective room. */
export const DESIGN_ID_PREFIX = 'dz:';

/**
 * Every changeable number of the layer in one table (ADR §2.1; all **E**stimates until the owner / Katalog approve).
 * Deliberately NOT zod limits except `zones`: a stored scene must keep parsing when a cap is tightened (the LV-8a lesson),
 * so these are validator checks and save-time 422s. `bytes` is the budget of the layer's JSON against `DESIGN_BODY_LIMIT`.
 */
export const DESIGN_LIMITS = Object.freeze({
  zones: DESIGN_ZONES_MAX,
  floorZones: 64,
  ceilingPresets: 16,
  /** LV-8e A2: finish-only ceiling zones (one ceiling plane each); counted in the vertex total and the 160 container cap. */
  ceilingZones: 32,
  wallZones: 64,
  newWalls: 16,
  joinery: 32,
  ceilingOpenings: 8,
  /** LV-8f-4: designed frame-only wall openings per design (M9 asks one per wall). */
  wallOpenings: 8,
  /** Total vertices over every kind of one design (ADR §2.1). */
  vertices: 1300,
  /**
   * The layer's JSON budget. The existing worst-case scene is ~152 kB of the 192 kB design body (payload.test.ts), so the layer may add at most 34 kB
   * (raised from 30 kB in LV-8e after the combined worst case measured 31.3 kB at 1 cm precision; the server snaps every zone coordinate to 1 cm,
   * `snapDesignZones`, so the 1 cm figure is the real worst case):
   * `DESIGN_ZONES_TOO_LARGE` (422) then fires before the body limit's 413.
   */
  bytes: 34 * 1024,
});

/**
 * LV-8g (spec §4.1, all **E**stimates until the owner / RoomPlan approve): the skylight's numbers in one place. The side bounds are also zod
 * limits (`CeilingOpeningSchema`); the rest are validator checks.
 */
export const CEILING_OPENING_LIMITS = Object.freeze({
  /** Width and depth, metres. */
  minSide: 0.3,
  maxSide: 3,
  /** Flat ceiling kept between an opening and the room outline / another opening (LV-8d C14 estimate). */
  clearance: 0.5,
  /** A ceiling-anchored item this close to the opening polygon is refused (`CEILING_OPENING_ITEM`). */
  itemMargin: 0.05,
  /** A recessed spot this close to the opening polygon is refused (`CEILING_OPENING_ITEM`; it overlapping the cut is `CEILING_OPENING_OVERLAPS_CUT`). */
  spotMargin: 0.5,
  /** A catalogue product's clear size may differ from the opening's by this much, metres (`CEILING_OPENING_PRODUCT_SIZE`, spec §4.3). */
  productTolerance: 0.02,
});

/**
 * LV-8f-4 (spec §2, all **E**stimates): the designed wall opening's validator numbers and the defaults of `addDesignWallOpening`
 * (window 0.9 / 1.2 and door 0 / 2.1 are copied from web `openings.ts` DEFAULT_*_SIZE).
 */
export const WALL_OPENING_LIMITS = Object.freeze({
  minWidth: 0.4,
  maxWidth: 5,
  minHeight: 0.4,
  maxHeight: 3.5,
  maxSill: 2.5,
  window: Object.freeze({ sillHeight: 0.9, height: 1.2 }),
  door: Object.freeze({ sillHeight: 0, height: 2.1 }),
  /** Along the wall, a designed opening and a designed lining / niche / joinery keep this clear gap (like `NEW_WALL_OPENING_MARGIN`). */
  solidMargin: 0.05,
});

type Zones = NonNullable<SceneDocument['designZones']>;
type Zone = Zones[number];
type Known<K extends DesignZoneKind> = Extract<Zone, { kind: K }>;

const KNOWN: ReadonlySet<string> = new Set(DESIGN_ZONE_KINDS);
export const isKnownDesignKind = (kind: string): kind is DesignZoneKind => KNOWN.has(kind);
/** Narrows a layer entry to one known kind (`Zone['kind']` is `string` while the unknown fallback exists). */
export function isDesignZoneOfKind<K extends DesignZoneKind>(zone: Zone, kind: K): zone is Known<K> {
  return zone.kind === kind;
}

/** Vertices one zone contributes to `DESIGN_LIMITS.vertices`. */
export function designZoneVertexCount(zone: Zone): number {
  if (isDesignZoneOfKind(zone, 'FLOOR_ZONE') || isDesignZoneOfKind(zone, 'CEILING_ZONE')) return zone.polygon.length + (zone.holes ?? []).reduce((n, h) => n + h.length, 0);
  if (isDesignZoneOfKind(zone, 'CEILING_PRESET'))
    return zone.areas.reduce((n, a) => n + (a.polygon?.length ?? 4) + (a.holes ?? []).reduce((m, h) => m + h.length, 0), 0);
  if (isDesignZoneOfKind(zone, 'WALL_ZONE') || isDesignZoneOfKind(zone, 'WALL_OPENING')) return 2;
  if (isKnownDesignKind(zone.kind)) return 4; // NEW_WALL, JOINERY, CEILING_OPENING: one rectangle
  return 0;
}

export function designZoneVertexTotal(zones: readonly Zone[] | undefined): number {
  return (zones ?? []).reduce((n, z) => n + designZoneVertexCount(z), 0);
}

/** The layer's JSON size in bytes (UTF-8); the save-time check compares it with `DESIGN_LIMITS.bytes`. */
export function designZonesBytes(zones: readonly Zone[] | undefined): number {
  return zones && zones.length ? new TextEncoder().encode(JSON.stringify(zones)).length : 0;
}

/** A known kind malformed would have failed parse, so every entry whose kind is not known is an `UnknownDesignZone`. */
export function hasUnknownDesignZone(scene: Partial<Pick<SceneDocument, 'designZones'>>): boolean {
  return (scene.designZones ?? []).some((z) => !isKnownDesignKind(z.kind));
}

/** The capability families a scene's layer needs (ADR §5.1; `CEILING_ZONE` joins `design-zones-v1`, spec LV-8e §2.1). A `DesignOpening` anywhere needs `design-openings-v1`. */
export function designZoneFamilies(scene: Partial<Pick<SceneDocument, 'designZones'>>): { zones: boolean; walls: boolean; openings: boolean; wallOpenings: boolean } {
  const out = { zones: false, walls: false, openings: false, wallOpenings: false };
  for (const zone of scene.designZones ?? []) {
    if (isDesignZoneOfKind(zone, 'FLOOR_ZONE') || isDesignZoneOfKind(zone, 'CEILING_PRESET') || isDesignZoneOfKind(zone, 'CEILING_ZONE')) out.zones = true;
    else if (isDesignZoneOfKind(zone, 'WALL_ZONE')) {
      out.walls = true;
      if (zone.opening) out.openings = true;
    } else if (isDesignZoneOfKind(zone, 'NEW_WALL')) {
      out.walls = true;
      if (zone.openings?.length) out.openings = true;
    } else if (isDesignZoneOfKind(zone, 'JOINERY')) out.walls = true;
    else if (isDesignZoneOfKind(zone, 'CEILING_OPENING')) out.openings = true;
    // LV-8f-4: a designed wall opening has its own key, independent of the walls and skylight flags.
    else if (isDesignZoneOfKind(zone, 'WALL_OPENING')) out.wallOpenings = true;
  }
  return out;
}

/** `MaterialRef` of a zone's finish, or undefined (every kind but the unknown ones may carry one). */
export function designZoneFinish(zone: Zone): { productId?: string | undefined; colorHex?: string | undefined } | undefined {
  return isKnownDesignKind(zone.kind) ? (zone as { finish?: { productId?: string; colorHex?: string } }).finish : undefined;
}

/** Product ids a layer references (finishes and the reserved `productId`s), for the share view's allow-list (ADR §4.4). */
export function designZoneProductIds(zones: readonly Zone[] | undefined): string[] {
  const ids = new Set<string>();
  for (const zone of zones ?? []) {
    const finish = designZoneFinish(zone);
    if (finish?.productId) ids.add(finish.productId);
  }
  return [...ids];
}
