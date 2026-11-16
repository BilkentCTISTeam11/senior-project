import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { type SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { Transform, Type } from 'class-transformer';
import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDefined,
  Validate,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
  IsEnum,
  IsInt,
  IsISO8601,
  IsIn,
  ValidateIf,
  type ValidationArguments,
  IsNumber,
  IsOptional,
  Matches,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  ROOM_CEILING_MIN, ROOM_CEILING_MAX, AnchorTypeSchema, CapturedObjectSourceSchema, OpeningCaptureConfidenceSchema,
  OpeningKindSchema, RoomTypeSchema, WALL_ID_PATTERN, type AnchorType, type CapturedObjectSource, type OpeningCaptureConfidence, type OpeningKind, type RoomType, type RoomZone,
} from '@keyif/scene-schema';
import { CapabilityClass, OpeningType, SwingDirection } from '../../generated/prisma/client';

/**
 * LV-5e: how the drop is made. Absent = a vertical riser. CHAMFER: inclined face of horizontal width `run` (m) along
 * every free edge. FULL: one plane to the farthest point (split areas and the frame only). `null` on input clears it.
 */
const CEILING_TRANSITION_SCHEMA: SchemaObject = {
  nullable: true,
  oneOf: [
    {
      type: 'object',
      required: ['kind', 'run'],
      properties: { kind: { type: 'string', enum: ['CHAMFER'] }, run: { type: 'number', minimum: 0 } },
    },
    { type: 'object', required: ['kind'], properties: { kind: { type: 'string', enum: ['FULL'] } } },
  ],
};

const AREA_SPLIT_LINE_SCHEMA: SchemaObject = {
  type: 'object',
  required: ['a', 'b', 'side'],
  properties: {
    a: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
    b: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
    side: { type: 'number', enum: [1, -1] },
  },
};

/** LV-8a: two step lines ("basamak"): the piece beside the chord of `first` on its `side`, further cut by `second`. */
const AREA_BAND_SCHEMA: SchemaObject = {
  type: 'object',
  required: ['first', 'second'],
  properties: { first: AREA_SPLIT_LINE_SCHEMA, second: AREA_SPLIT_LINE_SCHEMA },
};

/** LV-8a: display-only generator record of a grouped area; never geometry. `kind` is validated server side (`A-Z0-9_`, <= 24). */
const AREA_PRESET_SCHEMA: SchemaObject = {
  type: 'object',
  nullable: true, // input only: `null` detaches the area from its preset (like `transition: null`)
  required: ['kind', 'params'],
  properties: {
    kind: { type: 'string', example: 'COFFER_GRID' },
    params: { type: 'object', additionalProperties: true, description: 'At most 16 numbers, texts or [x, z] points; at most 1 KB' },
  },
};

const AREA_GROUP_ID_SCHEMA: SchemaObject = {
  type: 'string',
  nullable: true, // input only: `null` detaches the area from its group
  pattern: '^[A-Za-z0-9_-]{1,40}$',
  description: 'LV-8a display-only group label; geometry never depends on it. A share view omits it',
};

/**
 * LV-3s: where an area or the ceiling frame came from. Accepted only on the capture routes (`source` SCAN, or USER after the person
 * corrected the reading); a create or update request's value is dropped by the server. Descriptive, never a permission.
 */
