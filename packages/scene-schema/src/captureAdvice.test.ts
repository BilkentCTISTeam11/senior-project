import { describe, expect, it } from 'vitest';
import {
  CAPTURE_ADVICE_CODES, CAPTURE_ADVICE_PARTS, CAPTURE_COMPUTED_ADVICE_CODES, CAPTURE_FLAW_CODES, CAPTURE_FLAW_SEVERITIES, CAPTURE_JUDGE_ADVICE_CODES,
  CAPTURE_COMPLEXITIES, CAPTURE_PHOTO_REQUIRED, CAPTURE_PHOTO_SLOTS, CAPTURE_PRECHECK_CONDITION_CODES, CAPTURE_REFLECTIVE, CAPTURE_REVIEW_BANDS, CAPTURE_REVIEW_VIEWS,
  CAPTURE_ROUTES, CAPTURE_SCAN_BLOCKERS, CAPTURE_SIZE_VERDICTS, captureAdviceKeys, capturePhotoSlotsOf, captureRouteOf, captureScanBlockersOf, missingPhotoSlots, captureAdviceListOf, captureAdviceOf, captureAdviceText, captureReviewBandOf,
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
    expect(CAPTURE_COMPUTED_ADVICE_CODES).toEqual(['CHECK_SIZE', 'PHOTO_NOT_FRONTAL']);
    expect(CAPTURE_PRECHECK_CONDITION_CODES).toEqual(['REMOVE_ITEMS_ON_PRODUCT', 'MORE_LIGHT', 'LEFT_SIDE_DARK', 'RIGHT_SIDE_DARK', 'AGAINST_WALL_USE_FIXED_MODE', 'CLEAR_SURROUNDINGS']);
    // Everything any source may say, each once: the judge's, the pre-check's, the computed.
    expect(new Set<string>(CAPTURE_ADVICE_CODES)).toEqual(new Set<string>([...CAPTURE_JUDGE_ADVICE_CODES, ...CAPTURE_PRECHECK_CONDITION_CODES, ...CAPTURE_COMPUTED_ADVICE_CODES]));
    expect(CAPTURE_ADVICE_CODES.slice(0, CAPTURE_JUDGE_ADVICE_CODES.length)).toEqual([...CAPTURE_JUDGE_ADVICE_CODES]);
    expect(CAPTURE_ADVICE_PARTS).toEqual(['HANDLE', 'LEG', 'EDGE', 'SURFACE', 'BACK', 'TOP', 'FRONT']);
    expect(CAPTURE_REVIEW_BANDS).toEqual(['RESHOOT', 'NEEDS_WORK', 'GOOD']);
    for (const list of [CAPTURE_FLAW_CODES, CAPTURE_ADVICE_CODES, CAPTURE_ADVICE_PARTS, CAPTURE_REVIEW_VIEWS, CAPTURE_FLAW_SEVERITIES, CAPTURE_REVIEW_BANDS]) {
      expect(new Set<string>(list).size).toBe(list.length);
    }
  });

  it('what code computes is never something the model may say', () => {
    for (const code of CAPTURE_COMPUTED_ADVICE_CODES) {
      expect(CAPTURE_JUDGE_ADVICE_CODES as readonly string[]).not.toContain(code);
      expect(CAPTURE_PRECHECK_CONDITION_CODES as readonly string[]).not.toContain(code);
    }
    // The route proposal is code's in a pre-check (the route rule), so the pre-check model cannot say it as advice.
    expect(CAPTURE_PRECHECK_CONDITION_CODES as readonly string[]).not.toContain('USE_PHOTO_ROUTE');
  });

  it('is exported from the package root', () => {
    expect(index.CAPTURE_ADVICE_CODES).toBe(CAPTURE_ADVICE_CODES);
    expect(index.captureAdviceText).toBe(captureAdviceText);
  });
});

