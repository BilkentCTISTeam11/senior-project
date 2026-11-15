import { requireOptionalNativeModule } from 'expo';
import type { Me } from '@keyif/api-client';
import { Platform } from 'react-native';
import { client } from '../api/client';
import { fetchWithoutNativeCacheBuster } from '../api/nativeFetch';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { API_URL } from '../config';
import { consentCurrent } from './detectorConsent';
import { objectCropStats } from './objectCrops';
import type { CaptureFrame } from './types';

/**
 * M9-1b3: uploads the object crops of a saved room to the private store (test accounts behind ROOM_DETECTOR only, CON-12
 * exception). It is a separate path from the raw scan: no raw-scan payload, share or upload builder knows about it. It runs
 * after the room save succeeded, never throws, never blocks the save, and keeps the local crops (they follow the raw scan's
 * own retention). Retries are in process (3 attempts per request); a killed app does not resume.
 */
export interface GenUploadResult {
  /** `network`: not on an unmetered Wi-Fi path, the GEN pass did not start. `consent`: OBJECT_PHOTOS_GEN is not current. */
  skipped: 'network' | 'owner' | 'consent' | null;
  uploaded: number;
  /** Views the server already held with the same sha256 (a resumed upload). */
  unchanged: number;
  failed: number;
}
export interface CropUploadResult {
  skipped: 'off' | 'unsupported' | 'none' | 'owner' | null;
  uploaded: number;
  failed: number;
  /** Present only when the manifest holds generation views. */
  gen?: GenUploadResult;
}
interface CropFile {
  kind: 'MATCH' | 'GEN';
  objectId: string;
  index: number;
  file: string;
  /** MATCH: the 45-degree bin 0-7; GEN: the 90-degree quadrant 0-3 (sent as `X-Crop-Azimuth-Bin`). */
  azimuthBin: number;
  meta: Record<string, unknown>;
}
interface ReadCrop {
  base64: string;
  sha256: string;
  bytes: number;
}
interface CropReadModule {
  readObjectCrop?: (ownerKey: string, scanId: string, file: string) => Promise<ReadCrop>;
  isOnWifi?: () => Promise<boolean>;
}
export interface CropUploadDeps {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  put: (roomId: string, crop: CropFile, bytes: Uint8Array) => Promise<{ status: number; code?: string; unchanged?: boolean }>;
  manifest: (roomId: string, body: ManifestBody) => Promise<void>;
  read: (ownerKey: string, scanId: string, file: string) => Promise<ReadCrop | null>;
  owner: () => string | undefined;
  /** MATCH photos: the account is flagged and OBJECT_PHOTOS is current (M9-3c). */
  flagged: () => boolean;
  /** GEN views: OBJECT_PHOTOS_GEN is current (M9-3c). Absent = allowed (the MATCH check already ran). */
  genAllowed?: () => boolean;
  /** GEN photos go on Wi-Fi only. true / false, or null when the device cannot tell (the pass then runs). Absent = null. */
  wifi?: () => Promise<boolean | null>;
}
export interface ManifestBody {
  objects: { objectRef: string; crops: { kind?: 'MATCH' | 'GEN'; index: number; meta: Record<string, unknown> }[] }[];
}

const ATTEMPTS = 3;
const BACKOFF_MS = [1000, 3000];
const FILE = /^([0-9A-Fa-f-]{36})\/([0-7])\.jpg$/;
const GEN_FILE = /^([0-9A-Fa-f-]{36})\/gen-([0-3])\.jpg$/;
const GEN_PARALLEL = 3;
const GEN_PER_OBJECT = 4;

/**
 * Pairs each RoomPlan object id kept in the saved room with the id the server gave that object. The server assigns new
 * ids on create and keeps the order, so `sent[i]` is `saved[i]`. Any count or category mismatch pairs nothing: crops
 * are then not uploaded rather than attached to the wrong object.
 */