const AREA_ORIGIN_SCHEMA: SchemaObject = {
  type: 'object',
  required: ['source'],
  properties: {
    source: { type: 'string', enum: ['SCAN', 'USER'] },
    confidence: { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'] },
    scanElevation: { type: 'number', minimum: -5, maximum: 5, description: 'What the scan measured, metres' },
    analysis: { type: 'string', pattern: '^[a-z0-9-]{1,24}$', description: 'Extractor family and revision, e.g. lv2-1' },
  },
};

/**
 * LV-8d: the frame's cross-section from the wall inward. Each entry moves `run` m inward (0 is a vertical face) and ends `drop` m below
 * the main ceiling; after the last entry the surface returns to drop 0 (the open centre). 1 to 8 entries (checked by the validator,
 * 400 CEILING_FRAME_PROFILE_INVALID with a `reason`). With a profile the server derives `width` (sum of runs) and `elevation` (largest
 * drop), ignores the client's values and the frame cannot carry a `transition`. `null` removes the profile on an update.
 */
/**
 * LV-8d-3: `thickness` on a ceiling area or a profile entry makes it a thin slab (metres, 0.01 to 0.30 and at least 0.02 less than the
 * drop; 400 CEILING_SLAB_INVALID with a `reason` otherwise). On a profile only the LAST entry may carry it (a cove lip after a solid flat
 * ledge of the same drop); on an area it excludes `transition`, `holes`, `split`, `bandSplit` and any wall closer than 10 cm. Needs
 * `shapes` >= 5: a client below it that omits the key keeps the stored thickness (an entry by index where run and drop match at the
 * centimetre); `null` clears it. A scan capture cannot carry it (400 CAPTURE_AREAS_UNSUPPORTED).
 */
const SLAB_THICKNESS_SCHEMA: SchemaObject = {
  type: 'number',
  nullable: true, // input only: `null` makes the area / entry solid again (like `transition: null`)
  minimum: 0.01,
  maximum: 0.3,
  description: 'LV-8d-3 slab thickness in metres; absent = a solid drop. See `shapes` 5',
};

const CEILING_FRAME_PROFILE_SCHEMA: SchemaObject = {
  type: 'array',
  nullable: true,
  items: {
    type: 'object',
    required: ['run', 'drop'],
    properties: { run: { type: 'number', minimum: 0 }, drop: { type: 'number', minimum: 0 }, thickness: SLAB_THICKNESS_SCHEMA },
  },
};

const CEILING_FRAME_SCHEMA: SchemaObject = {
  type: 'object',
  required: ['width', 'elevation'],
  properties: {
    width: { type: 'number' },
    elevation: { type: 'number' },
    transition: CEILING_TRANSITION_SCHEMA,
    profile: CEILING_FRAME_PROFILE_SCHEMA,
  },
};

const CEILING_FRAME_WITH_ORIGIN_SCHEMA: SchemaObject = {
  ...CEILING_FRAME_SCHEMA,
  // A capture builds a new frame (no stored slope to clear), so `transition: null` is not part of its contract.
  properties: {
    ...CEILING_FRAME_SCHEMA.properties,
    transition: { ...CEILING_TRANSITION_SCHEMA, nullable: false },
    // Same for a profile: a capture builds a new frame, there is no stored profile to clear (and, LV-8d-3, no slab `thickness` to clear:
    // the capture routes refuse one, so the entry's thickness is typed like the document's, not nullable).
    profile: {
      ...CEILING_FRAME_PROFILE_SCHEMA,
      nullable: false,
      items: {
        ...(CEILING_FRAME_PROFILE_SCHEMA.items as SchemaObject),
        properties: { ...(CEILING_FRAME_PROFILE_SCHEMA.items as SchemaObject).properties, thickness: { ...SLAB_THICKNESS_SCHEMA, nullable: false } },
      },
    },
    origin: AREA_ORIGIN_SCHEMA,
  },
};

/**
 * LV-5c: one dropped-ceiling area. `polygon` is the true outline (room coordinates, CCW) and `split` a
 * straight ceiling step (line a-b, `side` = sign of cross(b - a, p - a) of the lower region). The
 * server re-derives `polygon` and the bounding x/z/width/depth from `split` (LV-8a: and from `bandSplit`, the piece
 * between two step lines); client values are not trusted. A `polygon` without `split`/`bandSplit` is a free polygon,
 * kept as sent. `groupId` / `preset` are display-only. LV-8b: a `polygon` with `holes` (at most 8, 3-32 corners each, either winding, normalised to
 * clockwise by the server) is a ring-shaped ceiling area; it needs `shapes` >= 3 (a client that does not send it cannot create or change
 * one: 400 CEILING_HOLES_UNSUPPORTED) and cannot carry `split`, `bandSplit` or `transition`. LV-8d-3: `thickness` makes it a thin slab (a cloud
 * panel), see `SLAB_THICKNESS_SCHEMA`.
 */
const CEILING_AREA_ITEM_SCHEMA: SchemaObject = {
  type: 'object',
  required: ['id', 'x', 'z', 'width', 'depth', 'elevation'],
  properties: {
    id: { type: 'string' },
    x: { type: 'number' },
    z: { type: 'number' },
    width: { type: 'number' },
    depth: { type: 'number' },
    elevation: { type: 'number' },
    polygon: {
      type: 'array',
      minItems: 3,
      maxItems: 64,
      items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
    },
    split: {
      ...AREA_SPLIT_LINE_SCHEMA,
      nullable: true, // input only: `null` makes the area a plain rectangle (LV-4m-2); a stored free polygon, ring or band keeps its outline
    },
    bandSplit: AREA_BAND_SCHEMA,
    holes: {
      type: 'array',
      maxItems: 8,
      items: { type: 'array', minItems: 3, maxItems: 32, items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } },
    },
    transition: CEILING_TRANSITION_SCHEMA,
    thickness: SLAB_THICKNESS_SCHEMA,
    groupId: AREA_GROUP_ID_SCHEMA,
    preset: AREA_PRESET_SCHEMA,
    origin: AREA_ORIGIN_SCHEMA,
  },
};

/**
 * LV-4m-2: the raised floor area. Same `polygon`/`split` as the ceiling item (the raised side is the one on `side` of
 * the line a-b). The server re-derives `polygon` and the bounding rectangle from `split` and from `bandSplit` (LV-8a: the
 * step between two lines); `split: null` on input makes the area a plain rectangle (a stored free polygon, ring or band
 * keeps its outline, holes and band). LV-8a: a `polygon` without `split` is a free polygon (a scanned or imported
 * shape), stored and validated as given; `holes` (at most 8, 3-32 corners each, either winding, normalised to clockwise by
 * the server) cut rings out of it. `groupId` / `preset` are display-only.
 */
const RAISED_AREA_ITEM_SCHEMA: SchemaObject = {
  type: 'object',
  required: ['id', 'x', 'z', 'width', 'depth', 'elevation'],
  properties: {
    id: { type: 'string' },
    x: { type: 'number' },
    z: { type: 'number' },
    width: { type: 'number' },
    depth: { type: 'number' },
    elevation: { type: 'number' },
    polygon: CEILING_AREA_ITEM_SCHEMA.properties!.polygon!,
    split: CEILING_AREA_ITEM_SCHEMA.properties!.split!,
    bandSplit: AREA_BAND_SCHEMA,
    holes: {
      type: 'array',
      maxItems: 8,
      items: { type: 'array', minItems: 3, maxItems: 32, items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } },
    },
    groupId: AREA_GROUP_ID_SCHEMA,
    preset: AREA_PRESET_SCHEMA,
    origin: AREA_ORIGIN_SCHEMA,
  },
};

