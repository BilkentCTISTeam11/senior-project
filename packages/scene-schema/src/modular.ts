/**
 * MOD-1a §2.1 — modular systems (modular sofas): the frozen revision payload a vendor or admin authors, and the
 * composition record a scene stores per placed group. Per-field shapes only; the cross-field rules of a revision
 * (unique keys, connectors on their face, presets that lay out, the 32 kB size) are `validateModularRevPayload` in
 * scene-engine, and the cross-item rules of a composition are `validateScene` codes (`COMPOSITION_*`), so stored rows
 * and stored scenes always parse.
 *
 * Frame (MOD-00 §3.2): origin = the module footprint centre, +Z = the front (the side you sit facing), LEFT = −X as
 * seen by a viewer facing the sofa front. Metres.
 */
import { z } from 'zod';
import { ConfigOptionIdSchema } from './configPrimitives';

/** MOD reuses CV3's option id (`/^[a-z0-9_-]{1,40}$/`) for module, connector, profile, finish and preset keys. */
export const ModularOptionIdSchema = ConfigOptionIdSchema;

export const MODULAR_LIMITS = {
  /** Modules, finishes and presets per revision. */
  modules: 16,
  finishes: 48,
  presets: 16,
  connectorsPerModule: 2,
  /** `rules.maxModules` upper bound, and modules per composition. */
  maxModules: 8,
  /** Compositions per scene. */
  compositions: 4,
  /** Footprint width/depth bound, metres. */
  footprint: 3,
  /** |x| and |z| bound of a connector point, metres. */
  connector: 2,
  /** Serialised revision payload bound, bytes (checked by `validateModularRevPayload`). */
  payloadBytes: 32 * 1024,
} as const;

export const ModularModuleTypeSchema = z.enum([
  'ARM_LEFT',
  'ARM_RIGHT',
  'ARMLESS',
  'CORNER',
  'CORNER_SOFA_LEFT',
  'CORNER_SOFA_RIGHT',
  'CHAISE',
  'OTTOMAN',
]);
export type ModularModuleType = z.infer<typeof ModularModuleTypeSchema>;

/** The outward face a connector sits on. */
export const ModularConnectorSideSchema = z.enum(['LEFT', 'RIGHT', 'FRONT']);
export type ModularConnectorSide = z.infer<typeof ModularConnectorSideSchema>;

const label = z.string().min(1).max(120);
const coordinate = z.number().finite().min(-MODULAR_LIMITS.connector).max(MODULAR_LIMITS.connector);
const extent = z.number().finite().positive().max(MODULAR_LIMITS.footprint);

/** A frozen connector: a point on the module's face, its side, its seat profile and, for FRONT, the side it mates. */
export const ModularConnectorSchema = z
  .object({
    key: ModularOptionIdSchema,
    x: coordinate,
    z: coordinate,
    side: ModularConnectorSideSchema,
    profile: ModularOptionIdSchema,
    /** FRONT only (required there): the connector side this one joins. */
    mates: z.enum(['LEFT', 'RIGHT']).optional(),
  })
  .strict()
  .refine((c) => (c.side === 'FRONT') === (c.mates !== undefined), {
    message: 'A FRONT connector declares `mates`; a LEFT or RIGHT connector does not.',
    path: ['mates'],
  });
export type ModularConnector = z.infer<typeof ModularConnectorSchema>;

export const ModularModuleSchema = z
  .object({
    key: ModularOptionIdSchema,
    moduleType: ModularModuleTypeSchema,
    labelTr: label,
    labelEn: label,
    /** Nominal footprint, metres, frozen. */
    footprint: z.object({ w: extent, d: extent }).strict(),
    /** OTTOMAN only: placed on its own, never joined. */
    free: z.literal(true).optional(),
    connectors: z.array(ModularConnectorSchema).max(MODULAR_LIMITS.connectorsPerModule),
  })
  .strict();
export type ModularModule = z.infer<typeof ModularModuleSchema>;

export const ModularFinishSchema = z
  .object({
    key: ModularOptionIdSchema,
    labelTr: label,
    labelEn: label,
    colourHex: z.string().regex(/^#[0-9a-f]{6}$/).optional(),
  })
  .strict();
export type ModularFinish = z.infer<typeof ModularFinishSchema>;

export const ModularPresetSchema = z
  .object({
    key: ModularOptionIdSchema,
    labelTr: label,
    shape: z.enum(['STRAIGHT', 'L_LEFT', 'L_RIGHT']),
    /** Module keys, head first; each joins the previous one. */
    chain: z.array(ModularOptionIdSchema).min(1).max(MODULAR_LIMITS.maxModules),
  })
  .strict();
export type ModularPreset = z.infer<typeof ModularPresetSchema>;

/** MOD-00 §3.2: one frozen revision of a modular system. The first finish is the default. */
export const ModularSystemRevPayloadSchema = z
  .object({
    payloadVersion: z.literal(1),
    modules: z.array(ModularModuleSchema).min(1).max(MODULAR_LIMITS.modules),
    finishes: z.array(ModularFinishSchema).min(1).max(MODULAR_LIMITS.finishes),
    presets: z.array(ModularPresetSchema).max(MODULAR_LIMITS.presets),
    rules: z
      .object({
        maxModules: z.number().int().min(1).max(MODULAR_LIMITS.maxModules),
        openEnd: z.enum(['WARN', 'BLOCK']),
      })
      .strict(),
  })
  .strict();
export type ModularSystemRevPayload = z.infer<typeof ModularSystemRevPayloadSchema>;

const sceneId = z.string().min(1).max(64);

/** One module of a placed composition: the member item, its module key, an optional finish override and its join. */
export const CompositionModuleSchema = z
  .object({
    itemId: sceneId,
    moduleKey: ModularOptionIdSchema,
    /** Per-module override (D9); absent = the composition's `finishKey`. */
    finishKey: ModularOptionIdSchema.optional(),
    /** Absent = the chain head. */
    attach: z
      .object({ toItemId: sceneId, toConnector: ModularOptionIdSchema, connector: ModularOptionIdSchema })
      .strict()
      .optional(),
  })
  .strict();
export type CompositionModule = z.infer<typeof CompositionModuleSchema>;

/** MOD-00 §4.1: a placed modular group. The anchor member's transform is the group transform. */
export const CompositionSchema = z
  .object({
    id: sceneId,
    systemId: z.string().uuid(),
    systemRev: z.number().int().min(1).max(999_999_999),
    finishKey: ModularOptionIdSchema,
    anchorItemId: sceneId,
    position: z.object({ x: z.number().finite(), z: z.number().finite() }).strict(),
    rotationY: z.number().finite(),
    modules: z.array(CompositionModuleSchema).min(1).max(MODULAR_LIMITS.maxModules),
  })
  .strict();
export type Composition = z.infer<typeof CompositionSchema>;
