import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { ErrorBody } from './http-exception.filter';

/** OpenAPI shape of every error body written by HttpExceptionFilter: `{ statusCode, code, message, details? }`. */
export class ErrorResponse implements ErrorBody {
  @ApiProperty({ example: 404 }) statusCode!: number;
  @ApiProperty({ description: 'Stable machine-readable code; clients must tolerate codes they do not know', example: 'NOT_FOUND' })
  code!: string;
  @ApiProperty({ description: 'Human-readable message' }) message!: string;
  @ApiPropertyOptional({ description: 'Code-specific details', type: 'object', additionalProperties: true }) details?: unknown;
}
