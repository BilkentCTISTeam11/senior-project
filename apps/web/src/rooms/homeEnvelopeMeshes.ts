import { useEffect, useMemo, useState } from 'react';
import { DoubleSide, MeshStandardMaterial, type BufferGeometry } from 'three';
import {
  balconies, buildRoofs, ENVELOPE_SLOT_MATERIAL, envelopeMeshes, envelopeStats,
  type BalconyModel, type Envelope, type EnvelopeDetail, type EnvelopeMaterialGroup, type EnvelopeMeshes, type EnvelopeSlot, type EnvelopeThickness, type MeshData, type RoofResult,
} from '@keyif/scene-engine';
import type { HomeExterior } from '@keyif/scene-schema';
import { deviceTier } from '../lib/device';
import { toGeometry } from '../lib/meshGeometry';
import { tryBuildEnvelope } from './exteriorEnvelope';
import type { HomeDetail } from './homes.api';

/**
 * P3-9 web slice: the exterior skin of the home overview. The engine (`buildEnvelope`, `balconies`, `buildRoofs`, `envelopeMeshes`) derives
 * the facade, balconies and roofs from the scan plus the small `HomeExterior`; this file layers the memoised builds, merges the engine's
 * material SLOTS into one geometry per material group and level (<= 6 draw calls per level, `ENVELOPE_SLOT_MATERIAL`), and owns the
 * materials. The overview mounts the result as a layer of its own at the outside stage (`HomeOverview.tsx`); a failure of any step leaves no
 * skin and the overview shows its old closing shell instead (never a blank house). Display only: an approximate massing, not a survey.
 */

/** A home with more facade openings than this is drawn at LOW detail whatever the device (spec section 5). */
export const SKIN_OPENINGS_LOW = 150;

/** The `?exterior=1` flag lives in `exteriorFlag.ts` (the home page's card reads the same one); re-exported for the overview and its tests. */
export { EXTERIOR_SKIN_DEFAULT, exteriorSkinWanted } from './exteriorFlag';

/** LOW on touch devices, in the phone embed (`lowDetail`) and for a home with very many openings; HIGH on the desktop. */
export const pickDetail = (o: { touch: boolean; lowDetail: boolean; openings: number }): EnvelopeDetail => (o.touch || o.lowDetail || o.openings > SKIN_OPENINGS_LOW ? 'LOW' : 'HIGH');

// -- Materials ---------------------------------------------------------------------------------------------------------------

/** One draw call per group and level; draw order is this order. */
export const SKIN_GROUPS: readonly EnvelopeMaterialGroup[] = ['skin', 'plinth', 'band', 'frame', 'glass', 'roof'];
/** Plain colours (a procedural stone / render facade is a later slice): render, plinth, slab edge, frames and guards, glass (opaque: `look()` owns the opacity), roof. */
export const SKIN_COLORS: Readonly<Record<EnvelopeMaterialGroup, string>> = {
  skin: '#e6dfd2',
  plinth: '#b9b2a6',
  band: '#f1eee7',
  frame: '#3a444d',
  glass: '#4b5a66',
  roof: '#9b7a68',
};

/**
 * One material per group, for ONE level: `look()` changes colour, emissive and opacity per level (the hover preview, the fade), so a set shared
 * between levels would bleed one level's look into the others. `noClip` like the shell's parts: the skin is never cut to the level band.
 * The caller disposes them.
 */
export function skinMaterials(): Record<EnvelopeMaterialGroup, MeshStandardMaterial> {
  const make = (group: EnvelopeMaterialGroup): MeshStandardMaterial => {
    // The skin sits behind the 1 cm proud quads of the LOW detail (flat apertures), so those win the depth test.
    const m = new MeshStandardMaterial({ color: SKIN_COLORS[group], side: DoubleSide, polygonOffset: group === 'skin', polygonOffsetFactor: group === 'skin' ? 1 : 0, polygonOffsetUnits: group === 'skin' ? 1 : 0 });
    m.userData.noClip = true;
    return m;
  };
  return Object.fromEntries(SKIN_GROUPS.map((g) => [g, make(g)])) as Record<EnvelopeMaterialGroup, MeshStandardMaterial>;
}

