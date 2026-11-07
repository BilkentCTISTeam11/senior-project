import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsISO8601, IsNumber, IsOptional, IsString, Max, Min, Validate, ValidateIf, ValidatorConstraint, type ValidatorConstraintInterface } from 'class-validator';
import { RECESS_MAX_DEPTH, RECESS_MIN_DEPTH, RECESS_SHAPES, type RecessShape } from '@keyif/scene-engine';

// The global pipe converts implicitly; restoring the raw JSON value keeps '0.2', true and [] from becoming numbers.
const raw = ({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key];

/** Exactly 0 (ordinary) or at least the minimum positive depth: a smaller value would cut a hole for a guest that does not sink. */
@ValidatorConstraint({ name: 'recessDepthZeroOrMin', async: false })
export class ZeroOrMinRecessDepth implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return typeof value === 'number' && (value === 0 || value >= RECESS_MIN_DEPTH);
  }
  defaultMessage(): string {
    return `recessDepth must be 0 or at least ${RECESS_MIN_DEPTH}`;
  }
}

/**
 * Body of PATCH /vendor/products/:productId/assets/:assetId/placement and /admin/assets/:id/placement.
 * Only these three keys exist: no origin attestation, evidence or capability field (E1); unknown keys are
 * rejected by the global whitelist pipe.
 */
export class AssetRecessDto {
  @ApiProperty({ type: Number, nullable: true, minimum: 0, maximum: RECESS_MAX_DEPTH, description: `Metres from the normalised bottom-centre base to the underside of the rim (SURFACE sinks). For a CIRCLE ceiling spot (CV2-04g) it is the model height minus the visible flange thickness: the distance from the model top down to the flange top face, which lies in the ceiling plane. null inherits the category fallback; 0 is explicitly ordinary; a positive depth is at least ${RECESS_MIN_DEPTH}.` })
  @Transform(raw)
  @ValidateIf((_object, value) => value !== null)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(RECESS_MAX_DEPTH)
  @Validate(ZeroOrMinRecessDepth)
  recessDepth!: number | null;

  @ApiProperty({ description: 'updatedAt of the version as loaded; a stale value is refused with 409.' })
  @Transform(raw)
  @IsString()
  @IsISO8601({ strict: true })
  expectedUpdatedAt!: string;

  @ApiPropertyOptional({ enum: RECESS_SHAPES, nullable: true, description: 'Authored flange shape: RECTANGLE or CIRCLE (recessed ceiling spots, CV2-04g); omitted preserves the stored value.' })
  @Transform(raw)
  @IsOptional()
  @IsIn(RECESS_SHAPES)
  recessShape?: RecessShape | null;
}

/** Optional body of POST /admin/assets/:id/approve: binds the approval to the revision the admin reviewed (F-01). */
export class ApproveAssetDto {
  @ApiPropertyOptional({ description: 'updatedAt of the version as reviewed; a stale value is refused with 409 ASSET_REVISION_STALE. Omitted keeps the unconditional approval.' })
  @Transform(raw)
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @IsISO8601({ strict: true })
  expectedUpdatedAt?: string;
}

/** Response of both PATCH endpoints: identity, revision and the raw stored fields. */
export class AssetRecessResponse {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: Number }) version!: number;
  @ApiProperty({ type: String }) updatedAt!: string;
  @ApiProperty({ type: Number, nullable: true }) recessDepth!: number | null;
  @ApiProperty({ type: String, nullable: true }) recessShape!: string | null;
}
