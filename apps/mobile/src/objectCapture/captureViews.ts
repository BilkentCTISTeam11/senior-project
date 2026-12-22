import AsyncStorage from '@react-native-async-storage/async-storage';
import { CAPTURE_PHOTO_SLOT_CHOICES } from '@keyif/scene-schema';
import { API_URL } from '../config';
import type { ViewSlot } from './views';

/**
 * OC-40 (docs/tasks/capture/OC-40-free-capture.md §3): the view each photo of a capture shows, as the capture (or the
 * vendor in it) decided. The manifest has no name for a diagonal, and a later session cannot find the view again once the
 * product was turned, so it is kept on the phone, one AsyncStorage entry per capture. Null: nobody could tell. Reads never
 * throw; a lost entry only means the grid starts without those labels.
 */
export const CAPTURE_VIEWS_KEY = 'oc40.captureViews.v1';
export type CaptureViews = Map<number, ViewSlot | null>;
export const captureViewsKey = (ownerKey: string, captureId: string): string => `${CAPTURE_VIEWS_KEY}:${API_URL.replace(/\/$/, '')}:${ownerKey}:${captureId}`;

export async function readCaptureViews(ownerKey: string, captureId: string): Promise<CaptureViews> {
  const views: CaptureViews = new Map();
  try {
    const parsed: unknown = JSON.parse((await AsyncStorage.getItem(captureViewsKey(ownerKey, captureId))) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return views;
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const index = Number(key);
      if (!Number.isInteger(index) || index < 0) continue;
      if (value === null) views.set(index, null);
      else if ((CAPTURE_PHOTO_SLOT_CHOICES as readonly unknown[]).includes(value)) views.set(index, value as ViewSlot);
    }
  } catch { /* the grid starts without them */ }
  return views;
}

/** How many AI calls the capture made so far (kept beside its views, so that a resume does not start the bound again). */
export async function readCaptureAiCalls(ownerKey: string, captureId: string): Promise<number> {
  try {
    const parsed = JSON.parse((await AsyncStorage.getItem(captureViewsKey(ownerKey, captureId))) ?? '{}') as { aiCalls?: unknown } | null;
    return Number.isInteger(parsed?.aiCalls) && (parsed!.aiCalls as number) > 0 ? parsed!.aiCalls as number : 0;
  } catch { return 0; }
}

export async function saveCaptureViews(ownerKey: string, captureId: string, views: ReadonlyMap<number, ViewSlot | null>, aiCalls = 0): Promise<void> {
  await AsyncStorage.setItem(captureViewsKey(ownerKey, captureId), JSON.stringify({ ...Object.fromEntries(views), ...(aiCalls > 0 ? { aiCalls } : {}) })).catch(() => undefined);
}

export async function removeCaptureViews(ownerKey: string, captureId: string): Promise<void> {
  await AsyncStorage.removeItem(captureViewsKey(ownerKey, captureId)).catch(() => undefined);
}