export class OpeningInputDto {
  @ApiPropertyOptional({
    description:
      "Keep an existing opening's id when re-sending it unchanged, so its scene-level style/colour " +
      'overrides (keyed by this id) survive the update; a new id is generated when omitted.',
  })
  @IsOptional()
  @IsString()
  id?: string;
  @ApiProperty() @IsInt() @Min(0) wallIndex!: number;
  @ApiProperty({ enum: OpeningType }) @IsEnum(OpeningType) type!: OpeningType;
  @ApiProperty({ description: 'metres' }) @IsNumber() @Min(0.3) @Max(6) width!: number;
  @ApiProperty({ description: 'metres' }) @IsNumber() @Min(0.3) @Max(6) height!: number;
  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  sillHeight?: number;
  @ApiProperty({ description: 'distance from the wall start, metres' })
  @IsNumber()
  @Min(0)
  offset!: number;
  @ApiPropertyOptional({ enum: SwingDirection, default: SwingDirection.NONE })
  @IsOptional()
  @IsEnum(SwingDirection)
  swing?: SwingDirection;
  @ApiPropertyOptional({
    enum: OpeningKindSchema.options,
    enumName: 'OpeningKind',
    description:
      'P3-2f finer kind; must be allowed for `type` (else 400 OPENING_KIND_INVALID). Omitted on a PATCH: the stored ' +
      'kind of the same id is kept while it fits the type. `null` is rejected.',
  })
  @ValidateIf((_o: unknown, value: unknown) => value !== undefined)
  @IsEnum(OpeningKindSchema.enum)
  kind?: OpeningKind;
  @ApiPropertyOptional({
    enum: OpeningCaptureConfidenceSchema.options,
    description: "RoomPlan's confidence; stored only on the capture create paths, ignored elsewhere and on PATCH.",
  })
  @ValidateIf((_o: unknown, value: unknown) => value !== undefined)
  @IsIn(OpeningCaptureConfidenceSchema.options)
  captureConfidence?: OpeningCaptureConfidence;
}

/** Task 50-E: a door/window in an interior wall (`RoomDocument.structureOpenings`). */
export class StructureOpeningInputDto {
  @ApiPropertyOptional({
    description: "Keep an existing opening's id when re-sending it, as for `openings`; a new id is generated when omitted.",
  })
  @IsOptional()
  @IsString()
  id?: string;
  @ApiProperty({ description: 'id of an interior wall in `structures`' }) @IsString() structureId!: string;
  @ApiProperty({ enum: OpeningType }) @IsEnum(OpeningType) type!: OpeningType;
  @ApiProperty({ description: 'metres' }) @IsNumber() @Min(0.3) @Max(6) width!: number;
  @ApiProperty({ description: 'metres' }) @IsNumber() @Min(0.3) @Max(6) height!: number;
  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  sillHeight?: number;
  @ApiProperty({ description: "distance from the interior wall's start end (local −X), metres" })
  @IsNumber()
  @Min(0)
  offset!: number;
  @ApiPropertyOptional({ enum: SwingDirection, default: SwingDirection.NONE })
  @IsOptional()
  @IsEnum(SwingDirection)
  swing?: SwingDirection;
  @ApiPropertyOptional({
    enum: OpeningKindSchema.options,
    enumName: 'OpeningKind',
    description:
      'P3-2g finer kind, as for `openings`: must be allowed for `type` (else 400 OPENING_KIND_INVALID). Omitted on a ' +
      'PATCH: the stored kind of the same id is kept while it fits the type. `null` is rejected.',
  })
  @ValidateIf((_o: unknown, value: unknown) => value !== undefined)
  @IsIn(OpeningKindSchema.options)
  kind?: OpeningKind;
  @ApiPropertyOptional({
    enum: OpeningCaptureConfidenceSchema.options,
    description: "RoomPlan's confidence; stored only on the capture create paths, ignored elsewhere and on PATCH.",
  })
  @ValidateIf((_o: unknown, value: unknown) => value !== undefined)
  @IsIn(OpeningCaptureConfidenceSchema.options)
  captureConfidence?: OpeningCaptureConfidence;
}

/** OpenAPI shape of one `RoomDocument.structures` item; the service validates it with the zod schema. */
const STRUCTURE_ITEM_SCHEMA: SchemaObject = {
  type: 'object',
  required: ['id', 'kind', 'x', 'z', 'width', 'depth'],
  properties: {
    id: {
      type: 'string',
      description:
        'On create, 1–64 characters of [A-Za-z0-9_-] (capture ids are always replaced by server ids). On update an ' +
        'id is kept only when it names a structure of this room; any other is replaced by a server id, and ' +
        'structureOpenings in the same request that name the sent id follow it (CV3-01a).',
    },
    kind: { type: 'string', enum: ['COLUMN', 'WALL'] },
    shape: { type: 'string', enum: ['RECT', 'ROUND'], default: 'RECT' },
    x: { type: 'number' },
    z: { type: 'number' },
    width: {
      type: 'number',
      description: 'metres; the length of an interior wall, the diameter of a round column',
    },
    depth: { type: 'number', description: 'metres; the thickness of an interior wall' },
    rotationY: { type: 'number', default: 0 },
    drop: {
      type: 'number',
      description:
        'P3-2g-i: WALL only. Present = the wall hangs from the ceiling: metres down from the flat ceilingHeight, ' +
        '0.10–0.90, and the underside must keep the minimum headroom over any raised floor below it (else 400 STRUCTURE_DROP_*). ' +
        'A hanging wall takes no openings.',
      minimum: 0.1,
      maximum: 0.9,
    },
  },
};

