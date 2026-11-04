import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';
import {
  CREDIT_SOURCES,
  TEXTURE_CREDIT_SOURCE_IDS,
  type CreditSource,
  type TextureCreditSource,
} from '../credits';

/** CV2-05g: read-only attribution views built from import provenance. No editing surface exists. */
export class CreditsQueryDto {
  @ApiPropertyOptional({
    enum: CREDIT_SOURCES,
    enumName: 'CreditSource',
    description: 'Only credits of one catalogue source.',
  })
  @IsOptional()
  @IsEnum(CREDIT_SOURCES)
  source?: CreditSource;

  @ApiPropertyOptional({ default: 1, maximum: 10_000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000)
  page?: number;

  @ApiPropertyOptional({ default: 50, maximum: 100 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class GeneratorCreditResponse {
  @ApiProperty({ type: String, description: 'Generator endpoint or tool name.' }) name!: string;
  @ApiProperty({ type: String, nullable: true }) termsUrl!: string | null;
}

export class PhotoCreditResponse {
  @ApiProperty({ type: String }) author!: string;
  @ApiProperty({ type: String }) licenceId!: string;
  @ApiProperty({ type: String }) licenceName!: string;
  @ApiProperty({ type: String, nullable: true }) licenceUrl!: string | null;
  @ApiProperty({ type: String, nullable: true }) sourceUrl!: string | null;
  @ApiProperty({ type: String }) changes!: string;
}

export class ImageCreditResponse {
  @ApiProperty({ type: String }) role!: string;
  @ApiProperty({ type: String }) licenceId!: string;
  @ApiProperty({ type: String }) licenceName!: string;
  @ApiProperty({ type: String, nullable: true }) licenceUrl!: string | null;
  @ApiProperty({ type: String }) author!: string;
  @ApiProperty({
    type: String,
    description:
      'Credit line built by the API from structured fields (author, generator, photo); not the stored free text.',
  })
  attribution!: string;
  @ApiProperty({ type: String, nullable: true }) sourceUrl!: string | null;
  @ApiProperty({ type: String }) changes!: string;
}

export class ModelCreditResponse {
  @ApiProperty({ enum: CREDIT_SOURCES, enumName: 'CreditSource' }) source!: CreditSource;
  @ApiProperty({ type: String }) licenceId!: string;
  @ApiProperty({ type: String }) licenceName!: string;
  @ApiProperty({ type: String, nullable: true }) licenceUrl!: string | null;
  @ApiProperty({ type: String }) author!: string;
  @ApiProperty({
    type: String,
    description:
      'Credit line built by the API from structured fields (author, generator, photo); not the stored free text.',
  })
  attribution!: string;
  @ApiProperty({
    type: String,
    description: '"unmodified" or a description of the changes made to the original.',
  })
  changes!: string;
  @ApiProperty({ type: String, nullable: true }) sourceUrl!: string | null;
  @ApiProperty({ type: GeneratorCreditResponse, nullable: true })
  generator!: GeneratorCreditResponse | null;
  @ApiProperty({
    type: PhotoCreditResponse,
    nullable: true,
    description: 'Generated models: the credited source photograph (never published).',
  })
  photo!: PhotoCreditResponse | null;
  @ApiProperty({ type: ImageCreditResponse, isArray: true }) images!: ImageCreditResponse[];
}

export class TextureCreditResponse {
  @ApiProperty({ enum: TEXTURE_CREDIT_SOURCE_IDS, enumName: 'TextureCreditSource' })
  source!: TextureCreditSource;
  @ApiProperty({ type: String, description: 'color, normal, roughness or thumbnail.' })
  slot!: string;
  @ApiProperty({ type: String }) licenceId!: string;
  @ApiProperty({ type: String }) licenceName!: string;
  @ApiProperty({ type: String, nullable: true }) licenceUrl!: string | null;
  @ApiProperty({ type: String }) author!: string;
  @ApiProperty({
    type: String,
    description: 'Fixed credit line of the source (sources-cv216.json); not stored free text.',
  })
  attribution!: string;
  @ApiProperty({ type: String, nullable: true }) sourceUrl!: string | null;
  @ApiProperty({ type: String }) changes!: string;
}

export class TextureCreditGroupResponse {
  @ApiProperty({ enum: TEXTURE_CREDIT_SOURCE_IDS, enumName: 'TextureCreditSource' })
  source!: TextureCreditSource;
  @ApiProperty({ type: String }) licenceId!: string;
  @ApiProperty({ type: String }) licenceName!: string;
  @ApiProperty({ type: String, nullable: true }) licenceUrl!: string | null;
  @ApiProperty({ type: String }) attribution!: string;
  @ApiProperty({ type: Number, description: 'Publicly visible products using this source.' })
  productCount!: number;
}

export class ProductCreditsResponse {
  @ApiProperty({ type: String }) productSlug!: string;
  @ApiProperty({ type: String }) productName!: string;
  @ApiProperty({
    type: ModelCreditResponse,
    isArray: true,
    description: 'Empty for products without import provenance.',
  })
  models!: ModelCreditResponse[];
  @ApiProperty({
    type: TextureCreditResponse,
    isArray: true,
    description: 'CV2-16b1a: credited texture sources of a surface product (empty otherwise).',
  })
  textures!: TextureCreditResponse[];
}

export class CreditGroupResponse {
  @ApiProperty({ enum: CREDIT_SOURCES, enumName: 'CreditSource' }) source!: CreditSource;
  @ApiProperty({ type: String }) licenceId!: string;
  @ApiProperty({ type: String }) licenceName!: string;
  @ApiProperty({ type: String, nullable: true }) licenceUrl!: string | null;
  @ApiProperty({ type: String }) author!: string;
  @ApiProperty({
    type: String,
    description:
      'Credit line built by the API from structured fields (author, generator, photo); not the stored free text.',
  })
  attribution!: string;
  @ApiProperty({ type: Number, description: 'Publicly visible products under this credit.' })
  productCount!: number;
}

export class CreditItemResponse extends OmitType(ModelCreditResponse, ['images'] as const) {
  @ApiProperty({ type: String }) productSlug!: string;
  @ApiProperty({ type: String }) productName!: string;
}

export class CatalogCreditsResponse {
  @ApiProperty({
    type: CreditGroupResponse,
    isArray: true,
    description: 'Licence summary over the whole public catalogue.',
  })
  groups!: CreditGroupResponse[];
  @ApiProperty({
    type: TextureCreditGroupResponse,
    isArray: true,
    description:
      'CV2-16b1a: texture licence summary (credited sources only); `groups` stays models only.',
  })
  textureGroups!: TextureCreditGroupResponse[];
  @ApiProperty({ type: CreditItemResponse, isArray: true }) items!: CreditItemResponse[];
  @ApiProperty({ type: Number }) page!: number;
  @ApiProperty({ type: Number }) pageSize!: number;
  @ApiProperty({ type: Number }) total!: number;
}
