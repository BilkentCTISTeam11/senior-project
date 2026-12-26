import { CurtainSpecDto, SurfaceSpecDto, OpeningSpecDto } from './surface-spec.dto';
import { ProductLightSpecDto } from './light-profile.dto';
import { ParamSpecDto } from './param-spec.dto';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { AnchorType, FixtureType, ProductKind, VariantType } from '../../generated/prisma/client';

export class VariantInputDto {
  @ApiPropertyOptional({ description: 'Omit to create; include to update an existing variant' })
  @IsOptional()
  @IsUUID()
  id?: string;

  @ApiProperty({ example: 'Antrasit kadife' })
  @IsString()
  @Length(1, 80)
  name!: string;

  @ApiProperty({ enum: VariantType })
  @IsEnum(VariantType)
  type!: VariantType;

  @ApiProperty({ description: 'Hex colour (#rrggbb) or texture library key', example: '#3a3a3a' })
  @IsString()
  @Length(1, 120)
  value!: string;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsNumber()
  priceDelta?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  available?: boolean;

  @ApiPropertyOptional({ description: 'Vendor stock code for this combination' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sku?: string;

  @ApiPropertyOptional({ description: 'Units on hand; omit to leave untracked' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  stock?: number;

  @ApiPropertyOptional({ description: 'Low-stock threshold' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  minStock?: number;

  @ApiPropertyOptional({ description: 'Made-to-order preparation time in days' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(365)
  leadTimeDays?: number;
}

/** One member's fixed placement inside a bundle (task 19) — offsets in metres, rotation in radians. */
export class BundleMemberInputDto {
  @ApiProperty({ description: "The vendor's own product id to include as a bundle member" })
  @IsUUID()
  productId!: string;

  @ApiPropertyOptional({ description: 'metres', default: 0 })
  @IsOptional()
  @IsNumber()
  offsetX?: number;

  @ApiPropertyOptional({ description: 'metres', default: 0 })
  @IsOptional()
  @IsNumber()
  offsetY?: number;

  @ApiPropertyOptional({ description: 'metres', default: 0 })
  @IsOptional()
  @IsNumber()
  offsetZ?: number;

  @ApiPropertyOptional({ description: 'radians', default: 0 })
  @IsOptional()
  @IsNumber()
  rotationDelta?: number;
}

/** FR-VND-01: listing fields. Dimensions in metres (CON-07); shared across variants (FR-VND-06). */
export class CreateProductDto {
  @ApiPropertyOptional({ enum: ProductKind }) @IsOptional() @IsEnum(ProductKind) kind?: ProductKind;
  @ApiPropertyOptional({ type: SurfaceSpecDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SurfaceSpecDto)
  surface?: SurfaceSpecDto;
  @ApiPropertyOptional({ type: OpeningSpecDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => OpeningSpecDto)
  opening?: OpeningSpecDto | null;
  @ApiPropertyOptional({ type: CurtainSpecDto, nullable: true, description: 'CV2-21: the curtain type of a perde listing; null removes it. Only for OBJECT listings in the perde category (400 CURTAIN_TYPE_INVALID otherwise); required at activation (CURTAIN_TYPE_REQUIRED).' })
  @IsOptional()
  @ValidateNested()
  @Type(() => CurtainSpecDto)
  curtain?: CurtainSpecDto | null;
  @ApiPropertyOptional({ type: ProductLightSpecDto, nullable: true, description: 'S7-02 (Işık-2): photometric profile settings of a lighting OBJECT product; null clears non-IES fields.' })
  @IsOptional()
  @ValidateNested()
  @Type(() => ProductLightSpecDto)
  lightSpec?: ProductLightSpecDto | null;
  @ApiPropertyOptional({ type: ParamSpecDto, description: 'CV2-16e0b: resize settings of a stretchable OBJECT; needs ITEM_PARAMS_ENABLED. Set or replace only (never cleared once placed designs may rely on it).' })
  @IsOptional()
  @ValidateNested()
  @Type(() => ParamSpecDto)
  paramSpec?: ParamSpecDto;

  @ApiProperty({ example: 'Nordic üçlü kanepe' })
  @IsString()
  @Length(2, 140)
  name!: string;

  @ApiPropertyOptional({ maxLength: 4000 })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string;

  @ApiProperty({ description: 'Leaf category id' })
  @IsUUID()
  categoryId!: string;

  @ApiProperty({ example: 18999.9 })
  @IsNumber()
  @Min(0)
  @Max(10_000_000)
  price!: number;

  @ApiProperty({ description: 'metres', example: 2.1 })
  @IsNumber()
  @Min(0.01)
  @Max(20)
  width!: number;

  @ApiProperty({ description: 'metres', example: 0.9 })
  @IsNumber()
  @Min(0.01)
  @Max(20)
  depth!: number;

  @ApiProperty({ description: 'metres', example: 0.85 })
  @IsNumber()
  @Min(0.01)
  @Max(20)
  height!: number;

  @ApiProperty({ enum: AnchorType, description: 'Drives placement behaviour (FR-CAT-10)' })
  @IsEnum(AnchorType)
  anchorType!: AnchorType;

  @ApiPropertyOptional({ enum: FixtureType, default: FixtureType.NONE })
  @IsOptional()
  @IsEnum(FixtureType)
  fixtureType?: FixtureType;

  @ApiPropertyOptional({ type: [String], example: ['kadife', 'ahşap'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @IsString({ each: true })
  materials?: string[];

  @ApiPropertyOptional({ type: [String], example: ['antrasit'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @IsString({ each: true })
  colours?: string[];

  @ApiPropertyOptional({ type: [String], example: ['modern', 'iskandinav'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @IsString({ each: true })
  styleTags?: string[];

  @ApiPropertyOptional({ description: "Link to the vendor's own store page (FR-VND-05)" })
  @IsOptional()
  @IsUrl({ require_tld: false })
  @MaxLength(500)
  externalUrl?: string;

  @ApiPropertyOptional({ description: 'Brand or collection line', maxLength: 120 })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  brand?: string;

  @ApiPropertyOptional({ description: 'Vendor stock code, unique among your products', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sku?: string;

  @ApiPropertyOptional({ type: [VariantInputDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(24)
  @ValidateNested({ each: true })
  @Type(() => VariantInputDto)
  variants?: VariantInputDto[];

  @ApiPropertyOptional({
    description: 'Task 19: this product is a set of other products, placed together with one click',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  isBundle?: boolean;

  @ApiPropertyOptional({
    description:
      'PRO-V1-25: the vendor sends samples of this product. Turning it on is refused (422 FEATURE_DISABLED) while samples are switched off; turning it off always works.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  offersSamples?: boolean;

  @ApiPropertyOptional({ type: [BundleMemberInputDto], description: 'One entry per placed piece; the same product may appear several times (OC-42)' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => BundleMemberInputDto)
  bundleMembers?: BundleMemberInputDto[];
}

export class UpdateProductDto extends PartialType(CreateProductDto) {}

export class ReorderImagesDto {
  @ApiProperty({ type: [String], description: 'Image ids in display order' })
  @IsArray()
  @IsUUID('all', { each: true })
  imageIds!: string[];
}

export class VendorProductQueryDto {
  @ApiPropertyOptional({ maxLength: 120, description: 'Words of the product name; Turkish letters and accents are folded' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(120)
  q?: string;

  @ApiPropertyOptional({ enum: ['DRAFT', 'ACTIVE', 'INACTIVE'] })
  @IsOptional()
  @IsString()
  status?: 'DRAFT' | 'ACTIVE' | 'INACTIVE';

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 30 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}