const ZONE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** An [x, z] pair as a tuple in a REQUEST: `prefixItems` makes the generated client type `[number, number]` (as scene-schema `Vec2`), not `number[]`. */
const ZONE_VEC2_SCHEMA = { type: 'array', prefixItems: [{ type: 'number' }, { type: 'number' }], minItems: 2, maxItems: 2 } as unknown as SchemaObject;
/** P3-4: the zone's `polygon` is room-frame [x, z] pairs; every coordinate must be finite (`1e400` parses to Infinity). */
@ValidatorConstraint({ name: 'finiteZonePolygon', async: false })
class FiniteZonePolygon implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return Array.isArray(value) && value.every((point: unknown) =>
      Array.isArray(point) && point.length === 2 && point.every((n: unknown) => typeof n === 'number' && Number.isFinite(n)));
  }
  defaultMessage(): string { return 'polygon must contain finite [x, z] pairs'; }
}
@ValidatorConstraint({ name: 'finiteZonePoint', async: false })
class FiniteZonePoint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return Array.isArray(value) && value.length === 2 && value.every((n: unknown) => typeof n === 'number' && Number.isFinite(n));
  }
  defaultMessage(): string { return 'must be a finite [x, z] pair'; }
}

/** P3-4: the cut line of a `split` zone, as for the raised and ceiling areas (the zone is the piece on `side` of a-b). */
export class RoomZoneSplitInputDto {
  @ApiProperty(ZONE_VEC2_SCHEMA as never) @Validate(FiniteZonePoint) a!: [number, number];
  @ApiProperty(ZONE_VEC2_SCHEMA as never) @Validate(FiniteZonePoint) b!: [number, number];
  @ApiProperty({ enum: [1, -1] }) @IsIn([1, -1]) side!: 1 | -1;
}

/**
 * P3-4: one named sub-area of the room (open kitchen into living), room frame, metres. The service validates the geometry
 * (`resolveZones`: inside the floor, no overlaps, at least 2 m² and 1.2 m wide) and answers 400 `ZONES_INVALID`.
 */
export class RoomZoneInputDto {
  @ApiProperty({ pattern: ZONE_ID_PATTERN.source, description: '1-64 characters of [A-Za-z0-9_-]; unique within the room. Zone ids are kept as sent.' })
  @IsString() @Matches(ZONE_ID_PATTERN) id!: string;
  @ApiProperty({ minLength: 1, maxLength: 40 }) @IsString() @Length(1, 40) name!: string;
  @ApiProperty({ enum: RoomTypeSchema.options, nullable: true, description: 'The zone\'s function (the `RoomType` of a space); null = none.' })
  @ValidateIf((_o: unknown, value: unknown) => value !== null)
  @IsIn(RoomTypeSchema.options) roomType!: RoomType | null;
  @ApiProperty({ type: 'array', minItems: 3, maxItems: 32, items: ZONE_VEC2_SCHEMA, description: 'Room frame, metres. Ignored for a zone with `split`: the server derives it.' })
  @IsArray() @ArrayMinSize(3) @ArrayMaxSize(32) @Validate(FiniteZonePolygon) polygon!: [number, number][];
  @ApiPropertyOptional({ type: RoomZoneSplitInputDto, description: 'A straight cut: the zone is the piece of the floor on `side` of the line a-b, minus the zones before it. `null` is rejected.' })
  @ValidateIf((_o: unknown, value: unknown) => value !== undefined)
  @IsDefined() @ValidateNested() @Type(() => RoomZoneSplitInputDto) split?: RoomZoneSplitInputDto;
  @ApiProperty({ enum: ['SECTION', 'GEOMETRY', 'USER'] }) @IsIn(['SECTION', 'GEOMETRY', 'USER']) source!: RoomZone['source'];
}
/**
 * OpenAPI shape of one stored `RoomDocument.zones` item on a read (`RoomZone`): the same keys as the input. Points stay plain
 * `number[]` on purpose, like `floorPolygon`/`raisedAreas` on the home read: openapi-fetch's `Readable<T>` turns every tuple in a
 * response into an array, so a tuple here would make `unwrap<HomeDetail>(client.GET(...))` fail to typecheck.
 */
const ZONE_VEC2_READ_SCHEMA: SchemaObject = { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 };
export const ZONE_READ_ITEM_SCHEMA: SchemaObject = {
  type: 'object',
  required: ['id', 'name', 'roomType', 'polygon', 'source'],
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    roomType: { type: 'string', enum: [...RoomTypeSchema.options], nullable: true },
    polygon: { type: 'array', items: ZONE_VEC2_READ_SCHEMA },
    split: {
      type: 'object',
      required: ['a', 'b', 'side'],
      properties: { a: ZONE_VEC2_READ_SCHEMA, b: ZONE_VEC2_READ_SCHEMA, side: { type: 'number', enum: [1, -1] } },
    },
    source: { type: 'string', enum: ['SECTION', 'GEOMETRY', 'USER'] },
  },
};
const ZONES_DESCRIPTION =
  'P3-4: named sub-areas of this one room (at most 8); zones need not tile the floor, the rest belongs to the space itself. ' +
  'A zone breaking a geometry rule is a 400 `ZONES_INVALID` with `details: { index, reason }`.';

