import {
  BadRequestException,
  Body,
  ConflictException,
  type CallHandler,
  Controller,
  type ExecutionContext,
  HttpCode,
  Injectable,
  type NestInterceptor,
  type NestMiddleware,
  PayloadTooLargeException,
  Post,
  Query,
  Req,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CAPTURE_MAX_FRAMES } from '@keyif/photo-model';
import { type Request, type Response } from 'express';
import multer from 'multer';
import { type Observable } from 'rxjs';
import { CaptureEvidenceService } from '../capture-evidence/capture-evidence.service';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../generated/prisma/client';
import { ThrottlePerUser } from '../rate-limit/per-user-throttle';
import { VendorScoped } from '../tenancy/tenant.guard';
import { CaptureSubmissionService } from './capture-submission.service';
import { CAPTURE_DISABLED, type CaptureUpload, ProductCaptureService } from './product-capture.service';

/** A depth map of 256 × 192 Float32 is 192 KiB; 1 MiB leaves room for a larger sensor. */
export const CAPTURE_MAX_FILE_BYTES = 1024 * 1024;
/** A depth and a confidence file per frame. */
export const CAPTURE_MAX_FILES = 2 * CAPTURE_MAX_FRAMES;
/** The manifest of 40 frames is about 50 kB. */
export const CAPTURE_MAX_MANIFEST_BYTES = 256 * 1024;
export const SKELETON_PER_MINUTE = 10;

export const CAPTURE_MULTIPART_LIMITS = {
  files: CAPTURE_MAX_FILES,
  fileSize: CAPTURE_MAX_FILE_BYTES,
  fields: 1,
  fieldSize: CAPTURE_MAX_MANIFEST_BYTES,
  fieldNameSize: 64,
  parts: CAPTURE_MAX_FILES + 1,
  headerPairs: 64,
} as const;

/** Multer error → a stable code: 413 PAYLOAD_TOO_LARGE, 400 CAPTURE_FILE_UNEXPECTED, 400 MULTIPART_LIMIT, 400 MULTIPART_INVALID. */
export function captureMulterError(error: unknown): Error {
  switch ((error as { code?: string } | null)?.code) {
    case 'LIMIT_FILE_SIZE':
      return new PayloadTooLargeException({ code: 'PAYLOAD_TOO_LARGE', message: `Each file must be at most ${CAPTURE_MAX_FILE_BYTES / 1024 / 1024} MB.` });
    case 'LIMIT_UNEXPECTED_FILE':
      return new BadRequestException({ code: 'CAPTURE_FILE_UNEXPECTED', message: 'Send the depth and confidence files in the "files" field.' });
    case 'LIMIT_FILE_COUNT':
    case 'LIMIT_PART_COUNT':
    case 'LIMIT_FIELD_COUNT':
    case 'LIMIT_FIELD_KEY':
    case 'LIMIT_FIELD_VALUE':
    case 'MISSING_FIELD_NAME':
      return new BadRequestException({ code: 'MULTIPART_LIMIT', message: 'The upload has too many or too large parts.' });
    default:
      return new BadRequestException({ code: 'MULTIPART_INVALID', message: 'The upload is not a valid multipart form.' });
  }
}

/**
 * Review finding 3: 404 NOT_FOUND while `PRODUCT_DEPTH_CAPTURE_API_ENABLED` is false, for every caller. A middleware, so it
 * runs before every guard (token, role, the tenant guard's database read, both throttles) and before the body is read:
 * with the switch off nobody can tell the route from one that does not exist, and a call costs nothing.
 */
@Injectable()
export class ProductCaptureOffMiddleware implements NestMiddleware {
  constructor(private readonly captures: ProductCaptureService) {}

  use(_req: Request, res: Response, next: () => void): void {
    if (this.captures.enabled) return next();
    res.status(404).json({ statusCode: 404, ...CAPTURE_DISABLED });
  }
}

/** "Onaya gönder" (test only): 404 while its switch is off, 403 SUBMIT_NOT_OPEN off the test list; before the body. */
@Injectable()
export class SubmitGateInterceptor implements NestInterceptor {
  constructor(private readonly submissions: CaptureSubmissionService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const user = context.switchToHttp().getRequest<{ user?: { id?: unknown } }>().user;
    this.submissions.assertOpen(typeof user?.id === 'string' ? user.id : '');
    return next.handle();
  }
}

/**
 * OC-12 S7 (the item left open in §13.1): the caller's OBJECT_CAPTURE consent, checked by the one central check
 * (`CaptureEvidenceService.assertObjectCaptureConsent`, purpose SCAN_FRAMES: the standing the phone's guided screen asks
 * for). After the guards (it needs `req.user`) and before the body is read: 400 OBJECT_CAPTURE_CONSENT_REQUIRED / OUTDATED.
 */
@Injectable()
export class ProductCaptureConsentInterceptor implements NestInterceptor {
  constructor(private readonly evidence: CaptureEvidenceService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const user = context.switchToHttp().getRequest<{ user?: { id?: unknown } }>().user;
    await this.evidence.assertObjectCaptureConsent(typeof user?.id === 'string' ? user.id : '', 'SCAN_FRAMES');
    return next.handle();
  }
}

