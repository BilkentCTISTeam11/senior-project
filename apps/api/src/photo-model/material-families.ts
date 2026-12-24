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
export type FinishWord = 'gloss' | 'satin' | 'matt' | 'brushed' | 'polished' | 'fluted' | 'smoked' | 'rustic' | 'veined' | 'light' | 'dark' | 'natural' | 'coarse'
  | 'cathedral' | 'straight' | 'frosted' | 'tufted';
/** The words for a pattern of wood or stone itself: a name that says one means the photo shows it. */
export const GRAIN_WORDS: ReadonlySet<FinishWord> = new Set<FinishWord>(['rustic', 'cathedral', 'straight', 'veined']);
export interface MaterialFamily {
  family: string;
  class: LibraryClass;
  specific: boolean;
  /** The library families that may stand for it, best first; empty: no library material looks like it. */
  uses: readonly string[];
}
/**
 * `coated`: a species under a lacquer or paint word (`lacquered_oak`): the photo says whether the grain shows. `decor`: a wood or
 * stone printed on, or veneered over, something else (`oak-look melamine`, `mermer desenli mdf`): always shown.
 */
export interface NamedMaterial { family: MaterialFamily | null; finishes: FinishWord[]; coated?: true; decor?: true }

const f = (family: string, cls: LibraryClass, words: string, uses: readonly string[] = [family], specific = true): { entry: MaterialFamily; words: string[] } =>
  ({ entry: { family, class: cls, specific, uses }, words: words.split(' ') });

/** Words are as `normaliseMaterialName` leaves them (lower case, no diacritics). `+` joins two words that must both be there. */
const TABLE = [
  f('oak', 'wood', 'oak mese'), f('walnut', 'wood', 'walnut ceviz'), f('teak', 'wood', 'teak tik iroko'), f('maple', 'wood', 'maple akcaagac'),
  f('beech', 'wood', 'beech kayin birch hus', ['maple']), f('pine', 'wood', 'pine cam+agac cam+agaci cam+ahsap spruce ladin fir', ['pine']),
  f('ash', 'wood', 'ash disbudak elm karaagac', ['oak']), f('dark wood', 'wood', 'wenge venge ebony abanoz', ['dark wood']),
  f('red wood', 'wood', 'mahogany maun cherry kiraz rosewood gul+agaci sapele', ['walnut']),
  f('wood', 'wood', 'wood wooden ahsap timber woodgrain kereste', ['oak', 'walnut', 'teak', 'maple', 'pine', 'dark wood'], false),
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
  f('melamine', 'laminate', 'melamine melamin mdf laminate laminat suntalam folyo folyolu membran pvc'), f('plastic', 'plastic', 'plastic plastik acrylic akrilik polypropylene rubber kaucuk silicone silikon'),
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
  grooved: 'fluted', nervurlu: 'fluted', citali: 'fluted', yivli: 'fluted',
  smoked: 'smoked', fume: 'smoked', tinted: 'smoked', frosted: 'frosted', buzlu: 'frosted', kumlu: 'frosted', tufted: 'tufted', quilted: 'tufted', kapitone: 'tufted', kapitoneli: 'tufted',
  rustic: 'rustic', rustik: 'rustic', knotty: 'rustic', knots: 'rustic', budakli: 'rustic', cathedral: 'cathedral', katedral: 'cathedral', veined: 'veined', damarli: 'veined', streaky: 'veined',
  light: 'light', acik: 'light', white: 'light', beyaz: 'light', dark: 'dark', koyu: 'dark', black: 'dark', siyah: 'dark', natural: 'natural', naturel: 'natural', coarse: 'coarse', kalin: 'coarse', basket: 'coarse',
};