export function pairSavedObjects(
  sent: readonly { sourceId?: string | null; category: string }[],
  document: unknown,
): Map<string, string> {
  const pairs = new Map<string, string>();
  const saved = (document as { capturedObjects?: unknown } | null | undefined)?.capturedObjects;
  if (!Array.isArray(saved) || saved.length !== sent.length) return pairs;
  for (let i = 0; i < sent.length; i++) {
    const object = saved[i] as { id?: unknown; category?: unknown } | null;
    if (typeof object?.id !== 'string' || object.category !== sent[i]!.category) return new Map();
  }
  sent.forEach((object, i) => { if (object.sourceId) pairs.set(object.sourceId.toLowerCase(), (saved[i] as { id: string }).id.toLowerCase()); });
  return pairs;
}

/**
 * The crops of the manifest that belong to the objects kept in the saved room. `kept` maps the RoomPlan id (the local
 * crop folder, compared case-insensitively) to the saved room object id, which is the id the crops are uploaded under.
 */
/**
 * A manifest row is kept by `sourceId` ("det:<clusterId>" for a detector cluster) or, without one, by its RoomPlan id.
 * Both are compared lower-case against the keys of `pairSavedObjects`.
 */
function keptId(object: { objectId?: unknown; sourceId?: unknown } | null | undefined, kept: ReadonlyMap<string, string>): string | undefined {
  const key = typeof object?.sourceId === 'string' ? object.sourceId : object?.objectId;
  return typeof key === 'string' ? kept.get(key.toLowerCase()) : undefined;
}

export function cropFiles(manifest: unknown, kept: ReadonlyMap<string, string>): CropFile[] {
  const objects = (manifest as { objects?: unknown } | null)?.objects;
  if (!Array.isArray(objects)) return [];
  const files: CropFile[] = [];
  for (const object of objects as { objectId?: unknown; crops?: unknown; lane?: unknown }[]) {
    // M9-1f: a surface-lane row (a suggestion with no box) never uploads, saved or not; B1 lifts this for its placed items.
    if (object?.lane) continue;
    const savedId = keptId(object, kept);
    if (!savedId || !Array.isArray(object.crops)) continue;
    for (const crop of object.crops as Record<string, unknown>[]) {
      // A thumbnail-only crop (96-159 px) is never a matcher input.
      if (crop?.thumbOnly === true) continue;
      const match = typeof crop?.file === 'string' ? FILE.exec(crop.file) : null;
      const bin = crop?.azimuthBin;
      if (!match || match[1]!.toLowerCase() !== (object.objectId as string).toLowerCase() || typeof bin !== 'number' || !Number.isInteger(bin) || bin < 0 || bin > 7) continue;
      const { file: _file, ...meta } = crop;
      files.push({ kind: 'MATCH', objectId: savedId, index: Number(match[2]), file: crop.file as string, azimuthBin: bin, meta });
    }
  }
  return files;
}

/**
 * The generation views of the manifest that belong to kept objects (at most 4 per object), uploaded under the saved object
 * id. Each view's metadata gets the room `frame` (ARKit world -> room) so the Mac can place the camera in room coordinates.
 */
export function genFiles(manifest: unknown, kept: ReadonlyMap<string, string>, frame?: CaptureFrame): CropFile[] {
  const objects = (manifest as { objects?: unknown } | null)?.objects;
  if (!Array.isArray(objects)) return [];
  const files: CropFile[] = [];
  for (const object of objects as { objectId?: unknown; sourceId?: unknown; gen?: unknown; lane?: unknown }[]) {
    if (object?.lane) continue;
    const savedId = keptId(object, kept);
    if (!savedId || typeof object.objectId !== 'string' || !Array.isArray(object.gen)) continue;
    const seen = new Set<number>();
    for (const view of object.gen as Record<string, unknown>[]) {
      const match = typeof view?.file === 'string' ? GEN_FILE.exec(view.file) : null;
      const quadrant = view?.quadrant;
      const index = match ? Number(match[2]) : -1;
      if (!match || match[1]!.toLowerCase() !== object.objectId.toLowerCase() || seen.has(index) || seen.size >= GEN_PER_OBJECT
        || typeof quadrant !== 'number' || !Number.isInteger(quadrant) || quadrant < 0 || quadrant > 3) continue;
      seen.add(index);
      const { file: _file, index: _index, ...meta } = view;
      files.push({ kind: 'GEN', objectId: savedId, index, file: view.file as string, azimuthBin: quadrant, meta: { ...meta, ...(frame ? { frame } : {}) } });
    }
  }
  return files;
}

