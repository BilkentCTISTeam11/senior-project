/**
 * LV-8 ADR-1 stage 1b: the design layer's constants and pure helpers (`SceneDocument.designZones`, ADR §2).
 * Only TYPES are imported from './index' (erased at build), so `index.ts` can import this file without a cycle.
 */
import type { SceneDocument } from './index';

/** The kinds this build knows. Anything else parses as `UnknownDesignZone` and round-trips (ADR §5.5). */
export const DESIGN_ZONE_KINDS = ['FLOOR_ZONE', 'CEILING_PRESET', 'CEILING_ZONE', 'WALL_ZONE', 'NEW_WALL', 'JOINERY', 'CEILING_OPENING', 'WALL_OPENING', 'LIGHT_LINE', 'STAIR_LIGHT'] as const;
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
  /** CV3-11: built-in light lines of any type per design (counted in the 160 container cap). */
  lightLines: 24,
  /** CV3-11: stair lights per design (one per stair connection). */
  stairLights: 4,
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

/**
 * CV3-10 (spec §4.1-§4.3, all **E**stimates until the owner answers Q1-Q7): the wall treatments of a `WALL_ZONE` lining — a relief panel
 * (`panel`) and built-in recesses (`recesses`). The style names are neutral geometry kinds; which hub card offers which style is web copy
 * (owner Q3), never schema. The zod bounds of `WallPanelSchema` / `WallRecessSchema` are the ranges below; the rest are validator checks.
 */
export const WALL_PANEL_STYLES = ['SLAT', 'BOARD', 'FRAMED', 'FLAT'] as const;
export type WallPanelStyle = (typeof WALL_PANEL_STYLES)[number];
/** Where a panel's hidden LED strip runs: a shadow gap at the lining's top edge, its bottom edge, or both. */
export const WALL_LED_EDGES = ['TOP', 'BOTTOM', 'BOTH'] as const;
export type WallLedEdge = (typeof WALL_LED_EDGES)[number];

export const WALL_TREATMENT_LIMITS = Object.freeze({
  /** Style parameter ranges (metres) and the defaults the engine uses when a field is absent. */
  slat: Object.freeze({ width: [0.015, 0.06, 0.03], depth: [0.01, 0.025, 0.02], gap: [0.008, 0.04, 0.015] } as const),
  board: Object.freeze({ width: [0.08, 0.15, 0.12] } as const),
  framed: Object.freeze({ rail: [0.6, 1.4, 0.9], inset: [0.06, 0.12, 0.08], moulding: [0.02, 0.06, 0.03] } as const),
  /** The thinnest lining a panel sits on (back board + relief), metres. */
  panelMinLining: 0.018,
  /** Recesses per zone (also the zod cap). */
  recessesPerZone: 4,
  /** A recess needs a lining at least this deep (`RECESS_NEEDS_LINING`). */
  recessMinLining: 0.1,
  /** The lining board kept behind a recess: `depth <= protrusion - recessBackBoard` (`RECESS_TOO_DEEP`). */
  recessBackBoard: 0.018,
  /** Lining kept around each recess, to the zone edges and between recesses (`RECESS_OUTSIDE_ZONE`, `RECESS_OVERLAP`). */
  recessMargin: 0.05,
  /** Recess depth bounds (zod), metres. */
  recessDepth: Object.freeze([0.02, 0.3] as const),
  /** Shelves per recess (zod). */
  recessShelves: 6,
});

/** CV3-11 (spec §5): the light line kinds, hosts and the stair light's modes. */
export const LIGHT_LINE_TYPES = ['COVE', 'SHADOW_GAP', 'SLOT', 'WASHER'] as const;
export type LightLineType = (typeof LIGHT_LINE_TYPES)[number];
export const LIGHT_LINE_EDGES = ['CEILING', 'FLOOR'] as const;
export type LightLineEdge = (typeof LIGHT_LINE_EDGES)[number];
export const STAIR_LIGHT_MODES = ['NOSING', 'WALL_SPOT'] as const;
export type StairLightMode = (typeof STAIR_LIGHT_MODES)[number];

