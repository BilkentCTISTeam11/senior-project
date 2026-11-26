import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { CaptureDepthError, parseCaptureManifest, skeletonResultOf, type SkeletonResult } from '@keyif/photo-model';
import { AppConfigService } from '../config/app-config.service';

/** One uploaded file as multer's memory storage gives it (only the parts used here). */
export interface CaptureUpload {
  originalname: string;
  buffer: Buffer;
}

export const CAPTURE_DISABLED = { code: 'NOT_FOUND', message: 'Not found.' } as const;

/**
 * OC-12 S7a (docs/tasks/capture/OC-12-measured-skeleton.md §13.1, S7): a guided capture's manifest v2 and its depth files →
 * the vendor's `SkeletonResult`, synchronously. It stores nothing, reads no table and calls no model: the core is the pure
 * `skeletonResultOf` of `@keyif/photo-model`. Test stack only (`PRODUCT_DEPTH_CAPTURE_API_ENABLED`).
 */
@Injectable()
export class ProductCaptureService {
  constructor(private readonly config: AppConfigService) {}

  get enabled(): boolean {
    return this.config.productDepthCaptureApiEnabled;
  }

  /** 404 while the route is off (called before the body is read). */
  assertEnabled(): void {
    if (!this.enabled) throw new NotFoundException(CAPTURE_DISABLED);
  }

  /**
   * 400 MANIFEST_INVALID: the `manifest` field is missing or does not pass the manifest v2 reader. 400
   * CAPTURE_FILE_UNEXPECTED: a file the manifest does not name as a depth or confidence file, or one sent twice. 400
   * DEPTH_INVALID: a file whose length does not match its size.
   */
  skeleton(manifestText: unknown, files: readonly CaptureUpload[]): SkeletonResult {
    const manifest = typeof manifestText === 'string' ? parseCaptureManifest(manifestText) : null;
    if (!manifest) throw new BadRequestException({ code: 'MANIFEST_INVALID', message: 'The capture manifest is missing or invalid.' });
    const named = new Set(manifest.frames.flatMap((frame) => [frame.depth?.file, frame.confidence?.file].filter((file): file is string => !!file)));
    const bytes = new Map<string, Uint8Array>();
    for (const file of files) {
      if (!named.has(file.originalname) || bytes.has(file.originalname)) {
        throw new BadRequestException({ code: 'CAPTURE_FILE_UNEXPECTED', message: 'Send only the depth and confidence files the manifest names, each once.' });
      }
      bytes.set(file.originalname, new Uint8Array(file.buffer.buffer, file.buffer.byteOffset, file.buffer.byteLength));
    }
    try {
      return skeletonResultOf(manifest, (name) => bytes.get(name)).result;
    } catch (error) {
      if (error instanceof CaptureDepthError) {
        throw new BadRequestException({ code: 'DEPTH_INVALID', message: 'A depth or confidence file does not match its size.' });
      }
      throw error;
    }
  }
}
