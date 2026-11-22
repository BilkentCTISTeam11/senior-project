import sharp from 'sharp';
import type { AiImageBlock } from '../../src/ai/ai.types';
import { DryRunError } from './enrich-dry-run';
/** Only the configured public asset prefix, no redirects; bounded bytes and decoded pixels. */
export function imageLoader(publicUrl: string) {
  return async (image: { id: string; url: string }): Promise<AiImageBlock> => {
    const base = new URL(publicUrl.endsWith('/') ? publicUrl : publicUrl + '/');
    const target = new URL(image.url);
    if (!['http:', 'https:'].includes(target.protocol) || target.origin !== base.origin || !target.pathname.startsWith(base.pathname) || target.username || target.password) throw new DryRunError('Image outside configured asset prefix');
    const response = await fetch(target, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (!response.ok || !response.body) throw new DryRunError('Image unavailable');
    const reader = response.body.getReader(); const chunks: Buffer[] = []; let size = 0;
    try {
      while (true) {
        const next = await reader.read(); if (next.done) break;
        size += next.value.byteLength;
        if (size > 10 * 1_048_576) throw new DryRunError('Image exceeds byte cap');
        chunks.push(Buffer.from(next.value));
      }
    } finally { await reader.cancel(); }
    const bytes = await sharp(Buffer.concat(chunks), { limitInputPixels: 25_000_000 }).rotate().resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
    if (bytes.length > 5 * 1_048_576) throw new DryRunError('Prepared image exceeds byte cap');
    return { type: 'image', mediaType: 'image/jpeg', data: bytes.toString('base64') };
  };
}
