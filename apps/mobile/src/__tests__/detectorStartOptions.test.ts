import fs from 'node:fs';
import path from 'node:path';
import i18n from '../i18n';
import { detectorClassesJSON, detectorKeyLimitsJSON, type DetectorMode } from '../capture/detectorClasses';
import { consentCurrent, detectorAccountFlagged, type ConsentMe } from '../capture/detectorConsent';
import type { DetectorReadiness } from '../capture/detectorState';
import { detectorStartOptions, MARK_LABEL_KEYS } from '../capture/detectorStartOptions';
import { homeCaptureLabels } from '../capture/homeCapture';
import { homeDetectorPlan, NO_HOME_DETECTOR } from '../capture/homeStartOptions';

/**
 * M9-2 §6.1 / §10.3: the options builder shared by the single-room scan and the home scan. `legacy` is the decision exactly as `capture.ts`
 * made it inline before the move (M9-3c); the table proves the builder gives the same result for every input.
 */
const row = (type: string, textVersion: number | null = 1, withdrawnAt: string | null = null) => ({ type, textVersion, withdrawnAt, grantedAt: '2026-11-01T00:00:00Z' });
const flagged = { features: ['ROOM_DETECTOR'], entitlements: { captureEnabled: true }, consentRequirements: { DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1 } };
const accounts: Record<string, ConsentMe | undefined> = {
  none: undefined,
  unflagged: { features: [], entitlements: { captureEnabled: true } } as unknown as ConsentMe,
  'unflagged with rows': { features: [], entitlements: { captureEnabled: true }, consentRequirements: flagged.consentRequirements, consents: [row('DETECTOR'), row('OBJECT_PHOTOS')] } as unknown as ConsentMe,
  'flagged, no consent': { ...flagged, consents: [] } as unknown as ConsentMe,
  'flagged, DETECTOR only': { ...flagged, consents: [row('DETECTOR')] } as unknown as ConsentMe,
  'flagged, both current': { ...flagged, consents: [row('DETECTOR'), row('OBJECT_PHOTOS')] } as unknown as ConsentMe,
  'flagged, photos stale text': { ...flagged, consents: [row('DETECTOR'), row('OBJECT_PHOTOS', 0)] } as unknown as ConsentMe,
  'flagged, DETECTOR withdrawn': { ...flagged, consents: [row('DETECTOR', 1, '2026-11-02T00:00:00Z'), row('OBJECT_PHOTOS')] } as unknown as ConsentMe,
  'flagged without the plan entitlement': { ...flagged, entitlements: { captureEnabled: false }, consents: [row('DETECTOR'), row('OBJECT_PHOTOS')] } as unknown as ConsentMe,
};
const readinesses: Record<string, DetectorReadiness> = {
  off: { state: 'off' }, pending: { state: 'pending' }, 'pending v': { state: 'pending', version: 'm7' }, ready: { state: 'ready', version: 'm42' },
};
const modes: (DetectorMode | undefined)[] = [undefined, 'off', 'ane', 'gpu'];

function legacy(me: ConsentMe | undefined, readiness: DetectorReadiness, requested: DetectorMode | undefined, language: 'tr' | 'en', dev: boolean) {
  const consented = consentCurrent(me, 'OBJECT_PHOTOS');
  const devMode = dev && requested && requested !== 'off' && (consented || !detectorAccountFlagged(me)) ? requested : undefined;
  const mode = devMode ?? (readiness.state !== 'off' && consented ? 'ane' : undefined);
  return mode ? {
    mode,
    native: { detector: mode, detectorClasses: detectorClassesJSON(language), detectorKeyLimits: detectorKeyLimitsJSON(),
      ...(readiness.state !== 'off' && readiness.version ? { detectorVersion: readiness.version } : {}) },
  } : { native: {} };
}

describe('detectorStartOptions', () => {
  const dev = (globalThis as unknown as { __DEV__: boolean }).__DEV__;
  afterEach(() => { Object.defineProperty(globalThis, '__DEV__', { value: dev, configurable: true, writable: true }); });
  it.each([true, false])('equals the former inline decision for every account x readiness x DEBUG switch (dev build: %s)', (isDev) => {
    Object.defineProperty(globalThis, '__DEV__', { value: isDev, configurable: true, writable: true });
    for (const [accountName, me] of Object.entries(accounts)) {
      for (const [readinessName, readiness] of Object.entries(readinesses)) {
        for (const requested of modes) {
          for (const language of ['tr', 'en'] as const) {
            expect({ case: `${accountName}/${readinessName}/${requested}/${language}`, result: detectorStartOptions(me, readiness, { devMode: requested, language }) })
              .toEqual({ case: `${accountName}/${readinessName}/${requested}/${language}`, result: legacy(me, readiness, requested, language, isDev) });
          }
        }
      }
    }
  });
  it('omits keys instead of setting them to undefined (the native options are strings)', () => {
    const { native } = detectorStartOptions(accounts['flagged, both current'], { state: 'pending' }, { language: 'tr' });
    expect(Object.keys(native).sort()).toEqual(['detector', 'detectorClasses', 'detectorKeyLimits']);
    expect(Object.keys(detectorStartOptions(accounts.unflagged, readinesses.ready!, { language: 'tr' }).native)).toEqual([]);
  });
});

