import type { PlacedItem, RoomDocument, Vec2 } from '@keyif/scene-schema';
import { polygonArea } from '../../polygon';
import { BEDROOM_BED, bedSideAccessStrip } from '../bedroomScoring';
import { DESIGN_STANDARDS } from '../designStandards';
import { chairPulloutStripOf } from '../diningArchetypes';
import { chairAtTable, tableFrameOf } from '../diningMeasure';
import type { Piece } from '../graph/measures';
import type { GraphGroup, Role } from '../graph/types';
import { useZoneShape } from '../useZones';

export type UseRegionKind = 'use_strip' | 'chair_pullout' | 'bed_access';
export interface UseRegion {
  readonly id: string;
  readonly itemId: string;
  readonly polygon: readonly Vec2[];
  readonly zoneIds: readonly string[];
  readonly kind: UseRegionKind;
  readonly provenance: 'useZoneShape' | 'chairPulloutM' | 'bedSideAccess';
}

export interface ItemFootprint {
  readonly id: string;
  readonly itemId: string;
  readonly polygon: readonly Vec2[];
  readonly zoneIds: readonly string[];
  readonly kind: 'footprint';
  readonly provenance: 'buildPieces';
  readonly anchor: PlacedItem['anchor'];
  readonly floor: boolean;
  readonly rug: boolean;
}

export interface UnavailableRegion {
  readonly itemId: string;
  readonly zoneIds: readonly string[];
  readonly geometry: 'footprint' | 'use_region' | 'metadata';
  readonly reason: 'unplaced' | 'missing_dimensions' | 'invalid_geometry' | 'missing_chair_reference'
    | 'missing_use_geometry' | 'unverified_chair_and_table_geometry' | 'unverified_storage_operation';
}

const positive = (n: number): boolean => Number.isFinite(n) && n > 0;
const validRing = (ring: readonly Vec2[]): boolean =>
  ring.length >= 3 && ring.every((point) => point.every(Number.isFinite)) && positive(polygonArea(ring));

export function validFootprint(piece: Piece | undefined): piece is Piece {
  return !!piece && positive(piece.dims.width) && positive(piece.dims.depth) && validRing(piece.shape);
}

function footprint(item: Piece, zoneIds: readonly string[]): ItemFootprint {
  return {
    id: `footprint:${item.item.id}`, itemId: item.item.id, polygon: item.shape, zoneIds,
    kind: 'footprint', provenance: 'buildPieces', anchor: item.item.anchor, floor: item.floor, rug: item.rug,
  };
}

/** Nominal requested sweep from the same seated reference used by the pullout measure. */
function chairSweep(chair: Piece, table: Piece, polygon: readonly Vec2[]): Vec2[] {
  const at = chairAtTable(chair.item, chair.dims, tableFrameOf(table.item, table.dims, polygon), table.dims, polygon);
  return chairPulloutStripOf(chair.item, chair.dims, at.travelM)(DESIGN_STANDARDS.dining.pulloutM.hard);
}

function bedStrips(bed: Piece): Vec2[][] {
  const [sin, cos] = bed.face;
  return [-1, 1].map((sign) => bedSideAccessStrip(bed.c, bed.rot, bed.dims, [cos, -sin], bed.face, sign));
}

interface RegionInput {
  readonly room: Pick<RoomDocument, 'floorPolygon'>;
  readonly placedIds: ReadonlySet<string>;
  readonly pieces: ReadonlyMap<string, Piece>;
  readonly itemIds: readonly string[];
  readonly zoneIdsOf: ReadonlyMap<string, readonly string[]>;
  readonly roleOf: ReadonlyMap<string, Role>;
  readonly groupOf: ReadonlyMap<string, GraphGroup>;
}

export function buildUseRegions(input: RegionInput): {
  readonly footprints: readonly ItemFootprint[];
  readonly useRegions: readonly UseRegion[];
  readonly unavailable: readonly UnavailableRegion[];
} {
  const { room, placedIds, pieces, itemIds, zoneIdsOf, roleOf, groupOf } = input;
  const footprints: ItemFootprint[] = [];
  const useRegions: UseRegion[] = [];
  const unavailable: UnavailableRegion[] = [];
  for (const itemId of itemIds) {
    const zoneIds = zoneIdsOf.get(itemId) ?? [];
    const missing = (geometry: UnavailableRegion['geometry'], reason: UnavailableRegion['reason']) =>
      unavailable.push({ itemId, zoneIds, geometry, reason });
    const piece = pieces.get(itemId);
    if (!validFootprint(piece)) {
      missing('footprint', !placedIds.has(itemId) ? 'unplaced' : piece ? 'invalid_geometry' : 'missing_dimensions');
      continue;
    }

    footprints.push(footprint(piece, zoneIds));
    if (!piece.floor || piece.rug) continue;
    const add = (kind: UseRegionKind, provenance: UseRegion['provenance'], regions: readonly Vec2[][]) => {
      for (const [index, polygon] of regions.entries()) {
        if (validRing(polygon)) useRegions.push({ id: `use:${itemId}:${kind}:${index}`, itemId, zoneIds, kind, provenance, polygon });
        else missing('use_region', 'invalid_geometry');
      }
    };
    const role = roleOf.get(itemId);
    const group = groupOf.get(itemId);
    if ((role === 'diningSeat' || role === 'workSeat') && (group?.kind === 'dining' || group?.kind === 'work')) {
      const table = group.anchorIds.length === 1 ? pieces.get(group.anchorIds[0]!) : undefined;
      if (validFootprint(table) && table.floor) {
        add('chair_pullout', 'chairPulloutM', [chairSweep(piece, table, room.floorPolygon)]);
        missing('metadata', 'unverified_chair_and_table_geometry');
      } else {
        missing('use_region', 'missing_chair_reference');
      }
    }

    const shape = useZoneShape(piece.item, piece.dims, room.floorPolygon);
    if (piece.slug === BEDROOM_BED && role === 'sleepingSurface') {
      add('bed_access', 'bedSideAccess', bedStrips(piece));
      if (shape?.front) add('use_strip', 'useZoneShape', [shape.front]);
    } else if (shape?.zones.length) {
      add('use_strip', 'useZoneShape', shape.zones);
    } else if (role === 'storage' || role === 'workSurface' || role === 'diningSurface' || role === 'sleepingSurface') {
      missing('use_region', 'missing_use_geometry');
    }
    if (role === 'storage') missing('metadata', 'unverified_storage_operation');
  }
  return { footprints, useRegions, unavailable };
}
