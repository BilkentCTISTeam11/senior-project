/**
 * OC-34 (R14, `sc-5g`): the colour words of the vendor's hint ("kadife koyu kahverengi"). Until now only a hex counted in code; a word
 * reached the agent alone, and the measured photo overruled whatever he made of it. A word is wide where a hex is exact, so it does not
 * replace the photo's colour: it bounds it (`within`). Sun on a pile, or a coloured bounce, can move a photo's colour out of what the
 * vendor sees by eye; the vendor's own word cannot be that wrong. The words are data: a closed list, nothing of them is kept.
 */
import { fold } from './agent-colour';
import type { SaidColour } from './material-tint';

type Range = readonly [number, number];
interface Word { stems: readonly string[]; l: Range; hue: Range | null; c: Range }
/** What one still calls by a word: lightness L*, hue in degrees (null: any) and chroma C* (CIELAB). Our judgement, wide on purpose. */
const word = (stems: string, l: Range, hue: Range | null, c: Range): Word => ({ stems: stems.split(' '), l, hue, c });
const WORDS: readonly Word[] = [
  word('kahverengi kahve brown', [12, 58], [40, 80], [6, 40]), word('bej beige', [62, 88], [55, 100], [6, 22]), word('krem cream ekru ecru', [78, 97], [70, 115], [3, 22]),
  word('beyaz white', [85, 100], null, [0, 7]), word('siyah black', [0, 25], null, [0, 6]), word('gri grey gray', [28, 82], null, [0, 7]), word('antrasit anthracite', [15, 40], null, [0, 7]),
  word('lacivert navy', [5, 32], [255, 310], [6, 45]), word('mavi blue', [20, 88], [215, 300], [6, 80]), word('yesil green', [15, 88], [95, 195], [5, 80]), word('kirmizi red', [25, 58], [10, 45], [30, 110]),
  word('bordo burgundy maroon', [12, 38], [-10, 35], [15, 50]), word('pembe pink', [55, 90], [-30, 35], [8, 60]), word('sari yellow', [60, 97], [75, 108], [25, 110]), word('turuncu orange', [48, 82], [42, 75], [35, 110]),
  word('mor purple', [15, 65], [290, 345], [10, 80]), word('vizon mink taupe', [42, 74], [35, 95], [4, 17]), word('taba tan camel', [38, 68], [45, 78], [18, 55]), word('altin gold golden', [50, 82], [70, 98], [18, 60]),
];
const DARK = ['koyu', 'dark'], LIGHT = ['acik', 'light', 'pale'], BETWEEN = ['arasi', 'arasinda', 'between'];
/** What a thing is upholstered or painted with. Closed: a piping, a cushion or a shade is cloth too, but not the cloth. */
const KINDS: Readonly<Record<string, SaidColour['class']>> = Object.fromEntries([
  ...'kumas kumasi doseme dosemesi kadife keten sonil bukle fabric cloth upholstery velvet linen chenille boucle tweed'.split(' ').map((kind) => [kind, 'fabric']),
  ...'deri derisi leather'.split(' ').map((kind) => [kind, 'leather']), ...'lake boya boyali lacquer lacquered paint painted'.split(' ').map((kind) => [kind, 'lacquer']),
]) as Record<string, SaidColour['class']>;
/** Words that change nothing. */
const PLAIN = new Set('renk rengi renkli renkte renginde ton tonu tonunda tonlari tonlarinda color colour colored coloured tone cok very bir ve a an the and is it in mat matt matte satin'.split(' '));

/**
 * The colours said of materials, one a clause; `class` null: the main material. A clause counts only when each of its words is known: colours,
 * light or dark, one kind of cloth, skin or paint, and words that change nothing. Anything else may turn its meaning round ("kahverengi
 * istemiyorum", "siyah ayaklı masa", "black walnut", "sütlü kahve", "siyah biye"), and silence costs only the hint: the photo's colour stays.
 * A clause may be about the one before it ("yastıklar, sarı kadife"), so it counts only when all before it are understood; one with no kind of its
 * own ("siyah, ayaklar") only when the whole hint is.
 */
export function saidColours(hint: string | null | undefined): SaidColour[] {
  if (!hint) return [];
  const clauses = hint.slice(0, 200).split(/[.;,\n]/).filter((clause) => /[\p{L}\p{N}]/u.test(clause)).map(clauseOf);
  const unknown = clauses.indexOf(null), known = unknown < 0 ? clauses : clauses.slice(0, unknown);
  return known.filter((clause): clause is SaidColour => clause !== null && (unknown < 0 || clause.class !== null));
}

function clauseOf(clause: string): SaidColour | null {
  const found: Word[] = [], kinds = new Set<SaidColour['class']>();
  let shade: 'dark' | 'light' | null = null, between = false;
  for (const token of fold(clause).split(/[^\p{L}\p{N}#]+/u).filter((part) => part.length > 0)) {
    const colour = WORDS.find((entry) => entry.stems.includes(token));
    if (colour) found.push(colour);
    else if (DARK.includes(token) || LIGHT.includes(token)) { if (shade) return null; shade = DARK.includes(token) ? 'dark' : 'light'; }
    else if (BETWEEN.includes(token)) between = true;
    else if (Object.hasOwn(KINDS, token)) kinds.add(KINDS[token]!);
    else if (!PLAIN.has(token)) return null;
  }
  const [one, other = one] = found;
  if (!one || !other || found.length !== (between ? 2 : 1) || kinds.size > 1) return null;
  // Halfway between two colours is a colour only when they are neighbours.
  if (one.hue && other.hue && Math.abs(one.hue[0] + one.hue[1] - other.hue[0] - other.hue[1]) > 120) return null;
  const mid = (a: Range, b: Range): [number, number] => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const l = mid(one.l, other.l), half = (l[0] + l[1]) / 2;
  return {
    class: [...kinds][0] ?? null, l: shade === 'dark' ? [0, half] : shade === 'light' ? [half, 100] : l,
    hue: one.hue && other.hue ? mid(one.hue, other.hue) : one.hue ? [...one.hue] : other.hue ? [...other.hue] : null, c: mid(one.c, other.c),
  };
}
