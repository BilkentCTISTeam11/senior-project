import { type LightOptic } from '@keyif/scene-schema';
import { SPOT_ASSET_BY_PRODUCT_ID } from './defaultSpotProduct';

/**
 * CV2-20 (spec 14.2): the light data of the 18 CV2-16c1 / CV2-04g spot products, wave 1: a static map, no table, no payload change.
 * Only what the engine and the editor read. Both the web and the API read this same map inside `resolveFixtureLights`, so the lit set
 * and the merge keys agree by construction (14.5). Mirrored to the generator params by an API test (`light-specs.spec.ts`).
 */
export interface LightSpec {
  /** The product's own full beam angle, degrees (the generator's `photometry.beamDeg`). */
  beamDeg: number;
  /** The full angles the editor offers; includes `beamDeg`. A beam outside this list is ignored by the engine (spec 6.5). */
  beamOptions: readonly number[];
  /** The colour temperatures the editor offers (K), sorted; includes the generator's `photometry.colorTemp`. */
  cct: readonly number[];
  /** The accessory optics the product takes (never `CLEAR`). An optic outside this list is ignored by the engine (spec 6.5). */
  accepts: readonly Exclude<LightOptic, 'CLEAR'>[];
}

/** The look every spot had before CV2-20: a 50 degree half-angle cone, i.e. a 100 degree beam (`SPOT_DEFAULT_ANGLE_DEG`). */
export const LEGACY_BEAM_DEG = 100;

const CCT = Object.freeze([2700, 3000, 4000, 6500]);
const FLAT_ACCEPTS = Object.freeze(['OPAL', 'HONEYCOMB', 'SPREAD', 'OVAL', 'WASH'] as const);
// The deep anti-glare family: no OPAL (it defeats the anti-glare body), HONEYCOMB is redundant (spec 9.1).
const DEEP_ACCEPTS = Object.freeze(['SPREAD', 'OVAL', 'WASH'] as const);

const wide: LightSpec = Object.freeze({
  beamDeg: 100,
  beamOptions: Object.freeze([24, 36, 60, 100]),
  cct: CCT,
  accepts: FLAT_ACCEPTS,
});
const cylinder: LightSpec = Object.freeze({
  beamDeg: 60,
  beamOptions: Object.freeze([24, 36, 60, 100]),
  cct: CCT,
  accepts: FLAT_ACCEPTS,
});
const deep: LightSpec = Object.freeze({
  beamDeg: 60,
  beamOptions: Object.freeze([24, 36, 60]),
  cct: CCT,
  accepts: DEEP_ACCEPTS,
});

const specFor = (asset: string): LightSpec =>
  asset.startsWith('spot-cyl-') ? cylinder : asset.startsWith('spot-recd-') ? deep : wide;

/** Keyed by the same 18 product ids as `SPOT_LUMEN_BY_PRODUCT_ID`. */
export const LIGHT_SPEC_BY_PRODUCT_ID: Readonly<Record<string, LightSpec>> = Object.freeze(
  Object.fromEntries(
    Object.entries(SPOT_ASSET_BY_PRODUCT_ID).map(([productId, asset]) => [
      productId,
      specFor(asset),
    ]),
  ),
);

/** The spec of a product, or `undefined` for a product without one (any beam 10..150 in the numeric field, no accessory, today's CCT chips). */
export function lightSpecOf(productId: string): LightSpec | undefined {
  return LIGHT_SPEC_BY_PRODUCT_ID[productId];
}

export interface SpotStamp {
  beam?: number;
  optic?: Exclude<LightOptic, 'CLEAR'>;
  /** Replace / swap only: a previous `beam` or `optic` the new product does not take was dropped, so the editor shows its notice (never silent). */
  dropped: boolean;
}

/**
 * CV2-20 (14.7): the one choke point of the placement snapshot, called (from 20d on) by `addItem`, `addBundle` (each member),
 * `replaceItem` and `swapFamilyMember`, and nowhere else: never for the default spots, never on load or normalise.
 *
 * Returns the `beam` / `optic` the placed item's `lighting.fixtures` entry should carry (an absent key clears that field), or `null`
 * when there is nothing to write and nothing was there. It writes `beam` ONLY, never `colorTemp`, and only when the product has a spec
 * and its beam differs from the legacy look (`LEGACY_BEAM_DEG`; today the cylinder and deep-recessed 60 degrees): a blanket stamp would
 * give every spot a fixtures entry, and an entry makes the item "existing" for the AI (`existing-suggestions.ts`). A `previous` look
 * (replace or swap) is kept while the new product still takes it, otherwise dropped with `dropped: true`.
 * A product that is not a SPOT has no beam or optic: a previous one is cleared silently (the fields would be inert).
 */
export function stampSpotLook(input: {
  productId: string;
  fixtureType: string;
  previous?: { beam?: number; optic?: Exclude<LightOptic, 'CLEAR'> };
}): SpotStamp | null {
  const { previous } = input;
  const hadPrevious = previous?.beam !== undefined || previous?.optic !== undefined;
  if (input.fixtureType !== 'SPOT') return hadPrevious ? { dropped: false } : null;
  const spec = lightSpecOf(input.productId);
  let beam: number | undefined;
  let optic: Exclude<LightOptic, 'CLEAR'> | undefined;
  let dropped = false;
  if (previous?.beam !== undefined) {
    if (spec === undefined || spec.beamOptions.includes(previous.beam)) beam = previous.beam;
    else dropped = true;
  }
  if (previous?.optic !== undefined) {
    if (spec?.accepts.includes(previous.optic)) optic = previous.optic;
    else dropped = true;
  }
  if (beam === undefined && spec !== undefined && spec.beamDeg !== LEGACY_BEAM_DEG)
    beam = spec.beamDeg;
  if (beam === undefined && optic === undefined && !dropped)
    return hadPrevious ? { dropped: false } : null;
  return {
    ...(beam === undefined ? {} : { beam }),
    ...(optic === undefined ? {} : { optic }),
    dropped,
  };
}
