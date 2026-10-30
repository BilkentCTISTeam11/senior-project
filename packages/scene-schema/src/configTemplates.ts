/**
 * CV3-01b — configurable template contracts: the immutable revision payload (versioned), the line option catalogue and
 * the line carcass defaults. Shapes only, plus the pure write-time checks the admin API runs before it stores a row.
 * A stored row is always read back with the schema of its own `payloadVersion`, so tightening a later version never
 * makes a pinned revision unreadable; the write-time checks (`configRevisionPayloadIssues`, the catalogue rules) are
 * deliberately not part of the read schemas.
 */
import { z } from 'zod';
import {
  CONFIG_DIMENSION_MAX,
  CONFIG_OPTIONS_MAX,
  ConfigOptionIdSchema,
  ConfigOptionKeySchema,
  ConfigOptionValueSchema,
  noReservedOptionKeys,
} from './configPrimitives';

/** The category leaf reserved for template products (exclusive both ways; HIDDEN until 05a). */
export const CONFIG_MODULE_CATEGORY_SLUG = 'mutfak-modulu';

/** The appliance or sink kind a template slot holds (plan §4.1; SINK and HOB use the CV2-09 recess). */
export const SlotKindSchema = z.enum(['OVEN_TALL', 'OVEN_UNDER', 'DISHWASHER', 'FRIDGE_INT', 'MICRO', 'SINK', 'HOB']);
export type SlotKind = z.infer<typeof SlotKindSchema>;

/** Kitchen module types (plan §4.1); storage types arrive with the STORAGE lines. */
export const ConfigModuleTypeSchema = z.enum([
  'BASE',
  'BASE_SINK',
  'BASE_DRAWER',
  'BASE_CORNER_L',
  'BASE_CORNER_BLIND',
  'WALL',
  'WALL_CORNER',
  'TALL',
  'TALL_APPLIANCE',
  'FILLER',
  'END_PANEL',
]);
export type ConfigModuleType = z.infer<typeof ConfigModuleTypeSchema>;

/** A template product's `anchorType` follows its module type (plan §4.1: no extra `allowedAnchors`). */
export const CONFIG_MODULE_ANCHOR: Readonly<Record<ConfigModuleType, 'FLOOR' | 'WALL'>> = {
  BASE: 'FLOOR',
  BASE_SINK: 'FLOOR',
  BASE_DRAWER: 'FLOOR',
  BASE_CORNER_L: 'FLOOR',
  BASE_CORNER_BLIND: 'FLOOR',
  WALL: 'WALL',
  WALL_CORNER: 'WALL',
  TALL: 'FLOOR',
  TALL_APPLIANCE: 'FLOOR',
  FILLER: 'FLOOR',
  END_PANEL: 'FLOOR',
};

/** The finish fields of a placed `config`; a revision names the kinds it offers, the line names the ids. */
export const ConfigFinishKindSchema = z.enum(['frontFinish', 'handle', 'carcass', 'worktop']);
export type ConfigFinishKind = z.infer<typeof ConfigFinishKindSchema>;
export const CONFIG_FINISH_KINDS: readonly ConfigFinishKind[] = ConfigFinishKindSchema.options;

// ───────────────────────────── revision payload ─────────────────────────────

/** The current payload version written by the admin API. */
export const CONFIG_PAYLOAD_VERSION = 1 as const;
/** A revision payload is at most this many bytes of UTF-8 JSON. */
export const CONFIG_REVISION_PAYLOAD_MAX_BYTES = 32 * 1024;
/** Slots per template; equals the engine's `SLOT_GUESTS_PER_HOST` (a test keeps them in step). */
export const CONFIG_TEMPLATE_SLOTS_MAX = 4;

const DimensionRangeSchema = z
  .object({
    min: z.number().finite().positive(),
    max: z.number().finite().positive(),
    step: z.number().finite().positive().optional(),
    standard: z.array(z.number().finite().positive()).max(32).optional(),
  })
  .strict();

const OptionDeclarationSchema = z.union([
  z.object({ values: z.array(ConfigOptionValueSchema).min(1).max(32), default: ConfigOptionValueSchema.optional() }).strict(),
  z
    .object({
      min: z.number().finite(),
      max: z.number().finite(),
      step: z.number().finite().positive().optional(),
      default: z.number().finite().optional(),
    })
    .strict(),
]);

const OptionDeclarationsSchema = z
  .custom<unknown>(noReservedOptionKeys)
  .pipe(z.record(ConfigOptionKeySchema, OptionDeclarationSchema).refine((o) => Object.keys(o).length <= CONFIG_OPTIONS_MAX));

