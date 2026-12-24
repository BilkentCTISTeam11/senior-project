/**
 * OC-44 (`sc-5g` and later, finish `f4`): which warm metal a material is (gold, brass, champagne, rose gold, copper, bronze) and its base colour.
 *
 * Until now a metal's colour was its library row's, whatever its name and its photo said, and a colour word beside a class word fell away:
 * `satin gold metal` was read as bare metal and came out as steel; bronze and copper had no row. Pure.
 *
 *  - The name decides first: a warm metal's word beside `metal` or `steel` is a plating or a tone of it (`gold metal`, `champagne aluminium`),
 *    and so is one under a metallic paint (`copper metallic paint`). A metal said to be steel, chrome, aluminium, nickel or silver is never
 *    warmed: a photo of one shows the room's lamps.
 *  - A metal whose name says neither is warm only when the colour the build declares and the one measured both say so: warm light tints the
 *    second, and the agent, who saw the whole photo, declares grey for a chrome under it.
 *  - Colour: a photo shows a metal's own colour times what it mirrors. The photo's colour is taken as it is as long as that metal can have it,
 *    and otherwise the nearest one it can (`METAL_TONES`), from the middle of its readings.
 */
import type { MaterialFamily } from './material-families';
import { METAL_FAMILY, NAMELESS_METALLIC, familyOfWord, wordsOfName } from './material-families';
import { labToLinear, linearToLabExact } from './material-tint';

export type MetalTone = 'gold' | 'brass' | 'champagne' | 'rose gold' | 'copper' | 'bronze' | 'warm';
/**
 * What each metal can look like: L*, hue (degrees) and colourfulness C* / (L* + 16), which light does not change. The upper L* is that of the
 * bare polished metal, the lower ones are satin, anodised and aged finishes. `warm`: a metal without a name of its own.
 */
export const METAL_TONES: Readonly<Record<MetalTone, { l: readonly [number, number]; hue: readonly [number, number]; q: readonly [number, number] }>> = {
  gold: { l: [70, 91], hue: [70, 105], q: [0.24, 0.5] },
  brass: { l: [66, 91], hue: [75, 108], q: [0.22, 0.5] },
  champagne: { l: [70, 90], hue: [60, 100], q: [0.1, 0.26] },
  'rose gold': { l: [66, 88], hue: [30, 65], q: [0.13, 0.32] },
  copper: { l: [52, 87], hue: [38, 68], q: [0.17, 0.5] },
  bronze: { l: [45, 75], hue: [50, 90], q: [0.14, 0.45] },
  warm: { l: [50, 91], hue: [45, 105], q: [0.15, 0.5] },
};
/** A nameless metal is warm from this colourfulness of its declared colour (greys the agents declared: up to 0.08; warm metals: from 0.22) … */
export const WARM_DECLARED_Q = 0.2;
/** … and of its measured one (a cream lacquer under the showroom's lamps reads 0.11). */
export const WARM_MEASURED_Q = 0.15;
/** Under this declared L* a bare metal is a coat of paint (`PICK_DARK_METAL_L`). */
const DARK_L = 35;

const TONE_WORDS: Readonly<Record<string, MetalTone>> = {
  gold: 'gold', golden: 'gold', altin: 'gold', brass: 'brass', pirinc: 'brass', champagne: 'champagne', sampanya: 'champagne',
  copper: 'copper', bakir: 'copper', bronze: 'bronze', bronz: 'bronze',
};
const ROSE_WORDS: ReadonlySet<string> = new Set(['rose', 'roze', 'pink', 'pembe']);
const NEUTRAL_WORDS: ReadonlySet<string> = new Set(['steel', 'celik', 'stainless', 'paslanmaz', 'inox', 'chrome', 'krom', 'nickel', 'nikel', 'aluminium', 'aluminum', 'aluminyum', 'silver', 'gumus', 'iron', 'demir', 'zinc', 'cinko']);
/** Words that say a second thing is named: the metal's word may be the trim's (`steel with brass caps`). */
const JOINING_WORDS: ReadonlySet<string> = new Set(['and', 've', 'with', 'ile', 'on', 'trim', 'trimmed', 'edged', 'rimmed', 'studded', 'capped', 'framed', 'or', 'veya']);
const METALLIC_WORDS: ReadonlySet<string> = new Set(['metal', 'metallic', 'metalic', 'metalik']);

/** The warm metal a text says; `neutral`: it says a grey one; null: neither, or two things at once. */
export function toneOfText(text: string): MetalTone | 'neutral' | null {
  const words = wordsOfName(text);
  if (words.some((word) => JOINING_WORDS.has(word))) return words.some((word) => NEUTRAL_WORDS.has(word)) ? 'neutral' : null;
  const tones = words.flatMap((word) => TONE_WORDS[word] ?? []);
  if (tones.length === 0) return words.some((word) => NEUTRAL_WORDS.has(word)) ? 'neutral' : null;
  if (tones.includes('champagne')) return 'champagne';
  return tones[0] === 'gold' && words.some((word) => ROSE_WORDS.has(word)) ? 'rose gold' : tones[0]!;
}

