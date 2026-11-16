import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsISO8601, IsString, IsUUID, Length, ValidateIf } from 'class-validator';
import { OptionalNotNull, Raw } from '../../dto/optional-fields';

/** `POST /homes/:id/spaces/:spaceId/merge` (P3-4d §5): the space in the path (B) becomes a zone of `intoSpaceId` (A). */
export class MergeSpaceDto {
  @ApiProperty({ format: 'uuid', description: 'The larger room A that absorbs the space named in the path; its own id is 400' })
  @IsUUID()
  intoSpaceId!: string;

  @ApiPropertyOptional({
    format: 'date-time',
    description: 'Home updatedAt the client loaded; required unless dryRun; mismatch → 409 HOME_CHANGED (a retry of a merge that already happened is answered before this check)',
  })
  @ValidateIf((o: MergeSpaceDto) => o.dryRun !== true || o.baseUpdatedAt !== undefined)
  @Raw()
  @IsISO8601({ strict: true })
  baseUpdatedAt?: string;

  @ApiPropertyOptional({ minLength: 1, maxLength: 40, description: 'Name of the zone; default: the name of the merged room' })
  @OptionalNotNull()
  @IsString()
  @Length(1, 40)
  zoneName?: string;

  @ApiPropertyOptional({ description: 'true: runs every check and answers the summary (merge only), takes no lock and writes nothing; baseUpdatedAt is ignored' })
  @OptionalNotNull()
  @IsBoolean()
  dryRun?: boolean;
}
