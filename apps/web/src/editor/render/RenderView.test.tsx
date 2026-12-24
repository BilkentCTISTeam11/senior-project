// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import type * as RenderSessionModule from './renderSession';
import { HostImageError } from '../share/hostImage';
import { useEditorStore } from '../editor.store';
import type { RenderSceneReport } from './buildRenderScene';
import type { RenderCapability } from './gpuCapability';
import { defaultServices, RenderView, type RenderServices } from './RenderView';
import { emptyScene, rectangularRoomPolygon, type RoomDocument, type SavedCamera } from '@keyif/scene-schema';
import type { RestoreForRenderResult } from './renderCamera';
import { RENDER_BUDGET_STORAGE_KEY } from './renderChoices';
import type { Prepared, PrepareResult } from './renderPrepare';
import { RENDER_DEV_GLOBAL, RENDER_DEV_LOG_PREFIX } from './renderDevReadout';
import type { ExposureInfo } from './exposure';
import { type RenderHandle, type RenderOutcome, type RenderProgress, startRender } from './renderSession';

vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, vars?: Record<string, unknown>) => (vars ? `${key}${JSON.stringify(vars)}` : key) }),
}));
// S7-07c: only `defaultServices.start` reaches the real session; the view tests use their own fake services.
vi.mock('./renderSession', async (original) => ({ ...(await original<typeof RenderSessionModule>()), startRender: vi.fn(() => ({ fake: true })) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as never;

const baseProgress: RenderProgress = {
  phase: 'accumulating',
  samples: 120,
  targetSamples: 400,
  seconds: 17.4,
  timeCapSeconds: 60,
  remainingSeconds: 31,
  fraction: 0.42,
  waiting: false,
  previewVersion: 1,
  denoise: 'pending',
};
const report = (over: Partial<RenderSceneReport> = {}): RenderSceneReport =>
  ({ estimatedLights: 0, dark: false, unsupported: [], unknownExposureOpenings: [], ...over }) as RenderSceneReport;

function fakeHandle() {
  let progress = baseProgress;
  let finish!: (outcome: RenderOutcome) => void;
  const done = new Promise<RenderOutcome>((resolve) => (finish = resolve));
  const handle = {
    done,
    progress: () => progress,
    stop: vi.fn(),
    cancel: vi.fn(async () => finish({ status: 'cancelled' })),
    rgba: vi.fn(() => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 })),
    png: vi.fn(async () => new Blob(['png'], { type: 'image/png' })),
    exposureInfo: vi.fn((): ExposureInfo | null => null),
  } satisfies RenderHandle;
  return { handle, setProgress: (p: Partial<RenderProgress>) => (progress = { ...progress, ...p }), finish };
}

interface Setup {
  capability?: RenderCapability;
  prepare?: PrepareResult;
  restore?: RestoreForRenderResult;
}
let root: Root;
let container: HTMLDivElement;
let fake: ReturnType<typeof fakeHandle>;
let onProgress: ((p: RenderProgress) => void) | null;
let services: RenderServices & { capability: ReturnType<typeof vi.fn>; prepare: ReturnType<typeof vi.fn>; start: ReturnType<typeof vi.fn>; deliver: ReturnType<typeof vi.fn>; restoreCamera: ReturnType<typeof vi.fn> };
const onClose = vi.fn();

const flush = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))));
const text = () => container.textContent ?? '';
const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(label)) as HTMLButtonElement | undefined;
const prepared = (over: Partial<Extract<PrepareResult, { ok: true }>> = {}): PrepareResult =>
  ({
    ok: true,
    scene: {} as never,
    camera: {} as never,
    report: report(),
    width: 1280,
    height: 720,
    frameLoop: { pause: vi.fn(), resume: vi.fn() },
    release: vi.fn(),
    ...over,
  }) as PrepareResult;

async function mount(setup: Setup = {}) {
  fake = fakeHandle();
  onProgress = null;
  services = {
    capability: vi.fn(async (): Promise<RenderCapability> => setup.capability ?? { ok: true }),
    prepare: vi.fn(() => setup.prepare ?? prepared()),
    start: vi.fn((_prepared, cb) => {
      onProgress = cb;
      return fake.handle;
    }),
    deliver: vi.fn(async () => {}),
    restoreCamera: vi.fn(async (): Promise<RestoreForRenderResult> => setup.restore ?? { ok: true }),
  };
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<RenderView onClose={onClose} services={services} />));
  await flush();
}
const emit = (p: Partial<RenderProgress>) =>
  act(async () => {
    fake.setProgress(p);
    onProgress?.(fake.handle.progress());
  });
