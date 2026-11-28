import {
  BadRequestException,
  Body,
  type CallHandler,
  Controller,
  type ExecutionContext,
  HttpCode,
  Injectable,
  type NestInterceptor,
  Post,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CAPTURE_AI_LIMITS, CAPTURE_FACES, CAPTURE_SIDES, CAPTURE_TEMPLATES, FIT_PART_ROLES } from '@keyif/photo-model';
import { type Request, type Response } from 'express';
import multer from 'multer';
import { type Observable } from 'rxjs';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../generated/prisma/client';
import { ThrottlePerUser } from '../rate-limit/per-user-throttle';
import { VendorScoped } from '../tenancy/tenant.guard';
import { CAPTURE_AI_MAX_REQUEST_BYTES, ProductCaptureAiService } from './product-capture-ai.service';
import { CAPTURE_MAX_FILE_BYTES, captureMulterError, ProductCaptureConsentInterceptor } from './product-capture.controller';
import type { CaptureUpload } from './product-capture.service';

/** A capture is at most 24 guide calls and one recognise (§20.2); 30 a minute per account leaves room for a retake. */
export const CAPTURE_AI_PER_MINUTE = 30;

export const CAPTURE_AI_MULTIPART_LIMITS = {
  files: 2,
  fileSize: CAPTURE_MAX_FILE_BYTES,
  fields: 1,
  fieldSize: CAPTURE_AI_MAX_REQUEST_BYTES,
  fieldNameSize: 64,
  /** The field and two stills, plus one: busboy refuses at the limit, and a third still must be AI_IMAGE_COUNT. */
  parts: 4,
  headerPairs: 64,
} as const;

/** 404 while PRODUCT_CAPTURE_AI_TEST_ENABLED is off; 403 AI_NOT_OPEN off the test list. After the guards, before the body. */
@Injectable()
export class ProductCaptureAiGateInterceptor implements NestInterceptor {
  constructor(private readonly ai: ProductCaptureAiService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const user = context.switchToHttp().getRequest<{ user?: { id?: unknown } }>().user;
    this.ai.assertOpen(typeof user?.id === 'string' ? user.id : '');
    return next.handle();
  }
}

const parseStills = multer({ storage: multer.memoryStorage(), limits: CAPTURE_AI_MULTIPART_LIMITS }).array('images', 2);

/** The bounded multipart body: the `request` text field and one or two stills in `images`, in memory. */
@Injectable()
export class ProductCaptureAiFilesInterceptor implements NestInterceptor {
  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    await new Promise<void>((resolve, reject) => {
      parseStills(req, res, (error: unknown) => {
        if (!error) return resolve();
        const code = (error as { code?: string } | null)?.code;
        reject(code === 'LIMIT_UNEXPECTED_FILE' || code === 'LIMIT_FILE_COUNT'
          ? new BadRequestException({ code: 'AI_IMAGE_COUNT', message: 'Send one or two JPEG stills in the "images" field.' })
          : captureMulterError(error));
      });
    });
    return next.handle();
  }
}

const role = { type: 'string', enum: [...FIT_PART_ROLES] };
const side = { type: 'string', enum: [...CAPTURE_SIDES] };
/**
 * §21.2 / §22.5: the still's face, named as by a person standing in front of the product and facing it (that person's left
 * is `left`), and the camera's angle from the front (0 front, +90 the `right` face, −90 the `left` face, 180 the back). Both
 * are worked out on the server from the model's view and front edge (`captureAiFaceOf`); the model never names a side.
 */
const faceProperties = {
  face: { type: 'string', enum: [...CAPTURE_FACES] },
  faceYawDeg: { type: 'number', minimum: -180, maximum: 180 },
  faceConfidence: { type: 'number', minimum: 0, maximum: 1 },
};

