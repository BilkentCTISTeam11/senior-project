import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, ValidateNested } from 'class-validator';
import { PARAM_AXIS_NAMES, PARAM_HOST_KINDS, PARAM_MODES, PARAM_PRICE_UNITS } from '@keyif/scene-schema';

/**
 * CV2-16e0b: the write shape of a stretchable product's spec. Types only: the rules (range order, step grid, unit/mode
 * pairing) are `ProductParamSpecWriteSchema` in @keyif/scene-schema, applied by `assertParamSpec` so the importer shares them.
 */
export class ParamAxisDto {
  @ApiProperty({ enum: PARAM_AXIS_NAMES }) @IsIn(PARAM_AXIS_NAMES) axis!: (typeof PARAM_AXIS_NAMES)[number];
  @ApiProperty() @IsNumber() min!: number;
  @ApiProperty() @IsNumber() max!: number;
  @ApiProperty() @IsNumber() step!: number;
  @ApiProperty() @IsNumber() default!: number;
  @ApiProperty({ enum: PARAM_MODES }) @IsIn(PARAM_MODES) mode!: (typeof PARAM_MODES)[number];
}

export class ParamSpecDto {
  @ApiProperty({ type: ParamAxisDto, isArray: true, description: 'Exactly one axis in 16e0.' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1)
  @ValidateNested({ each: true })
  @Type(() => ParamAxisDto)
  axes!: ParamAxisDto[];
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() openEnabled?: boolean;
  @ApiPropertyOptional({ enum: PARAM_PRICE_UNITS, default: 'PIECE' }) @IsOptional() @IsIn(PARAM_PRICE_UNITS) priceUnit?: (typeof PARAM_PRICE_UNITS)[number];
  @ApiPropertyOptional({ default: 0, description: 'Fixed part, TRY, at most 2 decimals.' }) @IsOptional() @IsNumber() basePrice?: number;
  @ApiPropertyOptional({ default: 0 }) @IsOptional() @IsNumber() minBillable?: number;
  @ApiPropertyOptional({ default: 64, description: 'REPEAT slice cap, at most 128.' }) @IsOptional() @IsInt() maxSlices?: number;
  @ApiPropertyOptional({ enum: PARAM_HOST_KINDS, isArray: true }) @IsOptional() @IsArray() @IsIn(PARAM_HOST_KINDS, { each: true }) hostKinds?: (typeof PARAM_HOST_KINDS)[number][];
}

export class ParamKitResponse {
  @ApiProperty({ type: Number }) capStartLen!: number;
  @ApiProperty({ type: Number }) sliceLen!: number;
  @ApiProperty({ type: Number }) capEndLen!: number;
  @ApiProperty({ enum: ['CapStart', 'Middle', 'CapEnd'], isArray: true }) nodes!: ('CapStart' | 'Middle' | 'CapEnd')[];
  @ApiProperty({ type: Object, description: '{capStart, middle, capEnd} triangle counts' }) triangles!: { capStart: number; middle: number; capEnd: number };
  @ApiProperty({ type: Boolean }) uniformCrossSection!: boolean;
}

/** The stored spec as the catalogue exposes it; `kit` is worker-derived and `revision` is trigger-maintained. */
export class ParamSpecResponse extends ParamSpecDto {
  @ApiProperty({ type: Boolean }) declare openEnabled: boolean;
  @ApiProperty({ enum: PARAM_PRICE_UNITS }) declare priceUnit: (typeof PARAM_PRICE_UNITS)[number];
  @ApiProperty({ type: Number }) declare basePrice: number;
  @ApiProperty({ type: Number }) declare minBillable: number;
  @ApiProperty({ type: Number }) declare maxSlices: number;
  @ApiProperty({ enum: PARAM_HOST_KINDS, isArray: true }) declare hostKinds: (typeof PARAM_HOST_KINDS)[number][];
  @ApiProperty({ type: ParamKitResponse, nullable: true }) kit!: ParamKitResponse | null;
  @ApiProperty({ type: Number }) revision!: number;
}
