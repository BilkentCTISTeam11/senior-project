/**
 * CV2-16e0b (spec 2.3, 3.2): the one quantiser of a stretch value. `itemDims`, `effectiveProduct` and `validateScene`
 * all call it, so footprint, price and render read the same derived size (spec 2.3, B3).
 *
 * REPEAT: the length is `caps + n * sliceLen`, `n = round((len - caps) / sliceLen)`, clamped to the spec range and the
 * per-product slice cap. SCALE (and REPEAT without a usable kit): snap to `min + k * step`, clamped to `[min, max]`.
 */
import { PARAM_MAX_SLICES_CEILING, type ParamAxisSpec, type ParamKit, type ParamSpecMeta, type PlacedItemParams, type ProductParamSpec } from '@keyif/scene-schema';

/** The catalogue facts a stretchable product adds to its engine dims (all absent for an ordinary product). */
export interface ParamDims {
  /** The stretch axes of the product's `paramSpec` (exactly one in 16e0). */
  paramAxes?: ParamAxisSpec[];
  /** Worker-derived kit measurements; null/absent when the product has not been measured yet. */
  kit?: ParamKit | null;
  /** The rest of the spec the engine rules need (open, host kinds, slice cap, revision). */
  paramMeta?: ParamSpecMeta;
}

export interface QuantisedParam {
  /** The derived length (metres) on the axis. */
  value: number;
  /** REPEAT slice count; null for SCALE. */
  n: number | null;
  /** The request was outside the allowed range and was clamped. */
  clamped: boolean;
  /** The request was inside the range but not on the grid and was snapped. */
  snapped: boolean;
}

/** Tolerance (metres) below which a value counts as already on the grid. */
export const PARAM_SNAP_EPSILON = 1e-6;

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** The ParamDims of a catalogue spec (the one mapper from the API shape; used by `productDimsOf`). */
export function paramDimsOfSpec(spec: ProductParamSpec | null | undefined): ParamDims {
  if (!spec) return {};
  return {
    paramAxes: spec.axes,
    kit: spec.kit,
    paramMeta: { openEnabled: spec.openEnabled, hostKinds: spec.hostKinds, maxSlices: spec.maxSlices, revision: spec.revision },
  };
}

/** The ParamDims of any product-shaped object: engine dims (`paramAxes`) or an editor product (`paramSpec`). */
export function paramDimsOfProduct(product: object): ParamDims {
  const p = product as ParamDims & { paramSpec?: ProductParamSpec | null };
  if (p.paramAxes?.length) return { paramAxes: p.paramAxes, kit: p.kit ?? null, ...(p.paramMeta ? { paramMeta: p.paramMeta } : {}) };
  return paramDimsOfSpec(p.paramSpec);
}

/** The slice-count window `[nMin, nMax]` of a REPEAT axis, or null when the kit cannot express it. */
function sliceWindow(axis: ParamAxisSpec, kit: ParamKit, maxSlices: number): { caps: number; nMin: number; nMax: number } | null {
  const caps = kit.capStartLen + kit.capEndLen;
  const nMin = Math.max(0, Math.ceil((axis.min - caps) / kit.sliceLen - 1e-6));
  // A slice cap below the minimum count: pin to the cap (every request is clamped), never fall back to the SCALE grid.
  if (maxSlices < nMin) return { caps, nMin: maxSlices, nMax: maxSlices };
  const nMax = Math.min(maxSlices, Math.floor((axis.max - caps) / kit.sliceLen + 1e-6));
  return nMax >= nMin ? { caps, nMin, nMax } : null;
}

/** Quantise `requested` metres on `axis`. `kit` and `maxSlices` only matter for REPEAT. */
export function quantiseParam(axis: ParamAxisSpec, kit: ParamKit | null | undefined, maxSlices: number, requested: number): QuantisedParam {
  if (axis.mode === 'REPEAT' && kit) {
    const win = sliceWindow(axis, kit, maxSlices);
    if (win) {
      const raw = Math.round((requested - win.caps) / kit.sliceLen);
      const n = Math.min(win.nMax, Math.max(win.nMin, raw));
      const value = round6(win.caps + n * kit.sliceLen);
      const clamped = n !== raw;
      return { value, n, clamped, snapped: !clamped && Math.abs(value - requested) > PARAM_SNAP_EPSILON };
    }
  }
  const steps = Math.round((axis.max - axis.min) / axis.step);
  const raw = Math.round((requested - axis.min) / axis.step);
  const k = Math.min(steps, Math.max(0, raw));
  const value = round6(axis.min + k * axis.step);
  const clamped = k !== raw;
  return { value, n: null, clamped, snapped: !clamped && Math.abs(value - requested) > PARAM_SNAP_EPSILON };
}

/** The stretched axis and its quantised length for these params, or null when the item keeps its default size. */
export function stretchOf(dims: ParamDims, params: PlacedItemParams | undefined): ({ axis: ParamAxisSpec['axis'] } & QuantisedParam) | null {
  const axis = dims.paramAxes?.[0];
  if (!axis || !params) return null;
  const requested = params[axis.axis];
  if (requested === undefined) return null;
  return { axis: axis.axis, ...quantiseParam(axis, dims.kit, dims.paramMeta?.maxSlices ?? PARAM_MAX_SLICES_CEILING, requested) };
}
