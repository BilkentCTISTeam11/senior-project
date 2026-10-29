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
  response: Record<string, unknown>;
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
