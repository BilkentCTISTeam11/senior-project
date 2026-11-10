import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import fixtureJson from './__fixtures__/proposal.full-room.json';
import { parseProposal } from './ai.api';
import { ALL_SELECTED, type AiProposal, type AiSelection, type ProposeBody } from './ai.types';

/** Test helpers around the contract fixture (`__fixtures__/proposal.full-room.json`): request body, response, room, products. */
export const fixture = fixtureJson as unknown as {
  designId: string;
  room: RoomDocument;
  products: EditorProduct[];
  request: ProposeBody;
  response: Record<string, unknown> & {
    slots: { slotId: string; category: string; itemIds: string[]; productId: string | null; unitPrice: number | null }[];
  };
  responseWithoutTarget: Record<string, unknown>;
};

export const clone = <T>(value: T): T => structuredClone(value);

export function proposalOf(kind: 'full' | 'withoutTarget' = 'full'): AiProposal {
  const parsed = parseProposal(clone(kind === 'full' ? fixture.response : fixture.responseWithoutTarget));
  if (!parsed) throw new Error('fixture does not parse');
  return parsed;
}

export const productsById = (): Record<string, EditorProduct> =>
  Object.fromEntries(fixture.products.map((p) => [p.id, clone(p)]));

/** Loads the fixture's room, request scene and products into the editor store, as `EditorPage` would. */
export function loadFixture(scene: SceneDocument = clone(fixture.request.scene), version = fixture.request.baseVersion) {
  useEditorStore.getState().load({
    designId: fixture.designId,
    roomId: 'room-1',
    name: 'Test',
    version,
    room: clone(fixture.room),
    scene,
    products: fixture.products.map(clone),
  });
}

export function deepFreezeForTest<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreezeForTest(child);
  }
  return value;
}

export interface SelectionPatch {
  removedSlots?: string[];
  removedItems?: string[];
  skipBaseboard?: boolean;
  skipLightPreset?: boolean;
  swaps?: AiSelection['swaps'];
}

/** A selection with everything on, minus the patch. */
export const selectionOf = (patch: SelectionPatch = {}): AiSelection => ({
  ...ALL_SELECTED,
  skipBaseboard: patch.skipBaseboard ?? false,
  skipLightPreset: patch.skipLightPreset ?? false,
  removedSlots: new Set(patch.removedSlots ?? []),
  removedItems: new Set(patch.removedItems ?? []),
  swaps: patch.swaps ?? {},
});

// ── handles into the contract fixture ──
// The fixture is produced by the real server pipeline (`apps/api/src/ai/propose/contract-fixture.ts`), so ids are the
// pipeline's (`s7`, `ai-0123456789-s7`, ...). Tests name things by category instead of repeating those ids.

const slotOfCategory = (category: string) => {
  const slot = fixture.response.slots.find((s) => s.category === category);
  if (!slot) throw new Error(`fixture has no slot for ${category}`);
  return slot;
};
/** The slot id of the proposal's slot for this category, e.g. `slotIdOf('kanepe')` is the sofa slot. */
export const slotIdOf = (category: string): string => slotOfCategory(category).slotId;
/** The id of the item the proposal placed for this category. */
export const itemIdOf = (category: string): string => slotOfCategory(category).itemIds[0]!;
/** The product the proposal chose for this category (after the band downgrades). */
export const chosenProductOf = (category: string): string => slotOfCategory(category).productId!;
export const unitPriceOf = (category: string): number => slotOfCategory(category).unitPrice!;
/** A catalogue product of a category that the proposal did not choose, cheapest first (an alternative to swap in). */
export const otherProductOf = (category: string, kind: 'OBJECT' | 'SURFACE' = 'OBJECT'): string => {
  const chosen = new Set(fixture.response.slots.map((s) => s.productId));
  const found = fixture.products
    .filter((p) => (p as { categorySlug?: string }).categorySlug === category && (p as { kind?: string }).kind === kind && !chosen.has(p.id))
    .sort((a, b) => a.price - b.price)[0];
  if (!found) throw new Error(`fixture has no other product for ${category}`);
  return found.id;
};
/** The user's own item of the request scene. */
export const USER_ITEM_ID = fixture.request.scene.items[0]!.id;
export const USER_PRODUCT_ID = fixture.request.scene.items[0]!.productId;