function decode(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

const defaultDeps: CropUploadDeps = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  async put(roomId, crop, bytes) {
    const token = await useSession.getState().getValidAccessToken();
    if (!token) return { status: 401 };
    const route = crop.kind === 'GEN' ? `gen/${crop.index}` : String(crop.index);
    const url = `${API_URL.replace(/\/api\/v1\/?$/, '')}/api/v1/capture/rooms/${roomId}/object-crops/${crop.objectId}/${route}`;
    const response = await fetchWithoutNativeCacheBuster(url, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/jpeg', 'X-Crop-Azimuth-Bin': String(crop.azimuthBin) },
      body: bytes as unknown as BodyInit,
    });
    const body: { code?: string; status?: string } | null = await response.json().catch(() => null);
    return { status: response.status, code: body?.code, unchanged: body?.status === 'unchanged' };
  },
  async manifest(roomId, body) {
    // GEN entries carry `kind`; the generated client type may predate it.
    await client.PUT('/api/v1/capture/rooms/{roomId}/object-crops/manifest', { params: { path: { roomId } }, body: body as never });
  },
  async read(ownerKey, scanId, file) {
    const native = Platform.OS === 'ios' ? requireOptionalNativeModule<CropReadModule>('KeyifCapabilities') : null;
    return (await native?.readObjectCrop?.(ownerKey, scanId, file)) ?? null;
  },
  owner: () => useSession.getState().principal?.id,
  flagged: () => consentCurrent(queryClient.getQueryData<Me>(['me']), 'OBJECT_PHOTOS'),
  genAllowed: () => consentCurrent(queryClient.getQueryData<Me>(['me']), 'OBJECT_PHOTOS_GEN'),
  async wifi() {
    const native = Platform.OS === 'ios' ? requireOptionalNativeModule<CropReadModule>('KeyifCapabilities') : null;
    // A probe that fails is not Wi-Fi (GEN photos are large; never fall back to cellular). No native module: nothing to upload anyway.
    return native?.isOnWifi ? await native.isOnWifi().catch(() => false) : null;
  },
};

export async function uploadObjectCrops(
  job: { roomId: string; rawScanId: string | null; ownerKey: string; keptObjects: ReadonlyMap<string, string>; frame?: CaptureFrame },
  deps: CropUploadDeps = defaultDeps,
): Promise<CropUploadResult> {
  const result: CropUploadResult = { skipped: null, uploaded: 0, failed: 0 };
  try {
    if (!job.rawScanId) return { ...result, skipped: 'none' };
    if (!deps.flagged()) return { ...result, skipped: 'off' };
    const stats = await objectCropStats(job.ownerKey, job.rawScanId);
    if (!stats) return { ...result, skipped: 'unsupported' };
    const files = cropFiles(stats.manifest, job.keptObjects);
    const views = genFiles(stats.manifest, job.keptObjects, job.frame);
    if (!files.length && !views.length) return { ...result, skipped: 'none' };
    const stored: CropFile[] = [];
    for (const crop of files) {
      // Sign-out or an account switch stops the upload; the sidecar is removed by the session subscription.
      if (deps.owner() !== job.ownerKey) return { ...result, skipped: 'owner' };
      // A withdrawal during the pass stops it at once (the server refuses too).
      if (!deps.flagged()) return { ...result, skipped: 'off' };
      const read = await deps.read(job.ownerKey, job.rawScanId, crop.file).catch(() => null);
      if (!read) { result.failed++; continue; }
      let done = false;
      for (let attempt = 0; attempt < ATTEMPTS && !done; attempt++) {
        if (attempt > 0) await deps.sleep(BACKOFF_MS[attempt - 1]!);
        // Right before every send (after the read and the backoff): the person may have signed out, switched account or withdrawn meanwhile.
        if (deps.owner() !== job.ownerKey) return { ...result, skipped: 'owner' };
        if (!deps.flagged()) return { ...result, skipped: 'off' };
        const answer = await deps.put(job.roomId, crop, decode(read.base64)).catch(() => ({ status: 0 }) as { status: number; code?: string });
        if (answer.status === 200) { done = true; break; }
        // The flag, the plan or the room is gone, or the session ended: nothing more to upload.
        if (answer.status === 401 || answer.status === 404) { result.failed += files.length - result.uploaded; return result; }
        if (answer.status >= 400 && answer.status < 500 && answer.status !== 429) break; // a bad crop: do not retry
      }
      if (done) { result.uploaded++; stored.push(crop); } else result.failed++;
    }
    // The manifest names photos the server holds; it is not sent for another account or after a withdrawal.
    if (stored.length && deps.owner() === job.ownerKey && deps.flagged()) {
      const byObject = new Map<string, { index: number; meta: Record<string, unknown> }[]>();
      for (const crop of stored) byObject.set(crop.objectId, [...(byObject.get(crop.objectId) ?? []), { index: crop.index, meta: crop.meta }]);
      await deps.manifest(job.roomId, { objects: [...byObject].map(([objectRef, crops]) => ({ objectRef, crops })) }).catch(() => {});
    }
    // The GEN pass is separate and comes after MATCH; whatever it does never changes the MATCH result above.
    if (views.length) result.gen = deps.genAllowed?.() === false ? { skipped: 'consent', uploaded: 0, unchanged: 0, failed: 0 } : await uploadGenViews(job, views, deps);
  } catch {
    // Best effort: a failure here never reaches the save.
  }
  return result;
}


