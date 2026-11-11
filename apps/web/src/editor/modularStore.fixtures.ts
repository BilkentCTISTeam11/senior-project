/** MOD-3b store-test fixtures (not part of the app bundle): the configurator's Bagley-like system placed into the editor store. */
import {
  applyCompositionLayout,
  compositionFromChain,
  modularMappingKey,
  presetToComposition,
  type ModularCatalog,
} from '@keyif/scene-engine';
import { emptyScene, type Composition, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { mod } from '../admin/modular.fixtures';
import { buildConfiguratorData, counterIds } from '../configurator/modular.logic';
import { SYSTEM_ID, mappingRow, payload, view as baseView } from '../configurator/modular.fixtures';
import type { EditorProduct } from './editor.api';
import { resetRotationBase, useEditorStore } from './editor.store';
import { product, room as baseRoom } from './recessTestKit';

export { SYSTEM_ID };
/** The configurator's system plus a wide armless sofa, so a reconfigure can swap a middle module for one of another width. */
const view = () =>
  baseView({
    payload: { ...payload(), modules: [...payload().modules, mod('armless-sofa', 'ARMLESS', 2.092, 1.127)] },
    mapping: [...baseView().mapping, mappingRow('armless-sofa', 'dove'), mappingRow('armless-sofa', 'linen')],
  });
export const data = buildConfiguratorData(view())!;
export const rev = data.rev;
export const entryOf = () => data.catalog.get(SYSTEM_ID)!;

/** One floor product per mapped (module, finish), sized by the module's footprint. */
export const sofaProducts: EditorProduct[] = view().mapping.map((row) => {
  const footprint = rev.modules.find((m) => m.key === row.moduleKey)!.footprint;
  return product(row.product.id, { anchorType: 'FLOOR', width: footprint.w, depth: footprint.d, height: 0.85, categorySlug: 'kanepe' });
});

export const lamp = product('lamp', { anchorType: 'SURFACE', width: 0.2, depth: 0.2, height: 0.3 });
export const chair = product('chair', { anchorType: 'FLOOR', width: 0.5, depth: 0.5, height: 0.9 });
export const allProducts = [...sofaProducts, lamp, chair];

/** A stored group: `chain` of module keys, laid out at `at` in the room (head = anchor). */
export function storedGroup(
  chain: string[] = ['laf-loveseat', 'armless-chair', 'raf-loveseat'],
  at = { x: 2.2, z: 2 },
  finish = 'dove',
  id = 'c1',
): { comp: Composition; items: PlacedItem[]; scene: SceneDocument } {
  // The first minted id is the draft's composition id (replaced below); the members are m0, m1, ...
  let n = 0;
  const ids = () => {
    const k = n++;
    return k === 0 ? 'draft-comp' : `m${k - 1}`;
  };
  const built = compositionFromChain(rev, chain.map((moduleKey) => ({ moduleKey })), finish, data.mapping, ids);
  if (!built.ok) throw new Error(built.reason);
  const draft = built.comp;
  const comp: Composition = { ...draft, id, systemId: SYSTEM_ID, systemRev: 1, position: at };
  const items: PlacedItem[] = comp.modules.map((m) => {
    const target = data.mapping.get(modularMappingKey(m.moduleKey, finish))!;
    return {
      id: m.itemId, productId: target.productId, variantId: target.variantId, assetVersion: 1,
      position: { x: 0, y: 0, z: 0 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', compositionId: id,
    };
  });
  const scene = applyCompositionLayout({ ...emptyScene('r'), items, compositions: [comp] }, id, rev, baseRoom);
  return { comp, items: scene.items, scene };
}

export const guestOn = (id: string, hostId: string, scene: SceneDocument): PlacedItem => {
  const host = scene.items.find((i) => i.id === hostId)!;
  return {
    id, productId: 'lamp', variantId: null, assetVersion: 1, anchor: 'SURFACE', origin: 'MANUAL', parentItemId: hostId,
    position: { x: host.position.x + 0.1, y: 0.85, z: host.position.z }, rotationY: 0,
  };
};

export interface LoadOptions {
  room?: RoomDocument;
  catalog?: ModularCatalog | null;
  enabled?: boolean;
  visibleProductIds?: ReadonlySet<string>;
  limit?: number | null;
}

export function loadGroup(scene: SceneDocument, options: LoadOptions = {}): void {
  // MOD-FIX-01 D: no rotation series carries over from an earlier test.
  resetRotationBase();
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null, modularSheet: null, placementNotice: null });
  useEditorStore.getState().load({
    designId: 'd', roomId: 'r', name: 'D', version: 1, room: options.room ?? baseRoom, scene, products: allProducts,
    modularCatalog: options.catalog === undefined ? data.catalog : options.catalog,
    modularEnabled: options.enabled ?? true,
    ...(options.visibleProductIds ? { modularVisibleProductIds: options.visibleProductIds } : {}),
  });
  useEditorStore.setState({ placementLimit: options.limit === undefined ? null : options.limit });
}

/** A draft built the way the configurator does (throwaway ids). */
export function presetDraft(preset: string, finish = 'dove') {
  const built = presetToComposition(rev, preset, finish, data.mapping, counterIds('d'));
  if (!built.ok) throw new Error(built.reason);
  return built.comp;
}

export function chainDraft(chain: string[], finish = 'dove') {
  const ids = counterIds('d');
  const built = compositionFromChain(rev, chain.map((moduleKey) => ({ moduleKey })), finish, data.mapping, () => ids());
  if (!built.ok) throw new Error(built.reason);
  return built.comp;
}

export const sceneItem = (id: string) => useEditorStore.getState().scene!.items.find((i) => i.id === id)!;
export const compOf = (id = 'c1') => useEditorStore.getState().scene!.compositions?.find((c) => c.id === id);
export const issueCodes = () => (useEditorStore.getState().validation?.issues ?? []).map((i) => `${i.severity}:${i.code}`);
