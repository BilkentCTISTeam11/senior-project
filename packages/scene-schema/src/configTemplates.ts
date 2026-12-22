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
  jsonByteLength,
  noReservedOptionKeys,
} from './configPrimitives';
import { STORAGE_BAYS_MAX, STORAGE_ZONES_MAX, StorageInteriorSchema, StorageZoneFrontSchema, StorageZoneKindSchema } from './storageInterior';

/** The category leaf reserved for kitchen template products (exclusive both ways; HIDDEN until 05a). */
export const CONFIG_MODULE_CATEGORY_SLUG = 'mutfak-modulu';

/**
 * CV3-09 §6 / R4: one reserved leaf per line kind. A template's category is the leaf of its line's kind; each leaf holds template
 * products only. `CONFIG_MODULE_CATEGORY_SLUG` stays exported as the kitchen value.
 */
export const CONFIG_MODULE_CATEGORY_SLUGS = { KITCHEN: 'mutfak-modulu', STORAGE: 'dolap-modulu' } as const;
export type ConfigLineKindKey = keyof typeof CONFIG_MODULE_CATEGORY_SLUGS;

/** Whether the slug is one of the reserved template leaves (kitchen or storage). */
export const isConfigModuleCategorySlug = (slug: string | null | undefined): boolean =>
  slug === CONFIG_MODULE_CATEGORY_SLUGS.KITCHEN || slug === CONFIG_MODULE_CATEGORY_SLUGS.STORAGE;

/** Which line kind a module type belongs to: a storage type needs a STORAGE line, every other type a KITCHEN line. */
export const lineKindOfModuleType = (type: ConfigModuleType): ConfigLineKindKey => (isStorageModuleType(type) ? 'STORAGE' : 'KITCHEN');

/** The appliance or sink kind a template slot holds (plan §4.1; SINK and HOB use the CV2-09 recess). */
export const SlotKindSchema = z.enum(['OVEN_TALL', 'OVEN_UNDER', 'DISHWASHER', 'FRIDGE_INT', 'MICRO', 'SINK', 'HOB']);
export type SlotKind = z.infer<typeof SlotKindSchema>;

/**
 * Kitchen module types (plan §4.1). CV3-09a review R1: the kitchen rate card is keyed by this subset, not by
 * `ConfigModuleTypeSchema` (a Zod 4 record over an enum is exhaustive, so it would demand a rate for every storage type).
 */
