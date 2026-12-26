// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import { emptyScene, rectangularRoomPolygon, RoomDocumentSchema, type SavedCamera } from '@keyif/scene-schema';
import type * as ApiClient from '../../api/client';
import { api, ApiError } from '../../api/client';
import { meQueryKey } from '../../auth/auth.api';
import { useAuthStore } from '../../auth/auth.store';
import { projectRendersKey } from '../../projects/projectRenders.api';
import { homeKey } from '../../rooms/homes.api';
import { useEditorStore } from '../editor.store';
import { LeaveGuard } from '../LeaveGuard';
import { registerSavedCameraSource, type SavedCameraSourcePose } from '../savedCameraSource';
import type { PrepareResult } from './renderPrepare';
import type { RenderHandle, RenderOutcome, RenderProgress } from './renderSession';
import { RenderView, type RenderServices } from './RenderView';
import { useRenderUi } from './renderUi.store';

/** PRO-V1-7b part 2: the batch panel in the real Render view, with the guard of the page around it; the render services and the API are fakes. */
vi.mock('../../api/client', async (original) => ({ ...(await original<typeof ApiClient>()), api: vi.fn() }));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string, vars?: Record<string, unknown>) => (vars ? `${key}${JSON.stringify(vars)}` : key) }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as never;

const room = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 5), ceilingHeight: 2.7 });
const camera = (n: number, over: Partial<SavedCamera> = {}): SavedCamera => ({ id: `c${n}`, name: `Kamera ${n}`, mode: 'ORBIT', position: [1, 1.5, 1], target: [2, 1, 2], fov: 50, aspect: 1.6, ...over });
const CAMERAS = [camera(1), camera(2), camera(3, { position: [99, 1.5, 1] }), camera(4, { mode: 'DOLLHOUSE' })];
const POSE: SavedCameraSourcePose = { mode: 'ORBIT', position: [3, 1.5, 3], target: [1, 1, 1], fov: 50, aspect: 1.6 };

let root: Root;
let host: HTMLDivElement;
let qc: QueryClient;
let router: ReturnType<typeof createMemoryRouter>;
let unregister: () => void;
let sessions: { finish(outcome: RenderOutcome): void; cancel: ReturnType<typeof vi.fn> }[];
let services: RenderServices & Record<'prepare' | 'start' | 'deliver', ReturnType<typeof vi.fn>>;
let stored: object[];
let posts: FormData[];
/** Runs before a picture is stored. */
let onPost: () => unknown;
/** The live camera is still moving: the user's view is on its way back. */
let moving: boolean;
const closed = vi.fn();
const s = () => useEditorStore.getState();
const flush = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 80))));
const get = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const row = (n: number) => get(`render-batch-${n}`)!;
const button = (label: string, within: ParentNode = host) => [...within.querySelectorAll('button')].find((b) => b.textContent!.trim().startsWith(label));
const click = async (element: Element | undefined | null) => {
  expect(element).toBeTruthy();
  act(() => (element as HTMLElement).click());
  await flush();
};
const question = () => host.querySelector('[role="alertdialog"]');
const done = async (outcome: RenderOutcome = { status: 'done', samples: 1, seconds: 1, denoised: true }) => {
  act(() => sessions.at(-1)!.finish(outcome));
  await flush();
};

async function mount({ pro = true as boolean | null, project = { id: 'p1', name: 'Yılmaz evi' } as object | null, homeId = 'h1' as string | null, saved = 0 } = {}) {
  qc.setQueryData(meQueryKey, { entitlements: { proTools: pro } });
  qc.setQueryData(['room', 'r'], { homeId });
  if (homeId) qc.setQueryData(homeKey(homeId), { id: homeId, project });
  stored = Array.from({ length: saved }, (_, i) => ({ id: `s${i}` }));
  router = createMemoryRouter([
    { path: '/editor/d1', element: <><RenderView onClose={closed} services={services} /><LeaveGuard /></> },
    { path: '*', element: <p>elsewhere</p> },
  ], { initialEntries: ['/editor/d1'] });
  act(() => root.render(<QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>));
  await flush();
}
const openPanel = () => click(get('render-batch-open'));
const start = async () => {
  await openPanel();
  await click(get('render-batch-start'));
};

