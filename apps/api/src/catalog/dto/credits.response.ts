import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';
import { CREDIT_SOURCES, type CreditSource } from '../credits';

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

export class ProductCreditsResponse {
  @ApiProperty({ type: String }) productSlug!: string;
  @ApiProperty({ type: String }) productName!: string;
  @ApiProperty({
    type: ModelCreditResponse,
    isArray: true,
    description: 'Empty for products without import provenance.',
  })
  models!: ModelCreditResponse[];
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
  @ApiProperty({ type: CreditItemResponse, isArray: true }) items!: CreditItemResponse[];
  @ApiProperty({ type: Number }) page!: number;
  @ApiProperty({ type: Number }) pageSize!: number;
  @ApiProperty({ type: Number }) total!: number;
}
