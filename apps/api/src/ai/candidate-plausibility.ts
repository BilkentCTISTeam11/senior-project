import type { Size3 } from './candidate-fit';

/**
 * AI-20: the smallest measured size a product of a category can have and still be what the category names. The catalogue holds
 * products filed under a neighbouring category (a 0.31 m low unit under `kitaplik`, a 0.33 m seat under `kanepe`, found in the
 * live catalogue), and the model chooses by style and colour, so such a row is never offered for that slot. Metres, only the
 * categories where the live sizes show clear outliers; a category without an entry is not screened. A pinned product (the user's
 * own pick) is never screened: its slot category is not one of these.
 */
export const MIN_PLAUSIBLE_SIZE: Readonly<Record<string, Readonly<Partial<Size3>>>> = Object.freeze(
  {
    kitaplik: { height: 1.2 },
    gardirop: { height: 1.5 },
    kanepe: { width: 1.0, height: 0.6 },
    'tv-unitesi': { width: 0.8 },
    'yemek-masasi': { height: 0.65 },
    'calisma-masasi': { height: 0.65 },
    sandalye: { height: 0.7 },
    yatak: { width: 0.8 },
  },
);

export function plausibleForCategory(category: string, size: Size3): boolean {
  const min = MIN_PLAUSIBLE_SIZE[category];
  if (!min) return true;
  return (
    size.width >= (min.width ?? 0) &&
    size.depth >= (min.depth ?? 0) &&
    size.height >= (min.height ?? 0)
  );
}
