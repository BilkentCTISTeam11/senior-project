import { useEffect, useMemo, useState } from 'react';
import { effectiveNorthAngle, envelopeMeshes, envelopeStats, surroundingsInputFor, type EnvelopeMaterialGroup } from '@keyif/scene-engine';
import type { BuildingExterior } from '@keyif/scene-schema';
import type { BufferGeometry } from 'three';
import { deviceTier } from '../lib/device';
import { toGeometry } from '../lib/meshGeometry';
import { mergeSkinGroups, pickDetail } from '../rooms/homeEnvelopeMeshes';
import { useSurroundingsViewOf, type SurroundingsView } from '../rooms/homeSurroundings';
import type { BuildingExteriorModel } from './buildingExteriorModel';

/**
 * P3-8e S5: the building skin and the building surroundings as three.js objects. The model (`buildingExteriorModel.ts`) is the engine's envelope, balconies
 * and roofs; this file merges the engine's material slots of EVERY level into one geometry per material group (six draws for the whole building, not six per
 * level: spec section 7) and reuses the home's surroundings view. Same failure rule as the home: a missing model, an empty mesh or a throw leaves no skin
 * and the building view shows today's prisms (never a blank building).
 */

export interface BuildingSkinPart {
  group: EnvelopeMaterialGroup;
  geo: BufferGeometry;
}

export interface BuildingSkin {
  parts: BuildingSkinPart[];
  triangles: number;
  detail: 'LOW' | 'HIGH';
}

export type BuildingSkinStatus = 'off' | 'loading' | 'on' | 'fallback';

export interface BuildingSkinState {
  skin: BuildingSkin | null;
  status: BuildingSkinStatus;
}

/**
 * `enabled` is the flag and the capability; `loading` is the facade body not here yet. The detail is chosen once per mount from the device, the embed's
 * `lowDetail` and the opening count; the geometries are disposed when the skin is replaced and on unmount.
 */
export function useBuildingSkin(model: BuildingExteriorModel | null, o: { enabled: boolean; loading: boolean; lowDetail: boolean }): BuildingSkinState {
  const [touch] = useState(() => deviceTier() === 'touch');
  const { enabled, loading, lowDetail } = o;
  const skin = useMemo<BuildingSkin | null>(() => {
    if (!enabled || !model?.result.envelope) return null;
    try {
      const detail = pickDetail({ touch, lowDetail, openings: model.openings });
      const meshes = envelopeMeshes(model.result.envelope, model.balconies, model.roofs, null, detail);
      const merged = mergeSkinGroups(meshes.levels.map((l) => l.slots));
      return { parts: merged.map(({ group, data }) => ({ group, geo: toGeometry(data) })), triangles: envelopeStats(meshes).triangles, detail: meshes.detail };
    } catch (error) {
      if (typeof console !== 'undefined') console.warn('[building-exterior] no skin geometry', error);
      return null;
    }
  }, [enabled, model, touch, lowDetail]);
  useEffect(() => () => { for (const p of skin?.parts ?? []) p.geo.dispose(); }, [skin]);

  if (!enabled) return { skin: null, status: 'off' };
  if (!skin || skin.triangles === 0 || skin.parts.length === 0) return { skin: null, status: loading ? 'loading' : 'fallback' };
  return { skin, status: 'on' };
}

/**
 * The plot, trees and (once the user marked the entrance) road of the building: `surroundingsLayout` unchanged over the building's ground, the BUILDING
 * id as the seed source, `buildingFloorAboveGround` (never the typed value) as the ground height (see `BuildingEnvelopeResult.ground`), the building's
 * north. `null` when disabled, without a ground, with plot style NONE or when a step throws.
 */
export function useBuildingSurroundings(
  model: BuildingExteriorModel | null,
  o: { enabled: boolean; buildingId: string; plot: BuildingExterior['plot'] | null; northAngle: number | null; lowDetail: boolean },
): SurroundingsView | null {
  const [touch] = useState(() => deviceTier() === 'touch');
  const lod = touch || o.lowDetail ? 'LOW' : 'HIGH';
  const { enabled, buildingId, northAngle } = o;
  const plotJson = JSON.stringify(o.plot ?? null);
  const north = effectiveNorthAngle({ northAngle }, null);
  const input = useMemo(() => {
    if (!enabled || !model?.ground) return null;
    try {
      return surroundingsInputFor(model.ground, { homeId: buildingId, plot: JSON.parse(plotJson) as BuildingExterior['plot'] | null, floorAboveGround: model.floorAboveGround, northAngle: north, lod });
    } catch (error) {
      if (typeof console !== 'undefined') console.warn('[building-exterior] no surroundings', error);
      return null;
    }
  }, [enabled, model, buildingId, plotJson, north, lod]);
  return useSurroundingsViewOf(input);
}
