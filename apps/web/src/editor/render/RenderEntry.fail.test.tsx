// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import { RenderHost } from './RenderEntry';
import { useRenderUi } from './renderUi.store';

/** LV-8i-1d B1: the view's chunk cannot be loaded (a stale deploy, offline): Render closes itself with a one-line notice, the editor keeps its keys. */
const toast = vi.hoisted(() => vi.fn());
vi.mock('../../components/ui/Toast', () => ({ showToast: toast }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('./RenderView', () => {
  throw new Error('Failed to fetch dynamically imported module');
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
afterEach(async () => {
  vi.unstubAllEnvs();
  await act(async () => root.unmount());
  container.remove();
});

describe('render host when the view chunk fails to load', () => {
  it('closes Render, shows the notice once, and draws nothing that holds the keyboard', async () => {
    vi.stubEnv('VITE_RENDER', 'true');
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root.render(<RenderHost />));
    await act(async () => useRenderUi.getState().openRender());
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
    expect(useRenderUi.getState().open).toBe(false);
    expect(toast).toHaveBeenCalledWith('render.openFailed');
    expect(container.querySelector('[role=dialog]')).toBeNull();
  });
});
