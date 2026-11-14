import { describe, expect, it } from 'vitest';
import {
  CAPTURE_ADVICE_CODES, CAPTURE_ADVICE_PARTS, CAPTURE_COMPUTED_ADVICE_CODES, CAPTURE_FLAW_CODES, CAPTURE_FLAW_SEVERITIES, CAPTURE_JUDGE_ADVICE_CODES,
  CAPTURE_REVIEW_BANDS, CAPTURE_REVIEW_VIEWS, captureAdviceKeys, captureAdviceListOf, captureAdviceOf, captureAdviceText, captureReviewBandOf,
  missingCaptureAdviceKeys,
} from './captureAdvice';
import * as index from './index';

/** OC-08 08b-2: the shared code list and the helpers both clients show advice with. */
describe('capture advice codes', () => {
  it('lists the codes OC-08 rev 2 names, each once', () => {
    expect(CAPTURE_JUDGE_ADVICE_CODES).toEqual([
      'RESHOOT_MORE_LIGHT', 'RESHOOT_SOFTER_LIGHT', 'RESHOOT_SIDE_PASS', 'RESHOOT_SLOWER', 'RESHOOT_CLEAR_SURROUNDINGS', 'REMOVE_ITEMS_ON_PRODUCT', 'ADD_CLOSEUP',
      'USE_PHOTO_ROUTE',
    ]);
    expect(CAPTURE_COMPUTED_ADVICE_CODES).toEqual(['CHECK_SIZE']);
    expect(CAPTURE_ADVICE_CODES).toEqual([...CAPTURE_JUDGE_ADVICE_CODES, 'CHECK_SIZE']);
    expect(CAPTURE_ADVICE_PARTS).toEqual(['HANDLE', 'LEG', 'EDGE', 'SURFACE', 'BACK', 'TOP', 'FRONT']);
    expect(CAPTURE_REVIEW_BANDS).toEqual(['RESHOOT', 'NEEDS_WORK', 'GOOD']);
    for (const list of [CAPTURE_FLAW_CODES, CAPTURE_ADVICE_CODES, CAPTURE_ADVICE_PARTS, CAPTURE_REVIEW_VIEWS, CAPTURE_FLAW_SEVERITIES, CAPTURE_REVIEW_BANDS]) {
      expect(new Set<string>(list).size).toBe(list.length);
    }
  });

  it('what code computes is never something the model may say', () => {
    for (const code of CAPTURE_COMPUTED_ADVICE_CODES) expect(CAPTURE_JUDGE_ADVICE_CODES as readonly string[]).not.toContain(code);
  });

  it('is exported from the package root', () => {
    expect(index.CAPTURE_ADVICE_CODES).toBe(CAPTURE_ADVICE_CODES);
    expect(index.captureAdviceText).toBe(captureAdviceText);
  });
});

describe('translation keys', () => {
  it('one key per advice code, part and band, and none for flaws or scores', () => {
    const keys = captureAdviceKeys();
    expect(keys).toHaveLength(CAPTURE_ADVICE_CODES.length + CAPTURE_ADVICE_PARTS.length + CAPTURE_REVIEW_BANDS.length);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain('captureAdvice.CHECK_SIZE');
    expect(keys).toContain('captureAdvice.part.HANDLE');
    expect(keys).toContain('captureAdvice.band.NEEDS_WORK');
    expect(keys.join(' ')).not.toMatch(/HOLE|score/);
  });

  it('missingCaptureAdviceKeys names exactly what a locale lacks', () => {
    expect(missingCaptureAdviceKeys(() => true)).toEqual([]);
    expect(missingCaptureAdviceKeys((key) => key !== 'captureAdvice.ADD_CLOSEUP' && key !== 'captureAdvice.part.LEG')).toEqual(['captureAdvice.ADD_CLOSEUP', 'captureAdvice.part.LEG']);
    expect(missingCaptureAdviceKeys(() => false)).toEqual(captureAdviceKeys());
  });
});

