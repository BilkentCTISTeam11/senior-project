import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { HomeExterior, RaisedArea, RoomDocument, RoomSource, RoomZone, Vec2 } from '@keyif/scene-schema';
import { homeExteriorResponseApi } from '../homes.exterior';
import { ZONE_READ_ITEM_SCHEMA } from '../../rooms/dto/room.dto';
import type { HomeBoxSkipped, HomeContentObject, HomeContents, HomeRoomContents, StairScanObject } from '@keyif/scene-engine';
import { PLAN_ROOMS_FORMAT, type PlanItem, type PlanProduct, type PlanRoom, type PlanRoomsBody, type PlanScene } from '../homes.plan-rooms';
import { ConnectionKind, ConnectionSource, RoomType, SpaceKind } from '../../generated/prisma/client';
import type {
  HomeConnectionView,
  HomeDetailView,
  HomeLevelView,
  HomeSpaceRoomView,
  HomeSpaceView,
  HomeSummaryView,
  ScanPose,
  SessionPose,
} from '../homes.service';

export class HomeSummaryResponse implements HomeSummaryView {
  @ApiProperty() id!: string;
  @ApiProperty({ description: 'Home name, or the primary room’s name when none was set' }) name!: string;
  @ApiProperty() levelCount!: number;
  @ApiProperty({ description: 'Live spaces (rooms not deleted)' }) spaceCount!: number;
  @ApiProperty({ type: String, nullable: true, description: 'Lowest level, then earliest space' }) primaryRoomId!: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class HomeLevelResponse implements HomeLevelView {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'Stacking order, 0 = lowest' }) sortOrder!: number;
  @ApiProperty({ description: 'Floor elevation in the home frame, metres' }) elevation!: number;
}

export class HomeSpaceRoomResponse implements HomeSpaceRoomView {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } }) floorPolygon!: Vec2[];
  @ApiProperty() ceilingHeight!: number;
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } }) openings!: RoomDocument['openings'];
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  structureOpenings!: NonNullable<RoomDocument['structureOpenings']>;
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description: 'Columns and interior walls (all kinds); the hosts of `structureOpenings`',
  })
  structures!: NonNullable<RoomDocument['structures']>;
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description: 'Raised floor areas (rectangles, split or band pieces, free polygons with optional `holes`; LV-8a); empty when none or unreadable',
  })
  raisedAreas!: RaisedArea[];
  @ApiPropertyOptional({
    type: 'array',
    items: ZONE_READ_ITEM_SCHEMA,
    description:
      'P3-4: named sub-areas of the room (open plan), room frame, metres: `{ id, name, roomType, polygon, split?, source }`, at most 8. ' +
      'The key is absent when the room has no zones (or they are unreadable); read it as `[]`.',
  })
  zones?: RoomZone[];
  @ApiPropertyOptional({
    enum: ['CONFIGURATOR_RECT', 'CONFIGURATOR_POLYGON', 'TEMPLATE', 'CAPTURE', 'ARKIT'],
    description: 'P3-2m: how the room was made (ARKIT = a corner-tap outline: garden, terrace). Absent when the stored document could not be read.',
  })
  source?: RoomSource;
  @ApiProperty({ description: 'RoomPlan saw a stair in this room (a visible captured structure.stairs object); false when none or unreadable. With kind STAIR_HALL it makes the room a stair room, the only kind of room a stair may start in' })
  hasCapturedStairs!: boolean;
  @ApiProperty({
    type: 'array',
    items: {
      type: 'object',
      properties: {
        category: { type: 'string', example: 'structure.stairs' },
        width: { type: 'number' },
        depth: { type: 'number' },
        height: { type: 'number' },
        position: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number', description: 'Bottom of the box above the room floor' }, z: { type: 'number' } }, required: ['x', 'y', 'z'] },
        rotationY: { type: 'number' },
      },
      required: ['category', 'width', 'depth', 'height', 'position', 'rotationY'],
    },
    description: 'P3-6l: the scanned stairs boxes of this room (visible, structure.stairs), room frame: geometry and category only, at most 12; the editor suggests a stair from them. Empty when none or unreadable',
  })
  stairObjects!: StairScanObject[];
  @ApiProperty({ description: 'True when the stored room document could not be read; geometry and openings are then empty' })
  invalid!: boolean;
}

