// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createInstance } from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import tr from '../i18n/locales/tr.json';
import en from '../i18n/locales/en.json';
import { MountSwitch } from './three/MountSwitch';
import { SurfacePlacementUI } from './SurfacePlacementUI';
import { SelectedItemToolbar } from './three/PlacedItemMesh';
import { noticeDuration, PlacementNotice } from './PlacementNotice';
import { counter, guestItem, hostItem, loadScene, sceneOf, sink, state, tap } from './recessTestKit';
import { useEditorStore } from './editor.store';
import type { EditorProduct } from './editor.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function i18nFor(lng: 'tr' | 'en') {
  const i18n = createInstance();
  await i18n.use(initReactI18next).init({
    lng,
    resources: { tr: { translation: tr }, en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  return i18n;
}

// The basin may also stand on the floor (e.g. a free-standing model), so the mount switch offers SURFACE.
const floorBasin = (): EditorProduct => sink('sink', { allowedAnchors: ['FLOOR', 'SURFACE'], anchorType: 'FLOOR' });
const basinOnFloor = () =>
  guestItem('s', 'sink', 'host', { x: 1, y: 0, z: 1 }, { anchor: 'FLOOR', parentItemId: undefined });

describe('MountSwitch with a recessed product', () => {
  const render = async (lng: 'tr' | 'en') => {
    const i18n = await i18nFor(lng);
    const item = state().scene!.items.find((i) => i.id === 's')!;
    act(() =>
      root.render(
        <I18nextProvider i18n={i18n}>
          <MountSwitch item={item} product={state().products.sink!} />
        </I18nextProvider>,
      ),
    );
  };
  const surfaceButton = () =>
    [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => b.getAttribute('aria-label') === 'Yüzeye koy')!;

  it('disables SURFACE with a reason when no root has a placeable spot, and enters no pick', async () => {
    loadScene(sceneOf([hostItem('host', 'narrow'), basinOnFloor()]), [counter('narrow', { width: 0.5 }), floorBasin()]);
    await render('tr');
    const button = surfaceButton();
    expect(button.getAttribute('aria-disabled')).toBe('true');
    const described = document.getElementById(button.getAttribute('aria-describedby')!);
    expect(described?.textContent).toBe(tr.editor.recess.noSpot);
    act(() => button.click());
    expect(state().surfacePick).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toBe(tr.editor.recess.noSpot);
  });

  it('enables SURFACE and enters the deferred pick when a root fits', async () => {
    loadScene(sceneOf([hostItem(), basinOnFloor()]), [counter(), floorBasin()]);
    await render('tr');
    const button = surfaceButton();
    expect(button.getAttribute('aria-disabled')).toBeNull();
    act(() => button.click());
    expect(state().surfacePick?.spots).toHaveLength(1);
    expect(state().past).toHaveLength(0);
  });
});

describe('picker banner copy', () => {
  it.each(['tr', 'en'] as const)('says why a recessed pose is refused, in %s, with role=status and >=44px controls', async (lng) => {
    const i18n = await i18nFor(lng);
    loadScene(sceneOf([hostItem()]), [counter(), sink()]);
    state().addItem(state().products.sink!);
    state().previewSurface({ x: 3.98, y: 5, z: 3 }, { x: 0, y: -1, z: 0 });
    act(() =>
      root.render(
        <I18nextProvider i18n={i18n}>
          <SurfacePlacementUI />
        </I18nextProvider>,
      ),
    );
    const banner = host.querySelector('[data-testid="surface-picker"]')!;
    expect(banner.getAttribute('role')).toBe('status');
    expect(banner.textContent).toContain((lng === 'tr' ? tr : en).editor.recess.reasons.margin);
    expect(banner.textContent).not.toContain('editor.recess');
    const place = [...banner.querySelectorAll('button')].find((b) => b.textContent === (lng === 'tr' ? 'Yerleştir' : 'Place'))!;
    expect(place.disabled).toBe(true);
    for (const button of banner.querySelectorAll('button')) expect(button.className).toContain('min-h-11');
  });

  it('a refused replacement or rotation puts the recess copy in the notice, not a raw reason', () => {
    loadScene(sceneOf([hostItem(), guestItem('s', 'sink', 'host', { x: 3, y: 0.7, z: 3 })]), [counter(), sink()]);
    state().setRotation('s', Math.PI / 2);
    expect(state().placementNotice).toBe('editor.recess.reasons.margin');
    expect(en.editor.recess.reasons.margin).toMatch(/3 cm/);
  });
});

describe('toolbar repick button (R5)', () => {
  const renderToolbar = async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    const i18n = await i18nFor('tr');
    act(() =>
      root.render(
        <I18nextProvider i18n={i18n}>
          <SelectedItemToolbar />
        </I18nextProvider>,
      ),
    );
  };
  const repick = () => host.querySelector<HTMLButtonElement>(`button[aria-label="${tr.editor.surface.repick}"]`);

  it('stays in the toolbar as aria-disabled with a described reason and explains itself on press', async () => {
    // The only worktop is too small for a second look: the sink itself is saved outside any valid pose.
    loadScene(sceneOf([hostItem('host', 'narrow'), guestItem('s', 'sink', 'host', { x: 3, y: 0.7, z: 3 })]), [counter('narrow', { width: 0.5 }), sink()]);
    state().select('s');
    await renderToolbar();
    const button = repick()!;
    expect(button).not.toBeNull();
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toBe(tr.editor.recess.noSpot);
    act(() => button.click());
    expect(state().surfacePick).toBeNull();
    expect(state().placementNotice).toBe('editor.recess.noSpot');
  });

  it('is a normal enabled button when a spot exists, and for an ordinary guest', async () => {
    loadScene(sceneOf([hostItem(), guestItem('s', 'sink', 'host', { x: 3, y: 0.7, z: 3 })]), [counter(), sink()]);
    state().select('s');
    await renderToolbar();
    expect(repick()!.getAttribute('aria-disabled')).toBeNull();
    expect(repick()!.getAttribute('aria-describedby')).toBeNull();
    act(() => repick()!.click());
    expect(state().surfacePick).not.toBeNull();
    loadScene(sceneOf([hostItem(), guestItem('t', 'tap', 'host', { x: 3, y: 0.9, z: 3 })]), [counter(), tap()]);
    state().select('t');
    await renderToolbar();
    expect(repick()!.getAttribute('aria-disabled')).toBeNull();
  });
});

describe('item toolbar deselect (owner, test 58.2)', () => {
  it('has the same "Seçimi bırak" X as the shell toolbar: it clears the selection and announces it', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    loadScene(sceneOf([hostItem(), guestItem('s', 'sink', 'host', { x: 3, y: 0.7, z: 3 })]), [counter(), sink()]);
    state().select('s');
    const i18n = await i18nFor('tr');
    act(() =>
      root.render(
        <I18nextProvider i18n={i18n}>
          <SelectedItemToolbar />
        </I18nextProvider>,
      ),
    );
    const x = host.querySelector<HTMLButtonElement>(`button[aria-label="${tr.editor.shell.deselect}"]`);
    expect(x).not.toBeNull();
    act(() => x!.click());
    expect(state().selectedId).toBeNull();
    expect(state().shellNotice).toMatchObject({ key: 'editor.shell.deselected' });
    expect(host.querySelector('[role="toolbar"]')).toBeNull();
  });
});

