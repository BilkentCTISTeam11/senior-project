/**
 * CV3-09 §4.2 — the interior of a placed storage config against its revision and line, in one place for `resolveConfig`
 * (rejections), the feasibility check and the module plan (the resolved interior the generators draw). Pure.
 */
import { type ConfigModuleType, type ConfigRevisionPayloadAny, type PlacedItemConfig } from '@keyif/scene-schema';
import { type LineCarcass } from '../carcass/constants';
import { carcassOptionsOf } from '../carcass/options';
import { resolveInterior, storageClearOf, type ResolveInteriorResult } from './interior';

/** What the interior step reads of a config: its size, options and interior. */
export type StorageConfigShape = Pick<PlacedItemConfig, 'width' | 'height' | 'depth' | 'options'> & Partial<Pick<PlacedItemConfig, 'interior'>>;

/**
 * Resolves the interior of `config` (an absent one takes the revision default). The clear box is the envelope less sides,
 * plinth, bottom and top panel and the top box. A corner's legs are provisional until 09c: leg A is the width, leg B the
 * depth, each between its panels.
 */
export function resolveStorageInteriorOf(
  payload: ConfigRevisionPayloadAny,
  moduleType: ConfigModuleType,
  line: LineCarcass,
  config: StorageConfigShape,
): ResolveInteriorResult {
  const declared = 'interior' in payload ? payload.interior : undefined;
  const clear = storageClearOf(config, line, carcassOptionsOf(config.options).topBox);
  return resolveInterior({
    moduleType,
    declared,
    interior: config.interior,
    clearW: moduleType === 'STORAGE_CORNER' ? [clear.clearW, storageClearOf({ width: config.depth, height: config.height }, line).clearW] : clear.clearW,
    clearH: clear.clearH,
    panelT: clear.panelT,
    topBox: clear.topBox,
  });
}
