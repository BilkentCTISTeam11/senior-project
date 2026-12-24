/**
 * OC-44 (`sc-5g` and later, finish `f4`): which warm metal a material is (gold, brass, champagne, rose gold, copper, bronze) and its base colour.
 *
 * Until now a metal's colour was its library row's, whatever its name and its photo said, and a colour word beside a class word fell away:
 * `satin gold metal` was read as bare metal and came out as steel; bronze and copper had no row. Pure.
 *
 *  - A name that says one warm metal and no other (`brass`), or says it right before `metal` (`gold metal frame`), decides by itself. One that
 *    says more (`gold steel`, `white metal gold legs`) says two things, and the colour the build declares decides which of them this material
 *    is: it must be a colour of the warm one. A plating covers what is named after it (`nickel plated brass`).
 *  - A metal said to be steel, chrome, aluminium, nickel or silver alone is never warmed: a photo of one shows the room's lamps.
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
 * bare polished metal, the lower ones are satin, anodised and aged finishes: lit faces of satin bronze sofa legs measured 33 to 38 and of a
 * satin gold plinth 65. A darker reading is the metal in shade, and it is held to the lower L*. `warm`: a metal without a name of its own.
 */
export const METAL_TONES: Readonly<Record<MetalTone, { l: readonly [number, number]; hue: readonly [number, number]; q: readonly [number, number] }>> = {
  gold: { l: [60, 91], hue: [70, 105], q: [0.24, 0.5] },
  brass: { l: [66, 91], hue: [75, 108], q: [0.22, 0.5] },
  champagne: { l: [70, 90], hue: [60, 100], q: [0.1, 0.26] },
  'rose gold': { l: [66, 88], hue: [30, 65], q: [0.13, 0.32] },
  copper: { l: [52, 87], hue: [38, 68], q: [0.17, 0.5] },
  bronze: { l: [30, 75], hue: [50, 90], q: [0.14, 0.45] },
  warm: { l: [50, 91], hue: [45, 105], q: [0.15, 0.5] },
};
/** A nameless metal is warm from this colourfulness of its declared colour (greys the agents declared: up to 0.08; warm metals: from 0.22) … */
export const WARM_DECLARED_Q = 0.2;
/** … and of its measured one (a cream lacquer under the showroom's lamps reads 0.11). */
export const WARM_MEASURED_Q = 0.15;
/** Under this declared L* a bare metal is a coat of paint (`PICK_DARK_METAL_L`). */
const DARK_L = 35;
const BRONZE_SHADE_L = 10;

const TONE_WORDS: Readonly<Record<string, MetalTone>> = {
  gold: 'gold', golden: 'gold', altin: 'gold', brass: 'brass', pirinc: 'brass', champagne: 'champagne', sampanya: 'champagne',
  copper: 'copper', bakir: 'copper', bronze: 'bronze', bronz: 'bronze',
};
const ROSE_WORDS: ReadonlySet<string> = new Set(['rose', 'roze', 'pink', 'pembe']);
const NEUTRAL_WORDS: ReadonlySet<string> = new Set(['steel', 'celik', 'stainless', 'paslanmaz', 'inox', 'chrome', 'krom', 'nickel', 'nikel', 'aluminium', 'aluminum', 'aluminyum', 'silver', 'gumus', 'iron', 'demir', 'zinc', 'cinko']);
const METAL_WORDS: ReadonlySet<string> = new Set(['metal', 'metallic', 'metalic', 'metalik']);
const METALLIC_PAINT: ReadonlySet<string> = new Set(['metallic', 'metalic', 'metalik']);
const PLATED_WORDS: ReadonlySet<string> = new Set(['plated', 'plating', 'coated', 'kaplama', 'kaplamali']);
/** Words between a colour and what has it: `altin renkli metal`, `gold plated metal`. */
const COLOURED_WORDS: ReadonlySet<string> = new Set([...PLATED_WORDS, 'coloured', 'colored', 'colour', 'color', 'renkli', 'renk', 'rengi', 'toned', 'tone', 'tonlu']);
/** Whether a warm metal's word stands directly before one of `nouns`. */
export const toneBefore = (words: readonly string[], nouns: ReadonlySet<string>): boolean => words.some((word, i) => {
  if (!nouns.has(word)) return false;
  let k = i - 1;
  while (k > 0 && COLOURED_WORDS.has(words[k]!)) k--;
  return TONE_WORDS[words[k] ?? ''] !== undefined;
});

/** What a text says of metals. `tone`: the warm one; `other`: the word of another metal beside it (or alone); `sure`: the text alone tells which it is. */
export interface MetalWords { tone: MetalTone | null; other: string | null; sure: boolean }
export function metalWords(text: string): MetalWords {
  const words = wordsOfName(text), tones = words.flatMap((word) => TONE_WORDS[word] ?? []);
  const tone = tones.length === 0 ? null : tones.includes('champagne') ? 'champagne' : tones[0] === 'gold' && words.some((word) => ROSE_WORDS.has(word)) ? 'rose gold' : tones[0]!;
  const neutral = words.find((word) => NEUTRAL_WORDS.has(word)) ?? null;
  if (!tone) return { tone, other: neutral, sure: true };
  if (!neutral) {
    const metal = toneBefore(words, METAL_WORDS) ? null : words.find((word) => METAL_WORDS.has(word)) ?? null;
    return { tone, other: metal, sure: metal === null };
  }
  const toneAt = words.findIndex((word) => TONE_WORDS[word]), neutralAt = words.indexOf(neutral), skinAt = words.findIndex((word) => PLATED_WORDS.has(word)) - 1;
  const skin = words[skinAt] ?? '';
  if (NEUTRAL_WORDS.has(skin) && toneAt > skinAt) return { tone: null, other: skin, sure: true };
  if (TONE_WORDS[skin] && neutralAt > skinAt) return { tone, other: neutral, sure: true };
  // `chrome gold`: chrome is a finish, and is said first.
  if ((neutral === 'chrome' || neutral === 'krom') && neutralAt < toneAt) return { tone: null, other: neutral, sure: true };
  return { tone, other: NEUTRAL_WORDS.has(skin) ? skin : neutral, sure: false };
}

