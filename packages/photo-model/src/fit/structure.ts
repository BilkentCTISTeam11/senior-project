/**
 * OC-12 S5b-2 (free part): the structure choice Claude makes from a guided capture's keyframes — which template, its fixed
 * options, and one material per part role from our preset list (§10.4, §12.1.8). This file is pure: the prompt text, the
 * JSON schema of the answer, the strict reader, and the mapping of a choice to the fit's inputs. The call itself (paid,
 * D4b) is `scripts/oc12-experiments/d4b-structure.ts`; nothing here calls a model.
 *
 * The answer never invents geometry: sizes come from the depth and the declared size, the template from a closed list, the
 * materials from `MATERIAL_PRESETS`. A product no template fits is said so (`template: "none"`), never forced.
 */
import { MATERIAL_PRESETS, type MaterialPreset } from '@keyif/scene-engine/blueprint';
import { CAPTURE_TEMPLATES, type CaptureManifest, type CaptureTemplateId } from './capture.js';
import type { FitTemplateOptions } from './templates.js';
import type { FitPartRole } from './templates.js';
import { SKELETON_TEMPLATE } from './skeleton.js';

/** The part roles whose material the answer gives, per template (the roles of the fit template it maps to). */
export const STRUCTURE_ROLES: Readonly<Record<CaptureTemplateId, readonly FitPartRole[]>> = {
  cantilever_chair: ['runner', 'bend', 'upright', 'arm', 'seat', 'back'],
  four_leg_chair: ['leg', 'seat', 'back'],
  box_cabinet: ['body', 'plinth', 'door'],
  armchair: ['leg', 'seat', 'cushion', 'back', 'arm'],
};

export interface StructureChoice {
  /** The template, or "none" when no template fits (the vendor gets "our team reviews it"). */
  template: CaptureTemplateId | 'none';
  /** Why, in one sentence (for the admin; never shown to the vendor). */
  reason: string;
  options: { arms?: boolean; crossBar?: 'rear' | 'front'; doors?: number };
  /** One preset per role of the template; empty with "none". */
  materials: Partial<Record<FitPartRole, MaterialPreset>>;
  /** 0–1: how sure the answer is of the template. */
  confidence: number;
}

/** The answer's JSON schema (sent with the request; the reader below enforces the same rules and more). */
export const STRUCTURE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['template', 'reason', 'options', 'materials', 'confidence'],
  properties: {
    template: { type: 'string', enum: [...CAPTURE_TEMPLATES, 'none'] },
    reason: { type: 'string', maxLength: 300 },
    options: {
      type: 'object',
      additionalProperties: false,
      properties: {
        arms: { type: 'boolean' },
        crossBar: { type: 'string', enum: ['rear', 'front'] },
        doors: { type: 'integer', minimum: 0, maximum: 4 },
      },
    },
    materials: {
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries([...new Set(Object.values(STRUCTURE_ROLES).flat())].map((role) => [role, { type: 'string', enum: [...MATERIAL_PRESETS] }])),
    },
    confidence: { type: 'number', minimum: 0, maximum: 1 },
  },
} as const;

/** The system text: the rules of the choice. Stable, so it can be cached. */
export const STRUCTURE_SYSTEM = [
  'You look at photos of one piece of furniture, taken by its seller with a guided phone camera, and choose how our',
  'measured-skeleton engine should model it. You never estimate sizes: the sizes come from the phone\'s depth sensor.',
  '',
  'Choose exactly one template, or "none" when none fits:',
  '- cantilever_chair: a chair whose seat rests on bent tubes running along the floor (a sled or cantilever frame), no',
  '  separate legs. Options: arms (true when arm rests are part of the frame), crossBar ("rear" when the floor runners are',
  '  joined at the back, "front" when joined under the front edge).',
  '- four_leg_chair: a chair on four separate legs. No options.',
  '- box_cabinet: a box-shaped cabinet, sideboard or chest. Option: doors (0–4 equal doors across the front).',
  '- armchair: an upholstered armchair (a bergère or club chair) on four short legs, with a seat cushion, a padded back',
  '  and two padded arms. No options.',
  'Choose "none" for anything else (a sofa, a table, a round or very irregular piece), and say why in reason.',
  '',
  'For each part role of the chosen template give one material from this list only:',
  MATERIAL_PRESETS.join(', ') + '.',
  'Chair roles: runner/bend/upright/arm are the frame tubes, seat, back. Four-leg roles: leg, seat, back. Cabinet roles:',
  'body, plinth, door. Armchair roles: leg, seat (the base under the cushion), cushion, back, arm.',
  'Leave out a role the product does not have. Use the seller\'s material hints when the photos agree',
  'with them; when they disagree, trust the photos and say so in reason.',
  '',
  'Answer with one JSON object only, matching the schema. reason is one sentence for our review team.',
].join('\n');