describe('homeDetectorPlan (M9-2 D8, H2, Q3)', () => {
  const dev = (globalThis as unknown as { __DEV__: boolean }).__DEV__;
  afterEach(() => { Object.defineProperty(globalThis, '__DEV__', { value: dev, configurable: true, writable: true }); });
  it('runs for a flagged account with both consents and a model that is not off, with detector, classes, limits, version and mark keys', () => {
    const plan = homeDetectorPlan(accounts['flagged, both current'], readinesses.ready!, { language: 'tr' });
    expect(plan.mode).toBe('ane');
    expect(plan.options).toEqual({
      detector: 'ane', detectorClasses: detectorClassesJSON('tr'), detectorKeyLimits: detectorKeyLimitsJSON(), detectorVersion: 'm42', markKeys: expect.any(String),
    });
    expect(JSON.parse(plan.options.markKeys!)[0]).toMatchObject({ key: 'lighting.chandelier', anchors: expect.any(Array), terms: expect.any(Array) });
    expect(Object.keys(plan.markLabels).sort()).toEqual([...MARK_LABEL_KEYS].sort());
  });
  it.each(['unflagged', 'unflagged with rows', 'flagged, no consent', 'flagged, DETECTOR only', 'flagged, photos stale text', 'flagged, DETECTOR withdrawn', 'flagged without the plan entitlement', 'none'])(
    'sends no detector, mark or label key for %s, also with a ready model', (name) => {
      expect(homeDetectorPlan(accounts[name === 'none' ? 'none' : name], readinesses.ready!, { language: 'en' })).toEqual(NO_HOME_DETECTOR);
    });
  it('sends nothing while the model readiness is off (no model to run)', () => {
    expect(homeDetectorPlan(accounts['flagged, both current'], readinesses.off!, { language: 'en' })).toBe(NO_HOME_DETECTOR);
  });
  it('the development toggle (enabled: false) omits every key and changes no consent or data', () => {
    expect(homeDetectorPlan(accounts['flagged, both current'], readinesses.ready!, { language: 'en', enabled: false })).toBe(NO_HOME_DETECTOR);
    expect(homeDetectorPlan(accounts['flagged, both current'], readinesses.ready!, { language: 'en', enabled: true }).mode).toBe('ane');
  });
  it('Q3 (b): has no __DEV__ gate, so a production build runs the home detector for a flagged, consented account', () => {
    Object.defineProperty(globalThis, '__DEV__', { value: false, configurable: true, writable: true });
    expect(homeDetectorPlan(accounts['flagged, both current'], readinesses.ready!, { language: 'tr' }).mode).toBe('ane');
  });
  it('never takes a DEBUG detector mode: an unflagged developer account gets nothing in home (H2)', () => {
    // The plan has no devMode input at all; the single-room builder would give this account 'gpu'.
    expect(detectorStartOptions(accounts.unflagged, readinesses.off!, { devMode: 'gpu', language: 'tr' }).mode).toBe('gpu');
    expect(homeDetectorPlan(accounts.unflagged, readinesses.off!, { language: 'tr' })).toBe(NO_HOME_DETECTOR);
  });
});

describe('home mark labels (the keys the native mark flow reads)', () => {
  const listed = fs.readFileSync(path.join(__dirname, '../../modules/capabilities/tests/home-mark-labels.txt'), 'utf8').split('\n').map((line) => line.trim()).filter(Boolean);
  afterAll(async () => { await i18n.changeLanguage('en'); });
  it('the checked-in list is not empty', () => expect(listed.length).toBeGreaterThanOrEqual(14));
  it.each(['tr', 'en'] as const)('every key of home-mark-labels.txt reaches the native home labels in %s, translated', async (language) => {
    await i18n.changeLanguage(language);
    const sent = { ...homeDetectorPlan(accounts['flagged, both current'], readinesses.ready!, { language }).markLabels, ...homeCaptureLabels() };
    const missing = listed.filter((key) => !sent[key]);
    expect(missing).toEqual([]);
    // No raw i18n key path leaks through for a key the tr/en files lack.
    expect(listed.filter((key) => /^capture\.(home\.)?native\./.test(sent[key]!))).toEqual([]);
  });
  it.each(['tr', 'en'] as const)('keeps the {name} and {surface} placeholders the native flow fills (%s)', async (language) => {
    await i18n.changeLanguage(language);
    const { markLabels } = homeDetectorPlan(accounts['flagged, both current'], readinesses.ready!, { language });
    expect(markLabels.markPrompt).toContain('{name}');
    expect(markLabels.markAdded).toContain('{name}');
    expect(markLabels.markAdded).toContain('{surface}');
    expect(markLabels.markAnchor).toContain('{name}');
    expect(markLabels.markAnchor).toContain('{surface}');
    expect(Object.values(markLabels).some((value) => value.includes('{{'))).toBe(false);
  });
  it.each([['tr', 'Bir odada en fazla 40 eşya işaretlenebilir.'], ['en', 'You can mark at most 40 items per room.']] as const)('the per-room limit text is a home label that wins over the single-room "per scan" one (%s)', async (language, text) => {
    await i18n.changeLanguage(language);
    const { markLabels } = homeDetectorPlan(accounts['flagged, both current'], readinesses.ready!, { language });
    expect(markLabels.markLimit).toContain(language === 'tr' ? 'taramada' : 'per scan');
    expect({ ...markLabels, ...homeCaptureLabels() }.markLimit).toBe(text);
  });
  it('a home label of the same name is never replaced by a mark label (cancel stays the home one)', async () => {
    await i18n.changeLanguage('tr');
    const home = homeCaptureLabels();
    expect(home.cancel).toBe(i18n.t('capture.home.native.cancel'));
    expect(Object.keys(homeDetectorPlan(accounts['flagged, both current'], readinesses.ready!, { language: 'tr' }).markLabels)).not.toContain('cancel');
  });
});
