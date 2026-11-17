import { useMemo } from 'react';
import {
  balconies, buildBuildingEnvelope, buildBuildingRoofs, buildingEntranceAt, buildingFloorAboveGround, resolveBuildingRoofSettings, surroundingsGroundFromEnvelope,
  type BalconyModel, type BuildingEnvelopeResult, type BuildingFacadeBody, type RoofResult, type SurroundingsEntrance, type SurroundingsGround, type UndecidedDoor,
} from '@keyif/scene-engine';
import type { BuildingExterior, ExteriorPlot } from '@keyif/scene-schema';

/**
 * P3-8e S5: how the web hands a facade body and a `BuildingExterior` to the building envelope engine (docs/tasks/mobile/P3-8e-building-exterior.md, Rev 2).
 * Engine only, no three.js: the card and the 3D view read the same model, so the (heavy) envelope is built ONCE per (facade body, the settings it reads).
 * A null exterior is the derived defaults (HIP roof over each wing, wall 0.30 m, no door answered, no entrance).
 *
 * Memo chain (never on the click path, never in a worker):
 *   envelope  <- (facade, wall thickness, height above ground, door answers, bulk answer)     entrance <- (envelope, entrance point)   [no rebuild]
 *   balconies <- envelope        roofs <- (envelope, roof settings)       doors the card asks <- (facade, the same without the bulk answer)
 * so typing a pitch never rebuilds the envelope and marking the entrance never does either.
 */

export interface BuildingExteriorModel {
  /** The envelope WITHOUT the entrance (`buildBuildingEnvelope` with no `entrancePoint`). */
  result: BuildingEnvelopeResult;
  balconies: BalconyModel[];
  roofs: RoofResult[];
  /** The surroundings' ground with the marked entrance applied (null = nothing drawable). No entrance marked = no entrance, no path. */
  ground: SurroundingsGround | null;
  entrance: SurroundingsEntrance | null;
  /** A point was stored but lies beyond the snap distance from any facade of the lowest level (`ENTRANCE_STALE`): ignored. */
  entranceStale: boolean;
  /** `buildingFloorAboveGround(result)`: what `surroundingsInputFor` must get, never the typed value. */
  floorAboveGround: number;
  /** Every door the engine asks about, whatever the bulk answer says (the doors the card lists). */
  askedDoors: UndecidedDoor[];
  /** Facade openings of the envelope, for the draw-detail choice. */
  openings: number;
}

/** What the 3D view needs to draw the exterior and to take the entrance click (the host owns the draft, the model and the marking mode). */
export interface BuildingExteriorScene {
  buildingId: string;
  /** null while the facade body loads or when the engine could not build it. */
  model: BuildingExteriorModel | null;
  /** The facade body is still being read. */
  loading: boolean;
  plot: ExteriorPlot | null;
  /** "Girişi işaretle" is on: a click on the building or the ground is the entrance (building frame), not a unit pick. */
  marking: boolean;
  onMark: (point: { x: number; z: number }) => void;
}

type EnvSettings = NonNullable<Parameters<typeof buildBuildingEnvelope>[1]>;

const warn = (what: string, error: unknown) => { if (typeof console !== 'undefined') console.warn(`[building-exterior] ${what}`, error); };
const point = (p: { x: number; z: number } | null | undefined): [number, number] | null => (p ? [p.x, p.z] : null);

// The steps of the chain; the hook memoises each on what it reads, `tryBuildExteriorModel` runs them in a row (tests, one-off reads).

export interface EnvelopeStep {
  result: BuildingEnvelopeResult;
  settings: EnvSettings;
}
export function envelopeStep(facade: BuildingFacadeBody, settings: EnvSettings): EnvelopeStep | null {
  try {
    return { result: buildBuildingEnvelope(facade, settings), settings };
  } catch (error) {
    warn('no exterior is drawn', error);
    return null;
  }
}

