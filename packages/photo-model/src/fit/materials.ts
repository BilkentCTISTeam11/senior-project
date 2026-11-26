/**
 * OC-12 S1 — the surface of a fitted part is always an entry of our material list (`@keyif/scene-engine`
 * `MATERIAL_PRESETS` / `MATERIAL_LOOKS`), chosen from a short hint per part ("chrome", "oak", "grey fabric"). It is
 * never a texture taken from a scan or a generated model. In S1 the hints are given; in S5 Claude gives them.
 */
import type { MaterialPreset } from '@keyif/scene-engine/blueprint';
import type { FitPartRole } from './templates.js';

export type FitMaterialSource = 'hint' | 'default';

export interface FitMaterial {
  preset: MaterialPreset;
  source: FitMaterialSource;
  /** The hint the preset was chosen from, when there was one. */
  hint?: string;
}

/** Checked in order; the first rule with a word found in the hint wins (so "smoked glass" is not plain glass). */
const RULES: readonly { words: readonly string[]; preset: MaterialPreset }[] = [
  { words: ['mirror', 'ayna'], preset: 'mirror' },
  { words: ['smoked', 'tinted', 'füme'], preset: 'glass_smoked' },
  { words: ['glass', 'cam'], preset: 'glass_clear' },
  { words: ['chrome', 'chromed', 'krom'], preset: 'metal_chrome' },
  { words: ['brass', 'gold', 'bronze', 'pirinç'], preset: 'metal_brass' },
  { words: ['brushed', 'stainless', 'inox', 'aluminium', 'aluminum', 'steel', 'paslanmaz'], preset: 'metal_brushed' },
  { words: ['metal', 'iron', 'powder', 'demir'], preset: 'metal_painted' },
  { words: ['leather', 'deri'], preset: 'leather' },
  { words: ['fabric', 'textile', 'upholster', 'velvet', 'linen', 'wool', 'boucle', 'bouclé', 'felt', 'kumaş'], preset: 'fabric' },
  { words: ['marble', 'granite', 'stone', 'travertine', 'mermer', 'taş'], preset: 'stone' },
  { words: ['melamine', 'laminate', 'chipboard', 'mdf', 'suntalam', 'melamin'], preset: 'melamine' },
  { words: ['gloss', 'glossy', 'parlak'], preset: 'lacquer_gloss' },
  { words: ['lacquer', 'painted', 'lake', 'boyalı'], preset: 'lacquer_matte' },
  { words: ['satin', 'varnish', 'lacquered wood', 'cila'], preset: 'wood_satin' },
  { words: ['wood', 'oak', 'walnut', 'beech', 'ash', 'pine', 'teak', 'birch', 'plywood', 'ahşap', 'meşe', 'ceviz', 'kayın'], preset: 'wood_matte' },
  { words: ['plastic', 'polypropylene', 'abs', 'acrylic', 'plastik'], preset: 'plastic' },
];

/** The frame of a chair (its tubes and legs) and everything else: a neutral default for each when there is no hint. */
const FRAME_ROLES: ReadonlySet<FitPartRole> = new Set(['runner', 'bend', 'upright', 'arm', 'leg']);
const FRAME_DEFAULT: MaterialPreset = 'metal_painted';
const NEUTRAL_DEFAULT: MaterialPreset = 'lacquer_matte';

const words = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * The preset for one part from its hint. A word of the hint must match a rule's word exactly ("ash" in "ash wood",
 * not in "washed"); a rule word with a space ("lacquered wood") matches as a phrase. With no hint, or a hint no rule
 * knows, the part gets a neutral default: painted metal for a chair frame, matte lacquer for anything else; or, when the
 * template gives one for the role (`FitTemplate.materialDefaults`, OC-12 §20.4), that one.
 */
export function materialFor(role: FitPartRole, hint?: string, templateDefault?: MaterialPreset): FitMaterial {
  const text = hint?.trim();
  if (text) {
    const tokens = words(text);
    const joined = ` ${tokens.join(' ')} `;
    for (const rule of RULES) {
      if (rule.words.some((w) => (w.includes(' ') ? joined.includes(` ${w} `) : tokens.includes(w)))) {
        return { preset: rule.preset, source: 'hint', hint: text };
      }
    }
  }
  const preset = templateDefault ?? (FRAME_ROLES.has(role) ? FRAME_DEFAULT : NEUTRAL_DEFAULT);
  return text ? { preset, source: 'default', hint: text } : { preset, source: 'default' };
}