/** `straight` is a grain only beside a grain word: `düz ahşap` is plain wood. */
const STRAIGHT_WORDS: ReadonlySet<string> = new Set(['straight', 'duz']);
const VEIN_WORDS: ReadonlySet<string> = new Set(['grain', 'grained', 'damar', 'damarli', 'veined', 'vein', 'veins', 'veining']);
const DIRECTION_WORDS: ReadonlySet<string> = new Set(['vertical', 'dikey', 'horizontal', 'yatay', 'onden', 'arkaya', 'soldan', 'saga']);
/** Words that say a wood or stone is a picture of itself, whatever carries it. */
const PICTURE_WORDS: ReadonlySet<string> = new Set(['look', 'effect', 'decor', 'dekor', 'dekorlu', 'gorunumlu', 'gorunum', 'gorunuslu', 'imitation', 'taklit', 'woodgrain']);
/** Picture words only straight after the wood or stone (`mermer desenli`, `marble patterned`); elsewhere they are a motif (`desenli ahşap`). */
const PICTURE_AFTER: ReadonlySet<string> = new Set(['desen', 'desenli', 'pattern', 'patterned']);
/** Boards and foils that are sold with a decor, and veneers: a wood or stone named with one is what shows. */
const BOARD_WORDS: ReadonlySet<string> = new Set(['melamine', 'melamin', 'mdf', 'laminate', 'laminat', 'suntalam', 'folyo', 'folyolu', 'membran', 'pvc']);
const VENEER_WORDS: ReadonlySet<string> = new Set(['veneer', 'kaplama']);
/** Words of a one-off motif: a photo swatch, unless a decor board carries it. */
const MOTIF_WORDS: ReadonlySet<string> = new Set(['print', 'printed', 'patterned', 'pattern', 'baskili', 'floral', 'cicekli', 'cicek', 'plaid', 'checked', 'striped', 'stripe', 'kilim', 'persian', 'ekose', 'cizgili']);
/** Words that are colours as often as materials: beside another material word they only say the colour (`ash_grey_fabric`, `gold_velvet`). */
const COLOUR_WORDS: ReadonlySet<string> = new Set(['ash', 'slate', 'silver', 'gumus', 'gold', 'golden', 'altin', 'champagne', 'sampanya', 'cherry', 'kiraz', 'bronze', 'bronz', 'copper', 'bakir']);
/** Words that say the word straight before them is a colour (`taş rengi`, `ash grey`, `cherry red`). */
const SHADE_WORDS: ReadonlySet<string> = new Set([
  'grey', 'gray', 'gri', 'rengi', 'renk', 'renkli', 'colour', 'color', 'coloured', 'colored', 'tone', 'tonu', 'red', 'kirmizi', 'kirmizisi', 'white', 'beyaz', 'black', 'siyah',
]);
/** White or black: a veneer called so is a coating (`beyaz kaplama`), a light or dark one is a wood. */
const PAINT_SHADES: ReadonlySet<string> = new Set(['white', 'beyaz', 'black', 'siyah']);
/** Cloth goods: a wood or stone motif on one is a print; what they are made of is said by the other words (`brass curtain rod`, `rattan rug`). */
const CLOTH_GOODS: ReadonlySet<string> = new Set(['rug', 'carpet', 'hali', 'kilim', 'curtain', 'perde']);
/** Specific families that stand over a class word of another class: a coating or a skin (`lacquered_wood`, `leather_fabric`). */
const OVER_CLASS_WORD: ReadonlySet<string> = new Set(['lacquer', 'leather', 'plastic']);
/** Beside these the ASCII word `cam` is glass, whatever the build's roughness. */
const GLASS_FINISHES: ReadonlySet<FinishWord> = new Set<FinishWord>(['frosted', 'fluted', 'smoked']);

const some = (words: readonly string[], set: ReadonlySet<string>): boolean => words.some((word) => set.has(word));

/**
 * A name's finish words. `düz damarlı` is a straight grain and not veins (of a wood: a stone has no grain). A shade said of the veins
 * is not the material's (`beyaz damarlı siyah mermer`), and two shades that are left say nothing.
 */
