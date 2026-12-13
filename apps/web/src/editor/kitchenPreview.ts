/**
 * CV3-05a2 review M2: the Mutfak tool's one preview plan, shared by the sheet's summary and the 3D ghost. It is computed
 * once per draft and scene (memoised on their identities) and frozen while a drag is in progress (§8 fallback 3), so
 * moving an item with the non-modal sheet open never replans the kitchen per frame.
 */
import { sceneWithPlan, type KitchenPlan, type KitchenPlanRefusal } from '@keyif/scene-engine';
import type { PlacedItem, SceneDocument } from '@keyif/scene-schema';
import { dimsOf, type EditorState } from './editor.store';

export interface KitchenPreview {
  plan: KitchenPlan | KitchenPlanRefusal;
  /** The planned members with their derived poses, by run kind (the ghost). */
  items: { BASE: PlacedItem[]; WALL: PlacedItem[] };
}

type Inputs = Pick<EditorState, 'kitchenDraft' | 'scene' | 'room' | 'templates' | 'products' | 'kitchenCatalog' | 'dragging' | 'previewKitchen'>;
let last: { draft: unknown; scene: SceneDocument | null; room: unknown; templates: unknown; products: unknown; value: KitchenPreview } | null = null;
/** Counts the plans computed (tests: a drag never replans). */
export const kitchenPreviewComputations = { count: 0 };

export function selectKitchenPreview(s: Inputs): KitchenPreview | null {
  const draft = s.kitchenDraft;
  if (!draft?.picks.length || s.kitchenCatalog.status !== 'ready' || !s.room || !s.scene) return null;
  if (last && last.draft === draft && (s.dragging || (last.scene === s.scene && last.room === s.room && last.templates === s.templates && last.products === s.products)))
    return last.value;
  kitchenPreviewComputations.count++;
  const plan = s.previewKitchen(draft);
  const items: KitchenPreview['items'] = { BASE: [], WALL: [] };
  if (!('refused' in plan)) {
    const next = sceneWithPlan(s.room, s.scene, plan.runs, plan.members, s.templates, dimsOf(s.products));
    const planned = new Set(plan.members.map((m) => m.id));
    const kind = new Map(plan.runs.map((r) => [r.id, r.kind] as const));
    for (const i of next.items) if (planned.has(i.id) && i.config) items[kind.get(i.runId!) ?? 'BASE'].push(i);
  }
  const value = { plan, items };
  last = { draft, scene: s.scene, room: s.room, templates: s.templates, products: s.products, value };
  return value;
}

/** The scene a kitchen surface reads: the current one, held still while a drag is in progress. */
let held: SceneDocument | null = null;
export function selectSteadyScene(s: Pick<EditorState, 'scene' | 'dragging'>): SceneDocument | null {
  if (!s.dragging || !held) held = s.scene;
  return held;
}