const read = (linear: readonly number[]): { l: number; hue: number; q: number } => {
  const [l, a, b] = linearToLabExact(linear), c = Math.hypot(a, b);
  return { l, hue: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360, q: c / (l + 16) };
};
const looksWarm = (linear: readonly number[], least: number): boolean => {
  const { hue, q } = read(linear);
  return q >= least && hue >= METAL_TONES.warm.hue[0] && hue <= METAL_TONES.warm.hue[1];
};

/**
 * The photo's (or the build's) colour held to what the metal can look like. `readings`: the regions it was read from. A lamp
 * whitens one of them and a warm floor reddens another, so of three and more the hue and the colourfulness are the middle ones, each by
 * itself; two have no middle one, and `linear` is what the spread guard made of them.
 */
export function metalColour(tone: MetalTone, linear: readonly number[], readings: readonly (readonly number[])[] = []): [number, number, number] {
  const can = METAL_TONES[tone];
  const lit = readings.map(read).filter((one) => one.l >= DARK_L), own = read(linear), of = lit.length > 2 ? lit : [own];
  const median = (values: number[]): number => { const v = values.sort((a, b) => a - b); return (v[(v.length - 1) >> 1]! + v[v.length >> 1]!) / 2; };
  const was = { l: own.l, hue: median(of.map((one) => one.hue)), q: median(of.map((one) => one.q)) };
  const clamp = (v: number, [lo, hi]: readonly [number, number]): number => Math.min(hi, Math.max(lo, v));
  const middle = (can.hue[0] + can.hue[1]) / 2, off = ((((was.hue - middle) % 360) + 540) % 360) - 180;
  // A grey, or a hue from across the circle (a window's blue), says nothing of the metal's own.
  const hue = was.q < 0.03 || Math.abs(off) > 90 ? middle : clamp(middle + off, can.hue);
  const l = clamp(was.l, can.l), c = clamp(was.q, can.q) * (l + 16), at = (hue * Math.PI) / 180;
  return labToLinear([l, c * Math.cos(at), c * Math.sin(at)]);
}

export interface MetalFacts {
  declared: readonly number[]; metallic: number;
  /** The colour the photos show; null without a region. */
  measured: readonly number[] | null;
  /** The declared colour is one the vendor chose: it goes before the name. */
  chosen: boolean;
}
export interface MetalReading { family: MaterialFamily; tone: MetalTone | null }

/**
 * The family and the tone of a material read as `family`; null: not a case of this rule, everything stays. A metal darker than `DARK_L` is left
 * as it is (a dark bronze is painted or patinated, and today's rows show it).
 */
export function metalReading(name: string, answer: string | undefined, family: MaterialFamily | null, facts: MetalFacts): MetalReading | null {
  if (!family) return null;
  const said = (answer ? toneOfText(answer) : null) ?? toneOfText(name);
  const word = said === 'neutral' ? null : said;
  const dark = linearToLabExact(facts.declared)[0] < DARK_L;
  if (family.class === 'lacquer') {
    const metallic = facts.metallic >= NAMELESS_METALLIC || [...wordsOfName(name), ...wordsOfName(answer ?? '')].some((w) => METALLIC_WORDS.has(w));
    return word && metallic && !dark && (!facts.chosen || looksWarm(facts.declared, WARM_MEASURED_Q)) ? { family: familyOfTone(word), tone: word } : null;
  }
  if (family.class !== 'metal' || family.family === 'powder coat' || family.family === 'iron') return null;
  if (facts.chosen) {
    if (dark || !looksWarm(facts.declared, WARM_MEASURED_Q)) return family.family === 'steel' || family.family === 'chrome' ? null : { family: METAL_FAMILY, tone: null };
    return { family: word ? familyOfTone(word) : family, tone: word ?? 'warm' };
  }
  if (family.family === 'gold' || family.family === 'brass') return { family, tone: word ?? family.family };
  if (family.family === 'chrome' || dark) return null;
  if (word) return { family: familyOfTone(word), tone: word };
  if (family.family !== 'metal' || said === 'neutral') return null;
  return looksWarm(facts.declared, WARM_DECLARED_Q) && (facts.measured === null || looksWarm(facts.measured, WARM_MEASURED_Q)) ? { family, tone: 'warm' } : null;
}
const familyOfTone = (tone: MetalTone): MaterialFamily => familyOfWord(tone === 'champagne' || tone === 'rose gold' ? 'gold' : tone) ?? METAL_FAMILY;
