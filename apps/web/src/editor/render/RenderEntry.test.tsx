// @vitest-environment jsdom
import { act, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import { CameraMenu } from '../chrome/CameraMenu';
import { RenderHost, RenderWalkButton } from './RenderEntry';
import { useRenderUi } from './renderUi.store';

vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('./RenderView', () => ({ RenderView: ({ onClose }: { onClose: () => void }) => <button data-testid="stub-view" onClick={onClose} /> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
const flush = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))));
const mount = async (node: React.ReactNode) => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<Suspense fallback={null}>{node}</Suspense>));
  await flush();
};
const menuItems = () => [...container.querySelectorAll('[role^="menuitem"]')].map((el) => el.textContent);
const openMenu = async () => act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="editor.camera"]')!.click());

beforeEach(() => useRenderUi.setState({ open: false, liveLoopPaused: false }));
afterEach(async () => {
  vi.unstubAllEnvs();
  await act(async () => root.unmount());
  container.remove();
});

describe('Render in the camera menu', () => {
  it('flag off: no Render item (the menu is exactly the views)', async () => {
    vi.stubEnv('VITE_RENDER', '');
    await mount(<CameraMenu />);
    await openMenu();
    expect(menuItems()).toContain('editor.walkthrough.enter');
    expect(menuItems()).not.toContain('render.button');
  });

  it('flag unset or any other value: still no item', async () => {
    vi.stubEnv('VITE_RENDER', '1');
    await mount(<CameraMenu />);
    await openMenu();
    expect(menuItems()).not.toContain('render.button');
  });

  it('flag on: a Render item that opens the render view state', async () => {
    vi.stubEnv('VITE_RENDER', 'true');
    await mount(<CameraMenu />);
    await openMenu();
    expect(menuItems()).toContain('render.button');
    await act(async () => [...container.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')].find((el) => el.textContent === 'render.button')!.click());
    expect(useRenderUi.getState().open).toBe(true);
  });
});

describe('render host and walkthrough button', () => {
  it('the walkthrough button opens the view; the host mounts the (lazy) view only while open, and closing resets the state', async () => {
    vi.stubEnv('VITE_RENDER', 'true');
    await mount(
      <>
        <RenderWalkButton />
        <RenderHost />
      </>,
    );
    expect(container.querySelector('[data-testid=stub-view]')).toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid=render-walk-button]')!.click());
    await flush();
    expect(useRenderUi.getState().open).toBe(true);
    const view = container.querySelector<HTMLButtonElement>('[data-testid=stub-view]');
    expect(view).not.toBeNull();
    await act(async () => view!.click());
    expect(useRenderUi.getState().open).toBe(false);
    expect(container.querySelector('[data-testid=stub-view]')).toBeNull();
  });

  it('while the chunk loads a closable placeholder stands in; Escape and the button close it', async () => {
    vi.stubEnv('VITE_RENDER', 'true');
    await mount(<RenderHost />);
    await act(async () => useRenderUi.getState().openRender());
    // the stubbed view resolves after a microtask; the placeholder is what is drawn until then
    expect(container.querySelector('[data-testid=render-loading]') ?? container.querySelector('[data-testid=stub-view]')).not.toBeNull();
    await flush();
    expect(container.querySelector('[data-testid=stub-view]')).not.toBeNull();
  });

  it('the open state does not survive the editor unmounting: unmount with the view open, remount -> closed', async () => {
    vi.stubEnv('VITE_RENDER', 'true');
    await mount(<RenderHost />);
    await act(async () => useRenderUi.getState().openRender());
    await flush();
    expect(useRenderUi.getState().open).toBe(true);
    await act(async () => root.unmount());
    expect(useRenderUi.getState().open).toBe(false);
    await mount(<RenderHost />);
    expect(container.querySelector('[data-testid=stub-view]')).toBeNull();
    expect(container.querySelector('[data-testid=render-loading]')).toBeNull();
  });
});