const finishDone = (denoised = true) =>
  act(async () => {
    fake.setProgress({ phase: 'done', fraction: 1, samples: 400 });
    onProgress?.(fake.handle.progress());
    fake.finish({ status: 'done', samples: 400, seconds: 40, denoised });
    await Promise.resolve();
  });

beforeEach(() => {
  onClose.mockReset();
  useEditorStore.setState({ name: 'Salon', scene: null, aiPreview: null, products: {} } as never);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('render view: refusals', () => {
  it('an unsupported device shows the plain message and the reason, and never starts', async () => {
    await mount({ capability: { ok: false, reason: 'NO_WEBGPU' } });
    expect(text()).toContain('render.unsupportedTitle');
    expect(text()).toContain('render.reasons.NO_WEBGPU');
    expect(services.prepare).not.toHaveBeenCalled();
    expect(services.start).not.toHaveBeenCalled();
  });

  it('a phone gets its own reason text', async () => {
    await mount({ capability: { ok: false, reason: 'PHONE' } });
    expect(text()).toContain('render.reasons.PHONE');
  });

  it('a camera outside the room is refused with the camera text, no session', async () => {
    await mount({ prepare: { ok: false, reason: 'CAMERA_OUTSIDE' } });
    expect(text()).toContain('render.refusals.CAMERA_OUTSIDE');
    expect(services.start).not.toHaveBeenCalled();
  });

  it('a non-room camera mode has its own refusal text', async () => {
    await mount({ prepare: { ok: false, reason: 'CAMERA_MODE' } });
    expect(text()).toContain('render.refusals.CAMERA_MODE');
  });

  it('a silent WebGL2 fallback reported by the session shows the unsupported message', async () => {
    await mount();
    await act(async () => {
      fake.finish({ status: 'unsupported', reason: 'BACKEND_FALLBACK' });
      await Promise.resolve();
    });
    expect(text()).toContain('render.unsupportedTitle');
    expect(text()).toContain('render.reasons.BACKEND_FALLBACK');
  });
});

describe('render view: lifecycle', () => {
  it('under StrictMode (mount, cleanup, mount) exactly one session starts', async () => {
    fake = fakeHandle();
    services = {
      capability: vi.fn(async (): Promise<RenderCapability> => ({ ok: true })),
      prepare: vi.fn(() => prepared()),
      start: vi.fn((_prepared, cb) => {
        onProgress = cb;
        return fake.handle;
      }),
      deliver: vi.fn(async () => {}),
      restoreCamera: vi.fn(async () => ({ ok: true as const })),
    };
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () =>
      root.render(
        <StrictMode>
          <RenderView onClose={onClose} services={services} />
        </StrictMode>,
      ),
    );
    await flush();
    expect(services.start).toHaveBeenCalledTimes(1);
  });

  it('unmounting while a render runs cancels it', async () => {
    await mount();
    await emit({});
    await act(async () => root.render(<div />));
    expect(fake.handle.cancel).toHaveBeenCalled();
  });
});

describe('render view: a running render', () => {
  it('starts at 1280 on the long side and shows the progress line, the remaining time and Durdur', async () => {
    await mount();
    expect(services.prepare).toHaveBeenCalledWith({ longSide: 1280 });
    expect(services.start).toHaveBeenCalledTimes(1);
    await emit({});
    expect(text()).toContain('render.progress{"percent":42,"seconds":17}');
    expect(text()).toContain('render.remaining{"seconds":31}');
    expect(button('render.stop')).toBeDefined();
    expect(button('render.save')!.disabled).toBe(true);
    expect(button('render.share')!.disabled).toBe(true);
  });

  it('Durdur calls stop on the session', async () => {
    await mount();
    await emit({});
    await act(async () => button('render.stop')!.click());
    expect(fake.handle.stop).toHaveBeenCalledTimes(1);
  });

  it('Kapat cancels the session and closes', async () => {
    await mount();
    await emit({});
    await act(async () => button('render.close')!.click());
    expect(fake.handle.cancel).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Escape closes the same way', async () => {
    await mount();
    await act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(fake.handle.cancel).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('choosing 1920 cancels the current render and starts a new one at 1920', async () => {
    await mount();
    await emit({});
    await act(async () => button('render.sizeLarge')!.click());
    await flush();
    expect(fake.handle.cancel).toHaveBeenCalled();
    expect(services.prepare).toHaveBeenLastCalledWith({ longSide: 1920 });
    expect(services.start).toHaveBeenCalledTimes(2);
  });

  it('a failure shows its reason, keeps Kaydet off and offers a retry', async () => {
    await mount();
    await emit({});
    await act(async () => {
      fake.finish({ status: 'failed', reason: 'DEVICE_LOST', message: 'lost' });
      await Promise.resolve();
    });
    expect(text()).toContain('render.failureTitle');
    expect(text()).toContain('render.failures.DEVICE_LOST');
    expect(button('render.save')!.disabled).toBe(true);
    await act(async () => button('render.retry')!.click());
    await flush();
    expect(services.start).toHaveBeenCalledTimes(2);
  });
});

describe('render view: a finished render', () => {
  it('Kaydet and Paylaş hand a PNG blob to the share-image path with the design name', async () => {
    await mount();
    await emit({});
    await finishDone();
    expect(button('render.save')!.disabled).toBe(false);
    await act(async () => button('render.save')!.click());
    await flush();
    expect(fake.handle.png).toHaveBeenCalledWith(0, 0);
    const [blob, title, mode] = services.deliver.mock.calls[0]!;
    expect((blob as Blob).type).toBe('image/png');
    expect(title).toBe('Salon render');
    expect(mode).toBe('save');
    await act(async () => button('render.share')!.click());
    await flush();
    expect(services.deliver.mock.calls[1]![2]).toBe('share');
  });

  it('the brightness slider changes the EV used for the picture and the saved PNG, without a new render', async () => {
    await mount();
    await emit({});
    await finishDone();
    const slider = container.querySelector<HTMLInputElement>('input[type=range]')!;
    expect([slider.min, slider.max]).toEqual(['-2', '2']);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, '1.5');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(fake.handle.rgba).toHaveBeenLastCalledWith(1.5, 0);
    await act(async () => button('render.save')!.click());
    await flush();
    expect(fake.handle.png).toHaveBeenLastCalledWith(1.5, 0);
    expect(services.start).toHaveBeenCalledTimes(1);
  });

  it('the Renk slider re-tone-maps the stored picture and goes into the saved PNG, without a new render', async () => {
    await mount();
    await emit({});
    await finishDone();
    const slider = container.querySelector<HTMLInputElement>('[data-testid=render-colour]')!;
    expect([slider.min, slider.max, slider.value]).toEqual(['-1', '1', '0']);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, '0.6');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(fake.handle.rgba).toHaveBeenLastCalledWith(0, 0.6);
    await act(async () => button('render.save')!.click());
    await flush();
    expect(fake.handle.png).toHaveBeenLastCalledWith(0, 0.6);
    expect(services.start).toHaveBeenCalledTimes(1);
  });

  it('a failed save is reported in words and the buttons come back', async () => {
    await mount();
    await emit({});
    await finishDone();
    services.deliver.mockRejectedValueOnce(new Error('x'));
    await act(async () => button('render.share')!.click());
    await flush();
    expect(text()).toContain('render.saveFailed');
    expect(button('render.share')!.disabled).toBe(false);
  });

  it.each(['render.share', 'render.save'])('%s in an app that cannot take pictures says so (GENEL-09)', async (name) => {
    await mount();
    await emit({});
    await finishDone();
    services.deliver.mockRejectedValueOnce(new HostImageError('APP_OUTDATED'));
    await act(async () => button(name)!.click());
    await flush();
    expect(text()).toContain('share.appOutdated');
    expect(button(name)!.disabled).toBe(false);
  });

  it('says the denoiser did not run when the outcome is undenoised', async () => {
    await mount();
    await emit({});
    await finishDone(false);
    expect(text()).toContain('render.denoiseFailed');
  });
});

describe('render view: notes under the picture', () => {
  it('shows no notes for a clean report', async () => {
    await mount();
    await emit({});
    expect(container.querySelector('[data-testid=render-notes]')).toBeNull();
  });

  it('shows each note only when it applies, with product names', async () => {
    useEditorStore.setState({
      scene: { items: [{ id: 'sink-1', productId: 'p-sink' }] },
      products: { 'p-sink': { name: 'Lavabo X' } },
    } as never);
    await mount({
      prepare: prepared({
        report: report({
          estimatedLights: 3,
          dark: true,
          unsupported: [{ kind: 'recess-cutout', itemId: 'sink-1', name: 'mesh', detail: '' }],
          unknownExposureOpenings: ['door-1'],
        }),
      }),
    });
    await emit({});
    const notes = [...container.querySelectorAll('[data-testid=render-notes] li')].map((li) => li.textContent);
    expect(notes).toEqual([
      'render.notes.estimated',
      'render.notes.dark',
      'render.notes.recess{"name":"Lavabo X"}',
      'render.notes.interiorDoors',
    ]);
  });
});

describe('render view: a failed phase and a thrown hand-over', () => {
  it('the phase label of a failed session is a real text, never a raw key', async () => {
    await mount();
    await emit({ phase: 'failed' });
    await act(async () => {
      fake.finish({ status: 'failed', reason: 'GPU_ERROR', message: 'x' });
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid=render-phase]')!.textContent).toBe('render.phase.failed');
  });

  it('prepare() throwing gives a plain, closable failure: no spinner, nothing started, a retry works', async () => {
    fake = fakeHandle();
    services = {
      capability: vi.fn(async (): Promise<RenderCapability> => ({ ok: true })),
      prepare: vi.fn(() => {
        throw new Error('scene broke');
      }),
      start: vi.fn(() => fake.handle),
      deliver: vi.fn(async () => {}),
      restoreCamera: vi.fn(async () => ({ ok: true as const })),
    };
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root.render(<RenderView onClose={onClose} services={services} />));
    await flush();
    expect(text()).toContain('render.failures.PREPARE_FAILED');
    expect(text()).not.toContain('render.checking');
    expect(services.start).not.toHaveBeenCalled();
    services.prepare.mockImplementation(() => prepared());
    await act(async () => button('render.retry')!.click());
    await flush();
    expect(services.start).toHaveBeenCalledTimes(1);
    await act(async () => button('render.close')!.click());
    expect(onClose).toHaveBeenCalled();
  });

  it('a capability check that rejects is the same plain failure; a start() that throws releases the hand-over', async () => {
    const release = vi.fn();
    fake = fakeHandle();
    services = {
      capability: vi.fn(async (): Promise<RenderCapability> => ({ ok: true })),
      prepare: vi.fn(() => prepared({ release })),
      start: vi.fn(() => {
        throw new Error('boom');
      }),
      deliver: vi.fn(async () => {}),
      restoreCamera: vi.fn(async () => ({ ok: true as const })),
    };
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root.render(<RenderView onClose={onClose} services={services} />));
    await flush();
    expect(release).toHaveBeenCalledTimes(1);
    expect(text()).toContain('render.failures.PREPARE_FAILED');
  });
});

