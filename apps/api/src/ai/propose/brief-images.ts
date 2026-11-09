import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { AiInputMessage } from '../ai.types';

export const BRIEF_IMAGE_MAX_INPUT_BYTES = 4 * 1024 * 1024;
export const BRIEF_IMAGE_MAX_BASE64_LENGTH = Math.ceil(BRIEF_IMAGE_MAX_INPUT_BYTES / 3) * 4;
export const BRIEF_IMAGE_MAX_COUNT = 10;
/** Matches AiClient's existing AI-22 per-image base64 envelope. */
export const BRIEF_IMAGE_MAX_OUTPUT_BASE64_LENGTH = 220_000;
export type BriefImageInput = { mediaType: string; data: string };
export type BriefImageBlock = Extract<AiInputMessage['content'][number], { type: 'image' }>;
export interface PreparedBriefImages { images: BriefImageBlock[]; digests: string[] }

const invalidImage = () => new BadRequestException({ code: 'IMAGE_INVALID', message: 'The photos could not be decoded. Use JPEG, PNG or WebP images.' });
const tooLarge = () => new BadRequestException({ code: 'IMAGE_TOO_LARGE', message: 'Each photo must be at most 4 MB.' });

/**
 * Request-memory only: decode, strip metadata, resize and hash the final bytes. Never logs, stores or returns the input.
 * Only digests belong in the proposal hash; `images` go directly to briefMessage and nowhere persistent.
 */
export async function prepareBriefImages(
  images: readonly BriefImageInput[] | undefined, imageConsent: boolean | undefined, mode: string,
): Promise<PreparedBriefImages> {
  if (!images?.length) return { images: [], digests: [] };
  if (mode === 'PLACE_ONLY') throw new BadRequestException({ code: 'IMAGES_NOT_ALLOWED', message: 'Photos cannot be used in PLACE_ONLY mode.' });
  if (imageConsent !== true) throw new BadRequestException({ code: 'IMAGE_CONSENT_REQUIRED', message: 'Explicit consent is required to send photos to the AI provider.' });
  if (images.length > BRIEF_IMAGE_MAX_COUNT) throw new BadRequestException({ code: 'IMAGE_INVALID', message: 'Choose at most 10 photos.' });

  // Check every input's size before decoding any image; an oversized photo is never silently dropped.
  for (const image of images) {
    if (typeof image.data !== 'string') continue;
    const padding = image.data.endsWith('==') ? 2 : image.data.endsWith('=') ? 1 : 0;
    if (image.data.length > BRIEF_IMAGE_MAX_BASE64_LENGTH || image.data.length / 4 * 3 - padding > BRIEF_IMAGE_MAX_INPUT_BYTES) throw tooLarge();
  }
  const result: PreparedBriefImages = { images: [], digests: [] };
  for (const image of images) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(image.mediaType) || typeof image.data !== 'string' || image.data.length === 0) continue;
    const bytes = Buffer.from(image.data, 'base64');
    // Buffer's decoder is permissive: require a canonical base64 string, without a URL prefix or ignored characters.
    if (bytes.toString('base64') !== image.data) continue;
    if (bytes.length > BRIEF_IMAGE_MAX_INPUT_BYTES) throw tooLarge();
    try {
      const metadata = await sharp(bytes, { failOn: 'error', limitInputPixels: 40_000_000 }).metadata();
      if (!metadata.format || !['jpeg', 'png', 'webp'].includes(metadata.format) || (metadata.pages ?? 1) > 1) continue;
      let data: Buffer | undefined;
      // Retain q80 while reducing exceptionally detailed images to fit the shared per-image envelope.
      for (const size of [1024, 768, 576, 432, 324]) {
        const encoded = await sharp(bytes, { failOn: 'error', limitInputPixels: 40_000_000 }).rotate()
          .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
        if (Math.ceil(encoded.length / 3) * 4 <= BRIEF_IMAGE_MAX_OUTPUT_BASE64_LENGTH) { data = encoded; break; }
      }
      if (!data) continue;
      result.images.push({ type: 'image', source: { type: 'base64', mediaType: 'image/jpeg', data: data.toString('base64') } });
      result.digests.push(createHash('sha256').update(data).digest('hex'));
    } catch {
      // Decoder errors may embed source metadata. Drop the photo without logging the error or input.
    }
  }
  if (result.images.length === 0) throw invalidImage();
  return result;
}
