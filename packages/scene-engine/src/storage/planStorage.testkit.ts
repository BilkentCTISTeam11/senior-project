/** Test-only (CV3-09d): run `planStorage` on the storage test catalogue and validate the planned scene. */
import { emptyScene, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { sceneWithPlan } from '../runs/plan';
import { validateScene, type ProductDims } from '../validation';
import { planStorage, type StoragePlan, type StoragePlanOptions, type StoragePlanRefusal, type StoragePlanRequest, type StoragePreset } from './plan';
import { STORAGE_CATALOG, storageDims } from './storageRuns.testkit';

export const PRESET_TEMPLATES: Record<StoragePreset, StoragePlanRequest['templates']> = {
  HINGED: { main: 'wardrobe', filler: 'filler', corner: 'corner' },
  SLIDING: { main: 'sliding', filler: 'filler' },
  TV: { main: 'tv' },
};
export const requestOf = (preset: StoragePreset, picks: StoragePlanRequest['picks'], extra: Partial<StoragePlanRequest> = {}): StoragePlanRequest => ({
  preset, templates: PRESET_TEMPLATES[preset], picks, ...extra,
});
export const sceneFor = (room: RoomDocument, items: SceneDocument['items'] = []): SceneDocument => ({ ...emptyScene('room'), items, kitchenRuns: [] });

export function planOf(room: RoomDocument, req: StoragePlanRequest, scene = sceneFor(room), options: StoragePlanOptions = {}): StoragePlan | StoragePlanRefusal {
  return planStorage(room, scene, STORAGE_CATALOG, req, { dims: storageDims, ...options });
}
export function okPlan(result: StoragePlan | StoragePlanRefusal): StoragePlan {
  if ('refused' in result) throw new Error(`refused: ${JSON.stringify(result)}`);
  return result;
}
export const planIssues = (room: RoomDocument, plan: StoragePlan, scene = sceneFor(room), dims: ReadonlyMap<string, ProductDims> = storageDims) =>
  validateScene(room, sceneWithPlan(room, scene, plan.runs, plan.members, STORAGE_CATALOG, dims), dims, { skipWalkway: true, templates: STORAGE_CATALOG }).issues;
