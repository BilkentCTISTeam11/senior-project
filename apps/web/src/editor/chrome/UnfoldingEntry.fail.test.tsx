// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useDialogFocus } from '../../rooms/planSheetForm';
import { testI18n } from '../../test-i18n';
import { UnfoldingHost } from './UnfoldingEntry';

/** PRO-V2-13: the chunk of the dialog cannot be loaded (offline, a stale deploy), comes with the second try, and takes the focus when it is there. */
const chunk = vi.hoisted(() => ({ tries: 0, arrive: null as (() => void) | null }));
vi.mock('./UnfoldingDialog', async () => {
  chunk.tries += 1;
  if (chunk.tries === 1) throw new Error('Failed to fetch dynamically imported module');
  await new Promise<void>((done) => { chunk.arrive = done; });
  return { UnfoldingDialog: Late };
});
function Late({ onClose }: { onClose: () => void }) {
  const { dialogRef, headingRef } = useDialogFocus(onClose);
  return <div role="dialog" ref={dialogRef}><h2 id="late" ref={headingRef} tabIndex={-1}>late</h2></div>;
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root, container: HTMLDivElement;
beforeEach(() => { vi.stubEnv('VITE_WALL_UNFOLDING', '1'); container = document.createElement('div'); document.body.append(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllEnvs(); });

const settle = (check: () => void) => vi.waitFor(async () => { await act(async () => {}); check(); }, { timeout: 5000 });
const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name);

it('a message and a second try; the dialog that arrives late gets the focus and gives it back', async () => {
  const opener = document.createElement('button');
  container.before(opener);
  opener.focus();
  const i18n = await testI18n('tr'), onClose = vi.fn(), show = (ui: React.ReactNode) => act(async () => root.render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>));
  await show(<UnfoldingHost onClose={onClose} />);
  await settle(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('Bu ekran açılamadı.'));
  expect(document.activeElement?.id).toBe('unfolding-waiting');
  await act(async () => button('Tekrar dene')!.click());
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(document.querySelector('[role="status"]')?.textContent).toBe('Yükleniyor…');
  expect(document.activeElement?.id).toBe('unfolding-waiting');
  await settle(() => expect(chunk.arrive).not.toBeNull());
  chunk.arrive!();
  await settle(() => expect(document.activeElement?.id).toBe('late'));
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(onClose).toHaveBeenCalledTimes(1);
  await show(null);
  expect(document.activeElement).toBe(opener);
  opener.remove();
});
