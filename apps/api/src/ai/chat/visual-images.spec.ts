import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { ChatMessageDto } from './chat.dto';
import { CHAT_IMAGE_MAX_BYTES, prepareChatImage } from './visual-images';

const photo = async () => ({
  mediaType: 'image/png',
  data: (
    await sharp({ create: { width: 1400, height: 700, channels: 3, background: 'red' } })
      .png()
      .toBuffer()
  ).toString('base64'),
});
describe('request-only chat photo sanitation', () => {
  it('requires real consent and leaves absent photo alone', async () => {
    expect(await prepareChatImage(undefined, undefined)).toBeUndefined();
    await expect(prepareChatImage(await photo(), false)).rejects.toMatchObject({
      code: 'IMAGE_CONSENT_REQUIRED',
    });
    await expect(prepareChatImage(await photo(), 'true' as never)).rejects.toMatchObject({
      code: 'IMAGE_CONSENT_REQUIRED',
    });
  });
  it('re-encodes a rotated bounded JPEG and removes EXIF/GPS', async () => {
    const input = await sharp({
      create: { width: 1400, height: 700, channels: 3, background: 'red' },
    })
      .withExif({
        IFD0: { Copyright: 'PRIVATE_METADATA', Orientation: '6' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '40/1 1/1 2/1' },
      })
      .jpeg()
      .toBuffer();
    expect((await sharp(input).metadata()).exif).toBeDefined();
    const result = await prepareChatImage(
      { mediaType: 'image/jpeg', data: input.toString('base64') },
      true,
    );
    if (result?.source.type !== 'base64') throw new Error('expected base64');
    const out = Buffer.from(result.source.data, 'base64');
    const metadata = await sharp(out).metadata();
    expect(result.source.media_type).toBe('image/jpeg');
    expect(Math.max(metadata.width!, metadata.height!)).toBe(1024);
    expect(metadata.exif).toBeUndefined();
    expect(metadata.orientation).toBeUndefined();
    expect(metadata.xmp).toBeUndefined();
    expect(out.includes(Buffer.from('PRIVATE_METADATA'))).toBe(false);
  });
  it('rejects oversized inputs, corrupt/noncanonical base64, data URLs and MIME mismatch', async () => {
    await expect(
      prepareChatImage(
        {
          mediaType: 'image/jpeg',
          data: Buffer.alloc(CHAT_IMAGE_MAX_BYTES + 1).toString('base64'),
        },
        true,
      ),
    ).rejects.toMatchObject({ code: 'IMAGE_TOO_LARGE' });
    for (const data of [
      'not base64',
      'Y Q==',
      'data:image/png;base64,YQ==',
      Buffer.from('private corrupt bytes').toString('base64'),
    ]) {
      await expect(prepareChatImage({ mediaType: 'image/png', data }, true)).rejects.toMatchObject({
        code: 'IMAGE_INVALID',
        message: 'IMAGE_INVALID',
      });
    }
    await expect(
      prepareChatImage({ ...(await photo()), mediaType: 'image/jpeg' }, true),
    ).rejects.toMatchObject({ code: 'IMAGE_INVALID' });
  });
  it('refuses animated WebP and pixel bombs', async () => {
    const frames = Buffer.concat([Buffer.alloc(300), Buffer.alloc(300, 255)]);
    const webp = await sharp(frames, {
      raw: { width: 10, height: 20, pageHeight: 10, channels: 3 },
    })
      .webp({ delay: 100 })
      .toBuffer();
    expect((await sharp(webp).metadata()).pages).toBe(2);
    await expect(
      prepareChatImage({ mediaType: 'image/webp', data: webp.toString('base64') }, true),
    ).rejects.toMatchObject({ code: 'IMAGE_INVALID' });
    const bomb = await sharp({
      create: { width: 6400, height: 6400, channels: 3, background: 'red' },
    })
      .png()
      .toBuffer();
    await expect(
      prepareChatImage({ mediaType: 'image/png', data: bomb.toString('base64') }, true),
    ).rejects.toMatchObject({ code: 'IMAGE_INVALID' });
  });
  it('downscales detailed photos into the 220k base64 worker envelope', async () => {
    const input = await sharp(randomBytes(1024 * 1024 * 3), {
      raw: { width: 1024, height: 1024, channels: 3 },
    })
      .jpeg({ quality: 90 })
      .toBuffer();
    const result = await prepareChatImage(
      { mediaType: 'image/jpeg', data: input.toString('base64') },
      true,
    );
    if (result?.source.type !== 'base64') throw new Error('expected base64');
    expect(result.source.data.length).toBeLessThanOrEqual(220_000);
  });
});
describe('chat image DTO', () => {
  const dto = (over: Record<string, unknown>) =>
    plainToInstance(
      ChatMessageDto,
      { text: 'Bu stile uygun ürün bul', ...over },
      { enableImplicitConversion: true },
    );
  it('accepts nested photo and rejects invalid media and arrays', async () => {
    const image = await photo();
    expect(await validate(dto({ image, imageConsent: true }))).toEqual([]);
    expect(await validate(dto({ image: { ...image, mediaType: 'video/mp4' } }))).not.toHaveLength(
      0,
    );
    // A second photo is not part of this single-photo message contract.
    expect(await validate(dto({ image: [image] }))).not.toHaveLength(0);
  });
  it.each(['true', 'false', 1, 0])('does not coerce consent %j', async (imageConsent) => {
    const value = dto({ imageConsent });
    expect(value.imageConsent).toBe(imageConsent);
    expect(await validate(value)).not.toHaveLength(0);
  });
});
