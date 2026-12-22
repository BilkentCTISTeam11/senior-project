import { capturePhotoSlotKey, captureAdvicePartKey, captureReviewBandKey, captureRouteKey, captureScanBlockerKey } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { captureTestI18n } from './captureTestI18n';
import { captureText } from './captureText';

/** OC-09 D7: one test per kind of text that is read through `captureText`. */
const KINDS = [
  ['band', captureReviewBandKey('NEEDS_WORK'), 'Needs work', 'Geliştirilmeli'],
  ['route', captureRouteKey('SCAN'), 'This product can be scanned with the phone.', 'Bu ürün telefonla taranabilir.'],
  ['blocker', captureScanBlockerKey('MIRROR'), 'Mirror surfaces break a scan.', 'Ayna yüzeyler taramayı bozar.'],
  ['slot', capturePhotoSlotKey('DIAGONAL_LEFT'), 'Front left diagonal', 'Sol ön çapraz'],
  ['part', captureAdvicePartKey('HANDLE'), 'handle', 'kulp'],
  ['viewer label', 'captureReview.view.front', 'Front', 'Ön'],
] as const;

describe('captureText', () => {
  it.each(KINDS)('%s: the text when the language holds it', async (_kind, key, en, tr) => {
    expect(captureText(await captureTestI18n({ lng: 'en' }), key)).toBe(en);
    expect(captureText(await captureTestI18n({ lng: 'tr' }), key)).toBe(tr);
  });

  it.each(KINDS)('%s: null when no language holds it, where i18next itself would print the key', async (_kind, key) => {
    const i18n = await captureTestI18n({ missing: [key] });
    expect(i18n.t(key)).toBe(key); // what a plain t() would have put on the screen
    expect(captureText(i18n, key)).toBeNull();
  });

  it.each(KINDS)('%s: falls back as production does, to the Turkish text when only English lacks it', async (_kind, key, _en, tr) => {
    expect(captureText(await captureTestI18n({ lng: 'en', missingInEn: [key] }), key)).toBe(tr);
  });

  it('a blank text, a text that is the key, or one built around a key is not a text', () => {
    const fake = (value: unknown) => ({ exists: () => true, t: () => value }) as unknown as Parameters<typeof captureText>[0];
    for (const value of ['', '   ', 'captureAdvice.band.GOOD', '[missing captureReview.view.front]', null, undefined, { a: 1 }]) expect(captureText(fake(value), 'captureAdvice.band.GOOD')).toBeNull();
    expect(captureText(fake('İyi'), 'captureAdvice.band.GOOD')).toBe('İyi');
  });

  it('interpolates, and a parent key (an object, not a text) is null', async () => {
    const i18n = await captureTestI18n({ lng: 'tr' });
    expect(captureText(i18n, 'captureReview.part', { part: 'kulp' })).toBe('Bölüm: kulp');
    expect(captureText(i18n, 'captureAdvice.band')).toBeNull();
  });
});
