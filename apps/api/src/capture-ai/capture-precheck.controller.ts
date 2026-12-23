import {
  BadRequestException, Body, type CallHandler, Controller, type ExecutionContext, Get, HttpCode, Injectable, type NestInterceptor, NotFoundException, Param,
  ParseUUIDPipe, Post, Req, Res, UploadedFiles, UseFilters, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CAPTURE_ADVICE_CODES, CAPTURE_PHOTO_SLOTS, CAPTURE_PRECHECK_PHOTO_SLOTS, CAPTURE_ROUTES, CAPTURE_SCAN_BLOCKERS, CAPTURE_SIZE_VERDICTS } from '@keyif/scene-schema';
import { IsIn, IsOptional } from 'class-validator';
import { type Request, type Response } from 'express';
import { type Observable } from 'rxjs';
import { AiErrorFilter } from '../ai/ai-http';
import { type AuthUser } from '../auth/auth.types';
import { framesInterceptor } from '../capture-evidence/evidence-frames.interceptor';
import { isObjectProduct } from '../catalog/object-product';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ThrottlePerUser } from '../rate-limit/per-user-throttle';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';
import { CapturePrecheckService } from './capture-precheck.service';
import { PRECHECK_SOURCES, type PrecheckSource } from './precheck-prompt';
import { PRECHECK_MAX_PHOTOS, type VendorPrecheck } from './precheck-rules';
import { ObjectCaptureScanGuard } from '../assets/object-capture-scan';

class CapturePrecheckDto {
  @ApiPropertyOptional({ enum: PRECHECK_SOURCES, default: 'PHOTOS', description: 'PHOTOS: taken before a shoot. SCAN_FRAMES: the first frames of a scan that has started.' })
  @IsOptional()
  @IsIn(PRECHECK_SOURCES)
  source?: PrecheckSource;
}

class CapturePrecheckAdvice {
  @ApiProperty({ enum: CAPTURE_ADVICE_CODES }) code!: string;
  @ApiProperty({ type: 'object', additionalProperties: false, description: 'Always empty for a pre-check' }) params!: Record<string, never>;
}

class CapturePrecheckPhotos {
  @ApiProperty({ type: 'array', items: { type: 'string', enum: [...CAPTURE_PRECHECK_PHOTO_SLOTS], nullable: true }, description: 'One entry per photo sent, in order: the view it shows, or null' })
  slots!: (string | null)[];
  @ApiProperty({
    type: 'array', items: { type: 'array', items: { type: 'string', enum: [...CAPTURE_PHOTO_SLOTS] } },
    description:
      'Of these one or two photos only: the photo route\'s required views that none of them shows; each inner list is satisfied by any one of its slots. ' +
      'It says nothing about photos taken earlier (what a whole photo set lacks is the photo-set route\'s answer).',
  })
  missingFromThese!: string[][];
}

export class CapturePrecheckResponse implements VendorPrecheck {
  @ApiProperty({ type: 'string', format: 'uuid', nullable: true, description: 'Null when the answer could not be stored' }) id!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ enum: PRECHECK_SOURCES }) source!: PrecheckSource;
  @ApiProperty({ enum: CAPTURE_ROUTES, description: 'The proposed route. A proposal: nothing is locked by it.' }) route!: VendorPrecheck['route'];
  @ApiProperty({ description: 'A scan of this product is expected to fail: warn, propose photos, and keep "scan anyway" behind a confirm. The API never refuses a scan because of it.' })
  scanWarning!: boolean;
  @ApiProperty({ type: 'array', items: { type: 'string', enum: [...CAPTURE_SCAN_BLOCKERS] } }) blockers!: VendorPrecheck['blockers'];
  @ApiProperty({ enum: CAPTURE_SIZE_VERDICTS, description: 'The declared size against the first photo, compared at this read' }) size!: VendorPrecheck['size'];
  @ApiProperty({ type: [CapturePrecheckAdvice] }) advice!: VendorPrecheck['advice'];
  @ApiProperty({ type: CapturePrecheckPhotos }) photos!: VendorPrecheck['photos'];
}

export class CapturePrecheckLatestResponse {
  @ApiProperty({ type: CapturePrecheckResponse, nullable: true, description: 'The newest pre-check of the product, or null' })
  precheck!: CapturePrecheckResponse | null;
}

/** Answers 503 CAPTURE_PRECHECK_UNAVAILABLE before the multipart body is read while the pre-check is off. */
@Injectable()
export class CapturePrecheckGateInterceptor implements NestInterceptor {
  constructor(private readonly prechecks: CapturePrecheckService) {}

  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    this.prechecks.assertAvailable();
    return next.handle();
  }
}

