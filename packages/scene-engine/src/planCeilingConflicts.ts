import { isDesignZoneOfKind, type DesignZone } from '@keyif/scene-schema';
import type { DesignIssueCode, DesignZoneIssue } from './designZones';

/**
 * PRO-V2-11 D7: which conflicts of a design (`designOf(room).conflicts`) leave something out of the ceiling plan. Every code is in one of the
 * two lists; a new code that is in neither does not compile (`Missing`), and `planCeilingConflicts.test.ts` compares them with the codes.
 */

/** Codes that can refuse something on the ceiling. Some of them (outside the room, overlapping) refuse other zones too: see `ceilingConflictKind`. */
export const CEILING_PLAN_CONFLICTS = [
  'DESIGN_ZONE_ID_DUPLICATE', 'DESIGN_ZONES_OVER_CAP', 'DESIGN_VERTEX_LIMIT', 'DESIGN_ZONES_TOO_LARGE', 'DESIGN_ZONE_GEOMETRY', 'DESIGN_ZONE_OUTSIDE_ROOM',
  'DESIGN_ZONE_OVERLAPS_FACT', 'DESIGN_ZONE_OVERLAPS_ZONE', 'DESIGN_ZONE_SPANS_PLANES', 'DESIGN_ZONE_ORPHAN', 'DESIGN_FRAME_CONFLICT', 'DESIGN_CEILING_CONCEPT_CONFLICT',
  'DESIGN_ZONE_PRODUCT_UNSUPPORTED',
  'CEILING_OPENING_HOST_UNSUPPORTED', 'CEILING_OPENING_OVERLAPS_AREA', 'CEILING_OPENING_OVERLAPS_CUT', 'CEILING_OPENING_CLEARANCE', 'CEILING_OPENING_ITEM',
  'CEILING_OPENING_STAIRWELL', 'CEILING_OPENING_NOT_TOP_STOREY', 'CEILING_OPENING_TOP_UNKNOWN', 'CEILING_OPENING_PRODUCT_SIZE',
  'LIGHT_LINE_HOST_MISMATCH', 'LIGHT_LINE_HOST_MISSING', 'LIGHT_COVE_NEEDS_LIP', 'LIGHT_COVE_DUPLICATE', 'LIGHT_LINE_OVER_OPENING', 'LIGHT_LINE_UNDER_FRAME',
  'LIGHT_LINE_AT_WALL', 'LIGHT_LINE_LENGTH', 'LIGHT_SLOT_CROSSES_PLANE',
] as const satisfies readonly DesignIssueCode[];

/** Codes of floors, walls, joinery, wall recesses and stairs: nothing of them is drawn on the ceiling plan as such. */
export const OTHER_CONFLICTS = [
  'DESIGN_ZONE_SPANS_LEVELS',
  'WALL_ZONE_BLOCKS_OPENING', 'WALL_ZONE_NICHE_OVER_OPENING', 'WALL_ZONE_NICHE_TOO_DEEP', 'NEW_WALL_BLOCKS_OPENING', 'NEW_WALL_OVERLAPS_SOLID',
  'JOINERY_OVERLAPS_JOINERY', 'JOINERY_OVER_OPENING', 'WALL_OPENING_OVERLAPS_OPENING', 'WALL_OPENING_OVER_SOLID',
  'RECESS_OUTSIDE_ZONE', 'RECESS_OVERLAP', 'RECESS_TOO_DEEP', 'RECESS_OVER_OPENING', 'RECESS_NEEDS_LINING', 'RECESS_SHELF_LED_NO_SHELVES', 'RECESS_BACKGLOW_WITH_FINISH',
  'STAIR_LIGHT_STAIR_MISSING', 'STAIR_LIGHT_NO_WALL', 'STAIR_LIGHT_DUPLICATE',
] as const satisfies readonly DesignIssueCode[];

type Missing = Exclude<DesignIssueCode, (typeof CEILING_PLAN_CONFLICTS)[number] | (typeof OTHER_CONFLICTS)[number]>;
const everyCodeIsSorted: [Missing] extends [never] ? true : Missing = true;
void everyCodeIsSorted;

const CEILING: ReadonlySet<string> = new Set(CEILING_PLAN_CONFLICTS);

/** What a conflict leaves out of the ceiling plan, in the words of its note; null when it concerns something else. */
export function ceilingConflictKind(conflict: DesignZoneIssue, zones: readonly DesignZone[]): string | null {
  if (!CEILING.has(conflict.code)) return null;
  // Of two zones with one id the later one is refused.
  const zone = zones.findLast((z) => z.id === conflict.zoneId);
  if (!zone) return null;
  if (isDesignZoneOfKind(zone, 'LIGHT_LINE')) return zone.host.kind === 'WALL' && zone.host.edge === 'FLOOR' ? null : 'ışık hattı';
  if (isDesignZoneOfKind(zone, 'CEILING_OPENING')) return 'çatı penceresi';
  if (isDesignZoneOfKind(zone, 'CEILING_ZONE')) return 'tavan kaplaması';
  if (isDesignZoneOfKind(zone, 'CEILING_PRESET')) return conflict.code === 'DESIGN_FRAME_CONFLICT' ? 'tavan çerçevesi' : 'asma tavan';
  return null;
}