class RoomBaseDto {
  @ApiProperty({ example: 'Yatak odam' }) @IsString() @Length(1, 80) name!: string;
  @ApiProperty({ description: 'metres', example: 2.7 })
  @IsNumber()
  @Min(ROOM_CEILING_MIN)
  @Max(ROOM_CEILING_MAX)
  ceilingHeight!: number;
  @ApiPropertyOptional({ enum: CapabilityClass, default: CapabilityClass.C })
  @IsOptional()
  @IsEnum(CapabilityClass)
  originClass?: CapabilityClass;
  @ApiPropertyOptional({ type: [OpeningInputDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => OpeningInputDto)
  openings?: OpeningInputDto[];
  @ApiPropertyOptional({
    description: 'At most 32 raised floor areas in metres: a rectangle, the piece on one side of a straight line (`split`), the step between two lines (`bandSplit`) or a free polygon with optional `holes`',
    type: 'array',
    items: RAISED_AREA_ITEM_SCHEMA,
  })
  @Allow()
  raisedAreas?: unknown;
  @ApiPropertyOptional({
    description:
      'At most 64 dropped ceiling areas in metres: a rectangle, a straight step (`split`), the step between two lines (`bandSplit`) or a free polygon with optional `holes` (a ring, `shapes` >= 3); elevation is how far it drops',
    type: 'array',
    items: CEILING_AREA_ITEM_SCHEMA,
  })
  @Allow()
  ceilingAreas?: unknown;
  @ApiPropertyOptional({
    description:
      "Whole-room tray-ceiling border (\"asma tavan\"): a band of `width` metres around the room's own walls drops by `elevation`, following the room's actual shape",
    // A property-level `required` array is consumed by Nest (it only feeds the parent's list), so the object is wrapped in `allOf`.
    allOf: [CEILING_FRAME_SCHEMA as never],
  })
  @Allow()
  ceilingFrame?: unknown;
  @ApiPropertyOptional({
    description:
      'Columns and interior walls (task 40): floor-to-ceiling footprints centred on x/z, in metres',
    type: 'array',
    items: STRUCTURE_ITEM_SCHEMA,
  })
  @Allow()
  structures?: unknown;
  @ApiPropertyOptional({ type: [RoomZoneInputDto], maxItems: 8, description: ZONES_DESCRIPTION })
  @ValidateIf((_o: unknown, value: unknown) => value !== undefined)
  @IsArray() @ArrayMaxSize(8) @ValidateNested({ each: true }) @Type(() => RoomZoneInputDto)
  zones?: RoomZoneInputDto[];
}

/** FR-ROOM-01: quick rectangular mode. */
export class CreateRectRoomDto extends RoomBaseDto {
  @ApiProperty({ description: 'metres', example: 4.2 }) @IsNumber() @Min(1) @Max(30) width!: number;
  @ApiProperty({ description: 'metres', example: 3.6 }) @IsNumber() @Min(1) @Max(30) depth!: number;
}

/** FR-ROOM-02: freeform floor polygon. */
export class CreatePolygonRoomDto extends RoomBaseDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'array', items: { type: 'number' } },
    example: [
      [0, 0],
      [4, 0],
      [4, 3],
      [0, 3],
    ],
  })
  @IsArray()
  @ArrayMinSize(3)
  @ArrayMaxSize(40)
  floorPolygon!: [number, number][];
}

/** FR-ROOM-05: from a platform template. */
export class CreateFromTemplateDto {
  @ApiProperty({ example: 'bedroom-small' }) @IsString() templateKey!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 80) name?: string;
  @ApiPropertyOptional({ enum: CapabilityClass, default: CapabilityClass.C })
  @IsOptional() @IsEnum(CapabilityClass) originClass?: CapabilityClass;
}

/** P3-2g-f §12 A2: show or hide one captured object (never deleted). */
export class CapturedObjectVisibilityDto {
  @ApiProperty({ description: 'id of a captured object of the room' }) @IsString() @Length(1, 100) id!: string;
  // The raw value: implicit conversion would turn the string "false" into true.
  @ApiProperty() @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key]) @IsBoolean() visible!: boolean;
}

/** LV-8k: one wall's typed thickness for `UpdateRoomDto.wallThickness`. */
export class WallThicknessInputDto {
  @ApiProperty({ pattern: WALL_ID_PATTERN.source, description: 'The id of a wall of the room (`document.walls[i].id`).' })
  @IsString()
  @Matches(WALL_ID_PATTERN)
  wallId!: string;

  @ApiProperty({
    type: 'number',
    nullable: true,
    description:
      'Metres, 0.10 to 0.60 (rounded to 1 cm; 0.10 is the default and is stored as absent). `null` clears the wall\'s value. ' +
      'A range or shape problem answers 400 WALL_THICKNESS_INVALID with `details.reason`.',
  })
  @ValidateIf((_object, value: unknown) => value !== null)
  @IsNumber()
  thickness!: number | null;
}

