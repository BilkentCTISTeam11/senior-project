import { requireOptionalNativeModule } from 'expo';
import * as ImageManipulator from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';
import {
  base64ByteLength, encodeLibraryPhoto, isLibraryUploadUri, jpegHasPersonalMetadata, jpegKind, LIBRARY_PHOTO_EDGE, LIBRARY_PHOTO_MAX_BYTES,
  base64ToBytes, jpegEndsAtFirstEoi, LibraryEncodeError, libraryEntryShown, librarySetMode, newLibraryId, pickLibraryPhotos, planLibrarySize, resetLibraryPhotos, type Manipulate,
  cameraDevicePresent, cameraStillsShown, libraryEntryWording, libraryOnlyEntry, takeCameraPhoto,
} from '../objectCapture/libraryPhotos';
import type * as LibraryPhotos from '../objectCapture/libraryPhotos';
import * as UnreadSentences from '../objectCapture/unreadSentences';
import { appendUploadRules, photoUploadState, SET_UPLOAD_RULES } from '../objectCapture/photoSlots';

/**
 * OC-28 (docs/tasks/capture/OC-28-mobile-photo-library-spec.md §2, §3): library photos re-encoded to what the photo-set
 * route takes (baseline JPEG, ≤ 2048 px, ≤ 2 MiB - 48 KiB, no personal metadata), the picker's result, cancel, an
 * unavailable picker, and the upload pins. The native modules are mocked: these prove the wiring and the byte checks,
 * not what iOS writes (a device check, spec §7 question 2).
 */
jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: jest.fn(), launchCameraAsync: jest.fn(),
  requestMediaLibraryPermissionsAsync: jest.fn(), getMediaLibraryPermissionsAsync: jest.fn(), requestCameraPermissionsAsync: jest.fn(),
}));
jest.mock('expo-image-manipulator', () => ({ manipulateAsync: jest.fn(), SaveFormat: { JPEG: 'jpeg', PNG: 'png', WEBP: 'webp' } }));
jest.mock('../auth/session', () => ({ useSession: { getState: jest.fn() } }));

// ── JPEG fixtures ──────────────────────────────────────────────────────────────────────────────────────────────────