/**
 * M9-1c2-a: the generation views, 3 in parallel, Wi-Fi only. Resumable by construction: a PUT of bytes the server already
 * holds (same sha256) answers `unchanged`, so running the pass again after an interruption only sends what is missing.
 */
async function uploadGenViews(
  job: { roomId: string; rawScanId: string | null; ownerKey: string },
  views: CropFile[],
  deps: CropUploadDeps,
): Promise<GenUploadResult> {
  const gen: GenUploadResult = { skipped: null, uploaded: 0, unchanged: 0, failed: 0 };
  const wifi = await (deps.wifi?.() ?? Promise.resolve(null)).catch(() => null);
  if (wifi === false) return { ...gen, skipped: 'network' };
  const stored: CropFile[] = [];
  let stop = false;
  let next = 0;
  const work = async () => {
    while (!stop && next < views.length) {
      const crop = views[next++]!;
      if (deps.owner() !== job.ownerKey) { gen.skipped = 'owner'; stop = true; return; }
      if (deps.genAllowed?.() === false) { gen.skipped = 'consent'; stop = true; return; }
      const read = await deps.read(job.ownerKey, job.rawScanId!, crop.file).catch(() => null);
      if (!read) { gen.failed++; continue; }
      let done = false;
      for (let attempt = 0; attempt < ATTEMPTS && !done && !stop; attempt++) {
        if (attempt > 0) await deps.sleep(BACKOFF_MS[attempt - 1]!);
        // A sign-out or account switch during the backoff must not send one more photo under the new session.
        if (deps.owner() !== job.ownerKey) { gen.skipped = 'owner'; stop = true; break; }
        if (deps.genAllowed?.() === false) { gen.skipped = 'consent'; stop = true; break; }
        const answer = await deps.put(job.roomId, crop, decode(read.base64)).catch(() => ({ status: 0 }) as { status: number; code?: string; unchanged?: boolean });
        if (answer.status === 200) { done = true; if (answer.unchanged) gen.unchanged++; else gen.uploaded++; break; }
        if (answer.status === 401 || answer.status === 404) { stop = true; break; }
        if (answer.status >= 400 && answer.status < 500 && answer.status !== 429) break; // a bad view: do not retry
      }
      if (done) stored.push(crop); else gen.failed++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(GEN_PARALLEL, views.length) }, work));
  if (stored.length && deps.owner() === job.ownerKey && deps.genAllowed?.() !== false) {
    const byObject = new Map<string, { kind: 'GEN'; index: number; meta: Record<string, unknown> }[]>();
    for (const crop of stored) byObject.set(crop.objectId, [...(byObject.get(crop.objectId) ?? []), { kind: 'GEN', index: crop.index, meta: crop.meta }]);
    await deps.manifest(job.roomId, { objects: [...byObject].map(([objectRef, crops]) => ({ objectRef, crops })) }).catch(() => {});
  }
  return gen;
}
