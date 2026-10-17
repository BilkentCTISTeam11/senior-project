// @vitest-environment jsdom
import { act } from 'react';
import i18next from 'i18next';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import type * as ApiClientModule from '../api/client';
import type * as ReactI18nextModule from 'react-i18next';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RoomDocumentSchema, emptyScene, retypeCapturedObject } from '@keyif/scene-schema';
import { ApiError } from '../api/client';
import { CapturedObjectToolbar } from './CapturedObjectToolbar';
import { useEditorStore } from './editor.store';
import { useToastStore } from '../components/ui/Toast';
import type { RoomView } from './editor.api';

const mocks = vi.hoisted(() => ({ api: vi.fn(), locale: 'en' }));
vi.mock('../api/client', async (original) => ({
  ...(await original<typeof ApiClientModule>()),
  api: mocks.api,
}));
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18nextModule>()),
  useTranslation: () => ({
    i18n: { language: mocks.locale },
    t: (key: string, args?: { count?: number; defaultValue?: string }) => {
      if (key.startsWith('apiErrors.'))
        return (
          ((mocks.locale === 'tr' ? tr : en).apiErrors as Record<string, string>)[
            key.slice('apiErrors.'.length)
          ] ??
          args?.defaultValue ??
          key
        );
      return `${key}${args?.count !== undefined ? ` (${args.count})` : ''}`;
    },
  }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'CAPTURE',
  originClass: 'A',
  floorPolygon: [
    [0, 0],
    [6, 0],
    [6, 5],
    [0, 5],
  ],
  ceilingHeight: 3,
  capturedObjects: [
    {
      id: 'scan',
      category: 'seating.sofa',
      width: 1,
      depth: 1,
      height: 1,
      position: { x: 2, y: 0, z: 2 },
      rotationY: 0,
    },
  ],
});
const view: RoomView = {
  id: 'room',
  name: 'R',
  source: 'CAPTURE',
  area: 30,
  ceilingHeight: 3,
  document: room,
  updatedAt: '2026-10-17T00:00:00Z',
  designCount: 3,
};
let qc: QueryClient;
let root: Root;
let container: HTMLDivElement;
const buttons = () => Array.from(document.querySelectorAll<HTMLButtonElement>('button'));
const button = (label: string) => buttons().find((b) => b.textContent === label)!;
const click = (label: string) =>
  act(() => {
    expect(button(label), label).toBeDefined();
    button(label).click();
  });
const choose = (key: string) =>
  act(() => document.querySelector<HTMLButtonElement>(`[data-capture-key="${key}"]`)!.click());