/** CV3-11 (spec §4, all **E**stimates until the owner approves): the light lines' numbers in one place. `[min, max, default]` triples in metres like `WALL_TREATMENT_LIMITS`. */
export const LIGHT_LINE_LIMITS = Object.freeze({
  /** SLOT width (zod). */
  slotWidth: Object.freeze([0.03, 0.1, 0.05] as const),
  /** WASHER distance from the wall face (zod). */
  washerOffset: Object.freeze([0.2, 0.6, 0.3] as const),
  /** SLOT / WASHER length, metres (`LIGHT_LINE_LENGTH`, an engine check). */
  length: Object.freeze([0.3, 6] as const),
  /** A SLOT / WASHER end keeps this far from the walls (`LIGHT_LINE_AT_WALL`, an engine check). */
  wallClearance: 0.1,
  /** Slot segments per design (an engine check; the design-wide cap is `DESIGN_LIMITS.lightLines`). */
  slotsPerDesign: 12,
});

/** The colour temperature of every built-in LED strip in v1 (spec §4.2; owner Q4 may add 4000 K or RGB as a field later). */
export const BUILT_IN_LED_KELVIN = 3000;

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
  if (isDesignZoneOfKind(zone, 'WALL_ZONE') || isDesignZoneOfKind(zone, 'WALL_OPENING') || isDesignZoneOfKind(zone, 'LIGHT_LINE')) return 2;
  if (isDesignZoneOfKind(zone, 'STAIR_LIGHT')) return 0; // keyed by a stair connection, no room-frame vertex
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

/** Product ids a layer references (finishes and the reserved `productId`s), for the share view's allow-list (ADR §4.4). CV3-10: a panel's and a recess back's finish too. */
export function designZoneProductIds(zones: readonly Zone[] | undefined): string[] {
  const ids = new Set<string>();
  for (const zone of zones ?? []) {
    const finish = designZoneFinish(zone);
    if (finish?.productId) ids.add(finish.productId);
    if (isDesignZoneOfKind(zone, 'WALL_ZONE')) {
      if (zone.panel?.finish?.productId) ids.add(zone.panel.finish.productId);
      for (const recess of zone.recesses ?? []) if (recess.backFinish?.productId) ids.add(recess.backFinish.productId);
    }
  }
  return [...ids];
}

/** CV3-10: a wall zone carries a treatment (a panel or recesses), the content of `wall-treatments-v1`. */
export const hasWallTreatment = (zone: Zone): boolean => isDesignZoneOfKind(zone, 'WALL_ZONE') && (zone.panel !== undefined || zone.recesses !== undefined);

/** CV3-10 (spec §5): the scene holds `wall-treatments-v1` content: a wall zone with `panel` or `recesses`, or the "Gizli LED" switch set. */
export function sceneUsesWallTreatments(scene: Partial<Pick<SceneDocument, 'designZones' | 'lighting'>>): boolean {
  return (scene.designZones ?? []).some(hasWallTreatment) || scene.lighting?.builtInLedOn !== undefined;
}

/** CV3-11: a recess carries a lighting extra (`ledSides`, `ledShelves`, `backGlow`), the content of `light-lines-v1` that lives on a WALL_ZONE. */
export const hasRecessLightExtra = (zone: Zone): boolean =>
  isDesignZoneOfKind(zone, 'WALL_ZONE') && (zone.recesses ?? []).some((r) => r.ledSides !== undefined || r.ledShelves !== undefined || r.backGlow !== undefined);

/** CV3-11 (spec §5): the scene holds `light-lines-v1` content: a LIGHT_LINE or STAIR_LIGHT zone, or a recess with an extra (an older client strips them). */
export function sceneUsesLightLines(scene: Partial<Pick<SceneDocument, 'designZones'>>): boolean {
  return (scene.designZones ?? []).some((z) => isDesignZoneOfKind(z, 'LIGHT_LINE') || isDesignZoneOfKind(z, 'STAIR_LIGHT') || hasRecessLightExtra(z));
}