const segment = (marker: number, payload: number[]) => [0xff, marker, ((payload.length + 2) >> 8) & 255, (payload.length + 2) & 255, ...payload];
const JFIF = segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 72, 0, 72, 0, 0]);
const ICC = segment(0xe2, [...Buffer.from('ICC_PROFILE\0'), 1, 1, 0, 0, 0, 0]);
const SOF0 = segment(0xc0, [8, 0, 16, 0, 16, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
const SOF2 = segment(0xc2, [8, 0, 16, 0, 16, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
const SOS = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0];

/** A TIFF block (big-endian) with IFD0 `tags` and, when given, an EXIF IFD with `exifTags`. Values are SHORT 1. */
function tiff(tags: [number, number][], exifTags?: number[]): number[] {
  const u16 = (n: number) => [(n >> 8) & 255, n & 255];
  const u32 = (n: number) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
  const entries = [...tags];
  const ifd0Size = 2 + (entries.length + (exifTags ? 1 : 0)) * 12 + 4;
  const exifOffset = 8 + ifd0Size;
  if (exifTags) entries.push([0x8769, exifOffset]);
  entries.sort((a, b) => a[0] - b[0]);
  const entry = ([tag, value]: [number, number]) => (tag === 0x8769 ? [...u16(tag), ...u16(4), ...u32(1), ...u32(value)] : [...u16(tag), ...u16(3), ...u32(1), ...u16(value), 0, 0]);
  const out = [0x4d, 0x4d, 0, 42, ...u32(8), ...u16(entries.length), ...entries.flatMap(entry), ...u32(0)];
  if (exifTags) out.push(...u16(exifTags.length), ...exifTags.flatMap((tag) => entry([tag, 1])), ...u32(0));
  return out;
}
const exif = (tags: [number, number][], exifTags?: number[]) => segment(0xe1, [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff(tags, exifTags)]);
/** The minimal EXIF an iOS encode may write: orientation 1, resolution, the colour space and pixel sizes. */
const MINIMAL_EXIF = exif([[0x0112, 1], [0x011a, 72], [0x011b, 72], [0x0128, 2]], [0xa001, 0xa002, 0xa003]);
const GPS_EXIF = exif([[0x0112, 1], [0x8825, 0]]);
const MAKE_EXIF = exif([[0x010f, 1], [0x0112, 1]]);
const ROTATED_EXIF = exif([[0x0112, 6]]);
const XMP = segment(0xe1, [...Buffer.from('http://ns.adobe.com/xap/1.0/\0'), 0x3c]);
const COMMENT = segment(0xfe, [...Buffer.from('iPhone 15 Pro')]);
const IPTC = segment(0xed, [...Buffer.from('Photoshop 3.0\0')]);

const jpeg = (...parts: number[][]) => new Uint8Array([0xff, 0xd8, ...parts.flat(), ...SOS, 0, 0, 0xff, 0xd9]);
/** A base64 JPEG of `bytes` in all: the head as given, then filler. */
/** A base64 JPEG of `bytes` in all: the head as given, filler inside the scan, and the end-of-image marker last. */
const jpegBase64 = (head: Uint8Array, bytes: number) => {
  const all = new Uint8Array(Math.max(bytes, head.length));
  const endsWithEoi = head.length >= 2 && head[head.length - 2] === 0xff && head[head.length - 1] === 0xd9;
  all.set(endsWithEoi ? head.subarray(0, head.length - 2) : head);
  if (endsWithEoi) { all[all.length - 2] = 0xff; all[all.length - 1] = 0xd9; }
  return Buffer.from(all).toString('base64');
};
const BASELINE = jpeg(JFIF, ICC, SOF0);

beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.mocked(requireOptionalNativeModule).mockReset().mockReturnValue({} as never);
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockReset();
  jest.mocked(ImageManipulator.manipulateAsync).mockReset();
  resetLibraryPhotos();
});
afterEach(() => { jest.restoreAllMocks(); });

describe('sizes and byte checks', () => {
  it('plans the long side to 2048 px at most, never enlarges, keeps the proportions', () => {
    expect(planLibrarySize({ width: 4032, height: 3024 })).toEqual({ width: 2048, height: 1536 });
    expect(planLibrarySize({ width: 3024, height: 4032 })).toEqual({ width: 1536, height: 2048 });
    expect(planLibrarySize({ width: 1200, height: 900 })).toEqual({ width: 1200, height: 900 });
    expect(() => planLibrarySize({ width: 0, height: 900 })).toThrow(LibraryEncodeError);
  });

  it('counts base64 bytes without decoding', () => {
    for (const n of [1, 2, 3, 4, 1000, 2_000_000]) expect(base64ByteLength(Buffer.alloc(n).toString('base64'))).toBe(n);
  });

  it('tells a baseline JPEG from a progressive one and from something else', () => {
    expect(jpegKind(BASELINE)).toBe('baseline');
    expect(jpegKind(jpeg(JFIF, SOF2))).toBe('other');
    expect(jpegKind(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0]))).toBeNull();
  });

  it('allows JFIF, ICC and the minimal EXIF; refuses GPS, maker, a turned orientation, XMP, IPTC and comments', () => {
    expect(jpegHasPersonalMetadata(BASELINE)).toBe(false);
    expect(jpegHasPersonalMetadata(jpeg(JFIF, MINIMAL_EXIF, ICC, SOF0))).toBe(false);
    for (const part of [GPS_EXIF, MAKE_EXIF, ROTATED_EXIF, XMP, IPTC, COMMENT]) expect(jpegHasPersonalMetadata(jpeg(JFIF, part, SOF0))).toBe(true);
    // APP2 only as an ICC profile: MPF (appended images) or any other APP2 is refused.
    const MPF = segment(0xe2, [...Buffer.from('MPF\0'), 0x4d, 0x4d, 0, 42]);
    expect(jpegHasPersonalMetadata(jpeg(JFIF, MPF, SOF0))).toBe(true);
    expect(jpegHasPersonalMetadata(jpeg(JFIF, segment(0xe2, [...Buffer.from('FPXR\0')]), SOF0))).toBe(true);
    // A segment that runs past the checked head cannot be checked.
    expect(jpegHasPersonalMetadata(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x40, 0, 0x45, 0x78]))).toBe(true);
  });
});

