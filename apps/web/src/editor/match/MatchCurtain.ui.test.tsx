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
import { cand, entry, obj, product, proposalOf, scanRoom, scene as emptySceneOf } from './matchTestKit';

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
const curtain = product('perde', { name: 'Perde Alfa', categorySlug: 'perde', anchorType: 'WALL', allowedAnchors: ['WALL'], width: 1.6, depth: 0.1, height: 2.4 });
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
  // jsdom has no matchMedia: the sheet would count as a phone, whose collapsed stop shows compact rows. These specs drive the full rows (desktop); the phone is in MatchSheet.phone tests.
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} }));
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
    expect(row.textContent).toContain('Evet derseniz cevabınız kaydedilir');
    expect(host.querySelector('[data-testid="match-summary"]')!.textContent).toMatch(/^1 öneri sizi bekliyor/);
  });

  it('"yes: window" stores the answer per design, changes nothing in the room or the scene, and says what is needed (no curtain is offered, no dead-end placement)', () => {
    boot();
    const room = JSON.stringify(state().room);
    const scene = JSON.stringify(state().scene);
    click(rowOf('k1')!.querySelector('[data-answer="window"]'));
    expect(decisions()).toEqual([{ capturedId: 'k1', state: 'answered', answer: 'window' }]);
    expect(JSON.stringify(state().room)).toBe(room);
    expect(JSON.stringify(state().scene)).toBe(scene);
    const row = rowOf('k1')!;
    expect(row.getAttribute('data-row-state')).toBe('answered');
    expect(qa('[data-testid="match-candidate"]', row)).toHaveLength(0);
    expect(row.querySelector('[data-testid="match-curtain-needs"]')!.textContent).toBe('Perdeyi yerleştirmek için bu duvara pencere eklemen gerekiyor.');
    expect(row.textContent).not.toContain('Yerleştirilemedi');
    expect(host.querySelector('[data-testid="match-summary"]')!.textContent).toMatch(/^Bekleyen öneri yok/);
  });

  it('"yes: balcony door" does the same with its own answer and its own sentence', () => {
    boot();
    click(rowOf('k1')!.querySelector('[data-answer="balcony-door"]'));
    expect(decisions()).toEqual([{ capturedId: 'k1', state: 'answered', answer: 'balcony-door' }]);
    expect(rowOf('k1')!.querySelector('[data-testid="match-curtain-needs"]')!.textContent).toBe('Perdeyi yerleştirmek için bu duvara balkon kapısı eklemen gerekiyor.');
  });
  it('an answer stored for an entry that is no question any more (a later run bound the curtain) is ignored: the row is an ordinary open choice', () => {
    boot();
    const bound = entry('k1', { place: { x: 1.9, z: 0.075, width: 1.9, members: ['k1', 'k2'] }, candidates: [cand('perde')] });
    act(() => useMatchStore.setState({ proposal: proposalOf([bound, { ...bound, capturedId: 'k2', mergedInto: 'k1', place: null }]), design: { entries: { k1: { state: 'answered', answer: 'none', at: 't' } } } }));
    expect(rowOf('k1')!.getAttribute('data-row-state')).toBe('open');
    expect(rowOf('k1')!.getAttribute('data-row-kind')).toBe('choose');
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

  it('"Yanıtı değiştir" shows no box: a member the user hid stays hidden (review H1)', () => {
    state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: scanRoom([k1, k2]), scene: { ...emptyScene('room'), capturedEdits: [{ capturedId: 'k2', hidden: true }] }, products: [curtain] });
    useEditorStore.setState({ placementLimit: null, sheet: 'match', cameraMode: 'ORBIT' });
    useMatchStore.getState().reset('room', 'd');
    act(() => useMatchStore.setState({ proposal: proposalOf([question, follower]), runId: 'r1', status: 'READY', stale: false, disabled: false }));
    act(() => root.render(<QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={i18n}><MatchSheet onClose={() => state().openSheet(null)} /></I18nextProvider></QueryClientProvider>));
    click(rowOf('k1')!.querySelector('[data-answer="none"]'));
    click(byText(rowOf('k1')!, 'Yanıtı değiştir'));
    expect(rowOf('k1')!.getAttribute('data-row-state')).toBe('open');
    expect(state().scene!.capturedEdits).toEqual([{ capturedId: 'k2', hidden: true }]);
  });

  it('an answer that is not one of the question\'s options is not sent', () => {
    boot();
    act(() => { void import('./matchActions').then((m) => m.answerQuestion({ ...rowOfModel(), entry: question } as never, 'maybe')); });
    expect(decisions()).toEqual([]);
  });

  it('LV-8f-4: with designed wall openings available, "yes: window" offers the curtain and placing it adds the window, rail and curtain in one commit (no "needs a window" text)', () => {
    state().load({ designId: 'd', roomId: 'room', name: 't', version: 1, room: scanRoom([k1, k2], { walls: ['a', 'b', 'c', 'd'].map((id) => ({ id })) }), scene: emptySceneOf(), products: [curtain] });
    useEditorStore.setState({ placementLimit: null, sheet: 'match', cameraMode: 'ORBIT', designWallOpeningsEnabled: true });
    useMatchStore.getState().reset('room', 'd');
    useMatchStore.setState({ proposal: proposalOf([question, follower]), runId: 'r1', status: 'READY', stale: false, disabled: false });
    act(() => root.render(<QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={i18n}><MatchSheet onClose={() => state().openSheet(null)} /></I18nextProvider></QueryClientProvider>));
    click(rowOf('k1')!.querySelector('[data-answer="window"]'));
    const row = rowOf('k1')!;
    expect(row.querySelector('[data-testid="match-curtain-needs"]')).toBeNull();
    expect(qa('[data-testid="match-candidate"]', row)).toHaveLength(1);
    click(qa('[data-testid="match-candidate"] button', row)[0]);
    expect(state().scene!.designZones).toHaveLength(1);
    expect(state().scene!.curtainRails).toHaveLength(1);
    expect(state().scene!.items).toHaveLength(1);
    click(byText(rowOf('k1')!, 'Kutuya dön'));
    expect(state().scene!.designZones ?? []).toHaveLength(0);
    expect(state().scene!.items).toHaveLength(0);
    expect(rowOf('k1')!.getAttribute('data-row-state')).toBe('open');
  });

  it('English copy', async () => {
    i18n = await testI18n('en');
    boot('en');
    const row = rowOf('k1')!;
    expect(row.querySelector('h3')!.textContent).toBe('Is there a window or a balcony door behind it?');
    expect(qa('[data-answer]', row).map((b) => b.textContent)).toEqual(['Yes, a window', 'Yes, a balcony door', 'No, keep the box']);
  });
});

const rowOfModel = () => ({ key: 'e:k1', entries: [question, follower], kind: 'question', state: 'open', itemIds: [] });
