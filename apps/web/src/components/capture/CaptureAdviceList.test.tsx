// @vitest-environment jsdom
import { CAPTURE_ADVICE_CODES, CAPTURE_ADVICE_TEXTS, type CaptureAdviceCode } from '@keyif/scene-schema';
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CaptureAdviceList } from './CaptureAdviceList';
import { captureTestI18n } from './captureTestI18n';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const show = (i18n: I18n, props: Parameters<typeof CaptureAdviceList>[0]) => act(() => root.render(<I18nextProvider i18n={i18n}><CaptureAdviceList {...props} /></I18nextProvider>));
const items = () => [...host.querySelectorAll('li')].map((li) => li.textContent);
/** The sentence of a code in the shared texts: what a vendor must read, whatever its wording is this week. */
const sentence = (lng: 'tr' | 'en', code: CaptureAdviceCode) => CAPTURE_ADVICE_TEXTS[lng][code] as string;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('CaptureAdviceList', () => {
  it('known codes in the order sent, as a list', async () => {
    await show(await captureTestI18n({ lng: 'tr' }), { advice: [{ code: 'RESHOOT_SLOWER', params: {} }, { code: 'MORE_LIGHT', params: {} }, { code: 'CHECK_SIZE', params: {} }] });
    expect(host.querySelector('ul')).not.toBeNull();
    expect(items()).toEqual([sentence('tr', 'RESHOOT_SLOWER'), sentence('tr', 'MORE_LIGHT'), sentence('tr', 'CHECK_SIZE')]);
    expect(items()[0]).toBe('Model bulanık çıkmış; telefonu daha yavaş hareket ettirerek yeniden çekin.');
  });

  it('the part is a label after the sentence, not inside it', async () => {
    await show(await captureTestI18n({ lng: 'tr' }), { advice: [{ code: 'ADD_CLOSEUP', params: { part: 'HANDLE' } }] });
    const spans = [...host.querySelectorAll('li > span')].map((span) => span.textContent);
    expect(spans).toEqual([sentence('tr', 'ADD_CLOSEUP'), 'Bölüm: kulp']);
    await show(await captureTestI18n({ lng: 'en' }), { advice: [{ code: 'ADD_CLOSEUP', params: { part: 'LEG' } }] });
    expect([...host.querySelectorAll('li > span')].map((span) => span.textContent)).toEqual([sentence('en', 'ADD_CLOSEUP'), 'Part: leg']);
  });

  it('unknown codes, entries without a code and an unknown part: the entry is left out, the part dropped', async () => {
    await show(await captureTestI18n(), {
      advice: [{ code: 'NEW_ON_SERVER', params: {} }, { params: { part: 'LEG' } }, null, 'ADD_CLOSEUP', { code: 'ADD_CLOSEUP', params: { part: 'WHEEL' } }],
    });
    expect(items()).toEqual([sentence('en', 'ADD_CLOSEUP')]);
  });

  it.each([null, undefined, 'RESHOOT_SLOWER', { code: 'RESHOOT_SLOWER' }, 7, []])('a value that is not a list of entries (%j) renders nothing', async (advice) => {
    await show(await captureTestI18n(), { advice });
    expect(host.innerHTML).toBe('');
  });

  it('emptyText is shown only when no entry is left', async () => {
    const i18n = await captureTestI18n();
    await show(i18n, { advice: [], emptyText: 'No tips for this scan.' });
    expect(host.textContent).toBe('No tips for this scan.');
    expect(host.querySelector('ul')).toBeNull();
    await show(i18n, { advice: [{ code: 'NEW_ON_SERVER' }], emptyText: 'No tips for this scan.' });
    expect(host.textContent).toBe('No tips for this scan.');
    await show(i18n, { advice: [{ code: 'MORE_LIGHT', params: {} }], emptyText: 'No tips for this scan.' });
    expect(host.textContent).toBe(sentence('en', 'MORE_LIGHT'));
  });

  it('rule 12: nothing but the code and the part of an entry is read', async () => {
    await show(await captureTestI18n(), {
      advice: [{ code: 'RESHOOT_SLOWER', params: { part: 'TOP', score: 34 }, score: 34, noteTr: 'gizli not', model: 'judge-model-x', flaws: [{ code: 'HOLE' }] }],
    });
    expect(items()).toEqual([`${sentence('en', 'RESHOOT_SLOWER')}Part: top`]);
    expect(host.textContent).not.toMatch(/34|gizli|judge-model|HOLE/);
  });

  it('action gets the code and its control stands beside that entry only', async () => {
    const seen: string[] = [];
    await show(await captureTestI18n(), {
      advice: [{ code: 'ADD_CLOSEUP', params: {} }, { code: 'MORE_LIGHT', params: {} }],
      action: (code) => {
        seen.push(code);
        return code === 'ADD_CLOSEUP' ? <button type="button">Add</button> : null;
      },
    });
    expect(seen).toEqual(['ADD_CLOSEUP', 'MORE_LIGHT']);
    const rows = [...host.querySelectorAll('li')];
    expect(rows[0]!.querySelector('button')?.textContent).toBe('Add');
    expect(rows[1]!.querySelector('button')).toBeNull();
  });
});

describe('CaptureAdviceList with missing texts (OC-09 D7; the instance falls back to tr as production does)', () => {
  const all = CAPTURE_ADVICE_CODES.map((code) => ({ code, params: { part: 'HANDLE' } }));

  it('an advice sentence no language holds: that entry is dropped, the others stay, and no key is printed', async () => {
    await show(await captureTestI18n({ missing: ['captureAdvice.RESHOOT_SLOWER'] }), { advice: all });
    expect(items()).toHaveLength(CAPTURE_ADVICE_CODES.length - 1);
    expect(host.textContent).not.toMatch(/captureAdvice\.|captureReview\.|RESHOOT_SLOWER/);
    expect(host.textContent).not.toContain(sentence('en', 'RESHOOT_SLOWER'));
  });

  it('a part label no language holds: the sentence stays without a label', async () => {
    await show(await captureTestI18n({ missing: ['captureAdvice.part.HANDLE'] }), { advice: [{ code: 'ADD_CLOSEUP', params: { part: 'HANDLE' } }] });
    expect(items()).toEqual([sentence('en', 'ADD_CLOSEUP')]);
  });

  it('the "Part:" label itself missing: the sentence stays, and neither the key nor a bare part is printed', async () => {
    await show(await captureTestI18n({ missing: ['captureReview.part'] }), { advice: [{ code: 'ADD_CLOSEUP', params: { part: 'HANDLE' } }] });
    expect(items()).toEqual([sentence('en', 'ADD_CLOSEUP')]);
    expect(host.textContent).not.toMatch(/captureReview\./);
  });

  it('a sentence only English lacks is shown in Turkish, never as a key', async () => {
    await show(await captureTestI18n({ lng: 'en', missingInEn: ['captureAdvice.MORE_LIGHT'] }), { advice: [{ code: 'MORE_LIGHT', params: {} }] });
    expect(items()).toEqual([sentence('tr', 'MORE_LIGHT')]);
  });

  it('every sentence missing: nothing, or the empty text', async () => {
    const i18n = await captureTestI18n({ missing: ['captureAdvice'] });
    await show(i18n, { advice: all });
    expect(host.innerHTML).toBe('');
    await show(i18n, { advice: all, emptyText: 'No tips for this scan.' });
    expect(host.textContent).toBe('No tips for this scan.');
  });
});
