import { describe, expect, it } from 'vitest';
import { canonicalResidualLists, canonicalResiduals, droppedResiduals, matchResiduals, mergeResiduals, residualKey, contentTokens, sameResidual, strongerStatus } from './residuals';

describe('residual identity (S4.0)', () => {
  it('folds case, diacritics, Turkish dotless i and punctuation', () => {
    expect(residualKey('  Duvarı   MAVİYE, boya! ')).toBe('duvari maviye boya');
    expect(residualKey('kâğıdı')).toBe(residualKey('kagidi'));
  });
  it('content tokens: two letters up count (TV, rug), only a closed set of function words is ignored', () => {
    expect(contentTokens('Move the TV to the corner')).toEqual(['move', 'tv', 'corner']);
    expect(contentTokens('Paint the rug red, and do it')).toEqual(['paint', 'rug', 'red']);
  });
  it('same requirement: paraphrase / inflection / containment yes', () => {
    expect(sameResidual('Repaint the wall behind the bookcase green', 'repaint the wall green')).toBe(true);
    expect(sameResidual('Paint the walls blue.', 'paint the wall blue')).toBe(true);
    expect(sameResidual('paint the wall blue', 'paint the wall blue and hang a picture')).toBe(true);
    expect(sameResidual('Duvarı maviye boyama', 'duvarı maviye boya')).toBe(true);
    expect(sameResidual('TV', 'TV')).toBe(true);
  });
  it.each([
    ['paint the wall green', 'paint the ceiling green'],
    ['paint the wall green', 'paint the wall blue'],
    ['move the TV to the corner', 'move the sofa to the corner'],
    ['put the rug under the table', 'put the lamp under the table'],
    ['wallpaper the wall', 'paint the wall'],
    ['wall', 'paint the wall blue'],
    ['to do it', 'to be it'],
    ['', ''],
  ])('different requirement: %s / %s', (a, b) => { expect(sameResidual(a, b)).toBe(false); expect(sameResidual(b, a)).toBe(false); });
  it('the stronger status is unsupported', () => {
    expect(strongerStatus('deferred', 'unsupported')).toBe('unsupported');
    expect(strongerStatus('deferred', 'deferred')).toBe('deferred');
  });
  it('canonical rows: ledger order, exact duplicates collapse, paraphrases survive; list form mirrors it', () => {
    const lists = { unsupported: ['in the corner'], deferred: ['In the corner.', 'paint the wall blue', 'Paint the wall blue please'] };
    expect(canonicalResiduals(lists)).toEqual([
      { text: 'in the corner', status: 'unsupported' }, { text: 'paint the wall blue', status: 'deferred' }, { text: 'Paint the wall blue please', status: 'deferred' }]);
    expect(canonicalResidualLists(lists)).toEqual({ unsupported: ['in the corner'], deferred: ['paint the wall blue', 'Paint the wall blue please'] });
  });
  it('match / merge / dropped', () => {
    const m = matchResiduals([{ text: 'paint the wall blue', status: 'deferred' }], []);
    expect(m.missing).toEqual([0]);
    expect(mergeResiduals([{ text: 'paint the wall blue', status: 'deferred' }, { text: 'Paint the wall blue.', status: 'unsupported' }])).toEqual([{ text: 'paint the wall blue', status: 'unsupported' }]);
    // fuzzy rows are NOT merged: distinct requirements stay distinct
    expect(mergeResiduals([{ text: 'paint the wall blue', status: 'deferred' }, { text: 'paint the wall green', status: 'deferred' }])).toHaveLength(2);
    // one-to-one: two required rows cannot both be answered by one card row
    const one = matchResiduals([{ text: 'paint the wall blue', status: 'deferred' }, { text: 'paint the wall blue now', status: 'deferred' }], [{ text: 'paint the wall blue', status: 'deferred' }]);
    expect(one.missing).toHaveLength(1);
    expect(one.unmatched).toEqual([]);
    const two = matchResiduals([{ text: 'paint the wall green', status: 'deferred' }, { text: 'paint the ceiling green', status: 'deferred' }], [{ text: 'paint the wall green', status: 'deferred' }]);
    expect(two.missing).toEqual([1]);
    expect(droppedResiduals([{ text: 'a thing here', status: 'deferred' }], [], {})).toHaveLength(1);
  });
});
