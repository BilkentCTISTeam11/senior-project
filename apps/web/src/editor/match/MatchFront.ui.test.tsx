// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { i18n as I18n } from 'i18next';
import { emptyScene } from '@keyif/scene-schema';
import { testI18n } from '../../test-i18n';
import { useEditorStore } from '../editor.store';
import { MatchSheet } from '../sheets/MatchSheet';
import { resetMatchQueueForTests, useMatchStore } from './match.store';
import { cand, entry, obj, product, proposalOf, scanRoom } from './matchTestKit';

/** M9-7a: the match sheet's front-direction behaviour (the size a row shows is the placed one). */
const mocks = vi.hoisted(() => ({ patch: vi.fn(), fetchProducts: vi.fn() }));
vi.mock('./match.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), patchMatchDecisions: mocks.patch }));
vi.mock('../editor.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), fetchProductsBatch: mocks.fetchProducts }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let i18n: I18n;
const qa = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const state = () => useEditorStore.getState();
const rowOf = (id: string) => qa('[data-testid="match-row"]').find((r) => r.getAttribute('data-captured-id') === id) ?? null;

function boot(boxes: ReturnType<typeof obj>[], entries: ReturnType<typeof entry>[], products: ReturnType<typeof product>[]) {
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: scanRoom(boxes), scene: emptyScene('room'), products });
  useEditorStore.setState({ placementLimit: null, sheet: 'match', cameraMode: 'ORBIT' });
  useMatchStore.getState().reset('room', 'd');
  useMatchStore.setState({ proposal: proposalOf(entries), runId: 'r1', status: 'READY', stale: false, disabled: false });
  act(() => root.render(<QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={i18n}><MatchSheet onClose={() => state().openSheet(null)} /></I18nextProvider></QueryClientProvider>));
}

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  i18n = await testI18n('tr');
  resetMatchQueueForTests();
  mocks.patch.mockReset().mockResolvedValue({ entries: {} });
  mocks.fetchProducts.mockReset().mockResolvedValue([]);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('M9-7a: the size a row shows is the product as it will be placed', () => {
  const fridgeBox = obj('f', 'appliances.refrigerator', 3, 0.35, { width: 0.6, depth: 0.7, height: 1.8, source: 'ROOMPLAN' });
  const coffeeBox = obj('t', 'tables.coffee', 3, 2, { width: 1.2, depth: 0.6, height: 0.45, source: 'ROOMPLAN' });
  const fridge = product('fridge', { name: 'Buzdolabı', categorySlug: 'buzdolabi', width: 0.7, depth: 0.6, height: 1.8 });
  const coffee = product('coffee', { name: 'Sehpa', categorySlug: 'sehpa', width: 0.6, depth: 1.2, height: 0.45 });

  it('a fronted candidate the matcher scored sideways shows the direct delta and "Sığmayabilir"; a front-less one keeps the matcher\'s numbers', () => {
    boot([fridgeBox, coffeeBox], [entry('f', { candidates: [cand('fridge', 0)] }), entry('t', { candidates: [cand('coffee', 0)] })], [fridge, coffee]);
    const fridgeRow = rowOf('f')!.textContent!;
    expect(fridgeRow).toContain('70×60×180 cm');
    expect(fridgeRow).toContain('10 cm büyük');
    expect(fridgeRow).toContain('Sığmayabilir');
    const coffeeRow = rowOf('t')!.textContent!;
    expect(coffeeRow).not.toContain('Sığmayabilir');
    expect(coffeeRow).not.toContain('cm büyük');
  });

  it('a near-square fronted candidate that passes direct shows the small direct delta and fits', () => {
    const box = obj('f', 'appliances.refrigerator', 3, 0.35, { width: 0.6, depth: 0.62, height: 1.8, source: 'ROOMPLAN' });
    const p = product('fr2', { name: 'Buzdolabı 2', categorySlug: 'buzdolabi', width: 0.62, depth: 0.6, height: 1.8 });
    boot([box], [entry('f', { candidates: [cand('fr2', 0)] })], [p]);
    const text = rowOf('f')!.textContent!;
    expect(text).toContain('2 cm büyük');
    expect(text).not.toContain('Sığmayabilir');
  });
});
