// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import type { i18n } from 'i18next';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { testI18n } from '../../test-i18n';
import { useEditorStore } from '../editor.store';
import { counter, hostItem, loadScene, sceneOf } from '../recessTestKit';
import { registerSavedCameraSource } from '../savedCameraSource';
import { CameraMenu } from './CameraMenu';

/** S1-01 §6: the saved cameras section of the "Kamera" menu (save with an inline name, list, restore, rename, delete with confirm). */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let i18n: i18n;
let root: Root;
let container: HTMLDivElement;
let unregister: () => void;
const store = () => useEditorStore.getState();

beforeAll(async () => {
  i18n = await testI18n('tr');
});
beforeEach(() => {
  loadScene(sceneOf([hostItem()]), [counter()]);
  useEditorStore.setState({ savedCamerasEnabled: true, readOnly: false, aiPhase: 'idle', cameraMode: 'ORBIT', cameraRestore: null });
  unregister = registerSavedCameraSource(() => ({ mode: store().cameraMode as 'ORBIT', position: [4, 2, 5], target: [1, 1, 1], fov: 50, aspect: 1.5 }));
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <CameraMenu />
      </I18nextProvider>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  unregister();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const open = () => act(() => container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click());
const menu = () => container.querySelector('[role="menu"]');
const button = (name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name);
const click = (name: string) => act(() => button(name)!.click());
const input = () => container.querySelector<HTMLInputElement>('input[aria-label="Kamera adı"]');
const type = (value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input()!, value);
    input()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
const press = (key: string) => act(() => void input()!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
const names = () => (store().scene?.cameras ?? []).map((c) => c.name);
const saveAs = (name?: string) => {
  click('Bu görünümü kaydet');
  if (name !== undefined) type(name);
  press('Enter');
};

describe('CameraMenu: saved cameras', () => {
  it('saves under the default name with Enter, lists it, and Escape cancels the field without closing the menu', () => {
    open();
    expect(container.textContent).not.toContain('Kayıtlı kameralar'); // empty: no header
    click('Bu görünümü kaydet');
    expect(input()!.value).toBe('Kamera 1');
    expect(document.activeElement).toBe(input());
    press('Enter');
    expect(names()).toEqual(['Kamera 1']);
    expect(input()).toBeNull();
    expect(container.textContent).toContain('Kayıtlı kameralar');
    expect(button('Kamera 1')?.getAttribute('role')).toBe('menuitem');
    click('Bu görünümü kaydet');
    expect(input()!.value).toBe('Kamera 2');
    press('Escape');
    expect(input()).toBeNull();
    expect(menu()).not.toBeNull();
    expect(names()).toEqual(['Kamera 1']);
  });

  it('suggests "Kamera N" with N = count + 1, skipping a taken name', () => {
    open();
    for (const name of ['A', 'B', 'C', 'D', 'E']) saveAs(name);
    click('Bu görünümü kaydet');
    expect(input()!.value).toBe('Kamera 6');
    type('Kamera 6');
    press('Enter');
    click('Bu görünümü kaydet');
    expect(input()!.value).toBe('Kamera 7');
  });

  it('"…" opens two full-width action rows (icon + label) in menu order, Sil in the danger tone', () => {
    open();
    saveAs('H1');
    saveAs('H2');
    click('H1 için seçenekler');
    const rename = button('Yeniden adlandır')!;
    const remove = button('Sil')!;
    for (const b of [rename, remove]) {
      expect(b.getAttribute('role')).toBe('menuitem');
      expect(b.className).toContain('w-full');
      expect(b.className).toContain('whitespace-nowrap');
      expect(b.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    }
    expect(remove.className).toContain('text-red-700');
    // Arrow-key order: the camera row, its "…", rename, delete, then the next camera.
    const items = [...menu()!.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
    const at = items.indexOf(button('H1 için seçenekler')!);
    expect(items.slice(at, at + 4)).toEqual([button('H1 için seçenekler'), rename, remove, button('H2')]);
  });

  it('the saved list has no inner scroll cap; the panel scrolls with a decorative bottom fade', () => {
    open();
    saveAs('H1');
    const list = menu()!.querySelector('[role="group"]')!;
    expect(list.className).not.toContain('max-h');
    const cue = menu()!.querySelector('[data-testid="camera-menu-scroll-cue"]')!;
    expect(cue.getAttribute('aria-hidden')).toBe('true');
    expect(cue.className).toContain('pointer-events-none');
    expect(cue.getAttribute('data-more')).toBe('false'); // jsdom lays nothing out: nothing below
  });

  it('shows why a taken name is refused and keeps the field', () => {
    open();
    saveAs('Salon');
    saveAs('salon');
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Bu adla bir kamera zaten var.');
    expect(input()!.getAttribute('aria-invalid')).toBe('true');
    expect(names()).toEqual(['Salon']);
  });

  it('a tap on a saved camera restores it and closes the menu', () => {
    open();
    saveAs('H1');
    const restore = vi.spyOn(store(), 'restoreCamera');
    useEditorStore.setState({ restoreCamera: restore });
    click('H1');
    expect(restore).toHaveBeenCalledWith(store().scene!.cameras![0]!.id);
    expect(menu()).toBeNull();
  });

  it('renames through "…" and deletes only after the inline confirmation', () => {
    open();
    saveAs('H1');
    click('H1 için seçenekler');
    expect(button('H1 için seçenekler')!.getAttribute('aria-expanded')).toBe('true');
    click('Yeniden adlandır');
    expect(input()!.value).toBe('H1');
    type('Gündüz');
    press('Enter');
    expect(names()).toEqual(['Gündüz']);
    click('Gündüz için seçenekler');
    click('Sil');
    expect(names()).toEqual(['Gündüz']); // not yet
    expect(container.textContent).toContain('“Gündüz” silinsin mi?');
    click('Vazgeç');
    expect(names()).toEqual(['Gündüz']);
    click('Gündüz için seçenekler');
    click('Sil');
    click('Sil');
    expect(names()).toEqual([]);
    expect(container.textContent).not.toContain('Kayıtlı kameralar');
  });

  it('the save item is disabled with its reason in the plan view (and other views it cannot save)', () => {
    useEditorStore.setState({ cameraMode: 'FLOOR_PLAN' });
    open();
    const save = button('Bu görünümü kaydet')!;
    expect(save.disabled).toBe(true);
    const reason = document.getElementById(save.getAttribute('aria-describedby')!);
    expect(reason?.textContent).toBe('Yalnızca 3D, 3D üstten, bebek evi ve duvar görünümü kaydedilir.');
  });

  it('read-only: no save item writes and no "…"; restore stays', () => {
    open();
    saveAs('H1');
    act(() => void useEditorStore.setState({ readOnly: true }));
    expect(button('Bu görünümü kaydet')!.disabled).toBe(true);
    expect(button('H1 için seçenekler')).toBeUndefined();
    expect(button('H1')).toBeDefined();
  });

  it('flag off: no save item and no rename; a stored camera still restores and deletes', () => {
    open();
    saveAs('H1');
    act(() => void useEditorStore.setState({ savedCamerasEnabled: false }));
    expect(button('Bu görünümü kaydet')).toBeUndefined();
    click('H1 için seçenekler');
    expect(button('Yeniden adlandır')).toBeUndefined();
    expect(button('Sil')).toBeDefined();
    expect(button('H1')).toBeDefined();
  });
});
