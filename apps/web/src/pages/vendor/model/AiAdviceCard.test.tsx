// @vitest-environment jsdom
import { CAPTURE_ADVICE_TEXTS } from '@keyif/scene-schema';
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureTestI18n } from '../../../components/capture/captureTestI18n';
import { AiAdviceCard } from './AiAdviceCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.parse('2026-11-15T12:00:00.000Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
const show = (review: unknown, createdAt = ago(1), instance = i18n) =>
  act(async () => root.render(<I18nextProvider i18n={instance}><AiAdviceCard key={createdAt} review={review} createdAt={createdAt} /></I18nextProvider>));
const body = () => host.textContent ?? '';
const en = (code: string) => CAPTURE_ADVICE_TEXTS.en[code] as string;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  i18n = await captureTestI18n({ lng: 'en' });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('AiAdviceCard: the five states (OC-09 D6)', () => {
  it.each([undefined, null, {}, { status: 'FAILED' }, { status: 'SKIPPED' }, 'DONE'])('absent or null (%j): nothing', async (review) => {
    await show(review);
    expect(host.innerHTML).toBe('');
  });

  it('PENDING within the bound: "being prepared", as a status', async () => {
    await show({ status: 'PENDING' }, ago(29));
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Tips for this scan are being prepared.');
    expect(body()).not.toContain('not ready');
  });

  it('PENDING after the bound: "not ready yet", no status role and no reason', async () => {
    await show({ status: 'PENDING', waiting: 'BUDGET', nextAttemptAt: '2026-12-01T00:00:00.000Z', failureCode: 'AI_BUDGET_EXCEEDED' }, ago(31));
    // It promises nothing: a PENDING row can start late (a re-judge) or never run.
    expect(host.querySelector('section')!.textContent).toBe('Tips for this scanTips are not ready yet.');
    expect(body()).not.toMatch(/appear|when they are|soon/);
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(body()).not.toMatch(/budget|BUDGET|2026|December|switched|being prepared/i);
  });

  it('the line changes when the version crosses the bound while the page is open, by the version\'s age', async () => {
    await show({ status: 'PENDING' }, ago(28));
    expect(body()).toContain('being prepared');
    await act(async () => vi.advanceTimersByTime(119_000));
    expect(body()).toContain('being prepared');
    await act(async () => vi.advanceTimersByTime(2_000));
    expect(body()).toContain('Tips are not ready yet');
    expect(body()).not.toContain('being prepared');
  });

  it('DONE with sentences: the band chip if sent, the sentences as a list, and that the tips decide nothing', async () => {
    await show({ status: 'DONE', band: 'NEEDS_WORK', advice: [{ code: 'RESHOOT_SLOWER', params: {} }, { code: 'ADD_CLOSEUP', params: { part: 'HANDLE' } }] });
    expect(host.querySelector('[data-capture-band]')?.textContent).toBe('Needs work');
    expect([...host.querySelectorAll('ul > li')].map((li) => li.textContent)).toEqual([en('RESHOOT_SLOWER'), `${en('ADD_CLOSEUP')}Part: handle`]);
    expect(body()).toContain('These are tips. Our team reviews your model and decides.');
    expect(host.querySelector('section')!.getAttribute('aria-label')).toBe('Tips for this scan');
    // Without a band from the server there is no chip.
    await show({ status: 'DONE', advice: [{ code: 'RESHOOT_SLOWER', params: {} }] });
    expect(host.querySelector('[data-capture-band]')).toBeNull();
  });

  it('DONE with an empty advice list: "No tips for this scan"; with a band, the band and that it decides nothing', async () => {
    await show({ status: 'DONE', advice: [] });
    expect(body()).toBe('Tips for this scanNo tips for this scan.');
    expect(host.querySelector('ul')).toBeNull();
    await show({ status: 'DONE', band: 'GOOD', advice: [] });
    expect(host.querySelector('[data-capture-band]')?.textContent).toBe('Good');
    expect(body()).toBe('Tips for this scanGoodNo tips for this scan.These are tips. Our team reviews your model and decides.');
  });

  it('tips were sent but this build has no text for them: that is not "no tips"; the band stands alone, or nothing is drawn', async () => {
    await show({ status: 'DONE', band: 'NEEDS_WORK', advice: [{ code: 'NEW_ON_SERVER', params: {} }] });
    expect(body()).toBe('Tips for this scanNeeds workThese are tips. Our team reviews your model and decides.');
    expect(body()).not.toContain('No tips');
    await show({ status: 'DONE', advice: [{ code: 'NEW_ON_SERVER', params: {} }] });
    expect(host.innerHTML).toBe('');
    // Advice that is not a list at all (a newer server's shape) is not "no tips" either.
    await show({ status: 'DONE', advice: { codes: ['MORE_LIGHT'] } });
    expect(host.innerHTML).toBe('');
    await show({ status: 'DONE' });
    expect(host.innerHTML).toBe('');
  });

  it('whenever a band chip is shown, the card says that it decides nothing', async () => {
    for (const advice of [[], [{ code: 'MORE_LIGHT', params: {} }], [{ code: 'NEW_ON_SERVER', params: {} }]]) {
      await show({ status: 'DONE', band: 'RESHOOT', advice });
      expect(host.querySelector('[data-capture-band]')).not.toBeNull();
      expect(body(), JSON.stringify(advice)).toContain('These are tips. Our team reviews your model and decides.');
    }
  });
});