describe('translation keys', () => {
  it('one key per advice code, part and band, and none for flaws or scores', () => {
    const keys = captureAdviceKeys();
    expect(keys).toHaveLength(
      CAPTURE_ADVICE_CODES.length + CAPTURE_ADVICE_PARTS.length + CAPTURE_REVIEW_BANDS.length + CAPTURE_ROUTES.length + CAPTURE_SCAN_BLOCKERS.length + CAPTURE_PHOTO_SLOTS.length,
    );
    expect(keys).toContain('captureAdvice.route.PHOTO');
    expect(keys).toContain('captureAdvice.blocker.SEE_THROUGH');
    expect(keys).toContain('captureAdvice.slot.DIAGONAL_LEFT');
    expect(keys).toContain('captureAdvice.PHOTO_NOT_FRONTAL');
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

  it('a marker built around the key is not a sentence, for the code and for the part', () => {
    expect(captureAdviceText({ code: 'USE_PHOTO_ROUTE', params: {} }, (key) => `[missing "tr.${key}" translation]`)).toBeNull();
    expect(captureAdviceText({ code: 'ADD_CLOSEUP', params: { part: 'LEG' } }, (key) => tr[key] ?? `[missing "${key}"]`)).toBe('Yakından bir fotoğraf ekleyin');
  });

  it('with the client\'s exists check, a key the locale lacks is missing whatever translate returns', () => {
    const exists = (key: string) => key in tr;
    const fallback = (key: string) => tr[key] ?? 'Model doğrulamadan geçemedi';
    expect(captureAdviceText({ code: 'USE_PHOTO_ROUTE', params: {} }, fallback)).toBe('Model doğrulamadan geçemedi'); // why exists is needed
    expect(captureAdviceText({ code: 'USE_PHOTO_ROUTE', params: {} }, fallback, exists)).toBeNull();
    expect(captureAdviceText({ code: 'ADD_CLOSEUP', params: { part: 'LEG' } }, fallback, exists)).toBe('Yakından bir fotoğraf ekleyin');
    expect(captureAdviceText({ code: 'ADD_CLOSEUP', params: { part: 'HANDLE' } }, fallback, exists)).toBe('Yakından bir fotoğraf ekleyin (kulp)');
  });
});

describe('OC-08c pre-check lists', () => {
  it('lists what the spec and OC-00 rule 17 name, each once', () => {
    expect(CAPTURE_ROUTES).toEqual(['SCAN', 'PHOTO', 'EITHER']);
    expect(CAPTURE_COMPLEXITIES).toEqual(['SIMPLE', 'MEDIUM', 'COMPLEX']);
    expect(CAPTURE_REFLECTIVE).toEqual(['NONE', 'PARTS', 'MAIN_SURFACE']);
    expect(CAPTURE_SCAN_BLOCKERS).toEqual(['THIN_PARTS', 'SEE_THROUGH', 'MIRROR', 'CHROME', 'HIGH_GLOSS']);
    expect(CAPTURE_SIZE_VERDICTS).toEqual(['OK', 'MISMATCH', 'UNKNOWN']);
    for (const list of [CAPTURE_ROUTES, CAPTURE_COMPLEXITIES, CAPTURE_REFLECTIVE, CAPTURE_SCAN_BLOCKERS, CAPTURE_PHOTO_SLOTS]) expect(new Set<string>(list).size).toBe(list.length);
  });

  it('the photo slots are OC-10a\'s, and it requires FRONT, one diagonal and SIDE', () => {
    expect(CAPTURE_PHOTO_SLOTS).toEqual(['FRONT', 'DIAGONAL_LEFT', 'DIAGONAL_RIGHT', 'SIDE', 'BACK', 'CLOSEUP']);
    expect(CAPTURE_PHOTO_REQUIRED).toEqual([['FRONT'], ['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE']]);
    for (const slot of CAPTURE_PHOTO_REQUIRED.flat()) expect(CAPTURE_PHOTO_SLOTS).toContain(slot);
  });

  it('missingPhotoSlots names the groups not yet covered; either diagonal covers its group', () => {
    expect(missingPhotoSlots([])).toEqual([['FRONT'], ['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE']]);
    expect(missingPhotoSlots(['FRONT'])).toEqual([['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE']]);
    expect(missingPhotoSlots(['FRONT', 'DIAGONAL_RIGHT'])).toEqual([['SIDE']]);
    expect(missingPhotoSlots(['SIDE', 'DIAGONAL_LEFT', 'FRONT', 'CLOSEUP'])).toEqual([]);
    expect(missingPhotoSlots(['BACK', 'CLOSEUP', 'OTHER', null])).toEqual([['FRONT'], ['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE']]);
    // The result is a copy: changing it does not change the rule.
    missingPhotoSlots([])[0]!.push('BACK');
    expect(CAPTURE_PHOTO_REQUIRED[0]).toEqual(['FRONT']);
  });

  it('reads a route, blockers and slots from the wire, leaving out what it does not know', () => {
    expect(captureRouteOf('PHOTO')).toBe('PHOTO');
    for (const junk of ['VIDEO', null, undefined, 3]) expect(captureRouteOf(junk)).toBeNull();
    expect(captureScanBlockersOf(['CHROME', 'NEW_BLOCKER', 'CHROME', 'THIN_PARTS', null])).toEqual(['CHROME', 'THIN_PARTS']);
    expect(capturePhotoSlotsOf(['SIDE', 'OTHER', 'FRONT'])).toEqual(['SIDE', 'FRONT']);
    for (const junk of [null, undefined, 'CHROME', {}]) expect(captureScanBlockersOf(junk)).toEqual([]);
  });
});
