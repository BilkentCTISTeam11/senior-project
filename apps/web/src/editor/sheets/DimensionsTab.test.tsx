// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as ApiClient from '../../api/client';
import type * as ReactI18next from 'react-i18next';
import { ApiError, api } from '../../api/client';
import { type RoomView } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { DimensionsTab } from './DimensionsTab';

vi.mock('../../api/client', async (original) => ({
  ...await original<typeof ApiClient>(), api: vi.fn(),
}));
vi.mock('react-i18next', async (original) => ({
  ...await original<typeof ReactI18next>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const saved: RoomView = {
  designCount: 1,
  id: 'r1', name: 'Old name', source: 'CONFIGURATOR_RECT', area: 12, ceilingHeight: 2.7,
  updatedAt: '2026-10-09T00:00:00Z', document: {
    schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C',
    floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 2.7,
    openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  },
};
let root: Root;
let container: HTMLDivElement;
let qc: QueryClient;
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
const nameInput = () => container.querySelector<HTMLInputElement>('input[maxlength="80"]')!;
const save = async () => {
  act(() => [...container.querySelectorAll('button')].find((b) => b.textContent === 'editor.applyDimensions')!.click());
  await flush();
};
beforeEach(() => {
  vi.mocked(api).mockReset().mockResolvedValue({ ...saved, name: 'External name' });
  useEditorStore.setState({ roomId: saved.id, room: saved.document, dirty: false });
  qc = new QueryClient();
  qc.setQueryData(['room', saved.id], saved);
  container = document.createElement('div');
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
    root.render(<QueryClientProvider client={qc}><DimensionsTab /></QueryClientProvider>);
  });
});
afterEach(() => {
  act(() => root.unmount());
  qc.clear();
  document.body.innerHTML = '';
});

it('follows an external cache rename and does not send an untouched name on dimensions save', async () => {
  expect(nameInput().value).toBe(saved.name);
  act(() => qc.setQueryData(['room', saved.id], { ...saved, name: 'External name' }));
  await flush();
  expect(nameInput().value).toBe('External name');
  await save();
  expect(api).toHaveBeenCalledTimes(1);
  const [path, options] = vi.mocked(api).mock.calls[0]!;
  expect(path).toBe('/rooms/r1');
  expect(options?.method).toBe('PATCH');
  expect(options?.body).toMatchObject({ ceilingHeight: 2.7, floorPolygon: saved.document.floorPolygon });
  expect((options?.body as { name?: string }).name).toBeUndefined();
});

it('sends a trimmed new name only after the field is edited, preserving the draft across a cache rename', async () => {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput(), '  Edited name  ');
    nameInput().dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => qc.setQueryData(['room', saved.id], { ...saved, name: 'External name' }));
  await flush();
  expect(nameInput().value).toBe('  Edited name  ');
  await save();
  expect(vi.mocked(api).mock.calls[0]![1]?.body).toMatchObject({ name: 'Edited name' });
});

it('clears a saved name draft so a later cache rename survives the next dimensions save', async () => {
  vi.mocked(api).mockResolvedValueOnce({ ...saved, name: 'Edited name' });
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput(), '  Edited name  ');
    nameInput().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await save();
  expect(vi.mocked(api).mock.calls[0]![1]?.body).toMatchObject({ name: 'Edited name' });
  expect(nameInput().value).toBe('Edited name');
  act(() => qc.setQueryData(['room', saved.id], { ...saved, name: 'External name' }));
  await flush();
  expect(nameInput().value).toBe('External name');
  await save();
  expect(api).toHaveBeenCalledTimes(2);
  const body = vi.mocked(api).mock.calls[1]![1]?.body as { name?: string; ceilingHeight?: number };
  expect(body.name).toBeUndefined();
  expect(body.ceilingHeight).toBe(2.7);
  expect(qc.getQueryData<RoomView>(['room', saved.id])!.name).toBe('External name');
});

it('409 refreshes the room and send-time revision while keeping entered values for retry', async () => {
  const changed = { ...saved, updatedAt: '2026-10-18T00:00:00Z', document: { ...saved.document, ceilingHeight: 3 } };
  vi.mocked(api).mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'changed' })).mockResolvedValueOnce(changed).mockResolvedValueOnce(changed);
  const input = container.querySelector<HTMLInputElement>('input[type="number"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '450');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await save();
  expect(container.textContent).toContain('apiErrors.ROOM_CHANGED');
  expect(input.value).toBe('450');
  expect(useEditorStore.getState().room!.ceilingHeight).toBe(3);
  expect(qc.getQueryData<RoomView>(['room', saved.id])!.updatedAt).toBe(changed.updatedAt);
  await save();
  expect(vi.mocked(api).mock.calls[2]![1]?.body).toMatchObject({ baseUpdatedAt: changed.updatedAt });
});

const rectangle = [[0, 0], [4, 0], [4, 3], [0, 3]] as [number, number][];
const freeForm = [[0, 0], [4, 0], [3, 3], [0, 3]] as [number, number][];
it.each([[rectangle, freeForm], [freeForm, rectangle], [freeForm, [...freeForm, [-1, 1]] as [number, number][]]])(
  '409 resets fields when shape type or wall count changes (%j → %j)', async (oldPolygon, newPolygon) => {
    act(() => root.unmount());
    const original = { ...saved, document: { ...saved.document, floorPolygon: oldPolygon } };
    act(() => useEditorStore.setState({ room: original.document }));
    qc.setQueryData(['room', saved.id], original);
    act(() => { root = createRoot(container); root.render(<QueryClientProvider client={qc}><DimensionsTab /></QueryClientProvider>); });
    const numbers = container.querySelectorAll<HTMLInputElement>('input[type="number"]');
    const ceiling = numbers[numbers.length - 1]!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(ceiling, '345');
      ceiling.dispatchEvent(new Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput(), 'My draft name');
      nameInput().dispatchEvent(new Event('input', { bubbles: true }));
    });
    const fresh = { ...saved, name: 'Refreshed name', document: { ...saved.document, floorPolygon: newPolygon, ceilingHeight: 2.9 }, updatedAt: 'new' };
    vi.mocked(api).mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'changed' })).mockResolvedValueOnce(fresh).mockResolvedValueOnce(fresh);
    await save();
    expect(container.textContent).toContain('editor.roomFieldsReset');
    expect(nameInput().value).toBe('Refreshed name');
    const refreshedNumbers = container.querySelectorAll<HTMLInputElement>('input[type="number"]');
    expect(refreshedNumbers[refreshedNumbers.length - 1]!.value).toBe('290');
    await save();
    expect(vi.mocked(api).mock.calls[2]![1]?.body).toMatchObject({ baseUpdatedAt: 'new', floorPolygon: newPolygon, ceilingHeight: 2.9 });
  },
);
it('a failed conflict refresh keeps drafts but asks for a reload without claiming refresh success', async () => {
  vi.mocked(api).mockRejectedValueOnce(new ApiError({ statusCode: 409, code: 'ROOM_CHANGED', message: 'changed' })).mockRejectedValueOnce(Error('offline'));
  await save();
  expect(container.textContent).toContain('apiErrors.CONFLICT');
  expect(container.textContent).toContain('editor.conflictReloadHint');
  expect(container.textContent).not.toContain('apiErrors.ROOM_CHANGED');
});
