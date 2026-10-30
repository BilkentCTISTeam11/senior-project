import { type ReactNode, useEffect, useMemo } from 'react';
import { type BufferGeometry, Group, Mesh, type MeshStandardMaterial } from 'three';
import { type ConfigFinishKind, type PlacedItem, type PlacedItemConfig } from '@keyif/scene-schema';
import {
  allowedFinishIds,
  carcassInputOf,
  carcassLayout,
  handleStyleOf,
  LINE_CARCASS_KEYS,
  MATERIAL_SLOTS,
  partsToMeshData,
  resolveConfig,
  type CarcassInput,
  type MaterialSlot,
  type RecessCutout,
  type TemplateCatalogEntry,
} from '@keyif/scene-engine';
import { cabinetLookOf, type CabinetLook } from '../materials';
import { useEditorStore } from '../editor.store';
import { createCabinetMaterial } from './cabinetMaterials';
import { requestLampShadowRefresh } from './lampShadows';
import { toGeometry } from './meshData';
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
 * `resolveConfig` rejects the config.
 */
export function configuredModulePlan(
  entry: TemplateCatalogEntry | undefined,
  productId: string,
  config: PlacedItemConfig,
): ConfiguredModulePlan | null {
  if (!entry?.lineCarcassKnown) return null;
  const payload = entry.revisions.get(config.templateRev);
  if (!payload) return null;
  const resolved = resolveConfig(
    {
      productId,
      rev: config.templateRev,
      payload,
      finishes: allowedFinishIds(payload.finishKinds, entry.lineOptions, { includeHidden: true }),
      carcass: { moduleType: entry.moduleType, line: entry.lineCarcass },
    },
    config,
    productId,
  );
  if (!resolved.ok) return null;
  const option = (kind: ConfigFinishKind) => {
    const id = resolved.config[kind];
    return id === undefined ? undefined : entry.lineOptions[kind].find((o) => o.id === id);
  };
  const handle = option('handle');
  const input = carcassInputOf(entry.moduleType, payload, resolved.config, entry.lineCarcass, {
    handle: handleStyleOf(handle?.materialKey),
    // Kitchen runs arrive in 03; until then every module draws its own plinth and worktop zone.
    inRun: false,
  });
  const looks: ConfiguredModulePlan['looks'] = {
    carcass: cabinetLookOf('carcass', option('carcass')),
    front: cabinetLookOf('front', option('frontFinish')),
    handle: cabinetLookOf('handle', handle),
    // Glass is chosen by the `glass` option, never a finish (CV3-02 §7).
    glass: cabinetLookOf('glass'),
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
    ]),
    // The looks, not only the finish ids: a reloaded catalogue entry with another colour rebuilds too (review 5).
    finishKey: JSON.stringify(looks),
    looks,
  };
}

type SlotGeometries = Partial<Record<MaterialSlot, BufferGeometry>>;
type SlotMaterials = Record<MaterialSlot, MeshStandardMaterial>;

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

function slotMaterials(looks: ConfiguredModulePlan['looks']): SlotMaterials {
  return Object.fromEntries(MATERIAL_SLOTS.map((slot) => [slot, createCabinetMaterial(looks[slot])])) as SlotMaterials;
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
    if (!geometry) continue;
    const mesh = new Mesh(geometry, materials[slot]);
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
  const config = item.config;
  const plan = useMemo(() => (config ? configuredModulePlan(entry, item.productId, config) : null), [entry, item.productId, config]);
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
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `finishKey` names every input the materials read
  const materials = useMemo(() => slotMaterials(plan.looks), [finishKey]);
  // Owned by this instance: released on change and on unmount (shared grain textures are never disposed).
  useEffect(() => () => Object.values(geometries ?? {}).forEach((geometry) => geometry.dispose()), [geometries]);
  useEffect(() => () => Object.values(materials).forEach((material) => material.dispose()), [materials]);
  // A new group whenever either changes, so the recess masks hook the new materials (a new target, a new mask state).
  const group = useMemo(() => moduleGroup(geometries, materials), [geometries, materials]);
  useEffect(() => {
    requestLampShadowRefresh();
  }, [geometries]);
  useRecessMasks(group, cutouts);
  return geometries ? <primitive object={group} /> : <>{fallback}</>;
}
