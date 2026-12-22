import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CAPTURE_ADVICE_CODES, CAPTURE_ADVICE_PARTS, CAPTURE_COMPUTED_ADVICE_CODES, CAPTURE_FLAW_CODES, CAPTURE_FLAW_SEVERITIES, CAPTURE_JUDGE_ADVICE_CODES,
  CAPTURE_LEAVE_CHECK_ADVICE_CODES, CAPTURE_CLOSED_SIDE_ADVICE_CODES, CAPTURE_COMPLEXITIES, CAPTURE_PHOTO_REQUIRED, CAPTURE_PHOTO_SLOT_CHOICES, CAPTURE_PHOTO_SLOTS, CAPTURE_PRECHECK_PHOTO_SLOTS, offeredPhotoSlots, CAPTURE_PRECHECK_CONDITION_CODES, CAPTURE_REFLECTIVE, CAPTURE_REVIEW_BANDS, CAPTURE_REVIEW_VIEWS,
  CAPTURE_ROUTES, CAPTURE_SCAN_BLOCKERS, CAPTURE_SIZE_VERDICTS, captureAdviceKeys, capturePhotoSlotsOf, captureRouteOf, captureScanBlockersOf, missingPhotoSlots, captureAdviceListOf, captureAdviceOf, captureAdviceParts, captureAdviceText, captureReviewBandOf,
  missingCaptureAdviceKeys,
} from './captureAdvice';
import { CAPTURE_ADVICE_TEXTS, type CaptureAdviceTextTree } from './captureAdviceTexts';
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
    expect(CAPTURE_LEAVE_CHECK_ADVICE_CODES).toEqual(['SHOOT_BLURRED', 'TAKE_CLOSEUP']);
    expect(CAPTURE_CLOSED_SIDE_ADVICE_CODES).toEqual(['SIDE_NOT_SHOT']);
    // Everything any source may say, each once: the judge's, the pre-check's, the computed, the leave check's own and the
    // closed-side flag's.
    expect(new Set<string>(CAPTURE_ADVICE_CODES)).toEqual(new Set<string>([
      ...CAPTURE_JUDGE_ADVICE_CODES, ...CAPTURE_PRECHECK_CONDITION_CODES, ...CAPTURE_COMPUTED_ADVICE_CODES, ...CAPTURE_LEAVE_CHECK_ADVICE_CODES,
      ...CAPTURE_CLOSED_SIDE_ADVICE_CODES,
    ]));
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
    // The leave check's own codes are derived by code too: neither the judge nor the pre-check model may say them.
    for (const code of CAPTURE_LEAVE_CHECK_ADVICE_CODES) {
      expect(CAPTURE_JUDGE_ADVICE_CODES as readonly string[]).not.toContain(code);
      expect(CAPTURE_PRECHECK_CONDITION_CODES as readonly string[]).not.toContain(code);
      expect(CAPTURE_COMPUTED_ADVICE_CODES as readonly string[]).not.toContain(code);
    }
    // The closed-side flag's code is code's too (the worker's record): no model and no other code path may say it.
    for (const code of CAPTURE_CLOSED_SIDE_ADVICE_CODES) {
      expect(CAPTURE_JUDGE_ADVICE_CODES as readonly string[]).not.toContain(code);
      expect(CAPTURE_PRECHECK_CONDITION_CODES as readonly string[]).not.toContain(code);
      expect(CAPTURE_COMPUTED_ADVICE_CODES as readonly string[]).not.toContain(code);
      expect(CAPTURE_LEAVE_CHECK_ADVICE_CODES as readonly string[]).not.toContain(code);
    }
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
      CAPTURE_ADVICE_CODES.length + CAPTURE_ADVICE_PARTS.length + CAPTURE_REVIEW_BANDS.length + CAPTURE_ROUTES.length + CAPTURE_SCAN_BLOCKERS.length + CAPTURE_PHOTO_SLOTS.length * 2,
    );
    expect(keys).toContain('captureAdvice.slotHint.DIAGONAL_LEFT');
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

  it('the photo slots, and a set requires the front, one front diagonal and one side', () => {
    expect(CAPTURE_PHOTO_SLOTS).toEqual(['FRONT', 'DIAGONAL_LEFT', 'DIAGONAL_RIGHT', 'SIDE_LEFT', 'SIDE_RIGHT', 'BACK', 'BACK_DIAGONAL_LEFT', 'BACK_DIAGONAL_RIGHT', 'TOP', 'BOTTOM', 'CLOSEUP', 'SIDE']);
    // OC-40: every value of the older list stays valid (stored sets, older phone builds); `SIDE` alone is no longer offered.
    for (const slot of CAPTURE_PRECHECK_PHOTO_SLOTS) expect(CAPTURE_PHOTO_SLOTS).toContain(slot);
    expect(CAPTURE_PHOTO_SLOTS.filter((slot) => !CAPTURE_PHOTO_SLOT_CHOICES.includes(slot))).toEqual(['SIDE']);
    // The pre-check's prompt names these six: changing them needs a new prompt version.
    expect(CAPTURE_PRECHECK_PHOTO_SLOTS).toEqual(['FRONT', 'DIAGONAL_LEFT', 'DIAGONAL_RIGHT', 'SIDE', 'BACK', 'CLOSEUP']);
    expect(CAPTURE_PHOTO_REQUIRED).toEqual([['FRONT'], ['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE', 'SIDE_LEFT', 'SIDE_RIGHT']]);
    for (const slot of CAPTURE_PHOTO_REQUIRED.flat()) expect(CAPTURE_PHOTO_SLOTS).toContain(slot);
  });

  it('missingPhotoSlots names the groups not yet covered; either diagonal covers its group', () => {
    expect(missingPhotoSlots([])).toEqual([['FRONT'], ['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE', 'SIDE_LEFT', 'SIDE_RIGHT']]);
    expect(missingPhotoSlots(['FRONT'])).toEqual([['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE', 'SIDE_LEFT', 'SIDE_RIGHT']]);
    expect(missingPhotoSlots(['FRONT', 'DIAGONAL_RIGHT'])).toEqual([['SIDE', 'SIDE_LEFT', 'SIDE_RIGHT']]);
    expect(missingPhotoSlots(['SIDE', 'DIAGONAL_LEFT', 'FRONT', 'CLOSEUP'])).toEqual([]);
    for (const side of ['SIDE_LEFT', 'SIDE_RIGHT']) expect(missingPhotoSlots(['FRONT', 'DIAGONAL_LEFT', side])).toEqual([]);
    // OC-40: a back diagonal, a top or a bottom photo stands in for no required view.
    expect(missingPhotoSlots(['FRONT', 'BACK_DIAGONAL_LEFT', 'TOP', 'BOTTOM'])).toEqual([['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE', 'SIDE_LEFT', 'SIDE_RIGHT']]);
    expect(missingPhotoSlots(['BACK', 'CLOSEUP', 'OTHER', null])).toEqual([['FRONT'], ['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE', 'SIDE_LEFT', 'SIDE_RIGHT']]);
    // The result is a copy: changing it does not change the rule.
    missingPhotoSlots([])[0]!.push('BACK');
    expect(CAPTURE_PHOTO_REQUIRED[0]).toEqual(['FRONT']);
  });

  it('OC-40: a group is named by the views a client offers; one it cannot offer keeps its own', () => {
    expect(offeredPhotoSlots(['SIDE', 'SIDE_LEFT', 'SIDE_RIGHT'])).toEqual(['SIDE_LEFT', 'SIDE_RIGHT']);
    expect(offeredPhotoSlots(['FRONT'])).toEqual(['FRONT']);
    expect(offeredPhotoSlots(['SIDE'])).toEqual(['SIDE']);
  });

  it('reads a route, blockers and slots from the wire, leaving out what it does not know', () => {
    expect(captureRouteOf('PHOTO')).toBe('PHOTO');
    for (const junk of ['VIDEO', null, undefined, 3]) expect(captureRouteOf(junk)).toBeNull();
    expect(captureScanBlockersOf(['CHROME', 'NEW_BLOCKER', 'CHROME', 'THIN_PARTS', null])).toEqual(['CHROME', 'THIN_PARTS']);
    expect(capturePhotoSlotsOf(['SIDE', 'OTHER', 'FRONT'])).toEqual(['SIDE', 'FRONT']);
    for (const junk of [null, undefined, 'CHROME', {}]) expect(captureScanBlockersOf(junk)).toEqual([]);
  });
});

