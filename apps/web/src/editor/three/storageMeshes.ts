/**
 * CV3-09 §7.3 — the two representations of a storage item, built from one Part list (no React, no store).
 *  - closed: one merged mesh per material variant over `closedStorageFilter` parts (interior behind opaque fronts is not meshed);
 *  - open: a static mesh per variant (every non-group part, interior included) and one `Group` per motion group holding its parts
 *    merged per variant (front, handle, glass, hidden drawer boxes). A hinged group's origin is its hinge axis and its geometry is
 *    pivot-local, so the animation only sets `rotation.y` or `position`.
 * A variant is a material slot, split further for the cane inset (`Part.inset`), mirrors and LED strips (CV3-09r-6), which need
 * their own look: at most 8 meshes, 5 in every module without those.
 */
import { type BufferGeometry, Group, Mesh, type MeshStandardMaterial } from 'three';
import { EDGE_BAND_SLOTS, MATERIAL_SLOTS, partsToMeshSet, type MaterialSlot, type MotionGroup, type Part, type PartRange } from '@keyif/scene-engine';
import { toGeometry } from './meshData';

export type Variant = MaterialSlot | 'inset' | 'mirror' | 'led';
export const VARIANTS: readonly Variant[] = [...MATERIAL_SLOTS, 'inset', 'mirror', 'led'];
export const variantOf = (p: Pick<Part, 'inset' | 'role' | 'slot'>): Variant => (p.inset ? 'inset' : p.role === 'MIRROR' ? 'mirror' : p.role === 'LED_STRIP' ? 'led' : p.slot);
export const slotOfVariant = (v: Variant): MaterialSlot => (v === 'inset' ? 'front' : v === 'mirror' ? 'glass' : v === 'led' ? 'metal' : v);

export type VariantMaterials = Partial<Record<Variant, MeshStandardMaterial>>;

/** What a raycast hit on a storage mesh needs to name the part (§16 R6): the slot's triangle ranges and part key -> motion group. */
export interface StoragePick {
  ranges: readonly PartRange[];
  groupOf: ReadonlyMap<string, string | undefined>;
}

export interface StorageBuild {
  root: Group;
  geometries: BufferGeometry[];
  meshes: Mesh[];
  /** Open representation only: motion group key -> its Group. */
  groups: Map<string, Group>;
}

const UNITS = 10_000;

/** Meshes of the parts `keep` accepts, shifted by `shift` (units, x and z), added to `owner`. */
function addMeshes(owner: Group, build: StorageBuild, parts: readonly Part[], keep: (p: Part) => boolean, materials: VariantMaterials, groupOf: StoragePick['groupOf'], cullBehindFronts: boolean, grainSeed: string | undefined, shift: [number, number] = [0, 0]): void {
  const moved = shift[0] || shift[1] ? parts.map((p) => ({ ...p, positionMm: [p.positionMm[0] - shift[0], p.positionMm[1], p.positionMm[2] - shift[1]] as Part['positionMm'] })) : parts;
  for (const variant of VARIANTS) {
    const material = materials[variant];
    if (!material) continue;
    // The occlusion reads the whole module (`parts`, unshifted: only static panels are shaded), not this variant's subset.
    const set = partsToMeshSet(moved, (p) => keep(p) && variantOf(p) === variant, { ao: { context: parts, cullBehindFronts }, edge: true, handles: true, ...(grainSeed !== undefined ? { grainSeed } : {}) });
    const slot = slotOfVariant(variant);
    const data = set.meshes[slot];
    if (!data) continue;
    const geometry = toGeometry(data, variant === 'carcass', EDGE_BAND_SLOTS.includes(slot));
    const mesh = new Mesh(geometry, material);
    mesh.name = `cabinet-${variant}`;
    mesh.userData.cabinetSlot = slot;
    mesh.userData.storagePick = { ranges: set.partRanges[slot] ?? [], groupOf } satisfies StoragePick;
    mesh.castShadow = variant === 'carcass';
    mesh.receiveShadow = slot !== 'glass';
    owner.add(mesh);
    build.geometries.push(geometry);
    build.meshes.push(mesh);
  }
}

const groupMap = (parts: readonly Part[]): StoragePick['groupOf'] => new Map(parts.map((p) => [p.key, p.group]));

export function buildClosed(parts: readonly Part[], filter: (p: Part) => boolean, materials: VariantMaterials, grainSeed?: string): StorageBuild {
  const build: StorageBuild = { root: new Group(), geometries: [], meshes: [], groups: new Map() };
  build.root.name = 'storage-closed';
  // Closed: fronts cover their cavities, so those faces are not subdivided.
  addMeshes(build.root, build, parts, filter, materials, groupMap(parts), true, grainSeed);
  return build;
}

export function buildOpen(parts: readonly Part[], motion: readonly MotionGroup[], materials: VariantMaterials, grainSeed?: string): StorageBuild {
  const build: StorageBuild = { root: new Group(), geometries: [], meshes: [], groups: new Map() };
  build.root.name = 'storage-open';
  const groupOf = groupMap(parts);
  addMeshes(build.root, build, parts, (p) => p.visible && p.group === undefined, materials, groupOf, false, grainSeed);
  for (const g of motion) {
    const holder = new Group();
    holder.name = `storage-group-${g.key}`;
    holder.userData.motionKey = g.key;
    const pivot = g.kind === 'HINGE' && g.pivot ? g.pivot : undefined;
    if (pivot) holder.position.set(pivot[0] / UNITS, 0, pivot[1] / UNITS);
    addMeshes(holder, build, parts, (p) => p.group === g.key, materials, groupOf, false, grainSeed, pivot);
    build.root.add(holder);
    build.groups.set(g.key, holder);
  }
  return build;
}

/** Sets a group's pose for its animated value (HINGE/PULL: 0..1; SLIDE: X offset in 0.1 mm units). */
export function applyPose(holder: Group, g: MotionGroup, value: number): void {
  if (g.kind === 'HINGE') holder.rotation.y = (g.sign ?? 1) * (g.maxAngle ?? 0) * value;
  else if (g.kind === 'PULL') holder.position.z = ((g.travel ?? 0) * value) / UNITS;
  else holder.position.x = value / UNITS;
}

/** The variants some part of the list is drawn in (the materials a build needs). */
export const variantsUsed = (parts: readonly Part[]): Variant[] => VARIANTS.filter((v) => parts.some((p) => variantOf(p) === v));

/** The motion group a raycast face belongs to, or undefined (shell, static part, a mesh that is not a storage mesh). */
export function groupAtHit(object: { userData: Record<string, unknown> }, faceIndex: number | null | undefined, partAt: (ranges: readonly PartRange[], face: number) => PartRange | undefined): string | undefined {
  const pick = object.userData.storagePick as StoragePick | undefined;
  if (!pick || faceIndex === undefined || faceIndex === null) return undefined;
  const range = partAt(pick.ranges, faceIndex);
  return range ? pick.groupOf.get(range.key) : undefined;
}
