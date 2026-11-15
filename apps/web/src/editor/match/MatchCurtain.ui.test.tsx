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

/** M9-7b S1c (owner Q1 (c)): "Arkasında pencere ya da balkon kapısı var mı?" in the review sheet. */
const mocks = vi.hoisted(() => ({ patch: vi.fn(), fetchProducts: vi.fn() }));
vi.mock('./match.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), patchMatchDecisions: mocks.patch }));
vi.mock('../editor.api', async (orig) => ({ ...(await orig<Record<string, unknown>>()), fetchProductsBatch: mocks.fetchProducts }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let i18n: I18n;
const qa = (sel: string, scope: ParentNode = host) => [...scope.querySelectorAll<HTMLElement>(sel)];
const state = () => useEditorStore.getState();
const rowOf = (id: string) => qa('[data-testid="match-row"]').find((r) => r.getAttribute('data-captured-id') === id) ?? null;
const click = (el: Element | null | undefined) => act(() => (el as HTMLElement).click());
const byText = (scope: ParentNode, text: string) => qa('button', scope).find((b) => b.textContent?.trim() === text);

const k1 = obj('k1', 'textiles.curtain', 2.2, 0.075, { anchor: 'WALL', width: 1, depth: 0.15, height: 2.4, position: { x: 1, y: 0, z: 0.075 } });
const k2 = obj('k2', 'textiles.curtain', 2.4, 0.075, { anchor: 'WALL', width: 0.5, depth: 0.15, height: 2.4, position: { x: 2.4, y: 0, z: 0.075 } });
// The slug is deliberately NOT a curtain category: the editor's validator needs a curtain rail (and a rail needs a window or door) for a real curtain, see the last test.
const curtain = product('perde', { name: 'Perde Alfa', categorySlug: 'dekor-perde', anchorType: 'WALL', allowedAnchors: ['WALL'], width: 1.6, depth: 0.1, height: 2.4 });
const question = entry('k1', {
  kind: 'question', tier: 'KEEP', approximate: true, groupId: 'g', reasonCode: 'CURTAIN_BEHIND', reasonTr: 'Bu perdenin arkasında pencere ya da balkon kapısı var mı?',
  question: { key: 'curtain-behind', options: ['window', 'balcony-door', 'none'] }, candidates: [cand('perde')], place: { x: 1.9, z: 0.075, width: 1.9, members: ['k1', 'k2'] },
});
const follower = entry('k2', { ...question, mergedInto: 'k1', place: null });

function boot(locale: 'tr' | 'en' = 'tr') {
  state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: scanRoom([k1, k2]), scene: emptyScene('room'), products: [curtain] });
  useEditorStore.setState({ placementLimit: null, sheet: 'match', cameraMode: 'ORBIT' });
  useMatchStore.getState().reset('room', 'd');
  useMatchStore.setState({ proposal: proposalOf([question, follower]), runId: 'r1', status: 'READY', stale: false, disabled: false });
  act(() => root.render(<QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={i18n}><MatchSheet onClose={() => state().openSheet(null)} /></I18nextProvider></QueryClientProvider>));
  void locale;
}
/** The review state of the open design, as the store holds it (the queue sends it to the API afterwards). */
const decisions = () => Object.entries(useMatchStore.getState().design?.entries ?? {}).map(([capturedId, e]) => ({ capturedId, state: e.state, ...(e.answer ? { answer: e.answer } : {}) }));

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

describe('the curtain question row', () => {
  it('one row for the wall: the question, three answers, no candidates yet, and the follower box folded into it', () => {
    boot();
    expect(qa('[data-testid="match-row"]')).toHaveLength(1);
    const row = rowOf('k1')!;
    expect(row.getAttribute('data-row-kind')).toBe('question');
    expect(row.getAttribute('data-row-state')).toBe('open');
    expect(row.querySelector('h3')!.textContent).toBe('Arkasında pencere ya da balkon kapısı var mı?');
    expect(qa('[data-answer]', row).map((b) => b.getAttribute('data-answer'))).toEqual(['window', 'balcony-door', 'none']);
    expect(qa('[data-answer]', row).map((b) => b.textContent)).toEqual(['Evet, pencere', 'Evet, balkon kapısı', 'Hayır, kutu kalsın']);
    expect(qa('[data-testid="match-candidate"]', row)).toHaveLength(0);
    expect(row.textContent).toContain('Evet derseniz perde');
    expect(host.querySelector('[data-testid="match-summary"]')!.textContent).toMatch(/^1 öneri sizi bekliyor/);
  });

  it('"yes: window" stores the answer per design, changes nothing in the room or the scene, and offers the candidate (approximate); placing it hides the other box', () => {
    boot();
    const room = JSON.stringify(state().room);
    const scene = JSON.stringify(state().scene);
    click(rowOf('k1')!.querySelector('[data-answer="window"]'));
    expect(decisions()).toEqual([{ capturedId: 'k1', state: 'answered', answer: 'window' }]);
    expect(JSON.stringify(state().room)).toBe(room);
    expect(JSON.stringify(state().scene)).toBe(scene);
    const row = rowOf('k1')!;
    expect(row.getAttribute('data-row-state')).toBe('answered');
    const candidates = qa('[data-testid="match-candidate"]', row);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.textContent).toContain('Perde Alfa');
    expect(candidates[0]!.textContent).toContain('Yaklaşık');
    // Never placed by "Tümünü yerleştir" (it is a question, not a choice).
    expect((host.querySelector('[data-testid="match-place-all"]') as HTMLButtonElement).disabled).toBe(true);
    click(byText(candidates[0]!, 'Yerleştir'));
    expect(rowOf('k1')!.getAttribute('data-row-state')).toBe('reviewed');
    expect(state().scene!.items).toHaveLength(1);
    const item = state().scene!.items[0]!;
    expect(item).toMatchObject({ origin: 'MATCH', anchor: 'WALL', productId: 'perde' });
    expect(item.position.x).toBeCloseTo(1.9, 6); // the boxes' span centre, not a window that was never added
    expect(state().scene!.capturedEdits!.find((e) => e.capturedId === 'k2')).toMatchObject({ hidden: true, hiddenByItemId: item.id });
    expect(state().room!.openings).toEqual([]);
  });

  it('"yes: balcony door" does the same with its own answer', () => {
    boot();
    click(rowOf('k1')!.querySelector('[data-answer="balcony-door"]'));
    expect(decisions()).toEqual([{ capturedId: 'k1', state: 'answered', answer: 'balcony-door' }]);
    expect(qa('[data-testid="match-candidate"]', rowOf('k1')!)).toHaveLength(1);
  });

  it('"no" closes the row: no candidates, the boxes stay, the answer is shown and can be changed', () => {
    boot();
    click(rowOf('k1')!.querySelector('[data-answer="none"]'));
    expect(decisions()).toEqual([{ capturedId: 'k1', state: 'answered', answer: 'none' }]);
    const row = rowOf('k1')!;
    expect(row.getAttribute('data-row-state')).toBe('answered');
    expect(qa('[data-testid="match-candidate"]', row)).toHaveLength(0);
    expect(row.textContent).toContain('Yanıtınız: Hayır, kutu kalsın');
    expect(state().scene!.items).toHaveLength(0);
    expect(state().scene!.capturedEdits ?? []).toEqual([]);
    expect(host.querySelector('[data-testid="match-summary"]')!.textContent).toMatch(/^Bekleyen öneri yok/);
    click(byText(row, 'Yanıtı değiştir'));
    expect(rowOf('k1')!.getAttribute('data-row-state')).toBe('open');
  });

  it('an answer that is not one of the question\'s options is not sent', () => {
    boot();
    act(() => { void import('./matchActions').then((m) => m.answerQuestion({ ...rowOfModel(), entry: question } as never, 'maybe')); });
    expect(decisions()).toEqual([]);
  });

  it('English copy', async () => {
    i18n = await testI18n('en');
    boot('en');
    const row = rowOf('k1')!;
    expect(row.querySelector('h3')!.textContent).toBe('Is there a window or a balcony door behind it?');
    expect(qa('[data-answer]', row).map((b) => b.textContent)).toEqual(['Yes, a window', 'Yes, a balcony door', 'No, keep the box']);
  });
});

