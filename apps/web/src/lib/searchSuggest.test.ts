import { expect, it } from 'vitest';
import type { CategoryNode } from '../catalog/categories.api';
import { didYouMean, editDistance, fold, matchCategories } from './searchSuggest';

const node = (name: string, productCount: number, children: CategoryNode[] = []): CategoryNode => ({
  id: name,
  name,
  nameEn: null,
  slug: fold(name).replace(/\s+/g, '-'),
  depth: children.length ? 0 : 1,
  productCount,
  children,
});
const tree = [
  node('Oturma', 43, [
    node('Kanepe', 14),
    node('Koltuk', 12),
    node('Armut Koltuk', 1),
    node('Boş', 0),
  ]),
  node('Aydınlatma', 32, [node('Avize ve Sarkıt', 7), node('Spot', 2)]),
  node('Boş Kategori', 0),
];

it('folds case and Turkish letters', () => {
  expect(fold('  AYDINLATMA ')).toBe('aydinlatma');
  expect(fold('Işık Şömine Çöp Ğ Ü')).toBe('isik somine cop g u');
});

it('measures edit distance and stops early past the limit', () => {
  expect(editDistance('kanape', 'kanepe')).toBe(1);
  expect(editDistance('avze', 'avize')).toBe(1);
  expect(editDistance('masa', 'koltuk', 2)).toBe(3);
});

it('matches categories by prefix, then word prefix, then substring; never empty ones', () => {
  expect(matchCategories('kol', tree).map((c) => c.name)).toEqual(['Koltuk', 'Armut Koltuk']);
  const top = matchCategories('AYDIN', tree)[0];
  expect(top?.name).toBe('Aydınlatma');
  expect(top?.parent).toBeUndefined();
  expect(matchCategories('sark', tree)[0]).toMatchObject({
    name: 'Avize ve Sarkıt',
    parent: 'Aydınlatma',
  });
  expect(matchCategories('boş', tree)).toEqual([]);
  expect(matchCategories('k', tree)).toEqual([]);
});

it('offers the closest category for a misspelt query, and nothing when the text already matches', () => {
  expect(didYouMean('kanape', tree)).toMatchObject({ name: 'Kanepe', parent: 'Oturma' });
  expect(didYouMean('mavi avze', tree)).toMatchObject({ name: 'Avize ve Sarkıt' });
  expect(didYouMean('koltuk', tree)).toBeNull();
  expect(didYouMean('xyzqw', tree)).toBeNull();
  expect(didYouMean('ab', tree)).toBeNull();
});
