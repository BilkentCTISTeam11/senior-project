/**
 * OC-30 step 2 (S2.2): what a build's material is, read from its name (the agent names materials by what they are). A closed
 * table of family words, Turkish and English, matched as whole words; no colour and no photo here. Pure.
 *
 * A family is `specific` when its name says the species, weave or stone (`oak`, `boucle`, `marble`); a class word (`wood`,
 * `fabric`, `stone`, `metal`, `glass`) is not, and the photo then decides whether it is textured (`material-pick.ts`).
 */
import type { LibraryClass } from './library-material';
import { normaliseMaterialName } from './material-class';

/** A finish word of a name: it picks a sub-variant. */
export type FinishWord = 'gloss' | 'satin' | 'matt' | 'brushed' | 'polished' | 'fluted' | 'smoked' | 'rustic' | 'veined' | 'light' | 'dark' | 'natural' | 'coarse';
export interface MaterialFamily {
  family: string;
  class: LibraryClass;
  specific: boolean;
  /** The library families that may stand for it, best first; empty: no library material looks like it. */
  uses: readonly string[];
}
/** `coated`: a species under a lacquer or paint word (`lacquered_oak`): the photo says whether the grain shows. */
export interface NamedMaterial { family: MaterialFamily | null; finishes: FinishWord[]; coated?: true }

const f = (family: string, cls: LibraryClass, words: string, uses: readonly string[] = [family], specific = true): { entry: MaterialFamily; words: string[] } =>
  ({ entry: { family, class: cls, specific, uses }, words: words.split(' ') });

/** Words are as `normaliseMaterialName` leaves them (lower case, no diacritics). `+` joins two words that must both be there. */
const TABLE = [
  f('oak', 'wood', 'oak mese'), f('walnut', 'wood', 'walnut ceviz'), f('teak', 'wood', 'teak tik iroko'), f('maple', 'wood', 'maple akcaagac'),
  f('beech', 'wood', 'beech kayin birch hus', ['maple']), f('pine', 'wood', 'pine cam+agac cam+agaci cam+ahsap spruce ladin fir', ['pine']),
  f('ash', 'wood', 'ash disbudak elm karaagac', ['oak']), f('dark wood', 'wood', 'wenge venge ebony abanoz', ['dark wood']),
  f('red wood', 'wood', 'mahogany maun cherry kiraz rosewood gul+agaci sapele', ['walnut']),
  f('wood', 'wood', 'wood wooden ahsap timber veneer kaplama kereste', ['oak', 'walnut', 'teak', 'maple', 'pine', 'dark wood'], false),
  f('marble', 'stone', 'marble mermer marquina carrara calacatta'), f('travertine', 'stone', 'travertine traverten'),
  f('speckled stone', 'stone', 'granite granit terrazzo quartz kuvars onyx oniks slate arduvaz', []),
  f('stone', 'stone', 'stone tas', ['marble', 'travertine'], false),
  f('concrete', 'concrete', 'concrete beton cement cimento plaster alci', []), f('ceramic', 'ceramic', 'ceramic seramik porcelain porselen enamel emaye', []),
  f('boucle', 'fabric', 'boucle bouclette buklet teddy sherpa'), f('velvet', 'fabric', 'velvet kadife velour microfibre microfiber suede suet nubuck nubuk'),
  f('linen', 'fabric', 'linen keten lampshade abajur shade'), f('chenille', 'fabric', 'chenille sonil'),
  f('woven', 'fabric', 'woven dokuma canvas kanvas cotton pamuk tweed wool yun felt kece jacquard jakar weave piping biye webbing'),
  f('fabric', 'fabric', 'fabric kumas textile tekstil upholstery upholstered doseme cushion minder mattress yatak', ['woven'], false),
  f('leather', 'leather', 'leather deri leatherette faux+leather suni+deri'),
  f('rattan', 'weave', 'rattan ratan hasir wicker cane bambu bamboo'),
  f('brass', 'metal', 'brass pirinc'), f('gold', 'metal', 'gold golden altin champagne sampanya', ['gold', 'brass']), f('chrome', 'metal', 'chrome krom'),
  f('steel', 'metal', 'steel celik stainless paslanmaz nickel nikel inox aluminium aluminum aluminyum silver gumus'),
  f('iron', 'metal', 'iron demir wrought ferforje', ['powder coat']), f('powder coat', 'metal', 'powder+coat powdercoat powder+coated elektrostatik'),
  f('red metal', 'metal', 'copper bakir bronze bronz', []), f('metal', 'metal', 'metal metalic metallic', ['steel', 'chrome', 'powder coat'], false),
  f('glass', 'glass', 'glass cam', ['glass', 'fluted glass'], false), f('mirror', 'mirror', 'mirror ayna'),
  f('lacquer', 'lacquer', 'lacquer lacquered lake lak varnish painted paint boya boyali'),
  f('melamine', 'laminate', 'melamine melamin mdf laminate laminat suntalam'), f('plastic', 'plastic', 'plastic plastik acrylic akrilik polypropylene rubber kaucuk silicone silikon'),
];
const BY_WORD = new Map<string, MaterialFamily>();
const BY_PAIR: { words: string[]; entry: MaterialFamily }[] = [];
for (const { entry, words } of TABLE) for (const word of words) {
  if (word.includes('+')) BY_PAIR.push({ words: word.split('+'), entry });
  else BY_WORD.set(word, entry);
}
/** The words a compound may end in without a gap (`legwood`, `sidemetal`). */
const ENDINGS = ['wood', 'metal', 'glass', 'fabric', 'marble', 'leather'] as const;

