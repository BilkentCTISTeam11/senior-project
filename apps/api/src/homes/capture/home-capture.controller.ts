import { Body, Controller, HttpStatus, Param, ParseUUIDPipe, Post, Put, Res } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiGoneResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiPayloadTooLargeResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { type AuthUser } from '../../auth/auth.types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CustomerOnly } from '../../common/decorators/roles.decorator';
import { ErrorResponse } from '../../common/error.response';
import { CaptureHomeRoomDto, CaptureLayoutDto } from './dto/home-capture.dto';
import { CaptureHomeRoomResponse, CaptureLayoutResponse } from './dto/home-capture.response';
import { HomeCaptureService } from './home-capture.service';

/** P3-2 multi-room capture (docs/tasks/mobile/P3-2-multi-room-capture.md §5). */
@ApiTags('homes')
@ApiBearerAuth()
@CustomerOnly()
@Controller('homes')
export class HomeCaptureController {
  constructor(private readonly capture: HomeCaptureService) {}

  @Post('capture/rooms')
  @ApiOperation({
    summary: 'Save one room of a multi-room capture into its home (idempotent by captureKey)',
    description:
      'Without homeId a new home is created. The level is reused within ±0.5 m of levelElevation, else created. ' +
      'A replay of a saved captureKey answers 200 with the original ids and writes nothing; a deleted room answers ' +
      '410 CAPTURE_ROOM_DELETED; another user’s key 409 CAPTURE_KEY_CONFLICT; an unknown, foreign or deleted home ' +
      '404 HOME_NOT_FOUND; 200 spaces or 20 levels 422 HOME_LIMIT. Consent, plan and quota as POST /rooms/capture. ' +
      'A replay ignores the rest of the body (it is answered before validation of plan, consent or home). ' +
      'captureKey must be a crypto-random UUID v4 generated on the device. Bodies over 100 kB answer 413.',
  })
  // A 20+ room scan uploads in bursts after a network gap, and replays count too (spec §5.5).
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @ApiCreatedResponse({ type: CaptureHomeRoomResponse, description: 'Room, space (and home, level) created' })
  @ApiOkResponse({ type: CaptureHomeRoomResponse, description: 'Replay: the original result, nothing written' })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'VALIDATION_FAILED, CAPTURE_CONSENT_REQUIRED, CAPTURE_CONSENT_OUTDATED, or a geometry code as POST /rooms/capture (POLYGON_INVALID, OPENING_WALL, …)' })
  @ApiForbiddenResponse({ type: ErrorResponse, description: 'QUOTA_EXCEEDED (room quota) or FEATURE_NOT_IN_PLAN (capture not in the plan)' })
  @ApiNotFoundResponse({ type: ErrorResponse, description: 'HOME_NOT_FOUND: homeId unknown, another user’s or soft-deleted (reset the upload)' })
  @ApiConflictResponse({ type: ErrorResponse, description: 'CAPTURE_KEY_CONFLICT: the key belongs to another user' })
  @ApiGoneResponse({ type: ErrorResponse, description: 'CAPTURE_ROOM_DELETED: the room saved under this key was deleted' })
  @ApiUnprocessableEntityResponse({ type: ErrorResponse, description: 'HOME_LIMIT (details.limit): 200 spaces or 20 levels' })
  @ApiPayloadTooLargeResponse({ type: ErrorResponse, description: 'PAYLOAD_TOO_LARGE: body over 100 kB' })
  @ApiTooManyRequestsResponse({ type: ErrorResponse, description: 'RATE_LIMITED' })
  async captureRoom(
    @CurrentUser() user: AuthUser,
    @Body() dto: CaptureHomeRoomDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CaptureHomeRoomResponse> {
    const { created, view } = await this.capture.captureRoom(user.id, dto);
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return view;
  }

  @Put(':id/capture-layout')
  @ApiOperation({
    summary: 'Declarative capture layout: levels, placements and capture-made connections of the home',
    description:
      'Spaces are named by captureKey (unknown or another home’s → 404 CAPTURE_SPACE_NOT_FOUND). Levels are reused ' +
      'within ±0.5 m (names kept). Spaces the user edited are skipped (USER_EDITED). CAPTURE connections are diffed ' +
      '(unchanged pairs keep their ids); USER connections are never touched; a link on an opening in use or unknown ' +
      'is skipped. Empty capture-made levels are removed. An identical retry writes nothing but updatedAt. ' +
      'Clients must tolerate skipped kinds and codes they do not know. Note: a deleted room’s key answers 404 here ' +
      '(CAPTURE_SPACE_NOT_FOUND) while POST answers 410 for it.',
  })
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOkResponse({ type: CaptureLayoutResponse })
  @ApiBadRequestResponse({ type: ErrorResponse, description: 'VALIDATION_FAILED (body, duplicate space key, levelElevation without a level) or CONNECTION_INVALID (details.ref)' })
  @ApiForbiddenResponse({ type: ErrorResponse, description: 'Not a customer account' })
  @ApiNotFoundResponse({
    type: ErrorResponse,
    description: 'HOME_NOT_FOUND (home unknown, another user’s or soft-deleted: reset the upload) or CAPTURE_SPACE_NOT_FOUND with details.captureKey (no live space of this home has that key)',
  })
  @ApiUnprocessableEntityResponse({ type: ErrorResponse, description: 'HOME_LIMIT (details.limit): 20 levels or 600 connections' })
  @ApiPayloadTooLargeResponse({ type: ErrorResponse, description: 'PAYLOAD_TOO_LARGE: body over 100 kB' })
  @ApiTooManyRequestsResponse({ type: ErrorResponse, description: 'RATE_LIMITED' })
  captureLayout(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CaptureLayoutDto,
  ): Promise<CaptureLayoutResponse> {
    return this.capture.captureLayout(user.id, id, dto);
  }
}
