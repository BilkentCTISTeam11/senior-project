import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiDefaultResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags, ApiUnprocessableEntityResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type Response } from 'express';
import { type AuthUser } from '../../auth/auth.types';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ApiErrorDto } from '../../common/dto/api-error.response';
import { Role } from '../../generated/prisma/client';
import { NotOnPhone } from '../admin-access';
import { ThrottlePerUser } from '../../rate-limit/per-user-throttle';
import { ApproveDto, CropUrlDto, CropUrlResponse, ExportQuery, LabelsSavedResponse, MatchThresholdProposeDto, PutLabelsDto, TasksQuery, VersionQuery } from './room-match-calibration.dto';
import { RoomMatchCalibrationGuard } from './room-match-calibration.guard';
import { RoomMatchCalibrationService } from './room-match-calibration.service';

const NO_STORE = 'no-store';

/**
 * M9-4 P1d: the owner's calibration page (docs/tasks/mobile/M9-4-P1d-calibration-spec.md). `@Roles(Role.ADMIN)` without an area is SUPER_ADMIN only;
 * the guard narrows it to the owner's admin account(s) and to the owner's own source accounts' rooms. Everything is `no-store`.
 */
@ApiTags('admin')
@ApiDefaultResponse({ type: ApiErrorDto })
@ApiBearerAuth()
@Roles(Role.ADMIN)
@UseGuards(RoomMatchCalibrationGuard)
@Controller('admin/match-calibration')
export class RoomMatchCalibrationController {
  constructor(private readonly service: RoomMatchCalibrationService) {}

  @Header('Cache-Control', NO_STORE)
  @Get('status')
  @ApiOperation({ summary: 'Calibration overview: version, source accounts, the proposed and the approved table (owner only)' })
  @ApiNotFoundResponse({ type: ApiErrorDto, description: 'CALIBRATION_DISABLED: flag off, allowlist empty, or not the owner\'s admin account.' })
  status() {
    return this.service.status();
  }

  @Throttle({ default: { limit: 2400, ttl: 3_600_000 } })
  @ThrottlePerUser(600, 3_600_000)
  @Header('Cache-Control', NO_STORE)
  @Get('tasks')
  @ApiOperation({ summary: 'Labelling tasks (one per scanned group): candidates, scores and the labels already given' })
  tasks(@Query() q: TasksQuery) {
    return this.service.tasks(q);
  }

  @Throttle({ default: { limit: 6000, ttl: 3_600_000 } })
  @ThrottlePerUser(3000, 3_600_000)
  @Header('Cache-Control', NO_STORE)
  @Put('labels')
  @ApiOperation({ summary: 'Label up to three candidates of one object (idempotent; CLEAR removes a label). Snapshot columns come from the stored proposal.' })
  @ApiOkResponse({ type: LabelsSavedResponse })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'TASK_STALE' })
  putLabels(@CurrentUser() user: AuthUser, @Body() dto: PutLabelsDto) {
    return this.service.putLabels(user.id, dto);
  }

  @Throttle({ default: { limit: 3000, ttl: 3_600_000 } })
  @ThrottlePerUser(1500, 3_600_000)
  @Header('Cache-Control', NO_STORE)
  @Post('crop-url')
  @HttpCode(200)
  @ApiOperation({ summary: 'A 60 s presigned URL of one MATCH crop of the owner\'s own object (never GEN, never another account)' })
  @ApiOkResponse({ type: CropUrlResponse })
  cropUrl(@CurrentUser() user: AuthUser, @Body() dto: CropUrlDto) {
    return this.service.cropUrl(user.id, dto);
  }

  @Header('Cache-Control', NO_STORE)
  @Get('thresholds')
  @ApiOperation({ summary: 'Per-family T_auto derivation from the labels of one matcher version (read-only report)' })
  thresholds(@Query() q: VersionQuery) {
    return this.service.thresholds(q.matcherVersion);
  }

  @Header('Cache-Control', NO_STORE)
  @Get('thresholds/configs')
  @ApiOperation({ summary: 'The last threshold tables and their status' })
  configs() {
    return this.service.configs();
  }

  @Throttle({ default: { limit: 120, ttl: 3_600_000 } })
  @ThrottlePerUser(20, 3_600_000)
  @Header('Cache-Control', NO_STORE)
  @Get('export')
  @NotOnPhone()
  @ApiOperation({ summary: 'Labels as CSV or JSON: derived ids, scores and enums only (no image, name or URL); audit-logged' })
  async export(@CurrentUser() user: AuthUser, @Query() q: ExportQuery, @Res() res: Response) {
    const out = await this.service.export(user.id, q.format ?? 'csv', q.matcherVersion);
    res.setHeader('Content-Type', out.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
    res.setHeader('Cache-Control', NO_STORE);
    res.send(out.body);
  }

  @Throttle({ default: { limit: 120, ttl: 3_600_000 } })
  @ThrottlePerUser(20, 3_600_000)
  @Header('Cache-Control', NO_STORE)
  @Post('thresholds/propose')
  @HttpCode(200)
  @ApiOperation({ summary: 'Derive the per-family table from the labels and store it as PROPOSED (the client sends no numbers)' })
  @ApiUnprocessableEntityResponse({ type: ApiErrorDto, description: 'NOTHING_TO_PROPOSE, MIXED_SCORING' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'VERSION_MISMATCH, CONFIG_CONFLICT' })
  propose(@CurrentUser() user: AuthUser, @Body() dto: MatchThresholdProposeDto) {
    return this.service.propose(user.id, dto.matcherVersion);
  }

  @Throttle({ default: { limit: 60, ttl: 3_600_000 } })
  @ThrottlePerUser(10, 3_600_000)
  @Header('Cache-Control', NO_STORE)
  @Post('thresholds/configs/:id/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Owner\'s explicit approval of a PROPOSED table. With autoApply the matcher reads it (AUTO tiers for the owner\'s source accounts only); without, it is a record' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'CONFIG_NOT_PROPOSED, CONFIG_STALE, VERSION_MISMATCH, CONFIG_CONFLICT' })
  approve(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ApproveDto) {
    return this.service.approve(user.id, id, dto.digest, dto.confirm, dto.autoApply === true);
  }

  @Throttle({ default: { limit: 60, ttl: 3_600_000 } })
  @ThrottlePerUser(10, 3_600_000)
  @Header('Cache-Control', NO_STORE)
  @Post('thresholds/configs/:id/revoke')
  @HttpCode(200)
  @ApiOperation({ summary: 'Revoke the approved table: no later matcher run reads it (existing runs keep their AUTO entries until they are re-run)' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'CONFIG_NOT_APPROVED' })
  revoke(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.revoke(user.id, id);
  }

  @Throttle({ default: { limit: 120, ttl: 3_600_000 } })
  @ThrottlePerUser(20, 3_600_000)
  @Header('Cache-Control', NO_STORE)
  @Post('thresholds/configs/:id/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reject a PROPOSED table' })
  reject(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.reject(user.id, id);
  }

  @Header('Cache-Control', NO_STORE)
  @Get('tuning')
  @ApiOperation({ summary: 'Read-only tuning statistics: R1 margin and weights, APPROX_MIN_SIZE, ranking and score bands. Changes nothing.' })
  tuning() {
    return this.service.tuning();
  }
}