// -- Geometry ----------------------------------------------------------------------------------------------------------------

/** One mesh from several (positions, normals, uvs and indices concatenated, indices offset); null when there is no triangle. */
export function mergeMeshData(list: readonly MeshData[]): MeshData | null {
  const parts = list.filter((m) => m.indices.length > 0);
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0]!;
  const sum = (pick: (m: MeshData) => number) => parts.reduce((n, m) => n + pick(m), 0);
  const positions = new Float32Array(sum((m) => m.positions.length));
  const normals = new Float32Array(sum((m) => m.normals.length));
  const uvs = new Float32Array(sum((m) => m.uvs.length));
  const indices = new Uint32Array(sum((m) => m.indices.length));
  let p = 0, u = 0, i = 0, vertex = 0;
  for (const m of parts) {
    positions.set(m.positions, p);
    normals.set(m.normals, p);
    uvs.set(m.uvs, u);
    for (let k = 0; k < m.indices.length; k++) indices[i + k] = m.indices[k]! + vertex;
    p += m.positions.length;
    u += m.uvs.length;
    i += m.indices.length;
    vertex += m.positions.length / 3;
  }
  return { positions, normals, uvs, indices };
}

export interface SkinPart {
  group: EnvelopeMaterialGroup;
  geo: BufferGeometry;
}

/** The skin: per level the geometry of every non-empty material group. The creator disposes `geometries`. */
export interface Skin {
  levels: Map<string, SkinPart[]>;
  geometries: BufferGeometry[];
  detail: EnvelopeDetail;
  triangles: number;
}

/** One material group's merged mesh data (no three object yet). */
export interface SkinGroupData {
  group: EnvelopeMaterialGroup;
  data: MeshData;
}

/**
 * The slot meshes of one or several levels merged into one mesh per material group, in `SKIN_GROUPS` order, empty groups left out. The home skin
 * merges per level (`buildSkin`); the building skin (P3-8e) hands in every level at once so the whole building is at most six draws.
 */
export function mergeSkinGroups(slotMaps: readonly Partial<Record<EnvelopeSlot, MeshData>>[]): SkinGroupData[] {
  const out: SkinGroupData[] = [];
  for (const group of SKIN_GROUPS) {
    const slots = slotMaps.flatMap((m) => (Object.keys(m) as EnvelopeSlot[]).filter((s) => ENVELOPE_SLOT_MATERIAL[s] === group).map((s) => m[s]!));
    const data = mergeMeshData(slots);
    if (data) out.push({ group, data });
  }
  return out;
}

/** The engine's slot meshes merged into one geometry per material group and level. */
export function buildSkin(meshes: EnvelopeMeshes): Skin {
  const levels = new Map<string, SkinPart[]>();
  const geometries: BufferGeometry[] = [];
  for (const level of meshes.levels) {
    const parts: SkinPart[] = [];
    for (const { group, data } of mergeSkinGroups([level.slots])) {
      const geo = toGeometry(data);
      geometries.push(geo);
      parts.push({ group, geo });
    }
    if (parts.length > 0) levels.set(level.levelId, parts);
  }
  return { levels, geometries, detail: meshes.detail, triangles: envelopeStats(meshes).triangles };
}

/** True when every level that has a closing shell (an indoor outline) also has skin: a level without would be a hole in the house. */
export function skinCovers(skin: Skin, levelIds: Iterable<string>): boolean {
  for (const id of levelIds) if (!(skin.levels.get(id)?.length ?? 0)) return false;
  return true;
}

// -- The memoised builds -----------------------------------------------------------------------------------------------------

export type SkinStatus = 'off' | 'on' | 'fallback';

