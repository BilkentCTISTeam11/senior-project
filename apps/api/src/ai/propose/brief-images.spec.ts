import { createHash } from 'node:crypto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { BRIEF_IMAGE_MAX_INPUT_BYTES, prepareBriefImages } from './brief-images';
import { DesignProposeDto } from './propose.dto';

const input = async (colour = 'red') => ({ mediaType: 'image/png', data: (await sharp({ create: { width: 1400, height: 700, channels: 3, background: colour } }).png().toBuffer()).toString('base64') });
const dto = (over: Record<string, unknown> = {}) => plainToInstance(DesignProposeDto, {
  requestKey: 'photo-request', baseVersion: 1, brief: 'Sade bir salon', mode: 'FULL_ROOM', ...over,
}, { enableImplicitConversion: true });

describe('brief photo boundary', () => {
  it('requires real explicit consent and rejects PLACE_ONLY before image processing', async () => {
    const images = [await input()];
    await expect(prepareBriefImages(images, undefined, 'FULL_ROOM')).rejects.toMatchObject({ status: 400, response: { code: 'IMAGE_CONSENT_REQUIRED' } });
    await expect(prepareBriefImages(images, false, 'PICK_ONLY')).rejects.toMatchObject({ status: 400, response: { code: 'IMAGE_CONSENT_REQUIRED' } });
    await expect(prepareBriefImages(images, true, 'PLACE_ONLY')).rejects.toMatchObject({ status: 400, response: { code: 'IMAGES_NOT_ALLOWED' } });
    expect(await prepareBriefImages(undefined, undefined, 'FULL_ROOM')).toEqual({ images: [], digests: [] });
    expect(await prepareBriefImages([], false, 'PLACE_ONLY')).toEqual({ images: [], digests: [] });
  });

  it('rotates, fits within 1024px, strips real EXIF/GPS and hashes only the final JPEG bytes', async () => {
    // Synthetic in-memory fixture; no personal photo or fixture file is written to disk.
    const bytes = await sharp({ create: { width: 1400, height: 700, channels: 3, background: 'red' } })
      .withExif({ IFD0: { Copyright: 'PRIVATE_PHOTO_METADATA', Orientation: '6' }, IFD3: {
        GPSLatitudeRef: 'N', GPSLatitude: '40/1 1/1 2/1', GPSLongitudeRef: 'E', GPSLongitude: '29/1 3/1 4/1',
      } }).jpeg().toBuffer();
    const before = await sharp(bytes).metadata();
    expect(before.exif).toBeDefined();
    expect(before.exif!.includes(Buffer.from('PRIVATE_PHOTO_METADATA'))).toBe(true);
    // GPS IFD (tag 0x8825), proving this fixture exercises location metadata as well as generic EXIF.
    expect(before.exif!.includes(Buffer.from([0x25, 0x88]))).toBe(true);
    const out = await prepareBriefImages([{ mediaType: 'image/jpeg', data: bytes.toString('base64') }], true, 'FULL_ROOM');
    expect(out.images).toHaveLength(1);
    const image = out.images[0]!;
    expect(image.source.mediaType).toBe('image/jpeg');
    const encoded = Buffer.from(image.source.data, 'base64');
    const after = await sharp(encoded).metadata();
    expect(Math.max(after.width!, after.height!)).toBe(1024);
    expect(after.exif).toBeUndefined(); expect(after.orientation).toBeUndefined(); expect(after.xmp).toBeUndefined(); expect(after.iptc).toBeUndefined();
    expect(encoded.includes(Buffer.from('PRIVATE_PHOTO_METADATA'))).toBe(false);
    expect(out.digests).toEqual([createHash('sha256').update(encoded).digest('hex')]);
    expect(out.digests[0]).not.toBe(createHash('sha256').update(bytes).digest('hex'));
  });

  it('keeps surviving order, drops decoder failures and reports IMAGE_INVALID when all fail', async () => {
    const red = await input('red'); const blue = await input('blue');
    const corrupt = { mediaType: 'image/jpeg', data: Buffer.from('invalid private bytes').toString('base64') };
    const mixed = await prepareBriefImages([red, corrupt, blue], true, 'PICK_ONLY');
    const first = await prepareBriefImages([red], true, 'PICK_ONLY');
    const last = await prepareBriefImages([blue], true, 'PICK_ONLY');
    expect(mixed.digests).toEqual([...first.digests, ...last.digests]);
    expect(mixed.images).toHaveLength(2);
    await expect(prepareBriefImages([corrupt], true, 'FULL_ROOM')).rejects.toMatchObject({ status: 400, response: { code: 'IMAGE_INVALID' } });
  });

  it('rejects malformed base64, data URLs and non-raster input without exposing them', async () => {
    for (const data of ['not-base64', 'data:image/png;base64,YQ==', 'Y Q==']) {
      await expect(prepareBriefImages([{ mediaType: 'image/png', data }], true, 'FULL_ROOM')).rejects.toMatchObject({ response: { code: 'IMAGE_INVALID' } });
    }
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" /></svg>').toString('base64');
    await expect(prepareBriefImages([{ mediaType: 'image/png', data: svg }], true, 'FULL_ROOM')).rejects.toMatchObject({ response: { code: 'IMAGE_INVALID' } });
  });

  it('rejects mislabeled GIFs and animated WebP images instead of silently reading one frame', async () => {
    const frames = Buffer.concat([Buffer.alloc(10 * 10 * 3, 0), Buffer.alloc(10 * 10 * 3, 255)]);
    const make = () => sharp(frames, { raw: { width: 10, height: 20, pageHeight: 10, channels: 3 } });
    const gif = await make().gif({ delay: 100 }).toBuffer();
    const webp = await make().webp({ delay: 100 }).toBuffer();
    expect((await sharp(webp).metadata()).pages).toBe(2);
    for (const [mediaType, bytes] of [['image/png', gif], ['image/webp', webp]] as const) {
      await expect(prepareBriefImages([{ mediaType, data: bytes.toString('base64') }], true, 'FULL_ROOM')).rejects.toMatchObject({ response: { code: 'IMAGE_INVALID' } });
    }
  });

  it('rejects any photo over 4MB even when other images are valid', async () => {
    const tooLarge = { mediaType: 'image/jpeg', data: Buffer.alloc(BRIEF_IMAGE_MAX_INPUT_BYTES + 1).toString('base64') };
    await expect(prepareBriefImages([await input(), tooLarge], true, 'FULL_ROOM')).rejects.toMatchObject({ status: 400, response: { code: 'IMAGE_TOO_LARGE' } });
  });

  it('accepts ten photos and bounds each encoded image by the existing AiClient limit', async () => {
    const image = await input();
    const out = await prepareBriefImages(Array.from({ length: 10 }, () => image), true, 'FULL_ROOM');
    expect(out.images).toHaveLength(10); expect(out.digests).toHaveLength(10);
    expect(out.images.every((block) => block.source.data.length <= 220_000)).toBe(true);
    await expect(prepareBriefImages(Array.from({ length: 11 }, () => image), true, 'FULL_ROOM')).rejects.toMatchObject({ status: 400 });
  });

  it('downscales detailed photos further while retaining JPEG q80 and the base64 envelope', async () => {
    const { randomBytes } = await import('node:crypto');
    const image = await sharp(randomBytes(1024 * 1024 * 3), { raw: { width: 1024, height: 1024, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
    const out = await prepareBriefImages([{ mediaType: 'image/jpeg', data: image.toString('base64') }], true, 'FULL_ROOM');
    expect(out.images[0]!.source.data.length).toBeLessThanOrEqual(220_000);
    const meta = await sharp(Buffer.from(out.images[0]!.source.data, 'base64')).metadata();
    expect(meta.width).toBeLessThan(1024);
  });
});

describe('photo DTO validation', () => {
  it('validates nested shape, media types and the ten-photo count', async () => {
    const image = await input();
    expect(await validate(dto({ images: [image], imageConsent: true }))).toEqual([]);
    expect(await validate(dto({ images: Array(11).fill(image), imageConsent: true }))).not.toHaveLength(0);
    expect(await validate(dto({ images: [{ ...image, mediaType: 'video/mp4' }], imageConsent: true }))).not.toHaveLength(0);
    expect(await validate(dto({ images: 'not-an-array' }))).not.toHaveLength(0);
  });

  it.each(['true', 'false', 1, 0])('never coerces non-boolean consent %j to true under the production validation options', async (imageConsent) => {
    const value = dto({ imageConsent });
    expect(value.imageConsent).toBe(imageConsent);
    expect(await validate(value)).not.toHaveLength(0);
  });
});
