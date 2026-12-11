// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { DesignCards, parsePlacement } from './DesignCards';
import { useAuthStore } from '../auth/auth.store';
import { useEditorStore } from '../editor/editor.store';
import { cardKey, useAiPanelStore } from '../editor/ai-panel/ai-panel.store';
import type { Placement } from './chat.api';
vi.mock('react-i18next', async (original) => ({ ...(await original<typeof ReactI18next>()), useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const designId = '019a1122-1234-7123-8123-123456789abc';
const productId = '019a1122-1234-7123-8123-123456789abd';
let locationKey = '';
function Location() { const location = useLocation(); useEffect(() => { locationKey = location.key; }); return null; }
let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => { act(() => root?.unmount()); host?.remove(); useAiPanelStore.setState({ view: 'home', intent: null, blockedPlacement: null, replaceOutcomes: {}, decision: null }); vi.restoreAllMocks(); });
it.each(['rearrange', 'replace', 'place'] as const)('queues an editor %s card without navigation or execution before confirmation', async (kind) => {
  useAuthStore.setState({ principal: { id: 'u', role: 'END_USER', email: 'u@test' } });
  useEditorStore.setState({ designId, scene: emptyScene('r'), readOnly: false, aiPhase: 'idle' });
  useAiPanelStore.setState({ view: 'chat' });
  const product = { id: productId, slug: 'sofa', name: 'Sofa', price: 10, currency: 'TRY', vendor: 'Vendor', category: 'sofa', dimsCm: {}, colours: [], styleTags: [], image: null };
  const placement: Placement = kind === 'replace' ? { kind, designId, itemId: 'target', product } : kind === 'place' ? { kind, designId, products: [product] } : { kind, designId, products: [], note: 'Keep the doorway clear' };
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<MemoryRouter initialEntries={[`/editor/${designId}`]}><Location /><DesignCards message={{ id: 'm', role: 'assistant', text: '', products: [], placement }} /></MemoryRouter>));
  const before = locationKey;
  expect(useAiPanelStore.getState().intent).toBeNull();
  await act(async () => host!.querySelector('button')!.click());
  expect(locationKey).toBe(before);
  expect(useAiPanelStore.getState().intent?.value).toMatchObject({ kind, designId, userId: 'u' });
  // Every card is applied from the chat: confirming one never switches the panel to the proposal view.
  expect(useAiPanelStore.getState().view).toBe('chat');
});
it('a place card with a quantity shows it once and confirms that many of the product (4 chairs = the same id four times)', async () => {
  const chair = { id: productId, slug: 'chair', name: 'Chair', price: 10, currency: 'TRY', vendor: 'V', category: 'sandalye', dimsCm: {}, colours: [], styleTags: [], image: null, quantity: 4 };
  await render({ kind: 'place', designId, products: [chair] } as Placement);
  expect(host!.querySelectorAll('li')).toHaveLength(1);
  expect(host!.querySelector('[data-testid="place-quantity"]')!.textContent).toBe('×4');
  await act(async () => host!.querySelector('button')!.click());
  expect(useAiPanelStore.getState().intent?.value).toMatchObject({ kind: 'place', productIds: [productId, productId, productId, productId] });
});
it('shows the added chairs and confirms their quantity with the targeted move', async () => {
  const chair = { id: productId, slug: 'chair', name: 'Chair', price: 10, currency: 'TRY', vendor: 'V', category: 'sandalye', dimsCm: {}, colours: [], styleTags: [], image: null, quantity: 4 };
  const placement: Placement = { kind: 'rearrange', designId, products: [chair], moveItemIds: ['table-a'] };
  expect(parsePlacement(placement)).toEqual(placement);
  await render(placement);
  expect(host!.querySelectorAll('li')).toHaveLength(1);
  expect(host!.querySelector('[data-testid="place-quantity"]')?.textContent).toBe('×4');
  await act(async () => host!.querySelector('button')!.click());
  expect(useAiPanelStore.getState().intent?.value).toEqual({
    kind: 'rearrange', cardId: 'm', designId, userId: 'u', moveItemIds: ['table-a'],
    productIds: [productId, productId, productId, productId],
  });
});
it('a place card with a note shows it and confirms with it (where the user wants the product)', async () => {
  const chair = { id: productId, slug: 'chair', name: 'Chair', price: 10, currency: 'TRY', vendor: 'V', category: 'sandalye', dimsCm: {}, colours: [], styleTags: [], image: null };
  await render({ kind: 'place', designId, note: 'pencerenin önüne', products: [chair] } as Placement);
  expect(host!.textContent).toContain('pencerenin önüne');
  await act(async () => host!.querySelector('button')!.click());
  expect(useAiPanelStore.getState().intent?.value).toMatchObject({ kind: 'place', note: 'pencerenin önüne', productIds: [productId] });
});
it('S1.2.1: a between rearrange card carries both references into the intent (and not the single one)', async () => {
  useAuthStore.setState({ principal: { id: 'u', role: 'END_USER', email: 'u@test' } });
  useEditorStore.setState({ designId, scene: emptyScene('r'), readOnly: false, aiPhase: 'idle' });
  const placement: Placement = { kind: 'rearrange', designId, products: [], note: 'between the sofa and the armchair', moveItemIds: ['lamp'], moveReferenceItemIds: ['sofa', 'chair'] };
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<MemoryRouter initialEntries={[`/editor/${designId}`]}><Location /><DesignCards message={{ id: 'm', role: 'assistant', text: '', products: [], placement }} /></MemoryRouter>));
  await act(async () => host!.querySelector('button')!.click());
  expect(useAiPanelStore.getState().intent?.value).toEqual({ kind: 'rearrange', cardId: 'm', designId, userId: 'u', note: 'between the sofa and the armchair', moveItemIds: ['lamp'], moveReferenceItemIds: ['sofa', 'chair'] });
});
it('maps a targeted rearrange card to an intent carrying only the named item ids', async () => {
  useAuthStore.setState({ principal: { id: 'u', role: 'END_USER', email: 'u@test' } });
  useEditorStore.setState({ designId, scene: emptyScene('r'), readOnly: false, aiPhase: 'idle' });
  const placement: Placement = { kind: 'rearrange', designId, products: [], note: 'next to the other armchair', moveItemIds: ['item-a'], moveReferenceItemId: 'item-b' };
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<MemoryRouter initialEntries={[`/editor/${designId}`]}><Location /><DesignCards message={{ id: 'm', role: 'assistant', text: '', products: [], placement }} /></MemoryRouter>));
  await act(async () => host!.querySelector('button')!.click());
  expect(useAiPanelStore.getState().intent?.value).toEqual({ kind: 'rearrange', cardId: 'm', designId, userId: 'u', note: 'next to the other armchair', moveItemIds: ['item-a'], moveReferenceItemId: 'item-b' });
});
it.each([
  ['conversation', { seatingIntent: 'conversation' }],
  ['tv', { seatingIntent: 'tv' }],
  ['auto', {}],
  [undefined, {}],
] as const)('a rearrange card with seatingIntent %s maps to an intent (auto and absent add nothing)', async (seatingIntent, expected) => {
  useAuthStore.setState({ principal: { id: 'u', role: 'END_USER', email: 'u@test' } });
  useEditorStore.setState({ designId, scene: emptyScene('r'), readOnly: false, aiPhase: 'idle' });
  const placement = parsePlacement({ kind: 'rearrange', designId, products: [], ...(seatingIntent ? { seatingIntent } : {}) })!;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<MemoryRouter initialEntries={[`/editor/${designId}`]}><Location /><DesignCards message={{ id: 'm', role: 'assistant', text: '', products: [], placement }} /></MemoryRouter>));
  await act(async () => host!.querySelector('button')!.click());
  expect(useAiPanelStore.getState().intent?.value).toEqual({ kind: 'rearrange', cardId: 'm', designId, userId: 'u', ...expected });
});
const render = async (placement: Placement) => {
  useAuthStore.setState({ principal: { id: 'u', role: 'END_USER', email: 'u@test' } });
  useEditorStore.setState({ designId, scene: emptyScene('r'), readOnly: false, aiPhase: 'idle' });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={[`/editor/${designId}`]}><Location /><DesignCards message={{ id: 'm', role: 'assistant', text: '', products: [], placement }} /></MemoryRouter></QueryClientProvider>));
};
it('wall-finish card shows the paint and its wall scope, applies nothing, and queues a wall_finish intent only on click', async () => {
  const placement: Placement = { kind: 'wall_finish', designId, walls: [1, 2, 3, 4], allWalls: true, requestedHex: '#1f4d2b', paint: { source: 'product', productId, slug: 'cam', name: 'İç Cephe Boyası – Çam Yeşili', vendor: 'Boyacı', image: null, hex: '#3a5a47', key: 'wall/paint-forest', deltaE: 9.4 } };
  await render(placement);
  const before = locationKey;
  expect(host!.textContent).toContain('İç Cephe Boyası – Çam Yeşili'); expect(host!.textContent).toContain('assistant.design.wallFinishAll'); expect(host!.textContent).toContain('Boyacı');
  expect(host!.textContent).toContain('assistant.design.wallFinishClose'); // a different shade than asked: told so
  expect((host!.querySelector('[data-testid="wall-finish-swatch"]') as HTMLElement).style.backgroundColor).toBe('rgb(58, 90, 71)');
  expect((host!.querySelector('[data-testid="wall-finish-requested"]') as HTMLElement).style.backgroundColor).toBe('rgb(31, 77, 43)');
  expect(useAiPanelStore.getState().intent).toBeNull(); expect(useEditorStore.getState().scene).toEqual(emptyScene('r'));
  useAiPanelStore.setState({ view: 'chat' });
  await act(async () => host!.querySelector('button')!.click());
  expect(locationKey).toBe(before); expect(useAiPanelStore.getState().view).toBe('chat'); // applied directly: the user stays in the chat
  expect(useAiPanelStore.getState().intent?.value).toEqual({ kind: 'wall_finish', cardId: 'm', designId, userId: 'u', walls: [1, 2, 3, 4], allWalls: true, paint: { source: 'product', productId, key: 'wall/paint-forest' } });
  expect(useEditorStore.getState().scene).toEqual(emptyScene('r')); // the card never edits the design itself
});
it('library wall-finish card names the editor paint, lists wall numbers and hides the close-match note for an exact colour', async () => {
  await render({ kind: 'wall_finish', designId, walls: [2, 4], allWalls: false, requestedHex: '#2f4a3a', paint: { source: 'library', key: 'wall/paint-forest', hex: '#2f4a3a', deltaE: 0 } });
  expect(host!.textContent).toContain('editor.materials.paintForest'); expect(host!.textContent).toContain('assistant.design.wallFinishWalls');
  expect(host!.textContent).not.toContain('assistant.design.wallFinishClose'); expect(host!.querySelector('[data-testid="wall-finish-requested"]')).toBeNull();
  await act(async () => host!.querySelector('button')!.click());
  expect(useAiPanelStore.getState().intent?.value).toMatchObject({ kind: 'wall_finish', walls: [2, 4], allWalls: false, paint: { source: 'library', key: 'wall/paint-forest' } });
});
it('rejects a malformed wall-finish payload from the stream', async () => {
  const { parsePlacement } = await import('./DesignCards');
  const good = { kind: 'wall_finish', designId, walls: [1], allWalls: false, requestedHex: null, paint: { source: 'library', key: 'wall/paint-forest', hex: '#2f4a3a', deltaE: 0 } };
  expect(parsePlacement(good)).toEqual(good);
  expect(parsePlacement({ ...good, walls: [] })).toBeUndefined(); expect(parsePlacement({ ...good, paint: { source: 'library', key: 'x', hex: 'red', deltaE: 0 } })).toBeUndefined();
  expect(parsePlacement({ ...good, designId: 'nope' })).toBeUndefined();
});

