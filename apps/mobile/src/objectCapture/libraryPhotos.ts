import { requireOptionalNativeModule } from 'expo';
// Types only: the packages themselves are required lazily (see photoModulesPresent in photos.ts).
import type * as ImageManipulatorModule from 'expo-image-manipulator';
import type * as ImagePicker from 'expo-image-picker';
import { useSession } from '../auth/session';
import { guidedCaptureBuild, guidedEntryShown, productDepthCaptureEnabled } from './depthCapture';
import { base64Bytes } from './glbMesh';
import { photoModulesPresent } from './photos';
import { PHOTO_UPLOAD_MAX } from './photoSlots';
import {
  PRODUCT_PHOTO_CAMERA_SENTENCES_RELEASED, PRODUCT_PHOTO_CAPTURE_SENTENCES_RELEASED, PRODUCT_PHOTO_LIBRARY_ENTRY_SENTENCES_RELEASED,
  PRODUCT_PHOTO_LIBRARY_SENTENCES_RELEASED,
} from './unreadSentences';

/**
 * OC-28 (docs/tasks/capture/OC-28-mobile-photo-library-spec.md): product photos the vendor picks from the phone's photo
 * library for the review grid. Every picked photo is drawn again by `expo-image-manipulator` (orientation baked in by its
 * fix-orientation step) and saved as a JPEG of at most 2048 px and 2 MiB - 48 KiB, as the native upload copies and the
 * web (`apps/web/src/vendor/photoEncode.ts`) do; the saved bytes (the manipulator's `base64`) are checked before the
 * photo is kept: a baseline JPEG without personal metadata. The picker's own copy of the original (HEIC/PNG/JPEG with
 * its EXIF and GPS) is only the manipulator's input: it is never shown or uploaded.
 *
 * Permissions: `allowsEditing: false` opens PHPickerViewController, which needs no photo-library permission; the
 * permission API is never called (the app has no NSPhotoLibraryUsageDescription).
 */

/** The long side the server keeps (`PRODUCT_PHOTO_MAX_EDGE`); a photo is never enlarged to it. */
export const LIBRARY_PHOTO_EDGE = 2048;
/** The route's limit per photo is 2 MiB; the target stays a little under it, as the native copies and the web. */
export const LIBRARY_PHOTO_MAX_BYTES = 2 * 1024 * 1024 - 48 * 1024;
/** JPEG qualities tried in this order at one size (the web's ladder). */
export const LIBRARY_PHOTO_QUALITIES = [0.9, 0.84, 0.78, 0.72, 0.64, 0.56, 0.48, 0.4] as const;
/** When no quality fits at a size, the long side shrinks by this factor and the qualities are tried again. */
export const LIBRARY_PHOTO_SHRINK = 0.85;
/** Below this long side the photo is given up. */
export const LIBRARY_PHOTO_MIN_EDGE = 1024;
/** At most this many library photos per grid (the set holds at most 12 photos in all). */
export const LIBRARY_PHOTO_MAX = PHOTO_UPLOAD_MAX;
/** The bytes of the saved JPEG that are checked (the web reads the same head). */
const HEAD_BYTES = 64 * 1024;

export type LibraryPhoto = { uri: string; width: number; height: number; bytes: number; assetId: string | null };
export type LibraryEncodeFailure = 'UNREADABLE' | 'NOT_JPEG' | 'NOT_BASELINE' | 'METADATA' | 'TOO_LARGE';
export class LibraryEncodeError extends Error {
  readonly reason: LibraryEncodeFailure;
  constructor(reason: LibraryEncodeFailure) {
    super(`library photo: ${reason}`);
    this.name = 'LibraryEncodeError';
    this.reason = reason;
  }
}

/** The picker is there to open: an iOS build holding the picker and manipulator modules. */
export function libraryPhotosAvailable(): boolean {
  return photoModulesPresent();
}

// ── Upload pins ────────────────────────────────────────────────────────────────────────────────────────────────────