export class ScanPoseResponse implements ScanPose {
  @ApiProperty() x!: number;
  @ApiProperty() z!: number;
  @ApiProperty({ description: 'Radians about +Y' }) rotationY!: number;
}

export class SessionPoseResponse implements SessionPose {
  @ApiProperty({ description: 'The scan session that gave the pose (its UUID); the unplaced spaces of one home with the same key are one block' }) key!: string;
  @ApiProperty({ description: 'Metres, in the session’s own frame' }) x!: number;
  @ApiProperty() z!: number;
  @ApiProperty({ description: 'Radians about +Y' }) rotationY!: number;
}

export class HomeSpaceResponse implements HomeSpaceView {
  @ApiProperty() id!: string;
  @ApiProperty() levelId!: string;
  @ApiProperty({ enum: SpaceKind, enumName: 'SpaceKind' }) kind!: SpaceKind;
  @ApiProperty({ enum: RoomType, enumName: 'RoomType', nullable: true }) roomType!: RoomType | null;
  @ApiProperty({ description: 'Room local frame → home frame, metres' }) x!: number;
  @ApiProperty() z!: number;
  @ApiProperty({ description: 'Radians about +Y' }) rotationY!: number;
  @ApiProperty({ description: 'Floor offset relative to the level, metres' }) elevation!: number;
  @ApiProperty({ description: 'False while the space sits at the home origin because a capture upload was unplaced and no layout has placed it yet' }) placed!: boolean;
  @ApiProperty({ description: 'true while scans place this space; false once the user placed it by hand' }) captureManaged!: boolean;
  @ApiProperty({
    type: ScanPoseResponse,
    nullable: true,
    description: 'P3-3d: where the capture put the space before the user placed it by hand (written the first time a placed, capture-managed space is moved manually; cleared when a capture layout places it again); null otherwise. Send it back through PUT /homes/:id/placements to restore it.',
  })
  scanPose!: ScanPoseResponse | null;
  @ApiProperty({
    type: SessionPoseResponse,
    nullable: true,
    description: 'P3-5 5b: the pose a resumed capture session gave this space in the session’s own frame; non-null only while the space is unplaced (every placement clears it). Group the unplaced spaces by key to get a block, place it with PUT /homes/:id/capture-blocks/:sessionKey/placement. x and z of an unplaced space stay the home origin.',
  })
  sessionPose!: SessionPoseResponse | null;
  @ApiProperty({ type: HomeSpaceRoomResponse }) room!: HomeSpaceRoomResponse;
}

export class HomeConnectionResponse implements HomeConnectionView {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: ConnectionKind, enumName: 'ConnectionKind' }) kind!: ConnectionKind;
  @ApiProperty() spaceAId!: string;
  @ApiProperty({ type: String, nullable: true, description: 'null = to outside (entrance)' }) spaceBId!: string | null;
  @ApiProperty({ type: String, nullable: true }) openingAId!: string | null;
  @ApiProperty({ type: String, nullable: true }) openingBId!: string | null;
  @ApiProperty({ description: 'An opening it referenced was removed by a room edit' }) stale!: boolean;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true }) params!: Record<string, unknown> | null;
  @ApiProperty({ enum: ConnectionSource, enumName: 'ConnectionSource', description: 'CAPTURE rows are managed by PUT capture-layout; USER rows are never touched by it' })
  source!: ConnectionSource;
}

export class HomeBuildingUnitResponse {
  @ApiProperty() buildingId!: string;
  @ApiProperty({ minimum: 1, description: 'Live units of that building, this home included' }) unitCount!: number;
}

/** B7: the client project this home is linked to, if any. */
export class HomeProjectResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
}

