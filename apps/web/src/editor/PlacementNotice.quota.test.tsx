// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { testI18n } from '../test-i18n';
import { PlacementNotice } from './PlacementNotice';
import { useEditorStore } from './editor.store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
beforeEach(async () => {
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const i18n = await testI18n('tr');
  useEditorStore.setState({ placementNotice: 'editor.placementLimit', placementNoticeSeq: 1 });
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <PlacementNotice />
        </MemoryRouter>
      </I18nextProvider>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  useEditorStore.setState({ placementNotice: null });
});

const link = () => host.querySelector<HTMLAnchorElement>('a[href="/plans"]');

it('the plan-limit notice links to the plans page (task 58-A)', () => {
  expect(host.querySelector('[role="status"]')!.textContent).toContain('Plan sınırına ulaştın.');
  expect(link()).not.toBeNull();
  expect(link()!.textContent).toBe('Planları gör');
});

it('stays while its link has keyboard focus and dismisses after focus leaves (WCAG 2.2.1)', async () => {
  await act(async () => link()!.focus());
  await act(async () => vi.advanceTimersByTime(30000));
  expect(useEditorStore.getState().placementNotice).toBe('editor.placementLimit');
  await act(async () => link()!.blur());
  await act(async () => vi.advanceTimersByTime(3900));
  expect(useEditorStore.getState().placementNotice).toBe('editor.placementLimit');
  await act(async () => vi.advanceTimersByTime(200));
  expect(useEditorStore.getState().placementNotice).toBeNull();
});

it('stays while hovered', async () => {
  const notice = host.querySelector('[role="status"]')!;
  await act(async () => notice.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
  await act(async () => vi.advanceTimersByTime(30000));
  expect(useEditorStore.getState().placementNotice).toBe('editor.placementLimit');
  await act(async () =>
    notice.dispatchEvent(
      new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }),
    ),
  );
  await act(async () => vi.advanceTimersByTime(4100));
  expect(useEditorStore.getState().placementNotice).toBeNull();
});