const openingPlacement = (extra: object = {}): Placement => ({ kind: 'opening_product', designId, opening: { id: 'win-1', type: 'WINDOW', wallNumber: 2, widthCm: 140, heightCm: 120, sillCm: 90 },
  product: { id: productId, slug: 'pvc', name: 'PVC window', price: 10, currency: 'TRY', vendor: 'V', category: 'pencere', dimsCm: {}, colours: [], styleTags: [], image: null }, fit: 'fits', sillKeptCm: 90, ...extra }) as Placement;
it('opening-product card names the opening and product, applies nothing, and queues an opening_product intent only on click', async () => {
  await render(openingPlacement({ replaces: 'Old window' }));
  useAiPanelStore.setState({ view: 'chat' });
  const before = locationKey;
  expect(host!.textContent).toContain('PVC window'); expect(host!.textContent).toContain('assistant.design.openingOnWall'); expect(host!.textContent).toContain('140 × 120 cm'); expect(host!.textContent).toContain('assistant.design.openingReplaces');
  expect(host!.querySelector('[data-testid="opening-fit"]')!.textContent).toBe('assistant.design.openingFits'); expect(host!.textContent).toContain('assistant.design.openingSillKept');
  expect(useAiPanelStore.getState().intent).toBeNull(); expect(useEditorStore.getState().scene).toEqual(emptyScene('r'));
  await act(async () => host!.querySelector('button')!.click());
  expect(locationKey).toBe(before);
  expect(useAiPanelStore.getState().intent?.value).toEqual({ kind: 'opening_product', cardId: 'm', designId, userId: 'u', openingId: 'win-1', productId });
  expect(useAiPanelStore.getState().view).toBe('chat'); expect(useEditorStore.getState().scene).toEqual(emptyScene('r')); // applied directly: no proposal form
});
it('opening-product card says the opening is resized, and a door sets its sill; an interior wall opening has no wall number', async () => {
  await render(openingPlacement({ fit: 'resize', resizeTo: { widthCm: 180, heightCm: 120 }, sillKeptCm: undefined, sillSetCm: 5, opening: { id: 'sd-1', type: 'DOOR', wallNumber: null, widthCm: 90, heightCm: 205, sillCm: 0 } }));
  expect(host!.querySelector('[data-testid="opening-fit"]')!.textContent).toBe('assistant.design.openingResize');
  expect(host!.textContent).toContain('assistant.design.openingSillSet'); expect(host!.textContent).toContain('assistant.design.openingInterior'); expect(host!.textContent).not.toContain('assistant.design.openingSillKept');
});
it('a malformed opening-product card is dropped, never rendered as a different card', async () => {
  const { parsePlacement } = await import('./DesignCards');
  expect(parsePlacement(openingPlacement())).toBeDefined();
  expect(parsePlacement({ ...openingPlacement(), fit: 'maybe' })).toBeUndefined();
  expect(parsePlacement({ ...openingPlacement(), opening: { id: 'x', type: 'OPENING', wallNumber: 1, widthCm: 1, heightCm: 1, sillCm: 0 } })).toBeUndefined();
});

