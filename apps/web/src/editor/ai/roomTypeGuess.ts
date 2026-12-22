import { toCaptureKey } from '@keyif/scene-schema';

/**
 * AI-12 F2: which example prompts fit the open room. Rooms carry no type, so the editor guesses one from what it can
 * read. The names follow the brief's `ROOM_TYPES` (apps/api/src/ai/propose/vocabulary.ts); WC uses the BATHROOM set and
 * OFFICE the STUDY set, so neither has its own value here.
 */
export type ExampleRoom = 'LIVING' | 'BEDROOM' | 'KIDS' | 'DINING' | 'KITCHEN' | 'BATHROOM' | 'STUDY';

export interface RoomTypeSignals {
  roomName?: string | null;
  designName?: string | null;
  /** `room.capturedObjects[].category` (capture keys; legacy RoomPlan labels are normalised). */
  capturedKeys?: readonly string[];
  /** `categorySlug` of each placed product. */
  itemCategorySlugs?: readonly (string | null | undefined)[];
}

/** Folded (lower-case, no Turkish diacritics) keywords. 4+ letters also match as a prefix ("yatagim" ← `yatag`). */
export const ROOM_KEYWORDS: Readonly<Record<ExampleRoom, readonly string[]>> = {
  KIDS: ['cocuk', 'bebek', 'kids', 'nursery', 'oyun', 'playroom'],
  BEDROOM: ['yatak', 'yatag', 'bedroom', 'uyku', 'bed'],
  LIVING: ['salon', 'oturma', 'living', 'lounge'],
  DINING: ['yemek', 'dining'],
  KITCHEN: ['mutfak', 'kitchen'],
  BATHROOM: ['banyo', 'bathroom', 'wc', 'tuvalet', 'bath'],
  STUDY: ['calisma', 'ofis', 'office', 'study'],
};

/** Short English forms that only match as whole words ("Master bed", "Guest bath"; not "bedding", "bathe"). */
const WHOLE_WORD = new Set(['bed', 'bath']);

/**
 * Tokens that a prefix would wrongly claim: "Stüdyo Daire" (a seed room template, `apps/api/assets/rooms/index.json`) is a studio
 * flat, not a study, but "studyo" starts with `study`.
 */
const NOT_A_KEYWORD = new Set(['studyo']);

/** Capture-key prefixes ("beds" covers `beds` and `beds.*`) and exact keys. Checked against `CAPTURE_REGISTRY` in tests. */
export const CAPTURE_PREFIXES: readonly (readonly [string, ExampleRoom])[] = [
  ['beds', 'BEDROOM'],
  ['seating.sofa', 'LIVING'],
  ['kitchen', 'KITCHEN'],
  ['bathroom', 'BATHROOM'],
];
export const CAPTURE_EXACT: Readonly<Record<string, ExampleRoom>> = {
  'appliances.hob': 'KITCHEN',
  'appliances.oven': 'KITCHEN',
  'appliances.refrigerator': 'KITCHEN',
  'appliances.dishwasher': 'KITCHEN',
};

/** Catalogue category slugs of placed products (all in the API's `CATEGORY_TREE`). */
export const ITEM_SLUGS: Readonly<Record<string, ExampleRoom>> = {
  yatak: 'BEDROOM',
  komodin: 'BEDROOM',
  gardirop: 'BEDROOM',
  sifonyer: 'BEDROOM',
  'yatak-basligi': 'BEDROOM',
  kanepe: 'LIVING',
  koltuk: 'LIVING',
  'moduler-kanepe': 'LIVING',
  berjer: 'LIVING',
  'yemek-masasi': 'DINING',
  'calisma-masasi': 'STUDY',
  'calisma-koltugu': 'STUDY',
};

const FOLD: Record<string, string> = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u' };

/** Turkish lower case, Turkish diacritics folded, any other combining mark dropped. */
export function foldText(text: string): string {
  return text
    .toLocaleLowerCase('tr-TR')
    .replace(/[çğıöşü]/g, (c) => FOLD[c]!)
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
}

const tokensOf = (text: string): string[] => foldText(text).split(/[^\p{L}]+/u).filter((t) => t.length > 0 && !NOT_A_KEYWORD.has(t));

const matches = (token: string, keyword: string) =>
  token === keyword || (keyword.length >= 4 && !WHOLE_WORD.has(keyword) && token.startsWith(keyword));

/** The unique winner of one level, or null (no hit or a tie). KIDS beats BEDROOM when both hit ("çocuk yatak odası"). */
function winner(hits: Map<ExampleRoom, number>): ExampleRoom | null {
  if (hits.has('KIDS') && hits.has('BEDROOM')) hits.delete('BEDROOM');
  let best: ExampleRoom | null = null;
  let bestCount = 0;
  let tied = false;
  for (const [room, count] of hits) {
    if (count > bestCount) {
      best = room;
      bestCount = count;
      tied = false;
    } else if (count === bestCount) tied = true;
  }
  return tied ? null : best;
}

function add(hits: Map<ExampleRoom, number>, room: ExampleRoom | null | undefined) {
  if (room) hits.set(room, (hits.get(room) ?? 0) + 1);
}

function byName(text: string | null | undefined): ExampleRoom | null {
  if (!text) return null;
  const hits = new Map<ExampleRoom, number>();
  for (const token of tokensOf(text)) {
    for (const [room, keywords] of Object.entries(ROOM_KEYWORDS) as [ExampleRoom, readonly string[]][]) {
      if (keywords.some((keyword) => matches(token, keyword))) add(hits, room);
    }
  }
  return winner(hits);
}

export function captureRoomOf(category: string): ExampleRoom | null {
  const key = toCaptureKey(category);
  if (CAPTURE_EXACT[key]) return CAPTURE_EXACT[key];
  return CAPTURE_PREFIXES.find(([prefix]) => key === prefix || key.startsWith(`${prefix}.`) || (prefix === 'seating.sofa' && key.startsWith(prefix)))?.[1] ?? null;
}

function byCapture(keys: readonly string[] | undefined): ExampleRoom | null {
  const hits = new Map<ExampleRoom, number>();
  for (const key of keys ?? []) add(hits, captureRoomOf(key));
  return winner(hits);
}

function byItems(slugs: RoomTypeSignals['itemCategorySlugs']): ExampleRoom | null {
  const hits = new Map<ExampleRoom, number>();
  for (const slug of slugs ?? []) add(hits, slug ? ITEM_SLUGS[slug] : null);
  return winner(hits);
}

/** Levels in order: room name, design name, capture keys, placed products. The first unique winner decides. */
export function guessRoomType({ roomName, designName, capturedKeys, itemCategorySlugs }: RoomTypeSignals): ExampleRoom | null {
  return byName(roomName) ?? byName(designName) ?? byCapture(capturedKeys) ?? byItems(itemCategorySlugs);
}
