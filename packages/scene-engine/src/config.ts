/**
 * CV3-01a Part C — a configured module checked against its pinned template revision. Pure and shared by server and
 * editor. Anything the revision does not allow is rejected, never clamped: a size off its range or step, an undeclared
 * option key or value, an unknown finish id. 01b builds `ConfigRevisionPayload` from the template and line tables.
 */
import type { PlacedItemConfig } from '@keyif/scene-schema';

/** One configurable dimension in metres. `standard` sizes inside `[min, max]` are allowed even off the step grid. */
export interface ConfigDimensionRange {
  min: number;
  max: number;
  step?: number;
  standard?: number[];
}

/** A declared option: a closed set of values, or a numeric range. `default` fills it when the config omits it; an
 *  option without a default is required. */
export type ConfigOptionDeclaration =
  | { values: (string | number | boolean)[]; default?: string | number | boolean }
  | { min: number; max: number; step?: number; default?: number };

/** An immutable template revision with the finish ids its line offers, as `resolveConfig` reads it. */
export interface ConfigRevisionPayload {
  productId: string;
  rev: number;
  params: { width: ConfigDimensionRange; height: ConfigDimensionRange; depth: ConfigDimensionRange };
  options: Record<string, ConfigOptionDeclaration>;
  finishes: { frontFinish?: string[]; handle?: string[]; carcass?: string[]; worktop?: string[] };
}

export type ConfigRejectionReason =
  | 'template-product'
  | 'template-rev'
  | 'out-of-range'
  | 'off-step'
  | 'undeclared-option'
  | 'missing-option'
  | 'option-value'
  | 'unknown-finish';

export interface ConfigRejection {
  field: string;
  reason: ConfigRejectionReason;
}

export type ResolvedConfig =
  | { ok: true; config: PlacedItemConfig }
  | { ok: false; rejections: ConfigRejection[] };

/** Floating point tolerance in metres (1 µm): a size off its range or step by more than this is rejected. */
const EPSILON = 1e-6;
const FINISH_FIELDS = ['frontFinish', 'handle', 'carcass', 'worktop'] as const;

const onStep = (value: number, min: number, step: number | undefined) =>
  step === undefined || step <= 0 || Math.abs((value - min) / step - Math.round((value - min) / step)) * step <= EPSILON;

function numberRejection(value: number, range: { min: number; max: number; step?: number; standard?: number[] }): ConfigRejectionReason | null {
  if (value < range.min - EPSILON || value > range.max + EPSILON) return 'out-of-range';
  if (range.standard?.some((size) => Math.abs(size - value) <= EPSILON)) return null;
  return onStep(value, range.min, range.step) ? null : 'off-step';
}

/**
 * The config with declared option defaults filled in, or every rejection (never a corrected value). `productId` is the
 * placed item's product: the revision must belong to it.
 */
export function resolveConfig(revision: ConfigRevisionPayload, config: PlacedItemConfig, productId: string): ResolvedConfig {
  const rejections: ConfigRejection[] = [];
  if (revision.productId !== productId) rejections.push({ field: 'productId', reason: 'template-product' });
  if (config.templateRev !== revision.rev) rejections.push({ field: 'templateRev', reason: 'template-rev' });
  for (const dimension of ['width', 'height', 'depth'] as const) {
    const reason = numberRejection(config[dimension], revision.params[dimension]);
    if (reason) rejections.push({ field: dimension, reason });
  }
  for (const [key, value] of Object.entries(config.options)) {
    const declared = Object.hasOwn(revision.options, key) ? revision.options[key] : undefined;
    if (!declared) {
      rejections.push({ field: `options.${key}`, reason: 'undeclared-option' });
      continue;
    }
    const allowed = 'values' in declared
      ? declared.values.includes(value)
      : typeof value === 'number' && numberRejection(value, declared) === null;
    if (!allowed) rejections.push({ field: `options.${key}`, reason: 'option-value' });
  }
  for (const [key, declared] of Object.entries(revision.options))
    if (declared.default === undefined && !Object.hasOwn(config.options, key))
      rejections.push({ field: `options.${key}`, reason: 'missing-option' });
  for (const field of FINISH_FIELDS) {
    const id = config[field];
    if (id !== undefined && !revision.finishes[field]?.includes(id)) rejections.push({ field, reason: 'unknown-finish' });
  }
  if (rejections.length) return { ok: false, rejections };
  const defaults = Object.fromEntries(
    Object.entries(revision.options).flatMap(([key, declared]) => (declared.default !== undefined ? [[key, declared.default]] : [])),
  );
  return { ok: true, config: { ...config, options: { ...defaults, ...config.options } } };
}