describe('the end of the file', () => {
  it('ends at the first EOI: nothing after it (an appended image or a trailer refuses the photo)', () => {
    const good = jpeg(JFIF, SOF0);
    expect(jpegEndsAtFirstEoi(good)).toBe(true);
    expect(jpegEndsAtFirstEoi(new Uint8Array([...good, 0xff, 0xd8, 0xff, 0xd9]))).toBe(false);
    expect(jpegEndsAtFirstEoi(new Uint8Array([...good, 0, 0]))).toBe(false);
    // No EOI at all.
    expect(jpegEndsAtFirstEoi(good.subarray(0, good.length - 2))).toBe(false);
    // Stuffed FF 00 inside the scan is not an end.
    expect(jpegEndsAtFirstEoi(new Uint8Array([0xff, 0xd8, ...SOS, 0xff, 0x00, 0x12, 0xff, 0xd9]))).toBe(true);
  });

  it('the lookup decoder equals Buffer for any length', () => {
    for (const n of [0, 1, 2, 3, 100, 65_537]) {
      const data = Uint8Array.from({ length: n }, (_, i) => (i * 37) & 255);
      expect(Buffer.from(base64ToBytes(Buffer.from(data).toString('base64'))).equals(Buffer.from(data))).toBe(true);
    }
    expect(() => base64ToBytes('ab$d')).toThrow();
  });

  it('an encode with data after its EOI is refused (METADATA) and not pinned', async () => {
    const asset = { uri: 'file:///cache/ImagePicker/x.heic', width: 1000, height: 800 };
    const trailing = Buffer.from(new Uint8Array([...jpeg(JFIF, SOF0), 0xff, 0xd8, 0, 0, 0xff, 0xd9])).toString('base64');
    await expect(encodeLibraryPhoto(asset, jest.fn(async () => ({ uri: 'file:///cache/ImageManipulator/t.jpg', width: 1000, height: 800, base64: trailing }))))
      .rejects.toMatchObject({ reason: 'METADATA' });
    expect(isLibraryUploadUri('file:///cache/ImageManipulator/t.jpg')).toBe(false);
  });
});

