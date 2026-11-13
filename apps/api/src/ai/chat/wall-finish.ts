import { wallsOf } from '@keyif/scene-engine';
import type { PlacedItem, RoomDocument } from '@keyif/scene-schema';

/**
 * Wall colour for the chat assistant. A wall's finish in a scene is a `MaterialRef`: a key of the editor's built-in material
 * library plus, optionally, a catalogue SURFACE product (a vendor paint with a hex). The scene schema has no free colour, so a
 * colour request always lands on the perceptually nearest paint: a catalogue paint product or a library paint.
 */

/** Wall paints of the editor's library (apps/web/src/editor/materials.ts WALL_MATERIALS, group 'paint'). A spec keeps the two in sync. */
export const LIBRARY_PAINTS: readonly { key: string; hex: string }[] = [
  { key: 'wall/paint-white', hex: '#f3f0ea' }, { key: 'wall/paint-cream', hex: '#efe3cf' }, { key: 'wall/paint-sage', hex: '#b9c4b1' },
  { key: 'wall/paint-terracotta', hex: '#c9856a' }, { key: 'wall/paint-navy', hex: '#3b4a63' }, { key: 'wall/paint-charcoal', hex: '#4d4a47' },
  { key: 'wall/paint-beige', hex: '#d9c9b0' }, { key: 'wall/paint-greige', hex: '#b5ada2' }, { key: 'wall/paint-light-grey', hex: '#d0d1d2' },
  { key: 'wall/paint-dark-grey', hex: '#6f7378' }, { key: 'wall/paint-sand', hex: '#dcbf8c' }, { key: 'wall/paint-mustard', hex: '#c9a227' },
  { key: 'wall/paint-brick-red', hex: '#a4503b' }, { key: 'wall/paint-coffee', hex: '#6b4a37' }, { key: 'wall/paint-olive', hex: '#8b8b4e' },
  { key: 'wall/paint-forest', hex: '#2f4a3a' }, { key: 'wall/paint-sky', hex: '#b7cde0' }, { key: 'wall/paint-petrol', hex: '#2a5f6b' },
  { key: 'wall/paint-blush', hex: '#e8cfc8' }, { key: 'wall/paint-rose', hex: '#c48b91' }, { key: 'wall/paint-burgundy', hex: '#6d2b3a' },
  { key: 'wall/paint-lavender', hex: '#bfb5d3' },
];
const WHITE_KEY = 'wall/paint-white';

// ───────────────────────────── colour ─────────────────────────────

type Rgb = [number, number, number];
export type Lab = [number, number, number];

export function parseHex(value: string): string | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (!m) return null;
  const hex = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join('') : m[1]!;
  return `#${hex.toLowerCase()}`;
}
const rgbOf = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const hexOf = (rgb: Rgb) => `#${rgb.map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, '0')).join('')}`;

