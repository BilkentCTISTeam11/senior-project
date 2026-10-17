import { ApiProperty } from '@nestjs/swagger';
import { IsISO8601, IsString } from 'class-validator';

export class ConfirmCaptureCheckDto {
  @ApiProperty({
    format: 'date-time',
    description: 'Exact checkedAt from the current capture report.',
  })
  @IsString()
  @IsISO8601({ strict: true })
  checkedAt!: string;
}
