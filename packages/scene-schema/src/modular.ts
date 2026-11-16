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
  /** MOD-7 7b: free (posed) members per composition; they count toward `maxModules` too. */
  freeModules: 2,
  /**
   * MOD-7 7b: |x| and |z| bound of a free member's pose, metres (in the anchor's frame). Covers the widest group:
   * 8 modules × 3 m footprint + an ottoman in front (< 28 m), so a re-base never needs to clamp.
   */
  pose: 30,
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
  /** MOD-7 7c: a joined non-seat block (table top / storage / console) that sits between two seats or at an end. */
  'CONSOLE',
  'OTTOMAN',
  /** MOD-9: a storage module (shelf / bookcase cube) that joins left and right, at any height. */
  'UNIT',
  /** MOD-9: a storage corner piece that turns the run 90° (joins like `CORNER`). */
  'CORNER_UNIT',
]);
export type ModularModuleType = z.infer<typeof ModularModuleTypeSchema>;

/**
 * MOD-9: the kind of a modular system (the `ModularSystemKind` DB enum). `WARDROBE` is reserved (CV3-09) and refused by
 * the database; it has no module types.
 */
export const ModularSystemKindSchema = z.enum(['SOFA', 'STORAGE', 'WARDROBE']);
export type ModularSystemKind = z.infer<typeof ModularSystemKindSchema>;

/**
 * MOD-9 §2: the module types a revision of each kind may use. Sofa types never appear in a STORAGE system and storage
 * types never in a SOFA system (`validateModularRevPayload(payload, kind)` reason `type-kind`).
 */
export const MODULE_TYPES_BY_KIND: Readonly<Record<ModularSystemKind, readonly ModularModuleType[]>> = {
  SOFA: ['ARM_LEFT', 'ARM_RIGHT', 'ARMLESS', 'CORNER', 'CORNER_SOFA_LEFT', 'CORNER_SOFA_RIGHT', 'CHAISE', 'CONSOLE', 'OTTOMAN'],
  STORAGE: ['UNIT', 'CORNER_UNIT'],
  WARDROBE: [],
};

/** MOD-9 §2: only these kinds may have free (posed) modules; `free` stays sofa-only (OTTOMAN). */
export const FREE_MODULE_KINDS: readonly ModularSystemKind[] = ['SOFA'];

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
        /** MOD-7 7a-1: `ALLOW` = an intentionally armless series (e.g. Elvas); open ends raise no issue at all. */
        openEnd: z.enum(['WARN', 'BLOCK', 'ALLOW']),
      })
      .strict(),
  })
  .strict();
export type ModularSystemRevPayload = z.infer<typeof ModularSystemRevPayloadSchema>;

const sceneId = z.string().min(1).max(64);

const poseCoordinate = z.number().finite().min(-MODULAR_LIMITS.pose).max(MODULAR_LIMITS.pose);

/** MOD-7 7b: a free member's pose in the anchor's frame; the engine helpers write it rounded to 1 mm, angle in (−π, π]. */
export const CompositionPoseSchema = z
  .object({ x: poseCoordinate, z: poseCoordinate, rotationY: z.number().finite().min(-2 * Math.PI).max(2 * Math.PI) })
  .strict();
export type CompositionPose = z.infer<typeof CompositionPoseSchema>;

/** One module of a placed composition: the member item, its module key, an optional finish override and its join. */
export const CompositionModuleSchema = z
  .object({
    itemId: sceneId,
    moduleKey: ModularOptionIdSchema,
    /** Per-module override (D9); absent = the composition's `finishKey`. */
    finishKey: ModularOptionIdSchema.optional(),
    /** Absent = the chain head (or a free member, which has a `pose` instead). */
    attach: z
      .object({ toItemId: sceneId, toConnector: ModularOptionIdSchema, connector: ModularOptionIdSchema })
      .strict()
      .optional(),
    /**
     * MOD-7 7b: a free module (OTTOMAN, `free: true`) is placed by a pose instead of a join, in the ANCHOR's local frame
     * (+Z = the front), metres and radians. A posed member never has `attach`; the rules are `validateScene`'s. Needs the
     * `modular-v2` scene capability.
     */
    pose: CompositionPoseSchema.optional(),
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

// ───────────────────────────── ?compose= codec (MOD-3 §2.3) ─────────────────────────────

/** The raw `?compose=` parameter is refused above this many characters, before anything is decoded. */
export const COMPOSE_PARAM_MAX = 2048;

/** MOD-7 7b: a free member's x or z in a `?compose=` draft, metres (cm-rounded by `encodeComposeDraft`). */
const composeCoordinate = z.number().finite().min(-MODULAR_LIMITS.pose).max(MODULAR_LIMITS.pose);
/** MOD-7 7b: a free member's turn in a `?compose=` draft, whole degrees in (−180, 180] (omitted when 0). */
const composeDegrees = z.number().int().min(-179).max(180);

/**
 * A configurator draft in chain order: system, revision, group finish and `[moduleKey, finishKey?]` per module.
 * MOD-7 7b: optional `o`, the free members (ottomans) as `[moduleKey, x, z, finishKey|null?, degrees?]`, x/z (metres) and
 * the turn (whole degrees, omitted when 0; `null` finish when only the turn is given) in the frame of the FIRST `m` module
 * (+Z = its front), as `compositionFreeModules` lists them. Free members count toward the module cap. Links without `o`
 * decode unchanged (no version field).
 */
export const ComposeDraftSchema = z
  .object({
    s: z.string().uuid(),
    r: z.number().int().min(1).max(999_999_999),
    f: ModularOptionIdSchema,
    m: z
      .array(z.union([z.tuple([ModularOptionIdSchema]), z.tuple([ModularOptionIdSchema, ModularOptionIdSchema])]))
      .min(1)
      .max(MODULAR_LIMITS.maxModules),
    o: z
      .array(
        z.union([
          z.tuple([ModularOptionIdSchema, composeCoordinate, composeCoordinate]),
          z.tuple([ModularOptionIdSchema, composeCoordinate, composeCoordinate, ModularOptionIdSchema.nullable()]),
          z.tuple([ModularOptionIdSchema, composeCoordinate, composeCoordinate, ModularOptionIdSchema.nullable(), composeDegrees]),
        ]),
      )
      .min(1)
      .max(MODULAR_LIMITS.freeModules)
      .optional(),
  })
  .strict()
  .refine((d) => d.m.length + (d.o?.length ?? 0) <= MODULAR_LIMITS.maxModules, { path: ['o'] });
export type ComposeDraft = z.infer<typeof ComposeDraftSchema>;

export type ComposeDecodeResult =
  | { ok: true; draft: ComposeDraft }
  | { ok: false; reason: 'too-long' | 'encoding' | 'schema' };

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_INDEX = new Map([...B64].map((c, i) => [c, i]));

/** Pure-TS base64url (no padding): the codec must not depend on `atob`/`btoa`, which Hermes may lack. */
function base64urlEncode(bytes: readonly number[]): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!;
    if (i + 1 < bytes.length) out += B64[(n >> 6) & 63]!;
    if (i + 2 < bytes.length) out += B64[n & 63]!;
  }
  return out;
}

