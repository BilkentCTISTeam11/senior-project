import {
  BadRequestException,
  type CallHandler,
  type ExecutionContext,
  Injectable,
  mixin,
  type NestInterceptor,
  type Type,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { type Request, type Response } from 'express';
import multer from 'multer';
import { type Observable } from 'rxjs';
import { EVIDENCE_MAX_FRAMES } from '../storage/evidence-storage.service';
import { CaptureEvidenceService, EVIDENCE_UNAVAILABLE } from './capture-evidence.service';

/** Each frame at most 2 MB: clients downscale to about 1 280 px (≈ 0.3 MB) and convert HEIC to JPEG before sending. */
export const EVIDENCE_MAX_FRAME_BYTES = 2 * 1024 * 1024;
export const EVIDENCE_MULTIPART_LIMITS = {
  files: EVIDENCE_MAX_FRAMES,
  fileSize: EVIDENCE_MAX_FRAME_BYTES,
  /** assetId, with room for nothing else of note (the consent is no longer a form field since OC-08 part 4). */
  fields: 4,
  fieldSize: 256,
  fieldNameSize: 64,
  parts: EVIDENCE_MAX_FRAMES + 4,
  headerPairs: 64,
} as const;

/** What one multipart route of photos accepts. */
export interface FramesUploadOptions {
  /** The form field the photos come in. */
  field: string;
  /** At most this many photos. */
  maxFiles: number;
  /** Answer 503 before reading the body while evidence storage is off (the evidence upload; not the pre-check, which stores nothing). */
  requireEvidenceStorage: boolean;
}

const EVIDENCE_UPLOAD: FramesUploadOptions = { field: 'frames', maxFiles: EVIDENCE_MAX_FRAMES, requireEvidenceStorage: true };

/**
 * Multer error → response, with the statuses of Nest's own `FilesInterceptor` (413 for a file over its size, 400 otherwise)
 * but stable codes instead of multer's English text: 413 PAYLOAD_TOO_LARGE, 400 FRAMES_COUNT (too many photos or another file
 * field), 400 MULTIPART_LIMIT (too many parts or fields, an oversized field), 400 MULTIPART_INVALID (a malformed body).
 */
export function evidenceMulterError(error: unknown, options: Pick<FramesUploadOptions, 'field' | 'maxFiles'> = EVIDENCE_UPLOAD): Error {
  const code = (error as { code?: string } | null)?.code;
  switch (code) {
    case 'LIMIT_FILE_SIZE':
      return new PayloadTooLargeException({ code: 'PAYLOAD_TOO_LARGE', message: `Each photo must be at most ${EVIDENCE_MAX_FRAME_BYTES / 1024 / 1024} MB.` });
    case 'LIMIT_FILE_COUNT':
    case 'LIMIT_UNEXPECTED_FILE':
      return new BadRequestException({ code: 'FRAMES_COUNT', message: `Attach 1–${options.maxFiles} photos in the "${options.field}" field.` });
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
 * OC-08 part 2: the interceptor as a small factory. It parses the photos of `options.field` (memory storage, bounded: each at
 * most 2 MB, at most `maxFiles`, the same few small fields) into `req.files`, mapping limit errors as above. With
 * `requireEvidenceStorage` it answers 503 before reading the body at all while evidence writes are off.
 */
export function framesInterceptor(options: FramesUploadOptions): Type<NestInterceptor> {
  const limits = { ...EVIDENCE_MULTIPART_LIMITS, files: options.maxFiles, parts: options.maxFiles + EVIDENCE_MULTIPART_LIMITS.fields };
  const parse = multer({ storage: multer.memoryStorage(), limits }).array(options.field, options.maxFiles);

  @Injectable()
  class FramesInterceptor implements NestInterceptor {
    constructor(readonly evidence: CaptureEvidenceService) {}

    async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
      if (options.requireEvidenceStorage && !this.evidence.enabled) throw new ServiceUnavailableException(EVIDENCE_UNAVAILABLE);
      const http = context.switchToHttp();
      const req = http.getRequest<Request>();
      const res = http.getResponse<Response>();
      await new Promise<void>((resolve, reject) => {
        parse(req, res, (error: unknown) => (error ? reject(evidenceMulterError(error, options)) : resolve()));
      });
      return next.handle();
    }
  }
  return mixin(FramesInterceptor);
}

/** The evidence upload's: up to 12 photos in `frames`, refused with 503 while evidence storage is off. */
export const EvidenceFramesInterceptor = framesInterceptor(EVIDENCE_UPLOAD);
