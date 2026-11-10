/**
 * CV2-16e0b (spec 6.1): the catalogue-dependent item param rules, pure and shared by the server and the editor.
 * `PARAM_EXCLUSIVE` (16e0a) is structural and stays in `validation.ts`; host binding rules (HOST_INVALID, HOST_LOST,
 * HOST_SPAN_OUT_OF_WALL, HOST_POSE_STALE) arrive with 16e0g.
 *
 * "New or changed" is diffed against the stored scene (the baseline), the same method 50-A and 16d0 use: without a
 * baseline every value counts as new. The server never rewrites a value; the editor snaps (16e0e).
 */
import { PARAM_AXIS_NAMES, PARAM_MAX_SLICES_CEILING, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { quantiseParam, type ParamDims } from './paramQuant';
import type { PlacementIssue } from './validation';

/** Per stored item: the canonical JSON of its `params` and `host` (absent = none). */
export type ItemParamsBaseline = ReadonlyMap<string, { params?: string; host?: string }>;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

/** The stored scene's params/host, to tell a new or changed value from one that is merely kept. */
export function itemParamsBaselineOf(stored: Pick<SceneDocument, 'items'>): ItemParamsBaseline {
  return new Map(
    stored.items
      .filter((i) => i.params !== undefined || i.host !== undefined)
      .map((i) => [
        i.id,
        {
          ...(i.params !== undefined ? { params: canonical(i.params) } : {}),
          ...(i.host !== undefined ? { host: canonical(i.host) } : {}),
        },
      ]),
  );
}

export function paramSpecIssues(
  scene: Pick<SceneDocument, 'items'>,
  products: ReadonlyMap<string, ParamDims>,
  baseline?: ItemParamsBaseline,
): PlacementIssue[] {
  const issues: PlacementIssue[] = [];
  const add = (item: PlacedItem, code: PlacementIssue['code'], severity: PlacementIssue['severity'], message: string, details: Record<string, string | number>) =>
    issues.push({ code, severity, itemIds: [item.id], message, details });
  for (const item of scene.items) {
    if (item.params === undefined && item.host === undefined) continue;
    const dims = products.get(item.productId);
    if (!dims) continue; // UNKNOWN_PRODUCT is reported by the placement pass
    const before = baseline?.get(item.id);
    const paramsChanged = item.params !== undefined && before?.params !== canonical(item.params);
    const hostChanged = item.host !== undefined && before?.host !== canonical(item.host);
    // A value kept as stored only warns when the catalogue moved under it (a spec revised or gone), so such a design stays saveable.
    const notAllowed = paramsChanged || hostChanged ? 'BLOCK' : 'WARNING';
    const axis = dims.paramAxes?.[0];
    if (!axis) {
      add(item, 'PARAM_NOT_ALLOWED', notAllowed, 'This product cannot be resized or hosted.', { reason: 'no-spec' });
      continue;
    }
    if (item.params !== undefined) {
      for (const name of PARAM_AXIS_NAMES)
        if (name !== axis.axis && item.params[name] !== undefined)
          add(item, 'PARAM_NOT_ALLOWED', paramsChanged ? 'BLOCK' : 'WARNING', 'This product cannot be resized on that axis.', { reason: 'axis', axis: name });
      if (item.params.open !== undefined && !dims.paramMeta?.openEnabled)
        add(item, 'PARAM_NOT_ALLOWED', paramsChanged ? 'BLOCK' : 'WARNING', 'This product cannot be opened or closed.', { reason: 'open' });
      const requested = item.params[axis.axis];
      if (requested !== undefined) {
        const q = quantiseParam(axis, dims.kit, dims.paramMeta?.maxSlices ?? PARAM_MAX_SLICES_CEILING, requested);
        if (q.clamped)
          add(item, 'PARAM_OUT_OF_RANGE', paramsChanged ? 'BLOCK' : 'WARNING', 'This size is outside the range the product allows.', {
            axis: axis.axis,
            requested,
            nearest: q.value,
            min: axis.min,
            max: axis.max,
          });
        else if (q.snapped)
          add(item, 'PARAM_OFF_STEP', 'WARNING', 'This size is not on a whole step of the product.', { axis: axis.axis, requested, nearest: q.value });
      }
    }
    if (item.host !== undefined && !dims.paramMeta?.hostKinds.includes(item.host.kind))
      add(item, 'HOST_KIND_NOT_ALLOWED', hostChanged ? 'BLOCK' : 'WARNING', 'This product cannot be bound to that kind of host.', { kind: item.host.kind });
  }
  return issues;
}
