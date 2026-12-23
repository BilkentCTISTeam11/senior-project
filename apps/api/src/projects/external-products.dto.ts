import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsIn, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateBy, ValidateIf } from 'class-validator';
import { AnchorType, ExternalProductKind } from '../generated/prisma/client';
import { cleanText, MAX_LINK_LENGTH } from './external-product.rules';

/** PRO-V1-8 (docs/tasks/pro/PRO-V1-8-external-products.md section 4). */
export const EXTERNAL_ANCHORS = [AnchorType.FLOOR, AnchorType.WALL, AnchorType.CEILING] as const;
export type ExternalAnchor = (typeof EXTERNAL_ANCHORS)[number];

const MIN_SIDE = 0.01;
const MAX_SIDE = 10;
const MAX_HEIGHT = 6;
const MAX_PRICE = 100_000_000;
/** No control, private-use or unassigned characters: the text is shown to administrators and written to CSV. */
const PLAIN = /^\P{C}*$/u;

const collapse = ({ value }: { value: unknown }) => cleanText(value);
/** An empty optional field clears it (null); `undefined` leaves it as it is. */
const collapseOrNull = ({ value }: { value: unknown }) => collapse({ value }) || (typeof value === 'string' ? null : value);
const given = (_o: unknown, v: unknown) => v !== undefined;
const notNull = (_o: unknown, v: unknown) => v !== null;

/** Characters as the database counts them (code points); `@Length` leaves some out, and the CHECK would then answer 500. */
const Characters = (min: number, max: number) =>
  ValidateBy({
    name: 'characters',
    validator: {
      validate: (v: unknown) => typeof v === 'string' && [...v].length >= min && [...v].length <= max,
      defaultMessage: (args) => `${args?.property}: ${min} to ${max} characters`,
    },
  });
/** Two decimals at most. Not `maxDecimalPlaces`: class-validator throws on a number written with an exponent (1e-7). */
const Money = () =>
  ValidateBy({
    name: 'money',
    validator: {
      validate: (v: unknown) => typeof v === 'number' && Math.round(v * 100) / 100 === v,
      defaultMessage: (args) => `${args?.property}: at most 2 decimals`,
    },
  });

const Side = (max: number): PropertyDecorator => (target, key) => {
  IsNumber()(target, key);
  Min(MIN_SIDE)(target, key as string);
  Max(max)(target, key as string);
};

class OptionalFields {
  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 0, maximum: MAX_PRICE, description: 'TRY, at most 2 decimals' })
  @IsOptional()
  @ValidateIf(notNull)
  @IsNumber()
  @Money()
  @Min(0)
  @Max(MAX_PRICE)
  price?: number | null;

  @ApiPropertyOptional({ type: String, nullable: true, minLength: 2, maxLength: 120, description: 'A company name; e-mail addresses and phone numbers are refused' })
  @IsOptional()
  @Transform(collapseOrNull)
  @ValidateIf(notNull)
  @IsString()
  @Characters(2, 120)
  @Matches(PLAIN, { message: 'supplierName: control characters are not allowed' })
  supplierName?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: MAX_LINK_LENGTH, description: 'http or https; stored and shown, never fetched' })
  @IsOptional()
  @Transform(collapseOrNull)
  @ValidateIf(notNull)
  @IsString()
  @MaxLength(MAX_LINK_LENGTH)
  link?: string | null;
}

export class CreateExternalProductDto extends OptionalFields {
  @ApiProperty({ minLength: 1, maxLength: 160 })
  @Transform(collapse)
  @IsString()
  @Characters(1, 160)
  @Matches(PLAIN, { message: 'name: control characters are not allowed' })
  name!: string;

  @ApiPropertyOptional({ enum: ExternalProductKind, enumName: 'ExternalProductKind', default: ExternalProductKind.GENERAL })
  @IsOptional()
  @IsEnum(ExternalProductKind)
  kind?: ExternalProductKind;

  @ApiPropertyOptional({ enum: EXTERNAL_ANCHORS, default: AnchorType.FLOOR, description: 'RUG, TABLE and CHAIR are FLOOR only' })
  @IsOptional()
  @IsIn(EXTERNAL_ANCHORS)
  anchor?: ExternalAnchor;

  @ApiProperty({ minimum: MIN_SIDE, maximum: MAX_SIDE, description: 'Metres' })
  @Side(MAX_SIDE)
  width!: number;

  @ApiProperty({ minimum: MIN_SIDE, maximum: MAX_SIDE, description: 'Metres' })
  @Side(MAX_SIDE)
  depth!: number;

  @ApiProperty({ minimum: MIN_SIDE, maximum: MAX_HEIGHT, description: 'Metres' })
  @Side(MAX_HEIGHT)
  height!: number;
}

export class UpdateExternalProductDto extends OptionalFields {
  @ApiPropertyOptional({ minLength: 1, maxLength: 160 })
  @ValidateIf(given)
  @Transform(collapse)
  @IsString()
  @Characters(1, 160)
  @Matches(PLAIN, { message: 'name: control characters are not allowed' })
  name?: string;

  @ApiPropertyOptional({ enum: ExternalProductKind, enumName: 'ExternalProductKind' })
  @ValidateIf(given)
  @IsEnum(ExternalProductKind)
  kind?: ExternalProductKind;

  @ApiPropertyOptional({ enum: EXTERNAL_ANCHORS })
  @ValidateIf(given)
  @IsIn(EXTERNAL_ANCHORS)
  anchor?: ExternalAnchor;

  @ApiPropertyOptional({ minimum: MIN_SIDE, maximum: MAX_SIDE })
  @ValidateIf(given)
  @Side(MAX_SIDE)
  width?: number;

  @ApiPropertyOptional({ minimum: MIN_SIDE, maximum: MAX_SIDE })
  @ValidateIf(given)
  @Side(MAX_SIDE)
  depth?: number;

  @ApiPropertyOptional({ minimum: MIN_SIDE, maximum: MAX_HEIGHT })
  @ValidateIf(given)
  @Side(MAX_HEIGHT)
  height?: number;
}

export class ExternalProductResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ExternalProductKind, enumName: 'ExternalProductKind' }) kind!: ExternalProductKind;
  @ApiProperty({ enum: EXTERNAL_ANCHORS }) anchor!: ExternalAnchor;
  @ApiProperty({ description: 'Metres' }) width!: number;
  @ApiProperty({ description: 'Metres' }) depth!: number;
  @ApiProperty({ description: 'Metres' }) height!: number;
  @ApiProperty({ type: Number, nullable: true, description: 'TRY' }) price!: number | null;
  @ApiProperty({ type: String, nullable: true }) supplierName!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'http or https' }) link!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'The link’s site, without www.' }) linkHost!: string | null;
  @ApiProperty({ type: String, nullable: true }) photoUrl!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}