export class HomeDetailResponse implements HomeDetailView {
  @ApiProperty() id!: string;
  @ApiProperty({ description: 'Home name, or the primary room’s name when none was set' }) name!: string;
  @ApiProperty({ type: String, nullable: true, description: 'The stored name; null = follows the primary room' }) customName!: string | null;
  @ApiProperty({ type: Number, nullable: true, description: 'P3-8c: the user’s estimate of the outer wall thickness, metres (0.05..1.0); null = not entered' }) outerWallThickness!: number | null;
  @ApiProperty({ type: Number, nullable: true, description: 'P3-8a/8c: the plan’s north direction, radians; null = not set' }) northAngle!: number | null;
  @ApiProperty(
    homeExteriorResponseApi(
      'P3-9: the exterior settings of the outside view (roof, facade, ground, plot), as stored after `HomeExteriorSchema` of @keyif/scene-schema (defaults filled in, e.g. `roof.scope`); null = not set, show the derived defaults (also when the stored value is not readable by this API version). ' +
      'Detail only: the homes list and every public share view omit it. Opening ids inside it are not validated against the rooms; the engine reports a stale one.',
    ),
  )
  exterior!: HomeExterior | null;
  @ApiProperty({
    type: HomeBuildingUnitResponse,
    nullable: true,
    description:
      'P3-7 S11a: the building this home is a unit of (only the caller’s own building) and its number of live units; null = not a unit of any building. Detail only; absent on an older API = unknown. ' +
      'Villa rule: >= 2 levels joined by a STAIR/RAMP/LIFT connection and not a unit of a building with unitCount >= 2.',
  })
  buildingUnit!: HomeBuildingUnitResponse | null;
  @ApiProperty({
    type: HomeProjectResponse,
    nullable: true,
    description: 'B7: the client project this home is linked to, if any; null = not linked to a project.',
  })
  project!: HomeProjectResponse | null;
  @ApiProperty({ type: [HomeLevelResponse] }) levels!: HomeLevelResponse[];
  @ApiProperty({ type: [HomeSpaceResponse], description: 'Live spaces, lowest level first' }) spaces!: HomeSpaceResponse[];
  @ApiProperty({ type: [HomeConnectionResponse] }) connections!: HomeConnectionResponse[];
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time', description: 'Send as baseUpdatedAt to guard a write' }) updatedAt!: string;
}

/** P3-3e-3 S2: one furniture box (metres, room frame, `y` is the BOTTOM; short keys keep a level under ~60 kB). Assignable to the engine's `HomeContentObject`. */
export class HomeContentObjectResponse implements HomeContentObject {
  @ApiProperty({ description: 'Captured object id (the id `capturedEdits` and the match proposal use)' }) i!: string;
  @ApiProperty({ description: 'Resolved taxonomy key, e.g. seating.sofa' }) c!: string;
  @ApiProperty({ description: 'Box centre x in the room frame, metres (1 cm)' }) x!: number;
  @ApiProperty({ description: 'Box BOTTOM in the room frame, metres' }) y!: number;
  @ApiProperty({ description: 'Box centre z in the room frame, metres' }) z!: number;
  @ApiProperty({ description: 'Width (room-frame x before the yaw), metres' }) w!: number;
  @ApiProperty({ description: 'Depth (room-frame z before the yaw), metres' }) d!: number;
  @ApiProperty({ description: 'Height, metres; clamped to the room’s ceiling' }) h!: number;
  @ApiProperty({ description: 'Yaw about +Y, radians (3 decimals)' }) r!: number;
  @ApiProperty({ type: String, required: false, pattern: '^#[0-9a-f]{6}$', description: 'Colour (the scan’s or the design’s edit); absent = the client picks a tone by category' }) k?: string;
}

export class HomeRoomContentsResponse implements HomeRoomContents {
  @ApiProperty({ description: 'The home space (placed, live) the boxes belong to' }) spaceId!: string;
  @ApiProperty({ type: [HomeContentObjectResponse], description: 'Largest volume first, ties by id' }) objects!: HomeContentObjectResponse[];
}

