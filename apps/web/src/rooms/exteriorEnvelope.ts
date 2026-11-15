import { buildEnvelope, type Envelope, type EnvelopeOptions } from '@keyif/scene-engine';
import type { HomeExterior } from '@keyif/scene-schema';
import type { HomeDetail } from './homes.api';

/**
 * P3-9: how the web hands a home and its `HomeExterior` to the envelope engine (docs/tasks/mobile/P3-9-exterior-envelope.md). Engine only, no
 * three.js: the home page's card and the overview's skin read the same inputs from here. A null exterior is the derived defaults (a gable at
 * 30 degrees with a 0.5 m eave, wall 0.30 m, nothing answered); it is never written just because a page was viewed.
 */

/** `buildEnvelope`'s options for a home: its wall thickness and north (null = unset), the typed height above the ground, the per-door answers. */
export function envelopeOptionsFor(home: Pick<HomeDetail, 'outerWallThickness' | 'northAngle'>, exterior: HomeExterior | null | undefined): EnvelopeOptions {
  return {
    wallThickness: home.outerWallThickness ?? null,
    northAngle: home.northAngle ?? null,
    floorAboveGround: exterior?.ground?.floorAboveGround ?? 0,
    doorAnswers: exterior?.doors ?? null,
  };
}

/** What the roofs depend on: only `roof` (so typing a pitch never rebuilds the envelope). */
export const roofOnly = (exterior: HomeExterior | null | undefined): HomeExterior | null => (exterior?.roof ? { v: 1, roof: exterior.roof } : null);

/** The envelope of a home, or null when the engine throws (it is documented never to, but a view must not trust that). */
export function tryBuildEnvelope(home: HomeDetail, exterior: HomeExterior | null | undefined): Envelope | null {
  try {
    return buildEnvelope(home, envelopeOptionsFor(home, exterior));
  } catch (error) {
    if (typeof console !== 'undefined') console.warn('[envelope] no exterior is drawn', error);
    return null;
  }
}