const parseCapture = multer({ storage: multer.memoryStorage(), limits: CAPTURE_MULTIPART_LIMITS }).array('files', CAPTURE_MAX_FILES);

/** The bounded multipart body: the `manifest` text field and up to 80 files in `files`, in memory. */
@Injectable()
export class ProductCaptureFilesInterceptor implements NestInterceptor {
  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    await new Promise<void>((resolve, reject) => {
      parseCapture(req, res, (error: unknown) => (error ? reject(captureMulterError(error)) : resolve()));
    });
    return next.handle();
  }
}

/**
 * OC-12 S7a: the test-stack measured-skeleton route. An approved vendor's member sends a guided capture's manifest v2 and its
 * depth files; the answer is the result card's contract. Nothing is stored and no model is called.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'approved' })
@Controller('vendor/product-captures')
export class VendorProductCaptureController {
  constructor(private readonly captures: ProductCaptureService, private readonly submissions: CaptureSubmissionService) {}

  /**
   * "Onaya gönder", TEST ONLY (owner 2026-11-26; the CLO's NO-GO for real vendors stands). The same body as `skeleton`;
   * a done, matching result is stored for review for 30 days (deleted when the consent is withdrawn).
   */
  @Post('submit')
  @HttpCode(201)
  @Throttle({ default: { limit: 2 * SKELETON_PER_MINUTE, ttl: 60_000 } })
  @ThrottlePerUser(SKELETON_PER_MINUTE, 60_000)
  @UseInterceptors(SubmitGateInterceptor, ProductCaptureConsentInterceptor, ProductCaptureFilesInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'OC-12, TEST STACK ONLY: store a guided capture for review ("Onaya gönder"). 404 while PRODUCT_DEPTH_CAPTURE_API_ENABLED or ' +
      'PRODUCT_CAPTURE_SUBMIT_TEST_ENABLED is off (never on in production); 403 SUBMIT_NOT_OPEN off the test list; the skeleton ' +
      'route\'s 400s; 409 SUBMIT_NOT_READY unless the result is done and its template matches. Kept 30 days; deleted on consent withdrawal.',
  })
  async submit(@Body() body: Record<string, unknown> | undefined, @UploadedFiles() files: CaptureUpload[] | undefined, @Req() req: Request) {
    const user = (req as Request & { user?: { id: string } }).user!;
    const vendorId = (req as Request & { vendorId?: string }).vendorId ?? null;
    const result = await this.captures.skeleton(body?.manifest, files ?? []);
    if (result.stage !== 'done' || !result.templateMatch) throw new ConflictException({ code: 'SUBMIT_NOT_READY', message: 'Only a finished measurement whose template matches can be submitted.' });
    const { model: _model, ...plain } = result;
    void _model;
    const stored = await this.submissions.store({ userId: user.id, vendorId, manifestText: body!.manifest as string, files: files ?? [], result: plain });
    return { ...stored, result: plain };
  }

  @Post('skeleton')
  @HttpCode(200)
  @Throttle({ default: { limit: 2 * SKELETON_PER_MINUTE, ttl: 60_000 } })
  @ThrottlePerUser(SKELETON_PER_MINUTE, 60_000)
  @UseInterceptors(ProductCaptureConsentInterceptor, ProductCaptureFilesInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['manifest'],
      properties: {
        manifest: { type: 'string', description: 'The capture manifest v2 as JSON text (OC-12 §12.3)' },
        files: { type: 'array', maxItems: CAPTURE_MAX_FILES, items: { type: 'string', format: 'binary' }, description: 'The NNN.depth and NNN.conf files the manifest names, each once, file name as named' },
      },
    },
  })
  @ApiOperation({
    summary:
      'OC-12 S7a, test stack only: a guided capture\'s depth → the measured-skeleton result (stage, fitted and declared sizes in metres, unseen sides, ' +
      'declared-size disagreement, template match). Run in a thread of its own, one at a time, 20 s at most; stores nothing; calls no model. ' +
      '404 NOT_FOUND for every caller while PRODUCT_DEPTH_CAPTURE_API_ENABLED is false (before authentication); ' +
      'needs the caller\'s OBJECT_CAPTURE consent (400 OBJECT_CAPTURE_CONSENT_REQUIRED / OUTDATED, before the body is read); ' +
      '400 MANIFEST_INVALID, CAPTURE_FILE_UNEXPECTED, DEPTH_INVALID, DEPTH_TOO_LARGE (a depth map over 256 × 192), MULTIPART_LIMIT, MULTIPART_INVALID; ' +
      '413 PAYLOAD_TOO_LARGE (a file over 1 MB); 503 SKELETON_BUSY (another run is going), SKELETON_TIMEOUT; ' +
      `429 above ${SKELETON_PER_MINUTE} a minute per account. With ?model=glb a done, matching fit also carries its model for the preview ` +
      '(`model: { format: "glb", base64, bytes }`); otherwise there is no `model` key.',
  })
  @ApiOkResponse({ description: 'The SkeletonResult (packages/photo-model/src/fit/skeleton.ts)' })
  skeleton(@Body() body: Record<string, unknown> | undefined, @UploadedFiles() files: CaptureUpload[] | undefined, @Query('model') model?: string) {
    return this.captures.skeleton(body?.manifest, files ?? [], { withGlb: model === 'glb' });
  }
}
