// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import type { PlacementIssue } from '@keyif/scene-engine';
import { testI18n } from '../test-i18n';
import { PlacementNotice } from './PlacementNotice';
import { useEditorStore } from './editor.store';
import { issueText } from './issues';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
async function mount(lng: 'tr' | 'en') {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const i18n = await testI18n(lng);
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <PlacementNotice />
        </MemoryRouter>
      </I18nextProvider>,
    ),
  );
  return i18n;
}
beforeEach(() => useEditorStore.setState({ placementNotice: null, placementNoticeParams: null }));
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useEditorStore.setState({ placementNotice: null, placementNoticeParams: null });
});

it('S2b: the clearance notice renders the numbers (TR and EN)', async () => {
  await mount('tr');
  await act(async () =>
    useEditorStore.setState({
      placementNotice: 'editor.recess.ceiling.clearance',
      placementNoticeParams: { key: 'editor.recess.ceiling.clearance', values: { need: 9.5, have: 8 } },
    }),
  );
  expect(host.textContent).toContain('9.5 cm gerekiyor, burada 8 cm; asma tavan altına koy ya da daha küçük boy seç.');
  await act(async () => root.unmount());
  host.remove();
  await mount('en');
  await act(async () =>
    useEditorStore.setState({
      placementNotice: 'editor.recess.ceiling.clearance',
      placementNoticeParams: { key: 'editor.recess.ceiling.clearance', values: { need: 12, have: 10 } },
    }),
  );
  expect(host.textContent).toContain('needs 12 cm of space above the ceiling; there is 10 cm here');
});

it('S2b: the fallback and drop-only notices', async () => {
  await mount('tr');
  await act(async () =>
    useEditorStore.setState({
      placementNotice: 'editor.recess.fallbackSize',
      placementNoticeParams: { key: 'editor.recess.fallbackSize', values: { size: 75 } },
    }),
  );
  expect(host.textContent).toContain('Seçtiğiniz boyut buraya sığmadı; Ø75 yerleştirildi.');
  await act(async () =>
    useEditorStore.setState({ placementNotice: 'editor.recess.ceiling.dropOnly', placementNoticeParams: null }),
  );
  expect(host.textContent).toContain('Bu spot yalnızca asma tavan altına yerleştirilebilir.');
});

it('S2b: values that belong to another notice are not applied', async () => {
  await mount('tr');
  await act(async () =>
    useEditorStore.setState({
      placementNotice: 'editor.recess.fallbackSize',
      placementNoticeParams: { key: 'editor.recess.ceiling.clearance', values: { need: 1, have: 2 } },
    }),
  );
  expect(host.textContent).not.toContain('1 cm gerekiyor');
});

it('S2b: the issues panel reads the engine details (depthCm / availableCm) into the same copy', async () => {
  const i18n = await testI18n('tr');
  const issue: PlacementIssue = {
    code: 'ANCHOR_SURFACE',
    severity: 'BLOCK',
    itemIds: ['g'],
    message: 'This recessed ceiling item cannot be placed here.',
    details: { reason: 'recess-clearance', host: 'ceiling', depthCm: 9.5, availableCm: 8 },
  };
  expect(issueText(i18n.t as unknown as TFunction, issue)).toBe(
    '9.5 cm gerekiyor, burada 8 cm; asma tavan altına koy ya da daha küçük boy seç.',
  );
});