const flush = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
};
beforeEach(() => {
  mocks.locale = 'en';
  useToastStore.setState({ toasts: [] });
  mocks.api.mockReset();
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false })),
  );
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  qc.setQueryData(['room', 'room'], view);
  useEditorStore.getState().load({
    designId: 'design',
    roomId: 'room',
    name: 'D',
    version: 1,
    room,
    scene: emptyScene('room'),
    products: [],
  });
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null });
  useEditorStore.getState().selectCaptured('scan');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <QueryClientProvider client={qc}>
        <CapturedObjectToolbar />
      </QueryClientProvider>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  qc.clear();
  vi.unstubAllGlobals();
});
it('shows sections and selected type, filters Turkish-folded search, cancels without mutation', () => {
  mocks.locale = 'tr';
  click('editor.retype.changeType');
  expect(document.body.textContent).toContain('editor.retype.suggestions');
  expect(document.body.textContent).toContain('editor.retype.buildingParts');
  expect(button('Kanepe').getAttribute('aria-pressed')).toBe('true');
  expect(document.querySelector('[data-capture-key="unknown"]')).toBeNull();
  const input = document.querySelector('[role="dialog"] input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'kose');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(document.querySelector('[data-capture-key="seating.corner_sofa"]')?.textContent).toBe(
    'Köşe koltuk',
  );
  expect(document.querySelector('[data-capture-key^="openings."]')).toBeNull();
  expect(document.querySelector('[data-capture-key^="surfaces."]')).toBeNull();
  choose('structure.column');
  click('common.cancel');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(mocks.api).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(button('editor.retype.changeType'));
});
it('confirms count, focuses Cancel, applies server room/cache without adding undo history, and updates toolbar permissions', async () => {
  act(() => useEditorStore.getState().nudgeCaptured('scan', 0.05, 0));
  const before = useEditorStore.getState();
  const updated = {
    ...view,
    document: {
      ...room,
      capturedObjects: [retypeCapturedObject(room.capturedObjects[0]!, 'structure.column')],
    },
  };
  let resolve!: (value: RoomView) => void;
  mocks.api.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  click('editor.retype.changeType');
  const picker = document.querySelector('[role="dialog"]');
  choose('structure.column');
  click('editor.retype.change');
  expect(picker?.isConnected).toBe(false);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  const confirm = document.querySelector('[role="alertdialog"]')!;
  expect(confirm.getAttribute('aria-labelledby')).toBeTruthy();
  expect(confirm.getAttribute('aria-describedby')).toBeTruthy();
  expect(confirm.textContent).toContain('editor.retype.affectsDesigns (3)');
  expect(document.activeElement).toBe(button('common.cancel'));
  click('editor.retype.change');
  await flush();
  expect(button('editor.retype.change').disabled).toBe(true);
  expect(button('editor.retype.changeType').disabled).toBe(true);
  expect(useEditorStore.getState().room).toBe(before.room);
  await act(async () => resolve(updated));
  await flush();
  expect(mocks.api).toHaveBeenCalledWith('/rooms/room/captured-objects/scan', {
    method: 'PATCH',
    body: { category: 'structure.column' },
  });
  expect(qc.getQueryData(['room', 'room'])).toEqual(updated);
  const after = useEditorStore.getState();
  expect(after.room).toEqual(updated.document);
  expect(after.past.length).toBe(before.past.length);
  expect(after.future.length).toBe(before.future.length);
  expect(after.selectedCapturedId).toBe('scan');
  expect(after.scene?.capturedEdits).toEqual(before.scene?.capturedEdits);
  expect(after.validation).not.toBe(before.validation);
  expect(button('editor.replaceCaptured')).toBeUndefined();
  expect(button('editor.nudge.xPlus')).toBeUndefined();
  expect(document.activeElement).toBe(button('editor.retype.changeType'));
});
it('Escape cancels confirmation and returns focus without routing editor shortcuts', () => {
  click('editor.retype.changeType');
  choose('structure.column');
  click('editor.retype.change');
  act(() =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    ),
  );
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(document.activeElement).toBe(button('editor.retype.changeType'));
  expect(mocks.api).not.toHaveBeenCalled();
});
it('reloads room/cache on 409, retains undo history and shows existing toast', async () => {
  const refreshed = {
    ...view,
    document: {
      ...room,
      capturedObjects: [{ ...room.capturedObjects[0]!, category: 'structure.beam' }],
    },
  };
  mocks.api
    .mockRejectedValueOnce(
      new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'Reload room' }),
    )
    .mockResolvedValueOnce(refreshed);
  click('editor.retype.changeType');
  choose('structure.column');
  click('editor.retype.change');
  click('editor.retype.change');
  await flush();
  expect(mocks.api).toHaveBeenLastCalledWith('/rooms/room');
  expect(qc.getQueryData(['room', 'room'])).toEqual(refreshed);
  expect(useEditorStore.getState().room).toEqual(refreshed.document);
  expect(useEditorStore.getState().past).toHaveLength(0);
  expect(
    useToastStore.getState().toasts.some((toast) => toast.message === en.apiErrors.ROOM_CHANGED),
  ).toBe(true);
});
it('hides the action for opening/surface scans and walkthrough; keeps selection only while visible after setRoom', () => {
  for (const category of ['openings.door', 'surfaces.floor']) {
    act(() =>
      useEditorStore
        .getState()
        .setRoom({ ...room, capturedObjects: [{ ...room.capturedObjects[0]!, category }] }),
    );
    expect(button('editor.retype.changeType')).toBeUndefined();
  }
  act(() => useEditorStore.getState().setRoom(room));
  act(() => useEditorStore.setState({ cameraMode: 'WALKTHROUGH' }));
  expect(button('editor.retype.changeType')).toBeUndefined();
  act(() =>
    useEditorStore
      .getState()
      .setRoom({ ...room, capturedObjects: [{ ...room.capturedObjects[0]!, visible: false }] }),
  );
  expect(useEditorStore.getState().selectedCapturedId).toBeNull();
});

