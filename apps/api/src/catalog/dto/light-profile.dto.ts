import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class LightProfileNameResponse {
  @ApiProperty({ type: String }) tr!: string;
  @ApiProperty({ type: String }) en!: string;
}

export class LightProfileResponse {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: LightProfileNameResponse }) name!: LightProfileNameResponse;
  @ApiProperty({ type: String }) iesUrl!: string;
  @ApiProperty({ type: String }) sha256!: string;
  @ApiProperty({ type: Boolean }) symmetric!: boolean;
  @ApiProperty({ type: Number }) lumens!: number;
  @ApiProperty({ type: Number }) cct!: number;
  @ApiProperty({ type: String }) licence!: string;
  @ApiProperty({ type: String, nullable: true }) sourceUrl!: string | null;
}

export class LightProfilesCatalogueResponse {
  @ApiProperty({ type: Number }) version!: number;
  @ApiProperty({ type: String }) licence!: string;
  @ApiProperty({ type: LightProfileResponse, isArray: true }) profiles!: LightProfileResponse[];
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'array', items: { type: 'string' } },
  })
  types!: Record<string, string[]>;
}

export class ProductCustomIesResponse {
  @ApiProperty({ type: String }) url!: string;
  @ApiProperty({ type: String }) filename!: string;
  @ApiProperty({ type: String }) sha256!: string;
  @ApiProperty({ type: String }) sourceUrl!: string;
  @ApiProperty({ type: String }) licenceTerms!: string;
  @ApiProperty({ type: String }) uploadedAt!: string;
}

export class ProductLightSpecResponse {
  @ApiProperty({ type: String, nullable: true }) lightType!: string | null;
  @ApiProperty({ type: String, nullable: true }) profileId!: string | null;
  @ApiProperty({ type: Number, nullable: true }) lumens!: number | null;
  @ApiProperty({ type: Number, nullable: true }) cct!: number | null;
  @ApiProperty({ type: ProductCustomIesResponse, nullable: true }) customIes!: ProductCustomIesResponse | null;
}

/** Input DTO for `lightSpec` on `POST /vendor/products` and `PATCH /vendor/products/:id`. */
export class ProductLightSpecDto {
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  lightType?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  profileId?: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 10, maximum: 100000 })
  @IsOptional()
  @IsInt()
  @Min(10)
  @Max(100_000)
  lumens?: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 2000, maximum: 6500 })
  @IsOptional()
  @IsInt()
  @Min(2000)
  @Max(6500)
  cct?: number | null;
}
