import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  NotEquals,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

/** The request value as sent: the global pipe's implicit conversion must not reshape a free-form JSON document. */
const raw = (): PropertyDecorator => Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key]);

export const MODULAR_SYSTEM_STATUSES = ['DRAFT', 'ACTIVE', 'HIDDEN'] as const;
/** Every stored kind (MOD-9a: STORAGE); WARDROBE is reserved and never written (`modular_systems_kind_v2`). */
export const MODULAR_SYSTEM_KINDS = ['SOFA', 'WARDROBE', 'STORAGE'] as const;
/** MOD-9a: the kinds a system can be created with. */
export const MODULAR_CREATE_KINDS = ['SOFA', 'STORAGE'] as const;
export type ModularCreateKind = (typeof MODULAR_CREATE_KINDS)[number];
/** MOD-1b §3: the slug rule of `modular_systems_slug_valid`; `revisions` and `by-product` would shadow public routes. */
export const MODULAR_SLUG = /^[a-z0-9-]{2,80}$/;
export const MODULAR_RESERVED_SLUGS = ['revisions', 'by-product'] as const;
/** CV3's option id (`ConfigOptionIdSchema`), which MOD reuses for every key. */
const KEY = /^[a-z0-9_-]{1,40}$/;
/** At most this many entries in each of `set` and `remove` of one mapping write (MOD-1b §4). */
export const MAPPING_WRITE_MAX = 800;

const PAYLOAD_DOC =
  'Revision payload version 1 (scene-schema ModularSystemRevPayloadSchema): {payloadVersion: 1, modules ≤ 16, finishes ≤ 48 (the first is the default), presets ≤ 16, rules {maxModules 1..8, openEnd WARN|BLOCK|ALLOW}}; at most 32 kB. ' +
  'MOD-9a: module types must belong to the system kind (SOFA: sofa types; STORAGE: UNIT, CORNER_UNIT), free modules are SOFA-only, and a STORAGE revision whose rules omit openEnd is stored with openEnd ALLOW.';

export class ModularSystemListQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all')
  vendorId?: string;

  @ApiPropertyOptional({ enum: MODULAR_SYSTEM_STATUSES })
  @IsOptional()
  @IsIn(MODULAR_SYSTEM_STATUSES)
  status?: (typeof MODULAR_SYSTEM_STATUSES)[number];

  @ApiPropertyOptional({ minimum: 1, default: 1, description: 'Page number (100 systems per page, newest first).' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page?: number;
}

export class ModularCandidatesQueryDto {
  @ApiPropertyOptional({ maxLength: 100, description: 'Case-insensitive name search.' })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  @Matches(/\S/, { message: 'q must not be blank' })
  @Matches(/^[^\0]*$/, { message: 'q must not contain NUL characters' })
  q?: string;

  @ApiPropertyOptional({ minimum: 1, default: 1, description: 'Page number (50 products per page, by name).' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page?: number;
}

export class CreateModularSystemDto {
  @ApiProperty({ format: 'uuid', description: 'The vendor that owns the products (for ABO, the import vendor).' })
  @IsUUID('all')
  vendorId!: string;

  @ApiProperty({ minLength: 1, maxLength: 120 })
  @IsString()
  @Length(1, 120)
  name!: string;

  @ApiProperty({ minLength: 2, maxLength: 80, pattern: MODULAR_SLUG.source, description: 'Not `revisions` or `by-product`.' })
  @IsString()
  @Matches(MODULAR_SLUG)
  @NotEquals(MODULAR_RESERVED_SLUGS[0])
  @NotEquals(MODULAR_RESERVED_SLUGS[1])
  slug!: string;

  @ApiProperty({ format: 'uuid', description: 'The kind\'s root category or one of its descendants: `moduler-kanepe` (SOFA), `depolama` (STORAGE).' })
  @IsUUID('all')
  categoryId!: string;

  @ApiPropertyOptional({
    enum: MODULAR_CREATE_KINDS,
    description: 'MOD-9a: the system kind, SOFA when omitted; immutable afterwards (no update field). It decides the category root and the module types a revision may use.',
  })
  @IsOptional()
  @IsIn(MODULAR_CREATE_KINDS)
  kind?: ModularCreateKind;
}

export class UpdateModularSystemDto {
  @ApiProperty({ minimum: 1, description: 'The contentVersion the change was made from (compare-and-set: 409 when it moved meanwhile).' })
  @IsInt()
  @Min(1)
  contentVersion!: number;

  @ApiPropertyOptional({ minLength: 1, maxLength: 120 })
  @IsOptional()
  @IsString()
  @Length(1, 120)
  name?: string;

  @ApiPropertyOptional({ enum: MODULAR_SYSTEM_STATUSES, description: 'DRAFT -> ACTIVE and ACTIVE <-> HIDDEN only; ACTIVE runs the preconditions.' })
  @IsOptional()
  @IsIn(MODULAR_SYSTEM_STATUSES)
  status?: (typeof MODULAR_SYSTEM_STATUSES)[number];
}

export class CreateModularRevisionDto {
  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 1,
    description: 'The current revision the new one is based on (null for the first); the new revision is (baseRev ?? 0) + 1 (409 when it moved).',
  })
  @ValidateIf((_o, value) => value !== null)
  @IsInt()
  @Min(1)
  baseRev!: number | null;

  @ApiProperty({ type: 'object', additionalProperties: true, description: PAYLOAD_DOC })
  @raw()
  @IsObject()
  payload!: Record<string, unknown>;
}

export class ModularMappingSetEntryDto {
  @ApiProperty({ pattern: KEY.source })
  @IsString()
  @Matches(KEY)
  moduleKey!: string;

  @ApiProperty({ pattern: KEY.source })
  @IsString()
  @Matches(KEY)
  finishKey!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('all')
  productId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true, description: 'null maps the product itself (no variant).' })
  @ValidateIf((_o, value) => value !== null && value !== undefined)
  @IsUUID('all')
  variantId!: string | null;
}

export class ModularMappingRemoveEntryDto {
  @ApiProperty({ pattern: KEY.source })
  @IsString()
  @Matches(KEY)
  moduleKey!: string;

  @ApiProperty({ pattern: KEY.source })
  @IsString()
  @Matches(KEY)
  finishKey!: string;
}

export class PutModularMappingDto {
  @ApiProperty({ minimum: 1, description: 'The system contentVersion the change was made from (compare-and-set).' })
  @IsInt()
  @Min(1)
  contentVersion!: number;

  @ApiProperty({ type: [ModularMappingSetEntryDto], maxItems: MAPPING_WRITE_MAX, description: 'Module × finish -> product (and variant); upserted.' })
  @IsArray()
  @ArrayMaxSize(MAPPING_WRITE_MAX)
  @ValidateNested({ each: true })
  @Type(() => ModularMappingSetEntryDto)
  set!: ModularMappingSetEntryDto[];

  @ApiProperty({ type: [ModularMappingRemoveEntryDto], maxItems: MAPPING_WRITE_MAX, description: 'Module × finish pairs to unmap (a pair not mapped is ignored).' })
  @IsArray()
  @ArrayMaxSize(MAPPING_WRITE_MAX)
  @ValidateNested({ each: true })
  @Type(() => ModularMappingRemoveEntryDto)
  remove!: ModularMappingRemoveEntryDto[];
}
