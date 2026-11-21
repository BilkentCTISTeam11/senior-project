// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { testI18n } from '../test-i18n';
import { noticeDuration, PlacementNotice } from './PlacementNotice';
import { useEditorStore } from './editor.store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
async function render(lng: 'tr' | 'en' = 'tr') {
  const i18n = await testI18n(lng);
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <PlacementNotice />
      </I18nextProvider>,
    ),
  );
}

it('a family swap notice offers a one-tap undo that reverts the swap and withdraws the notice', async () => {
  const room: RoomDocument = {
    schemaVersion: 1,
    source: 'CONFIGURATOR_RECT',
    originClass: 'C',
    floorPolygon: rectangularRoomPolygon(4, 3),
    ceilingHeight: 2.7,
    openings: [],
    capturedObjects: [],
    raisedAreas: [],
    ceilingAreas: [],
  };
  const before = emptyScene('r');
  const after = { ...emptyScene('r'), walls: [] };
  useEditorStore.setState({
    scene: after,
    past: [before],
    future: [],
    room,
    products: {},
    placementNotice: 'editor.family.sizeBlocked',
  });
  await render();
  const undo = host.querySelector<HTMLElement>('[data-testid="placement-notice-undo"]')!;
  expect(undo.textContent).toBe('Geri al');
  expect(host.textContent).toContain('Bu seçenek buraya sığmıyor');
  await act(async () => undo.click());
  expect(useEditorStore.getState().scene).toBe(before);
  expect(useEditorStore.getState().placementNotice).toBeNull();
});

it('keeps family notices long enough to act on, and other notices short; no undo on other notices', async () => {
  expect(noticeDuration('editor.family.sizeChanged', 'x')).toBe(10000);
  expect(noticeDuration('editor.family.swapFailed', 'x')).toBe(6000);
  useEditorStore.setState({ placementNotice: 'editor.surface.noHost' });
  await render();
  expect(host.querySelector('[data-testid="placement-notice-undo"]')).toBeNull();
});

it('CV2-20: the "beam/optic removed" notice stays 10 s with the one-tap undo, in Turkish and English', async () => {
  expect(noticeDuration('editor.opticNotAccepted', 'x')).toBe(10000);
  useEditorStore.setState({ placementNotice: 'editor.opticNotAccepted' });
  await render();
  expect(host.textContent).toContain('Önceki ışın açısı/optik bu üründe kullanılamıyor; kaldırıldı.');
  expect(host.querySelector('[data-testid="placement-notice-undo"]')!.textContent).toBe('Geri al');
  await render('en');
  expect(host.textContent).toContain('The previous beam angle/optic is not available on this product; removed.');
  expect(host.querySelector('[data-testid="placement-notice-undo"]')!.textContent).toBe('Undo');
});

it('is announced in English too', async () => {
  useEditorStore.setState({ placementNotice: 'editor.family.sizeChanged' });
  await render('en');
  expect(host.textContent).toContain('Option switched');
  expect(host.querySelector('[data-testid="placement-notice-undo"]')!.textContent).toBe('Undo');
});

it('restarts the display timer when the same swap notice is raised again', async () => {
  vi.useFakeTimers();
  try {
    useEditorStore.setState({
      placementNotice: 'editor.family.sizeChanged',
      placementNoticeSeq: 1,
    });
    await render();
    await act(async () => vi.advanceTimersByTime(8000));
    expect(host.textContent).toContain('Seçenek değişti');
    // a second swap within the 10 s window raises the very same key: the timer starts again
    await act(async () =>
      useEditorStore.setState({
        placementNotice: 'editor.family.sizeChanged',
        placementNoticeSeq: 2,
      }),
    );
    await act(async () => vi.advanceTimersByTime(8000));
    expect(useEditorStore.getState().placementNotice).toBe('editor.family.sizeChanged');
    await act(async () => vi.advanceTimersByTime(2500));
    expect(useEditorStore.getState().placementNotice).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