/** Null for a bad alphabet or a length that no byte string produces (`length % 4 === 1`). */
function base64urlDecode(raw: string): number[] | null {
  if (raw.length % 4 === 1) return null;
  const bytes: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const ch of raw) {
    const v = B64_INDEX.get(ch);
    if (v === undefined) return null;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((acc >> bits) & 255);
      acc &= (1 << bits) - 1;
    }
  }
  return bytes;
}

/** Strict UTF-8 (no overlongs, surrogates, truncation or code points above U+10FFFF); null when invalid. */
function utf8Decode(bytes: readonly number[]): string | null {
  let out = '';
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i]!;
    let need = 0;
    let cp: number;
    let min = 0;
    if (b < 0x80) cp = b;
    else if (b >= 0xc2 && b <= 0xdf) [need, cp, min] = [1, b & 0x1f, 0x80];
    else if (b >= 0xe0 && b <= 0xef) [need, cp, min] = [2, b & 0x0f, 0x800];
    else if (b >= 0xf0 && b <= 0xf4) [need, cp, min] = [3, b & 0x07, 0x10000];
    else return null;
    for (let k = 1; k <= need; k++) {
      const c = bytes[i + k];
      if (c === undefined || (c & 0xc0) !== 0x80) return null;
      cp = (cp << 6) | (c & 0x3f);
    }
    if (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return null;
    out += String.fromCodePoint(cp);
    i += need + 1;
  }
  return out;
}

/**
 * The draft as base64url JSON (no padding). The input is parsed with `ComposeDraftSchema` first (throws a `ZodError`
 * on an invalid draft), so the output is always ASCII and always decodes. MOD-7 7b: `o` coordinates are rounded to 1 cm
 * and trailing defaults (0°, then a null finish) dropped first; an empty `o` is invalid (omit it).
 */
export function encodeComposeDraft(d: ComposeDraft): string {
  // MOD-7 7b: free-member coordinates are rounded to 1 cm before the schema check (no negative zero).
  // A trailing 0° and then a trailing null finish are dropped, so links stay short.
  const cm = (n: number) => Math.round(n * 100) / 100 || 0;
  type Entry = [string, number, number, (string | null)?, number?];
  const compact = (entry: NonNullable<ComposeDraft['o']>[number]) => {
    const [k, x, z, finish, deg] = entry as Entry;
    const out: unknown[] = [k, cm(x), cm(z), finish ?? null, deg ?? 0];
    if (out[4] === 0) out.pop();
    if (out.length === 4 && out[3] === null) out.pop();
    return out;
  };
  const rounded = d.o ? { ...d, o: d.o.map(compact) as ComposeDraft['o'] } : d;
  const v = ComposeDraftSchema.parse(rounded);
  const json = JSON.stringify({ s: v.s, r: v.r, f: v.f, m: v.m, ...(v.o ? { o: v.o } : {}) });
  return base64urlEncode([...json].map((c) => c.charCodeAt(0)));
}

/**
 * Decodes a `?compose=` parameter. Untrusted: the length cap is checked first, then the alphabet, UTF-8 and JSON
 * (all in pure TS), then a `.strict()` schema (keys are `ConfigOptionId`s). `s` still has to be resolved through the
 * ACTIVE public read.
 */
export function decodeComposeDraft(raw: string): ComposeDecodeResult {
  if (raw.length > COMPOSE_PARAM_MAX) return { ok: false, reason: 'too-long' };
  const bytes = raw ? base64urlDecode(raw) : null;
  const text = bytes && utf8Decode(bytes);
  if (!text) return { ok: false, reason: 'encoding' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'encoding' };
  }
  const result = ComposeDraftSchema.safeParse(parsed);
  return result.success ? { ok: true, draft: result.data } : { ok: false, reason: 'schema' };
}