const FINISH_WORDS: Readonly<Record<string, FinishWord>> = {
  gloss: 'gloss', glossy: 'gloss', parlak: 'gloss', highgloss: 'gloss', satin: 'satin', saten: 'satin', matt: 'matt', matte: 'matt', mat: 'matt',
  brushed: 'brushed', fircali: 'brushed', fircalanmis: 'brushed', polished: 'polished', cilali: 'polished', fluted: 'fluted', reeded: 'fluted', ribbed: 'fluted', oluklu: 'fluted',
  smoked: 'smoked', fume: 'smoked', tinted: 'smoked', rustic: 'rustic', rustik: 'rustic', knotty: 'rustic', budakli: 'rustic', veined: 'veined', damarli: 'veined', streaky: 'veined',
  light: 'light', acik: 'light', white: 'light', beyaz: 'light', dark: 'dark', koyu: 'dark', black: 'dark', siyah: 'dark', natural: 'natural', naturel: 'natural', coarse: 'coarse', kalin: 'coarse', basket: 'coarse',
};

/** The name's words: split at anything that is not a letter, and where a small letter meets a capital one. */
export const wordsOfName = (name: string): string[] => normaliseMaterialName(name.replace(/([a-z])([A-Z])/g, '$1 $2')).split(/[^a-z]+/).filter((word) => word.length > 0);

/** Words that are colours as often as materials: beside another material word they only say the colour (`ash_grey_fabric`, `gold_velvet`). */
const COLOUR_WORDS: ReadonlySet<string> = new Set(['ash', 'slate', 'silver', 'gumus', 'gold', 'golden', 'altin', 'champagne', 'sampanya', 'cherry', 'kiraz', 'bronze', 'bronz', 'copper', 'bakir']);
/** Specific families that stand over a class word of another class: a coating or a skin (`lacquered_wood`, `leather_fabric`). */
const OVER_CLASS_WORD: ReadonlySet<string> = new Set(['lacquer', 'leather', 'plastic']);
/** The boards that carry a decor: with a species or a stone in the name, the decor is what shows (`oak_melamine`, `marble laminate`). */
const DECOR_BOARDS: ReadonlySet<string> = new Set(['melamine']);

/**
 * The family a name says, and its finish words. Specific words beat a class word of their own class (`oak wood` is oak), and
 * give way to one of another (`glass_shade` is glass) unless they are a coating; a species or stone beats
 * the board it is printed on; a species under a lacquer is `coated`. Any other two families say nothing certain: null.
 * `glassy` (from the build's alpha and roughness) reads the ASCII word `cam`, which is both glass and pine in Turkish.
 */
