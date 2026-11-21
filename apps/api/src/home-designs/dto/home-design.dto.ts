import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsObject, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { OptionalNotNull, Raw } from '../../homes/dto/optional-fields';

export const ADOPT_MODES = ['LATEST', 'NONE'] as const;
export type AdoptMode = (typeof ADOPT_MODES)[number];

export class CreateHomeDesignDto {
  @ApiProperty({ minLength: 1, maxLength: 80, description: 'The set’s name ("Yaz", "Kış")' })
  @Raw()
  @IsString()
  @Length(1, 80)
  name!: string;

  @ApiPropertyOptional({
    enum: ADOPT_MODES,
    default: 'NONE',
    description: '`LATEST` moves each live room’s newest standalone design of this home into the set (they stop being separate quota units); `NONE` (default) creates an empty set.',
  })
  @OptionalNotNull()
  @IsIn(ADOPT_MODES)
  adopt?: AdoptMode;
}

export class RenameHomeDesignDto {
  @ApiProperty({ minLength: 1, maxLength: 80 })
  @Raw()
  @IsString()
  @Length(1, 80)
  name!: string;
}

/** `GET /home-designs/:id/cost`: an optional comma-separated list of room ids (each a live room of the set's home), at most 100. */
export class HomeDesignCostQuery {
  @ApiPropertyOptional({ description: 'Comma-separated room ids (uuid, at most 100) to narrow the cost to; each must be a live room of the home (else 404). Absent or empty = every room that has a member.' })
  @IsOptional()
  @IsString()
  @MaxLength(100 * 37)
  rooms?: string;
}

export const APPLY_OPS = ['SET_FLOOR', 'SET_DEFAULT_WALL', 'SET_CEILING', 'SET_BASEBOARD'] as const;

/**
 * `POST /home-designs/:id/apply` (P3-7 S6). The body is an operation, never a scene. `value` (a `MaterialRef`) xor `restore` (the inverse: per room the
 * previous value of the touched field, `null` = it was absent). The structure of `value`, `restore` and `target` is checked by `home-designs.rules`
 * and the scene engine (one error shape, 400 VALIDATION_FAILED); the pipe only fixes the top-level keys.
 */
export class ApplyHomeDesignDto {
  @ApiProperty({ enum: APPLY_OPS })
  @Raw()
  @IsIn(APPLY_OPS)
  op!: (typeof APPLY_OPS)[number];

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: 'The finish to set: a `MaterialRef` `{key, productId?, variantId?, colorHex?}` (`colorHex` needs `material-color-v1`, never on a baseboard). Exactly one of `value` and `restore`.',
  })
  @OptionalNotNull()
  @IsObject()
  value?: Record<string, unknown>;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: 'The inverse of an earlier apply: `{roomId: previous value | null}` for every target room, exactly as the earlier answer reported it. Exactly one of `value` and `restore`.',
  })
  @OptionalNotNull()
  @IsObject()
  restore?: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true, description: '`{levelId}` (the placed live rooms of that level of the set’s home) or `{roomIds}` (1 to 64 rooms of the home).' })
  @Raw()
  @IsObject()
  target!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: { type: 'integer' }, description: '`{designId: version}` of every EXISTING member design of the target rooms, as the client last saw them; a missing or stale one is 409.' })
  @Raw()
  @IsObject()
  baseVersions!: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      'true: validate and answer `preview` (per room: changed, kept, created, block) without writing or taking any lock beyond reads; the same checks as the write (a stale base version is 409).',
  })
  @OptionalNotNull()
  @IsBoolean()
  dryRun?: boolean;
}
