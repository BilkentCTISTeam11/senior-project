import { describe, expect, it } from 'vitest';
import en from '../../../i18n/locales/en.json';
import tr from '../../../i18n/locales/tr.json';
import { BUILD_FAILURE_SENTENCE_RELEASED, CONFIGURATION_REASON_SENTENCE_RELEASED } from '../../../lib/unreadSentences';
import { photoModelOf } from '../../../vendor/photoModel.api';
import { runReasonText } from './PhotoModelRunCard';

/** `vendorPhotoModel.<key>` of a locale file, or null (as `usePhotoModelText`: never the key itself). */
const textOf = (locale: Record<string, unknown>) => (key: string): string | null => {
  let node: unknown = (locale as { vendorPhotoModel: unknown }).vendorPhotoModel;
  for (const part of key.split('.')) node = node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined;
  return typeof node === 'string' ? node : null;
};
const text = textOf(en);
const OLD_BUILD = 'A model could not be built from these photos. Try again with clearer photos.';
const OLD_SERVICE = 'The model building service cannot be reached right now. Try again later.';

describe('OC-27: the build-failure and configuration sentences (owner-approved 2026-12-20)', () => {
  it('released by the owner on 2026-12-20: both flags true, and the defaults read the new sentences', () => {
    expect(BUILD_FAILURE_SENTENCE_RELEASED).toBe(true);
    expect(CONFIGURATION_REASON_SENTENCE_RELEASED).toBe(true);
    expect(runReasonText(text, 'COULD_NOT_BUILD')).toBe('The model could not be built this time. Try again; if it happens again, ask our team.');
    expect(runReasonText(text, 'SERVICE_UNAVAILABLE', 'CONFIGURATION')).toMatch(/configuration problem on our side \(test system\)/);
    // The configuration sentence only with the API's failureClass (test stacks); never from the reason alone.
    expect(runReasonText(text, 'SERVICE_UNAVAILABLE')).toBe(OLD_SERVICE);
    expect(runReasonText(text, 'SERVICE_UNAVAILABLE', null)).toBe(OLD_SERVICE);
  });

  it('held (flags false), the vendor reads exactly what it read before', () => {
    const held = { buildFailure: false, configuration: false };
    expect(runReasonText(text, 'COULD_NOT_BUILD', null, held)).toBe(OLD_BUILD);
    expect(runReasonText(text, 'SERVICE_UNAVAILABLE', 'CONFIGURATION', held)).toBe(OLD_SERVICE);
  });

  it('released, COULD_NOT_BUILD no longer names the photos; other reasons are unchanged', () => {
    const released = { buildFailure: true, configuration: false };
    expect(runReasonText(text, 'COULD_NOT_BUILD', null, released)).toBe('The model could not be built this time. Try again; if it happens again, ask our team.');
    expect(runReasonText(textOf(tr), 'COULD_NOT_BUILD', null, released)).toBe('Model bu sefer kurulamadı. Yeniden deneyin; sorun sürerse ekibimize başvurun.');
    expect(runReasonText(text, 'COULD_NOT_BUILD', null, released)).not.toMatch(/photo/i);
    expect(runReasonText(text, 'PHOTOS_UNREADABLE', null, released)).toBe('The photos could not be read. Upload the photos again.');
  });

  it('released, the configuration sentence only for a run the API marked CONFIGURATION (never from the reason alone)', () => {
    const released = { buildFailure: false, configuration: true };
    expect(runReasonText(text, 'SERVICE_UNAVAILABLE', 'CONFIGURATION', released)).toMatch(/configuration problem on our side \(test system\)/);
    expect(runReasonText(textOf(tr), 'SERVICE_UNAVAILABLE', 'CONFIGURATION', released)).toMatch(/yapılandırma sorunu/);
    expect(runReasonText(text, 'SERVICE_UNAVAILABLE', null, released)).toBe(OLD_SERVICE);
    expect(runReasonText(text, null, 'CONFIGURATION', released)).toBeNull();
  });

  it('the run view reads failureClass CONFIGURATION only; anything else is null', () => {
    const run = (extra: Record<string, unknown>) => photoModelOf({ run: { id: 'r1', status: 'FAILED', reason: 'SERVICE_UNAVAILABLE', ...extra } }).run!.failureClass;
    expect(run({ failureClass: 'CONFIGURATION' })).toBe('CONFIGURATION');
    expect(run({})).toBeNull();
    expect(run({ failureClass: 'configuration' })).toBeNull();
    expect(run({ failureClass: 'OTHER' })).toBeNull();
  });
});
