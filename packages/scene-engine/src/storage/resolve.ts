/**
 * CV3-09 §4.2 — the interior of a placed storage config against its revision and line, in one place for `resolveConfig`
 * (rejections), the feasibility check and the module plan (the resolved interior the generators draw). Pure.
 */
import { type ConfigModuleType, type ConfigRevisionPayloadAny, type PlacedItemConfig } from '@keyif/scene-schema';
import { type LineCarcass } from '../carcass/constants';
import { carcassOptionsOf } from '../carcass/options';
import { cornerLegsOf } from './corner';
import { resolveInterior, storageClearOf, type ResolveInteriorResult } from './interior';

/** What the interior step reads of a config: its size, options and interior. */
export type StorageConfigShape = Pick<PlacedItemConfig, 'width' | 'height' | 'depth' | 'options'> & Partial<Pick<PlacedItemConfig, 'interior'>>;

/**
 * Resolves the interior of `config` (an absent one takes the revision default). The clear box is the envelope less sides,
 * plinth, bottom and top panel and the top box. A corner's bays are its two legs (`cornerLegsOf`); a corner without a valid
 * `legDepth` option is `envelope`.
 */
export function resolveStorageInteriorOf(
  payload: ConfigRevisionPayloadAny,
  moduleType: ConfigModuleType,
  line: LineCarcass,
  config: StorageConfigShape,
): ResolveInteriorResult {
  const declared = 'interior' in payload ? payload.interior : undefined;
  const options = carcassOptionsOf(config.options);
  const clear = storageClearOf(config, line, options.topBox);
  let clearW: number | readonly [number, number] = clear.clearW;
  if (moduleType === 'STORAGE_CORNER') {
    if (options.legDepth === undefined) return { ok: false, issues: [{ reason: 'envelope' }] };
    const legs = cornerLegsOf(config.width, config.depth, options.legDepth, line);
    clearW = [legs.clearA, legs.clearB];
  }
  return resolveInterior({
    moduleType,
    declared,
    interior: config.interior,
    clearW,
    clearH: clear.clearH,
    panelT: clear.panelT,
    topBox: clear.topBox,
  });
}
