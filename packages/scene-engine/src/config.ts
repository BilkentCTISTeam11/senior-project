/**
 * CV3-01a Part C — a configured module checked against its pinned template revision. Pure and shared by server and
 * editor. Anything the revision does not allow is rejected, never clamped: a size off its range or step, an undeclared
 * option key or value, an unknown finish id. CV3-01b: the revision payload type is derived from the scene-schema
 * `ConfigRevisionPayloadSchema`; the allowed finish ids are not in the payload but come from the line option catalogue,
 * filtered by the revision's `finishKinds` (`allowedFinishIds`). CV3-02a: a config that passes the ranges must also be
 * buildable by its carcass generator (`infeasible`).
 */
import {
  CONFIG_FINISH_KINDS,
  isStorageModuleType,
  type ConfigFinishKind,
  type ConfigLineOptions,
  type ConfigModuleType,
  type ConfigRevisionPayloadAny,
  type PlacedItemConfig,
} from '@keyif/scene-schema';
import { type LineCarcass } from './carcass/constants';
import { carcassConfigIssues } from './carcass/feasibility';
import { carcassOptionsOf } from './carcass/options';
import { resolveInterior, storageClearOf } from './storage/interior';

export type { ConfigDimensionRange, ConfigOptionDeclaration, ConfigRevisionPayload } from '@keyif/scene-schema';

/** The finish ids a configured module may use, per finish field. */
export type ConfigFinishIds = Partial<Record<ConfigFinishKind, readonly string[]>>;

/** A pinned revision as `resolveConfig` reads it: its key columns, its payload and the finishes its line offers. */
export interface ResolvableRevision {
  productId: string;
  rev: number;
  payload: ConfigRevisionPayloadAny;
  finishes: ConfigFinishIds;
  /**
   * CV3-02a §5: the template's module type and its line's carcass, for the feasibility check. `null` skips it on purpose
   * (only the admin API's default-size check, which runs the full write-time feasibility check separately).
   */
  carcass: { moduleType: ConfigModuleType; line: LineCarcass } | null;
}

/**
 * The finish ids of a line catalogue for the kinds a revision offers. With `includeHidden: false` (new or changed
 * configs) hidden entries are left out; with `true` (unchanged stored configs, C1) they stay valid. Ids are never
 * removed from a catalogue (CV3-01b §3.2), so a stored id always resolves.
 */
export function allowedFinishIds(
  finishKinds: readonly ConfigFinishKind[],
  lineOptions: ConfigLineOptions,
  { includeHidden }: { includeHidden: boolean },
): ConfigFinishIds {
  const out: ConfigFinishIds = {};
  for (const kind of CONFIG_FINISH_KINDS)
    if (finishKinds.includes(kind))
      out[kind] = lineOptions[kind].filter((o) => includeHidden || !o.hidden).map((o) => o.id);
  return out;
}

export type ConfigRejectionReason =
  | 'template-product'
  | 'template-rev'
  | 'out-of-range'
  | 'off-step'
  | 'undeclared-option'
  | 'missing-option'
  | 'option-value'
  | 'unknown-finish'
  | 'infeasible';

export interface ConfigRejection {
  field: string;
  reason: ConfigRejectionReason;
}

export type ResolvedConfig =
  | { ok: true; config: PlacedItemConfig }
  | { ok: false; rejections: ConfigRejection[] };