export interface PartsStep {
  balconies: BalconyModel[];
  floorAboveGround: number;
  askedDoors: UndecidedDoor[];
  openings: number;
  plain: SurroundingsGround | null;
}
export function partsStep(facade: BuildingFacadeBody, e: EnvelopeStep): PartsStep | null {
  const env = e.result.envelope;
  if (!e.result.ok || !env) return null;
  const floorAboveGround = buildingFloorAboveGround(e.result);
  let bal: BalconyModel[] = [];
  try { bal = balconies(e.result.dollhouse.input, env, { floorAboveGround }); } catch (error) { warn('no balconies', error); }
  let askedDoors = e.result.undecidedDoors;
  if (e.settings.doorsDefault === 'BALCONY') {
    try { askedDoors = buildBuildingEnvelope(facade, { ...e.settings, doorsDefault: 'ASK' }).undecidedDoors; } catch { /* the card lists none */ }
  }
  return { balconies: bal, floorAboveGround, askedDoors, openings: env.segments.reduce((n, s) => n + s.openings.length, 0), plain: surroundingsGroundFromEnvelope(env) };
}

export function roofsStep(e: EnvelopeStep, roof: BuildingExterior['roof'] | null | undefined): RoofResult[] | null {
  const env = e.result.envelope;
  if (!env) return null;
  try {
    return buildBuildingRoofs(env, resolveBuildingRoofSettings(roof));
  } catch (error) {
    warn('no roofs', error);
    return [];
  }
}

export function modelOf(e: EnvelopeStep, parts: PartsStep, roofs: RoofResult[], marked: { x: number; z: number } | null | undefined): BuildingExteriorModel | null {
  const env = e.result.envelope;
  if (!env) return null;
  const p = point(marked);
  const entrance = p ? buildingEntranceAt(env, p) : null;
  return {
    result: e.result,
    balconies: parts.balconies,
    roofs,
    ground: parts.plain ? { ...parts.plain, entrance } : null,
    entrance,
    entranceStale: p !== null && entrance === null,
    floorAboveGround: parts.floorAboveGround,
    askedDoors: parts.askedDoors,
    openings: parts.openings,
  };
}

const envSettings = (ex: BuildingExterior | null | undefined): EnvSettings => ({ wallThickness: ex?.wallThickness ?? null, floorAboveGround: ex?.ground?.floorAboveGround ?? 0, doors: ex?.doors ?? null, doorsDefault: ex?.doorsDefault ?? 'ASK' });

/** The whole chain in a row; null when a step fails or the body cannot be composed. */
export function tryBuildExteriorModel(facade: BuildingFacadeBody, exterior: BuildingExterior | null | undefined): BuildingExteriorModel | null {
  const e = envelopeStep(facade, envSettings(exterior));
  const parts = e && partsStep(facade, e);
  const roofs = e && roofsStep(e, exterior?.roof);
  return e && parts && roofs ? modelOf(e, parts, roofs, exterior?.entrance) : null;
}

const json = (v: unknown) => JSON.stringify(v ?? null);

/**
 * The memoised model of the building. `facade` undefined (loading) or `enabled` false: null, nothing built. The memo keys are the JSON of exactly the
 * fields each step reads, so a draft that only moves the roof or the entrance leaves the envelope alone.
 */
export function useBuildingExteriorModel(facade: BuildingFacadeBody | undefined, exterior: BuildingExterior | null, enabled: boolean): BuildingExteriorModel | null {
  const wall = exterior?.wallThickness ?? null;
  const floor = exterior?.ground?.floorAboveGround ?? 0;
  const doorsJson = json(exterior?.doors);
  const doorsDefault = exterior?.doorsDefault ?? 'ASK';
  const roofJson = json(exterior?.roof);
  const entranceJson = json(exterior?.entrance);

  const envelope = useMemo(
    () => (enabled && facade ? envelopeStep(facade, { wallThickness: wall, floorAboveGround: floor, doors: JSON.parse(doorsJson) as BuildingExterior['doors'] | null, doorsDefault }) : null),
    [enabled, facade, wall, floor, doorsJson, doorsDefault],
  );
  const parts = useMemo(() => (envelope && facade ? partsStep(facade, envelope) : null), [envelope, facade]);
  const roofs = useMemo(() => (envelope ? roofsStep(envelope, JSON.parse(roofJson) as BuildingExterior['roof'] | null) : null), [envelope, roofJson]);
  return useMemo(
    () => (envelope && parts && roofs ? modelOf(envelope, parts, roofs, JSON.parse(entranceJson) as BuildingExterior['entrance'] | null) : null),
    [envelope, parts, roofs, entranceJson],
  );
}
