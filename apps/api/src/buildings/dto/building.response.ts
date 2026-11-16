import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BuildingKind, BuildingLevelKind, UnitKind } from '../../generated/prisma/client';
import type {
  BuildingDetailUnitView,
  BuildingLevelView,
  BuildingSummaryView,
  BuildingUnitView,
  BuildingView,
  FootprintsView,
  UnitMappingView,
} from '../buildings.service';
import type { MassingUnitLevelView, MassingUnitView, MassingView } from '../buildings.massing';
import type { Schedule, ScheduleLevelTotal, ScheduleRow } from '../buildings.schedule';

export class BuildingResponse implements BuildingView {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) blockName!: string | null;
  @ApiProperty({ enum: BuildingKind, enumName: 'BuildingKind' }) kind!: BuildingKind;
  @ApiProperty({ type: Number, nullable: true, description: 'Radians, counter-clockwise in plan view from the building frame’s -z axis to north' }) northAngle!: number | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time', description: 'Send back as baseUpdatedAt of PATCH' }) updatedAt!: string;
}

export class BuildingSummaryResponse extends BuildingResponse implements BuildingSummaryView {
  @ApiProperty() levelCount!: number;
  @ApiProperty({ description: 'Units whose home is live' }) unitCount!: number;
}

export class BuildingLevelResponse implements BuildingLevelView {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: BuildingLevelKind, enumName: 'BuildingLevelKind' }) kind!: BuildingLevelKind;
  @ApiProperty({ description: '0 = lowest' }) sortOrder!: number;
  @ApiProperty({ description: 'Finished floor in the building frame, metres' }) elevation!: number;
}

export class UnitMappingResponse implements UnitMappingView {
  @ApiProperty({ format: 'uuid' }) homeLevelId!: string;
  @ApiProperty({ format: 'uuid' }) buildingLevelId!: string;
}

export class UnitPlacementResponse {
  @ApiProperty() bx!: number;
  @ApiProperty() bz!: number;
  @ApiProperty() bRotationY!: number;
}

export class BuildingUnitResponse implements BuildingUnitView {
  @ApiProperty({ format: 'uuid' }) homeId!: string;
  @ApiProperty({ description: 'The home’s name, or its primary room’s; empty for a removed home' }) name!: string;
  @ApiProperty({ enum: UnitKind, enumName: 'UnitKind' }) kind!: UnitKind;
  @ApiProperty({ type: String, nullable: true }) unitNo!: string | null;
  @ApiProperty({ type: String, nullable: true }) bbNo!: string | null;
  @ApiProperty({ type: Number, nullable: true, description: 'User-typed title-deed gross area, m², display only' }) deedGrossArea!: number | null;
  @ApiProperty({ type: UnitPlacementResponse, nullable: true, description: 'Home frame → building frame; null = not placed' }) placement!: UnitPlacementResponse | null;
  @ApiProperty({ description: 'Building elevation of home-frame y = 0' }) by!: number;
  @ApiProperty({ type: [UnitMappingResponse] }) mappings!: UnitMappingResponse[];
  @ApiProperty({ description: 'The home was deleted; the row stays until the next unit write removes it' }) removed!: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time', description: 'Send back as baseUpdatedAt of PATCH' }) updatedAt!: string;
}

export class RoomSummaryResponse {
  @ApiProperty({ description: 'BEDROOM + KIDS rooms' }) rooms!: number;
  @ApiProperty({ description: 'LIVING rooms' }) salons!: number;
  @ApiProperty({ example: '3+1', description: 'The hint as text. An estimate from the scanned room types: shown as "3+1 (tahmini)", never put in a deed field' }) label!: string;
}

