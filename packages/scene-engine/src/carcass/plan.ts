/**
 * CV3-04 §4.2 (M2) — the one decision of how a configured module is built, shared by the web's module plan and the run
 * parts: the item's **pinned** revision with hidden finishes allowed (a stored item keeps its look), `resolveConfig`
 * (ranges, options, finishes, feasibility) and the line's own carcass. Null means the proxy box: no catalogue entry, the
 * line's carcass was not read (`lineCarcassKnown`, CV3-02a review 13), the pinned revision is missing, or the config is
 * rejected. Moved here from the web's `configuredModulePlan`, so a module and its run always decide alike.
 */
import { isStorageModuleType, type PlacedItemConfig } from '@keyif/scene-schema';
import { allowedFinishIds, resolveConfig } from '../config';
import { resolveStorageInteriorOf } from '../storage/resolve';
import type { TemplateCatalogEntry } from '../templateCatalog';
import { handleStyleOf } from './constants';
import { carcassInputOf } from './feasibility';
import type { CarcassInput } from './parts';

export interface ModuleCarcassPlan {
  /** The generator input, standalone (`inRun: false`); the caller sets `inRun`. */
  input: CarcassInput;
  /** The config with the declared option defaults filled in. */
  config: PlacedItemConfig;
}

/** The generator input of a placed configured module and its resolved config, or null for the proxy box. */
export function moduleCarcassPlan(
  entry: TemplateCatalogEntry | undefined,
  productId: string,
  config: PlacedItemConfig,
): ModuleCarcassPlan | null {
  if (!entry?.lineCarcassKnown) return null;
  const payload = entry.revisions.get(config.templateRev);
  if (!payload) return null;
  const resolved = resolveConfig(
    {
      productId,
      rev: config.templateRev,
      payload,
      finishes: allowedFinishIds(payload.finishKinds, entry.lineOptions, { includeHidden: true }),
      carcass: { moduleType: entry.moduleType, line: entry.lineCarcass },
    },
    config,
    productId,
  );
  if (!resolved.ok) return null;
  const handleId = resolved.config.handle;
  const handle = handleId === undefined ? undefined : entry.lineOptions.handle.find((o) => o.id === handleId);
  // CV3-09: a storage module is drawn from its resolved interior (the config's, or the revision default).
  const interior = isStorageModuleType(entry.moduleType) ? resolveStorageInteriorOf(payload, entry.moduleType, entry.lineCarcass, resolved.config) : null;
  if (interior && !interior.ok) return null;
  return {
    input: carcassInputOf(entry.moduleType, payload, resolved.config, entry.lineCarcass, {
      handle: handleStyleOf(handle?.materialKey),
      inRun: false,
      ...(interior ? { interior: interior.interior } : {}),
    }),
    config: resolved.config,
  };
}

/** §4.2: the generator input of a placed configured module (`inRun: false`), or null for the proxy box. */
export const moduleCarcassInput = (entry: TemplateCatalogEntry | undefined, productId: string, config: PlacedItemConfig): CarcassInput | null =>
  moduleCarcassPlan(entry, productId, config)?.input ?? null;
