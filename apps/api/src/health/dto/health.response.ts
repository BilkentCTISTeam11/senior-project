import { ApiProperty } from '@nestjs/swagger';

export class HealthResponse {
  @ApiProperty({ enum: ['ok'] }) status!: 'ok';
  @ApiProperty({ type: String, format: 'date-time' }) time!: string;
  @ApiProperty({
    type: String,
    isArray: true,
    description: 'Build-time capability keys of this API image (`<name>@<version>`); the catalogue importer requires them before it attaches family siblings.',
    example: ['family-read@1', 'family-collapse@1'],
  })
  capabilities!: string[];
}