beforeEach(() => {
  localStorage.clear();
  sessions = [];
  posts = [];
  onPost = () => undefined;
  closed.mockReset();
  moving = false;
  vi.mocked(api).mockReset().mockImplementation((async (path: string, init?: { method?: string; body?: FormData }) => {
    if (path !== '/projects/p1/renders') throw new Error(path);
    if (init?.method !== 'POST') return stored;
    posts.push(init.body!);
    await onPost();
    stored = [...stored, { id: `n${stored.length}` }];
    return {};
  }) as never);
  useAuthStore.setState({ principal: { id: 'u', email: 'u@test.local', role: 'END_USER' } });
  useRenderUi.setState({ gpuLost: false, batchPending: 0 });
  useEditorStore.setState({
    designId: 'd1', roomId: 'r', name: 'Salon', room, scene: { ...emptyScene('r'), cameras: CAMERAS }, aiPreview: null, aiPhase: 'idle', readOnly: false, dirty: false, products: {},
    projectRendersEnabled: true, savedCamerasEnabled: true, cameraMode: 'ORBIT', autosaveHold: 0, inspect: null, cameraRestore: null,
  });
  unregister = registerSavedCameraSource(() => {
    if (moving) return null;
    const pose = s().cameraRestore?.pose;
    return pose ? { ...POSE, ...pose, mode: s().cameraMode as 'ORBIT' } : POSE;
  });
  services = {
    capability: async () => ({ ok: true }),
    prepare: vi.fn(() => ({ ok: true, scene: {}, camera: {}, report: { estimatedLights: 0, dark: true, unsupported: [], unknownExposureOpenings: [] }, width: 2400, height: 1500, release: vi.fn(), frameLoop: { pause: vi.fn(), resume: vi.fn() } }) as unknown as PrepareResult),
    start: vi.fn((_prepared: unknown, report: (p: RenderProgress) => void): RenderHandle => {
      let finish!: (o: RenderOutcome) => void;
      const ended = new Promise<RenderOutcome>((resolve) => (finish = resolve));
      const cancel = vi.fn(async () => finish({ status: 'cancelled' }));
      sessions.push({ finish, cancel });
      const progress: RenderProgress = { phase: 'accumulating', samples: 4, targetSamples: 400, seconds: 1, timeCapSeconds: 60, remainingSeconds: 50, fraction: 0.42, waiting: false, previewVersion: 1, denoise: 'pending' };
      setTimeout(() => act(() => report(progress)));
      return { done: ended, cancel, stop: vi.fn(), progress: () => progress, rgba: () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 }), png: async () => new Blob(), exposureInfo: () => null } as unknown as RenderHandle;
    }),
    deliver: vi.fn(async () => undefined),
    restoreCamera: async () => ({ ok: true, aspect: 1.6 }),
    encodeJpeg: async () => ({ jpeg: new Blob(['x'], { type: 'image/jpeg' }), preview: document.createElement('canvas') }),
  } as never;
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  act(() => root.unmount());
  await flush();
  unregister();
  qc.clear();
  host.remove();
});

describe('where the batch is offered', () => {
  it('beside the camera choice, for the own design of a Pro account when the server stores renders', async () => {
    await mount();
    expect(get('render-batch-open')!.textContent).toBe('render.batch.open');
  });
  it.each([
    ['the server does not store renders', { projectRendersEnabled: false }],
    ['the design is only to look at', { readOnly: true }],
    ['an AI proposal is open', { aiPhase: 'pending' as const }],
    ['no camera can be rendered', { scene: { ...emptyScene('r'), cameras: [CAMERAS[3]!] } }],
  ])('not when %s: the view is as it was', async (_name, patch) => {
    useEditorStore.setState(patch);
    await mount();
    expect(get('render-batch-open')).toBeNull();
    expect(sessions).toHaveLength(1); // the single render started as always
  });
  it.each([false, null])('not without the Pro tools (%s)', async (pro) => {
    await mount({ pro });
    expect(get('render-batch-open')).toBeNull();
  });
});