/** sRGB hex to CIE L*a*b* (D65). */
export function labOf(hex: string): Lab {
  const [r, g, b] = rgbOf(hex).map((c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }) as Rgb;
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}
/** Perceptual distance (CIE76 delta E): about 2 is just noticeable, above 25 is a clearly different colour. */
export function deltaE(a: string, b: string): number {
  const [l1, a1, b1] = labOf(a); const [l2, a2, b2] = labOf(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return hexOf([(r + m) * 255, (g + m) * 255, (b + m) * 255]);
}

/** [hue, saturation, lightness] of a colour word at its ordinary strength. Longer, more specific words win over the plain ones. */
const WORDS: Record<string, [number, number, number]> = {
  green: [135, 0.38, 0.42], yeşil: [135, 0.38, 0.42], yesil: [135, 0.38, 0.42],
  olive: [62, 0.4, 0.38], zeytin: [62, 0.4, 0.38], haki: [55, 0.3, 0.42],
  sage: [100, 0.15, 0.62], adaçayı: [100, 0.15, 0.62], adacayi: [100, 0.15, 0.62],
  mint: [150, 0.4, 0.8], nane: [150, 0.4, 0.8], emerald: [150, 0.65, 0.3], zümrüt: [150, 0.65, 0.3], zumrut: [150, 0.65, 0.3],
  forest: [140, 0.35, 0.24], orman: [140, 0.35, 0.24], pine: [145, 0.3, 0.28], çam: [145, 0.3, 0.28],
  blue: [215, 0.55, 0.5], mavi: [215, 0.55, 0.5], navy: [220, 0.5, 0.22], lacivert: [220, 0.5, 0.22],
  turquoise: [180, 0.5, 0.45], turkuaz: [180, 0.5, 0.45], teal: [185, 0.55, 0.32], petrol: [195, 0.5, 0.27],
  sky: [205, 0.5, 0.78], gök: [205, 0.5, 0.78],
  red: [2, 0.65, 0.48], kırmızı: [2, 0.65, 0.48], kirmizi: [2, 0.65, 0.48], burgundy: [345, 0.6, 0.25], bordo: [345, 0.6, 0.25],
  pink: [340, 0.6, 0.78], pembe: [340, 0.6, 0.78], rose: [345, 0.35, 0.65], gül: [345, 0.35, 0.65],
  purple: [275, 0.4, 0.4], mor: [275, 0.4, 0.4], lavender: [265, 0.35, 0.78], lavanta: [265, 0.35, 0.78],
  yellow: [48, 0.8, 0.62], sarı: [48, 0.8, 0.62], sari: [48, 0.8, 0.62], mustard: [43, 0.7, 0.45], hardal: [43, 0.7, 0.45],
  orange: [25, 0.8, 0.55], turuncu: [25, 0.8, 0.55], terracotta: [15, 0.5, 0.58], kiremit: [15, 0.55, 0.45],
  brown: [25, 0.4, 0.3], kahverengi: [25, 0.4, 0.3], kahve: [25, 0.4, 0.3], coffee: [25, 0.4, 0.3],
  beige: [38, 0.35, 0.8], bej: [38, 0.35, 0.8], cream: [42, 0.6, 0.88], krem: [42, 0.6, 0.88], sand: [38, 0.4, 0.7], kum: [38, 0.4, 0.7],
  white: [0, 0, 0.96], beyaz: [0, 0, 0.96], black: [0, 0, 0.1], siyah: [0, 0, 0.1],
  grey: [0, 0, 0.5], gray: [0, 0, 0.5], gri: [0, 0, 0.5], anthracite: [0, 0, 0.25], antrasit: [0, 0, 0.25], charcoal: [0, 0, 0.27],
};
const DARK = new Set(['dark', 'koyu', 'deep', 'derin']);
const LIGHT = new Set(['light', 'açık', 'acik', 'soft', 'pale', 'soluk']);
const PASTEL = new Set(['pastel']);
const VERY = new Set(['very', 'çok', 'cok']);
const tokenMatches = (token: string, key: string) => token === key || (token.length > key.length && token.length - key.length <= 3 && token.startsWith(key) && key.length >= 3);

/** A colour request ("#1f4d2b", "dark green", "koyu yeşil", "açık gri") to a hex, or null when no colour word is recognised. */
export function colourToHex(input: string): string | null {
  const hex = parseHex(input);
  if (hex) return hex;
  const tokens = input.toLocaleLowerCase('tr').split(/[^a-zçğıöşü0-9]+/).filter(Boolean);
  let best: { key: string; hsl: [number, number, number] } | undefined;
  for (const token of tokens) for (const [key, hsl] of Object.entries(WORDS)) {
    if (tokenMatches(token, key) && (!best || key.length > best.key.length)) best = { key, hsl };
  }
  if (!best) return null;
  let [h, s, l] = best.hsl;
  const very = tokens.some((token) => VERY.has(token)) ? 0.6 : 1;
  if (tokens.some((token) => DARK.has(token))) { l *= 1 - 0.38 * (very === 1 ? 1 : 1.5); s *= 0.75; } // deep shades of paint are less saturated than the colour wheel's
  else if (tokens.some((token) => LIGHT.has(token))) l += (1 - l) * 0.5 * (very === 1 ? 1 : 1.4);
  else if (tokens.some((token) => PASTEL.has(token))) { s *= 0.55; l = Math.max(l, 0.82); }
  if (s === 0) h = 0;
  return hslToHex(h, s, Math.min(0.97, Math.max(0.05, l)));
}

// ───────────────────────────── choosing the paint ─────────────────────────────

export interface CataloguePaint { id: string; slug: string; name: string; hex: string; vendor: string; image: string | null }
export type WallFinishChoice =
  | { source: 'product'; productId: string; slug: string; name: string; vendor: string; image: string | null; hex: string; key: string; deltaE: number }
  | { source: 'library'; key: string; hex: string; deltaE: number };

/** A catalogue paint within this distance of the best library paint wins a near tie: it is a real, priced product. */
export const PRODUCT_TIE_DELTA_E = 3;

/** The nearest paint to `hex`. The scene stores a library key even for a product (the fallback when the product is withdrawn). */
export function nearestPaint(hex: string, products: readonly CataloguePaint[]): WallFinishChoice {
  const library = LIBRARY_PAINTS.map((paint) => ({ paint, d: deltaE(hex, paint.hex) })).sort((a, b) => a.d - b.d || (a.paint.key < b.paint.key ? -1 : 1))[0]!;
  const candidates = products.map((product) => ({ product, d: deltaE(hex, product.hex) })).sort((a, b) => a.d - b.d || (a.product.slug < b.product.slug ? -1 : 1));
  const best = candidates[0];
  const round = (n: number) => Math.round(n * 10) / 10;
  if (best && best.d <= library.d + PRODUCT_TIE_DELTA_E) {
    // The fallback key is the library paint closest to the PRODUCT's own colour, so a withdrawn product still renders a similar wall.
    const fallback = LIBRARY_PAINTS.map((paint) => ({ paint, d: deltaE(best.product.hex, paint.hex) })).sort((a, b) => a.d - b.d)[0]!.paint.key;
    return { source: 'product', productId: best.product.id, slug: best.product.slug, name: best.product.name, vendor: best.product.vendor, image: best.product.image, hex: best.product.hex, key: fallback, deltaE: round(best.d) };
  }
  return { source: 'library', key: library.paint.key, hex: library.paint.hex, deltaE: round(library.d) };
}
export const libraryKeyNear = (hex: string): string => LIBRARY_PAINTS.map((paint) => ({ paint, d: deltaE(hex, paint.hex) })).sort((a, b) => a.d - b.d)[0]?.paint.key ?? WHITE_KEY;

// ───────────────────────────── which walls ─────────────────────────────

export const WALL_SELECTORS = ['all', 'tv_wall', 'sofa_wall', 'bed_wall', 'door_wall', 'window_wall', 'longest', 'shortest'] as const;
export type WallSelector = (typeof WALL_SELECTORS)[number];
/** Item categories (catalogue slugs, as get_my_design shows them) an item-based selector looks for, in priority order. */
const ITEM_CATEGORIES: Partial<Record<WallSelector, string[]>> = { tv_wall: ['televizyon', 'tv-unitesi'], sofa_wall: ['kanepe', 'koltuk-takimi', 'kose-takimi'], bed_wall: ['yatak', 'baza'] };
/** Two walls this close (metres) to an item, or this close in length, are not told apart: ask the user. */
export const WALL_AMBIGUITY_M = 0.3;

export type WallFailure =
  | { error: 'WALL_AMBIGUOUS'; selector: string; walls: { wallNumber: number; lengthM: number }[]; hint: string }
  | { error: 'WALL_NOT_FOUND'; selector: string; wallCount: number; hint?: string };
export type WallResolution = { ok: true; wallIndexes: number[]; all: boolean } | ({ ok: false } & WallFailure);

const round2 = (n: number) => Math.round(n * 100) / 100;
export function distanceToWall(point: { x: number; z: number }, wall: { start: readonly [number, number]; end: readonly [number, number] }): number {
  const [sx, sz] = wall.start; const [ex, ez] = wall.end;
  const dx = ex - sx; const dz = ez - sz;
  const t = Math.max(0, Math.min(1, ((point.x - sx) * dx + (point.z - sz) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(point.x - (sx + t * dx), point.z - (sz + t * dz));
}

export interface WallContext { room: RoomDocument; items: readonly PlacedItem[]; categoryOf: (item: PlacedItem) => string | undefined }

/**
 * Which room walls the user means. `wallNumbers` are the editor's "Duvar n" (1-based). Descriptors are measured here, never
 * guessed by the model; an unclear answer returns WALL_AMBIGUOUS so the assistant asks one short question.
 */
export function resolveWalls(ctx: WallContext, input: { selectors?: readonly WallSelector[]; wallNumbers?: readonly number[] }): WallResolution {
  const walls = wallsOf([...ctx.room.floorPolygon]);
  const view = (index: number) => ({ wallNumber: index + 1, lengthM: round2(walls[index]!.length) });
  const picked = new Set<number>();
  for (const number of input.wallNumbers ?? []) {
    if (!Number.isInteger(number) || number < 1 || number > walls.length) return { ok: false, error: 'WALL_NOT_FOUND', selector: `wall ${number}`, wallCount: walls.length, hint: `The room has walls 1 to ${walls.length}.` };
    picked.add(number - 1);
  }
  for (const selector of input.selectors ?? []) {
    if (selector === 'all') return { ok: true, wallIndexes: walls.map((wall) => wall.index), all: true };
    if (selector === 'longest' || selector === 'shortest') {
      const ranked = walls.map((wall) => ({ index: wall.index, length: wall.length })).sort((a, b) => (selector === 'longest' ? b.length - a.length : a.length - b.length) || a.index - b.index);
      if (ranked.length > 1 && Math.abs(ranked[0]!.length - ranked[1]!.length) < WALL_AMBIGUITY_M) {
        return { ok: false, error: 'WALL_AMBIGUOUS', selector, walls: ranked.slice(0, 4).map((r) => view(r.index)), hint: 'Ask the user which wall they mean (by its number), then call again with wallNumbers.' };
      }
      picked.add(ranked[0]!.index);
    } else if (selector === 'door_wall' || selector === 'window_wall') {
      const type = selector === 'door_wall' ? 'DOOR' : 'WINDOW';
      const indexes = [...new Set((ctx.room.openings ?? []).filter((opening) => opening.type === type || (type === 'DOOR' && opening.type === 'OPENING')).map((opening) => opening.wallIndex))].filter((index) => index < walls.length);
      if (!indexes.length) return { ok: false, error: 'WALL_NOT_FOUND', selector, wallCount: walls.length, hint: `The room has no ${type === 'DOOR' ? 'door' : 'window'} on its outer walls; ask which wall by number.` };
      if (type === 'DOOR' && indexes.length > 1) return { ok: false, error: 'WALL_AMBIGUOUS', selector, walls: indexes.map(view), hint: 'Several walls have a door. Ask the user which one (by number), then call again with wallNumbers.' };
      for (const index of indexes) picked.add(index);
    } else {
      const slugs = ITEM_CATEGORIES[selector] ?? [];
      const items = slugs.flatMap((slug) => ctx.items.filter((item) => ctx.categoryOf(item) === slug));
      const anchored = items.filter((item) => item.anchor === 'WALL' && item.wallIndex !== undefined && item.wallIndex < walls.length);
      if (!items.length) return { ok: false, error: 'WALL_NOT_FOUND', selector, wallCount: walls.length, hint: `The design has no ${selector.replace('_wall', '')} item to locate the wall by; ask which wall by number.` };
      // Wall-anchored items carry their wall; floor items stand against the nearest wall.
      const near = new Map<number, number>();
      for (const item of anchored) near.set(item.wallIndex!, 0);
      for (const item of items.filter((candidate) => !anchored.includes(candidate))) {
        const ranked = walls.map((wall) => ({ index: wall.index, d: distanceToWall({ x: item.position.x, z: item.position.z }, wall) })).sort((a, b) => a.d - b.d || a.index - b.index);
        if (ranked.length > 1 && ranked[1]!.d - ranked[0]!.d < WALL_AMBIGUITY_M) {
          return { ok: false, error: 'WALL_AMBIGUOUS', selector, walls: ranked.slice(0, 2).map((r) => view(r.index)), hint: 'The item stands in a corner or away from the walls. Ask the user which wall they mean (by number), then call again with wallNumbers.' };
        }
        near.set(ranked[0]!.index, Math.min(near.get(ranked[0]!.index) ?? Infinity, ranked[0]!.d));
      }
      if (near.size > 1) return { ok: false, error: 'WALL_AMBIGUOUS', selector, walls: [...near.keys()].sort((a, b) => a - b).map(view), hint: 'Items of that kind stand against different walls. Ask which wall (by number), then call again with wallNumbers.' };
      for (const index of near.keys()) picked.add(index);
    }
  }
  if (!picked.size) return { ok: false, error: 'WALL_NOT_FOUND', selector: 'none', wallCount: walls.length, hint: 'Pass walls (selectors) or wallNumbers.' };
  const indexes = [...picked].sort((a, b) => a - b);
  return { ok: true, wallIndexes: indexes, all: indexes.length === walls.length };
}
