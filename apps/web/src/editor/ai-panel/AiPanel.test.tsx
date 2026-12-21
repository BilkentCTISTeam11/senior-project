// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AiPanel } from './AiPanel';
import { useAiPanelStore } from './ai-panel.store';
import { useEditorStore } from '../editor.store';
import { useAiStore } from '../ai/ai.store';
import { useAuthStore } from '../../auth/auth.store';
import type { AssistantPanel } from '../../assistant/Assistant';

const mocks = vi.hoisted(() => ({ left: undefined as number | undefined, wide: true, send: vi.fn(), mounts: 0, unmounts: 0 }));
vi.mock('../../auth/auth.api', () => ({ useMe: () => ({ data: mocks.left === undefined ? undefined : { entitlements: { credits: { total: mocks.left } } } }) }));
vi.mock('../../lib/useMediaQuery', () => ({ useMediaQuery: () => mocks.wide }));
vi.mock('react-i18next', async (original) => ({ ...(await original<typeof ReactI18next>()), useTranslation: () => ({ t: (key: string, options?: { n?: number }) => options?.n !== undefined ? `${key} ${options.n}` : key }) }));
vi.mock('../../assistant/Assistant', async () => {
  const { useEffect } = await import('react');
  return { Assistant: ({ panel }: { panel: AssistantPanel }) => {
    useEffect(() => { mocks.mounts++; return () => { mocks.unmounts++; }; }, []);
    return <div data-testid="shared-assistant">{panel.view === 'home' && panel.home({ sendPrompt: mocks.send, focusComposer: vi.fn(), disabled: false })}<textarea aria-label="shared-composer" />{panel.actions}</div>;
  } };
});
vi.mock('../sheets/AiSheet', () => ({ AiSheetContent: () => <div data-testid="shared-ai-views">Shared AI views</div> }));
vi.mock('../sheets/Sheet', () => ({ Sheet: ({ children, title, onClose }: { children: ReactNode; title: string; onClose: () => void }) => <section role="dialog" aria-label={title} data-testid="existing-phone-sheet"><button aria-label="phone-close" onClick={onClose}>Close</button>{children}</section> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const designId = '019a1122-1234-7123-8123-123456789abc';
let host: HTMLDivElement;
let root: Root;
const find = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === text)!;
const click = (button: Element) => act(() => (button as HTMLElement).click());
function render(onClose = vi.fn()) { act(() => root.render(<AiPanel onClose={onClose} />)); return onClose; }
beforeEach(() => {
  mocks.wide = true; mocks.left = undefined; mocks.mounts = 0; mocks.unmounts = 0; mocks.send.mockClear();
  useAiPanelStore.setState({ view: 'home', intent: null, blockedPlacement: null });
  useAuthStore.setState({ principal: { id: 'user' } as never });
  useEditorStore.setState({ designId, scene: { items: [{ id: 'item' }] } as never, sheet: 'ai', sheetSnap: 'full' });
  useAiStore.setState({ phase: 'idle', resume: null, proposal: null, pendingNote: 'none', pendingSince: 0, discard: vi.fn(), discardResume: vi.fn(), fetchResume: vi.fn() });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });
it('shows the C hero, shared composer, bento actions and real prompt chips without invented credit prices', () => {
  render(); expect(document.body.textContent).toContain('editor.aiPanel.title'); expect(document.body.textContent).not.toContain('editor.aiPanel.homeTitle'); expect(document.body.textContent).not.toContain('editor.aiPanel.subtitle');
  expect(document.querySelector('textarea')).not.toBeNull(); expect(document.body.textContent).not.toContain('12 kredi');
  click(find('editor.aiPanel.suggestions.chair')); expect(mocks.send).toHaveBeenCalledWith('editor.aiPanel.suggestions.chair');
  click(find('editor.aiPanel.design')); expect(useAiPanelStore.getState().view).toBe('proposal');
  expect(document.querySelector('[data-testid="shared-ai-views"]')).not.toBeNull();
  click(document.querySelector('[aria-label="editor.aiPanel.back"]')!); click(find('editor.aiPanel.chat'));
  expect(useAiPanelStore.getState().view).toBe('chat'); expect(mocks.mounts).toBe(1); expect(mocks.unmounts).toBe(0);
});
it('shows the existing allowance on the design action only once it is known', () => {
  render(); expect(document.querySelector('[data-testid="ai-panel-allowance"]')).toBeNull();
  act(() => root.unmount()); root = createRoot(host); mocks.left = 7; render();
  expect(document.querySelector('[data-testid="ai-panel-allowance"]')?.textContent).toBe('editor.ai.allowance 7');
});
it('uses the shared rearrange intent and disables it with a hint for empty rooms', () => {
  render(); click(find('editor.aiPanel.rearrange'));
  expect(useAiPanelStore.getState().intent?.value).toEqual({ kind: 'rearrange', designId, userId: 'user', arrangeVariant: 'different' });
  act(() => { useAiPanelStore.getState().show('home'); useEditorStore.setState({ scene: { items: [] } as never }); });
  expect(find('editor.aiPanel.rearrange').disabled).toBe(true); expect(document.body.textContent).toContain('editor.aiPanel.emptyRoom');
});
it('pins pending progress across views and opens the existing proposal components', () => {
  useAiStore.setState({ phase: 'pending', pendingSince: Date.now() }); render();
  expect(document.body.textContent).toContain('editor.ai.progress.read'); click(find('editor.aiPanel.review'));
  expect(useAiPanelStore.getState().view).toBe('proposal');
  expect(document.querySelector('[data-testid="ai-panel-proposal-strip"]')).not.toBeNull();
  expect(document.querySelector('[data-testid="shared-ai-views"]')).not.toBeNull();
});
it('shows actual ready count and price and discards without submitting a new request', () => {
  useAiStore.setState({ phase: 'review', proposal: { aiItemIds: ['a', 'b'], addedTotalTry: 39450, band: null } as never }); render();
  expect(document.body.textContent).toContain('editor.aiPanel.ready 2'); expect(document.body.textContent).toContain('39.450');
  click(find('editor.aiPanel.discard')); expect(useAiStore.getState().discardResume).toHaveBeenCalledOnce(); expect(useAiStore.getState().discard).toHaveBeenCalledOnce();
  expect(useAiPanelStore.getState().intent).toBeNull(); expect(useAiPanelStore.getState().view).toBe('home');
});
it('shows no proposal strip while a confirmed card places its result in the background, and shows it again for a decision', () => {
  useAiStore.setState({ phase: 'pending', pendingSince: Date.now() }); useAiPanelStore.setState({ inlinePlacement: true }); render();
  expect(document.querySelector('[data-testid="ai-panel-proposal-strip"]')).toBeNull();
  act(() => useAiPanelStore.getState().setInlinePlacement(false));
  expect(document.querySelector('[data-testid="ai-panel-proposal-strip"]')).not.toBeNull();
});
it('uses an explicit discard-and-start label before requeuing a blocked scoped intent', () => {
  const blocked = { kind: 'rearrange' as const, designId, userId: 'user' };
  useAiPanelStore.setState({ blockedPlacement: blocked }); useAiStore.setState({ phase: 'review' }); render();
  click(find('assistant.design.discardAndStart')); expect(useAiPanelStore.getState().intent?.value).toEqual(blocked);
  expect(useAiPanelStore.getState().blockedPlacement).toBeNull();
});
it('fetches unresolved resume data for review and never makes up a missing amount', () => {
  useAiStore.setState({ resume: { userId: 'user', designId } as never }); render();
  expect(document.body.textContent).toContain('editor.aiPanel.unfinished'); click(find('editor.aiPanel.review'));
  expect(useAiStore.getState().fetchResume).toHaveBeenCalledOnce();
  expect(document.querySelector('[data-testid="ai-panel-proposal-strip"]')?.textContent).not.toContain('₺');
});
it('traps desktop focus, closes on Escape and restores the opener', () => {
  const opener = document.createElement('button'); document.body.append(opener); opener.focus(); const onClose = render();
  const close = document.querySelector<HTMLButtonElement>('[aria-label="common.close"]')!; expect(document.activeElement).toBe(close);
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="ai-panel"] button')]; const last = buttons.at(-1)!; last.focus();
  act(() => last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))); expect(document.activeElement).toBe(close);
  act(() => close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))); expect(onClose).toHaveBeenCalledOnce();
  act(() => root.unmount()); expect(document.activeElement).toBe(opener); opener.remove(); root = createRoot(host);
});
it('uses the existing phone bottom sheet and exposes the composer in expanded state', () => {
  mocks.wide = false; useEditorStore.setState({ sheetSnap: 'small' }); const onClose = render();
  expect(document.querySelector('[data-testid="existing-phone-sheet"]')).not.toBeNull(); expect(useEditorStore.getState().sheetSnap).toBe('half');
  act(() => document.querySelector('textarea')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))); expect(onClose).toHaveBeenCalledOnce();
});
it('S1-UX phase A: the phone sheet opens at half in home and proposal views, the chat thread opens full, and the sheet fills its height', () => {
  mocks.wide = false; useEditorStore.setState({ sheetSnap: 'small' }); render();
  expect(useEditorStore.getState().sheetSnap).toBe('half');
  click(find('editor.aiPanel.design')); expect(useEditorStore.getState().sheetSnap).toBe('half');
  act(() => useAiPanelStore.getState().show('chat')); expect(useEditorStore.getState().sheetSnap).toBe('full');
  expect(document.querySelector('[data-testid="ai-panel"]')!.className).toContain('h-full');
});
