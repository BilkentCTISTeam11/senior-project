import { createHash } from 'node:crypto';
import { z } from 'zod';

/**
 * RS-01: the 20-object room-scan evaluation manifest. Every frame has exactly one role:
 *  - condition: input of the method under test (e.g. the GEN photos a generator sees);
 *  - selection: used to choose among outputs or candidates (best view, retrieval query, QA), never scored against;
 *  - evaluation: held out, only used to score (silhouette IoU, LPIPS, rubric renders). Never shown to a method.
 * Real captures: MATCH crops carry no pose or intrinsics (RoomCropSelection.swift `json`), so only posed frames (GEN, internal captures,
 * synthetic renders) can be evaluation frames; the default for GEN-only objects is 4-fold leave-one-out (`leaveOneOutFolds`).
 * The pre-registration (primary comparison, success rule, alignment modes, thresholds) is frozen by its hash before any result exists.
 */
export const FRAME_ROLES = ['condition', 'selection', 'evaluation'] as const;
export type FrameRole = (typeof FRAME_ROLES)[number];
export const FRAME_SOURCES = ['GEN', 'MATCH', 'INTERNAL', 'SYNTHETIC'] as const;
export const OBJECT_CLASSES = ['sofa', 'chair', 'table', 'storage', 'bed', 'lamp', 'decor'] as const;

const dimsCm = z.object({ w: z.number().positive(), h: z.number().positive(), d: z.number().positive() });

export const evalFrameSchema = z.object({
  id: z.string().min(1),
  source: z.enum(FRAME_SOURCES),
  index: z.number().int().nonnegative(),
  role: z.enum(FRAME_ROLES),
  /** cameraToWorld + intrinsics are known for this frame. */
  posed: z.boolean(),
});
export type EvalFrame = z.infer<typeof evalFrameSchema>;

export const evalObjectSchema = z.object({
  id: z.string().min(1),
  objectClass: z.enum(OBJECT_CLASSES),
  /** Tape-measured ground truth (cm); the RoomPlan box is not ground truth (it is the method's input). */
  tapeCm: dimsCm,
  /** True when the object is a catalogue product: `catalogueProductIds` lists the products that count as a correct match. */
  inCatalogue: z.boolean(),
  catalogueProductIds: z.array(z.string()).default([]),
  frames: z.array(evalFrameSchema).min(1),
});
export type EvalObject = z.infer<typeof evalObjectSchema>;

export const preregistrationSchema = z.object({
  /** e.g. "new chain vs today's chain (single-view SAM 3D + box stretch)". */
  primaryComparison: z.string().min(1),
  /** e.g. "blind rubric median (1-5) per object, new >= today". */
  primaryMetric: z.string().min(1),
  /** Objects on which the new chain must win or tie for the comparison to pass (decision: >= 15 of 20). */
  minObjectsBetter: z.number().int().positive(),
  alignmentModes: z.array(z.enum(['metric', 'shape'])).min(1),
  fscoreTausM: z.array(z.number().positive()).min(1),
  secondaryMetrics: z.array(z.string()).default([]),
  /** ISO date the pre-registration was frozen. */
  registeredAt: z.string().min(10),
}).strict(); // an unknown key is an error, never silently dropped from the hash
export type Preregistration = z.infer<typeof preregistrationSchema>;

export const evalManifestSchema = z.object({
  version: z.literal(1),
  preregistration: preregistrationSchema,
  objects: z.array(evalObjectSchema).min(1),
});
export type EvalManifest = z.infer<typeof evalManifestSchema>;

export const MIN_OBJECTS = 20;
export const MIN_CATALOGUE_SUBSET = 8;

export interface ManifestIssue {
  code: string;
  objectId?: string;
  frameId?: string;
  message: string;
}