describe('captureAdviceParts (OC-09 D8)', () => {
  const tr: Record<string, string> = { 'captureAdvice.ADD_CLOSEUP': 'Yakın çekim fotoğraf ekleyin.', 'captureAdvice.part.HANDLE': 'kulp' };
  const translate = (key: string) => tr[key];

  it('gives the sentence and the part label apart, so the label is not printed after the full stop', () => {
    expect(captureAdviceParts({ code: 'ADD_CLOSEUP', params: { part: 'HANDLE' } }, translate)).toEqual({ sentence: 'Yakın çekim fotoğraf ekleyin.', part: 'kulp' });
    expect(captureAdviceParts({ code: 'ADD_CLOSEUP', params: {} }, translate)).toEqual({ sentence: 'Yakın çekim fotoğraf ekleyin.', part: null });
  });

  it('a part without a label is null; an unknown code or a missing sentence leaves the entry out', () => {
    expect(captureAdviceParts({ code: 'ADD_CLOSEUP', params: { part: 'LEG' } }, translate)).toEqual({ sentence: 'Yakın çekim fotoğraf ekleyin.', part: null });
    expect(captureAdviceParts({ code: 'NEW_ON_SERVER', params: {} }, () => 'x')).toBeNull();
    expect(captureAdviceParts({ code: 'USE_PHOTO_ROUTE', params: {} }, (key) => key)).toBeNull();
    expect(captureAdviceParts({ code: 'ADD_CLOSEUP', params: { part: 'HANDLE' } }, () => 'x', (key) => key !== 'captureAdvice.part.HANDLE')).toEqual({ sentence: 'x', part: null });
    expect(captureAdviceParts({ code: 'ADD_CLOSEUP', params: {} }, () => 'x', () => false)).toBeNull();
  });

  it('is exported from the package root', () => {
    expect(index.captureAdviceParts).toBe(captureAdviceParts);
    expect(index.CAPTURE_ADVICE_TEXTS).toBe(CAPTURE_ADVICE_TEXTS);
  });
});