/** The URIs this session's library encoder wrote: the only library files `uploadPhotoSet` may send. */
const libraryUris = new Set<string>();

/** True for a URI the library encoder returned in this session (a plain `file://` path, no query or fragment). */
export function isLibraryUploadUri(uri: string): boolean {
  return typeof uri === 'string' && uri.startsWith('file:///') && !uri.includes('?') && !uri.includes('#') && libraryUris.has(uri);
}

/** Forgets every library pin (sign-out, account switch). */
export function resetLibraryPhotos(): void {
  libraryUris.clear();
}

// As depthCapture.ts's prepared uploads: a session change drops the previous owner's pins. Guarded for tests that mock
// the session without `subscribe`.
if (typeof useSession.subscribe === 'function') {
  useSession.subscribe((state, previous) => {
    if (state.principal?.id !== previous.principal?.id) resetLibraryPhotos();
  });
}

// ── Sizes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export type PhotoSize = { width: number; height: number };

/** The size a photo is drawn at: its long side at most `edge`, the proportions kept, never larger than the source. */
export function planLibrarySize(source: PhotoSize, edge: number = LIBRARY_PHOTO_EDGE): PhotoSize {
  const long = Math.max(source.width, source.height);
  if (!(source.width >= 1) || !(source.height >= 1) || !Number.isFinite(long)) throw new LibraryEncodeError('UNREADABLE');
  const scale = Math.min(1, edge / long);
  return { width: Math.max(1, Math.round(source.width * scale)), height: Math.max(1, Math.round(source.height * scale)) };
}

// ── Byte checks ────────────────────────────────────────────────────────────────────────────────────────────────────

/** The byte count of a base64 string (no decoding). */
export function base64ByteLength(text: string): number {
  const clean = text.replace(/\s+/g, '');
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.floor(clean.length / 4) * 3 - pad;
}

/** The first `max` bytes of a base64 string (decodes only that much). */
export function base64Head(text: string, max: number = HEAD_BYTES): Uint8Array {
  const clean = text.replace(/\s+/g, '');
  return base64Bytes(clean.slice(0, Math.ceil(max / 3) * 4));
}

/**
 * What kind of JPEG these bytes are, from the first start-of-frame marker: `baseline` (SOF0), `other` (progressive and
 * every other frame the server refuses), or null when they are not a JPEG (the web's `jpegKind`).
 */
export function jpegKind(bytes: Uint8Array): 'baseline' | 'other' | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 3 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) { at += 1; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { at += 2; continue; }
    if (marker === 0xc0) return 'baseline';
    if (marker >= 0xc1 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return 'other';
    if (marker === 0xda || marker === 0xd9) return null;
    at += 2 + ((bytes[at + 2]! << 8) | bytes[at + 3]!);
  }
  return null;
}

/**
 * The EXIF tags an iOS ImageIO encode may write on its own, none of them personal: IFD0 orientation (must be 1: the
 * pixels are upright), resolution, YCbCr positioning and the EXIF pointer; in the EXIF IFD the version fields, the
 * colour space and the pixel dimensions. Any other tag (GPS pointer, make, model, dates, software, maker note, ...) is
 * personal metadata.
 */
const IFD0_TAGS: readonly number[] = [0x0112, 0x011a, 0x011b, 0x0128, 0x0213, 0x8769];
const EXIF_TAGS: readonly number[] = [0x9000, 0x9101, 0xa000, 0xa001, 0xa002, 0xa003];
const ORIENTATION = 0x0112;
const EXIF_POINTER = 0x8769;