/** The text that goes with the keyframes: what the seller declared. The images are attached by the caller. */
export function structureUserText(manifest: Pick<CaptureManifest, 'templateId' | 'declared' | 'materialHints' | 'againstWall'>, imageCount: number): string {
  const size = manifest.declared
    ? `${Math.round(manifest.declared.width * 100)} × ${Math.round(manifest.declared.depth * 100)} × ${Math.round(manifest.declared.height * 100)} cm (W × D × H)`
    : 'not given';
  const hints = Object.entries(manifest.materialHints);
  return [
    `${imageCount} photos follow (the product from several sides, then close-ups of materials).`,
    `The seller picked the category "${manifest.templateId}"; it may be wrong.`,
    `Declared size: ${size}.`,
    `Stands against a wall: ${manifest.againstWall ? 'yes' : 'no'}.`,
    hints.length > 0 ? `Seller's material hints: ${hints.map(([part, hint]) => `${part}: "${hint}"`).join('; ')}.` : 'No material hints.',
  ].join('\n');
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === 'string' && (list as readonly string[]).includes(value);

/**
 * The answer, strictly; null when it does not pass. Rules beyond the schema: the options must belong to the template;
 * the materials must be roles of the template; "none" has no options and no materials.
 */
export function parseStructureChoice(value: unknown): StructureChoice | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value);
  if (!['template', 'reason', 'options', 'materials', 'confidence'].every((key) => keys.includes(key)) || keys.length !== 5) return null;
  const { template, reason, options, materials, confidence } = value;
  if (!(oneOf(CAPTURE_TEMPLATES, template) || template === 'none')) return null;
  if (typeof reason !== 'string' || reason.trim() === '' || reason.length > 300) return null;
  if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) return null;
  if (!isRecord(options) || !isRecord(materials)) return null;
  const allowedOptions = template === 'cantilever_chair' ? ['arms', 'crossBar'] : template === 'box_cabinet' ? ['doors'] : [];
  if (Object.keys(options).some((key) => !allowedOptions.includes(key))) return null;
  if ('arms' in options && typeof options.arms !== 'boolean') return null;
  if ('crossBar' in options && options.crossBar !== 'rear' && options.crossBar !== 'front') return null;
  if ('doors' in options && !(Number.isInteger(options.doors) && (options.doors as number) >= 0 && (options.doors as number) <= 4)) return null;
  const roles: readonly string[] = template === 'none' ? [] : STRUCTURE_ROLES[template];
  const chosen: Partial<Record<FitPartRole, MaterialPreset>> = {};
  for (const [role, preset] of Object.entries(materials)) {
    if (!roles.includes(role) || !oneOf(MATERIAL_PRESETS, preset)) return null;
    chosen[role as FitPartRole] = preset;
  }
  return { template, reason: reason.trim(), options: options as StructureChoice['options'], materials: chosen, confidence };
}

/** The JSON object in a model's text answer: the whole text, or the first {...} block in it (a stray sentence around it). */
export function structureJsonOf(text: string): unknown {
  const trimmed = text.trim();
  for (const candidate of [trimmed, trimmed.slice(trimmed.indexOf('{'), trimmed.lastIndexOf('}') + 1)]) {
    try { return JSON.parse(candidate); } catch { /* next */ }
  }
  return null;
}

/**
 * What the fit is run with for a choice: the fit template, its options, and the material hints by role (a preset name is a
 * hint `materialFor` maps back to that preset). Null for "none" (the vendor gets "our team reviews it").
 */
export function structureFitInputs(choice: StructureChoice): { template: (typeof SKELETON_TEMPLATE)[CaptureTemplateId]; options: FitTemplateOptions; materialHints: Record<string, string> } | null {
  if (choice.template === 'none') return null;
  const materialHints = Object.fromEntries(Object.entries(choice.materials).map(([role, preset]) => [role, preset.replace('_', ' ')]));
  return { template: SKELETON_TEMPLATE[choice.template], options: { ...choice.options }, materialHints };
}