/** Rules the schema cannot express. An empty list = a valid manifest. */
export function checkEvalManifest(input: unknown): { manifest: EvalManifest | null; issues: ManifestIssue[] } {
  const parsed = evalManifestSchema.safeParse(input);
  if (!parsed.success) return { manifest: null, issues: parsed.error.issues.map((i) => ({ code: 'schema', message: `${i.path.join('.')}: ${i.message}` })) };
  const m = parsed.data;
  const issues: ManifestIssue[] = [];
  if (m.objects.length < MIN_OBJECTS) issues.push({ code: 'too-few-objects', message: `${m.objects.length} objects, the plan needs ${MIN_OBJECTS}` });
  const inside = m.objects.filter((o) => o.inCatalogue).length;
  if (inside < MIN_CATALOGUE_SUBSET) issues.push({ code: 'catalogue-subset', message: `${inside} catalogue objects, the plan needs at least ${MIN_CATALOGUE_SUBSET}` });
  if (m.preregistration.minObjectsBetter > m.objects.length) issues.push({ code: 'prereg-rule', message: 'the success rule asks for more objects than the manifest has' });
  const objectIds = new Set<string>();
  for (const o of m.objects) {
    if (objectIds.has(o.id)) issues.push({ code: 'duplicate-object', objectId: o.id, message: 'object id used twice' });
    objectIds.add(o.id);
    if (o.inCatalogue && !o.catalogueProductIds.length) issues.push({ code: 'catalogue-truth', objectId: o.id, message: 'a catalogue object needs its product id(s)' });
    if (!o.inCatalogue && o.catalogueProductIds.length) issues.push({ code: 'catalogue-truth', objectId: o.id, message: 'an object outside the catalogue cannot list products' });
    const frameIds = new Set<string>();
    const sourceSlots = new Set<string>();
    for (const f of o.frames) {
      if (frameIds.has(f.id)) issues.push({ code: 'duplicate-frame', objectId: o.id, frameId: f.id, message: 'frame id used twice (a frame has exactly one role)' });
      frameIds.add(f.id);
      const slot = `${f.source}:${f.index}`;
      if (sourceSlots.has(slot)) issues.push({ code: 'frame-two-roles', objectId: o.id, frameId: f.id, message: `${slot} is listed twice: one frame cannot have two roles` });
      sourceSlots.add(slot);
      if (f.role === 'evaluation' && !f.posed) issues.push({ code: 'evaluation-unposed', objectId: o.id, frameId: f.id, message: 'an evaluation frame needs a pose and intrinsics to be scored' });
      if (f.role === 'evaluation' && f.source === 'MATCH') issues.push({ code: 'evaluation-match', objectId: o.id, frameId: f.id, message: 'MATCH crops carry no pose: they cannot be evaluation frames' });
    }
    if (!o.frames.some((f) => f.role === 'condition')) issues.push({ code: 'no-condition', objectId: o.id, message: 'no condition frame' });
    if (!o.frames.some((f) => f.role === 'evaluation')) issues.push({ code: 'no-evaluation', objectId: o.id, message: 'no held-out evaluation frame (use leaveOneOutFolds for GEN-only objects)' });
  }
  return { manifest: m, issues };
}

/** Canonical JSON (sorted keys) so the hash does not depend on key order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** sha256 of the pre-registration: every result file cites it, so a changed rule after the fact is visible. */
export function preregistrationHash(p: Preregistration): string {
  return createHash('sha256').update(canonical(preregistrationSchema.parse(p))).digest('hex');
}

/**
 * GEN-only objects: each posed GEN frame is held out once (evaluation), the others are the condition. Non-GEN frames keep their role.
 * Returns one frame list per fold.
 */
export function leaveOneOutFolds(object: EvalObject): EvalFrame[][] {
  const gens = object.frames.filter((f) => f.source === 'GEN' && f.posed);
  return gens.map((held) => object.frames.map((f) => (f.source === 'GEN' && f.posed ? { ...f, role: f.id === held.id ? 'evaluation' : 'condition' } : f)));
}