export interface SkinState {
  /** Set only when `status` is `on`. */
  skin: Skin | null;
  /** `off`: the flag is off (nothing was built). `fallback`: a step threw, a level came back approximate or the meshes were empty: the shell is shown. */
  status: SkinStatus;
  /** The wall thickness in use (`source: 'DEFAULT'` = the estimate the user did not set); set with the skin. */
  thickness: EnvelopeThickness | null;
}

const warn = (what: string, error: unknown) => { if (typeof console !== 'undefined') console.warn(`[envelope] ${what}`, error); };

function attempt<T>(what: string, run: () => T): T | null {
  try {
    return run();
  } catch (error) {
    warn(what, error);
    return null;
  }
}

const openingCount = (env: Envelope | null): number => (env ? env.segments.reduce((n, s) => n + s.openings.length, 0) : 0);

/**
 * The layers of the skin, each memoised on what it reads, so typing a pitch rebuilds the roofs and meshes but not the envelope, and a camera
 * move or a stage change rebuilds nothing (this runs in render, after the home loads; never on the click path):
 *   envelope  <- (home, height above the ground, door answers)       balconies <- (envelope, home, height)
 *   roofs     <- (envelope, roof settings)                            meshes    <- (envelope, balconies, roofs, detail)    skin <- meshes
 * The detail is chosen once per mount from the device, the embed's `lowDetail` and the opening count. The geometries are disposed when the
 * skin is replaced or the view unmounts; the skin is kept (hidden) across stage changes rather than rebuilt on return.
 */
export function useHomeSkin(home: HomeDetail, exterior: HomeExterior | null, o: { enabled: boolean; lowDetail: boolean }): SkinState {
  const [touch] = useState(() => deviceTier() === 'touch');
  const floor = exterior?.ground?.floorAboveGround ?? 0;
  const doorsJson = JSON.stringify(exterior?.doors ?? null);
  const roofJson = JSON.stringify(exterior?.roof ?? null);
  const { enabled, lowDetail } = o;

  const envExterior = useMemo<HomeExterior | null>(() => {
    const doors = JSON.parse(doorsJson) as HomeExterior['doors'] | null;
    return floor > 0 || doors ? { v: 1, ...(floor > 0 ? { ground: { floorAboveGround: floor } } : {}), ...(doors ? { doors } : {}) } : null;
  }, [floor, doorsJson]);
  const env = useMemo(() => (enabled ? tryBuildEnvelope(home, envExterior) : null), [enabled, home, envExterior]);
  const trusted = !!env && !env.levels.some((l) => l.approximate);
  const bal = useMemo<BalconyModel[] | null>(() => (env && trusted ? attempt('no balconies', () => balconies(home, env, { floorAboveGround: floor })) : null), [env, trusted, home, floor]);
  const roofExterior = useMemo<HomeExterior | null>(() => {
    const roof = JSON.parse(roofJson) as HomeExterior['roof'] | null;
    return roof ? { v: 1, roof } : null;
  }, [roofJson]);
  const roofs = useMemo<RoofResult[] | null>(() => (env && trusted ? attempt('no roofs', () => buildRoofs(env, roofExterior)) : null), [env, trusted, roofExterior]);
  const detail = pickDetail({ touch, lowDetail, openings: openingCount(env) });
  const meshes = useMemo(() => (env && bal && roofs ? attempt('no meshes', () => envelopeMeshes(env, bal, roofs, null, detail)) : null), [env, bal, roofs, detail]);
  const skin = useMemo(() => (meshes ? attempt('no skin geometry', () => buildSkin(meshes)) : null), [meshes]);
  useEffect(() => () => { for (const g of skin?.geometries ?? []) g.dispose(); }, [skin]);

  if (!enabled) return { skin: null, status: 'off', thickness: null };
  if (!skin || !env || skin.triangles === 0) return { skin: null, status: 'fallback', thickness: null };
  return { skin, status: 'on', thickness: env.thickness };
}
