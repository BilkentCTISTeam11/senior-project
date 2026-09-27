import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { ApiDefaultResponse, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../common/decorators/public.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { ReverseGeocodeResponse } from './dto/reverse.response';
import { GeocoderPort } from './geocoder.port';

/** Header location picker: browser coordinates → city/district only (never a street address). */
@ApiTags('geo')
@ApiDefaultResponse({ type: ApiErrorDto })
@Controller('geo')
export class GeoController {
  constructor(private readonly geocoder: GeocoderPort) {}

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('reverse')
  @ApiOperation({ summary: 'Resolve browser coordinates to a city/district (FR-MAP-04)' })
  @ApiQuery({ name: 'lat', required: true })
  @ApiQuery({ name: 'lng', required: true })
  @ApiOkResponse({ type: ReverseGeocodeResponse })
  async reverse(@Query('lat') latRaw: string, @Query('lng') lngRaw: string) {
    const lat = Number(latRaw);
    const lng = Number(lngRaw);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      throw new BadRequestException({ code: 'INVALID_COORDS', message: 'lat/lng must be valid coordinates.' });
    }
    const result = await this.geocoder.reverseGeocode(lat, lng);
    return result ?? { city: null, district: null };
  }
}
