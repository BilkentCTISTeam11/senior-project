import { BadRequestException, Controller, Delete, Get, Body, Header, Headers, Param, ParseIntPipe, ParseUUIDPipe, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiDefaultResponse, ApiHeader, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type Request } from 'express';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { ThrottlePerUser } from '../rate-limit/per-user-throttle';
import {
  ObjectCropDeleteResponse,
  ObjectCropListResponse,
  ObjectCropManifestDto,
  ObjectCropManifestResponse,
  ObjectCropStoredResponse,
} from './dto/object-crops.dto';
import { CROP_BINS, CROP_MAX_BYTES, CROP_MAX_PER_OBJECT, GEN_BINS, GEN_MAX_BYTES, GEN_MAX_PER_OBJECT } from './object-crops';
import { ObjectCropsService } from './object-crops.service';

const NOT_FOUND = 'CROPS_DISABLED: no ROOM_DETECTOR flag, no capture in the plan or the private store is off. NOT_FOUND: not the caller\'s room, or it was deleted.';

/**
 * M9-1b3 (§C2): object crops of ROOM_DETECTOR test accounts (CON-12 test exception). The crop body is raw `image/jpeg`; the
 * route-only raw parser and its early Content-Length check are in body-parsers.ts (body parsing is off app-wide).
 */
@ApiTags('capture')
@ApiDefaultResponse({ type: ApiErrorDto })
@ApiBearerAuth()
@CustomerOnly()
@Controller('capture/rooms/:roomId/object-crops')
export class ObjectCropsController {
  constructor(private readonly crops: ObjectCropsService) {}

  // One room is at most 200 crops: 600 per hour per account covers a few retries, and the address limit is looser (NAT).
  @Throttle({ default: { limit: 2400, ttl: 3_600_000 } })
  @ThrottlePerUser(600, 3_600_000)
  @Header('Cache-Control', 'no-store')
  @Put('manifest')
  @ApiOperation({ summary: 'Set the selection metadata of already uploaded crops (M9-1b3)' })
  @ApiOkResponse({ type: ObjectCropManifestResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: NOT_FOUND })
  manifest(@CurrentUser() user: AuthUser, @Param('roomId', ParseUUIDPipe) roomId: string, @Body() dto: ObjectCropManifestDto) {
    return this.crops.setManifest(user.id, roomId, dto);
  }

  @Throttle({ default: { limit: 2400, ttl: 3_600_000 } })
  @ThrottlePerUser(600, 3_600_000)
  @Header('Cache-Control', 'no-store')
  @Put(':objectRef/:index')
  @ApiOperation({
    summary: 'Upload one object crop as a raw JPEG (M9-1b3; at most 200 KB; the same sha256 on the same index is a no-op, another one overwrites)',
  })
  @ApiConsumes('image/jpeg')
  @ApiBody({ schema: { type: 'string', format: 'binary' } })
  @ApiHeader({ name: 'X-Crop-Azimuth-Bin', required: true, description: `Integer 0-${CROP_BINS - 1}: the azimuth bin of the view.` })
  @ApiOkResponse({ type: ObjectCropStoredResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: NOT_FOUND })
  put(
    @CurrentUser() user: AuthUser,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Param('objectRef', ParseUUIDPipe) objectRef: string,
    @Param('index', ParseIntPipe) index: number,
    @Headers('x-crop-azimuth-bin') azimuthBin: string | undefined,
    @Req() req: Request,
  ) {
    if (index < 0 || index >= CROP_MAX_PER_OBJECT) {
      throw new BadRequestException({ code: 'INVALID_CROP', message: `index must be 0-${CROP_MAX_PER_OBJECT - 1}` });
    }
    const body: unknown = req.body;
    if (!Buffer.isBuffer(body) || body.length < 1 || body.length > CROP_MAX_BYTES) {
      throw new BadRequestException({ code: 'INVALID_CROP', message: 'send the crop as a non-empty image/jpeg body of at most 200 KB' });
    }
    const bin = azimuthBin !== undefined && /^\d$/.test(azimuthBin) ? Number(azimuthBin) : NaN;
    return this.crops.putCrop(user.id, roomId, objectRef.toLowerCase(), index, bin, body);
  }

  // M9-1c2: generation photos (up to 4 per object, 1 MB each); the same raw parser with a 1 MB limit.
  @Throttle({ default: { limit: 2400, ttl: 3_600_000 } })
  @ThrottlePerUser(600, 3_600_000)
  @Header('Cache-Control', 'no-store')
  @Put(':objectRef/gen/:index')
  @ApiOperation({ summary: 'Upload one generation photo as a raw JPEG (M9-1c2; at most 1 MB, index 0-3; same sha256 is a no-op)' })
  @ApiConsumes('image/jpeg')
  @ApiBody({ schema: { type: 'string', format: 'binary' } })
  @ApiHeader({ name: 'X-Crop-Azimuth-Bin', required: true, description: `Integer 0-${GEN_BINS - 1}: the quadrant of the view.` })
  @ApiOkResponse({ type: ObjectCropStoredResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: NOT_FOUND })
  putGen(
    @CurrentUser() user: AuthUser,
    @Param('roomId', ParseUUIDPipe) roomId: string,
    @Param('objectRef', ParseUUIDPipe) objectRef: string,
    @Param('index', ParseIntPipe) index: number,
    @Headers('x-crop-azimuth-bin') azimuthBin: string | undefined,
    @Req() req: Request,
  ) {
    if (index < 0 || index >= GEN_MAX_PER_OBJECT) {
      throw new BadRequestException({ code: 'INVALID_CROP', message: `index must be 0-${GEN_MAX_PER_OBJECT - 1}` });
    }
    const body: unknown = req.body;
    if (!Buffer.isBuffer(body) || body.length < 1 || body.length > GEN_MAX_BYTES) {
      throw new BadRequestException({ code: 'INVALID_CROP', message: 'send the photo as a non-empty image/jpeg body of at most 1 MB' });
    }
    const bin = azimuthBin !== undefined && /^\d$/.test(azimuthBin) ? Number(azimuthBin) : NaN;
    return this.crops.putCrop(user.id, roomId, objectRef.toLowerCase(), index, bin, body, 'GEN');
  }

  @Throttle({ default: { limit: 600, ttl: 3_600_000 } })
  @ThrottlePerUser(120, 3_600_000)
  @Header('Cache-Control', 'no-store')
  @Get()
  @ApiOperation({ summary: 'The stored crops of one room (owner only; metadata, never the images)' })
  @ApiOkResponse({ type: ObjectCropListResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: NOT_FOUND })
  list(@CurrentUser() user: AuthUser, @Param('roomId', ParseUUIDPipe) roomId: string) {
    return this.crops.list(user.id, roomId);
  }

  @Throttle({ default: { limit: 600, ttl: 3_600_000 } })
  @ThrottlePerUser(60, 3_600_000)
  @Header('Cache-Control', 'no-store')
  @Delete()
  @ApiOperation({ summary: 'Delete every crop of one room (objects and rows)' })
  @ApiOkResponse({ type: ObjectCropDeleteResponse })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: NOT_FOUND })
  deleteAll(@CurrentUser() user: AuthUser, @Param('roomId', ParseUUIDPipe) roomId: string) {
    return this.crops.deleteAll(user.id, roomId);
  }
}
