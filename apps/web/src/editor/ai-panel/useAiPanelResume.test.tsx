// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '../../auth/auth.store';
import { readChatResume, writeChatResume } from '../../assistant/chatResume';
import { useEditorStore } from '../editor.store';
import { useAiPanelStore } from './ai-panel.store';
import { useAiPanelResume } from './useAiPanelResume';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
function Page({ designId = 'design-a', ready = true }) {
  useAiPanelResume(designId, ready);
  return null;
}
beforeEach(() => {
  sessionStorage.clear();
  useAuthStore.setState({ principal: { id: 'u1' } as never });
  useEditorStore.setState({ designId: 'design-a', sheet: null, readOnly: false });
  useAiPanelStore.setState({ view: 'home' });
  host = document.createElement('div'); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });
it('restores the open chat after leaving and remounting the editor, and after a fresh store load', () => {
  act(() => root.render(<Page />));
  act(() => { useEditorStore.getState().openSheet('ai'); useAiPanelStore.getState().show('chat'); });
  expect(readChatResume('u1', 'design-a').panel).toEqual({ open: true, view: 'chat' });
  act(() => root.unmount()); root = createRoot(host);
  useEditorStore.setState({ sheet: null }); useAiPanelStore.setState({ view: 'home' });
  act(() => root.render(<Page />));
  expect(useEditorStore.getState().sheet).toBe('ai');
  expect(useAiPanelStore.getState().view).toBe('chat');
});
it('respects an explicit close and isolates user/design contexts', () => {
  writeChatResume('u1', 'design-a', { panel: { open: true, view: 'chat' } });
  act(() => root.render(<Page />));
  act(() => useEditorStore.getState().openSheet(null));
  expect(readChatResume('u1', 'design-a').panel?.open).toBe(false);
  act(() => { useEditorStore.setState({ designId: 'design-b' }); root.render(<Page designId="design-b" />); });
  expect(useEditorStore.getState().sheet).toBeNull();
  act(() => useAuthStore.setState({ principal: { id: 'u2' } as never }));
  expect(useEditorStore.getState().sheet).toBeNull();
  expect(useAiPanelStore.getState().view).toBe('home');
});
it('waits for the editor to load before restoring', () => {
  writeChatResume('u1', 'design-a', { panel: { open: true, view: 'home' } });
  act(() => root.render(<Page ready={false} />));
  expect(useEditorStore.getState().sheet).toBeNull();
  act(() => root.render(<Page />));
  expect(useEditorStore.getState().sheet).toBe('ai');
  expect(useAiPanelStore.getState().view).toBe('home');
});
it('ignores invalid or unavailable browser storage', () => {
  sessionStorage.setItem('renoda.ai.chat.v1:["u1","design-a"]', '{broken');
  expect(readChatResume('u1', 'design-a')).toEqual({ conversationId: null });
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  expect(() => {
    writeChatResume('u1', 'design-a', { conversationId: 'c1' });
    act(() => root.render(<Page />));
    act(() => useEditorStore.getState().openSheet('ai'));
  }).not.toThrow();
});
