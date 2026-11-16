import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, IsIn, Length, MaxLength } from 'class-validator';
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