export const UNIT_WARNING_CODES = ['ELEVATION_MISMATCH', 'CLEAR_HEIGHT', 'UNMAPPED_LEVEL', 'OVERLAP'] as const;
export class UnitWarningResponse {
  @ApiProperty({ enum: UNIT_WARNING_CODES, enumName: 'UnitWarningCode' }) code!: (typeof UNIT_WARNING_CODES)[number];
  @ApiPropertyOptional({ format: 'uuid', description: 'The building level concerned (absent for an unmapped home level)' }) levelId?: string;
  @ApiPropertyOptional({ format: 'uuid', description: 'UNMAPPED_LEVEL: the home level that holds placed rooms but has no building level' }) homeLevelId?: string;
  @ApiPropertyOptional({ description: 'ELEVATION_MISMATCH: by + floor - level elevation (signed, m); CLEAR_HEIGHT: the room ceiling height (m); OVERLAP: the overlapping area (m²)' }) value?: number;
  @ApiPropertyOptional({ description: 'ELEVATION_MISMATCH: the tolerance (m); CLEAR_HEIGHT: the limit, storey height minus the slab allowance (m)' }) limit?: number;
  @ApiPropertyOptional({ format: 'uuid', description: 'OVERLAP: the other unit' }) otherHomeId?: string;
}

export class BuildingDetailUnitResponse extends BuildingUnitResponse implements BuildingDetailUnitView {
  @ApiProperty({ type: [UnitWarningResponse], description: 'Placement and height warnings (never blocking): ELEVATION_MISMATCH, CLEAR_HEIGHT, UNMAPPED_LEVEL, OVERLAP; empty for a removed unit' })
  warnings!: UnitWarningResponse[];
  @ApiProperty({ type: RoomSummaryResponse, nullable: true, description: 'Null when the home has neither a bedroom/kids room nor a living room, or the unit is removed' }) roomSummary!: RoomSummaryResponse | null;
}

export class ScheduleRowResponse implements ScheduleRow {
  @ApiProperty({ format: 'uuid' }) homeId!: string;
  @ApiProperty({ type: String, nullable: true }) blockName!: string | null;
  @ApiProperty({ type: String, nullable: true }) unitNo!: string | null;
  @ApiProperty({ type: String, nullable: true }) bbNo!: string | null;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: UnitKind, enumName: 'UnitKind' }) kind!: string;
  @ApiProperty() kindLabel!: string;
  @ApiProperty({ type: [String] }) levelIds!: string[];
  @ApiProperty({ type: [String] }) levelNames!: string[];
  @ApiProperty({ description: 'm², the home’s own area-table total (iç mekân + merdiven ve sirkülasyon): overlapping rooms counted once, stair and gallery voids off the upper room' }) netArea!: number;
  @ApiProperty({ description: 'm², the home area table’s OUTDOOR subtotal' }) openArea!: number;
  @ApiProperty({ type: Number, nullable: true }) deedGrossArea!: number | null;
  @ApiProperty() roomCount!: number;
  @ApiProperty() unplacedRooms!: number;
  @ApiProperty({ type: RoomSummaryResponse, nullable: true, description: 'The "3+1" hint (an estimate, "tahmini")' }) roomSummary!: RoomSummaryResponse | null;
  @ApiProperty() removed!: boolean;
  @ApiProperty({ type: [String] }) notes!: string[];
}

export class ScheduleLevelTotalResponse implements ScheduleLevelTotal {
  @ApiProperty({ format: 'uuid' }) levelId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() netArea!: number;
  @ApiProperty() openArea!: number;
}

export class ScheduleAreaPairResponse {
  @ApiProperty() netArea!: number;
  @ApiProperty() openArea!: number;
}

export class ScheduleTotalsResponse {
  @ApiProperty() unitCount!: number;
  @ApiProperty() removedCount!: number;
  @ApiProperty() netArea!: number;
  @ApiProperty() openArea!: number;
  @ApiProperty({ type: [ScheduleLevelTotalResponse] }) perLevel!: ScheduleLevelTotalResponse[];
  @ApiProperty({ type: ScheduleAreaPairResponse, description: 'Rooms on a home level with no building level' }) unmapped!: ScheduleAreaPairResponse;
  @ApiProperty({ description: '"Ortak alanlar dahil değildir."' }) note!: string;
}

export class ScheduleResponse {
  @ApiProperty({ enum: ['HOME_AREA_TABLE'], description: 'Each unit’s areas are the home’s own area table (homeAreaTable): overlapping rooms counted once, stair and gallery voids off the upper room. Overlap between units is a placement warning, never a deduction' }) areaBasis!: 'HOME_AREA_TABLE';
  @ApiProperty() areaBasisNote!: string;
  @ApiProperty({ description: '"taramadan net alan"' }) areaLabel!: string;
  @ApiProperty({ type: [ScheduleRowResponse] }) rows!: ScheduleRowResponse[];
  @ApiProperty({ type: ScheduleTotalsResponse }) totals!: ScheduleTotalsResponse;
  @ApiProperty() toleranceNote!: string;
  @ApiProperty() notice!: string;
}