describe('choosing', () => {
  it('drops the single render, lists all cameras, and says why one cannot be used', async () => {
    await mount();
    await openPanel();
    expect(sessions[0]!.cancel).toHaveBeenCalledTimes(1);
    const boxes = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes.map((b) => [b.checked, b.disabled])).toEqual([[true, false], [true, false], [false, true], [false, true]]);
    expect(boxes[2]!.closest('label')!.textContent).toContain('render.batch.cameraOutside');
    expect(boxes[3]!.closest('label')!.textContent).toContain('render.batch.cameraOtherView');
    expect(host.textContent).toContain('Yılmaz evi');
    expect(get('render-batch-start')!.textContent).toContain('"count":2');
    await click(boxes[0]!);
    expect(get('render-batch-start')!.textContent).toContain('"count":1');
    await click(boxes[1]!);
    expect(get('render-batch-start')).toHaveProperty('disabled', true);
  });
  it('the way back leads to the choices, and no render starts by itself', async () => {
    await mount();
    await openPanel();
    await click(button('render.batch.back'));
    expect(get('render-batch-panel')).toBeNull();
    expect(get('render-idle')).not.toBeNull();
    expect(sessions).toHaveLength(1);
    await click(button('render.batch.single'));
    expect(sessions).toHaveLength(2);
  });
  it.each([['h1', 'noProjectHow'], [null, 'noHomeHow']] as const)('without a project it says how to get one (home %s)', async (homeId, key) => {
    await mount({ project: null, homeId });
    await openPanel();
    expect(get('render-batch-no-project')!.textContent).toContain(`render.batch.${key}`);
    expect(host.querySelector('a')!.getAttribute('href')).toBe('/projects');
    expect(get('render-batch-start')).toBeNull();
  });
  it('more cameras than free places in the project cannot start', async () => {
    await mount({ saved: 99 });
    await openPanel();
    expect(host.textContent).toContain('render.batch.full{"max":100,"count":1}');
    expect(get('render-batch-start')).toHaveProperty('disabled', true);
    await click(host.querySelector('input[type="checkbox"]'));
    expect(get('render-batch-start')).toHaveProperty('disabled', false);
  });
  it('after a lost GPU it asks for a reload instead', async () => {
    await mount();
    act(() => useRenderUi.getState().markGpuLost());
    await openPanel();
    expect(button('render.batch.reload')).toBeTruthy();
    expect(get('render-batch-start')).toBeNull();
  });
});

describe('saving the design first', () => {
  it('unsaved work is saved before the first camera', async () => {
    const save = vi.fn(async () => (useEditorStore.setState({ dirty: false }), null));
    await mount();
    useEditorStore.setState({ dirty: true, flushDesignSave: save });
    await start();
    expect(save).toHaveBeenCalledTimes(1);
    expect(sessions).toHaveLength(2);
  });
  // The page answers with the text it shows; the hook under this test gives the key for it.
  it.each([['Kaydedilemedi', false], ['apiErrors.QUOTA_EXCEEDED', true]])('a refused save starts nothing (%s)', async (refusal, plans) => {
    await mount();
    useEditorStore.setState({ dirty: true, flushDesignSave: async () => refusal });
    await start();
    expect(host.querySelector('[role="alert"]')!.textContent).toContain(refusal);
    expect(host.querySelector('a[href="/plans"]') !== null).toBe(plans);
    expect(sessions).toHaveLength(1);
    expect(s().autosaveHold).toBe(0);
  });
});