describe('reading advice from the wire', () => {
  it('rebuilds a known entry and nothing but its code and part', () => {
    expect(captureAdviceOf({ code: 'ADD_CLOSEUP', params: { part: 'HANDLE', extra: 1 }, score: 34 })).toEqual({ code: 'ADD_CLOSEUP', params: { part: 'HANDLE' } });
    expect(captureAdviceOf({ code: 'CHECK_SIZE', params: {} })).toEqual({ code: 'CHECK_SIZE', params: {} });
    expect(captureAdviceOf({ code: 'RESHOOT_SLOWER' })).toEqual({ code: 'RESHOOT_SLOWER', params: {} });
  });

  it('leaves out a code it does not know, and keeps the advice when only the part is unknown', () => {
    expect(captureAdviceOf({ code: 'RESHOOT_UPSIDE_DOWN', params: {} })).toBeNull();
    expect(captureAdviceOf({ code: 'ADD_CLOSEUP', params: { part: 'WHEEL' } })).toEqual({ code: 'ADD_CLOSEUP', params: {} });
    for (const junk of [null, undefined, 'ADD_CLOSEUP', 3, [], { code: 7 }, { code: 'toString' }, { code: 'constructor' }]) expect(captureAdviceOf(junk)).toBeNull();
  });

  it('reads a list in order and gives [] for anything that is not one', () => {
    expect(captureAdviceListOf([{ code: 'USE_PHOTO_ROUTE', params: {} }, { code: 'NEW_ON_SERVER', params: {} }, null, { code: 'ADD_CLOSEUP', params: { part: 'LEG' } }]))
      .toEqual([{ code: 'USE_PHOTO_ROUTE', params: {} }, { code: 'ADD_CLOSEUP', params: { part: 'LEG' } }]);
    for (const junk of [null, undefined, {}, 'x']) expect(captureAdviceListOf(junk)).toEqual([]);
  });

  it('reads a band, and null for none or an unknown one', () => {
    expect(captureReviewBandOf('NEEDS_WORK')).toBe('NEEDS_WORK');
    for (const junk of [undefined, null, 'EXCELLENT', 70, 'good']) expect(captureReviewBandOf(junk)).toBeNull();
  });
});

describe('captureAdviceText', () => {
  const tr: Record<string, string> = {
    'captureAdvice.ADD_CLOSEUP': 'Yakından bir fotoğraf ekleyin',
    'captureAdvice.RESHOOT_SLOWER': 'Daha yavaş çekin',
    'captureAdvice.part.HANDLE': 'kulp',
  };
  const translate = (key: string) => tr[key];

  it('gives the sentence, with the part in brackets when there is one', () => {
    expect(captureAdviceText({ code: 'RESHOOT_SLOWER', params: {} }, translate)).toBe('Daha yavaş çekin');
    expect(captureAdviceText({ code: 'ADD_CLOSEUP', params: { part: 'HANDLE' } }, translate)).toBe('Yakından bir fotoğraf ekleyin (kulp)');
  });

  it('drops a part without a label and keeps the sentence', () => {
    expect(captureAdviceText({ code: 'ADD_CLOSEUP', params: { part: 'LEG' } }, translate)).toBe('Yakından bir fotoğraf ekleyin');
  });

  it('leaves the entry out when the code is unknown or its sentence is missing; it never prints another text', () => {
    expect(captureAdviceText({ code: 'NEW_ON_SERVER', params: {} }, () => 'Model doğrulamadan geçemedi')).toBeNull();
    expect(captureAdviceText({ code: 'USE_PHOTO_ROUTE', params: {} }, translate)).toBeNull();
    // i18next returns the key itself for a missing text; others return '' or null.
    expect(captureAdviceText({ code: 'USE_PHOTO_ROUTE', params: {} }, (key) => key)).toBeNull();
    expect(captureAdviceText({ code: 'USE_PHOTO_ROUTE', params: {} }, () => '  ')).toBeNull();
    expect(captureAdviceText({ code: 'USE_PHOTO_ROUTE', params: {} }, () => null)).toBeNull();
  });
});