describe('encodeLibraryPhoto', () => {
  /** A manipulator saving `bytes(quality, edge)` bytes of `head` at the asked size (or the asset's size without a resize). */
  const fakeManipulate = (asset: { width: number; height: number }, bytes: (quality: number, edge: number) => number, head: Uint8Array = BASELINE) => {
    let n = 0;
    return jest.fn<ReturnType<Manipulate>, Parameters<Manipulate>>(async (_uri, actions, options) => {
      const resize = actions[0]?.resize;
      const scale = resize ? (resize.width ? resize.width / asset.width : resize.height! / asset.height) : 1;
      const width = Math.round(asset.width * scale);
      const height = Math.round(asset.height * scale);
      n += 1;
      return { uri: `file:///cache/ImageManipulator/${n}.jpg`, width, height, base64: jpegBase64(head, bytes(options.compress, Math.max(width, height))) };
    });
  };

  it('a HEIC 4032×3024 photo: resized by its long side to 2048 px, saved as JPEG with base64, pinned for the upload', async () => {
    const asset = { uri: 'file:///cache/ImagePicker/IMG_0001.heic', width: 4032, height: 3024, assetId: 'A1' };
    const manipulate = fakeManipulate(asset, () => 1_200_000);
    const photo = await encodeLibraryPhoto(asset, manipulate);
    expect(manipulate).toHaveBeenCalledTimes(1);
    expect(manipulate).toHaveBeenCalledWith(asset.uri, [{ resize: { width: 2048 } }], { compress: 0.9, format: 'jpeg', base64: true });
    expect(photo).toEqual({ uri: 'file:///cache/ImageManipulator/1.jpg', width: 2048, height: 1536, bytes: 1_200_000, assetId: 'A1' });
    expect(Math.max(photo.width, photo.height)).toBeLessThanOrEqual(LIBRARY_PHOTO_EDGE);
    // Only the re-encoded file is pinned; the picker's original never is.
    expect(isLibraryUploadUri(photo.uri)).toBe(true);
    expect(isLibraryUploadUri(asset.uri)).toBe(false);
  });

  it('always re-encodes, also a small photo that needs no resize (the original keeps its EXIF/GPS)', async () => {
    const asset = { uri: 'file:///cache/ImagePicker/small.jpg', width: 1200, height: 900 };
    const manipulate = fakeManipulate(asset, () => 300_000);
    await encodeLibraryPhoto(asset, manipulate);
    expect(manipulate).toHaveBeenCalledWith(asset.uri, [], { compress: 0.9, format: 'jpeg', base64: true });
  });

  it('an oversized photo goes down the quality ladder, then shrinks, until it is under the limit', async () => {
    const asset = { uri: 'file:///cache/ImagePicker/big.png', width: 8000, height: 6000 };
    // Fits only at 1740 px (⌊2048 × 0.85⌋) and quality ≤ 0.72.
    const manipulate = fakeManipulate(asset, (quality, edge) => (edge <= 1740 && quality <= 0.72 ? LIBRARY_PHOTO_MAX_BYTES : LIBRARY_PHOTO_MAX_BYTES + 1));
    const photo = await encodeLibraryPhoto(asset, manipulate);
    expect(photo.bytes).toBeLessThanOrEqual(LIBRARY_PHOTO_MAX_BYTES);
    expect(Math.max(photo.width, photo.height)).toBe(1740);
    expect(manipulate.mock.calls.map(([, , options]) => options.compress)).toEqual([0.9, 0.84, 0.78, 0.72, 0.64, 0.56, 0.48, 0.4, 0.9, 0.84, 0.78, 0.72]);
  });

  it('gives up below 1024 px (TOO_LARGE); nothing is pinned', async () => {
    const asset = { uri: 'file:///cache/ImagePicker/huge.jpg', width: 4000, height: 3000 };
    await expect(encodeLibraryPhoto(asset, fakeManipulate(asset, () => LIBRARY_PHOTO_MAX_BYTES + 1))).rejects.toMatchObject({ reason: 'TOO_LARGE' });
  });

  it('a size reported before the orientation: the other side is named when the output is still too long', async () => {
    // The picker says 4032×3024, the upright photo is 3024×4032: resizing the width to 2048 gives 2731 px of height.
    const asset = { uri: 'file:///cache/ImagePicker/turned.heic', width: 4032, height: 3024 };
    let n = 0;
    const manipulate = jest.fn<ReturnType<Manipulate>, Parameters<Manipulate>>(async (_uri, actions) => {
      const resize = actions[0]!.resize;
      const size = resize.width ? { width: resize.width, height: Math.round(resize.width * 4032 / 3024) } : { width: Math.round(resize.height! * 3024 / 4032), height: resize.height! };
      n += 1;
      return { uri: `file:///cache/ImageManipulator/${n}.jpg`, ...size, base64: jpegBase64(BASELINE, 900_000) };
    });
    const photo = await encodeLibraryPhoto(asset, manipulate);
    expect(manipulate.mock.calls.map(([, actions]) => actions[0]!.resize)).toEqual([{ width: 2048 }, { height: 2048 }]);
    expect(photo).toMatchObject({ width: 1536, height: 2048 });
  });

  it.each([
    ['GPS EXIF', 'METADATA', jpeg(JFIF, GPS_EXIF, SOF0)],
    ['an XMP block', 'METADATA', jpeg(JFIF, XMP, SOF0)],
    ['a progressive JPEG', 'NOT_BASELINE', jpeg(JFIF, SOF2)],
    ['not a JPEG', 'NOT_JPEG', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  ])('an output with %s is refused (%s) and not pinned', async (_label, reason, head) => {
    const asset = { uri: 'file:///cache/ImagePicker/x.jpg', width: 1000, height: 800 };
    const manipulate = fakeManipulate(asset, () => 500_000, head);
    await expect(encodeLibraryPhoto(asset, manipulate)).rejects.toMatchObject({ reason });
    expect(isLibraryUploadUri('file:///cache/ImageManipulator/1.jpg')).toBe(false);
  });

  it('a manipulator failure or a save without base64 is UNREADABLE', async () => {
    const asset = { uri: 'file:///cache/ImagePicker/x.heic', width: 1000, height: 800 };
    await expect(encodeLibraryPhoto(asset, jest.fn(async () => { throw new Error('decode'); }))).rejects.toMatchObject({ reason: 'UNREADABLE' });
    await expect(encodeLibraryPhoto(asset, jest.fn(async () => ({ uri: 'file:///cache/a.jpg', width: 1000, height: 800 })))).rejects.toMatchObject({ reason: 'UNREADABLE' });
  });
});

describe('pickLibraryPhotos', () => {
  const asset = (n: number, extra: Partial<ImagePicker.ImagePickerAsset> = {}): ImagePicker.ImagePickerAsset =>
    ({ uri: `file:///cache/ImagePicker/${n}.heic`, width: 4032, height: 3024, assetId: `asset-${n}`, type: 'image', ...extra });
  const picked = (assets: ImagePicker.ImagePickerAsset[]) => jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({ canceled: false, assets });
  const saving = (head: (call: number) => Uint8Array = () => BASELINE) => {
    let n = 0;
    jest.mocked(ImageManipulator.manipulateAsync).mockImplementation(async () => {
      n += 1;
      return { uri: `file:///cache/ImageManipulator/${n}.jpg`, width: 2048, height: 1536, base64: jpegBase64(head(n), 1_000_000) };
    });
  };

  it('opens the picker (ordered multiple selection, images, no editing) and maps each picked image to an encoded photo', async () => {
    picked([asset(1), asset(2)]);
    saving();
    const result = await pickLibraryPhotos(5);
    expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledWith({
      mediaTypes: ['images'], allowsMultipleSelection: true, orderedSelection: true, selectionLimit: 5, allowsEditing: false, exif: false, quality: 1,
    });
    expect(result).toEqual({ kind: 'picked', failed: [], photos: [
      { uri: 'file:///cache/ImageManipulator/1.jpg', width: 2048, height: 1536, bytes: 1_000_000, assetId: 'asset-1' },
      { uri: 'file:///cache/ImageManipulator/2.jpg', width: 2048, height: 1536, bytes: 1_000_000, assetId: 'asset-2' },
    ] });
    expect(ImageManipulator.manipulateAsync).toHaveBeenCalledWith('file:///cache/ImagePicker/1.heic', [{ resize: { width: 2048 } }], { compress: 0.9, format: 'jpeg', base64: true });
    // The permission API is never called (PHPicker needs none; the app has no NSPhotoLibraryUsageDescription).
    expect(ImagePicker.requestMediaLibraryPermissionsAsync).not.toHaveBeenCalled();
    expect(ImagePicker.getMediaLibraryPermissionsAsync).not.toHaveBeenCalled();
  });

  it('cancel adds nothing', async () => {
    jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({ canceled: true, assets: null });
    expect(await pickLibraryPhotos(12)).toEqual({ kind: 'cancelled' });
    expect(ImageManipulator.manipulateAsync).not.toHaveBeenCalled();
  });

  it('unavailable without the native modules, off iOS, or when the picker rejects (access refused); never asks for a permission', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(null);
    expect(await pickLibraryPhotos(12)).toEqual({ kind: 'unavailable' });
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    jest.mocked(requireOptionalNativeModule).mockReturnValue({} as never);
    jest.replaceProperty(Platform, 'OS', 'android');
    expect(await pickLibraryPhotos(12)).toEqual({ kind: 'unavailable' });
    jest.replaceProperty(Platform, 'OS', 'ios');
    jest.mocked(ImagePicker.launchImageLibraryAsync).mockRejectedValue(Object.assign(new Error('denied'), { code: 'ERR_MISSING_PERMISSION' }));
    expect(await pickLibraryPhotos(12)).toEqual({ kind: 'unavailable' });
    expect(await pickLibraryPhotos(0)).toEqual({ kind: 'unavailable' });
    expect(ImagePicker.requestMediaLibraryPermissionsAsync).not.toHaveBeenCalled();
  });

  it('counts images that cannot be encoded (metadata kept, a video), skips ones already shown or picked twice', async () => {
    picked([asset(1), asset(2), asset(3), asset(1), asset(4, { type: 'video' })]);
    saving((call) => (call === 2 ? jpeg(JFIF, GPS_EXIF, SOF0) : BASELINE));
    const result = await pickLibraryPhotos(12, new Set(['asset-3']));
    expect(result).toEqual({ kind: 'picked', failed: ['METADATA', 'NOT_IMAGE'], photos: [expect.objectContaining({ assetId: 'asset-1' })] });
  });

  it('the pins are dropped by a reset (sign-out, account switch)', async () => {
    picked([asset(1)]);
    saving();
    const result = await pickLibraryPhotos(1);
    const uri = result.kind === 'picked' ? result.photos[0]!.uri : '';
    expect(isLibraryUploadUri(uri)).toBe(true);
    resetLibraryPhotos();
    expect(isLibraryUploadUri(uri)).toBe(false);
  });
});