describe('running', () => {
  it('renders and stores one camera after the other, with the look of the Render view, then links to the project', async () => {
    await mount();
    await start();
    expect(row(0).dataset.state).toBe('rendering');
    expect(row(0).textContent).toContain('render.batch.percent{"percent":42}');
    expect(row(1).dataset.state).toBe('waiting');
    expect(get('render-batch-count')!.textContent).toBe('0 / 2');
    expect([s().autosaveHold, useRenderUi.getState().batchPending]).toEqual([1, 2]);
    await done();
    expect(row(0).dataset.state).toBe('saved');
    expect(row(0).querySelector('canvas')).not.toBeNull();
    expect(row(0).textContent).toContain('render.notes.dark');
    await done();
    expect(posts.map((p) => ['designId', 'position', 'name'].map((k) => p.get(k)))).toEqual([['d1', '0', 'Kamera 1'], ['d1', '1', 'Kamera 2']]);
    expect(posts[0]!.get('batchId')).toBe(posts[1]!.get('batchId'));
    expect((posts[0]!.get('image') as File).type).toBe('image/jpeg');
    expect(get('render-batch-status')!.textContent).toBe('render.batch.status.finished{"saved":2,"count":2}');
    expect(host.querySelector('a[href="/projects/p1"]')).not.toBeNull();
    expect(qc.getQueryData(projectRendersKey('p1'))).toHaveLength(2);
    expect([s().autosaveHold, useRenderUi.getState().batchPending]).toEqual([0, 0]);
    await click(row(0).querySelector('button'));
    expect(services.deliver).toHaveBeenCalledWith(expect.any(Blob), 'Salon Kamera 1', 'save');
    await click(button('render.batch.new'));
    expect(get('render-batch-start')).not.toBeNull();
  });
  it('Durdur and Devam et', async () => {
    await mount();
    await start();
    await click(button('render.stop'));
    expect(sessions[1]!.cancel).toHaveBeenCalled();
    expect(get('render-batch-status')!.textContent).toBe('render.batch.paused.user');
    expect(s().autosaveHold).toBe(0);
    await click(button('render.batch.resume'));
    expect(row(0).dataset.state).toBe('rendering');
    expect(s().autosaveHold).toBe(1);
  });
  it('a refused picture keeps "Yeniden dene" and "İndir", and is sent again with the same key', async () => {
    onPost = () => { throw new ApiError({ statusCode: 400, code: 'X', message: 'x' }); };
    await mount();
    await start();
    await done();
    expect(row(0).dataset.state).toBe('unsaved');
    expect(row(0).textContent).toContain('render.batch.problem.INVALID');
    onPost = () => undefined;
    await click(button('render.retry', row(0)));
    // Never beside a running camera: it is sent when that one is done.
    expect(row(0).dataset.state).toBe('waiting');
    await done();
    expect([row(0).dataset.state, row(1).dataset.state]).toEqual(['saved', 'saved']);
    expect(posts.map((p) => p.get('position'))).toEqual(['0', '1', '0']);
    expect(posts[2]!.get('batchId')).toBe(posts[0]!.get('batchId'));
  });
  it('keeps the screen on while it runs, asks again when the tab is back, and lets go at the end', async () => {
    const release = vi.fn(async () => undefined);
    const request = vi.fn(async () => ({ release }));
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } });
    try {
      await mount();
      await start();
      expect(request).toHaveBeenCalledTimes(1);
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      await flush();
      expect(request).toHaveBeenCalledTimes(2);
      await click(button('render.stop'));
      expect(release).toHaveBeenCalled();
      request.mockRejectedValue(new Error('refused'));
      await click(button('render.batch.resume'));
      expect(row(0).dataset.state).toBe('rendering');
    } finally {
      delete (navigator as { wakeLock?: unknown }).wakeLock;
    }
  });
});

describe('focus', () => {
  const focused = () => document.activeElement?.textContent;
  it('goes to the heading on opening and on starting, and from "Durdur" to "Devam et" and back', async () => {
    await mount();
    get('render-batch-open')!.focus();
    await openPanel();
    expect(focused()).toBe('render.batch.title');
    get('render-batch-start')!.focus();
    await click(get('render-batch-start'));
    expect(focused()).toBe('render.batch.title');
    button('render.stop')!.focus();
    moving = true;
    await click(button('render.stop'));
    expect(focused()).toBe('render.batch.resume');
    moving = false;
    await flush();
    expect(focused()).toBe('render.batch.resume');
    await click(button('render.batch.resume'));
    expect(focused()).toBe('render.stop');
  });
  it('goes to the heading when "Durdur" goes because the batch is done, and stays on another control', async () => {
    await mount();
    await start();
    button('render.stop')!.focus();
    await done();
    expect(focused()).toBe('render.stop');
    await done();
    expect(focused()).toBe('render.batch.title');
    await click(button('render.batch.new'));
    expect(focused()).toBe('render.batch.title');
    button('render.batch.back')!.focus();
    await click(get('render-batch-start'));
    await click(button('render.stop'));
    expect(focused()).toBe('render.batch.back');
  });
});

it('keeps the project of the start when the home loses it meanwhile', async () => {
  await mount();
  await start();
  await act(async () => void qc.setQueryData(homeKey('h1'), { id: 'h1', project: null }));
  await flush();
  expect(sessions[1]!.cancel).not.toHaveBeenCalled();
  expect(get('render-batch-no-project')).toBeNull();
  await done();
  await done();
  expect(posts).toHaveLength(2);
  expect(row(1).dataset.state).toBe('saved');
  await click(button('render.batch.new'));
  expect(get('render-batch-no-project')).not.toBeNull();
});

