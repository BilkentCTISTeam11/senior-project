import { BadRequestException, Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { parseCaptureManifest, SkeletonRunError, skeletonRunner, type SkeletonResult, type SkeletonRunner } from '@keyif/photo-model';
import { AppConfigService } from '../config/app-config.service';

/** One uploaded file as multer's memory storage gives it (only the parts used here). */
export interface CaptureUpload {
  originalname: string;
  buffer: Buffer;
}

export const CAPTURE_DISABLED = { code: 'NOT_FOUND', message: 'Not found.' } as const;

/** The runner of the skeleton thread (one run at a time); a token so the route spec can give its own. */
export const SKELETON_RUNNER = Symbol('SKELETON_RUNNER');
export const SKELETON_TIMEOUT_MS = 20_000;
export const defaultSkeletonRunner = (): SkeletonRunner => skeletonRunner({ timeoutMs: SKELETON_TIMEOUT_MS });

/**
 * OC-12 S7a (docs/tasks/capture/OC-12-measured-skeleton.md §13.1, S7): a guided capture's manifest v2 and its depth files →
 * the vendor's `SkeletonResult`. It stores nothing and calls no model; the only table read is the caller's OBJECT_CAPTURE
 * consent (`ProductCaptureConsentInterceptor`, the central check). Review finding 1: the core runs in a
 * `worker_threads` thread of its own (`skeletonRunner` of `@keyif/photo-model`), one run at a time, 20 s at most; the
 * event loop only waits. Test stack only (`PRODUCT_DEPTH_CAPTURE_API_ENABLED`).
 */
@Injectable()
export class ProductCaptureService {
  private readonly logger = new Logger(ProductCaptureService.name);

  constructor(
    private readonly config: AppConfigService,
    @Inject(SKELETON_RUNNER) private readonly runner: SkeletonRunner,
  ) {}

  get enabled(): boolean {
    return this.config.productDepthCaptureApiEnabled;
  }

  /** 404 while the route is off. */
  assertEnabled(): void {
    if (!this.enabled) throw new NotFoundException(CAPTURE_DISABLED);
  }

  /**
   * 400 MANIFEST_INVALID: the `manifest` field is missing or does not pass the manifest v2 reader. 400
   * CAPTURE_FILE_UNEXPECTED: a file the manifest does not name as a depth or confidence file, or one sent twice. 400
   * DEPTH_INVALID: a file whose length does not match its size; 400 DEPTH_TOO_LARGE: a depth map over 256 × 192. 503
   * SKELETON_BUSY: another run is going; 503 SKELETON_TIMEOUT: the run took over 20 s or ran out of memory.
   */
  async skeleton(manifestText: unknown, files: readonly CaptureUpload[], options: { withGlb?: boolean } = {}): Promise<SkeletonResult & { model?: { format: 'glb'; base64: string; bytes: number } }> {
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
      const { result, glb, fusionFrames, fusionFront } = await this.runner.run(manifest, bytes, { withGlb: options.withGlb === true });
      // §22.8 P2.2: the fused front's source (ai, camera or depth) rides with the frames.
      if (fusionFrames) this.logger.log({ event: 'capture_skeleton.fusion', frames: fusionFrames, ...(fusionFront ? { front: fusionFront } : {}) });
      // The preview's model (owner 2026-11-26): only when asked for and only of a done, matching fit (none otherwise).
      return glb ? { ...result, model: { format: 'glb', base64: Buffer.from(glb).toString('base64'), bytes: glb.byteLength } } : result;
    } catch (error) {
      if (!(error instanceof SkeletonRunError)) throw error;
      switch (error.code) {
        case 'DEPTH_INVALID':
          throw new BadRequestException({ code: 'DEPTH_INVALID', message: 'A depth or confidence file does not match its size.' });
        case 'DEPTH_TOO_LARGE':
          throw new BadRequestException({ code: 'DEPTH_TOO_LARGE', message: 'A depth map is larger than 256 × 192.' });
        case 'BUSY':
          throw new ServiceUnavailableException({ code: 'SKELETON_BUSY', message: 'Another measurement is running. Try again in a moment.' });
        case 'TIMEOUT':
        case 'MEMORY':
          throw new ServiceUnavailableException({ code: 'SKELETON_TIMEOUT', message: 'The measurement took too long.' });
        default:
          throw error;
      }
    }
  }
}
