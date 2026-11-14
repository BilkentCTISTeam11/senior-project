import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { DecoderBusyError, FrameRejectedError } from './evidence-frames';

/**
 * What `processFrame` throws, as the response of a request that sent photo number `index` (from 0): 400 IMAGE_FORMAT or
 * IMAGE_INVALID with `details: { frame, reason }`, 503 EVIDENCE_BUSY while the decoder stays busy. Anything else is returned
 * unchanged. One mapping for every route that takes photos (the evidence upload, the OC-08c pre-check).
 */
export function frameHttpError(error: unknown, index: number): unknown {
  if (error instanceof FrameRejectedError) {
    const { code, reason } = error.rejection;
    return new BadRequestException({
      code,
      message: code === 'IMAGE_FORMAT'
        ? 'Photos must be JPEG (convert HEIC to JPEG on the phone).'
        : reason === 'PROGRESSIVE' ? 'Photos must be baseline (not progressive) JPEG.'
          : reason === 'PIXEL_LIMIT' ? 'A photo has too many pixels; downscale it on the phone.'
            : reason === 'TOO_LARGE' ? 'A photo is too detailed to keep at its size; send it smaller.' : 'A photo could not be read.',
      details: { frame: index, reason },
    });
  }
  if (error instanceof DecoderBusyError) {
    return new ServiceUnavailableException({ code: 'EVIDENCE_BUSY', message: 'Too many photos are being processed right now; try again in a moment.' });
  }
  return error;
}