it('uses the room design count in real TR/EN singular and plural messages', async () => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: 'en', resources: { en: { translation: en }, tr: { translation: tr } } });
  expect(i18n.t('editor.retype.affectsDesigns', { count: 1 })).toBe(
    'This changes the 1 design of this room.',
  );
  expect(i18n.t('editor.retype.affectsDesigns', { count: 3 })).toBe(
    'This changes all 3 designs of this room.',
  );
  await i18n.changeLanguage('tr');
  expect(i18n.t('editor.retype.affectsDesigns', { count: 3 })).toBe(
    'Bu, odanın 3 tasarımını değiştirir.',
  );
});

it.each([false, true])(
  'shows one Turkish conflict toast even when room refetch fails=%s',
  async (fails) => {
    mocks.locale = 'tr';
    mocks.api.mockRejectedValueOnce(
      new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'Server English' }),
    );
    if (fails) mocks.api.mockRejectedValueOnce(new Error('Refetch failed'));
    else mocks.api.mockResolvedValueOnce(view);
    click('editor.retype.changeType');
    choose('structure.column');
    click('editor.retype.change');
    click('editor.retype.change');
    await flush();
    expect(mocks.api).toHaveBeenLastCalledWith('/rooms/room');
    expect(useToastStore.getState().toasts.map((toast) => toast.message)).toEqual([
      'Oda başka yerde değişti; güncel hali yüklendi, tekrar dene.',
    ]);
  },
);
it.each(['RETYPE_KEY_INVALID', 'RETYPE_ANCHOR', 'CAPTURED_NOT_FOUND'] as const)(
  'localizes %s without showing the server message',
  async (code) => {
    mocks.locale = 'tr';
    mocks.api.mockRejectedValueOnce(
      new ApiError({
        statusCode: code === 'CAPTURED_NOT_FOUND' ? 404 : 400,
        code,
        message: 'Server English',
      }),
    );
    click('editor.retype.changeType');
    choose('structure.column');
    click('editor.retype.change');
    click('editor.retype.change');
    await flush();
    expect(useToastStore.getState().toasts.map((toast) => toast.message)).toEqual([
      tr.apiErrors[code],
    ]);
  },
);
it('keeps move controls when an implicit FLOOR anchor is allowed by a new WALL-default key', async () => {
  const updated = {
    ...view,
    document: {
      ...room,
      capturedObjects: [retypeCapturedObject(room.capturedObjects[0]!, 'climate.air_conditioner')],
    },
  };
  mocks.api.mockResolvedValueOnce(updated);
  click('editor.retype.changeType');
  const input = document.querySelector('[role="dialog"] input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      'air conditioner',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  choose('climate.air_conditioner');
  click('editor.retype.change');
  click('editor.retype.change');
  await flush();
  expect(useEditorStore.getState().room?.capturedObjects[0]?.anchor).toBe('FLOOR');
  expect(button('editor.nudge.xPlus')).toBeDefined();
  expect(button('editor.replaceCaptured')).toBeDefined();
});
it('does not repeat a suggested building part in Building parts', () => {
  act(() =>
    useEditorStore.getState().setRoom({
      ...room,
      capturedObjects: [{ ...room.capturedObjects[0]!, category: 'structure.column' }],
    }),
  );
  click('editor.retype.changeType');
  const rows = Array.from(document.querySelectorAll('[data-capture-key]')).map((row) =>
    row.getAttribute('data-capture-key'),
  );
  expect(rows).toContain('structure.wall');
  expect(new Set(rows).size).toBe(rows.length);
});
