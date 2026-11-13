import { describe, expect, it } from 'vitest';
import { fold, searchVariants } from './search-expansion';

describe('chat search expansion (Turkish requests over an English-named catalogue)', () => {
  it('folds Turkish letters', () => {
    expect(fold('Kitaplık  Çalışma')).toBe('kitaplik calisma');
  });
  it('tries the request as given first, then English words with the colour moved into the text', () => {
    const variants = searchVariants({ query: 'bej berjer' });
    expect(variants[0]).toEqual({ query: 'bej berjer', category: true, tags: true, reason: 'as_given' });
    expect(variants.map((v) => v.query)).toContain('accent chair beige');
    expect(variants.find((v) => v.query === 'accent chair beige')).toMatchObject({ category: false, tags: false });
  });
  it('moves tag colours into the text and turns a category slug into words', () => {
    const variants = searchVariants({ category: 'berjer', colours: ['bej'] });
    expect(variants.map((v) => v.reason)).toEqual(['as_given', 'colour_in_text', 'category_as_words', 'category_as_words']);
    expect(variants.slice(2).map((v) => v.query)).toEqual(['accent chair beige', 'armchair beige']);
  });
  it('D5: prototype keys from the model are plain words, never inherited functions', () => {
    for (const key of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(() => searchVariants({ category: key })).not.toThrow();
      expect(searchVariants({ category: key })).toHaveLength(1);
      const variants = searchVariants({ colours: [key] });
      expect(JSON.stringify(variants)).not.toContain('function');
      expect(variants.find((v) => v.reason === 'colour_in_text')?.query).toBe(key.toLowerCase());
    }
  });
  it('adds nothing for an English request without known words', () => {
    expect(searchVariants({ query: 'oak' })).toHaveLength(1);
  });
});

it('AI-37: relevanceWords gives the folded query words plus the English door, window, curtain and colour words', async () => {
  const { relevanceWords } = await import('./search-expansion');
  expect(relevanceWords('beyaz PVC pencere')).toEqual(expect.arrayContaining(['beyaz', 'white', 'pvc', 'pencere', 'window']));
  expect(relevanceWords('ahşap giriş kapısı')).toEqual(expect.arrayContaining(['wood', 'oak']));
  expect(relevanceWords('tül perde')).toEqual(expect.arrayContaining(['sheer', 'curtain']));
});