export class UpdateRoomDto {
  @ApiPropertyOptional({ format: 'date-time' }) @IsOptional() @IsISO8601() baseUpdatedAt?: string;
  @ApiPropertyOptional({
    minimum: 2,
    maximum: 9,
    description:
      'LV-8a stale-client marker, shared by `raisedAreas` and `ceilingAreas`: this client knows `polygon`, `holes`, `split`, `bandSplit`, ' +
      '`groupId`, `preset` and `transition` and sends full lists; `3` additionally means it knows ceiling `holes` (a ring-shaped ceiling area): ' +
      'with `2` or no marker a ceiling ring can be neither created nor changed (400 CEILING_HOLES_UNSUPPORTED), an unchanged one is restored by id and a one whose outline changed loses its holes. A marked list replaces the stored list as sent and needs ' +
      '`baseUpdatedAt` (400 BASE_REQUIRED without it, 409 ROOM_CHANGED when the room moved on). Without the marker a room that ' +
      'stores several areas keeps the areas the payload does not mention and restores keys an older client dropped. `4` additionally means the client knows the frame `profile`: a frame object sent without it keeps the stored profile, `profile: null` clears it. ' +
      '`5` additionally means it knows the slab `thickness` (a ceiling area and a profile entry): below 5 an area or entry sent without it keeps the stored thickness, `thickness: null` clears it. Never stored',
  })
  @IsOptional()
  @IsInt()
  @Min(2)
  @Max(9)
  shapes?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 80) name?: string;
  @ApiPropertyOptional({ description: 'metres' })
  @IsOptional()
  @IsNumber()
  @Min(ROOM_CEILING_MIN)
  @Max(ROOM_CEILING_MAX)
  ceilingHeight?: number;
  @ApiPropertyOptional({ type: 'array', items: { type: 'array', items: { type: 'number' } } })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(3)
  @ArrayMaxSize(40)
  floorPolygon?: [number, number][];
  @ApiPropertyOptional({
    type: [String],
    maxItems: 40,
    pattern: WALL_ID_PATTERN.source,
    description:
      'CV3-01a: one id per edge of `floorPolygon`, sent only with it (else WALL_IDS_INVALID). An id is kept when it ' +
      'names a wall of this room and is not repeated; any other is replaced by a new one. Send it with every edit ' +
      'that adds or removes a corner; without it ids carry over only when the walls clearly stay in place.',
  })
  // Not @IsOptional: that would let `null` through to the service.
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(40)
  @Matches(WALL_ID_PATTERN, { each: true })
  wallIds?: string[];
  @ApiPropertyOptional({
    type: [WallThicknessInputDto],
    maxItems: 40,
    description:
      'LV-8k: sets (a number) or clears (`null`) the thickness of the listed walls, by wall id; walls not listed keep theirs, and every PATCH ' +
      'keeps stored thicknesses by wall id. Never together with `floorPolygon` (400 WALL_THICKNESS_INVALID, reason WITH_POLYGON). ' +
      '400 WALL_THICKNESS_INVALID with `details.reason` (and `details.wallId` when one wall is meant): NO_WALL_IDS, DUPLICATE_ID, UNKNOWN_WALL, RANGE (0.10 to 0.60 m) or SHAPE (the bodies do not make a simple outline). ' +
      'A new or changed value while WALL_THICKNESS_ENABLED is off answers 422 FEATURE_DISABLED; clearing and the stored value sent again are allowed. ' +
      'Lowering a thickness under a stored niche is never refused (the niche is drawn at the new cap and warned).',
  })
  // Not @IsOptional: that would let `null` through to the service.
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => WallThicknessInputDto)
  wallThickness?: WallThicknessInputDto[];
  @ApiPropertyOptional({ type: [OpeningInputDto], description: 'Replaces the opening set' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => OpeningInputDto)
  openings?: OpeningInputDto[];
  @ApiPropertyOptional({
    description:
      'Replaces the raised floor areas (empty array removes them). With `shapes` (>= 2) the list is the full list (at most 32). ' +
      'Without it, a room that stores several areas keeps the ones this list does not replace (see `shapes`)',
    type: 'array',
    items: RAISED_AREA_ITEM_SCHEMA,
  })
  @Allow()
  raisedAreas?: unknown;
  @ApiPropertyOptional({
    description:
      'Replaces the dropped ceiling areas (empty array removes them). With `shapes` (>= 2) the list is the full list (at most 64). ' +
      'Without it, a room that stores several areas keeps the ones this list does not replace (see `shapes`)',
    type: 'array',
    items: CEILING_AREA_ITEM_SCHEMA,
  })
  @Allow()
  ceilingAreas?: unknown;
  @ApiPropertyOptional({
    description: 'Replaces the whole-room tray-ceiling border (omit to leave unchanged, null/undefined value removes it)',
    // A property-level `required` array is consumed by Nest (it only feeds the parent's list), so the object is wrapped in `allOf`.
    allOf: [CEILING_FRAME_SCHEMA as never],
  })
  @Allow()
  ceilingFrame?: unknown;
  @ApiPropertyOptional({
    description:
      'Replaces the columns and interior walls (task 40); omit to leave them unchanged, an empty array removes them all. ' +
      'An id that does not name a structure of this room is replaced by a server id (CV3-01a).',
    type: 'array',
    items: STRUCTURE_ITEM_SCHEMA,
  })
  @Allow()
  structures?: unknown;
  @ApiPropertyOptional({
    type: [RoomZoneInputDto],
    maxItems: 8,
    description: `${ZONES_DESCRIPTION} Replaces the zones; omit to leave them unchanged (they follow a floor polygon edit and are clipped to it, see \`zonesDropped\`), an empty array removes them all. \`null\` is rejected.`,
  })
  @ValidateIf((_o: unknown, value: unknown) => value !== undefined)
  @IsArray() @ArrayMaxSize(8) @ValidateNested({ each: true }) @Type(() => RoomZoneInputDto)
  zones?: RoomZoneInputDto[];
  @ApiPropertyOptional({
    type: [StructureOpeningInputDto],
    description:
      'Replaces the doors/windows in interior walls (task 50-E); omit to leave them unchanged. Openings of an interior wall that `structures` removes are dropped.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => StructureOpeningInputDto)
  structureOpenings?: StructureOpeningInputDto[];
  @ApiPropertyOptional({
    type: [CapturedObjectVisibilityDto],
    description:
      'P3-2g-f: shows or hides captured objects by id in the same update (e.g. an object turned into an interior wall); ' +
      'omit to leave them unchanged. An unknown id is a 400 CAPTURED_OBJECT_NOT_FOUND.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CapturedObjectVisibilityDto)
  capturedObjectVisibility?: CapturedObjectVisibilityDto[];
}


@ValidatorConstraint({ name: 'finiteVec2Polygon', async: false })
class FiniteVec2Polygon implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return Array.isArray(value) && value.every((point: unknown) =>
      Array.isArray(point) && point.length === 2 && point.every((n: unknown) => typeof n === 'number' && Number.isFinite(n)));
  }
  defaultMessage(): string { return 'floorPolygon must contain finite [x, z] pairs'; }
}

export class CapturePositionDto {
  @ApiProperty() @IsNumber() x!: number;
  @ApiProperty() @IsNumber() y!: number;
  @ApiProperty() @IsNumber() z!: number;
}

@ValidatorConstraint({ name: 'captureKeyWithRawCategory', async: false })
class CaptureKeyWithRawCategory implements ValidatorConstraintInterface {
  validate(category: unknown, args: ValidationArguments): boolean {
    const object = args.object as CapturedObjectInputDto;
    return !(object.rawCategory !== undefined || object.source === 'MANUAL' || object.source === 'DETECTOR') || (typeof category === 'string'
      && /^[a-z0-9_]+(\.[a-z0-9_]+){0,2}$/.test(category) && category.length <= 40);
  }
  defaultMessage(): string { return 'category must be a well-formed capture key for records with rawCategory, MANUAL or DETECTOR source'; }
}

export class WallColorInputDto {
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) wallIndex!: number;
  @ApiProperty({ pattern: '^#[0-9a-fA-F]{6}$' })
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.toLowerCase() : value)
  @Matches(/^#[0-9a-f]{6}$/) colorHex!: string;
}
export class SurfaceColorsInputDto {
  @ApiPropertyOptional({ pattern: '^#[0-9a-fA-F]{6}$' }) @ValidateIf((_object, value: unknown) => value !== undefined)
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.toLowerCase() : value)
  @Matches(/^#[0-9a-f]{6}$/) floor?: string;
  @ApiPropertyOptional({ pattern: '^#[0-9a-fA-F]{6}$' }) @ValidateIf((_object, value: unknown) => value !== undefined)
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.toLowerCase() : value)
  @Matches(/^#[0-9a-f]{6}$/) ceiling?: string;
  @ApiPropertyOptional({ type: [WallColorInputDto], maxItems: 40 }) @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsArray() @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => WallColorInputDto) walls?: WallColorInputDto[];
}