export class HomeContentsSkippedResponse implements HomeBoxSkipped {
  @ApiProperty() hidden!: number;
  @ApiProperty({ description: 'Structure, opening and surface roles (stairs, columns, doors, windows)' }) role!: number;
  @ApiProperty({ description: 'Ceiling-anchored objects (lights, ducts)' }) ceiling!: number;
  @ApiProperty({ description: 'Non-finite or zero size, and objects that failed validation' }) size!: number;
  @ApiProperty() footprint!: number;
  @ApiProperty() outside!: number;
  @ApiProperty() aboveCeiling!: number;
}

export class HomeContentsResponse implements HomeContents {
  @ApiProperty({ format: 'uuid' }) levelId!: string;
  @ApiProperty({ description: 'Boxes dropped by the per-level cap of 400 (the largest are kept)' }) truncated!: number;
  @ApiProperty({ type: HomeContentsSkippedResponse, description: 'What the server dropped on this level, by rule' }) skipped!: HomeContentsSkippedResponse;
  @ApiProperty({ type: [HomeRoomContentsResponse], description: 'Only rooms with at least one box' }) rooms!: HomeRoomContentsResponse[];
}

export class PlanSkippedResponse {
  @ApiProperty({ description: 'Ceiling items whose product is no longer in the catalogue (not in `scene.items`)' }) unknownProduct!: number;
  @ApiProperty({ description: 'Ceiling items that belong to another item (`parentItemId`; not in `scene.items`)' }) child!: number;
}

/** PRO-V2-11: one placed room of `GET /homes/:id/plan-rooms` and `GET /home-designs/:id/plan-rooms`. */
export class PlanRoomResponse implements PlanRoom<PlanItem> {
  @ApiProperty({ format: 'uuid', description: 'The home space; its level and pose are in `GET /homes/:id`' }) spaceId!: string;
  @ApiProperty({ format: 'uuid' }) roomId!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true, description: 'The set’s member design of the room; null without one, and always on the home’s own read' }) designId!: string | null;
  @ApiProperty({ type: String, enum: ['DOCUMENT', 'SCENE'], nullable: true, description: 'What is stored but could not be read, and is null here (DOCUMENT when neither half can be read); null = the room is complete' })
  invalid!: 'DOCUMENT' | 'SCENE' | null;
  @ApiProperty({
    type: 'object', additionalProperties: true, nullable: true,
    description:
      'A room document (`RoomDocumentSchema`) with only floorPolygon, ceilingHeight, walls, openings, structures, structureOpenings, raisedAreas, ceilingAreas and ceilingFrame, and in capturedObjects only the lights, without where a scan found an area and how sure it was of an opening; ' +
      'everything else is empty or absent',
  })
  document!: RoomDocument | null;
  @ApiProperty({
    type: 'object', additionalProperties: true, nullable: true,
    description:
      'The ceiling part of the member design: designZones (without the zone’s `name`), capturedEdits (only of the lights in `document`), items (`PlacedItem`s with the anchor CEILING and no parent, each with its size `w`, `d`, `h` in metres: listed, configured, stretched or, for a deleted off-platform product, saved) and itemIds (of ALL items, for `effectiveCapturedObjects`). ' +
      'null without a member design',
  })
  scene!: PlanScene | null;
  @ApiProperty({ type: PlanSkippedResponse }) skipped!: PlanSkippedResponse;
}

export class PlanProductResponse implements PlanProduct {
  @ApiProperty({ description: 'uuid, or `external:<uuid>` for an off-platform product (PRO-V1-8)' }) productId!: string;
  @ApiProperty({ description: 'NONE, PENDANT, CHANDELIER, SPOT, …; NONE for an off-platform product' }) fixtureType!: string;
  @ApiProperty({ type: String, nullable: true }) categorySlug!: string | null;
}

export class HomePlanRoomsResponse implements PlanRoomsBody {
  @ApiProperty({ enum: [PLAN_ROOMS_FORMAT] }) format!: typeof PLAN_ROOMS_FORMAT;
  @ApiProperty({ type: [PlanRoomResponse], description: 'The placed live rooms, by creation; a room that is not placed is not in the list' }) rooms!: PlanRoomResponse[];
  @ApiProperty({ type: [PlanProductResponse], description: 'Each product of the ceiling items once' }) products!: PlanProductResponse[];
}