describe('OC-28 §11 the library-only entry (no LiDAR needed)', () => {
  const env = { photo: process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE, depth: process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE };
  afterEach(() => {
    if (env.photo === undefined) delete process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE; else process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE = env.photo;
    if (env.depth === undefined) delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE; else process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = env.depth;
  });

  it('a vendor build, an approved vendor and the picker modules: shown; otherwise not (Android never)', () => {
    delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
    process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE = '1';
    expect(libraryEntryShown('APPROVED')).toBe(true);
    expect(libraryEntryShown('PENDING')).toBe(false);
    jest.mocked(requireOptionalNativeModule).mockReturnValue(null);
    expect(libraryEntryShown('APPROVED')).toBe(false);
    jest.mocked(requireOptionalNativeModule).mockReturnValue({} as never);
    jest.replaceProperty(Platform, 'OS', 'android');
    expect(libraryEntryShown('APPROVED')).toBe(false);
    jest.replaceProperty(Platform, 'OS', 'ios');
    delete process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE;
    expect(libraryEntryShown('APPROVED')).toBe(false);
  });
});

describe('OC-28 §8 the library-only set', () => {
  it('a new id is a v4 UUID, different each time', () => {
    const a = newLibraryId();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(newLibraryId()).not.toBe(a);
  });

  it('mirrors the web: no set → create; a set → append only while no run uses it', () => {
    expect(librarySetMode(null, null)).toEqual({ kind: 'create' });
    expect(librarySetMode({ photoCount: 4 }, null)).toEqual({ kind: 'existing', stored: 4, canAppend: true });
    expect(librarySetMode({ photoCount: 4 }, { canCancel: false })).toEqual({ kind: 'existing', stored: 4, canAppend: true });
    expect(librarySetMode({ photoCount: 4 }, { canCancel: true })).toEqual({ kind: 'existing', stored: 4, canAppend: false });
    // A full set takes no append.
    expect(librarySetMode({ photoCount: 12 }, null)).toEqual({ kind: 'existing', stored: 12, canAppend: false });
    expect(librarySetMode({ photoCount: 11 }, null)).toEqual({ kind: 'existing', stored: 11, canAppend: true });
  });

  it('an append needs 1 to 12 - stored photos and no required views; a set needs 3-12 with them', () => {
    const choices = (slots: ('FRONT' | 'SIDE' | 'CLOSEUP' | 'DIAGONAL_LEFT')[]) => slots.map((slot, index) => ({ index, slot }));
    expect(photoUploadState(choices(['CLOSEUP']), appendUploadRules(4))).toMatchObject({ canUpload: true, missing: [] });
    expect(photoUploadState(choices([]), appendUploadRules(4)).canUpload).toBe(false);
    expect(photoUploadState(choices(['CLOSEUP', 'CLOSEUP', 'CLOSEUP']), appendUploadRules(10)).canUpload).toBe(false);
    expect(photoUploadState(choices(['CLOSEUP', 'CLOSEUP', 'CLOSEUP']), SET_UPLOAD_RULES).canUpload).toBe(false);
    expect(photoUploadState(choices(['FRONT', 'DIAGONAL_LEFT', 'SIDE'])).canUpload).toBe(true);
  });
});