export class CapturedObjectInputDto {
  @ApiPropertyOptional({ pattern: '^#[0-9a-fA-F]{6}$' }) @ValidateIf((_object, value: unknown) => value !== undefined)
  @Transform(({ value }: { value: unknown }) => typeof value === 'string' ? value.toLowerCase() : value)
  @Matches(/^#[0-9a-f]{6}$/) colorHex?: string;
  @ApiProperty({ maxLength: 40 })
  @Transform(({ obj, value }: { obj: Record<string, unknown>; value: unknown }) =>
    (obj.rawCategory !== undefined || obj.source === 'MANUAL' || obj.source === 'DETECTOR') && typeof value === 'string' ? value.trim().toLowerCase() : value)
  @IsString() @Length(1, 40) @Validate(CaptureKeyWithRawCategory) category!: string;
  @ApiPropertyOptional({ minLength: 1, maxLength: 40 })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key])
  @IsString() @Length(1, 40) rawCategory?: string;
  @ApiPropertyOptional({ enum: AnchorTypeSchema.options })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsIn(AnchorTypeSchema.options) anchor?: AnchorType;
  @ApiPropertyOptional({ enum: CapturedObjectSourceSchema.options })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsIn(CapturedObjectSourceSchema.options) source?: CapturedObjectSource;
  @ApiProperty({ minimum: 0.05, maximum: 10 }) @IsNumber() @Min(0.05) @Max(10) width!: number;
  @ApiProperty({ minimum: 0.05, maximum: 10 }) @IsNumber() @Min(0.05) @Max(10) depth!: number;
  @ApiProperty({ minimum: 0.01, maximum: 10 }) @IsNumber() @Min(0.01) @Max(10) height!: number;
  @ApiProperty({ type: CapturePositionDto }) @IsDefined() @ValidateNested() @Type(() => CapturePositionDto) position!: CapturePositionDto;
  @ApiProperty() @IsNumber() rotationY!: number;
  @ApiProperty() @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key]) @IsBoolean() visible!: boolean;
  @ApiPropertyOptional({ required: false, default: false }) @IsOptional() @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key]) @IsBoolean() userCorrected?: boolean;
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      'M9-7b S2: what the capture knew about a DETECTOR box `{v: 1, score, n, size: {w, h, d: MEASURED | CLAMPED | DEFAULT}, facing?, ...}`. Optional and best effort: it is kept ' +
      'only for a DETECTOR object and a malformed, unknown-version or misplaced value is dropped silently, never a 400. Server-owned after capture: no update path takes it, and a retype deletes it. ' +
      'The server lists `capture-quality@1` in `GET /health` `capabilities` once it accepts the field.',
  })
  @Allow()
  captureQuality?: unknown;
}

