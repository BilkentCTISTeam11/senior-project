import { requireOptionalNativeModule } from 'expo';
import type { Me } from '@keyif/api-client';
import { Platform } from 'react-native';
import { client } from '../api/client';
import { fetchWithoutNativeCacheBuster } from '../api/nativeFetch';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { API_URL } from '../config';
import { objectCropStats } from './objectCrops';

/**
 * M9-1b3: uploads the object crops of a saved room to the private store (test accounts behind ROOM_DETECTOR only, CON-12
 * exception). It is a separate path from the raw scan: no raw-scan payload, share or upload builder knows about it. It runs
 * after the room save succeeded, never throws, never blocks the save, and keeps the local crops (they follow the raw scan's
 * own retention). Retries are in process (3 attempts per request); a killed app does not resume.
 */
export interface CropUploadResult {
  skipped: 'off' | 'unsupported' | 'none' | 'owner' | null;
  uploaded: number;
  failed: number;
}
interface CropFile {
  objectId: string;
  index: number;
  file: string;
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
}
export interface CropUploadDeps {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  put: (roomId: string, crop: CropFile, bytes: Uint8Array) => Promise<{ status: number; code?: string }>;
  manifest: (roomId: string, body: { objects: { objectRef: string; crops: { index: number; meta: Record<string, unknown> }[] }[] }) => Promise<void>;
  read: (ownerKey: string, scanId: string, file: string) => Promise<ReadCrop | null>;
  owner: () => string | undefined;
  flagged: () => boolean;
}

const ATTEMPTS = 3;
const BACKOFF_MS = [1000, 3000];
const FILE = /^([0-9A-Fa-f-]{36})\/([0-7])\.jpg$/;

export function cropsFlagged(me: Pick<Me, 'entitlements'> & { features?: readonly string[] } | undefined): boolean {
  return !!me?.features?.includes('ROOM_DETECTOR') && !!me.entitlements.captureEnabled;
}

/** The crops of the manifest that belong to the objects kept in the saved room (ids compared case-insensitively). */
export function cropFiles(manifest: unknown, keptObjectIds: readonly string[]): CropFile[] {
  const kept = new Set(keptObjectIds.map((id) => id.toLowerCase()));
  const objects = (manifest as { objects?: unknown } | null)?.objects;
  if (!Array.isArray(objects)) return [];
  const files: CropFile[] = [];
  for (const object of objects as { objectId?: unknown; crops?: unknown }[]) {
    if (typeof object?.objectId !== 'string' || !kept.has(object.objectId.toLowerCase()) || !Array.isArray(object.crops)) continue;
    for (const crop of object.crops as Record<string, unknown>[]) {
      const match = typeof crop?.file === 'string' ? FILE.exec(crop.file) : null;
      const bin = crop?.azimuthBin;
      if (!match || match[1]!.toLowerCase() !== object.objectId.toLowerCase() || typeof bin !== 'number' || !Number.isInteger(bin) || bin < 0 || bin > 7) continue;
      const { file: _file, ...meta } = crop;
      files.push({ objectId: object.objectId.toLowerCase(), index: Number(match[2]), file: crop.file as string, azimuthBin: bin, meta });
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
    const url = `${API_URL.replace(/\/api\/v1\/?$/, '')}/api/v1/capture/rooms/${roomId}/object-crops/${crop.objectId}/${crop.index}`;
    const response = await fetchWithoutNativeCacheBuster(url, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/jpeg', 'X-Crop-Azimuth-Bin': String(crop.azimuthBin) },
      body: bytes as unknown as BodyInit,
    });
    const body: { code?: string } | null = await response.json().catch(() => null);
    return { status: response.status, code: body?.code };
  },
  async manifest(roomId, body) {
    await client.PUT('/api/v1/capture/rooms/{roomId}/object-crops/manifest', { params: { path: { roomId } }, body });
  },
  async read(ownerKey, scanId, file) {
    const native = Platform.OS === 'ios' ? requireOptionalNativeModule<CropReadModule>('KeyifCapabilities') : null;
    return (await native?.readObjectCrop?.(ownerKey, scanId, file)) ?? null;
  },
  owner: () => useSession.getState().principal?.id,
  flagged: () => cropsFlagged(queryClient.getQueryData<Me>(['me'])),
};

export async function uploadObjectCrops(
  job: { roomId: string; rawScanId: string | null; ownerKey: string; keptObjectIds: readonly string[] },
  deps: CropUploadDeps = defaultDeps,
): Promise<CropUploadResult> {
  const result: CropUploadResult = { skipped: null, uploaded: 0, failed: 0 };
  try {
    if (!job.rawScanId) return { ...result, skipped: 'none' };
    if (!deps.flagged()) return { ...result, skipped: 'off' };
    const stats = await objectCropStats(job.ownerKey, job.rawScanId);
    if (!stats) return { ...result, skipped: 'unsupported' };
    const files = cropFiles(stats.manifest, job.keptObjectIds);
    if (!files.length) return { ...result, skipped: 'none' };
    const stored: CropFile[] = [];
    for (const crop of files) {
      // Sign-out or an account switch stops the upload; the sidecar is removed by the session subscription.
      if (deps.owner() !== job.ownerKey) return { ...result, skipped: 'owner' };
      const read = await deps.read(job.ownerKey, job.rawScanId, crop.file).catch(() => null);
      if (!read) { result.failed++; continue; }
      let done = false;
      for (let attempt = 0; attempt < ATTEMPTS && !done; attempt++) {
        if (attempt > 0) await deps.sleep(BACKOFF_MS[attempt - 1]!);
        const answer = await deps.put(job.roomId, crop, decode(read.base64)).catch(() => ({ status: 0 }) as { status: number; code?: string });
        if (answer.status === 200) { done = true; break; }
        // The flag, the plan or the room is gone, or the session ended: nothing more to upload.
        if (answer.status === 401 || answer.status === 404) { result.failed += files.length - result.uploaded; return result; }
        if (answer.status >= 400 && answer.status < 500 && answer.status !== 429) break; // a bad crop: do not retry
      }
      if (done) { result.uploaded++; stored.push(crop); } else result.failed++;
    }
    if (stored.length) {
      const byObject = new Map<string, { index: number; meta: Record<string, unknown> }[]>();
      for (const crop of stored) byObject.set(crop.objectId, [...(byObject.get(crop.objectId) ?? []), { index: crop.index, meta: crop.meta }]);
      await deps.manifest(job.roomId, { objects: [...byObject].map(([objectRef, crops]) => ({ objectRef, crops })) }).catch(() => {});
    }
  } catch {
    // Best effort: a failure here never reaches the save.
  }
  return result;
}