function finishesOf(words: readonly string[], stone: boolean): FinishWord[] {
  // `dikey damarlı` says which way the grain runs (`grain-direction.ts`), not that it is streaky.
  const directed = !stone && some(words, DIRECTION_WORDS);
  const straight = !stone && some(words, STRAIGHT_WORDS) && some(words, VEIN_WORDS);
  const out = new Set<FinishWord>();
  words.forEach((word, i) => {
    const finish = FINISH_WORDS[word];
    if (!finish || ((straight || directed) && VEIN_WORDS.has(word))) return;
    if ((finish === 'light' || finish === 'dark') && VEIN_WORDS.has(words[i + 1] ?? '')) return;
    out.add(finish);
  });
  if (stone && out.has('light') && out.has('dark')) { out.delete('light'); out.delete('dark'); }
  if (stone && some(words, VEIN_WORDS)) out.add('veined');
  if (straight) out.add('straight');
  return [...out];
}

/**
 * OC-34 (R8): the one family of a name that says several, by what one sees of such a thing: a cloth, skin or weave; else its coat of
 * paint; else what a metal trims (`brass trimmed walnut`); a metal over plastic (`chrome plated plastic`). Among equals the first named
 * (a powder coat is found before the steel under it); `woven` only says how another cloth is made.
 */
const SEEN_FIRST: readonly ReadonlySet<LibraryClass>[] = [new Set<LibraryClass>(['fabric', 'leather', 'weave']), new Set<LibraryClass>(['lacquer', 'laminate']), new Set<LibraryClass>(['wood', 'stone', 'concrete', 'ceramic', 'glass', 'mirror']), new Set<LibraryClass>(['metal'])];
function settled(pool: readonly MaterialFamily[]): MaterialFamily | null {
  const of = SEEN_FIRST.map((classes) => pool.filter((entry) => classes.has(entry.class))).find((entries) => entries.length > 0) ?? pool;
  return of.find((entry) => entry.family !== 'woven') ?? of[0] ?? null;
}

/** OC-34 (R10): a leather with a shimmer of its own, which its colour cannot show. */
const PEARL_WORDS: ReadonlySet<string> = new Set(['pearl', 'pearly', 'pearlescent', 'pearlized', 'sedef', 'sedefli', 'metallic', 'metalic', 'metalik', 'shimmer', 'simli']);
export const isPearly = (name: string, answer?: string): boolean => some([...wordsOfName(name), ...(answer ? wordsOfName(answer) : [])], PEARL_WORDS);

/** The name's words: split at anything that is not a letter, and where a small letter meets a capital one. */
export const wordsOfName = (name: string): string[] => normaliseMaterialName(name.replace(/([a-z])([A-Z])/g, '$1 $2')).split(/[^a-z]+/).filter((word) => word.length > 0);

/**
 * The family a name says, and its finish words. In order: the material words found; a wood or stone shown on something else (`decor`);
 * else a specific word beats a class word of its own class (`oak wood` is oak) and gives way to one of another (`glass_shade` is
 * glass) unless it is a coating; a species under a lacquer is `coated`. Any other two families say nothing certain: null. `glassy`
 * (the build's alpha and roughness) reads the ASCII word `cam`, which is both glass and pine in Turkish.
 * `settle` (OC-34 R8, `sc-5g`): two families are still one of them, never none (`settled`).
 */
