import { DESIGN_ZONE_KINDS, isDesignZoneOfKind, type DesignZone, type DesignZoneKind } from '@keyif/scene-schema';
import type { DesignIssueCode, DesignZoneIssue } from './designZones';

/**
 * PRO-V2-11 D7: what a design holds and the ceiling plan does not show. A zone that the engine refuses is named in a note; what is left out
 * without a word stands here in a list, with the reason. `planCeilingConflicts.test.ts` goes through every kind and every code.
 */

/** What this sheet does not draw of a kind, refused or not: `ceilingZoneName` is null for it. */
export const ZONES_NOT_DRAWN = {
  WALL_ZONE: 'a finish, a niche and a lining that is not as high as the room: neither plan draws the surface of a wall',
  FLOOR_ZONE: 'a finish without a height: the sheet shows the raised floors, not the finishes',
  LIGHT_LINE: 'a shadow gap along the floor is not on the ceiling: lighting plan (v2-12)',
  JOINERY: 'the ceiling is shown as if it went on above the joinery',
  STAIR_LIGHT: 'it is on the steps, not on the ceiling: lighting plan (v2-12)',
} as const satisfies Partial<Record<DesignZoneKind, string>>;

/** Codes that can refuse something this sheet draws. Some of them (outside the room, overlapping) refuse other zones too: the kind decides. */
export const CEILING_PLAN_CONFLICTS = [
  'DESIGN_ZONE_ID_DUPLICATE', 'DESIGN_ZONES_OVER_CAP', 'DESIGN_VERTEX_LIMIT', 'DESIGN_ZONES_TOO_LARGE', 'DESIGN_ZONE_GEOMETRY', 'DESIGN_ZONE_OUTSIDE_ROOM',
  'DESIGN_ZONE_OVERLAPS_FACT', 'DESIGN_ZONE_OVERLAPS_ZONE', 'DESIGN_ZONE_SPANS_PLANES', 'DESIGN_ZONE_ORPHAN', 'DESIGN_FRAME_CONFLICT', 'DESIGN_CEILING_CONCEPT_CONFLICT',
  'DESIGN_ZONE_PRODUCT_UNSUPPORTED', 'NEW_WALL_BLOCKS_OPENING', 'NEW_WALL_OVERLAPS_SOLID', 'WALL_OPENING_OVERLAPS_OPENING', 'WALL_OPENING_OVER_SOLID',
  'WALL_ZONE_BLOCKS_OPENING',
  'CEILING_OPENING_HOST_UNSUPPORTED', 'CEILING_OPENING_OVERLAPS_AREA', 'CEILING_OPENING_OVERLAPS_CUT', 'CEILING_OPENING_CLEARANCE', 'CEILING_OPENING_ITEM',
  'CEILING_OPENING_STAIRWELL', 'CEILING_OPENING_NOT_TOP_STOREY', 'CEILING_OPENING_TOP_UNKNOWN', 'CEILING_OPENING_PRODUCT_SIZE',
  'LIGHT_LINE_HOST_MISMATCH', 'LIGHT_LINE_HOST_MISSING', 'LIGHT_COVE_NEEDS_LIP', 'LIGHT_COVE_DUPLICATE', 'LIGHT_LINE_OVER_OPENING', 'LIGHT_LINE_UNDER_FRAME',
  'LIGHT_LINE_AT_WALL', 'LIGHT_LINE_LENGTH', 'LIGHT_SLOT_CROSSES_PLANE',
] as const satisfies readonly DesignIssueCode[];

const RECESS = 'the lining stays, only the recess in it is refused', NICHE = 'a niche is not drawn, see WALL_ZONE', STEPS = 'a light on the steps, see STAIR_LIGHT';
/** Codes that leave nothing out of this sheet, and why. */
export const OTHER_CONFLICTS = {
  DESIGN_ZONE_SPANS_LEVELS: 'only a floor finish, see FLOOR_ZONE',
  WALL_ZONE_NICHE_OVER_OPENING: NICHE, WALL_ZONE_NICHE_TOO_DEEP: NICHE,
  JOINERY_OVERLAPS_JOINERY: 'joinery is not drawn, see JOINERY', JOINERY_OVER_OPENING: 'joinery is not drawn, see JOINERY',
  RECESS_OUTSIDE_ZONE: RECESS, RECESS_OVERLAP: RECESS, RECESS_TOO_DEEP: RECESS, RECESS_OVER_OPENING: RECESS, RECESS_NEEDS_LINING: RECESS, RECESS_SHELF_LED_NO_SHELVES: RECESS,
  RECESS_BACKGLOW_WITH_FINISH: RECESS,
  STAIR_LIGHT_STAIR_MISSING: STEPS, STAIR_LIGHT_NO_WALL: STEPS, STAIR_LIGHT_DUPLICATE: STEPS,
} as const satisfies Partial<Record<DesignIssueCode, string>>;

