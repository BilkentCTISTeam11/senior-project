// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testI18n } from '../../test-i18n';
import { cameraLensEnabled, type LensChange, type LensReadout, type LensResult, publishLens, registerLens } from '../cameraLens';
import { useEditorStore } from '../editor.store';
import { editorKeydown } from '../editorShortcuts';
import { counter, hostItem, loadScene, sceneOf } from '../recessTestKit';
import { CameraLensSheet } from './CameraLensSheet';
import { CameraMenu } from './CameraMenu';

/** v1-7a: the lens panel (focal length, camera height, vertical correction) and its entry in the Kamera menu. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LIVE: LensReadout = {
  focalMm: 24, heightM: 1.4, minHeightM: 0.3, maxHeightM: 2.6, aboveCeiling: false, outside: false, tiltDeg: 60, shift: null, ready: true,
};
let root: Root;
let container: HTMLDivElement;
let unregister: () => void;
let changes: LensChange[];
let answer: LensResult;
const store = () => useEditorStore.getState();
const write = (patch: Partial<ReturnType<typeof store>>) => act(() => void useEditorStore.setState(patch));
const live = (patch: Partial<LensReadout> | null = {}) => act(() => publishLens(patch && { ...LIVE, ...patch }));

async function render(ui: React.ReactNode, language: 'tr' | 'en' = 'tr') {
  const i18n = await testI18n(language);
  act(() => root.render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>));
}
const sheet = (language?: 'tr' | 'en') => render(<CameraLensSheet onClose={() => store().openSheet(null)} />, language);
const slider = (name: string) => container.querySelector<HTMLInputElement>(`input[type="range"][aria-label="${name}"]`);
const button = (name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name);
const slide = (name: string, value: number) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider(name)!, String(value));
    slider(name)!.dispatchEvent(new Event('input', { bubbles: true }));
  });

beforeEach(() => {
  loadScene(sceneOf([hostItem()]), [counter()]);
  useEditorStore.setState({ savedCamerasEnabled: true, readOnly: false, aiPhase: 'idle', cameraMode: 'ORBIT', sheet: 'cameraLens', inspect: null });
  changes = [];
  answer = 'OK';
  unregister = registerLens((change) => {
    changes.push(change);
    return answer;
  });
  publishLens(LIVE);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  unregister();
  vi.unstubAllEnvs();
});

describe('CameraLensSheet', () => {
  it('shows the live lens with units and sends each change to the rig', async () => {
    await sheet();
    expect(slider('Odak uzaklığı')).toMatchObject({ value: '24', min: '16', max: '70' });
    expect(slider('Odak uzaklığı')!.getAttribute('aria-valuetext')).toBe('24 mm');
    expect(slider('Kamera yüksekliği')).toMatchObject({ value: '1.4', min: '0.3', max: '2.6' });
    expect(slider('Kamera yüksekliği')!.getAttribute('aria-valuetext')).toBe('1,40 m');
    expect(button('24 mm')!.getAttribute('aria-pressed')).toBe('true');
    slide('Odak uzaklığı', 40);
    act(() => button('28 mm')!.click());
    slide('Kamera yüksekliği', 1.55);
    expect(changes).toEqual([{ kind: 'focal', mm: 40 }, { kind: 'focal', mm: 28 }, { kind: 'height', metres: 1.55 }]);
  });

  it('the shift slider exists only while correction is on and reads up as positive', async () => {
    await sheet();
    expect(slider('Dikey kaydırma')).toBeNull();
    expect(button('Düşey düzeltme')!.getAttribute('aria-checked')).toBe('false');
    act(() => button('Düşey düzeltme')!.click());
    expect(changes).toEqual([{ kind: 'correction', on: true }]);
    live({ shift: 0.2 });
    expect(button('Düşey düzeltme')!.getAttribute('aria-checked')).toBe('true');
    expect(slider('Dikey kaydırma')!.value).toBe('-20');
    expect(slider('Dikey kaydırma')!.getAttribute('aria-valuetext')).toBe('-%20');
    slide('Dikey kaydırma', 35);
    expect(changes[1]).toEqual({ kind: 'shift', shift: -0.35 });
    act(() => button('Varsayılana dön')!.click());
    expect(changes[2]).toEqual({ kind: 'reset' });
  });

  it('a refused correction says why, and the next accepted change clears it', async () => {
    await sheet();
    answer = 'TOO_STEEP';
    act(() => button('Düşey düzeltme')!.click());
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('çok dik');
    answer = 'OK';
    slide('Kamera yüksekliği', 1.2);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it.each([
    ['the view is tilted', async () => live({ tiltDeg: 45 })],
    ['another view is chosen', async () => {
      live(null);
      write({ cameraMode: 'DOLLHOUSE' });
    }],
  ])('L3: the refusal goes when %s, and does not come back with the old tilt', async (_name, move) => {
    await sheet();
    answer = 'TOO_STEEP';
    act(() => button('Düşey düzeltme')!.click());
    live({ heightM: 1.45 }); // a move that leaves the tilt keeps it
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    await move();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    write({ cameraMode: 'ORBIT' });
    live();
    expect(slider('Odak uzaklığı')).not.toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  describe('Escape, with the shortcuts of the editor page', () => {
    const seen = vi.fn();
    const page = (event: KeyboardEvent) => {
      seen(event.key);
      editorKeydown(event, vi.fn());
    };
    const closed = vi.fn(() => store().openSheet(null));
    const press = (el: HTMLElement, key: string) => {
      el.focus();
      expect(document.activeElement).toBe(el);
      act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
    };
    beforeEach(async () => {
      seen.mockClear();
      closed.mockClear();
      window.addEventListener('keydown', page);
      act(() => store().select(store().scene!.items[0]!.id));
      write({ sheet: 'cameraLens' });
      await render(<CameraLensSheet onClose={closed} />);
    });
    afterEach(() => window.removeEventListener('keydown', page));

    it.each(['Odak uzaklığı', 'Kamera yüksekliği', 'Dikey kaydırma'])('closes this sheet only, from the slider %s', (name) => {
      live({ shift: 0.1 });
      const selected = store().selectedId;
      expect(selected).not.toBeNull();
      press(slider(name)!, 'Escape');
      expect(closed).toHaveBeenCalledTimes(1);
      expect(store().sheet).toBeNull();
      expect(seen).not.toHaveBeenCalled(); // no second Escape handler: the selection stays
      expect(store().selectedId).toBe(selected);
    });

    it('leaves the other keys of a slider, and Escape from a button, to the page', () => {
      press(slider('Odak uzaklığı')!, 'ArrowRight');
      expect(seen.mock.calls).toEqual([['ArrowRight']]);
      expect(store().sheet).toBe('cameraLens');
      press(button('Düşey düzeltme')!, 'Escape');
      expect(seen).toHaveBeenCalledTimes(2);
      expect(closed).not.toHaveBeenCalled(); // the page closed it, once
      expect(store().sheet).toBeNull();
      expect(store().selectedId).not.toBeNull();
    });

    it('a drag in the view still gets the Escape first', () => {
      const { cancelDrag: original } = store();
      const cancelDrag = vi.fn();
      write({ dragging: true, dragPointerId: 1, cancelDrag });
      press(slider('Odak uzaklığı')!, 'Escape');
      expect(cancelDrag).toHaveBeenCalledTimes(1);
      expect(store().sheet).toBe('cameraLens');
      write({ dragging: false, dragPointerId: null, cancelDrag: original });
    });
  });

  it('while the camera flies the sliders wait with the last values; the focused switch keeps its focus', async () => {
    await sheet();
    button('Düşey düzeltme')!.focus();
    live({ ready: false });
    expect(slider('Odak uzaklığı')).toMatchObject({ disabled: true, value: '24' });
    expect(document.activeElement).toBe(button('Düşey düzeltme'));
  });

  it('says when the eye is above the ceiling and outside the walls', async () => {
    live({ aboveCeiling: true, outside: true, heightM: 5.5 });
    await sheet();
    expect(container.textContent).toContain('tavanın üstünde');
    expect(container.textContent).toContain('Kamera odanın dışında');
    live({ outside: true });
    expect(container.textContent).not.toContain('tavanın üstünde');
    expect(container.textContent).toContain('Kamera odanın dışında');
  });

  it('another view: the reason and a way to the 3D view instead of the controls', async () => {
    live(null);
    write({ cameraMode: 'DOLLHOUSE' });
    await sheet();
    expect(slider('Odak uzaklığı')).toBeNull();
    button('3D görünüme geç')!.focus();
    act(() => button('3D görünüme geç')!.click());
    expect(store().cameraMode).toBe('ORBIT');
    // L4: the button is gone; the sliders wait for the flight, so the sheet itself takes the focus.
    expect(button('3D görünüme geç')).toBeUndefined();
    expect(document.activeElement).toBe(container.querySelector('[role="dialog"]'));
    live();
    expect(slider('Odak uzaklığı')).not.toBeNull();
  });

  it('the save hint follows the saved cameras switch (S2)', async () => {
    await sheet();
    expect(container.textContent).toContain('Bu görünümü kaydet');
    write({ savedCamerasEnabled: false });
    expect(container.textContent).not.toContain('Bu görünümü kaydet');
  });

  it('is translated', async () => {
    live({ shift: -0.1 });
    await sheet('en');
    expect(slider('Camera height')!.getAttribute('aria-valuetext')).toBe('1.40 m');
    expect(slider('Vertical shift')!.getAttribute('aria-valuetext')).toBe('10%');
    expect(container.textContent).not.toContain('editor.lens');
  });
});

describe('CameraMenu: the lens entry', () => {
  const open = () => act(() => container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click());

  it('needs the build flag', async () => {
    expect([undefined, '', '0', 'true', '1'].map((flag) => cameraLensEnabled(flag))).toEqual([false, false, false, false, true]);
    vi.stubEnv('VITE_CAMERA_LENS', '');
    await render(<CameraMenu />);
    open();
    expect(button('Lens ayarları')).toBeUndefined();
  });

  it('opens the panel and closes the menu; a viewer, an AI proposal and the walkthrough do not get it', async () => {
    vi.stubEnv('VITE_CAMERA_LENS', '1');
    write({ sheet: null });
    await render(<CameraMenu />);
    open();
    for (const patch of [{ readOnly: true }, { aiPhase: 'pending' as const }, { cameraMode: 'WALKTHROUGH' as const }]) {
      write(patch);
      expect(button('Lens ayarları')).toBeUndefined();
      write({ readOnly: false, aiPhase: 'idle', cameraMode: 'ORBIT' });
    }
    act(() => button('Lens ayarları')!.click());
    expect(store().sheet).toBe('cameraLens');
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });
});