/** True when the TIFF block of an EXIF segment holds only the allowed tags (and no second IFD, e.g. a thumbnail). */
function exifIsMinimal(tiff: Uint8Array): boolean {
  if (tiff.length < 8) return false;
  const little = tiff[0] === 0x49 && tiff[1] === 0x49;
  if (!little && !(tiff[0] === 0x4d && tiff[1] === 0x4d)) return false;
  const u16 = (at: number) => (little ? tiff[at]! | (tiff[at + 1]! << 8) : (tiff[at]! << 8) | tiff[at + 1]!);
  const u32 = (at: number) => (little
    ? (tiff[at]! | (tiff[at + 1]! << 8) | (tiff[at + 2]! << 16) | (tiff[at + 3]! << 24)) >>> 0
    : ((tiff[at]! << 24) | (tiff[at + 1]! << 16) | (tiff[at + 2]! << 8) | tiff[at + 3]!) >>> 0);
  if (u16(2) !== 42) return false;
  /** The IFD's tags, or null when it does not fit or links to another IFD. */
  const ifd = (offset: number): { tag: number; at: number }[] | null => {
    if (offset < 8 || offset + 2 > tiff.length) return null;
    const count = u16(offset);
    const end = offset + 2 + count * 12;
    if (end + 4 > tiff.length || u32(end) !== 0) return null;
    return Array.from({ length: count }, (_, i) => ({ tag: u16(offset + 2 + i * 12), at: offset + 2 + i * 12 }));
  };
  const zero = ifd(u32(4));
  if (!zero || !zero.every((entry) => IFD0_TAGS.includes(entry.tag))) return false;
  const orientation = zero.find((entry) => entry.tag === ORIENTATION);
  if (orientation && u16(orientation.at + 8) !== 1) return false;
  const pointer = zero.find((entry) => entry.tag === EXIF_POINTER);
  if (!pointer) return true;
  const exif = ifd(u32(pointer.at + 8));
  return !!exif && exif.every((entry) => EXIF_TAGS.includes(entry.tag));
}

/**
 * True when the JPEG's head carries personal metadata: an EXIF block with any tag outside the minimal list, XMP or any
 * other APP1, an APP2 that is not an ICC profile (`ICC_PROFILE\0`: MPF and its appended images are refused),
 * IPTC/Photoshop (APP13), any other APPn but JFIF (APP0) and Adobe (APP14), or a comment. A segment that runs past the head
 * cannot be checked and counts as metadata.
 */
export function jpegHasPersonalMetadata(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return true;
  let at = 2;
  while (at + 3 < bytes.length) {
    if (bytes[at] !== 0xff) return true;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) { at += 1; continue; }
    if (marker === 0xda || marker === 0xd9) return false;
    const length = (bytes[at + 2]! << 8) | bytes[at + 3]!;
    const end = at + 2 + length;
    if (length < 2 || end > bytes.length) return true;
    if (marker === 0xfe) return true;
    if (marker === 0xe1) {
      const isExif = length >= 8 && bytes[at + 4] === 0x45 && bytes[at + 5] === 0x78 && bytes[at + 6] === 0x69 && bytes[at + 7] === 0x66
        && bytes[at + 8] === 0 && bytes[at + 9] === 0;
      if (!isExif || !exifIsMinimal(bytes.subarray(at + 10, end))) return true;
    } else if (marker === 0xe2) {
      if (length < 14 || !ICC_ID.every((byte, i) => bytes[at + 4 + i] === byte)) return true;
    } else if (marker >= 0xe0 && marker <= 0xef && marker !== 0xe0 && marker !== 0xee) {
      return true;
    }
    at = end;
  }
  return true;
}

/** `ICC_PROFILE\0`: the identifier of an APP2 colour profile (any other APP2, such as MPF, is refused). */
const ICC_ID = [0x49, 0x43, 0x43, 0x5f, 0x50, 0x52, 0x4f, 0x46, 0x49, 0x4c, 0x45, 0x00];

/**
 * True when the JPEG ends at its first end-of-image marker: nothing after it (an appended image, a trailer with data).
 * Scanned from the first start of scan: in entropy-coded data `FF` is followed only by `00` (stuffing) or a restart marker.
 */