export function familyOfName(name: string, glassy = true, settle = false): NamedMaterial {
  const words = wordsOfName(name);
  const board = some(words, BOARD_WORDS), veneer = some(words, VENEER_WORDS), goods = some(words, CLOTH_GOODS);
  const natural = (word: string | undefined): boolean => { const cls = BY_WORD.get(word ?? '')?.class; return cls === 'wood' || cls === 'stone' || word === 'cam'; };
  const after = words.some((word, i) => PICTURE_AFTER.has(word) && natural(words[i - 1]));
  const picture = after || (some(words, PICTURE_WORDS) && (board || !some(words, MOTIF_WORDS)));
  const found = new Set<MaterialFamily>();
  const colours = new Set<MaterialFamily>();
  const taken = new Set<string>();
  for (const pair of BY_PAIR) if (pair.words.every((word) => words.includes(word))) { found.add(pair.entry); pair.words.forEach((word) => taken.add(word)); }
  for (const [i, word] of words.entries()) {
    if (taken.has(word)) continue;
    const next = words[i + 1] ?? '';
    let entry = BY_WORD.get(word) ?? BY_WORD.get(ENDINGS.find((ending) => word.length > ending.length && word.endsWith(ending)) ?? '');
    // `cam` is glass with a glass finish; pine straight before a board, a veneer or `desenli`; else what the build looks like.
    if (word === 'cam' && !words.some((other) => GLASS_FINISHES.has(FINISH_WORDS[other]!))
      && (BOARD_WORDS.has(next) || VENEER_WORDS.has(next) || PICTURE_AFTER.has(next) || (!glassy && !board))) entry = BY_WORD.get('pine')!;
    if (!entry) continue;
    // `taş rengi melamin` is a colour, and so is `ash grey melamine`; `kiraz melamin` is a cherry decor, and `gri taş` a grey stone.
    const shade = SHADE_WORDS.has(next);
    if (entry.class === 'stone' && !entry.specific && shade && !picture) continue;
    const onlyColour = COLOUR_WORDS.has(word) && !((board || veneer || picture) && entry.class === 'wood' && !shade);
    if (onlyColour && !found.has(entry)) colours.add(entry);
    else { found.add(entry); colours.delete(entry); }
  }
  // A colour word is a material only when the name says no other; a veneer alone is wood (but `altın kaplama` is a gilding).
  if (found.size === 0) for (const entry of colours) found.add(entry);
  // A board or foil gives way to the skin or the pane it carries (`deri kaplama mdf`, `pvc rattan`, `cam kapaklı mdf`).
  for (const entry of [...found]) if (entry.family === 'melamine' && [...found].some((other) => other !== entry && other.class !== 'wood' && other.class !== 'stone')) found.delete(entry);
  const motif = goods && (after || some(words, PICTURE_WORDS) || some(words, MOTIF_WORDS) || some(words, PICTURE_AFTER));
  if (goods && [...found].every((entry) => motif && (entry.class === 'wood' || entry.class === 'stone'))) return { family: BY_WORD.get('fabric')!, finishes: finishesOf(words, false) };
  if (found.size === 0 && veneer && !some(words, PAINT_SHADES)) return { family: BY_WORD.get('wood')!, finishes: finishesOf(words, false), decor: true };

  const faces = [...found].filter((entry) => entry.class === 'wood' || entry.class === 'stone');
  const one = faces.filter((entry) => entry.specific);
  const face = one.length === 1 ? one[0]! : faces.length === 1 ? faces[0]! : null;
  const finishes = finishesOf(words, face?.class === 'stone');
  const soft = goods || [...found].some((entry) => entry.class === 'fabric' || entry.class === 'leather');
  const painted = [...found].some((entry) => entry.family === 'lacquer');
  // Under paint only the picture words show a wood: a painted board is paint. On a cloth or a skin the picture is a print.
  if (face && !soft && (picture || ((board || veneer) && !painted))) return { family: face, finishes, decor: true };

  const said = new Set([...found].filter((entry) => !entry.specific).map((entry) => entry.class));
  let specific = [...found].filter((entry) => entry.specific && (said.size === 0 || said.has(entry.class) || OVER_CLASS_WORD.has(entry.family)));
  const species = specific.filter((entry) => entry.class === 'wood' || entry.class === 'stone');
  const coated = species.length === 1 && species[0]!.class === 'wood' && specific.length === 2 && painted;
  if (coated) specific = species;
  const pool = specific.length > 0 ? specific : [...found].filter((entry) => !entry.specific);
  return { family: pool.length === 1 ? pool[0]! : settle ? settled(pool) : null, finishes, ...(coated ? { coated: true as const } : {}) };
}

/**
 * What a material is, from the agent's answer and its name: the answer's family, else the name's; the answer's finish words, with the
 * name's grain kept when the answer says none (`knotty_oak`, answered `matt oak`, is still knotty).
 */