/**
 * Only normalized geometry leaves the device. Ids and room provenance are server-owned: an opening may carry an `id`
 * (main's `OpeningInputDto`, kept for room updates), but a new capture room never adopts it.
 */
export class CaptureRoomDto {
  @ApiPropertyOptional({
    description: 'At most 32 raised floor areas in metres: a rectangle, the piece on one side of a straight line (`split`), the step between two lines (`bandSplit`) or a free polygon with optional `holes`',
    type: 'array',
    items: RAISED_AREA_ITEM_SCHEMA,
  })
  @Allow()
  raisedAreas?: unknown;

  @ApiPropertyOptional({
    description:
      'At most 64 dropped ceiling areas in metres: a rectangle, a straight step (`split`), the step between two lines (`bandSplit`) or a free polygon with optional `holes` (a ring, `shapes` >= 3); elevation is how far it drops',
    type: 'array',
    items: CEILING_AREA_ITEM_SCHEMA,
  })
  @Allow()
  ceilingAreas?: unknown;
  @ApiPropertyOptional({
    description: 'LV-3s: the whole-room tray-ceiling border of a capture (validated with the dropped-ceiling areas); `origin` is accepted here only',
    // A property-level `required` array is consumed by Nest (it only feeds the parent's list), so the object is wrapped in `allOf`.
    allOf: [CEILING_FRAME_WITH_ORIGIN_SCHEMA as never],
  })
  @Allow()
  ceilingFrame?: unknown;
  @ApiPropertyOptional({
    description:
      'Columns and interior walls (task 40): floor-to-ceiling footprints centred on x/z, in metres',
    type: 'array',
    items: STRUCTURE_ITEM_SCHEMA,
  })
  @Allow()
  structures?: unknown;
  @ApiPropertyOptional({ type: [RoomZoneInputDto], maxItems: 8, description: ZONES_DESCRIPTION })
  @ValidateIf((_o: unknown, value: unknown) => value !== undefined)
  @IsArray() @ArrayMaxSize(8) @ValidateNested({ each: true }) @Type(() => RoomZoneInputDto)
  zones?: RoomZoneInputDto[];
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      'M9-4 P3: capture-time lane summary `{version: 1, lane: [{cls, key, count, approx, items: [{id, size: [w, d], carrierIndex?, local?: [x, z]}]}]}` ' +
      '(`carrierIndex` indexes `capturedObjects`; `local` is the offset in the carrier\'s frame). Optional and best effort: it is stored only for a ' +
      'ROOM_DETECTOR account with an active DETECTOR consent while the matcher is on, and a malformed, oversized or ungated summary is dropped ' +
      'without failing the scan (never a 400). It is never returned by any room response.',
  })
  @Allow()
  detectionSummary?: unknown;
  @ApiPropertyOptional({
    type: [StructureOpeningInputDto],
    description:
      'P3-2g: doors/windows/passages in the interior walls of `structures`. `structureId` names a capture-local ' +
      'structure id, remapped with the structures; an `id` is ignored (new ids are generated). `null` is rejected.',
  })
  @ValidateIf((_o: unknown, value: unknown) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => StructureOpeningInputDto)
  structureOpenings?: StructureOpeningInputDto[];

  @ApiPropertyOptional({ type: SurfaceColorsInputDto }) @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsDefined() @ValidateNested() @Type(() => SurfaceColorsInputDto) surfaceColors?: SurfaceColorsInputDto;
  @ApiProperty() @IsString() @Length(1, 80) name!: string;
  @ApiProperty({ minimum: ROOM_CEILING_MIN, maximum: ROOM_CEILING_MAX })
  @IsNumber() @Min(ROOM_CEILING_MIN) @Max(ROOM_CEILING_MAX) ceilingHeight!: number;
  @ApiProperty({ type: 'array', minItems: 3, maxItems: 40, items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number' } } })
  @IsArray() @ArrayMinSize(3) @ArrayMaxSize(40) @Validate(FiniteVec2Polygon) floorPolygon!: [number, number][];
  @ApiProperty({ type: [OpeningInputDto], maxItems: 20 })
  @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => OpeningInputDto) openings!: OpeningInputDto[];
  @ApiProperty({ type: [CapturedObjectInputDto], maxItems: 150 })
  @IsArray() @ArrayMaxSize(150) @ValidateNested({ each: true }) @Type(() => CapturedObjectInputDto) capturedObjects!: CapturedObjectInputDto[];
  @ApiPropertyOptional({ required: false }) @IsOptional() @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key]) @IsBoolean() consent?: boolean;
  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 1000 }) @IsOptional() @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key]) @IsInt() @Min(1) @Max(1000) consentVersion?: number;
}

export class RetypeCapturedObjectDto {
  @ApiProperty({
    description: 'Live canonical capture registry key (excluding unknown, openings and surfaces)',
    maxLength: 80,
  })
  @IsString()
  @MaxLength(80)
  category!: string;
}
