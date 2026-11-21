import { renderTag } from '../render/renderTags';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { BoxGeometry, type BufferGeometry, Group, Mesh, MeshBasicMaterial, type MeshStandardMaterial } from 'three';
import { type ConfigFinishKind, type PlacedItem, type PlacedItemConfig } from '@keyif/scene-schema';
import {
  carcassLayout,
  LINE_CARCASS_KEYS,
  MATERIAL_SLOTS,
  moduleCarcassPlan,
  partsToMeshData,
  type CarcassInput,
  type MaterialSlot,
  type RecessCutout,
  type TemplateCatalogEntry,
} from '@keyif/scene-engine';
import { cabinetLookOf, type CabinetLook } from '../materials';
import { selectRunParts, useEditorStore } from '../editor.store';
import { createCabinetMaterial } from './cabinetMaterials';
import { requestLampShadowRefresh } from './lampShadows';
import { toGeometry } from './meshData';
import { filterRecessRaycast } from './recessMaterials';
import { useRecessMasks } from './useRecessMasks';

/** What a configured module is drawn from, and the keys that decide when its geometry and its materials are rebuilt. */
export interface ConfiguredModulePlan {
  /** The carcass generator input: the pinned revision's module type and slots, the resolved config, the line carcass. */
  input: CarcassInput;
  /** Product, revision, size, options, handle geometry and line carcass: everything the geometry reads. */
  geometryKey: string;
  /** The resolved looks (key and definition per slot): everything the materials read. */
  finishKey: string;
  looks: Readonly<Record<MaterialSlot, CabinetLook>>;
}

const sortedEntries = (options: Readonly<Record<string, unknown>>) =>
  Object.keys(options)
    .sort()
    .map((key) => [key, options[key]]);

/**
 * CV3-02 §9: how a configured item is drawn, or null for the proxy box. Rendering uses the item's **pinned** revision
 * with hidden finishes allowed (a stored item keeps its look); line availability and staleness are validation warnings,
 * not a reason to draw a box. Null when the catalogue lacks the template or the pinned revision, when the line's own
 * carcass was not read (`lineCarcassKnown`, CV3-02a review 13: never draw a plausible but wrong carcass) or when
 * `resolveConfig` rejects the config. CV3-04 §4.2 (M2): that decision is the engine's `moduleCarcassPlan`, shared with
 * the run parts, so a module and its run always agree.
 */
export function configuredModulePlan(
  entry: TemplateCatalogEntry | undefined,
  productId: string,
  config: PlacedItemConfig,
  inRun = false,
): ConfiguredModulePlan | null {
  const plan = entry ? moduleCarcassPlan(entry, productId, config) : null;
  if (!entry || !plan) return null;
  const option = (kind: ConfigFinishKind) => {
    const id = plan.config[kind];
    return id === undefined ? undefined : entry.lineOptions[kind].find((o) => o.id === id);
  };
  const handle = option('handle');
  // CV3-04 §4.8 (M2): in a run whose parts draw its plinth and worktop zone (`runPartsFor(...).inRun`), it leaves them out.
  const input: CarcassInput = { ...plan.input, inRun };
  const looks: ConfiguredModulePlan['looks'] = {
    carcass: cabinetLookOf('carcass', option('carcass')),
    front: cabinetLookOf('front', option('frontFinish')),
    handle: cabinetLookOf('handle', handle),
    // Glass is chosen by the `glass` option, never a finish (CV3-02 §7).
    glass: cabinetLookOf('glass'),
    // CV3-09b1 (R21): storage rails and frames; its material is created only when a part uses the slot (`slotMaterials`).
    metal: cabinetLookOf('metal'),
  };
  return {
    input,
    geometryKey: JSON.stringify([
      productId,
      config.templateRev,
      input.moduleType,
      input.firstSlotKind ?? null,
      input.width,
      input.height,
      input.depth,
      sortedEntries(input.options),
      input.handle,
      input.inRun,
      LINE_CARCASS_KEYS.map((key) => input.line[key]),
      // CV3-09b2: a storage module is drawn from its resolved interior (absent for kitchen modules).
      input.interior ?? null,
    ]),
    // The looks, not only the finish ids: a reloaded catalogue entry with another colour rebuilds too (review 5).
    finishKey: JSON.stringify(looks),
    looks,
  };
}

type SlotGeometries = Partial<Record<MaterialSlot, BufferGeometry>>;
/** One material per slot; `metal` (CV3-09 storage rails, tracks, glass-door frames) exists only when a part uses it. */
type SlotMaterials = Record<Exclude<MaterialSlot, 'metal'>, MeshStandardMaterial> & Partial<Record<'metal', MeshStandardMaterial>>;

/** One merged geometry per slot that has parts; null when the generator builds nothing (the proxy is drawn). */
function slotGeometries(input: CarcassInput): SlotGeometries | null {
  const layout = carcassLayout(input);
  if (layout.issues.length || !layout.parts.length) return null;
  const meshes = partsToMeshData(layout.parts);
  const out: SlotGeometries = {};
  for (const slot of MATERIAL_SLOTS) {
    const mesh = meshes[slot];
    if (mesh) out[slot] = toGeometry(mesh);
  }
  return out;
}

function slotMaterials(looks: ConfiguredModulePlan['looks'], usesMetal: boolean): SlotMaterials {
  return Object.fromEntries(MATERIAL_SLOTS.filter((slot) => slot !== 'metal' || usesMetal).map((slot) => [slot, createCabinetMaterial(looks[slot])])) as SlotMaterials;
}