it('opening-product card states the resize even for a within-tolerance fit (the opening still changes by a few cm)', async () => {
  await render(openingPlacement({ fit: 'fits', resizeTo: { widthCm: 93, heightCm: 120 } }));
  expect(host!.querySelector('[data-testid="opening-fit"]')!.textContent).toBe('assistant.design.openingResize');
});
it('keeps the optional current-item facts of a replace card, and drops a card whose current block is malformed', async () => {
  const { parsePlacement } = await import('./DesignCards');
  const product = { id: productId, slug: 'sofa', name: 'Sofa', price: 10, currency: 'TRY', vendor: 'Vendor', category: 'sofa', dimsCm: {}, colours: [], styleTags: [], image: null };
  const good = { kind: 'replace', designId, itemId: 'a', product, itemName: 'Old', current: { price: 5, currency: 'TRY', dimsCm: { width: 80, depth: 60, height: 70 } } };
  expect(parsePlacement(good)).toEqual(good);
  const { current: _current, ...legacy } = good;
  expect(parsePlacement(legacy)).toEqual(legacy);
  expect(parsePlacement({ ...good, current: { price: -1 } })).toBeUndefined();
});

const wallPlacement = (): Placement => ({ kind: 'wall_finish', designId, walls: [2], allWalls: false, requestedHex: null, paint: { source: 'library', key: 'wall/paint-forest', hex: '#3a5a47', deltaE: 0 } });
it('wall-finish card: a double click queues one intent, the button is disabled while applying and the status is in the card', async () => {
  await render(wallPlacement());
  const request = vi.spyOn(useAiPanelStore.getState(), 'requestPlacement');
  const button = host!.querySelector('button')!;
  await act(async () => { button.click(); button.click(); });
  expect(request).toHaveBeenCalledOnce();
  expect(useAiPanelStore.getState().replaceOutcomes[cardKey('m')]).toEqual({ status: 'applying' });
  expect(host!.querySelector('button')!.disabled).toBe(true); expect(host!.textContent).toContain('assistant.design.wallFinishing');
  await act(async () => { host!.querySelector('button')!.click(); });
  expect(request).toHaveBeenCalledOnce();
});
it('wall-finish card: once applied it shows the result in a status with Undo for exactly that edit, and no apply button', async () => {
  await render(wallPlacement());
  const before = useEditorStore.getState().scene; const after = { ...before!, walls: [{ wallIndex: 1, material: { key: 'wall/paint-forest' } }] };
  useEditorStore.setState({ scene: after, past: [before!], room: RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 2.7 }) } as never);
  act(() => useAiPanelStore.getState().setReplaceOutcome(cardKey('m'), { status: 'applied', itemId: '2', before, after }));
  const status = host!.querySelector('[data-testid="wall-finish-result"] [role="status"]')!;
  expect(status.textContent).toContain('assistant.design.wallFinishDone');
  const undo = [...host!.querySelectorAll('button')];
  expect(undo).toHaveLength(1); expect(undo[0]!.disabled).toBe(false); expect(undo[0]!.textContent).toBe('assistant.design.replaceUndo');
  await act(async () => { undo[0]!.click(); });
  expect(useEditorStore.getState().scene).toBe(before);
  expect(useAiPanelStore.getState().replaceOutcomes[cardKey('m')]).toBeUndefined();
  expect(host!.querySelector('button')!.disabled).toBe(false); // pending again after the undo
});
it('wall-finish card: a failure shows the reason and the button is usable again', async () => {
  await render(wallPlacement());
  act(() => useAiPanelStore.getState().setReplaceOutcome(cardKey('m'), { status: 'failed', reason: 'assistant.design.wallFinishUnavailable' }));
  expect(host!.querySelector('[data-testid="wall-finish-failed"]')!.textContent).toBe('assistant.design.wallFinishUnavailable');
  expect(host!.querySelector('button')!.disabled).toBe(false);
});
it('opening-product card: a double click queues one intent, and the applied result offers Undo', async () => {
  await render(openingPlacement());
  const request = vi.spyOn(useAiPanelStore.getState(), 'requestPlacement');
  const button = host!.querySelector('button')!;
  await act(async () => { button.click(); button.click(); });
  expect(request).toHaveBeenCalledOnce(); expect(host!.querySelector('button')!.disabled).toBe(true); expect(host!.textContent).toContain('assistant.design.openingApplying');
  const before = useEditorStore.getState().scene; const after = { ...before!, walls: [{ wallIndex: 0, material: { key: 'wall/paint-forest' } }] };
  useEditorStore.setState({ scene: after, past: [before!] } as never);
  act(() => useAiPanelStore.getState().setReplaceOutcome(cardKey('m'), { status: 'applied', itemId: 'win-1', before, after }));
  expect(host!.querySelector('[data-testid="opening-result"] [role="status"]')!.textContent).toContain('assistant.design.openingDone');
  expect(host!.querySelectorAll('button')).toHaveLength(1);
});
it('place card: a double click starts one proposal; once placed the card says so, cannot be applied again and offers Undo', async () => {
  const product = { id: productId, slug: 'sofa', name: 'Sofa', price: 10, currency: 'TRY', vendor: 'V', category: 'sofa', dimsCm: {}, colours: [], styleTags: [], image: null };
  await render({ kind: 'place', designId, products: [product] });
  const request = vi.spyOn(useAiPanelStore.getState(), 'requestPlacement');
  const button = host!.querySelector('button')!;
  await act(async () => { button.click(); button.click(); });
  expect(request).toHaveBeenCalledOnce(); expect(host!.querySelector('button')!.disabled).toBe(true);
  expect(useEditorStore.getState().sheet).not.toBe('ai'); // confirming never opens the AI panel itself
  act(() => useAiPanelStore.getState().setReplaceOutcome(cardKey('m'), { status: 'applying' }));
  expect(host!.querySelector('[data-testid="proposal-skeleton"]')).not.toBeNull(); // placeholder lines while it is being placed
  act(() => useAiPanelStore.getState().setReplaceOutcome(cardKey('m'), { status: 'applied', itemId: '', before: null, after: null }));
  expect(host!.querySelector('[data-testid="proposal-result"] [role="status"]')!.textContent).toContain('assistant.design.proposalPlaced');
  const buttons = [...host!.querySelectorAll('button')];
  expect(buttons.map((button) => button.textContent)).toEqual(['assistant.design.replaceUndo']); // no Apply again; Undo is there (disabled here: this edit is not the editor's last step)
});
it('S1.2 partial result: the card shows the preview text with Approve and Reject, no apply button; Approve and Reject ask the editor once for this card', async () => {
  const product = { id: productId, slug: 'sofa', name: 'Sofa', price: 10, currency: 'TRY', vendor: 'V', category: 'sofa', dimsCm: {}, colours: [], styleTags: [], image: null };
  await render({ kind: 'rearrange', designId, products: [product], moveItemIds: ['table-a'] });
  act(() => useAiPanelStore.getState().setReplaceOutcome(cardKey('m'), { status: 'preview', moves: [{ name: 'Masa', verb: 'closer', achievedM: 0.08, targetM: 1.5 }] }));
  expect(host!.querySelector('[data-testid="proposal-partial"]')!.textContent).toContain('assistant.design.intent.partialMovedCloser');
  expect(host!.querySelector('[data-testid="proposal-partial"]')!.textContent).toContain('assistant.design.intent.partialAsk');
  expect([...host!.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['assistant.design.partialApprove', 'assistant.design.partialReject']);
  const decide = vi.spyOn(useAiPanelStore.getState(), 'decidePartial');
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-testid="proposal-approve"]')!.click());
  expect(decide).toHaveBeenLastCalledWith(cardKey('m'), true);
  expect(useAiPanelStore.getState().decision).toMatchObject({ key: cardKey('m'), accept: true });
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-testid="proposal-reject"]')!.click());
  expect(useAiPanelStore.getState().decision).toMatchObject({ key: cardKey('m'), accept: false });
  // No placement is requested from the card itself: the preview is already running in the editor.
  expect(useAiPanelStore.getState().intent).toBeNull();
});
it('S1.2 an applied card tells the achieved movement (reduced or done) under the result, and nothing without it', async () => {
  const product = { id: productId, slug: 'sofa', name: 'Sofa', price: 10, currency: 'TRY', vendor: 'V', category: 'sofa', dimsCm: {}, colours: [], styleTags: [], image: null };
  await render({ kind: 'place', designId, products: [product] });
  act(() => useAiPanelStore.getState().setReplaceOutcome(cardKey('m'), { ...applied, note: 'reduced', moves: [{ name: 'TV', verb: 'closer', achievedM: 0.06, targetM: 0.2 }] }));
  expect(host!.querySelector('[data-testid="proposal-move-note"]')!.textContent).toContain('assistant.design.intent.reducedLead');
  act(() => useAiPanelStore.getState().setReplaceOutcome(cardKey('m'), { ...applied, note: 'done', moves: [{ name: 'TV', verb: 'closer', achievedM: 0.2 }] }));
  expect(host!.querySelector('[data-testid="proposal-move-note"]')!.textContent).toContain('assistant.design.intent.doneCloser');
  act(() => useAiPanelStore.getState().setReplaceOutcome(cardKey('m'), applied));
  expect(host!.querySelector('[data-testid="proposal-move-note"]')).toBeNull();
});