describe('AiAdviceCard: what a vendor never sees (OC-00 rule 12)', () => {
  it('a response with score, flaws, note, limits, model and prompt version renders none of them', async () => {
    await show({
      status: 'DONE', band: 'RESHOOT', advice: [{ code: 'MORE_LIGHT', params: { part: 'TOP', score: 12 }, score: 12 }],
      score: 34, layout: 41, detail: 27, materials: 38, flaws: [{ code: 'HOLE', view: 'back', severity: 'major' }], noteTr: 'Arka yüzde delik var.',
      model: 'judge-model-x', promptVersion: 'judge-v3', limits: { reshoot: 50, good: 80 }, trigger: 'AUTO', failureCode: 'AI_TIMEOUT', skipReason: 'SUPERSEDED',
    });
    expect(body()).toBe(`Tips for this scanRe-shoot recommended${en('MORE_LIGHT')}Part: topThese are tips. Our team reviews your model and decides.`);
    // No number at all reaches the text, and none of the admin's words reaches the markup (attributes included).
    expect(body()).not.toMatch(/\d/);
    expect(host.innerHTML).not.toMatch(/HOLE|major|delik|judge-|AUTO|AI_TIMEOUT|SUPERSEDED|score|flaw|note/i);
  });

  it('holds no control: tips are read, nothing is decided here', async () => {
    await show({ status: 'DONE', band: 'GOOD', advice: [{ code: 'MORE_LIGHT', params: {} }] });
    expect(host.querySelectorAll('button, a, input, select, textarea')).toHaveLength(0);
  });

  it('a missing text drops its element, never prints a key (D7)', async () => {
    const lacking = await captureTestI18n({ missing: ['captureAdvice.band.GOOD', 'captureAdvice.MORE_LIGHT'] });
    await show({ status: 'DONE', band: 'GOOD', advice: [{ code: 'MORE_LIGHT', params: {} }] }, ago(1), lacking);
    // Neither the band nor the sentence has a text: nothing is drawn, and "no tips" is not claimed (one was sent).
    expect(host.innerHTML).toBe('');
    const noSentence = await captureTestI18n({ missing: ['captureAdvice.MORE_LIGHT'] });
    await show({ status: 'DONE', band: 'GOOD', advice: [{ code: 'MORE_LIGHT', params: {} }] }, ago(2), noSentence);
    expect(body()).toBe('Tips for this scanGoodThese are tips. Our team reviews your model and decides.');
    expect(host.innerHTML).not.toMatch(/captureAdvice\.|captureReview\./);
  });
});