const read = (linear: readonly number[]): { l: number; hue: number; q: number } => {
  const [l, a, b] = linearToLabExact(linear), c = Math.hypot(a, b);
  return { l, hue: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360, q: c / (l + 16) };
};
/** Whether a declared colour can be that of `tone`: warm, and not a white, a cream or a grey. */
const supports = (tone: MetalTone, linear: readonly number[]): boolean => {
  const { hue, q } = read(linear);
  return q >= Math.min(WARM_MEASURED_Q, METAL_TONES[tone].q[0]) && hue >= 30 && hue <= 110;
};
const looksWarm = (linear: readonly number[], least: number): boolean => {
  const { hue, q } = read(linear);
  return q >= least && hue >= METAL_TONES.warm.hue[0] && hue <= METAL_TONES.warm.hue[1];
};

/**
 * The photo's (or the build's) colour held to what the metal can look like. `readings`: the regions it was read from. A lamp
 * whitens one of them and a warm floor reddens another, so of three and more the hue and the colourfulness are the middle ones, each by
 * itself; two have no middle one, and `linear` is what the spread guard made of them. `declared`: a bronze is at most `BRONZE_SHADE_L` darker
 * than the build says, for its range is wide enough to take a shaded region for a dark one.
 */
export function metalColour(tone: MetalTone, linear: readonly number[], readings: readonly (readonly number[])[] = [], declared: readonly number[] | null = null): [number, number, number] {
  const can = METAL_TONES[tone];
  const lit = readings.map(read).filter((one) => one.l >= Math.min(DARK_L, can.l[0])), own = read(linear), of = lit.length > 2 ? lit : [own];
  const median = (values: number[]): number => { const v = values.sort((a, b) => a - b); return (v[(v.length - 1) >> 1]! + v[v.length >> 1]!) / 2; };
  const was = { l: own.l, hue: median(of.map((one) => one.hue)), q: median(of.map((one) => one.q)) };
  const clamp = (v: number, [lo, hi]: readonly [number, number]): number => Math.min(hi, Math.max(lo, v));
  const middle = (can.hue[0] + can.hue[1]) / 2, off = ((((was.hue - middle) % 360) + 540) % 360) - 180;
  // A grey, or a hue from across the circle (a window's blue), says nothing of the metal's own.
  const hue = was.q < 0.03 || Math.abs(off) > 90 ? middle : clamp(middle + off, can.hue);
  const least = tone === 'bronze' && declared && supports(tone, declared) ? clamp(read(declared).l - BRONZE_SHADE_L, can.l) : can.l[0];
  const l = clamp(was.l, [least, can.l[1]]), c = clamp(was.q, can.q) * (l + 16), at = (hue * Math.PI) / 180;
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
  const inAnswer = answer ? metalWords(answer) : null, said = inAnswer && (inAnswer.tone || inAnswer.other) ? inAnswer : metalWords(name);
  // A bronze can be darker than that, when the build declares a bronze's colour.
  const dark = linearToLabExact(facts.declared)[0] < (said.tone && supports(said.tone, facts.declared) ? Math.min(DARK_L, METAL_TONES[said.tone].l[0]) : DARK_L);
  if (family.class === 'lacquer') {
    // A paint is a metal only when it is a metallic one, and in that metal's colour.
    const metallic = facts.metallic >= NAMELESS_METALLIC || [...wordsOfName(name), ...wordsOfName(answer ?? '')].some((w) => METALLIC_PAINT.has(w));
    return said.tone && metallic && !dark && supports(said.tone, facts.declared) ? { family: familyOfTone(said.tone), tone: said.tone } : null;
  }
  if (family.class !== 'metal' || family.family === 'powder coat') return null;
  const word = said.tone && (said.sure || supports(said.tone, facts.declared)) ? said.tone : null;
  // The other metal of the name, when the warm one is not this material's: `nickel plated brass`, and `gold steel` in grey.
  const other = said.tone !== word || (said.sure && !said.tone && (family.family === 'gold' || family.family === 'brass')) ? familyOfWord(said.other ?? 'metal') ?? METAL_FAMILY : null;
  if (facts.chosen) {
    if (family.family === 'iron' && !word) return null;
    if (dark || !looksWarm(facts.declared, WARM_MEASURED_Q)) return family.family === 'steel' || family.family === 'chrome' || family.family === 'iron' ? null : { family: METAL_FAMILY, tone: null };
    return { family: word ? familyOfTone(word) : other ?? family, tone: word ?? 'warm' };
  }
  if (other) return { family: other, tone: null };
  if (family.family === 'gold' || family.family === 'brass') return { family, tone: word ?? family.family };
  if (dark || (family.family === 'chrome' && !word)) return null;
  if (word) return { family: familyOfTone(word), tone: word };
  if (family.family !== 'metal' || said.other !== null) return null;
  return looksWarm(facts.declared, WARM_DECLARED_Q) && (facts.measured === null || looksWarm(facts.measured, WARM_MEASURED_Q)) ? { family, tone: 'warm' } : null;
}
const familyOfTone = (tone: MetalTone): MaterialFamily => familyOfWord(tone === 'champagne' || tone === 'rose gold' ? 'gold' : tone) ?? METAL_FAMILY;