export const KitchenModuleTypeSchema = z.enum([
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
export type KitchenModuleType = z.infer<typeof KitchenModuleTypeSchema>;
export const KITCHEN_MODULE_TYPES: readonly KitchenModuleType[] = KitchenModuleTypeSchema.options;

/** CV3-09 §3.1: the made-to-measure storage module types (wardrobe, bookcase, TV unit and vestiyer are template presets of these). */
export const StorageModuleTypeSchema = z.enum(['STORAGE', 'STORAGE_SLIDING', 'STORAGE_CORNER', 'STORAGE_FILLER', 'STORAGE_END_PANEL']);
export type StorageModuleType = z.infer<typeof StorageModuleTypeSchema>;
export const STORAGE_MODULE_TYPES: readonly StorageModuleType[] = StorageModuleTypeSchema.options;

/** Every module type: kitchen then storage. The Prisma enum `ConfigModuleType` has the same values. */
export const ConfigModuleTypeSchema = z.enum([...KitchenModuleTypeSchema.options, ...StorageModuleTypeSchema.options]);
export type ConfigModuleType = z.infer<typeof ConfigModuleTypeSchema>;

/** A pure test of the module type alone: no line lookup, no API call. */
export const isStorageModuleType = (type: ConfigModuleType): type is StorageModuleType => StorageModuleTypeSchema.safeParse(type).success;
export const isKitchenModuleType = (type: ConfigModuleType): type is KitchenModuleType => KitchenModuleTypeSchema.safeParse(type).success;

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
  STORAGE: 'FLOOR',
  STORAGE_SLIDING: 'FLOOR',
  STORAGE_CORNER: 'FLOOR',
  STORAGE_FILLER: 'FLOOR',
  STORAGE_END_PANEL: 'FLOOR',
};

/** The finish fields of a placed `config`; a revision names the kinds it offers, the line names the ids. */
export const ConfigFinishKindSchema = z.enum(['frontFinish', 'handle', 'carcass', 'worktop']);
export type ConfigFinishKind = z.infer<typeof ConfigFinishKindSchema>;
export const CONFIG_FINISH_KINDS: readonly ConfigFinishKind[] = ConfigFinishKindSchema.options;

// ───────────────────────────── revision payload ─────────────────────────────

/** The payload version of kitchen templates (always 1, byte for byte). Storage carcass types write version 2: `configPayloadVersionFor`. */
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

/**
 * CV3-09 §3.4 payload version 2: version 1 plus the declared interior bounds of a storage carcass. Only `STORAGE`,
 * `STORAGE_SLIDING` and `STORAGE_CORNER` templates write it (and then `interior` is required: a write-time rule,
 * `configRevisionPayloadIssues`); kitchen revisions stay version 1.
 */
export const ConfigRevisionPayloadV2Schema = ConfigRevisionPayloadV1Schema.extend({
  interior: z
    .object({
      bays: z.object({ min: z.number().int().min(1).max(STORAGE_BAYS_MAX), max: z.number().int().min(1).max(STORAGE_BAYS_MAX) }).strict(),
      /** Clear bay width, whole millimetres. */
      bayWidth: z.object({ min: z.number().int().min(200).max(1500), max: z.number().int().min(200).max(1500) }).strict(),
      zonesMax: z.number().int().min(1).max(STORAGE_ZONES_MAX),
      zoneKinds: z.array(StorageZoneKindSchema).min(1).max(3),
      /** A sliding template offers `['OPEN']`. */
      fronts: z.array(StorageZoneFrontSchema).min(1).max(3),
      /** Used when a config has no interior. */
      default: StorageInteriorSchema,
    })
    .strict()
    .optional(),
}).strict();
export type ConfigRevisionPayloadV2 = z.infer<typeof ConfigRevisionPayloadV2Schema>;
export type ConfigRevisionPayloadAny = ConfigRevisionPayload | ConfigRevisionPayloadV2;
export type ConfigStorageInteriorDeclaration = NonNullable<ConfigRevisionPayloadV2['interior']>;

/**
 * The read schema of a stored payload version (1 or 2), or undefined for a version this build does not know. A client
 * that does not know version 2 gets undefined, has no revision for the template and draws the proxy box (§3.4).
 */
export function configRevisionPayloadSchemaFor(
  version: number,
): typeof ConfigRevisionPayloadV1Schema | typeof ConfigRevisionPayloadV2Schema | undefined {
  return version === 1 ? ConfigRevisionPayloadV1Schema : version === 2 ? ConfigRevisionPayloadV2Schema : undefined;
}

/** The payload version the admin API writes for a module type: 2 for the three storage carcass types, else 1 (review R9). */
export function configPayloadVersionFor(moduleType: ConfigModuleType): 1 | 2 {
  return moduleType === 'STORAGE' || moduleType === 'STORAGE_SLIDING' || moduleType === 'STORAGE_CORNER' ? 2 : 1;
}

/** A write-time finding: where (`params.width.standard[2]`) and what. */
export interface ConfigContentIssue {
  path: string;
  code: string;
}

const EPSILON = 1e-6;
const onStep = (value: number, min: number, step: number | undefined) =>
  step === undefined || Math.abs((value - min) / step - Math.round((value - min) / step)) * step <= EPSILON;

const duplicates = <T>(values: readonly T[]) => values.filter((v, i) => values.indexOf(v) !== i);

/**
 * The checks a new revision must pass on top of its schema (§3.1): every range has `min ≤ max` and stays within the
 * configured-size ceiling, standard sizes lie inside the range and on its step, option defaults are declared values,
 * finish kinds and slot keys are unique, at most `CONFIG_TEMPLATE_SLOTS_MAX` slots, and at most 32 kB. Category ids
 * and the default configuration need the database and the engine; the admin API checks those.
 */
export function configRevisionPayloadIssues(payload: ConfigRevisionPayloadAny, moduleType?: ConfigModuleType): ConfigContentIssue[] {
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
  issues.push(...interiorDeclarationIssues(payload, moduleType));
  return issues;
}

/**
 * CV3-09 §3.4 write-time checks of the declared interior. With a module type: a storage carcass type needs `interior`
 * and any other type must not carry one. Always: `bays.min ≤ bays.max`, `bayWidth.min ≤ max`, unique kinds and fronts,
 * and the default passes its own declared bounds. Feasibility of the default configuration needs the engine (checked there).
 */
function interiorDeclarationIssues(payload: ConfigRevisionPayloadAny, moduleType: ConfigModuleType | undefined): ConfigContentIssue[] {
  const declared = 'interior' in payload ? payload.interior : undefined;
  if (moduleType !== undefined) {
    const needs = configPayloadVersionFor(moduleType) === 2;
    if (needs && !declared) return [{ path: 'interior', code: 'interior-required' }];
    if (!needs && declared) return [{ path: 'interior', code: 'interior-not-allowed' }];
  }
  if (!declared) return [];
  const issues: ConfigContentIssue[] = [];
  if (declared.bays.min > declared.bays.max) issues.push({ path: 'interior.bays', code: 'range-inverted' });
  if (declared.bayWidth.min > declared.bayWidth.max) issues.push({ path: 'interior.bayWidth', code: 'range-inverted' });
  if (duplicates(declared.zoneKinds).length) issues.push({ path: 'interior.zoneKinds', code: 'duplicate' });
  if (duplicates(declared.fronts).length) issues.push({ path: 'interior.fronts', code: 'duplicate' });
  const fallback = declared.default;
  if (fallback.bays.length < declared.bays.min || fallback.bays.length > declared.bays.max) issues.push({ path: 'interior.default.bays', code: 'default-invalid' });
  for (const [b, bay] of fallback.bays.entries()) {
    if (bay.w !== undefined && (bay.w < declared.bayWidth.min || bay.w > declared.bayWidth.max))
      issues.push({ path: `interior.default.bays[${b}].w`, code: 'default-invalid' });
    if (bay.zones.length > declared.zonesMax) issues.push({ path: `interior.default.bays[${b}].zones`, code: 'default-invalid' });
    for (const [z, zone] of bay.zones.entries())
      if (!declared.zoneKinds.includes(zone.kind) || !declared.fronts.includes(zone.front))
        issues.push({ path: `interior.default.bays[${b}].zones[${z}]`, code: 'default-invalid' });
  }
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
