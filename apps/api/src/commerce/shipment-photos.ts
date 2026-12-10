import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import sharp from 'sharp';
import { DecoderBusyError, EVIDENCE_PIXEL_LIMIT, frameDecoder, isJpeg } from '../capture-evidence/evidence-frames';

export const MAX_SHIPMENT_PHOTOS = 3;
export const MAX_SHIPMENT_INPUT = 3 * 1024 * 1024;
const MAX_STORED_PHOTO = 512 * 1024;
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export async function shipmentPhotos(files: Express.Multer.File[]) {
  if (!files.length || files.length > MAX_SHIPMENT_PHOTOS) {
    throw new BadRequestException({ code: 'COMMERCE_SHIPMENT_PHOTOS_REQUIRED', message: 'Attach one to three shipment photos.' });
  }
  const photos: Buffer[] = [];
  for (const { buffer } of files) {
    try {
      const kind = isJpeg(buffer) ? 'jpeg' : buffer.subarray(0, 8).equals(png) ? 'png'
        : buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP' ? 'webp' : null;
      if (!kind) throw new Error('Unsupported shipment photo');
      const photo = await frameDecoder.run(async () => {
        const image = sharp(buffer, { failOn: 'error', limitInputPixels: EVIDENCE_PIXEL_LIMIT, sequentialRead: true });
        const { format, pages } = await image.metadata();
        if (format !== kind || (pages ?? 1) !== 1) throw new Error('Invalid shipment photo');
        return image.rotate().resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true })
          .flatten({ background: '#ffffff' }).jpeg({ quality: 78 }).toBuffer();
      });
      if (photo.length > MAX_STORED_PHOTO) throw new Error('Shipment photo exceeds storage limit');
      photos.push(photo);
    } catch (error) {
      if (error instanceof DecoderBusyError) throw new ServiceUnavailableException({ code: 'COMMERCE_SHIPMENT_DECODER_BUSY', message: 'Try the photo upload again.' });
      throw new BadRequestException({ code: 'COMMERCE_SHIPMENT_PHOTO_INVALID', message: 'Attach a valid JPEG, PNG or WebP photo.' });
    }
  }
  return photos;
}
