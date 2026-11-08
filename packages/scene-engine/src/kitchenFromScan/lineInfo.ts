/** M9-1e-A §2 — the line's templates as the adapter reads them: ranges, options and finishes from the live catalogue. */
import type { ConfigDimensionRange, ConfigFinishKind, ConfigRevisionPayload } from '@keyif/scene-schema';
import type { TemplateCatalogEntry } from '../templateCatalog';
import type { KitchenFromScanInput, SeedKey, TemplateRef } from './types';

export interface Tpl {
  seed: SeedKey;
  ref: TemplateRef;
  entry: TemplateCatalogEntry;
  payload: ConfigRevisionPayload;
}

export interface LineInfo {
  tpl(seed: SeedKey): Tpl | undefined;
  /** The line (any template's entry): finish catalogue and carcass defaults. */
  line: TemplateCatalogEntry | undefined;
}

export function lineInfoOf(catalog: KitchenFromScanInput['catalog']): LineInfo {
  const cache = new Map<SeedKey, Tpl | undefined>();
  const tpl = (seed: SeedKey): Tpl | undefined => {
    if (cache.has(seed)) return cache.get(seed);
    const ref = catalog.bySeedKey[seed];
    const entry = ref ? catalog.templates.get(ref.productId) : undefined;
    const payload = entry && ref ? entry.revisions.get(ref.templateRev) : undefined;
    const out = ref && entry && payload && entry.available ? { seed, ref, entry, payload } : undefined;
    cache.set(seed, out);
    return out;
  };
  return { tpl, line: tpl('alt-dolap')?.entry ?? tpl('ust-dolap')?.entry };
}

const cm = (m: number) => Math.round(m * 100);

/** The value on the range's step grid nearest to `v`, inside the range. */
export function snapToRange(range: ConfigDimensionRange, v: number): number {
  const clamped = Math.min(range.max, Math.max(range.min, v));
  if (!range.step) return clamped;
  const steps = Math.round((clamped - range.min) / range.step);
  return Math.min(range.max, Math.round((range.min + steps * range.step) * 1000) / 1000);
}

/** The standard value (or the on-step value if there is none) nearest to `v`; ties go to the lower. */
export function nearestStandard(range: ConfigDimensionRange, v: number): number {
  const list = range.standard?.length ? [...range.standard].sort((a, b) => a - b) : [snapToRange(range, v)];
  let best = list[0]!;
  for (const s of list) if (Math.abs(s - v) < Math.abs(best - v) - 1e-9) best = s;
  return best;
}

export const round2 = (v: number) => Math.round(v * 100) / 100;
export const round3 = (v: number) => Math.round(v * 1000) / 1000;
export { cm };

export const offersFinish = (t: Tpl, kind: ConfigFinishKind): boolean => t.payload.finishKinds.includes(kind);