const TemplateSlotSchema = z
  .object({
    key: ConfigOptionIdSchema,
    kind: SlotKindSchema,
    acceptsCategoryIds: z.array(z.string().min(1).max(64)).min(1).max(32),
  })
  .strict();

/**
 * Payload version 1 (CV3-01b §3.1). The key columns (`productId`, `rev`) are not stored in it, and the allowed finish
 * ids are not either: they come from the line catalogue at read time, filtered by `finishKinds`.
 */
export const ConfigRevisionPayloadV1Schema = z
  .object({
    params: z.object({ width: DimensionRangeSchema, height: DimensionRangeSchema, depth: DimensionRangeSchema }).strict(),
    options: OptionDeclarationsSchema,
    finishKinds: z.array(ConfigFinishKindSchema).max(CONFIG_FINISH_KINDS.length),
    slots: z.array(TemplateSlotSchema).max(16).optional(),
    // Review S (deep JSON): free-form `layout` arrives with 02, which defines its shape; until then it is refused.
    layout: z.never().optional(),
  })
  .strict();

/**
 * The payload schema the admin API writes (the current version). Review C10: today this IS the version-1 read schema,
 * and must stay so: a stricter write rule goes into `configRevisionPayloadIssues` (write-time only) or into a new
 * version, never into `ConfigRevisionPayloadV1Schema`, so a pinned version-1 revision always stays readable.
 */
export const ConfigRevisionPayloadSchema = ConfigRevisionPayloadV1Schema;
export type ConfigRevisionPayload = z.infer<typeof ConfigRevisionPayloadV1Schema>;
export type ConfigDimensionRange = ConfigRevisionPayload['params']['width'];
export type ConfigOptionDeclaration = z.infer<typeof OptionDeclarationSchema>;
export type ConfigTemplateSlot = z.infer<typeof TemplateSlotSchema>;

/** The read schema of a stored payload version, or undefined for a version this build does not know. */
export function configRevisionPayloadSchemaFor(version: number): typeof ConfigRevisionPayloadV1Schema | undefined {
  return version === 1 ? ConfigRevisionPayloadV1Schema : undefined;
}

/** A write-time finding: where (`params.width.standard[2]`) and what. */
export interface ConfigContentIssue {
  path: string;
  code: string;
}

const EPSILON = 1e-6;
const onStep = (value: number, min: number, step: number | undefined) =>
  step === undefined || Math.abs((value - min) / step - Math.round((value - min) / step)) * step <= EPSILON;

