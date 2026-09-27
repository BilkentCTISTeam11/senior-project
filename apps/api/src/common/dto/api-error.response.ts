import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { type ErrorBody } from '../http-exception.filter';

export class ApiErrorDto implements ErrorBody {
  @ApiProperty({ type: Number }) statusCode!: number;
  @ApiProperty({ type: String }) code!: string;
  @ApiProperty({ type: String }) message!: string;
  @ApiPropertyOptional({
    description: 'Additional validation or domain error data; shape depends on code.',
  })
  details?: unknown;
}
