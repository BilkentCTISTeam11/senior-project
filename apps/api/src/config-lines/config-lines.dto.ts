import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { ConfigModuleTypeSchema, type ConfigModuleType } from '@keyif/scene-schema';

/** The request value as sent: the global pipe's implicit conversion must not reshape a free-form JSON document. */
const raw = (): PropertyDecorator => Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key]);

export const CONFIG_LINE_KINDS = ['KITCHEN', 'STORAGE'] as const;
export const CONFIG_LINE_STATUSES = ['DRAFT', 'ACTIVE', 'HIDDEN'] as const;
export const CONFIG_MODULE_TYPES = ConfigModuleTypeSchema.options;

const OPTIONS_DOC =
  'Option catalogue {frontFinish|handle|carcass|worktop: [{id, labelTr, labelEn, colourHex?, materialKey?, tier?, hidden?}]}; at most 64 per kind and 32 kB. Existing entries may be hidden, shown again or relabelled (labelTr, labelEn), never removed, re-keyed or changed in colourHex, materialKey or tier.';
const PAYLOAD_DOC =
  'Revision payload version 1: {params: {width|height|depth: {min, max, step?, standard?}}, options, finishKinds, slots?}; at most 32 kB (layout is refused until 02 defines it).';

export class CreateConfigLineDto {
  @ApiProperty({ minLength: 2, maxLength: 64, pattern: '^[a-z0-9]+(-[a-z0-9]+)*$' })
  @IsString()
  @Length(2, 64)
  @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  slug!: string;

  @ApiProperty({ minLength: 1, maxLength: 120 })
  @IsString()
  @Length(1, 120)
  name!: string;

  @ApiProperty({ enum: CONFIG_LINE_KINDS })
  @IsIn(CONFIG_LINE_KINDS)
  kind!: (typeof CONFIG_LINE_KINDS)[number];

  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: 'Carcass defaults in metres (panelT, backT, plinthH, worktopT, toeRecess, wallUnitBottom).' })
  @IsOptional()
  @raw()
  @IsObject()
  carcassDefaults?: Record<string, unknown>;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: OPTIONS_DOC })
  @IsOptional()
  @raw()
  @IsObject()
  options?: Record<string, unknown>;
}

export class UpdateConfigLineDto {
  @ApiProperty({ minimum: 1, description: 'The line contentVersion the change was made from (compare-and-set: 409 when it moved meanwhile).' })
  @IsInt()
  @Min(1)
  contentVersion!: number;

  @ApiPropertyOptional({ minLength: 1, maxLength: 120 })
  @IsOptional()
  @IsString()
  @Length(1, 120)
  name?: string;

  @ApiPropertyOptional({ enum: CONFIG_LINE_STATUSES })
  @IsOptional()
  @IsIn(CONFIG_LINE_STATUSES)
  status?: (typeof CONFIG_LINE_STATUSES)[number];

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @raw()
  @IsObject()
  carcassDefaults?: Record<string, unknown>;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: OPTIONS_DOC })
  @IsOptional()
  @raw()
  @IsObject()
  options?: Record<string, unknown>;
}

export class CreateConfigTemplateDto {
  @ApiProperty({ minLength: 2, maxLength: 140 })
  @IsString()
  @Length(2, 140)
  name!: string;

  @ApiPropertyOptional({ maxLength: 4000 })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string;

  @ApiProperty({ enum: CONFIG_MODULE_TYPES, description: 'Sets the product anchorType (base/tall/filler: FLOOR, wall units: WALL).' })
  @IsIn(CONFIG_MODULE_TYPES)
  moduleType!: ConfigModuleType;

  @ApiProperty({ description: 'Default configuration width in metres (the product width); must resolve under the payload.' })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0.01)
  @Max(6)
  width!: number;

  @ApiProperty({ description: 'Default configuration height in metres.' })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0.01)
  @Max(3.2)
  height!: number;

  @ApiProperty({ description: 'Default configuration depth in metres.' })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0.01)
  @Max(1.2)
  depth!: number;

  @ApiProperty({ type: 'object', additionalProperties: true, description: PAYLOAD_DOC })
  @raw()
  @IsObject()
  payload!: Record<string, unknown>;
}

export class CreateConfigRevisionDto {
  @ApiProperty({ minimum: 1, description: 'The current revision the new one is based on; the new revision is baseRev + 1 (409 when it moved).' })
  @IsInt()
  @Min(1)
  baseRev!: number;

  @ApiProperty({ type: 'object', additionalProperties: true, description: PAYLOAD_DOC })
  @raw()
  @IsObject()
  payload!: Record<string, unknown>;

  @ApiPropertyOptional({ description: 'New default width in metres (the product width); omitted keeps the current one. Must resolve under the payload.' })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0.01)
  @Max(6)
  width?: number;

  @ApiPropertyOptional({ description: 'New default height in metres; omitted keeps the current one.' })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0.01)
  @Max(3.2)
  height?: number;

  @ApiPropertyOptional({ description: 'New default depth in metres; omitted keeps the current one.' })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0.01)
  @Max(1.2)
  depth?: number;
}