describe('render view: closing, background tab, keyboard and focus', () => {
  it('Kapat shows "stopping" while a stuck cancel is pending, then closes', async () => {
    await mount();
    await emit({});
    let release!: () => void;
    fake.handle.cancel.mockImplementation(() => new Promise<void>((resolve) => (release = resolve)));
    await act(async () => button('render.close')!.click());
    expect(text()).toContain('render.stopping');
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => release());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a background tab is said in words instead of a stalled progress line', async () => {
    await mount();
    await emit({ waiting: true });
    expect(text()).toContain('render.hiddenTab');
  });

  it('focus moves into the view, the editor behind it is inert and hidden, and both are restored on close', async () => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    fake = fakeHandle();
    services = {
      capability: vi.fn(async (): Promise<RenderCapability> => ({ ok: true })),
      prepare: vi.fn(() => prepared()),
      start: vi.fn((_p, cb) => {
        onProgress = cb;
        return fake.handle;
      }),
      deliver: vi.fn(async () => {}),
      restoreCamera: vi.fn(async () => ({ ok: true as const })),
    };
    // the editor and the view are siblings, as in the editor shell
    const tree = (open: boolean) => (
      <>
        <div data-testid="editor-behind">
          <button data-testid="editor-button">editor</button>
        </div>
        {open && <RenderView onClose={onClose} services={services} />}
      </>
    );
    await act(async () => root.render(tree(false)));
    const outside = container.querySelector<HTMLButtonElement>('[data-testid=editor-button]')!;
    outside.focus();
    await act(async () => root.render(tree(true)));
    await flush();
    const editor = container.querySelector<HTMLElement>('[data-testid=editor-behind]')!;
    const view = container.querySelector<HTMLElement>('[data-testid=render-view]')!;
    expect(document.activeElement).toBe(view);
    expect(editor.hasAttribute('inert')).toBe(true);
    expect(editor.getAttribute('aria-hidden')).toBe('true');
    await act(async () => root.render(tree(false)));
    expect(editor.hasAttribute('inert')).toBe(false);
    expect(editor.hasAttribute('aria-hidden')).toBe(false);
    expect(document.activeElement).toBe(outside);
  });

  it('Tab wraps inside the view in both directions', async () => {
    await mount();
    await emit({});
    await finishDone();
    const view = container.querySelector<HTMLElement>('[data-testid=render-view]')!;
    const focusables = [...view.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')];
    const last = focusables.at(-1)!;
    last.focus();
    const forward = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    await act(async () => void document.dispatchEvent(forward));
    expect(forward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(focusables[0]);
    const back = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
    await act(async () => void document.dispatchEvent(back));
    expect(document.activeElement).toBe(last);
  });

  it('Ctrl+S saves the render (and stops the browser\'s save-page); before the render is finished it does nothing but still stops the browser', async () => {
    await mount();
    await emit({});
    const early = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true });
    await act(async () => void document.dispatchEvent(early));
    expect(early.defaultPrevented).toBe(true);
    expect(services.deliver).not.toHaveBeenCalled();
    await finishDone();
    const event = new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true, cancelable: true });
    await act(async () => void document.dispatchEvent(event));
    await flush();
    expect(event.defaultPrevented).toBe(true);
    expect(services.deliver).toHaveBeenCalledTimes(1);
    expect(services.deliver.mock.calls[0]![2]).toBe('save');
  });

  it('the screen-reader progress changes at most every 5 s while the visible line follows every update', async () => {
    await mount();
    vi.useFakeTimers();
    try {
      await act(async () => void (await vi.advanceTimersByTimeAsync(6000)));
      const announce = () => container.querySelector('[data-testid=render-announce]')!.textContent;
      await emit({ fraction: 0.1 });
      await act(async () => void (await vi.advanceTimersByTimeAsync(10)));
      const first = announce();
      expect(first).toContain('"percent":10');
      await emit({ fraction: 0.2 });
      await emit({ fraction: 0.3 });
      await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
      expect(announce()).toBe(first);
      expect(container.querySelector('[data-testid=render-progress]')!.textContent).toContain('"percent":30');
      await act(async () => void (await vi.advanceTimersByTimeAsync(4500)));
      expect(announce()).toContain('"percent":30');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('render view: shot size, time budget and saved camera (S1-04)', () => {
  const room: RoomDocument = {
    schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 6), ceilingHeight: 3,
    openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  };
  const cam = (id: string, extra: Partial<SavedCamera> = {}): SavedCamera => ({
    id, name: `Kamera ${id}`, mode: 'ORBIT', position: [2, 1.5, 4.5], target: [3, 1, 2], fov: 50, aspect: 2400 / 1275, ...extra,
  });
  const withCameras = (...cameras: SavedCamera[]) =>
    useEditorStore.setState({ room, scene: { ...emptyScene('r'), cameras }, aiPreview: null } as never);
  const radio = (label: string) => [...container.querySelectorAll('[role=radio]')].find((b) => b.textContent === label) as HTMLButtonElement;
  const select = () => container.querySelector<HTMLSelectElement>('[data-testid=render-camera]');
  const pick = (value: string) =>
    act(async () => {
      const element = select()!;
      element.value = value;
      element.dispatchEvent(new Event('change', { bubbles: true }));
    });
  const view = () => container.querySelector<HTMLElement>('[data-testid=render-view]')!;

  beforeEach(() => localStorage.removeItem(RENDER_BUDGET_STORAGE_KEY));

  it('the shot size prepares 2400 wide and the view reports the prepared size', async () => {
    await mount();
    expect(view().dataset.width).toBe('1280');
    expect(view().dataset.height).toBe('720');
    services.prepare.mockImplementation(() => prepared({ width: 2400, height: 1350 }));
    await act(async () => radio('render.sizeShot').click());
    await flush();
    expect(services.prepare).toHaveBeenLastCalledWith({ width: 2400 });
    expect(view().dataset.width).toBe('2400');
    expect(view().dataset.height).toBe('1350');
  });

  it('a frame above 7.5 MP is refused with its message, and the size choice stays reachable', async () => {
    await mount({ prepare: { ok: false, reason: 'TOO_LARGE' } });
    expect(text()).toContain('render.refusals.TOO_LARGE');
    expect(services.start).not.toHaveBeenCalled();
    services.prepare.mockImplementation(() => prepared());
    await act(async () => radio('render.sizeLarge').click());
    await flush();
    expect(services.prepare).toHaveBeenLastCalledWith({ longSide: 1920 });
    expect(services.start).toHaveBeenCalledTimes(1);
  });

  it('the time budget starts "fast" (60 s / 60 s denoise); "quality" restarts with the scaled cap and is remembered', async () => {
    await mount();
    expect(services.start.mock.calls[0]![2]).toEqual({ timeCapSeconds: 60, denoiseTimeoutMs: 60_000 });
    services.prepare.mockImplementation(() => prepared({ width: 2400, height: 1350 }));
    await act(async () => radio('render.budgetQuality').click());
    await flush();
    expect(fake.handle.cancel).toHaveBeenCalled();
    expect(services.start.mock.calls.at(-1)![2]).toEqual({ timeCapSeconds: 211, denoiseTimeoutMs: 120_000 });
    expect(localStorage.getItem(RENDER_BUDGET_STORAGE_KEY)).toBe('quality');
    await act(async () => root.unmount());
    await mount();
    expect(radio('render.budgetQuality').getAttribute('aria-checked')).toBe('true');
    expect(services.start.mock.calls[0]![2]).toMatchObject({ timeCapSeconds: 60, denoiseTimeoutMs: 120_000 });
  });

  it('lists only the cameras the render accepts, and none when there are none', async () => {
    await mount();
    expect(select()).toBeNull();
    await act(async () => root.unmount());
    withCameras(cam('1'), cam('out', { position: [9, 1.5, 3] }), cam('doll', { mode: 'DOLLHOUSE', position: [3, 2, 3] }), cam('2'));
    await mount();
    expect([...select()!.options].map((o) => o.textContent)).toEqual(['render.cameraCurrent', 'Kamera 1', 'Kamera 2']);
    expect(select()!.value).toBe('');
  });

  it('a saved camera cancels the running render, is restored first, then prepared with its saved aspect', async () => {
    withCameras(cam('1'));
    await mount();
    await emit({});
    expect(services.restoreCamera).not.toHaveBeenCalled();
    const order: string[] = [];
    services.restoreCamera.mockImplementation(async () => {
      order.push('restore');
      return { ok: true, aspect: 2400 / 1275 };
    });
    services.prepare.mockImplementation(() => {
      order.push('prepare');
      return prepared({ width: 2400, height: 1276 });
    });
    fake.handle.cancel.mockImplementation(async () => void order.push('cancel'));
    await act(async () => radio('render.sizeShot').click());
    await flush();
    order.length = 0;
    await pick('1');
    await flush();
    expect(order).toEqual(['cancel', 'restore', 'prepare']);
    expect(services.restoreCamera).toHaveBeenCalledWith('1', expect.objectContaining({ isStale: expect.any(Function), signal: expect.any(AbortSignal) }));
    expect(services.prepare).toHaveBeenLastCalledWith({ width: 2400, aspect: 2400 / 1275 });
    expect(view().dataset.width).toBe('2400');
    expect(view().dataset.height).toBe('1276');
  });

  it('CAMERA_NOT_READY offers a retry that restores the same camera again (re-picking it fires no change)', async () => {
    withCameras(cam('1'));
    await mount();
    services.restoreCamera.mockImplementation(async () => ({ ok: false }));
    await pick('1');
    await flush();
    expect(text()).toContain('render.refusals.CAMERA_NOT_READY');
    services.restoreCamera.mockImplementation(async () => ({ ok: true, aspect: 1.6 }));
    await act(async () => button('render.retry')!.click());
    await flush();
    expect(services.restoreCamera).toHaveBeenCalledTimes(2);
    expect(services.restoreCamera.mock.calls[1]![0]).toBe('1');
    expect(services.prepare).toHaveBeenLastCalledWith({ longSide: 1280, aspect: 1.6 });
    expect(text()).not.toContain('render.refusals.CAMERA_NOT_READY');
  });

  it('the camera wait is told when its run ends: stale and aborted on unmount', async () => {
    withCameras(cam('1'));
    await mount();
    let options: { isStale: () => boolean; signal: AbortSignal } | undefined;
    services.restoreCamera.mockImplementation((_id: string, o: typeof options) => {
      options = o;
      return new Promise(() => {});
    });
    await pick('1');
    await flush();
    expect(options!.isStale()).toBe(false);
    expect(options!.signal.aborted).toBe(false);
    await act(async () => root.render(<div />));
    expect(options!.isStale()).toBe(true);
    expect(options!.signal.aborted).toBe(true);
  });

  it('closing after a render from a saved camera leaves the editor where the camera put it', async () => {
    withCameras(cam('1'));
    useEditorStore.setState({ cameraMode: 'ORBIT', cameraRestore: null } as never);
    await mount();
    services.restoreCamera.mockImplementation(async () => {
      useEditorStore.setState({ cameraMode: 'ORBIT', cameraRestore: { pose: { position: [2, 1.5, 4.5], target: [3, 1, 2], fov: 50 }, mode: 'ORBIT', elevationWall: null, instant: true, nonce: 99 } } as never);
      return { ok: true, aspect: 1.6 };
    });
    await pick('1');
    await flush();
    const before = useEditorStore.getState();
    await act(async () => button('render.close')!.click());
    expect(onClose).toHaveBeenCalled();
    const after = useEditorStore.getState();
    expect(after.cameraMode).toBe('ORBIT');
    expect(after.cameraRestore).toBe(before.cameraRestore);
    expect(after.cameraRequest).toBe(before.cameraRequest);
  });

  it('a saved camera that does not get ready in time is a refusal with its own text; the choices stay reachable', async () => {
    withCameras(cam('1'));
    await mount();
    services.restoreCamera.mockImplementation(async () => ({ ok: false }));
    const prepares = services.prepare.mock.calls.length;
    await pick('1');
    await flush();
    expect(text()).toContain('render.refusals.CAMERA_NOT_READY');
    expect(services.prepare.mock.calls.length).toBe(prepares);
    await pick('');
    await flush();
    expect(services.prepare.mock.calls.length).toBe(prepares + 1);
    expect(text()).not.toContain('render.refusals.CAMERA_NOT_READY');
  });
});

describe('S7-07c: night wiring and the owner-approved console readout', () => {
  it('defaultServices.start hands the prepared night flag (and the illuminant) to the session', () => {
    const budget = { timeCapSeconds: 60, denoiseTimeoutMs: 120_000 } as never;
    for (const night of [true, false]) {
      vi.mocked(startRender).mockClear();
      defaultServices.start({ ...(prepared({ night } as never) as Prepared), report: report({ illuminantRgb: [1, 0.9, 0.8] }) }, vi.fn(), budget);
      expect(startRender).toHaveBeenCalledTimes(1);
      expect(vi.mocked(startRender).mock.calls[0]![0]).toMatchObject({ night, illuminant: [1, 0.9, 0.8], width: 1280, height: 720 });
    }
  });

  it('window.__renodaRender.exposureInfo() reads the session while the view is open; one console line per final picture; removed on close', async () => {
    const info: ExposureInfo = { mode: 'night', source: 'shell', exposure: 0.02, share: 0.4, samples: 900, keyLux: 41, shellLuminance: 3.6 };
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      await mount();
      fake.handle.exposureInfo.mockReturnValue(info);
      const readout = (window as unknown as Record<string, { exposureInfo(): ExposureInfo | null } | undefined>)[RENDER_DEV_GLOBAL];
      expect(readout?.exposureInfo()).toEqual(info);
      await emit({ previewVersion: 2 });
      await emit({ previewVersion: 3 });
      expect(log).not.toHaveBeenCalled(); // previews: no console spam
      await finishDone();
      const lines = log.mock.calls.filter((call) => call[0] === RENDER_DEV_LOG_PREFIX);
      expect(lines).toHaveLength(1);
      expect(lines[0]![1]).toEqual({ mode: 'night', source: 'shell', share: 0.4, keyLux: 41, shellLuminance: 3.6, samples: 900, exposure: 0.02 });
      await act(async () => root.unmount());
      expect(RENDER_DEV_GLOBAL in window).toBe(false);
      root = createRoot(container); // the afterEach unmounts again
    } finally {
      log.mockRestore();
    }
  });
});