// FINDING (reported with S1c): a catalogue curtain (slug `perde`) is a BLOCK in the editor's validator (`CURTAIN_NOT_ON_RAIL`) wherever no curtain rail hangs, and a rail
// belongs to a window or door. "Yes" adds no opening to the room (owner decision), so the placement of a real curtain at the box is refused with the usual note until
// the decision on adding the opening (Q1d) or on relaxing that rule is taken. The question and its stored answer work either way.
describe('a real curtain product without a rail (documented limit)', () => {
  it('is refused with the standard note: nothing is placed, the row keeps the answer', () => {
    state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: scanRoom([k1, k2]), scene: emptyScene('room'), products: [{ ...curtain, categorySlug: 'perde' }] });
    useEditorStore.setState({ placementLimit: null, sheet: 'match', cameraMode: 'ORBIT' });
    useMatchStore.getState().reset('room', 'd');
    useMatchStore.setState({ proposal: proposalOf([question, follower]), runId: 'r1', status: 'READY', stale: false, disabled: false });
    act(() => root.render(<QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={i18n}><MatchSheet onClose={() => state().openSheet(null)} /></I18nextProvider></QueryClientProvider>));
    click(rowOf('k1')!.querySelector('[data-answer="window"]'));
    click(byText(qa('[data-testid="match-candidate"]', rowOf('k1')!)[0]!, 'Yerleştir'));
    expect(state().scene!.items).toHaveLength(0);
    expect(rowOf('k1')!.textContent).toContain('Yerleştirilemedi');
    expect(rowOf('k1')!.getAttribute('data-row-state')).toBe('answered');
  });
});

const rowOfModel = () => ({ key: 'e:k1', entries: [question, follower], kind: 'question', state: 'open', itemIds: [] });