export function familyOfName(name: string, glassy = true): NamedMaterial {
  const words = wordsOfName(name);
  const found = new Set<MaterialFamily>();
  const taken = new Set<string>();
  const colours = new Set<MaterialFamily>();
  for (const pair of BY_PAIR) if (pair.words.every((word) => words.includes(word))) { found.add(pair.entry); pair.words.forEach((word) => taken.add(word)); }
  for (const word of words) {
    if (taken.has(word)) continue;
    const entry = BY_WORD.get(word) ?? BY_WORD.get(ENDINGS.find((ending) => word.length > ending.length && word.endsWith(ending)) ?? '');
    if (!entry) continue;
    if (COLOUR_WORDS.has(word) && !found.has(entry)) colours.add(entry);
    else { found.add(entry); colours.delete(entry); }
  }
  if (!glassy && words.includes('cam') && !taken.has('cam') && ![...found].some((entry) => entry.specific)) {
    for (const entry of [...found]) if (entry.family === 'glass') found.delete(entry);
    found.add(BY_WORD.get('pine')!);
  }
  // A colour word is a material only when the name says no other.
  if (found.size === 0) for (const entry of colours) found.add(entry);
  const said = new Set([...found].filter((entry) => !entry.specific).map((entry) => entry.class));
  let specific = [...found].filter((entry) => entry.specific && (said.size === 0 || said.has(entry.class) || OVER_CLASS_WORD.has(entry.family)));
  const natural = specific.filter((entry) => entry.class === 'wood' || entry.class === 'stone');
  if (natural.length > 0) specific = specific.filter((entry) => !DECOR_BOARDS.has(entry.family));
  const coated = natural.length === 1 && natural[0]!.class === 'wood' && specific.length === 2 && specific.some((entry) => entry.family === 'lacquer');
  if (coated) specific = natural;
  const pool = specific.length > 0 ? specific : [...found].filter((entry) => !entry.specific);
  const finishes = [...new Set(words.flatMap((word) => (FINISH_WORDS[word] ? [FINISH_WORDS[word]] : [])))];
  return { family: pool.length === 1 ? pool[0]! : null, finishes, ...(coated ? { coated: true as const } : {}) };
}

/** The metallic factor from which a material whose name says nothing is a metal (the batch's agents wrote 0.4 to 1). */
export const NAMELESS_METALLIC = 0.4;
/** What a material whose name says nothing is when its metallic factor says metal. */
export const METAL_FAMILY: MaterialFamily = BY_WORD.get('metal')!;

/**
 * The agent's answers in `finish`'s `plain` (S2.8): `"<material>: <what it is>"`. An entry without a colon, or naming no material
 * of the build, says nothing here. At most one answer per material, the last.
 */
export function answeredFamilies(plain: unknown, materials: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  // Read as the model wrote it: an answer may be Turkish (`body: meşe`), so it is not held to a part name's letters.
  for (const entry of Array.isArray(plain) ? plain.slice(0, 32) : []) {
    if (typeof entry !== 'string') continue;
    const at = entry.indexOf(':');
    if (at < 1) continue;
    const material = entry.slice(0, at).trim();
    // eslint-disable-next-line no-control-regex
    const says = entry.slice(at + 1).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 48);
    if (materials.includes(material) && says.length > 0) out[material] = says;
  }
  return out;
}

/** Whether a name says a one-off print or pattern: the only materials that keep a photo swatch (S2.8). */
const PRINT_WORDS: ReadonlySet<string> = new Set(['print', 'printed', 'patterned', 'pattern', 'floral', 'plaid', 'checked', 'striped', 'stripe', 'kilim', 'persian', 'desenli', 'baskili', 'cicekli', 'ekose', 'cizgili']);
export const isPrintName = (name: string): boolean => wordsOfName(name).some((word) => PRINT_WORDS.has(word));

/** The family words the system prompt lists, one per family of the table that a photo can show. */
export const FAMILY_WORDS_EN = 'oak, walnut, teak, maple, beech, pine, ash, dark wood, marble, travertine, granite, concrete, ceramic, boucle, velvet, linen, chenille, woven fabric, leather, rattan, brass, gold, chrome, steel, iron, powder coat, copper, glass, mirror, lacquer, melamine, plastic';