describe('placement notice duration (R4)', () => {
  it('keeps the 6 s timer (task 59) for ordinary notices and scales recess copy with its length, capped at 20 s', () => {
    expect(noticeDuration('editor.surface.noHost', 'x'.repeat(200))).toBe(6000);
    expect(noticeDuration('editor.recess.reasons.margin', 'short')).toBe(6000);
    expect(noticeDuration('editor.recess.noSpot', 'x'.repeat(150))).toBe(9000);
    expect(noticeDuration('editor.recess.noSpot', 'x'.repeat(5000))).toBe(20000);
    for (const text of [tr.editor.recess.noSpot, tr.editor.recess.noHost, tr.editor.recess.reasons.limit])
      expect(noticeDuration('editor.recess.x', text)).toBeGreaterThanOrEqual(6000);
  });

  it('a long recess notice is still on screen after 4 s and gone after its scaled time', async () => {
    vi.useFakeTimers();
    try {
      const i18n = await i18nFor('tr');
      act(() => {
        useEditorStore.setState({ placementNotice: 'editor.recess.noSpot' });
        root.render(
          <I18nextProvider i18n={i18n}>
            <PlacementNotice />
          </I18nextProvider>,
        );
      });
      const wait = noticeDuration('editor.recess.noSpot', tr.editor.recess.noSpot);
      act(() => void vi.advanceTimersByTime(4100));
      expect(state().placementNotice).toBe('editor.recess.noSpot');
      act(() => void vi.advanceTimersByTime(wait));
      expect(state().placementNotice).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('render limitation note (CV2-09b2)', () => {
  const sinkAt = (id: string, x: number) => guestItem(id, 'sink', 'host', { x, y: 0.7, z: 3 });
  const show = async (lng: 'tr' | 'en') => {
    const i18n = await i18nFor(lng);
    act(() =>
      root.render(
        <I18nextProvider i18n={i18n}>
          <SurfacePlacementUI />
        </I18nextProvider>,
      ),
    );
    return host.querySelector('[data-testid="recess-overflow"]');
  };

  it.each(['tr', 'en'] as const)('names the four-opening limit in %s when a saved host exceeds it, and not otherwise', async (lng) => {
    const wide = [counter('counter', { width: 2.6 }), sink('sink', { width: 0.34, depth: 0.3 })];
    loadScene(sceneOf([hostItem(), ...[0, 1, 2, 3, 4].map((i) => sinkAt(`s${i}`, 2.2 + i * 0.4))]), wide);
    const note = await show(lng);
    expect(note?.textContent).toBe((lng === 'tr' ? tr : en).editor.recess.overflowLimit);
    if (lng === 'tr') expect(note?.textContent).toContain('Bu yüzeyde en fazla 4 açıklık gösterilebilir');
    loadScene(sceneOf([hostItem(), sinkAt('s0', 2.6)]), wide);
    expect(await show(lng)).toBeNull();
  });
});

describe('render-refused note (CV2-09b2 F6)', () => {
  it('stays visible while a host is shown as its placeholder and goes with it', async () => {
    const { setRecessRenderRefused } = await import('./three/recessRenderIssues');
    const i18n = await i18nFor('tr');
    loadScene(sceneOf([hostItem()]), [counter(), sink()]);
    const show = () =>
      act(() =>
        root.render(
          <I18nextProvider i18n={i18n}>
            <SurfacePlacementUI />
          </I18nextProvider>,
        ),
      );
    show();
    expect(host.querySelector('[data-testid="recess-render-refused"]')).toBeNull();
    act(() => setRecessRenderRefused('host', true));
    expect(host.querySelector('[data-testid="recess-render-refused"]')?.textContent).toBe(tr.editor.recess.renderUnsupported);
    act(() => setRecessRenderRefused('host', false));
    expect(host.querySelector('[data-testid="recess-render-refused"]')).toBeNull();
  });
});