const renderMessages = async (...messages: Array<{ id: string; placement: Placement }>) => {
  useAuthStore.setState({ principal: { id: 'u', role: 'END_USER', email: 'u@test' } });
  useEditorStore.setState({ designId, scene: emptyScene('r'), readOnly: false, aiPhase: 'idle' });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<MemoryRouter initialEntries={[`/editor/${designId}`]}><Location />{messages.map((message) => <DesignCards key={message.id} message={{ id: message.id, role: 'assistant', text: '', products: [], placement: message.placement }} />)}</MemoryRouter>));
};
const applied = { status: 'applied', itemId: '', before: null, after: null } as const;
it('two identical rearrange cards in different messages: applying the first leaves the second pending', async () => {
  const placement: Placement = { kind: 'rearrange', designId, products: [], note: 'toparla' };
  await renderMessages({ id: 'm1', placement }, { id: 'm2', placement });
  act(() => useAiPanelStore.getState().setReplaceOutcome(cardKey('m1'), applied));
  expect(host!.querySelectorAll('[data-testid="proposal-result"]')).toHaveLength(1);
  const buttons = [...host!.querySelectorAll('button')].filter((button) => button.textContent !== 'assistant.design.replaceUndo'); // the first card keeps its Undo
  expect(buttons).toHaveLength(1); expect(buttons[0]!.disabled).toBe(false);
  await act(async () => buttons[0]!.click());
  expect(useAiPanelStore.getState().intent?.value).toMatchObject({ kind: 'rearrange', cardId: 'm2' });
  expect(useAiPanelStore.getState().replaceOutcomes[cardKey('m2')]).toEqual({ status: 'applying' });
  expect(useAiPanelStore.getState().replaceOutcomes[cardKey('m1')]).toEqual(applied);
});
it('two identical place cards in different messages do not share a result', async () => {
  const product = { id: productId, slug: 'sofa', name: 'Sofa', price: 10, currency: 'TRY', vendor: 'V', category: 'sofa', dimsCm: {}, colours: [], styleTags: [], image: null };
  const placement: Placement = { kind: 'place', designId, products: [product] };
  await renderMessages({ id: 'm1', placement }, { id: 'm2', placement });
  act(() => useAiPanelStore.getState().setReplaceOutcome(cardKey('m1'), applied));
  expect(host!.querySelectorAll('[data-testid="proposal-result"]')).toHaveLength(1);
  expect([...host!.querySelectorAll('button')].filter((button) => button.textContent !== 'assistant.design.replaceUndo')).toHaveLength(1); // only the second card can still be applied
});
it('painting the same walls green again after green then white: the later card starts pending', async () => {
  const green = wallPlacement();
  const white = { ...green, paint: { source: 'library', key: 'wall/paint-white', hex: '#ffffff', deltaE: 0 } } as Placement;
  await renderMessages({ id: 'm1', placement: green }, { id: 'm2', placement: white }, { id: 'm3', placement: green });
  act(() => useAiPanelStore.getState().setReplaceOutcome(cardKey('m1'), { ...applied, itemId: '2' }));
  expect(host!.querySelectorAll('[data-testid="wall-finish-result"]')).toHaveLength(1);
  const buttons = [...host!.querySelectorAll('button')].filter((button) => button.textContent !== 'assistant.design.replaceUndo'); // the first card keeps its Undo
  expect(buttons).toHaveLength(2); expect(buttons.every((button) => !button.disabled)).toBe(true);
  await act(async () => buttons[1]!.click());
  expect(useAiPanelStore.getState().replaceOutcomes[cardKey('m3')]).toEqual({ status: 'applying' });
  expect(useAiPanelStore.getState().replaceOutcomes[cardKey('m2')]).toBeUndefined();
});
it('two identical opening cards in different messages do not share a result', async () => {
  await renderMessages({ id: 'm1', placement: openingPlacement() }, { id: 'm2', placement: openingPlacement() });
  act(() => useAiPanelStore.getState().setReplaceOutcome(cardKey('m1'), { ...applied, itemId: 'win-1' }));
  expect(host!.querySelectorAll('[data-testid="opening-result"]')).toHaveLength(1);
  expect([...host!.querySelectorAll('button')].filter((button) => button.textContent !== 'assistant.design.replaceUndo')).toHaveLength(1);
});