/**
 * OC-12 §20.3, TEST STACK ONLY: the capture flow v2's AI calls. Its own controller (and module) so the skeleton module stays
 * free of any AI service; the same switch middleware, guards and consent check as the skeleton route.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'approved' })
@Controller('vendor/product-captures')
export class VendorProductCaptureAiController {
  constructor(private readonly service: ProductCaptureAiService) {}

  @Post('ai')
  @HttpCode(200)
  @Throttle({ default: { limit: 2 * CAPTURE_AI_PER_MINUTE, ttl: 60_000 } })
  @ThrottlePerUser(CAPTURE_AI_PER_MINUTE, 60_000)
  @UseInterceptors(ProductCaptureAiGateInterceptor, ProductCaptureConsentInterceptor, ProductCaptureAiFilesInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['request', 'images'],
      properties: {
        request: {
          type: 'string',
          description:
            'JSON text (at most 8 KB), read strictly (unknown keys refused): { kind: "recognise" | "guide", locale?: "tr" | "en", ' +
            `hints?: { [key: a–z/_ ≤ ${CAPTURE_AI_LIMITS.hintKey}]: string ≤ ${CAPTURE_AI_LIMITS.hintValue} } (≤ ${CAPTURE_AI_LIMITS.hints}), ` +
            `confirmedSize?: { width, depth, height } in metres (${CAPTURE_AI_LIMITS.sizeMin}–${CAPTURE_AI_LIMITS.sizeMax}), ` +
            `guide only: product?: string ≤ ${CAPTURE_AI_LIMITS.product}, parts: role[] (required), coverage: { sidesSeen: side[], partsSeen: role[] } (required) }. ` +
            `Roles: ${FIT_PART_ROLES.join(', ')}. Sides: ${CAPTURE_SIDES.join(', ')}. (packages/photo-model/src/fit/capture-ai.ts)`,
        },
        images: {
          type: 'array', minItems: 1, maxItems: 2, items: { type: 'string', format: 'binary' },
          description: 'JPEG stills cropped to the product mask, long side ≤ 1024 px (768 expected), each ≤ 1 MB: 1–2 for recognise, exactly 1 for guide',
        },
      },
    },
  })
  @ApiOperation({
    summary:
      'OC-12 §20.3, TEST STACK ONLY: the capture flow\'s AI calls on claude-haiku-5-5 (no extended thinking, 300 tokens out, 8 s): recognise ' +
      '(the product, its parts, the template and one face per still) and guide (blurred?, the parts the still shows, the next side or part, ' +
      'the still\'s face, §21.2). Stores nothing; ' +
      'sends no user id, depth or world map. 404 NOT_FOUND while PRODUCT_DEPTH_CAPTURE_API_ENABLED (before authentication) or ' +
      'PRODUCT_CAPTURE_AI_TEST_ENABLED (after it) is off, never on in production; 403 AI_NOT_OPEN off PRODUCT_CAPTURE_SUBMIT_TEST_USER_IDS; ' +
      '400 OBJECT_CAPTURE_CONSENT_REQUIRED / OUTDATED (before the body is read); 400 AI_REQUEST_INVALID, AI_IMAGE_COUNT, AI_IMAGE_INVALID ' +
      '(not a JPEG), AI_IMAGE_TOO_LARGE (long side over 1024 px), MULTIPART_LIMIT, MULTIPART_INVALID; 413 PAYLOAD_TOO_LARGE (a still over 1 MB); ' +
      '502 AI_INVALID_ANSWER; 503 AI_BUDGET (the OC-12 ledger refuses: D4b 4 USD or 12 USD total), AI_UNAVAILABLE; 504 AI_TIMEOUT; ' +
      `429 above ${CAPTURE_AI_PER_MINUTE} a minute per account. Every call reserves its bound in the ledger before it and settles after.`,
  })
  @ApiOkResponse({
    description: 'The parsed answer, its cost and the model call\'s time',
    schema: {
      type: 'object',
      required: ['kind', 'answer', 'usd', 'ms'],
      properties: {
        kind: { type: 'string', enum: ['recognise', 'guide'] },
        answer: {
          oneOf: [
            {
              type: 'object', title: 'CaptureRecognition', required: ['product', 'parts', 'template', 'confidence', 'reason', 'faces'],
              properties: {
                product: { type: 'string', maxLength: CAPTURE_AI_LIMITS.product }, parts: { type: 'array', items: role },
                template: { type: 'string', enum: [...CAPTURE_TEMPLATES, 'none'] }, confidence: { type: 'number', minimum: 0, maximum: 1 },
                reason: { type: 'string', maxLength: CAPTURE_AI_LIMITS.reason },
                faces: {
                  type: 'array', minItems: 1, maxItems: 2, description: '§21.2: one per still sent, in their order',
                  items: { type: 'object', title: 'CaptureAiFace', required: ['face', 'faceYawDeg', 'faceConfidence'], properties: faceProperties },
                },
              },
            },
            {
              type: 'object', title: 'CaptureGuidance', required: ['blurred', 'partsSeen', 'next', 'face', 'faceYawDeg', 'faceConfidence'],
              properties: {
                ...faceProperties,
                blurred: { type: 'boolean' }, partsSeen: { type: 'array', items: role },
                next: {
                  nullable: true,
                  oneOf: [
                    { type: 'object', required: ['side', 'reason'], properties: { side, reason: { type: 'string', maxLength: CAPTURE_AI_LIMITS.nextReason } } },
                    { type: 'object', required: ['part', 'reason'], properties: { part: role, reason: { type: 'string', maxLength: CAPTURE_AI_LIMITS.nextReason } } },
                  ],
                },
              },
            },
          ],
        },
        usd: { type: 'number', description: 'The call\'s cost from its usage at the repo price table' },
        ms: { type: 'integer', description: 'The model call\'s wall time' },
      },
    },
  })
  ai(@Body() body: Record<string, unknown> | undefined, @UploadedFiles() files: CaptureUpload[] | undefined) {
    return this.service.run(body?.request, files ?? []);
  }
}