/** 1 or 2 photos in `photos`; evidence storage is not needed (nothing is stored). */
export const PrecheckPhotosInterceptor = framesInterceptor({ field: 'photos', maxFiles: PRECHECK_MAX_PHOTOS, requireEvidenceStorage: false });

/**
 * OC-08c: the pre-check of a product before or at the start of a shoot. Approved vendors only, as every route that starts a
 * model. `AiErrorFilter` is per controller: it writes AI failures (busy, budget, timeout, ...) with their fixed bodies.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'approved' })
@UseFilters(AiErrorFilter)
@Controller('vendor/products/:productId/capture-precheck')
export class VendorCapturePrecheckController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
    private readonly prechecks: CapturePrecheckService,
  ) {}

  @Post()
  // OC-19: a scan-only route; 403 OBJECT_CAPTURE_SCAN_OFF before the body is read while the scan is off.
  @UseGuards(ObjectCaptureScanGuard)
  @HttpCode(200)
  // 10 a minute per signed-in user (the spec's limit), and the same per address on top (the global guard runs before
  // authentication and keys on the address, so it alone would be shared by every phone behind one NAT).
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ThrottlePerUser(10, 60_000)
  @UseInterceptors(CapturePrecheckGateInterceptor, PrecheckPhotosInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['photos'],
      properties: {
        source: { type: 'string', enum: [...PRECHECK_SOURCES], default: 'PHOTOS' },
        photos: { type: 'array', minItems: 1, maxItems: PRECHECK_MAX_PHOTOS, items: { type: 'string', format: 'binary' } },
      },
    },
  })
  @ApiOperation({
    summary:
      'Check 1–2 photos of a product (baseline JPEG, each ≤ 2 MB and ≤ 25 megapixels; the first one a straight view of the front) before or at the ' +
      'start of a shoot: the proposed route, why a scan cannot work, whether the declared size fits, what to prepare, which photo views are missing. ' +
      'The photos are not kept. Needs the caller\'s current OBJECT_CAPTURE consent. It never blocks a shoot: on any error show "the check is not ' +
      'available now". 400 FRAMES_COUNT, IMAGE_FORMAT, IMAGE_INVALID, OBJECT_CAPTURE_CONSENT_REQUIRED/OUTDATED, MULTIPART_LIMIT; 413 PAYLOAD_TOO_LARGE; ' +
      '429 CAPTURE_PRECHECK_DAILY_LIMIT (30 a day per store; Retry-After says when it ends), AI_BUSY, AI_RATE_LIMITED, or 10 a minute per user; 502 AI_OUTPUT_FAILED; 503 CAPTURE_PRECHECK_UNAVAILABLE, ' +
      'AI_BUDGET_EXCEEDED, AI_UNAVAILABLE, EVIDENCE_BUSY; 504 AI_TIMEOUT',
  })
  @ApiOkResponse({ type: CapturePrecheckResponse })
  async check(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: CapturePrecheckDto,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CapturePrecheckResponse> {
    const product = await this.product(productId, vendorId, user, req);
    // A client that went away (the response closed before it was written) cuts the model call off.
    const gone = new AbortController();
    const onClose = () => { if (!res.writableFinished) gone.abort(); };
    res.once('close', onClose);
    try {
      return await this.prechecks.run({
        vendorId, userId: user.id, product, source: dto.source ?? 'PHOTOS', photos: (files ?? []).map((file) => file.buffer), signal: gone.signal,
      });
    } finally {
      res.off('close', onClose);
    }
  }

  @Get()
  @ApiOperation({ summary: 'The newest pre-check of the product, with the size compared against the size declared now; null when there is none. Calls no model.' })
  @ApiOkResponse({ type: CapturePrecheckLatestResponse })
  async latest(
    @VendorId() vendorId: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<CapturePrecheckLatestResponse> {
    return { precheck: await this.prechecks.latest(await this.product(productId, vendorId, user, req)) };
  }

  /** The guards of the asset and evidence uploads: owned, not deleted, OBJECT (a SURFACE answers 400 as there). */
  private async product(productId: string, vendorId: string, user: AuthUser, req: Request) {
    const row = await this.prisma.product.findFirst({ where: { id: productId, deletedAt: null } });
    const product = await this.tenant.assertOwned(row, vendorId, { user, resourceType: 'Product', method: req.method, path: req.originalUrl });
    if (product.kind === 'SURFACE') throw new BadRequestException({ code: 'SURFACE_SPEC_INVALID', field: 'kind', message: 'Surface materials do not have 3D models.' });
    if (!isObjectProduct(product)) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    return { id: product.id, width: product.width, depth: product.depth, height: product.height };
  }
}