describe('OC-28 §13 plain camera photos (any iPhone, no AR)', () => {
  const shot = (extra: Partial<ImagePicker.ImagePickerAsset> = {}): ImagePicker.ImagePickerAsset =>
    ({ uri: 'file:///cache/ImagePicker/camera-1.jpg', width: 4032, height: 3024, assetId: null, type: 'image', ...extra });
  const granted = (ok: boolean) => jest.mocked(ImagePicker.requestCameraPermissionsAsync).mockResolvedValue({ granted: ok } as never);
  const saving = (head: Uint8Array = BASELINE) => jest.mocked(ImageManipulator.manipulateAsync)
    .mockResolvedValue({ uri: 'file:///cache/ImageManipulator/camera-1.jpg', width: 2048, height: 1536, base64: jpegBase64(head, 900_000) });
  beforeEach(() => {
    jest.mocked(ImagePicker.launchCameraAsync).mockReset();
    jest.mocked(ImagePicker.requestCameraPermissionsAsync).mockReset();
    // A real iPhone: KeyifCapabilities.isARSupported() is true (review M4).
    jest.mocked(requireOptionalNativeModule).mockReturnValue({ isARSupported: () => true } as never);
  });

  it('asks for the camera, takes one still and keeps it exactly as a library photo (re-encoded, checked, pinned)', async () => {
    granted(true);
    jest.mocked(ImagePicker.launchCameraAsync).mockResolvedValue({ canceled: false, assets: [shot()] });
    saving();
    const result = await takeCameraPhoto();
    expect(ImagePicker.requestCameraPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(ImagePicker.launchCameraAsync).toHaveBeenCalledWith({ mediaTypes: ['images'], allowsEditing: false, exif: false, quality: 1 });
    expect(ImageManipulator.manipulateAsync).toHaveBeenCalledWith('file:///cache/ImagePicker/camera-1.jpg', [{ resize: { width: 2048 } }], { compress: 0.9, format: 'jpeg', base64: true });
    expect(result).toEqual({ kind: 'taken', photo: { uri: 'file:///cache/ImageManipulator/camera-1.jpg', width: 2048, height: 1536, bytes: 900_000, assetId: null } });
    // Only the encoded copy may be uploaded; the camera's own file never.
    expect(isLibraryUploadUri('file:///cache/ImageManipulator/camera-1.jpg')).toBe(true);
    expect(isLibraryUploadUri('file:///cache/ImagePicker/camera-1.jpg')).toBe(false);
    // The library permission is never asked.
    expect(ImagePicker.requestMediaLibraryPermissionsAsync).not.toHaveBeenCalled();
  });

  it('works without LiDAR: no depth-capture module is asked for, only the picker and the manipulator', async () => {
    jest.mocked(requireOptionalNativeModule).mockImplementation(((name: string) => (name === 'ExponentImagePicker' || name === 'ExpoImageManipulator' ? {}
      : name === 'KeyifCapabilities' ? { isARSupported: () => true } : null)) as never);
    granted(true);
    jest.mocked(ImagePicker.launchCameraAsync).mockResolvedValue({ canceled: false, assets: [shot()] });
    saving();
    expect((await takeCameraPhoto()).kind).toBe('taken');
  });

  it('a still with personal metadata, progressive or not a JPEG is refused with its reason (nothing pinned)', async () => {
    granted(true);
    jest.mocked(ImagePicker.launchCameraAsync).mockResolvedValue({ canceled: false, assets: [shot()] });
    for (const [head, reason] of [[jpeg(JFIF, GPS_EXIF, SOF0), 'METADATA'], [jpeg(JFIF, SOF2), 'NOT_BASELINE'], [new Uint8Array([1, 2, 3, 4]), 'NOT_JPEG']] as const) {
      saving(head);
      expect(await takeCameraPhoto()).toEqual({ kind: 'failed', reason });
    }
    expect(isLibraryUploadUri('file:///cache/ImageManipulator/camera-1.jpg')).toBe(false);
  });

  it('denied permission: no camera; cancel: nothing; a rejecting camera, no modules or Android: unavailable', async () => {
    granted(false);
    expect(await takeCameraPhoto()).toEqual({ kind: 'denied' });
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
    granted(true);
    jest.mocked(ImagePicker.launchCameraAsync).mockResolvedValue({ canceled: true, assets: null });
    expect(await takeCameraPhoto()).toEqual({ kind: 'cancelled' });
    expect(ImageManipulator.manipulateAsync).not.toHaveBeenCalled();
    jest.mocked(ImagePicker.launchCameraAsync).mockRejectedValue(new Error('camera'));
    expect(await takeCameraPhoto()).toEqual({ kind: 'unavailable' });
    jest.mocked(ImagePicker.requestCameraPermissionsAsync).mockRejectedValue(new Error('permissions module'));
    expect(await takeCameraPhoto()).toEqual({ kind: 'unavailable' });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(null);
    expect(await takeCameraPhoto()).toEqual({ kind: 'unavailable' });
    jest.mocked(requireOptionalNativeModule).mockReturnValue({ isARSupported: () => true } as never);
    jest.replaceProperty(Platform, 'OS', 'android');
    jest.mocked(ImagePicker.requestCameraPermissionsAsync).mockReset();
    expect(await takeCameraPhoto()).toEqual({ kind: 'unavailable' });
    expect(ImagePicker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
  });
});

describe('OC-28 §13 / §11.7 the camera button and the library entry wording (held sentences)', () => {
  const env = { photo: process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE, depth: process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE };
  afterEach(() => {
    if (env.photo === undefined) delete process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE; else process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE = env.photo;
    if (env.depth === undefined) delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE; else process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = env.depth;
  });
  /** The module with the given flags (the real ones are held). */
  const withFlags = (flags: { camera: boolean; entry: boolean }) => {
    let mod!: typeof LibraryPhotos;
    jest.isolateModules(() => {
      jest.doMock('../objectCapture/unreadSentences', () => ({
        ...jest.requireActual<object>('../objectCapture/unreadSentences'),
        PRODUCT_PHOTO_CAMERA_SENTENCES_RELEASED: flags.camera, PRODUCT_PHOTO_LIBRARY_ENTRY_SENTENCES_RELEASED: flags.entry,
      }));
      mod = jest.requireActual<typeof LibraryPhotos>('../objectCapture/libraryPhotos');
    });
    return mod;
  };

  it('both flags are held until the owner reads the sentences', () => {
    expect(UnreadSentences.PRODUCT_PHOTO_CAMERA_SENTENCES_RELEASED).toBe(false);
    expect(UnreadSentences.PRODUCT_PHOTO_LIBRARY_ENTRY_SENTENCES_RELEASED).toBe(false);
  });

  it('review M4: the iOS Simulator (isARSupported false, or no capabilities module): no button and the camera is never launched', async () => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    jest.mocked(ImagePicker.launchCameraAsync).mockReset();
    jest.mocked(ImagePicker.requestCameraPermissionsAsync).mockReset();
    for (const capabilities of [{ isARSupported: () => false }, {}, { isARSupported: () => { throw new Error('x'); } }]) {
      jest.mocked(requireOptionalNativeModule).mockImplementation(((name: string) => (name === 'KeyifCapabilities' ? capabilities : {})) as never);
      expect(cameraDevicePresent()).toBe(false);
      expect(cameraStillsShown()).toBe(false);
      expect(await takeCameraPhoto()).toEqual({ kind: 'unavailable' });
    }
    expect(ImagePicker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
    jest.mocked(requireOptionalNativeModule).mockImplementation(((name: string) => (name === 'KeyifCapabilities' ? { isARSupported: () => true } : {})) as never);
    expect(cameraDevicePresent()).toBe(true);
    expect(cameraStillsShown()).toBe(true);
  });

  it('"Fotoğraf çek": hidden in the vendor build while held, shown in the test build or once released; never without the modules or on Android', () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue({ isARSupported: () => true } as never);
    delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
    process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE = '1';
    expect(cameraStillsShown()).toBe(false);
    expect(withFlags({ camera: true, entry: false }).cameraStillsShown()).toBe(true);
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    expect(cameraStillsShown()).toBe(true);
    jest.mocked(requireOptionalNativeModule).mockReturnValue(null);
    expect(cameraStillsShown()).toBe(false);
    jest.mocked(requireOptionalNativeModule).mockReturnValue({ isARSupported: () => true } as never);
    jest.replaceProperty(Platform, 'OS', 'android');
    expect(cameraStillsShown()).toBe(false);
  });

  it('the library entry wording: only on a library-only phone without "Fotoğraf çek", once released', () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue({ isARSupported: () => true } as never);
    delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
    process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE = '1';
    // Held (shipped): never.
    expect(libraryEntryWording(true)).toBe(false);
    // Released, camera held: a library-only phone reads it; a phone with the guided capture does not.
    const released = withFlags({ camera: false, entry: true });
    expect(released.libraryEntryWording(true)).toBe(true);
    expect(released.libraryEntryWording(false)).toBe(false);
    // With "Fotoğraf çek" the phone can shoot again: the approved shooting title and hint stand.
    expect(withFlags({ camera: true, entry: true }).libraryEntryWording(true)).toBe(false);
  });

  it('libraryOnlyEntry: the library gate without the guided capture (an iPhone without LiDAR)', () => {
    delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
    process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE = '1';
    expect(libraryOnlyEntry('APPROVED')).toBe(true);
    expect(libraryOnlyEntry('PENDING')).toBe(false);
  });
});
