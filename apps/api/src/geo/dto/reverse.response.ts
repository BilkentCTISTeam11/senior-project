import { ApiProperty } from '@nestjs/swagger';
import { type ReverseGeocodeResult } from '../geocoder.port';

export class ReverseGeocodeResponse implements ReverseGeocodeResult {
  @ApiProperty({ type: String, nullable: true }) city!: string | null;
  @ApiProperty({ type: String, nullable: true }) district!: string | null;
}