/** OC-09 S1: the texts both clients show, kept once. */
describe('OC-07 07e: the closed-side advice, released (owner-approved 2026-11-15)', () => {
  it('is in the shipped list and the merged texts, so a client reading it from the wire shows it', () => {
    for (const code of CAPTURE_CLOSED_SIDE_ADVICE_CODES) {
      expect(CAPTURE_ADVICE_CODES as readonly string[]).toContain(code);
      expect(captureAdviceKeys()).toContain(`captureAdvice.${code}`);
      expect(captureAdviceOf({ code, params: {} })).toEqual({ code, params: {} });
    }
    expect(index.CAPTURE_CLOSED_SIDE_ADVICE_CODES).toBe(CAPTURE_CLOSED_SIDE_ADVICE_CODES);
    expect('CAPTURE_PROPOSED_ADVICE_CODES' in index).toBe(false);
    expect('CAPTURE_PROPOSED_ADVICE_TEXTS' in index).toBe(false);
  });
  it('holds exactly the sentences the owner approved', () => {
    expect(CAPTURE_ADVICE_TEXTS.tr.SIDE_NOT_SHOT).toBe('Ürünün bir tarafı çekilmemiş görünüyor; modelde o taraf doğru olmayabilir. O tarafı da çekebiliyorsanız yeniden çekin.');
    expect(CAPTURE_ADVICE_TEXTS.en.SIDE_NOT_SHOT).toBe('One side of the product seems not to have been shot; the model may not be right on that side. If you can shoot that side too, shoot again.');
    // It promises nothing about a repair: the server does not repair such a side.
    expect(CAPTURE_ADVICE_TEXTS.tr.SIDE_NOT_SHOT).not.toMatch(/kapatıl|onarıl|düzeltil/);
    expect(CAPTURE_ADVICE_TEXTS.en.SIDE_NOT_SHOT).not.toMatch(/closed|repair|fixed/i);
  });
});