/** UTF-8 length of the compact JSON, without depending on a platform encoder. */
export function jsonByteLength(value: unknown): number {
  const text = JSON.stringify(value) ?? '';
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

const duplicates = <T>(values: readonly T[]) => values.filter((v, i) => values.indexOf(v) !== i);

/**
 * The checks a new revision must pass on top of its schema (§3.1): every range has `min ≤ max` and stays within the
 * configured-size ceiling, standard sizes lie inside the range and on its step, option defaults are declared values,
 * finish kinds and slot keys are unique, at most `CONFIG_TEMPLATE_SLOTS_MAX` slots, and at most 32 kB. Category ids
 * and the default configuration need the database and the engine; the admin API checks those.
 */
export function configRevisionPayloadIssues(payload: ConfigRevisionPayload): ConfigContentIssue[] {
  const issues: ConfigContentIssue[] = [];
  if (jsonByteLength(payload) > CONFIG_REVISION_PAYLOAD_MAX_BYTES) issues.push({ path: '', code: 'too-large' });
  for (const axis of ['width', 'height', 'depth'] as const) {
    const range = payload.params[axis];
    const path = `params.${axis}`;
    if (range.min > range.max) issues.push({ path, code: 'range-inverted' });
    if (range.max > CONFIG_DIMENSION_MAX[axis]) issues.push({ path, code: 'range-too-large' });
    for (const [i, size] of (range.standard ?? []).entries()) {
      if (size < range.min - EPSILON || size > range.max + EPSILON) issues.push({ path: `${path}.standard[${i}]`, code: 'standard-outside' });
      else if (!onStep(size, range.min, range.step)) issues.push({ path: `${path}.standard[${i}]`, code: 'standard-off-step' });
    }
  }
  for (const [key, declared] of Object.entries(payload.options)) {
    const path = `options.${key}`;
    if ('values' in declared) {
      if (duplicates(declared.values).length) issues.push({ path, code: 'duplicate' });
      if (declared.default !== undefined && !declared.values.includes(declared.default)) issues.push({ path, code: 'default-invalid' });
      continue;
    }
    if (declared.min > declared.max) issues.push({ path, code: 'range-inverted' });
    else if (
      declared.default !== undefined &&
      (declared.default < declared.min - EPSILON || declared.default > declared.max + EPSILON || !onStep(declared.default, declared.min, declared.step))
    )
      issues.push({ path, code: 'default-invalid' });
  }
  if (duplicates(payload.finishKinds).length) issues.push({ path: 'finishKinds', code: 'duplicate' });
  const slots = payload.slots ?? [];
  if (slots.length > CONFIG_TEMPLATE_SLOTS_MAX) issues.push({ path: 'slots', code: 'too-many' });
  for (const key of new Set(duplicates(slots.map((s) => s.key)))) issues.push({ path: `slots.${key}`, code: 'duplicate' });
  for (const slot of slots)
    if (duplicates(slot.acceptsCategoryIds).length) issues.push({ path: `slots.${slot.key}.acceptsCategoryIds`, code: 'duplicate' });
  return issues;
}

// ───────────────────────────── line option catalogue ─────────────────────────────

/** Entries per finish kind and the catalogue size (§3.2). */
export const CONFIG_LINE_OPTIONS_PER_KIND_MAX = 64;
export const CONFIG_LINE_OPTIONS_MAX_BYTES = 32 * 1024;

export const ConfigLineOptionSchema = z
  .object({
    id: ConfigOptionIdSchema,
    labelTr: z.string().trim().min(1).max(80),
    labelEn: z.string().trim().min(1).max(80),
    colourHex: z.string().regex(/^#[0-9a-f]{6}$/).optional(),
    materialKey: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/).optional(),
    tier: z.number().int().min(0).max(9).optional(),
    hidden: z.boolean().optional(),
  })
  .strict();
export type ConfigLineOption = z.infer<typeof ConfigLineOptionSchema>;

const OptionListSchema = z.array(ConfigLineOptionSchema).max(CONFIG_LINE_OPTIONS_PER_KIND_MAX).default([]);

/** A line's option catalogue: ids unique per kind, at most 64 entries per kind and 32 kB in all. */
export const ConfigLineOptionsSchema = z
  .object({ frontFinish: OptionListSchema, handle: OptionListSchema, carcass: OptionListSchema, worktop: OptionListSchema })
  .strict()
  .superRefine((options, ctx) => {
    for (const kind of CONFIG_FINISH_KINDS)
      for (const id of new Set(duplicates(options[kind].map((o) => o.id))))
        ctx.addIssue({ code: 'custom', path: [kind], message: `duplicate id ${id}` });
    if (jsonByteLength(options) > CONFIG_LINE_OPTIONS_MAX_BYTES) ctx.addIssue({ code: 'custom', path: [], message: 'too large' });
  });
export type ConfigLineOptions = z.infer<typeof ConfigLineOptionsSchema>;

/** The fields that change how a stored design looks or is priced; labels are display text and stay editable. */
const sameEntry = (a: ConfigLineOption, b: ConfigLineOption) => {
  const { hidden: _a, labelTr: _at, labelEn: _ae, ...left } = a;
  const { hidden: _b, labelTr: _bt, labelEn: _be, ...right } = b;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]) as Set<keyof typeof left>;
  return [...keys].every((key) => left[key] === right[key]);
};

/**
 * §3.2 "add or hide only" (rev 2.1): every stored entry stays under its kind with the same id, `colourHex`, `materialKey`
 * and `tier`; only its `hidden` flag and its labels (`labelTr`, `labelEn`, display text, audited) may change. New
 * entries may be added. Placed configs keep working because no id ever disappears.
 */
export function configLineOptionsChangeIssues(before: ConfigLineOptions, after: ConfigLineOptions): ConfigContentIssue[] {
  const issues: ConfigContentIssue[] = [];
  for (const kind of CONFIG_FINISH_KINDS) {
    const next = new Map(after[kind].map((o) => [o.id, o]));
    for (const entry of before[kind]) {
      const kept = next.get(entry.id);
      if (!kept) issues.push({ path: `${kind}.${entry.id}`, code: 'removed' });
      else if (!sameEntry(entry, kept)) issues.push({ path: `${kind}.${entry.id}`, code: 'changed' });
    }
  }
  return issues;
}

/** Line-wide carcass defaults in metres (plan §4.1); every key optional, read by the 02 geometry. */
export const ConfigLineCarcassDefaultsSchema = z
  .object({
    panelT: z.number().finite().min(0).max(0.1),
    backT: z.number().finite().min(0).max(0.1),
    plinthH: z.number().finite().min(0).max(0.5),
    worktopT: z.number().finite().min(0).max(0.2),
    toeRecess: z.number().finite().min(0).max(0.3),
    wallUnitBottom: z.number().finite().min(0).max(CONFIG_DIMENSION_MAX.height),
  })
  .partial()
  .strict();
export type ConfigLineCarcassDefaults = z.infer<typeof ConfigLineCarcassDefaultsSchema>;
