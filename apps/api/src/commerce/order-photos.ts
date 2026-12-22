import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import sharp from 'sharp';
import { DecoderBusyError, EVIDENCE_PIXEL_LIMIT, frameDecoder, isJpeg } from '../capture-evidence/evidence-frames';

export const MAX_ORDER_PHOTOS = 3;
export const MAX_ORDER_PHOTO_INPUT = 3 * 1024 * 1024;
const MAX_STORED_PHOTO = 512 * 1024;
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export async function normalizeOrderPhotos(files: Express.Multer.File[], source: 'SHIPMENT' | 'CLAIM') {
  if (!files.length || files.length > MAX_ORDER_PHOTOS) {
    throw new BadRequestException({ code: `COMMERCE_${source}_PHOTOS_REQUIRED`,
      message: source === 'SHIPMENT' ? 'Attach one to three shipment photos.' : 'Attach one to three claim photos.' });
  }
  const photos: Buffer[] = [];
  for (const { buffer } of files) {
    try {
      const kind = isJpeg(buffer) ? 'jpeg' : buffer.subarray(0, 8).equals(png) ? 'png'
        : buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP' ? 'webp' : null;
      if (!kind || buffer.length > MAX_ORDER_PHOTO_INPUT) throw new Error('Unsupported order photo');
      const photo = await frameDecoder.run(async () => {
        const image = sharp(buffer, { failOn: 'error', limitInputPixels: EVIDENCE_PIXEL_LIMIT, sequentialRead: true });
        const { format, pages } = await image.metadata();
        if (format !== kind || (pages ?? 1) !== 1) throw new Error('Invalid order photo');
        return image.rotate().resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true })
          .flatten({ background: '#ffffff' }).jpeg({ quality: 78 }).toBuffer();
      });
      if (photo.length > MAX_STORED_PHOTO) throw new Error('Order photo exceeds storage limit');
      photos.push(photo);
    } catch (error) {
      if (error instanceof DecoderBusyError) throw new ServiceUnavailableException({ code: `COMMERCE_${source}_DECODER_BUSY`, message: 'Try the photo upload again.' });
      throw new BadRequestException({ code: `COMMERCE_${source}_PHOTO_INVALID`, message: 'Attach a valid JPEG, PNG or WebP photo.' });
    }
  }
  return photos;
}
