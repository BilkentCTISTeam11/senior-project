import { describe, expect, it } from 'vitest';
import { closestWord, editDistance, maxEdits, type WordCandidate } from './near-match';

const word = (text: string, similarity: number, uses = 1): WordCandidate => ({ word: text, folded: text.toLowerCase(), similarity, uses });

describe('near match: which word a typo means', () => {
  // Similarities are pg_trgm's, measured on the seeded catalogue.
  it.each([
    ['kanepr', [word('Kanepe', 0.556), word('Kanat', 0.3)], 'kanepe'],
    ['kolrtuk', [word('Koltuk', 0.5), word('Koltugu', 0.231)], 'koltuk'],
    ['sandalya', [word('Sandalye', 0.636), word('Sandalyesi', 0.538)], 'sandalye'],
    ['koltk', [word('Koltuk', 0.444), word('Koltugu', 0.4)], 'koltuk'],
    // "kanat" is the closer trigram match; edit distance picks the right word.
    ['kanape', [word('Kanat', 0.444), word('Kanepe', 0.4)], 'kanepe'],
    ['knaepe', [word('Kanepe', 0.273)], 'kanepe'],
  ])('%s', (typo, candidates, meant) => {
    expect(closestWord(typo, candidates)).toBe(meant);
  });

  it.each([
    ['asdfgh', [word('ada', 0.1)]],
    ['telefon', [word('televizyon', 0.357), word('termosifon', 0.267)]],
    ['kitap', [word('kitaplik', 0.5)]],
    ['kedi', [word('kemer', 0.222)]],
    ['araba', [word('arabasi', 0.556)]],
  ])('offers nothing for %s', (typed, candidates) => {
    expect(closestWord(typed, candidates)).toBeNull();
  });

  it('allows no edit under four letters, one up to five, two from six', () => {
    expect([maxEdits(3), maxEdits(4), maxEdits(5), maxEdits(6), maxEdits(12)]).toEqual([0, 1, 1, 2, 2]);
    expect([editDistance('knaepe', 'kanepe'), editDistance('kanape', 'kanat'), editDistance('abc', 'abc')]).toEqual([1, 2, 0]);
  });
});