export function jpegEndsAtFirstEoi(bytes: Uint8Array): boolean {
  let at = 2;
  // The headers up to the first SOS (their lengths are read, never scanned for FF D9).
  while (at + 3 < bytes.length) {
    if (bytes[at] !== 0xff) return false;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) { at += 1; continue; }
    if (marker === 0xd9) return at + 2 === bytes.length;
    at += 2 + ((bytes[at + 2]! << 8) | bytes[at + 3]!);
    if (marker === 0xda) break;
  }
  for (let i = at; i + 1 < bytes.length; i += 1) {
    if (bytes[i] === 0xff && bytes[i + 1] === 0xd9) return i + 2 === bytes.length;
  }
  return false;
}

const BASE64_INDEX = (() => {
  const table = new Int16Array(128).fill(-1);
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.split('').forEach((char, i) => { table[char.charCodeAt(0)] = i; });
  return table;
})();
/** Base64 → bytes with a lookup table (the whole saved photo, up to ~2 MB). Throws on a character outside base64. */
export function base64ToBytes(text: string): Uint8Array {
  const clean = text.replace(/\s+/g, '');
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const out = new Uint8Array(Math.floor(clean.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i + 3 < clean.length; i += 4) {
    const v = [0, 1, 2, 3].map((k) => { const c = clean.charCodeAt(i + k); return c === 61 ? 0 : c < 128 ? BASE64_INDEX[c]! : -1; });
    if (v.some((x) => x < 0)) throw new Error('INVALID_BASE64');
    const n = (v[0]! << 18) | (v[1]! << 12) | (v[2]! << 6) | v[3]!;
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

// ── Encoding ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** One manipulator save (the deprecated `manipulateAsync` shape), with the saved bytes as base64. */
export type Manipulate = (uri: string, actions: { resize: { width?: number; height?: number } }[],
  options: { compress: number; format: 'jpeg'; base64: true }) => Promise<{ uri: string; width: number; height: number; base64?: string }>;

/**
 * One picked image as an upright baseline JPEG of at most 2048 px and 2 MiB - 48 KiB without personal metadata: at the
 * planned size from the best quality down, then smaller (by 0.85) down to 1024 px. The resize names the long side only
 * (the proportions are kept); when the output is still longer than 2048 px (a size reported before the orientation),
 * the other side is named. Throws `LibraryEncodeError`. The URI is pinned for `uploadPhotoSet`.
 */
export async function encodeLibraryPhoto(asset: { uri: string; width: number; height: number; assetId?: string | null }, manipulate: Manipulate): Promise<LibraryPhoto> {
  let size = planLibrarySize(asset);
  let byWidth = asset.width >= asset.height;
  let swapped = false;
  for (;;) {
    let retry = false;
    for (const quality of LIBRARY_PHOTO_QUALITIES) {
      const long = Math.max(size.width, size.height);
      const resize = Math.max(asset.width, asset.height) > long ? [{ resize: byWidth ? { width: long } : { height: long } }] : [];
      let out: Awaited<ReturnType<Manipulate>>;
      try { out = await manipulate(asset.uri, resize, { compress: quality, format: 'jpeg', base64: true }); }
      catch { throw new LibraryEncodeError('UNREADABLE'); }
      if (typeof out.base64 !== 'string' || out.base64.length === 0 || typeof out.uri !== 'string') throw new LibraryEncodeError('UNREADABLE');
      if (Math.max(out.width, out.height) > LIBRARY_PHOTO_EDGE) {
        if (swapped) throw new LibraryEncodeError('UNREADABLE');
        swapped = true; byWidth = !byWidth; retry = true;
        break;
      }
      let head: Uint8Array;
      try { head = base64Head(out.base64); } catch { throw new LibraryEncodeError('NOT_JPEG'); }
      const kind = jpegKind(head);
      if (kind === null) throw new LibraryEncodeError('NOT_JPEG');
      if (kind !== 'baseline') throw new LibraryEncodeError('NOT_BASELINE');
      if (jpegHasPersonalMetadata(head)) throw new LibraryEncodeError('METADATA');
      const bytes = base64ByteLength(out.base64);
      if (bytes <= LIBRARY_PHOTO_MAX_BYTES) {
        // Nothing after the image's end (an appended MPF image or another trailer would carry data the head does not show).
        let whole: Uint8Array;
        try { whole = base64ToBytes(out.base64); } catch { throw new LibraryEncodeError('NOT_JPEG'); }
        if (!jpegEndsAtFirstEoi(whole)) throw new LibraryEncodeError('METADATA');
        libraryUris.add(out.uri);
        return { uri: out.uri, width: out.width, height: out.height, bytes, assetId: asset.assetId ?? null };
      }
    }
    if (retry) continue;
    const next = Math.floor(Math.max(size.width, size.height) * LIBRARY_PHOTO_SHRINK);
    if (next < LIBRARY_PHOTO_MIN_EDGE) throw new LibraryEncodeError('TOO_LARGE');
    size = planLibrarySize(asset, next);
  }
}

// ── Picking ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type LibraryPickResult =
  /** `failed`: one reason per picked item that could not be kept (`NOT_IMAGE` for a video), in the order picked. */
  | { kind: 'picked'; photos: LibraryPhoto[]; failed: (LibraryEncodeFailure | 'NOT_IMAGE')[] }
  | { kind: 'cancelled' }
  /** No picker in this build, or the picker could not be opened (nothing added). */
  | { kind: 'unavailable' };

/**
 * Opens the photo picker for up to `limit` images (ordered multiple selection) and encodes them one at a time (a 48 MP
 * decode is large). An image whose `assetId` is in `known` (already a tile) or picked twice is skipped. `failed` holds
 * the reason of each item that could not be kept; the others are returned in the order picked.
 */
export async function pickLibraryPhotos(limit: number, known: ReadonlySet<string> = new Set()): Promise<LibraryPickResult> {
  if (!libraryPhotosAvailable() || !(limit >= 1)) return { kind: 'unavailable' };
  let picker: typeof ImagePicker;
  let manipulator: typeof ImageManipulatorModule;
  try {
    // Required here, not imported: see photoModulesPresent.
    /* eslint-disable @typescript-eslint/no-require-imports */
    picker = require('expo-image-picker') as typeof ImagePicker;
    manipulator = require('expo-image-manipulator') as typeof ImageManipulatorModule;
    /* eslint-enable @typescript-eslint/no-require-imports */
  } catch { return { kind: 'unavailable' }; }
  let result: ImagePicker.ImagePickerResult;
  try {
    result = await picker.launchImageLibraryAsync({
      mediaTypes: ['images'], allowsMultipleSelection: true, orderedSelection: true, selectionLimit: Math.min(limit, LIBRARY_PHOTO_MAX),
      allowsEditing: false, exif: false, quality: 1,
    });
  } catch { return { kind: 'unavailable' }; }
  if (result.canceled || !result.assets || result.assets.length === 0) return { kind: 'cancelled' };
  const seen = new Set(known);
  const manipulate: Manipulate = (uri, actions, options) =>
    manipulator.manipulateAsync(uri, actions, { ...options, format: manipulator.SaveFormat.JPEG });
  const photos: LibraryPhoto[] = [];
  const failed: (LibraryEncodeFailure | 'NOT_IMAGE')[] = [];
  for (const asset of result.assets.slice(0, limit)) {
    if (asset.type && asset.type !== 'image') { failed.push('NOT_IMAGE'); continue; }
    const assetId = asset.assetId ?? null;
    if (assetId && seen.has(assetId)) continue;
    try {
      photos.push(await encodeLibraryPhoto({ uri: asset.uri, width: asset.width, height: asset.height, assetId }, manipulate));
      if (assetId) seen.add(assetId);
    } catch (error) { failed.push(error instanceof LibraryEncodeError ? error.reason : 'UNREADABLE'); }
  }
  return { kind: 'picked', photos, failed };
}

// ── Plain camera photos (OC-28 §13) ────────────────────────────────────────────────────────────────────────────────

export type CameraTakeResult =
  | { kind: 'taken'; photo: LibraryPhoto }
  | { kind: 'cancelled' }
  /** The camera permission is not granted (asked once by iOS; after a refusal only Settings can change it). */
  | { kind: 'denied' }
  /** No picker in this build, or the camera could not be opened (nothing added). */
  | { kind: 'unavailable' }
  /** The photo was taken but could not be kept (the same reasons as a library photo). */
  | { kind: 'failed'; reason: LibraryEncodeFailure };

/**
 * OC-28 §13: one plain still from the iPhone camera (`launchCameraAsync`, no AR, any iPhone, LiDAR or not), kept exactly
 * as a library photo: re-encoded by the manipulator to an upright baseline JPEG of at most 2048 px and 2 MiB - 48 KiB,
 * the saved bytes checked for personal metadata, and the URI pinned for `uploadPhotoSet` (`encodeLibraryPhoto`). The
 * camera's own file is only the manipulator's input. The permission is asked first: the native `launchCameraAsync`
 * refuses without it (`NSCameraUsageDescription` is in `app.config.ts`; images need no microphone).
 */
export async function takeCameraPhoto(): Promise<CameraTakeResult> {
  if (!libraryPhotosAvailable() || !cameraDevicePresent()) return { kind: 'unavailable' };
  let picker: typeof ImagePicker;
  let manipulator: typeof ImageManipulatorModule;
  try {
    // Required here, not imported: see photoModulesPresent.
    /* eslint-disable @typescript-eslint/no-require-imports */
    picker = require('expo-image-picker') as typeof ImagePicker;
    manipulator = require('expo-image-manipulator') as typeof ImageManipulatorModule;
    /* eslint-enable @typescript-eslint/no-require-imports */
  } catch { return { kind: 'unavailable' }; }
  try {
    const permission = await picker.requestCameraPermissionsAsync();
    if (!permission.granted) return { kind: 'denied' };
  } catch { return { kind: 'unavailable' }; }
  let result: ImagePicker.ImagePickerResult;
  try {
    result = await picker.launchCameraAsync({ mediaTypes: ['images'], allowsEditing: false, exif: false, quality: 1 });
  } catch { return { kind: 'unavailable' }; }
  const asset = result.canceled ? undefined : result.assets?.[0];
  if (!asset) return { kind: 'cancelled' };
  if (asset.type && asset.type !== 'image') return { kind: 'failed', reason: 'UNREADABLE' };
  const manipulate: Manipulate = (uri, actions, options) =>
    manipulator.manipulateAsync(uri, actions, { ...options, format: manipulator.SaveFormat.JPEG });
  try {
    return { kind: 'taken', photo: await encodeLibraryPhoto({ uri: asset.uri, width: asset.width, height: asset.height, assetId: null }, manipulate) };
  } catch (error) { return { kind: 'failed', reason: error instanceof LibraryEncodeError ? error.reason : 'UNREADABLE' }; }
}

/**
 * Review M4: a real iPhone, not the iOS Simulator, where `launchCameraAsync` sets `UIImagePickerController.sourceType =
 * .camera` without checking it and throws a native exception. `expo-device` is not a dependency (adding it needs a native
 * build), so the existing check is used: `KeyifCapabilities.isARSupported()` (`ARWorldTrackingConfiguration.isSupported`)
 * is false on the Simulator and true on every iPhone that runs iOS 17 (the app's deployment target; A12 and later).
 */
export function cameraDevicePresent(): boolean {
  try {
    const mod = requireOptionalNativeModule<{ isARSupported?: () => boolean }>('KeyifCapabilities');
    return typeof mod?.isARSupported === 'function' && mod.isARSupported() === true;
  } catch { return false; }
}

/**
 * OC-28 §13: "Fotoğraf çek" (plain camera stills through the slots) is offered where "Galeriden ekle" is: the picker and
 * manipulator modules (iOS only), a real device (not the Simulator), the library sentences, and its own sentences released
 * (`objectCapture.cameraStills`, held) or the test build.
 */
export function cameraStillsShown(): boolean {
  return (PRODUCT_PHOTO_CAMERA_SENTENCES_RELEASED || productDepthCaptureEnabled())
    && (PRODUCT_PHOTO_LIBRARY_SENTENCES_RELEASED || productDepthCaptureEnabled()) && libraryPhotosAvailable() && cameraDevicePresent();
}

// ── Library-only sets (OC-28 §8) ───────────────────────────────────────────────────────────────────────────────────

/** A random v4 UUID: the id of a library-only photo session (the binding store and the upload guard expect UUID ids). */
export function newLibraryId(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string; getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID().toLowerCase();
  const bytes = new Uint8Array(16);
  if (typeof cryptoApi?.getRandomValues === 'function') cryptoApi.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * OC-28 §8.3: what a library-only grid may send to a product's set, mirroring the web's `use` (`VendorPhotoModelPage`):
 * no set → create; a set → replace always, append only while no run uses it (no run, or one that cannot be cancelled) and
 * the set has room (fewer than 12 photos).
 * A run that works, is in review or is idle (a web "round") blocks append on the phone (it does not read the run's limits).
 */
export type LibrarySetMode = { kind: 'create' } | { kind: 'existing'; stored: number; canAppend: boolean };
export function librarySetMode(set: { photoCount: number } | null, run: { canCancel: boolean } | null): LibrarySetMode {
  if (!set) return { kind: 'create' };
  return { kind: 'existing', stored: set.photoCount, canAppend: (!run || !run.canCancel) && set.photoCount < PHOTO_UPLOAD_MAX };
}

// ── Reach (OC-28 §11) ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * OC-28 §11 (owner, 2026-12-20: LiDAR no longer matters, the vendor types the size): the library-only path's own gate, on
 * any iPhone with the picker and manipulator modules, LiDAR or not. As the guided entry otherwise: a guided build, an
 * approved vendor, the vendor build's capture sentences released, and the library sentences released (the test build
 * shows it anyway). Android stays out (`photoModulesPresent` is iOS-only; nothing is verified there).
 */
export function libraryEntryShown(status: string | undefined): boolean {
  const build = guidedCaptureBuild();
  return build !== null && status === 'APPROVED' && (build === 'test' || PRODUCT_PHOTO_CAPTURE_SENTENCES_RELEASED)
    && (build === 'test' || PRODUCT_PHOTO_LIBRARY_SENTENCES_RELEASED) && libraryPhotosAvailable();
}

/** The guided screen's entry and route: the camera capture (a LiDAR iPhone) or, without it, the library-only path. */
export function photoEntryShown(status: string | undefined): boolean {
  return guidedEntryShown(status) || libraryEntryShown(status);
}

/**
 * OC-28 §11.7: the entry's title and hint on a phone that has only the library path. The approved vendor title and hint
 * ("Ürünü çek, 3B modelini oluştur" / "Ürününü telefonla çek; …") speak of shooting, which a phone without the guided
 * capture and without "Fotoğraf çek" cannot do; there `objectCapture.libraryEntry` is shown instead, once its sentences
 * are released (held) or in the test build. `libraryOnly`: the camera capture is not offered and the library path is.
 */
export function libraryEntryWording(libraryOnly: boolean): boolean {
  return libraryOnly && !cameraStillsShown() && (PRODUCT_PHOTO_LIBRARY_ENTRY_SENTENCES_RELEASED || productDepthCaptureEnabled());
}

/** The VendorOverview side of `libraryEntryWording`: the library-only gate without the guided capture's. */
export function libraryOnlyEntry(status: string | undefined): boolean {
  return !guidedEntryShown(status) && libraryEntryShown(status);
}
