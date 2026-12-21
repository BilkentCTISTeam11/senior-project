import { describe, expect, it } from 'vitest';
import { canonicalResidualLists, canonicalResiduals, droppedResiduals, matchResiduals, mergeResiduals, residualKey, contentTokens, sameResidual, strongerStatus } from './residuals';

describe('residual identity (S4.0)', () => {
  it('folds case, diacritics, Turkish dotless i and punctuation', () => {
    expect(residualKey('  Duvarı   MAVİYE, boya! ')).toBe('duvari maviye boya');
    expect(residualKey('kâğıdı')).toBe(residualKey('kagidi'));
  });
  it('content tokens: two letters up count (TV, rug), function words and negators are not content', () => {
    expect(contentTokens('Move the TV to the corner')).toEqual(['move', 'tv', 'corner']);
    expect(contentTokens("Don't paint the rug red, and do it")).toEqual(['paint', 'rug', 'red']);
  });
  // sameResidual(required, observed): DIRECTIONAL. `required` is the user's requirement (the verifier's quote), `observed` the card row.
  it('same requirement: the card row restates / extends the required one', () => {
    expect(sameResidual('repaint the wall green', 'Repaint the wall behind the bookcase green')).toBe(true);
    expect(sameResidual('paint the wall blue', 'Paint the walls blue.')).toBe(true);
    expect(sameResidual('paint the wall', 'paint the wall and the ceiling')).toBe(true);
    expect(sameResidual('duvarı maviye boya', 'Duvarı maviye boyama')).toBe(true);
    expect(sameResidual('duvar', 'duvarlarının')).toBe(true);
    expect(sameResidual('duvar', 'duvarı')).toBe(true);
    expect(sameResidual('duvar', 'duvarları')).toBe(true);
    expect(sameResidual('wallpaper', 'wallpaper the living room walls')).toBe(true);
    expect(sameResidual('TV', 'TV')).toBe(true);
  });
  it.each([
    ['partial coverage of a merged requirement', 'paint the wall and the ceiling', 'paint the wall'],
    ['partial coverage (tile)', 'tile the floor and the wall', 'tile the floor'],
    ['less specific card row', 'paint the wall green', 'paint the wall'],
    ['negation on one side', 'paint the wall', 'do not paint the wall'],
    ['negation (contraction)', "don't paint the wall", 'paint the wall'],
    ['negation (TR)', 'duvarı boya', 'duvarı boyamak değil'],
    ['prefix: pin / pink', 'pin the poster', 'pink the poster'],
    ['prefix: bed / bedroom', 'paint the bed', 'paint the bedroom'],
    ['prefix: wall / wallet', 'move the wall', 'move the wallet'],
    ['prefix: tan / tank', 'tan the leather', 'tank the leather'],
    ['prefix: mat / matte', 'mat the floor', 'matte the floor'],
    ['wall / wallpaper', 'wall', 'wallpaper'],
    ['lone short noun', 'wall', 'paint the wall blue'],
    ['lone short noun TV', 'TV', 'TV unit'],
    ['different surface', 'paint the wall green', 'paint the ceiling green'],
    ['different colour', 'paint the wall green', 'paint the wall blue'],
    ['different object', 'move the TV to the corner', 'move the sofa to the corner'],
    ['different operation', 'wallpaper the wall', 'paint the wall'],
    ['stop words only', 'to do it', 'to be it'],
    ['blank', '', ''],
  ])('different requirement: %s', (_l, required, observed) => { expect(sameResidual(required, observed)).toBe(false); });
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