describe('CAPTURE_ADVICE_TEXTS', () => {
  function leaves(tree: CaptureAdviceTextTree, prefix = 'captureAdvice'): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(tree)) {
      if (typeof value === 'string') out[`${prefix}.${key}`] = value;
      else Object.assign(out, leaves(value, `${prefix}.${key}`));
    }
    return out;
  }
  const texts = { tr: leaves(CAPTURE_ADVICE_TEXTS.tr), en: leaves(CAPTURE_ADVICE_TEXTS.en) };
  const sentenceKeys = [
    ...CAPTURE_ADVICE_CODES.map((code) => `captureAdvice.${code}`),
    ...CAPTURE_ROUTES.map((route) => `captureAdvice.route.${route}`),
    ...CAPTURE_SCAN_BLOCKERS.map((blocker) => `captureAdvice.blocker.${blocker}`),
    ...CAPTURE_PHOTO_SLOTS.map((slot) => `captureAdvice.slotHint.${slot}`),
  ];

  it.each(['tr', 'en'] as const)('%s holds every key of the list and no other', (lang) => {
    expect(missingCaptureAdviceKeys((key) => key in texts[lang])).toEqual([]);
    expect(Object.keys(texts[lang]).sort()).toEqual(captureAdviceKeys().sort());
  });

  it('both languages have the same keys', () => {
    expect(Object.keys(texts.tr).sort()).toEqual(Object.keys(texts.en).sort());
  });

  it.each(['tr', 'en'] as const)('%s: no blank text, placeholder, number, score word or model name', (lang) => {
    for (const [key, text] of Object.entries(texts[lang])) {
      expect(text.trim(), key).not.toBe('');
      expect(text, key).toBe(text.trim());
      expect(text, key).not.toMatch(/\{\{|\d/);
      expect(text, key).not.toMatch(/puan|skor|score|claude|anthropic|sonnet|opus|haiku|gpt|gemini|yapay zek|\bAI\b/i);
      expect(text, key).not.toContain('captureAdvice');
    }
  });

  it.each(['tr', 'en'] as const)('%s: owner answer 4, no exclamation mark and no dash used as punctuation; a sentence ends with a full stop', (lang) => {
    for (const [key, text] of Object.entries(texts[lang])) expect(text, key).not.toMatch(/[!\u2013\u2014]/);
    for (const key of sentenceKeys) expect(texts[lang][key], key).toMatch(/\.$/);
  });

  it('the Turkish sentences that ask for something use the polite plural', () => {
    for (const code of CAPTURE_ADVICE_CODES) expect(texts.tr[`captureAdvice.${code}`], code).toMatch(/(ın|in|un|ün)\.$/);
  });

  it('no sentence names the photo route (a vendor cannot open it today); the advice points to the team', () => {
    expect(texts.tr['captureAdvice.USE_PHOTO_ROUTE']).toMatch(/ekibimize başvurun\.$/);
    expect(texts.en['captureAdvice.USE_PHOTO_ROUTE']).toMatch(/ask our team/);
    for (const [key, text] of Object.entries(texts.tr)) expect(text, key).not.toMatch(/fotoğraf rotas|fotoğraftan model|fotoğrafla model|modellenebilir|sekme|düğme|menü/i);
    for (const [key, text] of Object.entries(texts.en)) expect(text, key).not.toMatch(/photo route|modelled from|built from photos|tab\b|button|menu/i);
  });

  it('route.PHOTO says the reason and USE_PHOTO_ROUTE the action, so they do not repeat in one card', () => {
    for (const lang of ['tr', 'en'] as const) {
      const route = texts[lang]['captureAdvice.route.PHOTO']!;
      const advice = texts[lang]['captureAdvice.USE_PHOTO_ROUTE']!;
      // The reason: a scan is not recommended. No action, no team.
      expect(route, lang).toMatch(lang === 'tr' ? /telefonla tarama önerilmiyor\.$/ : /phone scan is not recommended/);
      expect(route, lang).not.toMatch(/ekib|team|başvur|ask/i);
      // The action: ask the team. It does not say again that a scan is not recommended.
      expect(advice, lang).not.toMatch(/önerilmiyor|taram|not recommended|scan/i);
      expect(advice.split(/[;.]/)[0], lang).not.toBe(route.split(/[;.]/)[0]);
    }
  });

  it('route.EITHER is the scan sentence: a product that scans fine is not steered to the team', () => {
    for (const lang of ['tr', 'en'] as const) {
      expect(texts[lang]['captureAdvice.route.EITHER'], lang).toBe(texts[lang]['captureAdvice.route.SCAN']);
      expect(texts[lang]['captureAdvice.route.EITHER'], lang).not.toMatch(/ekib|team/i);
    }
  });

  it('nothing says that a product cannot be scanned: the scan button stays and the proposal is "not recommended"', () => {
    for (const [key, text] of Object.entries(texts.tr)) expect(text, key).not.toMatch(/taranamaz|uygun değil/);
    for (const [key, text] of Object.entries(texts.en)) expect(text, key).not.toMatch(/cannot be scanned|does not suit/);
  });

  it('what a pre-check says of scan frames too says "image", not "photo"', () => {
    for (const code of ['MORE_LIGHT', 'LEFT_SIDE_DARK', 'RIGHT_SIDE_DARK', 'CLEAR_SURROUNDINGS', 'AGAINST_WALL_USE_FIXED_MODE', 'REMOVE_ITEMS_ON_PRODUCT', 'CHECK_SIZE']) {
      expect(texts.tr[`captureAdvice.${code}`], code).not.toMatch(/fotoğraf/i);
      expect(texts.en[`captureAdvice.${code}`], code).not.toMatch(/photo/i);
    }
    expect(texts.tr['captureAdvice.MORE_LIGHT']).toContain('görüntüde');
    expect(texts.en['captureAdvice.MORE_LIGHT']).toContain('in the image');
  });

  it('the band labels mean the same in both languages', () => {
    expect(texts.tr['captureAdvice.band.NEEDS_WORK']).toBe('Geliştirilmeli');
    expect(texts.en['captureAdvice.band.NEEDS_WORK']).toBe('Needs work');
  });

  it('each sentence says what its code means and what a vendor can do today', () => {
    // RESHOOT_SLOWER: the model came out blurred (not "the images are blurred").
    expect(texts.tr['captureAdvice.RESHOOT_SLOWER']).toMatch(/^Model bulanık çıkmış/);
    expect(texts.en['captureAdvice.RESHOOT_SLOWER']).toMatch(/^The model came out blurred/);
    // ADD_CLOSEUP: a scan vendor cannot add a photo; the sentence says how to shoot again, and reads without a part label.
    for (const lang of ['tr', 'en'] as const) expect(texts[lang]['captureAdvice.ADD_CLOSEUP'], lang).not.toMatch(/ekleyin|\badd\b|fotoğraf|photo/i);
    expect(texts.tr['captureAdvice.ADD_CLOSEUP']).toMatch(/yaklaşıp daha uzun çekin\.$/);
    expect(texts.tr['captureAdvice.ADD_CLOSEUP']).not.toMatch(/\bbu bölüm/i);
    // LEFT / RIGHT: the side as seen in the image (a photo or a scan frame).
    for (const side of ['LEFT', 'RIGHT']) {
      expect(texts.tr[`captureAdvice.${side}_SIDE_DARK`], side).toMatch(/^Görüntüde ürünün (sol|sağ) tarafı karanlık/);
      expect(texts.en[`captureAdvice.${side}_SIDE_DARK`], side).toMatch(/^In the image the (left|right) side/);
    }
    expect(texts.tr['captureAdvice.LEFT_SIDE_DARK']).toContain('sol');
    expect(texts.tr['captureAdvice.RIGHT_SIDE_DARK']).toContain('sağ');
    // AGAINST_WALL_USE_FIXED_MODE: the phone has no control to "say so"; nobody is asked to walk
    // round the product (OC-40), and the sentence promises nothing about the sides that are not seen.
    expect(texts.tr['captureAdvice.AGAINST_WALL_USE_FIXED_MODE']).toMatch(/ulaşabildiğiniz yanlarını çekin\.$/);
    expect(texts.tr['captureAdvice.AGAINST_WALL_USE_FIXED_MODE']).not.toMatch(/belirtin|seçin|kapatıl|sonradan/);
    expect(texts.en['captureAdvice.AGAINST_WALL_USE_FIXED_MODE']).not.toMatch(/say so|select|choose|closed|afterwards/);
  });

  it('docs/tasks/capture/OC-09-advice-texts.md, the copy the owner reads, holds exactly these texts', () => {
    const doc = readFileSync(fileURLToPath(new URL('../../../docs/tasks/capture/OC-09-advice-texts.md', import.meta.url)), 'utf8');
    const rows = new Map<string, { tr: string; en: string }>();
    for (const [, key, tr, en] of doc.matchAll(/^\| `([A-Za-z_.]+)` \| (.+?) \| (.+?) \|$/gm)) {
      expect(rows.has(key!), `${key} is listed twice`).toBe(false);
      rows.set(key!, { tr: tr!, en: en! });
    }
    expect([...rows.keys()].map((key) => `captureAdvice.${key}`).sort()).toEqual(captureAdviceKeys().sort());
    for (const [key, row] of rows) expect(row, key).toEqual({ tr: texts.tr[`captureAdvice.${key}`], en: texts.en[`captureAdvice.${key}`] });
    // "When each is given": one entry per advice code, no code missing and none that is not in the list.
    const prose = doc.slice(doc.indexOf('When each is given'), doc.indexOf('## Part labels'));
    const explained = [...prose.matchAll(/^- `([A-Z_]+)` \(/gm)].map((match) => match[1]!);
    expect(explained.length).toBeGreaterThan(0);
    expect([...explained].sort()).toEqual([...CAPTURE_ADVICE_CODES].sort());
  });

  it('captureAdviceParts reads them: every code gives a sentence in both languages', () => {
    for (const lang of ['tr', 'en'] as const) {
      for (const code of CAPTURE_ADVICE_CODES) {
        const parts = captureAdviceParts({ code, params: { part: 'HANDLE' } }, (key) => texts[lang][key], (key) => key in texts[lang]);
        expect(parts, code).toEqual({ sentence: texts[lang][`captureAdvice.${code}`], part: texts[lang]['captureAdvice.part.HANDLE'] });
      }
    }
  });
});
