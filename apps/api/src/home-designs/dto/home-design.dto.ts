import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsString, Length } from 'class-validator';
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