describe('leaving', () => {
  const unload = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  it.each([
    ['Kapat', () => host.querySelector<HTMLElement>('[aria-label="render.close"]')?.click() ?? button('render.close')!.click()],
    ['Escape', () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))],
  ])('%s asks first; staying keeps the batch, leaving drops it and gives everything back', async (_name, close) => {
    await mount();
    await start();
    act(close);
    expect(question()!.textContent).toContain('render.batch.leave.body{"count":2}');
    await click(question()!.querySelectorAll('button')[0]);
    expect(question()).toBeNull();
    expect(sessions[1]!.cancel).not.toHaveBeenCalled();
    act(close);
    await click(question()!.querySelectorAll('button')[1]);
    expect(sessions[1]!.cancel).toHaveBeenCalled();
    expect(closed).toHaveBeenCalledTimes(1);
    expect([s().autosaveHold, useRenderUi.getState().batchPending]).toEqual([0, 0]);
    expect(s().cameraRestore!.pose.position).toEqual(POSE.position);
  });
  it('a new batch with pictures that are not stored: the question goes with its answer, and the answer counts once', async () => {
    onPost = () => { throw new ApiError({ statusCode: 400, code: 'X', message: 'x' }); };
    await mount();
    await start();
    await done();
    await done();
    const refetch = vi.spyOn(qc, 'invalidateQueries');
    await click(button('render.batch.new'));
    expect(question()!.textContent).toContain('"count":2');
    await click(question()!.querySelectorAll('button')[1]);
    expect(question()).toBeNull();
    expect(get('render-batch-start')).not.toBeNull();
    expect(refetch).toHaveBeenCalledTimes(1);
  });
  it.each([['render.close', 1], ['render.batch.back', 0]] as const)('%s: a second Escape or "back" waits until the view is back', async (label, closes) => {
    const escape = () => act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await mount();
    await start();
    act(() => (host.querySelector<HTMLElement>(`[aria-label="${label}"]`) ?? button(label))!.click());
    moving = true;
    await click(question()!.querySelectorAll('button')[1]);
    escape();
    act(() => button('render.batch.back')?.click());
    await flush();
    expect(closed).not.toHaveBeenCalled();
    expect(get('render-batch-panel')).not.toBeNull();
    expect(s().autosaveHold).toBe(1);
    moving = false;
    await flush();
    expect(s().autosaveHold).toBe(0);
    expect(closed).toHaveBeenCalledTimes(closes);
    expect(get('render-idle') !== null).toBe(closes === 0);
    escape();
    await flush();
    expect(closed).toHaveBeenCalledTimes(1);
  });
  it('Escape in the question answers "stay" and does not reach the view', async () => {
    await mount();
    await start();
    act(() => button('render.batch.back')!.click());
    act(() => void question()!.querySelector('button')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await flush();
    expect(question()).toBeNull();
    expect(closed).not.toHaveBeenCalled();
    expect(row(0).dataset.state).toBe('rendering');
  });
  it('a link or the back button asks, closing the tab too; without a batch neither does', async () => {
    await mount();
    expect(unload()).toBe(false);
    await start();
    expect(unload()).toBe(true);
    await act(async () => void router.navigate('/rooms'));
    expect(question()!.textContent).toContain('render.batch.leave.title');
    await click(question()!.querySelectorAll('button')[0]);
    expect(router.state.location.pathname).toBe('/editor/d1');
    await act(async () => void router.navigate('/rooms'));
    await click(question()!.querySelectorAll('button')[1]);
    expect(router.state.location.pathname).toBe('/rooms');
    expect(sessions[1]!.cancel).toHaveBeenCalled();
    expect(s().autosaveHold).toBe(0);
    expect(unload()).toBe(false);
  });
  it('unsaved work that cannot be saved and a running batch: one question names both', async () => {
    await mount();
    await start();
    useEditorStore.setState({ dirty: true, flushDesignSave: async () => 'Kaydedilemedi' });
    await act(async () => void router.navigate('/rooms'));
    await flush();
    expect(host.querySelectorAll('[role="alertdialog"]')).toHaveLength(1);
    expect(question()!.textContent).toContain('Kaydedilemedi');
    expect(question()!.textContent).toContain('render.batch.leave.also{"count":2}');
  });
  it('unsaved work that is saved leaves the question about the batch', async () => {
    await mount();
    await start();
    useEditorStore.setState({ dirty: true, flushDesignSave: async () => (useEditorStore.setState({ dirty: false }), null) });
    await act(async () => void router.navigate('/rooms'));
    await flush();
    expect(question()!.textContent).toContain('render.batch.leave.title');
  });
  it('the batch ends while the question is open: the page is left', async () => {
    await mount();
    await start();
    await done();
    await act(async () => void router.navigate('/rooms'));
    expect(question()).not.toBeNull();
    await done();
    expect(router.state.location.pathname).toBe('/rooms');
  });
});

it('a single render that loses the GPU marks the page', async () => {
  await mount();
  await done({ status: 'failed', reason: 'DEVICE_LOST', message: '' });
  expect(useRenderUi.getState().gpuLost).toBe(true);
});