/**
 * The module group: one mesh per slot. Only the carcass casts a shadow: fronts sit inside its silhouette for the sun
 * and the ceiling lamps, handles are tiny and glass is see-through (CV3-02 F8, F10; CV3-02b review 3b). The meshes
 * stay raycastable on touch too (unlike cloned GLBs): four boxes-merged meshes of a few hundred triangles at most.
 */
function moduleGroup(geometries: SlotGeometries | null, materials: SlotMaterials): Group {
  const group = new Group();
  for (const slot of MATERIAL_SLOTS) {
    const geometry = geometries?.[slot];
    const material = materials[slot];
    if (!geometry || !material) continue;
    const mesh = new Mesh(geometry, material);
    mesh.name = `cabinet-${slot}`;
    mesh.userData.cabinetSlot = slot;
    mesh.castShadow = slot === 'carcass';
    mesh.receiveShadow = slot !== 'glass';
    group.add(mesh);
  }
  return group;
}

/**
 * CV3-02 §9: a configured module (`item.config`) drawn from its carcass Part list, at most four meshes (carcass, front,
 * handle, glass), or `fallback` (the proxy box) when it cannot be drawn. Lives inside the item's Draggable group, so
 * outline, selection ring, hover, drag and item fade work as for any item; recess masks cover the whole module.
 */
export function ConfiguredItemMesh({
  item,
  cutouts,
  fallback,
}: {
  item: PlacedItem;
  cutouts: readonly RecessCutout[];
  fallback: ReactNode;
}) {
  const entry = useEditorStore((s) => s.templates.get(item.productId));
  // CV3-04 §8.8: the same predicate the run used for its cells, so a zone is never drawn twice and never missing.
  const inRun = useEditorStore((s) => selectRunParts(s).result.inRun.has(item.id));
  const config = item.config;
  const plan = useMemo(
    () => (config ? configuredModulePlan(entry, item.productId, config, inRun) : null),
    [entry, item.productId, config, inRun],
  );
  return plan ? <ConfiguredModule plan={plan} cutouts={cutouts} fallback={fallback} /> : <>{fallback}</>;
}

function ConfiguredModule({
  plan,
  cutouts,
  fallback,
}: {
  plan: ConfiguredModulePlan;
  cutouts: readonly RecessCutout[];
  fallback: ReactNode;
}) {
  const { geometryKey, finishKey } = plan;
  // Keyed on what each reads, so a colour change never rebuilds geometry and a resize never rebuilds materials.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `geometryKey` names every input the geometry reads
  const geometries = useMemo(() => slotGeometries(plan.input), [geometryKey]);
  const usesMetal = Boolean(geometries?.metal);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `finishKey` names every input the materials read
  const materials = useMemo(() => slotMaterials(plan.looks, usesMetal), [finishKey, usesMetal]);
  // Owned by this instance: released on change and on unmount (shared grain textures are never disposed).
  useEffect(() => () => Object.values(geometries ?? {}).forEach((geometry) => geometry.dispose()), [geometries]);
  useEffect(() => () => Object.values(materials).forEach((material) => material.dispose()), [materials]);
  // A new group whenever either changes, so the recess masks hook the new materials (a new target, a new mask state).
  const group = useMemo(() => moduleGroup(geometries, materials), [geometries, materials]);
  useEffect(() => {
    requestLampShadowRefresh();
  }, [geometries]);
  useRecessMasks(group, cutouts);
  const pickBox = useInRunPickBox(group, plan.input, cutouts);
  useEffect(
    () => () => {
      pickBox?.geometry.dispose();
      (pickBox?.material as MeshBasicMaterial | undefined)?.dispose();
    },
    [pickBox],
  );
  return geometries ? <primitive object={group} /> : <>{fallback}</>;
}

/**
 * CV3-04c review 1: a module in a run hands its worktop zone to the run, whose parts take no pointer (m11). Without a
 * stand-in, a click on the worktop over a module whose carcass has no top there (the dishwasher door's only carcass
 * parts were its zones) would fall through to the floor on desktop. An invisible box over the module's envelope picks
 * it, filtered in a recess opening like the module's own triangles ('above', as the touch hit box).
 */
function useInRunPickBox(group: Group, input: CarcassInput, cutouts: readonly RecessCutout[]): Mesh | null {
  const { inRun, width, height, depth } = input;
  const box = useMemo(() => {
    if (!inRun) return null;
    // Never drawn (no draw call); its own material, since the item fade writes opacity on every material it finds.
    const mesh = new Mesh(new BoxGeometry(width, height, depth), new MeshBasicMaterial({ visible: false }));
    mesh.name = 'cabinet-pick';
    mesh.userData.pickBox = true;
    Object.assign(mesh.userData, renderTag('exclude', {}, 'pick-box')); // LV-8i
    mesh.position.set(0, height / 2, 0);
    return mesh;
  }, [inRun, width, height, depth]);
  useLayoutEffect(() => {
    if (!box) return;
    group.add(box);
    return () => {
      group.remove(box);
    };
  }, [group, box]);
  const cutoutsRef = useRef(cutouts);
  useLayoutEffect(() => {
    cutoutsRef.current = cutouts;
  }, [cutouts]);
  const hasCutouts = cutouts.length > 0;
  useLayoutEffect(() => {
    if (!box || !hasCutouts) return;
    return filterRecessRaycast(box, () => cutoutsRef.current, 'above');
  }, [box, hasCutouts]);
  return box;
}
