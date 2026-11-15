// @vitest-environment jsdom
import { CAPTURE_REVIEW_BANDS } from '@keyif/scene-schema';
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CaptureBandChip } from './CaptureBandChip';
import { captureTestI18n } from './captureTestI18n';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const show = (i18n: I18n, band: unknown) => act(() => root.render(<I18nextProvider i18n={i18n}><CaptureBandChip band={band} /></I18nextProvider>));

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('CaptureBandChip', () => {
  it('shows the band in words, in both languages', async () => {
    const texts: Record<string, string[]> = { tr: [], en: [] };
    for (const lng of ['tr', 'en'] as const) {
      const i18n = await captureTestI18n({ lng });
      for (const band of CAPTURE_REVIEW_BANDS) {
        await show(i18n, band);
        texts[lng]!.push(host.textContent ?? '');
      }
    }
    expect(texts.tr).toEqual(['Yeniden çekim önerilir', 'Geliştirilebilir', 'İyi']);
    expect(texts.en).toEqual(['Re-shoot recommended', 'Needs work', 'Good']);
  });

  it('the three bands look the same: the step is told by its words, not by a colour', async () => {
    const i18n = await captureTestI18n();
    const classes = new Set<string>();
    for (const band of CAPTURE_REVIEW_BANDS) {
      await show(i18n, band);
      classes.add(host.querySelector('[data-capture-band]')!.className);
    }
    expect(classes.size).toBe(1);
  });

  it.each([undefined, null, '', 'EXCELLENT', 'good', 72, { band: 'GOOD' }, ['GOOD']])('renders nothing for %j: never a number, never a code', async (band) => {
    await show(await captureTestI18n(), band);
    expect(host.innerHTML).toBe('');
  });

  it('a band whose text no language holds is dropped, never printed as a key (D7)', async () => {
    const i18n = await captureTestI18n({ missing: ['captureAdvice.band.NEEDS_WORK'] });
    await show(i18n, 'NEEDS_WORK');
    expect(host.innerHTML).toBe('');
    await show(i18n, 'GOOD');
    expect(host.textContent).toBe('Good');
  });

  it('a band only English lacks is shown in Turkish, as production falls back', async () => {
    await show(await captureTestI18n({ lng: 'en', missingInEn: ['captureAdvice.band.GOOD'] }), 'GOOD');
    expect(host.textContent).toBe('İyi');
  });
});
