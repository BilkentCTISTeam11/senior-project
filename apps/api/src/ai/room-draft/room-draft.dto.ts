import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Length, Matches } from 'class-validator';

export const DRAFT_TEXT_MIN = 3;
export const DRAFT_TEXT_MAX = 2000;

/** `POST /rooms/ai/draft` body (AI-05). */
export class RoomDraftDto {
  @ApiProperty({ description: '3-2000 characters (trimmed), Turkish or English; no control characters except newline. CRLF becomes a newline and a lone CR or a tab becomes a space.' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.replace(/\r\n/g, '\n').replace(/[\r\t]/g, ' ').trim() : value))
  @IsString()
  @Length(DRAFT_TEXT_MIN, DRAFT_TEXT_MAX)
  // eslint-disable-next-line no-control-regex -- control characters are exactly what this rule rejects (newline stays allowed; CR and tab were turned into newline/space by the transform above)
  @Matches(/^[^\u0000-\u0009\u000b-\u001f\u007f-\u009f]*$/, { message: 'text must not contain control characters' })
  text!: string;

  @ApiPropertyOptional({ enum: ['tr', 'en'], default: 'tr', description: 'Language of the summary and of the model\'s notes.' })
  @IsOptional() @IsIn(['tr', 'en']) locale?: 'tr' | 'en';

  @ApiPropertyOptional({ enum: ['m', 'cm'], description: 'Unit of bare numbers in the text; omitted = the model infers it.' })
  @IsOptional() @IsIn(['m', 'cm']) units?: 'm' | 'cm';
}
