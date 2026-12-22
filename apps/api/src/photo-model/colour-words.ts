/**
 * OC-34 (R14, `sc-5g`): the colour words of the vendor's hint ("kadife koyu kahverengi"). Until now only a hex counted in code; a word
 * reached the agent alone, and the measured photo overruled whatever he made of it. A word is wide where a hex is exact, so it does not
 * replace the photo's colour: it bounds it (`within`). Sun on a pile, or a coloured bounce, can move a photo's colour out of what the
 * vendor sees by eye; the vendor's own word cannot be that wrong. The words are data: a closed list, nothing of them is kept.
 */
import { fold } from './agent-colour';
import type { LibraryClass } from './library-material';
import { familyOfName } from './material-families';
import type { SaidColour } from './material-tint';

type Lab = [number, number, number];
/** What a word means at its middle (L*, a*, b*). */
const WORDS: readonly { stems: readonly string[]; lab: Lab }[] = [
  { stems: ['kahverengi', 'kahve', 'brown'], lab: [38, 12, 17] }, { stems: ['bej', 'beige'], lab: [76, 3, 14] }, { stems: ['krem', 'cream', 'ekru', 'ecru'], lab: [88, 0, 10] },
  { stems: ['beyaz', 'white'], lab: [94, 0, 1] }, { stems: ['siyah', 'black'], lab: [12, 0, 0] }, { stems: ['gri', 'grey', 'gray'], lab: [58, 0, 1] }, { stems: ['antrasit', 'anthracite'], lab: [30, 0, -2] },
  { stems: ['lacivert', 'navy'], lab: [20, 6, -24] }, { stems: ['mavi', 'blue'], lab: [45, 0, -35] }, { stems: ['yesil', 'green'], lab: [45, -24, 16] }, { stems: ['kirmizi', 'red'], lab: [42, 50, 28] },
  { stems: ['bordo', 'burgundy', 'maroon'], lab: [26, 32, 12] }, { stems: ['pembe', 'pink'], lab: [74, 24, 4] }, { stems: ['sari', 'yellow'], lab: [82, 3, 60] }, { stems: ['turuncu', 'orange'], lab: [65, 40, 55] },
  { stems: ['mor', 'purple'], lab: [38, 28, -28] }, { stems: ['vizon', 'mink', 'taupe'], lab: [58, 5, 9] }, { stems: ['taba', 'tan', 'camel'], lab: [52, 18, 33] }, { stems: ['altin', 'gold', 'golden'], lab: [66, 5, 30] },
];
const DARK = ['koyu', 'dark'], LIGHT = ['acik', 'light', 'pale'], BETWEEN = ['arasi', 'arasinda', 'between'];
/** Kinds whose colour is a dye or a paint. */
const DYED: ReadonlySet<LibraryClass> = new Set<LibraryClass>(['fabric', 'leather', 'lacquer', 'laminate', 'plastic', 'weave', 'rug']);
/** Words that change nothing. */
const PLAIN = new Set('renk rengi renkli renkte renginde ton tonu tonunda tonlari tonlarinda color colour colored coloured tone shade cok very bir ve a an the and is it in mat matt matte satin'.split(' '));
/** How far a colour may lie from the word's middle, in L* and in a*, b*; a shade that was said ("dark brown") is narrower in both. */
export const WORD_REACH = { l: 15, ab: 6 } as const;
export const WORD_SHADE_REACH = { l: 6, ab: 4 } as const;

/**
 * The colours said of materials, one a clause; `class` null: the main material. A clause counts only when each of its words is known: colours,
 * a shade, one kind of cloth, skin or paint, and words that change nothing. Anything else may turn its meaning round ("kahverengi istemiyorum",
 * "siyah ayaklı masa", "black walnut", "sütlü kahve", "beyaz kapaklar"), and silence costs only the hint: the photo's colour stays.
 */
export function saidColours(hint: string | null | undefined): SaidColour[] {
  if (!hint) return [];
  return hint.slice(0, 200).split(/[.;,\n]/).flatMap((clause): SaidColour[] => {
    const labs: Lab[] = [], classes = new Set<LibraryClass>();
    let shade: 'dark' | 'light' | null = null, between = false;
    for (const word of fold(clause).split(/[^\p{L}\p{N}#]+/u).filter((part) => part.length > 0)) {
      const colour = WORDS.find((entry) => entry.stems.includes(word));
      const cls = colour || PLAIN.has(word) ? null : familyOfName(word, true, true).family?.class ?? null;
      if (colour) labs.push(colour.lab);
      else if (DARK.includes(word) || LIGHT.includes(word)) { if (shade) return []; shade = DARK.includes(word) ? 'dark' : 'light'; }
      else if (BETWEEN.includes(word)) between = true;
      else if (cls !== null && DYED.has(cls)) classes.add(cls);
      else if (!PLAIN.has(word)) return [];
    }
    if (labs.length !== (between ? 2 : 1) || classes.size > 1) return [];
    const mean = [0, 1, 2].map((c) => labs.reduce((sum, lab) => sum + lab[c]!, 0) / labs.length) as Lab;
    const cls = [...classes][0] ?? null;
    if (shade === null) return [{ class: cls, lab: mean, reach: WORD_REACH }];
    return [{ class: cls, lab: shade === 'dark' ? mean.map((v) => v * 0.75) as Lab : [mean[0] + (100 - mean[0]) * 0.35, mean[1] * 0.7, mean[2] * 0.7], reach: WORD_SHADE_REACH }];
  });
}
