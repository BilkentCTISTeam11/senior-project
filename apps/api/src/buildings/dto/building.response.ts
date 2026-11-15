import { ApiProperty } from '@nestjs/swagger';
import { BuildingKind, BuildingLevelKind, UnitKind } from '../../generated/prisma/client';
import type {
  BuildingLevelView,
  BuildingSummaryView,
  BuildingUnitView,
  BuildingView,
  FootprintsView,
  UnitMappingView,
} from '../buildings.service';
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
  @ApiProperty({ description: 'm², taramadan net alan of the placed indoor and circulation rooms' }) netArea!: number;
  @ApiProperty({ description: 'm², OUTDOOR spaces' }) openArea!: number;
  @ApiProperty({ type: Number, nullable: true }) deedGrossArea!: number | null;
  @ApiProperty() roomCount!: number;
  @ApiProperty() unplacedRooms!: number;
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
  @ApiProperty({ enum: ['SCAN_NET_PER_ROOM'], description: 'Per-room scan net area; without the stair-void and nested-room adjustments of the home area table' }) areaBasis!: 'SCAN_NET_PER_ROOM';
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
  @ApiProperty({ type: [BuildingUnitResponse] }) units!: BuildingUnitResponse[];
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