export function namedMaterial(name: string, answer: string | undefined, glassy = true, settle = false): NamedMaterial & { by: 'answer' | 'name' | 'none' } {
  let own = familyOfName(name, glassy);
  let said = answer ? familyOfName(answer, glassy) : null;
  // A name that says the species or weave beats an answer that says several things (`walnut_top`, answered `brass trimmed walnut`); `sofa_fabric` does not.
  if (settle && !own.family?.specific && !said?.family) { own = familyOfName(name, glassy, true); said = answer ? familyOfName(answer, glassy, true) : null; }
  // OC-44: `mirror glass` is a mirror, not a pane.
  if (settle) { own = mirrored(own, name); said = said && mirrored(said, answer!); }
  if (!said) return { ...own, by: own.family ? 'name' : 'none' };
  const read = said.family ? said : own;
  const grain = said.finishes.some((finish) => GRAIN_WORDS.has(finish)) ? [] : own.finishes.filter((finish) => GRAIN_WORDS.has(finish));
  return {
    family: read.family, finishes: [...new Set([...(said.finishes.length > 0 ? said.finishes : own.finishes), ...grain])], by: said.family ? 'answer' : own.family ? 'name' : 'none',
    ...(read.coated ? { coated: true as const } : {}), ...(said.decor || own.decor ? { decor: true as const } : {}),
  };
}

const MIRROR_WORDS: ReadonlySet<string> = new Set(['mirror', 'mirrored', 'ayna', 'aynali']);
const mirrored = (named: NamedMaterial, text: string): NamedMaterial => (named.family?.class === 'glass' && some(wordsOfName(text), MIRROR_WORDS) ? { ...named, family: BY_WORD.get('mirror')! } : named);

/** Whether a build's material looks like glass: some alpha, or very smooth. Settles the word `cam`, glass and pine. */
export const looksGlassy = (alpha: number, roughness: number): boolean => alpha < 1 || roughness <= GLASSY_ROUGHNESS;
const GLASSY_ROUGHNESS = 0.2;

/** The metallic factor from which a material whose name says nothing is a metal (the batch's agents wrote 0.4 to 1). */
export const NAMELESS_METALLIC = 0.4;
/** What a material whose name says nothing is when its metallic factor says metal. */
export const METAL_FAMILY: MaterialFamily = BY_WORD.get('metal')!;
/** The family of one table word. */
export const familyOfWord = (word: string): MaterialFamily | null => BY_WORD.get(word) ?? null;

/** The longest answer kept: a species, a pattern, a finish and two grain directions. */
export const ANSWER_MAX = 96;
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
    const says = entry.slice(at + 1).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, ANSWER_MAX);
    if (materials.includes(material) && says.length > 0) out[material] = says;
  }
  return out;
}

/** Whether a name says a one-off print: the only materials that keep a photo swatch (S2.8). A wood or stone decor is not one: the library has it. */
export const isPrintName = (name: string): boolean => { const words = wordsOfName(name); return (some(words, MOTIF_WORDS) || some(words, PICTURE_AFTER)) && !familyOfName(name).decor; };

/** Clear plastics, which the table keeps with the other plastics, and glass beside a second material word (no one family). */
const CLEAR_WORDS: ReadonlySet<string> = new Set(['glass', 'acrylic', 'akrilik', 'perspex', 'plexiglass', 'pleksi', 'pleksiglas', 'transparent', 'clear', 'seffaf']);
/**
 * OC-30 (`sc-5e`): whether a name says a material one sees through, for V1's "hidden part" (`agent-visibility.ts`). The prompt with
 * material selection asks for family names in English or Turkish, and a build's glass often has no alpha: `buzlu_cam` must not
 * hide what stands behind it, and `clear lacquered oak` is not glass. `glassy` as in `familyOfName` (`budakli_cam` is pine unless it looks like glass).
 */
export function isSeeThroughName(name: string, glassy = true): boolean {
  const { family } = familyOfName(name, glassy);
  return family?.class === 'glass' || ((family === null || family.class === 'plastic' || family.class === 'laminate') && some(wordsOfName(name), CLEAR_WORDS));
}

/** The family words the system prompt lists, one per family of the table that a photo can show. */
export const FAMILY_WORDS_EN = 'oak, walnut, teak, maple, beech, pine, ash, dark wood, marble, travertine, granite, concrete, ceramic, boucle, velvet, linen, chenille, woven fabric, leather, rattan, brass, gold, chrome, steel, iron, powder coat, copper, glass, mirror, lacquer, melamine, plastic';
