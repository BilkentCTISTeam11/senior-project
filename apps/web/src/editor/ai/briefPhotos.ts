import { type BriefImage } from './ai.types';

export const BRIEF_PHOTO_MAX = 10;
const INPUT_MAX_BYTES = 4 * 1024 * 1024;
/** Ten encoded photos plus the design fit safely inside the propose route's 16 MB envelope. */
export const BRIEF_PHOTO_BASE64_MAX = 1_000_000;
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);

/** Every failure is a fixed UI code; browser exceptions and filenames never enter logs or store state. */
export class BriefPhotoError extends Error {
  constructor(readonly code: 'type' | 'size' | 'decode') { super(code); }
}

/** Browser-memory-only decode and canvas re-encode; no upload, persistent cache, original metadata or filename. */
export async function prepareBriefPhoto(file: File): Promise<BriefImage> {
  const type = file.type.toLowerCase();
  if (!ALLOWED_TYPES.has(type) && !(type === '' && /\.(heic|heif)$/i.test(file.name))) throw new BriefPhotoError('type');
  if (file.size > INPUT_MAX_BYTES) throw new BriefPhotoError('size');
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new BriefPhotoError('decode'));
      image.src = url;
    });
    if (image.naturalWidth <= 0 || image.naturalHeight <= 0) throw new BriefPhotoError('decode');
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    let width = Math.max(1, Math.round(image.naturalWidth * scale));
    let height = Math.max(1, Math.round(image.naturalHeight * scale));
    for (let attempt = 0; attempt < 8; attempt += 1) {
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new BriefPhotoError('decode');
      context.drawImage(image, 0, 0, width, height);
      const encoded = canvas.toDataURL('image/jpeg', 0.8);
      if (!encoded.startsWith('data:image/jpeg;base64,')) throw new BriefPhotoError('decode');
      const data = encoded.slice('data:image/jpeg;base64,'.length);
      if (data.length <= BRIEF_PHOTO_BASE64_MAX) return { mediaType: 'image/jpeg', data };
      if (Math.max(width, height) <= 256) break;
      width = Math.max(1, Math.floor(width * 0.75));
      height = Math.max(1, Math.floor(height * 0.75));
    }
    throw new BriefPhotoError('size');
  } catch (error) {
    throw error instanceof BriefPhotoError ? error : new BriefPhotoError('decode');
  } finally {
    image.onload = null;
    image.onerror = null;
    image.src = '';
    URL.revokeObjectURL(url);
  }
}