export class BuildingDetailResponse {
  @ApiProperty({ type: BuildingResponse }) building!: BuildingResponse;
  @ApiProperty({ type: [BuildingLevelResponse] }) levels!: BuildingLevelResponse[];
  @ApiProperty({ type: [BuildingDetailUnitResponse] }) units!: BuildingDetailUnitResponse[];
  @ApiProperty({ type: ScheduleResponse }) schedule!: Schedule;
}

export class FootprintUnitResponse {
  @ApiProperty({ format: 'uuid' }) homeId!: string;
  @ApiProperty({ type: UnitPlacementResponse }) placement!: UnitPlacementResponse;
  @ApiProperty() by!: number;
  @ApiProperty({ description: 'A clipping step threw: the un-closed outline (or the raw rooms) is shown' }) fallback!: boolean;
  @ApiProperty({
    type: 'array',
    items: { type: 'array', items: { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } } },
    description: 'Multi-polygon in the unit’s HOME frame: polygons of rings (outer first, holes after); the client applies the placement',
  })
  outline!: number[][][][];
}

export class FootprintsResponse implements FootprintsView {
  @ApiProperty({ format: 'uuid' }) levelId!: string;
  @ApiProperty({ type: [FootprintUnitResponse] }) units!: FootprintUnitResponse[];
}

export class MassingLevelResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ description: 'Finished floor in the building frame, metres' }) elevation!: number;
  @ApiProperty({ enum: BuildingLevelKind, enumName: 'BuildingLevelKind' }) kind!: BuildingLevelKind;
  @ApiProperty({ description: '0 = lowest' }) sortOrder!: number;
}

export class MassingUnitLevelResponse implements MassingUnitLevelView {
  @ApiProperty({ format: 'uuid', description: 'The BUILDING level' }) levelId!: string;
  @ApiProperty({
    type: 'array',
    items: { type: 'array', items: { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } } },
    description: 'Multi-polygon in the unit’s HOME frame, inner face of the walls, at most 32 vertices per ring; the client applies the placement',
  })
  outline!: number[][][][];
  @ApiProperty({ description: 'BUILDING-frame height of the unit’s floor on this level, metres: by + the home-frame floor (lower median of the rooms’ level and space elevations, stair halls apart). Subtract `by` to get the home-frame floor' }) floorY!: number;
  @ApiProperty({ description: 'BUILDING-frame height of the top: floorY + the largest room ceiling height of the level (the unit’s own height, never snapped to the building level)' }) topY!: number;
}

export class MassingUnitResponse implements MassingUnitView {
  @ApiProperty({ format: 'uuid' }) homeId!: string;
  @ApiProperty({ enum: UnitKind, enumName: 'UnitKind' }) kind!: string;
  @ApiProperty({ type: String, nullable: true }) unitNo!: string | null;
  @ApiProperty({ description: 'The home’s name (or its primary room’s); never a room list' }) name!: string;
  @ApiProperty({ type: UnitPlacementResponse }) placement!: UnitPlacementResponse;
  @ApiProperty({ description: 'Building elevation of home-frame y = 0' }) by!: number;
  @ApiProperty({ type: [MassingUnitLevelResponse] }) levels!: MassingUnitLevelResponse[];
  @ApiProperty({ type: [UnitWarningResponse] }) warnings!: UnitWarningResponse[];
}

export class MassingResponse implements MassingView {
  @ApiProperty({ type: [MassingLevelResponse] }) levels!: MassingLevelResponse[];
  @ApiProperty({ type: [MassingUnitResponse], description: 'The placed units of live homes; no document, no deed area, no bağımsız bölüm number' }) units!: MassingUnitResponse[];
}

export class UnitPlacementsResponse {
  @ApiProperty({ type: [BuildingUnitResponse], description: 'The written units in the order of the request, with their new updatedAt (the next baseUpdatedAt)' }) units!: BuildingUnitResponse[];
}