type Missing = Exclude<DesignIssueCode, (typeof CEILING_PLAN_CONFLICTS)[number] | keyof typeof OTHER_CONFLICTS>;
const everyCodeIsSorted: [Missing] extends [never] ? true : Missing = true;
void everyCodeIsSorted;

const CODES: ReadonlySet<string> = new Set(CEILING_PLAN_CONFLICTS), KINDS: ReadonlySet<string> = new Set(DESIGN_ZONE_KINDS);

/** A zone of the ceiling itself: an open space has no ceiling, so none of these is drawn there. */
export const isCeilingZone = (z: DesignZone): boolean =>
  (isDesignZoneOfKind(z, 'LIGHT_LINE') && !(z.host.kind === 'WALL' && z.host.edge === 'FLOOR')) || isDesignZoneOfKind(z, 'CEILING_OPENING') || isDesignZoneOfKind(z, 'CEILING_ZONE') || isDesignZoneOfKind(z, 'CEILING_PRESET');

/** Heights this near are one height (m), as in `resolveDesign`. */
const SAME_HEIGHT = 1e-3;

/** A zone in the words of the notes; null when this sheet does not draw it (`ZONES_NOT_DRAWN`). */
export function ceilingZoneName(z: DesignZone, ceilingHeight: number): string | null {
  if (!KINDS.has(z.kind)) return 'türü bilinmeyen öğe';
  if (isDesignZoneOfKind(z, 'LIGHT_LINE')) return isCeilingZone(z) ? 'ışık hattı' : null;
  if (isDesignZoneOfKind(z, 'CEILING_OPENING')) return 'çatı penceresi';
  if (isDesignZoneOfKind(z, 'CEILING_ZONE')) return 'tavan kaplaması';
  if (isDesignZoneOfKind(z, 'CEILING_PRESET')) return 'asma tavan';
  if (isDesignZoneOfKind(z, 'NEW_WALL')) return z.drop === undefined ? 'bölme duvar' : 'sarkan duvar';
  if (isDesignZoneOfKind(z, 'WALL_OPENING')) return z.type === 'DOOR' ? 'kapı' : 'pencere';
  if (isDesignZoneOfKind(z, 'FLOOR_ZONE')) return z.elevation === undefined ? null : 'yükseltilmiş zemin';
  // From floor to ceiling a lining is a wall of its own.
  if (isDesignZoneOfKind(z, 'WALL_ZONE')) return z.protrusion !== undefined && (z.bottom ?? 0) <= SAME_HEIGHT && (z.top ?? ceilingHeight) >= ceilingHeight - SAME_HEIGHT ? 'duvar kaplaması' : null;
  return null;
}

/** The zones that are missing on the sheet, each once, in the words of the note: the refused ones, and those of a kind that this build does not know. */
export function ceilingLeftOut(zones: readonly DesignZone[], conflicts: readonly Pick<DesignZoneIssue, 'code' | 'zoneId'>[], ceilingHeight: number): Map<DesignZone, string> {
  const out = new Map<DesignZone, string>(), twins = new Map<string, number>();
  const add = (zone: DesignZone | undefined, name = zone && ceilingZoneName(zone, ceilingHeight)) => { if (zone && name && !out.has(zone)) out.set(zone, name); };
  for (const { code, zoneId } of conflicts) {
    if (!CODES.has(code)) continue;
    // Of the zones with one id the first applies; every later one is refused in its turn.
    const nth = code === 'DESIGN_ZONE_ID_DUPLICATE' ? (twins.get(zoneId) ?? 0) + 1 : 0;
    if (nth > 0) twins.set(zoneId, nth);
    const zone = zones.filter((z) => z.id === zoneId)[nth];
    // The areas of such a preset are drawn; only its frame is refused.
    add(zone, zone && code === 'DESIGN_FRAME_CONFLICT' && isDesignZoneOfKind(zone, 'CEILING_PRESET') ? 'tavan çerçevesi' : undefined);
  }
  for (const zone of zones) if (!KINDS.has(zone.kind)) add(zone);
  return out;
}
