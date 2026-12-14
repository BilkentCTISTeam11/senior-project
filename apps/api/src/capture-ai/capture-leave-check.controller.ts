import {
  BadRequestException, Body, type CallHandler, Controller, type ExecutionContext, HttpCode, Injectable, type NestInterceptor, NotFoundException, Param,
  ParseUUIDPipe, Post, Req, Res, UseFilters, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CAPTURE_ADVICE_CODES, CAPTURE_ADVICE_PARTS } from '@keyif/scene-schema';
import { IsUUID } from 'class-validator';
import { type Request, type Response } from 'express';
import { type Observable } from 'rxjs';
import { AiErrorFilter } from '../ai/ai-http';
import { type AuthUser } from '../auth/auth.types';
import { isObjectProduct } from '../catalog/object-product';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ThrottlePerUser } from '../rate-limit/per-user-throttle';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';
import { CaptureLeaveCheckService } from './capture-leave-check.service';
import type { LeaveCheckAdvice, VendorLeaveCheck } from './leave-check-rules';
import { ObjectCaptureScanGuard } from '../assets/object-capture-scan';

/** Per minute, per signed-in user and per address. */
export const LEAVE_CHECK_PER_MINUTE = 5;

class CaptureLeaveCheckDto {
  @ApiProperty({ format: 'uuid', description: 'The root scan whose stored reference photos (the evidence upload\'s) are checked' })
  @IsUUID()
  assetId!: string;
}

class CaptureLeaveCheckAdviceParams {
  @ApiPropertyOptional({ enum: CAPTURE_ADVICE_PARTS }) part?: LeaveCheckAdvice['params']['part'];
}

class CaptureLeaveCheckAdvice {
  @ApiProperty({ enum: CAPTURE_ADVICE_CODES, description: 'A client leaves out any code it has no sentence for (a newer server).' })
  code!: LeaveCheckAdvice['code'];
  @ApiProperty({ type: CaptureLeaveCheckAdviceParams }) params!: LeaveCheckAdvice['params'];
}

export class CaptureLeaveCheckResponse implements VendorLeaveCheck {
  @ApiProperty({ format: 'uuid', description: 'The photo set that was checked' }) evidenceId!: string;
  @ApiProperty({ format: 'date-time' }) checkedAt!: string;
  @ApiProperty({ description: 'How many photos were checked' }) frames!: number;
  @ApiProperty({ description: 'False when the photos could not be read: there is no advice, and a client shows nothing' }) readable!: boolean;
  @ApiProperty({ type: [CaptureLeaveCheckAdvice] }) advice!: LeaveCheckAdvice[];
}

/** Answers 503 CAPTURE_LEAVE_CHECK_UNAVAILABLE before the body is read while the leave check is off. */
@Injectable()
export class CaptureLeaveCheckGateInterceptor implements NestInterceptor {
  constructor(private readonly leaveChecks: CaptureLeaveCheckService) {}

  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    this.leaveChecks.assertAvailable();
    return next.handle();
  }
}

/**
 * OC-08d: the leave check of a scan's stored photos, after the evidence upload answered 201 and while the vendor is still next to
 * the product. Approved vendors only, as the evidence upload. `AiErrorFilter` is per controller.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'approved' })
@UseFilters(AiErrorFilter)
@Controller('vendor/products/:productId/capture-leave-check')
export class VendorCaptureLeaveCheckController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly leaveChecks: CaptureLeaveCheckService,
  ) {}

  @Post()
  // OC-19: a scan-only route; 403 OBJECT_CAPTURE_SCAN_OFF before the body is read while the scan is off.
  @UseGuards(ObjectCaptureScanGuard)
  @HttpCode(200)
  // Per signed-in user, and the same per address on top (the global guard keys on the address only).
  @Throttle({ default: { limit: LEAVE_CHECK_PER_MINUTE, ttl: 60_000 } })
  @ThrottlePerUser(LEAVE_CHECK_PER_MINUTE, 60_000)
  @UseInterceptors(CaptureLeaveCheckGateInterceptor)
  @ApiOperation({
    summary:
      'Check the reference photos already uploaded for a scan (the evidence upload) for missing sides, blur and parts that need a close-up, ' +
      'before the vendor leaves the product. Nothing is uploaded again and nothing is kept. Only the person who uploaded the photos, with a current ' +
      'OBJECT_CAPTURE consent at text version 2 or later. It never blocks or changes a scan: on any error show nothing and go on. ' +
      '400 OBJECT_CAPTURE_CONSENT_REQUIRED/OUTDATED (OUTDATED also below version 2), SURFACE_SPEC_INVALID; 403 LEAVE_CHECK_NOT_UPLOADER; 404 NOT_FOUND; 409 LEAVE_CHECK_NO_FRAMES; ' +
      '429 CAPTURE_LEAVE_CHECK_ASSET_LIMIT (3 a scan), CAPTURE_LEAVE_CHECK_DAILY_LIMIT (30 a day per store with the pre-check; Retry-After says when it ends), ' +
      'AI_BUSY, AI_RATE_LIMITED, or 5 a minute per user; 502 AI_OUTPUT_FAILED; 503 CAPTURE_LEAVE_CHECK_UNAVAILABLE (also while the version 2 consent text is not released), AI_BUDGET_EXCEEDED, AI_UNAVAILABLE, ' +
      'EVIDENCE_STORAGE_UNAVAILABLE; 504 AI_TIMEOUT',
  })
  @ApiOkResponse({ type: CaptureLeaveCheckResponse })
  async check(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: CaptureLeaveCheckDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CaptureLeaveCheckResponse> {
    const row = await this.prisma.product.findFirst({ where: { id: productId, deletedAt: null } });
    const product = await this.tenant.assertOwned(row, vendorId, { user, resourceType: 'Product', method: req.method, path: req.originalUrl });
    if (product.kind === 'SURFACE') throw new BadRequestException({ code: 'SURFACE_SPEC_INVALID', field: 'kind', message: 'Surface materials do not have 3D models.' });
    if (!isObjectProduct(product)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    // A client that went away (the response closed before it was written) cuts the model call off.
    const gone = new AbortController();
    const onClose = () => { if (!res.writableFinished) gone.abort(); };
    res.once('close', onClose);
    try {
      return await this.leaveChecks.run({ vendorId, userId: user.id, productId: product.id, assetId: dto.assetId, signal: gone.signal });
    } finally {
      res.off('close', onClose);
    }
  }
}