it('S1.3 keeps destinationHint and keepItemIds of a targeted move card; drops malformed ones', () => {
  const base = { designId: '019a1122-1234-7123-8123-123456789abc', kind: 'rearrange', products: [], moveItemIds: ['sofa'] };
  const hint = { kind: 'closer', referenceId: 'tv', direction: 'toward', frame: 'reference', amount: 'a little' };
  expect(parsePlacement({ ...base, destinationHint: hint, keepItemIds: ['chair'] })).toMatchObject({ destinationHint: hint, keepItemIds: ['chair'] });
  expect(parsePlacement({ ...base, destinationHint: { kind: 'displacement', direction: 'left', frame: 'view', distanceM: 0.1 } })).toMatchObject({ destinationHint: { distanceM: 0.1 } });
  expect(parsePlacement({ ...base, destinationHint: { referenceId: 'tv' } })).toBeUndefined();
  expect(parsePlacement({ ...base, keepItemIds: [] })).toBeUndefined();
});

it('S1.4 keeps canonicalDestination, userRequest and extraConstraints of a targeted move card; drops malformed ones', () => {
  const base = { designId: '019a1122-1234-7123-8123-123456789abc', kind: 'rearrange', products: [], moveItemIds: ['lamp'] };
  expect(parsePlacement({ ...base, designVersion: 8, extraConstraints: ['in the corner'] }))
    .toMatchObject({ designVersion: 8, extraConstraints: ['in the corner'] });
  const between = [{ kind: 'between', referenceId: 'sofa', otherReferenceId: 'chair' }, { kind: 'closer', referenceId: 'chair', amount: 'slight' }];
  expect(parsePlacement({ ...base, canonicalDestination: between, userRequest: 'Lambayı kanepe ile berjerin arasına koy', extraConstraints: ['in the corner'] }))
    .toMatchObject({ canonicalDestination: between, userRequest: 'Lambayı kanepe ile berjerin arasına koy', extraConstraints: ['in the corner'] });
  expect(parsePlacement({ ...base, canonicalDestination: [{ kind: 'displacement', direction: 'toward', frame: 'reference', referenceId: 'sofa', distanceM: 0.1 }] })).toMatchObject({ canonicalDestination: [{ distanceM: 0.1 }] });
  for (const bad of [{ canonicalDestination: [] }, { canonicalDestination: [{ referenceId: 'sofa' }] }, { canonicalDestination: [between[0], between[0], between[0]] }, { userRequest: '' }, { userRequest: 'x'.repeat(2001) }, { extraConstraints: [] }, { extraConstraints: ['x'.repeat(61)] }]) {
    expect(parsePlacement({ ...base, ...bad }), JSON.stringify(bad)).toBeUndefined();
  }
});

