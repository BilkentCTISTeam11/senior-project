/**
 * CV3-09h — the storage tool's one preview plan, shared by the sheet's summary and the 3D ghost (the storage counterpart of
 * `kitchenPreview.ts`): computed once per draft and scene, frozen while a drag is in progress.
 */
import { sceneWithPlan, type StoragePlan, type StoragePlanRefusal } from '@keyif/scene-engine';
import type { PlacedItem, SceneDocument } from '@keyif/scene-schema';
import { dimsOf, type EditorState } from './editor.store';

export interface StoragePreview {
  plan: StoragePlan | StoragePlanRefusal;
  /** The planned members with their derived poses (storage runs are floor runs: all `BASE`; `WALL` stays empty for the shared ghost). */
  items: { BASE: PlacedItem[]; WALL: PlacedItem[] };
}

type Inputs = Pick<EditorState, 'storageDraft' | 'scene' | 'room' | 'templates' | 'products' | 'storageCatalog' | 'dragging' | 'previewStorage'>;
let last: { draft: unknown; scene: SceneDocument | null; room: unknown; templates: unknown; products: unknown; value: StoragePreview } | null = null;
/** Counts the plans computed (tests: a drag never replans). */
export const storagePreviewComputations = { count: 0 };

export function selectStoragePreview(s: Inputs): StoragePreview | null {
  const draft = s.storageDraft;
  if (!draft?.picks.length || s.storageCatalog.status !== 'ready' || !s.room || !s.scene) return null;
  if (last && last.draft === draft && (s.dragging || (last.scene === s.scene && last.room === s.room && last.templates === s.templates && last.products === s.products)))
    return last.value;
  storagePreviewComputations.count++;
  const plan = s.previewStorage(draft);
  const items: StoragePreview['items'] = { BASE: [], WALL: [] };
  if (!('refused' in plan)) {
    const next = sceneWithPlan(s.room, s.scene, plan.runs, plan.members, s.templates, dimsOf(s.products));
    const planned = new Set(plan.members.map((m) => m.id));
    for (const i of next.items) if (planned.has(i.id) && i.config) items.BASE.push(i);
  }
  const value = { plan, items };
  last = { draft, scene: s.scene, room: s.room, templates: s.templates, products: s.products, value };
  return value;
}
