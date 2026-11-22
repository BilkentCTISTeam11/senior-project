// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BRIEF_PHOTO_BASE64_MAX, BriefPhotoError, prepareBriefPhoto } from './briefPhotos';

let decodeFails = false;
let canvas: { width: number; height: number; getContext: ReturnType<typeof vi.fn>; toDataURL: ReturnType<typeof vi.fn> };
const drawImage = vi.fn();
const createObjectURL = vi.fn();
const revokeObjectURL = vi.fn();

beforeEach(() => {
  decodeFails = false;
  createObjectURL.mockReset().mockReturnValue('blob:request-only'); revokeObjectURL.mockReset(); drawImage.mockReset();
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
  vi.stubGlobal('Image', class {
    naturalWidth = 2400; naturalHeight = 1800;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(value: string) { if (value) queueMicrotask(() => decodeFails ? this.onerror?.() : this.onload?.()); }
  });
  canvas = { width: 0, height: 0, getContext: vi.fn(() => ({ drawImage })), toDataURL: vi.fn(() => 'data:image/jpeg;base64,Y2xlYW4=') };
  const original = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation((name, options) => name === 'canvas' ? canvas as unknown as HTMLCanvasElement : original(name, options));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('redraws into a 1600px canvas JPEG and returns only the encoded body, never original metadata/name', async () => {
  const photo = await prepareBriefPhoto(new File(['original-EXIF-GPS-data'], 'private-name.jpg', { type: 'image/jpeg' }));
  expect(canvas.width).toBe(1600); expect(canvas.height).toBe(1200);
  expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1600, 1200);
  expect(canvas.toDataURL).toHaveBeenCalledWith('image/jpeg', 0.8);
  expect(photo).toEqual({ mediaType: 'image/jpeg', data: 'Y2xlYW4=' });
  expect(JSON.stringify(photo)).not.toContain('private-name');
  expect(JSON.stringify(photo)).not.toContain('EXIF');
  expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:request-only');
});

it.each(['image/png', 'image/webp', 'image/heic', 'image/heif'])('converts supported browser decoding of %s to JPEG', async (type) => {
  expect((await prepareBriefPhoto(new File(['x'], 'image', { type }))).mediaType).toBe('image/jpeg');
});

it('accepts a HEIC extension when the browser omitted its MIME type', async () => {
  expect((await prepareBriefPhoto(new File(['x'], 'image.HEIC'))).mediaType).toBe('image/jpeg');
});

it('rejects video/unsupported formats and an input above 4MB before decoding', async () => {
  await expect(prepareBriefPhoto(new File(['x'], 'video.mp4', { type: 'video/mp4' }))).rejects.toMatchObject({ code: 'type' });
  const large = new File([], 'image.jpg', { type: 'image/jpeg' });
  Object.defineProperty(large, 'size', { value: 4 * 1024 * 1024 + 1 });
  await expect(prepareBriefPhoto(large)).rejects.toMatchObject({ code: 'size' });
  expect(createObjectURL).not.toHaveBeenCalled();
});

it('rejects unsupported HEIC decoding with a fixed error and releases the memory URL', async () => {
  decodeFails = true;
  const error = await prepareBriefPhoto(new File(['secret'], 'private.heic', { type: 'image/heic' })).catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(BriefPhotoError);
  expect(error).toMatchObject({ code: 'decode', message: 'decode' });
  expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:request-only');
});


it('downscales further at JPEG q80 when a 1600px photo would exceed the request envelope', async () => {
  canvas.toDataURL.mockReturnValueOnce(`data:image/jpeg;base64,${'x'.repeat(BRIEF_PHOTO_BASE64_MAX + 1)}`)
    .mockReturnValueOnce('data:image/jpeg;base64,Y2xlYW4=');
  const photo = await prepareBriefPhoto(new File(['x'], 'photo.jpg', { type: 'image/jpeg' }));
  expect(photo.data.length).toBeLessThanOrEqual(BRIEF_PHOTO_BASE64_MAX);
  expect(canvas.toDataURL).toHaveBeenCalledTimes(2);
  expect(canvas.toDataURL.mock.calls).toEqual([['image/jpeg', 0.8], ['image/jpeg', 0.8]]);
  expect(drawImage).toHaveBeenNthCalledWith(1, expect.anything(), 0, 0, 1600, 1200);
  expect(drawImage).toHaveBeenNthCalledWith(2, expect.anything(), 0, 0, 1200, 900);
  expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:request-only');
});

it('fails with a fixed size error and releases the URL if repeated downscaling cannot fit', async () => {
  canvas.toDataURL.mockReturnValue(`data:image/jpeg;base64,${'x'.repeat(BRIEF_PHOTO_BASE64_MAX + 1)}`);
  await expect(prepareBriefPhoto(new File(['secret'], 'private.jpg', { type: 'image/jpeg' }))).rejects.toMatchObject({ code: 'size', message: 'size' });
  expect(canvas.toDataURL.mock.calls.length).toBeLessThanOrEqual(8);
  expect(canvas.width).toBeLessThanOrEqual(256);
  expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:request-only');
});
