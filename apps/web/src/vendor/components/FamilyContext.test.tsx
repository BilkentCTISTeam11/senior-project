// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, expect, it } from 'vitest';
import { testI18n } from '../../test-i18n';
import { familyLineText, VendorFamilyCard } from './FamilyContext';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = host = undefined;
});

async function mount(lng: 'tr' | 'en', family = { id: 'f', label: 'Gri', memberCount: 4 }) {
  const i18n = await testI18n(lng);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <I18nextProvider i18n={i18n}>
        <VendorFamilyCard family={family} bundleNoteId="note" />
      </I18nextProvider>,
    );
  });
  return host;
}

it('shows "Aile: <etiket> (n seçenek)" read-only, who manages it, and why it cannot be a bundle', async () => {
  const el = await mount('tr');
  expect(el.querySelector('[data-testid="vendor-family-line"]')?.textContent).toBe('Aile: Gri (4 seçenek)');
  expect(el.textContent).toContain('Renoda ekibi yönetir');
  expect(el.querySelector('#note')?.textContent).toBe('Bir ürün ailesinin üyesi paket ürün olamaz.');
  expect(el.querySelectorAll('button, input, select, a')).toHaveLength(0);
  const region = el.querySelector('[role="region"]')!;
  expect(document.getElementById(region.getAttribute('aria-labelledby')!)?.textContent).toBe('Ürün ailesi');
});

it('speaks English with singular and plural counts', async () => {
  const el = await mount('en');
  expect(el.querySelector('[data-testid="vendor-family-line"]')?.textContent).toBe('Family: Gri (4 options)');
  const i18n = await testI18n('en');
  expect(familyLineText(i18n.t.bind(i18n), { id: 'f', label: 'Gri', memberCount: 1 })).toBe('Family: Gri (1 option)');
  const tr = await testI18n('tr');
  expect(familyLineText(tr.t.bind(tr), { id: 'f', label: 'Bej', memberCount: 1 })).toBe('Aile: Bej (1 seçenek)');
});
