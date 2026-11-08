import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { useSession } from '../auth/session';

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
}
function native() {
  return Platform.OS === 'ios'
    ? requireOptionalNativeModule<ObjectCropsModule>('KeyifCapabilities')
    : null;
}
export function objectCropStats(ownerKey: string, scanId: string): Promise<ObjectCropStats | null> {
  return native()?.objectCropStats?.(ownerKey, scanId) ?? Promise.resolve(null);
}
export async function deleteObjectCrops(ownerKey: string): Promise<void> {
  await native()?.deleteObjectCrops?.(ownerKey);
}

// Sign-out and account switches clear the previous owner's sidecars; token refreshes keep the same id.
useSession.subscribe((state, previous) => {
  const owner = previous.principal?.id;
  if (owner && state.principal?.id !== owner) void deleteObjectCrops(owner).catch(() => {});
});
