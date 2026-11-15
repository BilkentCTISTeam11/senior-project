// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import { useEditorStore } from '../editor.store';
import { JoineryHintText } from './JoineryHintText';

vi.mock('react-i18next', async (original) => ({ ...(await original<typeof ReactI18next>()), useTranslation: () => ({ t: (k: string) => k }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('JoineryHintText', () => {
  it('shows the blocked text only for a joinery hold; nothing for no hint or another kind', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    act(() => root.render(<JoineryHintText />));
    expect(host.textContent).toBe('');
    act(() => useEditorStore.setState({ placementHint: { kind: 'blocked', seq: 1 } }));
    expect(host.textContent).toBe('');
    act(() => useEditorStore.setState({ placementHint: { kind: 'joinery', seq: 2 } }));
    expect(host.querySelector('[data-testid="joinery-hint"]')!.textContent).toBe('editor.placement.blockedJoinery');
    act(() => useEditorStore.setState({ placementHint: null }));
    expect(host.textContent).toBe('');
    act(() => root.unmount());
  });
});