it('FIX-01 Part 6: the resolved members of beside / against_wall / rotate survive the card parse (the zod is not strict: an unlisted key would be dropped silently)', () => {
  const base = { designId, kind: 'rearrange', products: [], moveItemIds: ['lamp'] };
  for (const clause of [{ kind: 'rotate', deg: 90 }, { kind: 'beside', referenceId: 'sofa', side: 'left', gapM: 0.2 }, { kind: 'against_wall', wallIndex: 2 }, { kind: 'facing', referenceId: 'tv' }])
    expect(parsePlacement({ ...base, canonicalDestination: [clause] }), clause.kind).toMatchObject({ canonicalDestination: [clause] });
  for (const bad of [{ kind: 'beside', referenceId: 'sofa', side: 'front' }, { kind: 'against_wall', wallIndex: -1 }, { kind: 'against_wall', wallIndex: 1.5 }, { kind: 'rotate', deg: Number.NaN }, { kind: 'rotate', deg: 999 }])
    expect(parsePlacement({ ...base, canonicalDestination: [bad] }), JSON.stringify(bad)).toBeUndefined();
});
it('FIX-01 Part 7: openingId survives the card parse (non-strict zod) and the card labels it; a clause with neither id is still parsed (the server refuses it)', async () => {
  const base = { designId, kind: 'rearrange', products: [], moveItemIds: ['lamp'] };
  for (const clause of [{ kind: 'near', openingId: 'win-1' }, { kind: 'beside', openingId: 'win-1', side: 'right' }, { kind: 'displacement', direction: 'toward', frame: 'reference', openingId: 'win-1', distanceM: 0.5 }])
    expect(parsePlacement({ ...base, canonicalDestination: [clause] }), clause.kind).toMatchObject({ canonicalDestination: [clause] });
  useAuthStore.setState({ principal: { id: 'u', role: 'END_USER', email: 'u@test' } });
  useEditorStore.setState({ designId, scene: emptyScene('r'), readOnly: false, aiPhase: 'idle' });
  useAiPanelStore.setState({ view: 'chat' });
  await render({ ...base, canonicalDestination: [{ kind: 'near', openingId: 'win-1' }] } as Placement);
  expect([...host!.querySelectorAll('[data-testid="clause-labels"] li')].map((li) => li.textContent)).toEqual(['assistant.design.clause.openingNear']);
  act(() => root?.unmount()); host?.remove();
});
it('FIX-01 Part 6: a card with a turn / beside / wall clause says what Apply will do (labels), a plain move card shows none', async () => {
  useAuthStore.setState({ principal: { id: 'u', role: 'END_USER', email: 'u@test' } });
  useEditorStore.setState({ designId, scene: emptyScene('r'), readOnly: false, aiPhase: 'idle' });
  useAiPanelStore.setState({ view: 'chat' });
  await render({ kind: 'rearrange', designId, products: [], moveItemIds: ['lamp'], canonicalDestination: [{ kind: 'rotate', deg: -90 }] } as Placement);
  expect([...host!.querySelectorAll('[data-testid="clause-labels"] li')].map((li) => li.textContent)).toEqual(['assistant.design.clause.rotate']);
  act(() => root?.unmount()); host?.remove();
  await render({ kind: 'rearrange', designId, products: [], moveItemIds: ['lamp'], moveReferenceItemId: 'sofa', canonicalDestination: [{ kind: 'closer', referenceId: 'sofa', amount: 'little' }] } as Placement);
  expect(host!.querySelector('[data-testid="clause-labels"]')).toBeNull();
});
it('a room design card shows what the review changes and confirms the server-built brief for the editor review', async () => {
  const placement: Placement = { kind: 'room_design', designId, designVersion: 3, brief: 'japandi bir salon tasarla', style: 'japandi', budgetMaxTry: 120000 };
  await render(placement);
  expect(host!.querySelector('[data-testid="room-design-card"]')).not.toBeNull();
  expect(host!.querySelector('[data-testid="room-design-brief"]')!.textContent).toBe('japandi bir salon tasarla');
  expect(host!.querySelector('[data-testid="room-design-style"]')).not.toBeNull();
  expect(host!.querySelector('[data-testid="room-design-budget"]')).not.toBeNull();
  await act(async () => host!.querySelector('button')!.click());
  expect(useAiPanelStore.getState().intent?.value).toEqual({ kind: 'room_design', cardId: 'm', designId, userId: 'u', designVersion: 3, brief: 'japandi bir salon tasarla', style: 'japandi', budgetMaxTry: 120000 });
});
it('a room design card: button disabled with a warning when credits are known insufficient; no warning while loading; after the review opened the button is gone', async () => {
  const placement: Placement = { kind: 'room_design', designId, designVersion: 3, brief: 'salon' };
  await render(placement); // profile and catalogue not loaded: no false warning, button enabled
  expect(host!.querySelector('[data-testid="room-design-insufficient"]')).toBeNull();
  expect(host!.querySelector('button')!.disabled).toBe(false);
  act(() => root!.unmount()); host!.remove();
  const client = new QueryClient();
  client.setQueryData(['me'], { id: 'u', entitlements: { aiEnabled: true, credits: { total: 1 } } });
  client.setQueryData(['plans', 'END_USER'], { jobModes: { room_design: ['auto'] }, creditCosts: { room_design: { auto: 5 } }, plans: [] });
  useAuthStore.setState({ principal: { id: 'u', role: 'END_USER', email: 'u@test' } });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[`/editor/${designId}`]}><DesignCards message={{ id: 'm', role: 'assistant', text: '', products: [], placement }} /></MemoryRouter></QueryClientProvider>));
  expect(host!.querySelector('[data-testid="room-design-insufficient"]')).not.toBeNull();
  expect(host!.querySelector('button')!.disabled).toBe(true);
  act(() => { useAiPanelStore.getState().setReplaceOutcome(cardKey('m'), { status: 'applied', itemId: '', before: null, after: null }); });
  expect(host!.querySelector('[data-testid="room-design-result"]')).not.toBeNull();
  expect(host!.querySelector('button')).toBeNull();
});