/** Floating point tolerance in metres (1 µm): a size off its range or step by more than this is rejected. */
const EPSILON = 1e-6;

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
export function resolveConfig(revision: ResolvableRevision, config: PlacedItemConfig, productId: string): ResolvedConfig {
  const rejections: ConfigRejection[] = [];
  const payload = revision.payload;
  if (revision.productId !== productId) rejections.push({ field: 'productId', reason: 'template-product' });
  if (config.templateRev !== revision.rev) rejections.push({ field: 'templateRev', reason: 'template-rev' });
  for (const dimension of ['width', 'height', 'depth'] as const) {
    const reason = numberRejection(config[dimension], payload.params[dimension]);
    if (reason) rejections.push({ field: dimension, reason });
  }
  for (const [key, value] of Object.entries(config.options)) {
    const declared = Object.hasOwn(payload.options, key) ? payload.options[key] : undefined;
    if (!declared) {
      rejections.push({ field: `options.${key}`, reason: 'undeclared-option' });
      continue;
    }
    const allowed = 'values' in declared
      ? declared.values.includes(value)
      : typeof value === 'number' && numberRejection(value, declared) === null;
    if (!allowed) rejections.push({ field: `options.${key}`, reason: 'option-value' });
  }
  for (const [key, declared] of Object.entries(payload.options))
    if (declared.default === undefined && !Object.hasOwn(config.options, key))
      rejections.push({ field: `options.${key}`, reason: 'missing-option' });
  for (const field of CONFIG_FINISH_KINDS) {
    const id = config[field];
    if (id !== undefined && !revision.finishes[field]?.includes(id)) rejections.push({ field, reason: 'unknown-finish' });
  }
  if (rejections.length) return { ok: false, rejections };
  const defaults = Object.fromEntries(
    Object.entries(payload.options).flatMap(([key, declared]) => (declared.default !== undefined ? [[key, declared.default]] : [])),
  );
  let resolved: PlacedItemConfig = { ...config, options: { ...defaults, ...config.options } };
  // CV3-09 §4.2: storage modules also resolve their interior (rejected, never clamped); an absent one takes the default.
  if (revision.carcass && isStorageModuleType(revision.carcass.moduleType)) {
    const step = resolveStorageInterior(payload, revision.carcass.moduleType, revision.carcass.line, resolved);
    if (!step.ok) return step;
    resolved = step.config;
  }
  // CV3-02a: in range but not buildable (e.g. a custom width with one door wider than 0.60 m). Field `carcass.<reason>`.
  if (revision.carcass) {
    const firstSlotKind = payload.slots?.[0]?.kind;
    const issues = carcassConfigIssues({
      moduleType: revision.carcass.moduleType,
      ...(firstSlotKind ? { firstSlotKind } : {}),
      width: resolved.width,
      height: resolved.height,
      depth: resolved.depth,
      options: resolved.options,
      line: revision.carcass.line,
    });
    const reasons = [...new Set(issues.map((i) => i.reason))];
    if (reasons.length) return { ok: false, rejections: reasons.map((reason) => ({ field: `carcass.${reason}`, reason: 'infeasible' })) };
  }
  return { ok: true, config: resolved };
}

/**
 * CV3-09 §4.2: the interior step of `resolveConfig` for a storage module type: the config with `interior` filled from the
 * revision default when absent (not for a filler or end panel, which carry none), or one rejection per reason, field
 * `interior.<reason>`. The clear box is the envelope less sides, plinth, bottom and top panel and the top box.
 */
export function resolveStorageInterior(
  payload: ConfigRevisionPayloadAny,
  moduleType: ConfigModuleType,
  line: LineCarcass,
  config: PlacedItemConfig,
): { ok: true; config: PlacedItemConfig } | { ok: false; rejections: ConfigRejection[] } {
  const declared = 'interior' in payload ? payload.interior : undefined;
  const clear = storageClearOf(config, line, carcassOptionsOf(config.options).topBox);
  const result = resolveInterior({
    moduleType,
    declared,
    interior: config.interior,
    // A corner's legs are provisional until 09c: leg A is the width, leg B the depth, each between its panels.
    clearW: moduleType === 'STORAGE_CORNER' ? [clear.clearW, storageClearOf({ width: config.depth, height: config.height }, line).clearW] : clear.clearW,
    clearH: clear.clearH,
    panelT: clear.panelT,
    topBox: clear.topBox,
  });
  if (!result.ok) {
    const reasons = [...new Set(result.issues.map((i) => i.reason))];
    return { ok: false, rejections: reasons.map((reason) => ({ field: `interior.${reason}`, reason: 'infeasible' })) };
  }
  const carries = declared !== undefined && moduleType !== 'STORAGE_FILLER' && moduleType !== 'STORAGE_END_PANEL';
  return { ok: true, config: carries ? { ...config, interior: config.interior ?? declared.default } : config };
}
