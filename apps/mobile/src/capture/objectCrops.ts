import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import type { Me } from '@keyif/api-client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { serialized } from './serial';
import { objectPhotosGranted } from './surfaceLane';

/** M9-1b1 object-crop sidecar (test accounts behind ROOM_DETECTOR). Never part of a raw scan, its share or upload. */
export interface ObjectCropStats {
  objects: number;
  crops: number;
  bytes: number;
  manifest: unknown;
}
interface ObjectCropsModule {
  objectCropStats?: (ownerKey: string, scanId: string) => Promise<ObjectCropStats>;
  deleteObjectCrops?: (ownerKey: string) => Promise<void>;
  readObjectCrop?: (ownerKey: string, scanId: string, file: string) => Promise<{ base64: string }>;
}
function native() {
  return Platform.OS === 'ios'
    ? requireOptionalNativeModule<ObjectCropsModule>('KeyifCapabilities')
    : null;
}
export function objectCropStats(ownerKey: string, scanId: string): Promise<ObjectCropStats | null> {
  return native()?.objectCropStats?.(ownerKey, scanId) ?? Promise.resolve(null);
}
export function deleteObjectCrops(ownerKey: string): Promise<void> {
  // One removal at a time per owner (the withdrawal purge, the sweep and the post-scan clean-up can coincide).
  return serialized(`crops:${ownerKey}`, async () => { await native()?.deleteObjectCrops?.(ownerKey); });
}

/**
 * M9-1f: the thumbnail of a surface-lane class as a data URI, or null (no sidecar yet, no crop, not iOS, or OBJECT_PHOTOS no longer
 * current). `clusterIds` are the class's items, best first: the manifest is read once and the first item with a crop wins, its best-scored
 * crop. The sidecar is committed behind the encoder queues after the scan result, so the first call can find nothing; callers retry.
 * Lane thumbnails are shown on the phone only: they never upload (`cropFiles` skips lane rows).
 */
export async function readSurfaceCrop(ownerKey: string, scanId: string, clusterIds: readonly string[]): Promise<string | null> {
  try {
    // A withdrawn consent also stops showing what was already recorded (the purge itself is client-driven, M9-3c).
    if (!objectPhotosGranted(queryClient.getQueryData<Me>(['me']))) return null;
    const stats = await objectCropStats(ownerKey, scanId);
    const rows = (stats?.manifest as { objects?: unknown } | null)?.objects;
    if (!Array.isArray(rows)) return null;
    const lane = (rows as { objectId?: unknown; lane?: unknown; crops?: unknown }[]).filter((r) => r?.lane === 'surface' && typeof r.objectId === 'string');
    for (const id of clusterIds) {
      const row = lane.find((r) => (r.objectId as string).toLowerCase() === id.toLowerCase());
      const crops = Array.isArray(row?.crops) ? (row!.crops as { file?: unknown; score?: unknown }[]) : [];
      const best = crops.filter((c) => typeof c?.file === 'string').sort((a, b) => Number(b.score ?? 0) - Number(a.score ?? 0))[0];
      if (!best) continue;
      const read = await native()?.readObjectCrop?.(ownerKey, scanId, best.file as string);
      if (read?.base64) return `data:image/jpeg;base64,${read.base64}`;
    }
    return null;
  } catch {
    return null;
  }
}

// Sign-out and account switches clear the previous owner's sidecars; token refreshes keep the same id.
useSession.subscribe((state, previous) => {
  const owner = previous.principal?.id;
  if (owner && state.principal?.id !== owner) void deleteObjectCrops(owner).catch(() => {});
});
