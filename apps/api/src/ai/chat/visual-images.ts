import type { ImageBlockParam } from '@anthropic-ai/sdk/resources/messages';
import sharp from 'sharp';
import { ChatError } from './chat.events';

export const CHAT_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
export const CHAT_IMAGE_MAX_BASE64 = Math.ceil(CHAT_IMAGE_MAX_BYTES / 3) * 4;
export const CHAT_IMAGE_OUTPUT_BASE64 = 220_000;
export interface ChatImageInput {
  mediaType: string;
  data: string;
}

/** Request-memory only; never retains filenames, metadata, raw bytes or a storage reference. */
export async function prepareChatImage(
  image: ChatImageInput | undefined,
  consent: boolean | undefined,
): Promise<ImageBlockParam | undefined> {
  if (image === undefined) return undefined;
  if (consent !== true) throw new ChatError('IMAGE_CONSENT_REQUIRED');
  if (
    !image ||
    !['image/jpeg', 'image/png', 'image/webp'].includes(image.mediaType) ||
    typeof image.data !== 'string' ||
    !image.data.length
  )
    throw new ChatError('IMAGE_INVALID');
  if (image.data.length > CHAT_IMAGE_MAX_BASE64) throw new ChatError('IMAGE_TOO_LARGE');
  const bytes = Buffer.from(image.data, 'base64');
  if (bytes.length > CHAT_IMAGE_MAX_BYTES) throw new ChatError('IMAGE_TOO_LARGE');
  if (bytes.toString('base64') !== image.data) throw new ChatError('IMAGE_INVALID');
  try {
    const metadata = await sharp(bytes, {
      failOn: 'error',
      limitInputPixels: 40_000_000,
    }).metadata();
    const formats: Record<string, string> = {
      'image/jpeg': 'jpeg',
      'image/png': 'png',
      'image/webp': 'webp',
    };
    const expected = formats[image.mediaType];
    if (!expected || metadata.format !== expected || (metadata.pages ?? 1) !== 1)
      throw new Error('format');
    for (const size of [1024, 768, 576, 432, 324]) {
      const output = await sharp(bytes, { failOn: 'error', limitInputPixels: 40_000_000 })
        .rotate()
        .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer();
      const data = output.toString('base64');
      if (data.length <= CHAT_IMAGE_OUTPUT_BASE64)
        return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } };
    }
  } catch {
    /* Decoder errors can contain source metadata, so expose only a fixed error code. */
  }
  throw new ChatError('IMAGE_INVALID');
}
