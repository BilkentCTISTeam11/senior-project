// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type CurtainRail, RoomDocumentSchema, emptyScene } from '@keyif/scene-schema';
import { api } from '../../api/client';
import i18n from '../../i18n';
import { useEditorStore } from '../editor.store';
import { product } from '../recessTestKit';
import { RoomSheet } from './StyleSheets';

/** CV2-16g1b-3: the curtain-rail buttons of an opening card: windows and outer-wall doors, not interior-wall doors or plain openings. */
vi.mock('../../api/client', () => ({ api: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const base = {
  schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]],
};
const door = { id: 'o1', wallIndex: 0, type: 'DOOR', offset: 1, width: 0.9, height: 2.1 };
const win = { id: 'o1', wallIndex: 0, type: 'WINDOW', offset: 1, width: 1.2, height: 1.2, sillHeight: 0.9 };
const outer = (o: object) => RoomDocumentSchema.parse({ ...base, openings: [o] });
const interior = RoomDocumentSchema.parse({
  ...base,
  openings: [],
  structures: [{ id: 's1', kind: 'WALL', shape: 'RECT', x: 2, z: 2, width: 3, depth: 0.1, rotationY: 0 }],
  structureOpenings: [{ id: 'so1', structureId: 's1', type: 'DOOR', width: 0.8, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' }],
});

let root: Root;
let container: HTMLDivElement;
async function mount(room: ReturnType<typeof outer>, rails: boolean | CurtainRail[] = false) {
  const scene = emptyScene('r');
  if (rails === true) scene.curtainRails = [{ id: 'r1', wallIndex: 0, offset: 0.85, length: 1.2, height: 2.55, mount: 'WALL' }];
  else if (rails) scene.curtainRails = rails;
  useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'd', version: 1, room, scene, products: [] });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RoomSheet tab="openings" onClose={() => {}} />
      </QueryClientProvider>,
    );
  });
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((done) => setTimeout(done, 25)); });
}
beforeEach(async () => {
  await i18n.changeLanguage('tr');
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  vi.mocked(api).mockReset().mockImplementation(async (path: string) =>
    path.startsWith('/products/batch') ? [] : { items: [], page: 1, pageSize: 40, total: 0 },
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const card = () => container.querySelector('[data-testid="opening-card"]')!.textContent ?? '';

it('offers a curtain rail on a window', async () => {
  await mount(outer(win));
  expect(card()).toContain('Korniş ekle (tavan)');
  expect(card()).toContain('Rail ekle (duvar)');
});

it('offers a curtain rail on an outer-wall door, and its controls once it has one', async () => {
  await mount(outer(door));
  expect(card()).toContain('Korniş ekle (tavan)');
  expect(card()).toContain('Rail ekle (duvar)');
  act(() => root.unmount());
  container.remove();
  await mount(outer(door), true);
  expect(container.querySelector('[data-testid="curtain-rail-controls"]')).not.toBeNull();
});

it('offers no curtain rail on an interior-wall door', async () => {
  await mount(interior);
  expect(card()).not.toContain('Korniş ekle');
  expect(card()).not.toContain('Rail ekle');
});

it('offers no curtain rail on a plain opening', async () => {
  await mount(outer({ id: 'o1', wallIndex: 0, type: 'OPENING', offset: 1, width: 1.2, height: 2.1 }));
  expect(card()).not.toContain('Korniş ekle');
});

it('a door beside a window: the window rail is shown on the window card only; the door card offers its own', async () => {
  const w = { id: 'w1', wallIndex: 0, type: 'WINDOW', offset: 1, width: 1.2, height: 1.2, sillHeight: 0.9 };
  const d = { id: 'd1', wallIndex: 0, type: 'DOOR', offset: 2.3, width: 0.9, height: 2.1 }; // 0.1 m past the window, inside its rail overhang
  const room = RoomDocumentSchema.parse({ ...base, openings: [w, d] });
  await mount(room, [{ id: 'rw', wallIndex: 0, offset: 0.85, length: 1.5, height: 2.05, mount: 'WALL' }]);
  const cards = [...container.querySelectorAll('[data-testid="opening-card"]')];
  const windowCard = cards.find((c) => c.textContent?.includes('Pencere')) ?? cards[0]!;
  const doorCard = cards.find((c) => c !== windowCard)!;
  expect(windowCard.querySelector('[data-testid="curtain-rail-controls"]')).not.toBeNull();
  expect(doorCard.querySelector('[data-testid="curtain-rail-controls"]')).toBeNull();
  expect(doorCard.textContent).toContain('Korniş ekle (tavan)');
});

it('a window beside a door rail does not show the door rail, and the door shows it', async () => {
  const w = { id: 'w1', wallIndex: 0, type: 'WINDOW', offset: 1, width: 1.2, height: 1.2, sillHeight: 0.9 }; // 1.0 .. 2.2
  const d = { id: 'd1', wallIndex: 0, type: 'DOOR', offset: 2.3, width: 0.9, height: 2.1 }; // rail 2.15 .. 3.35 reaches 0.05 into the window
  const room = RoomDocumentSchema.parse({ ...base, openings: [w, d] });
  await mount(room, [{ id: 'rd', wallIndex: 0, offset: 2.15, length: 1.2, height: 2.55, mount: 'WALL' }]);
  const cards = [...container.querySelectorAll('[data-testid="opening-card"]')];
  const windowCard = cards.find((c) => c.textContent?.includes('Pencere')) ?? cards[0]!;
  const doorCard = cards.find((c) => c !== windowCard)!;
  expect(windowCard.querySelector('[data-testid="curtain-rail-controls"]')).toBeNull();
  expect(windowCard.textContent).toContain('Rail ekle (duvar)');
  expect(doorCard.querySelector('[data-testid="curtain-rail-controls"]')).not.toBeNull();
});

const CURTAIN = product('tul', { anchorType: 'WALL', categorySlug: 'perde', name: 'Tül', width: 1.2, depth: 0.1, height: 2.2 });
const button = (name: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === name);
const click = async (name: string) => act(async () => button(name)!.click());
const store = () => useEditorStore.getState();

it('GENEL-19: a rail without a curtain says so and opens the curtains for that rail; with a curtain the line is gone', async () => {
  await mount(outer(win), true);
  expect(card()).toContain('Henüz perde yok.');
  await click('Perde seç');
  expect([store().sheet, store().catalogBranch, store().curtainRailTarget?.railId]).toEqual(['catalog', 'perde', 'r1']);
  await act(async () => { store().addItem(CURTAIN); });
  expect(store().scene!.items).toHaveLength(1);
  expect(card()).not.toContain('Henüz perde yok.');
  expect(button('Perde seç')).toBeUndefined();
});

it('GENEL-19: a rail whose window is gone is listed and can be removed with its curtain in one step', async () => {
  const room = RoomDocumentSchema.parse({ ...base, openings: [] });
  await mount(room, [{ id: 'r1', wallIndex: 0, offset: 0.85, length: 1.5, height: 2.55, mount: 'CEILING' }]);
  await act(async () => { store().addItem(CURTAIN); });
  const orphan = container.querySelector('[data-testid="orphan-rail-card"]')!;
  expect(orphan.textContent).toContain('Korniş (tavan)');
  expect(orphan.textContent).toContain('Duvar 1');
  const steps = store().past.length;
  await click('Kornişi kaldır');
  expect(orphan.textContent).toContain('Üzerindeki perde de kaldırılacak.');
  await click('Kaldır');
  expect([store().scene!.curtainRails, store().scene!.items.length, store().past.length]).toEqual([undefined, 0, steps + 1]);
  expect(container.querySelector('[data-testid="orphan-rail-card"]')).toBeNull();
});

it('GENEL-19: a rail that is on a card is not listed twice', async () => {
  await mount(outer(win), true);
  expect(container.querySelector('[data-testid="orphan-rail-card"]')).toBeNull();
});

const orphans = () => [...container.querySelectorAll<HTMLElement>('[data-testid="orphan-rail-card"]')];
const railLength = () => container.querySelector<HTMLInputElement>('[data-testid="opening-card"] [data-testid="curtain-rail-length"]')!.value;
const korniş = (id: string, offset: number, length: number, extra: Partial<CurtainRail> = {}): CurtainRail =>
  ({ id, wallIndex: 0, offset, length, height: 2.55, mount: 'CEILING', ...extra });

it('GENEL-19 review 1: a window moved over a leftover rail keeps its own rail on its card; the leftover is listed without a false text', async () => {
  await mount(outer({ ...win, offset: 1.2, width: 1.4 }), [korniş('gone', 0.2, 1.1), korniş('own', 1.05, 1.7)]);
  expect(railLength()).toBe('170');
  expect(orphans()).toHaveLength(1);
  expect(orphans()[0]!.textContent).toContain('110 cm');
  expect(orphans()[0]!.textContent).not.toContain('Altında pencere ya da kapı yok.');
  expect(orphans()[0]!.textContent).toContain('kartında gösterilmiyor');
});

it('GENEL-19 review 7: two leftover rails on one wall are told apart by length, place and curtain', async () => {
  const room = RoomDocumentSchema.parse({ ...base, openings: [] });
  await mount(room, [korniş('a', 0.2, 1.3), korniş('b', 2, 1.3)]);
  await act(async () => { store().addItem(CURTAIN, { x: 2.6, z: 0 }); });
  const [a, b] = orphans().map((c) => c.textContent ?? '');
  expect(a).toContain('130 cm · soldan 20 cm');
  expect(b).toContain('130 cm · soldan 200 cm');
  expect(a).not.toContain('Tül');
  expect(b).toContain('Tül');
  // The remove buttons share their text, so each one names its rail to a screen reader.
  const described = orphans().map((c) => document.getElementById(c.querySelector('button')!.getAttribute('aria-describedby')!)?.textContent);
  expect(described[0]).toContain('soldan 20 cm');
  expect(described[1]).toContain('soldan 200 cm');
});

it('GENEL-19 review 4: the buttons of the rail are 44 px high', async () => {
  await mount(outer(win), true);
  expect(button('Perde seç')!.className).toContain('min-h-11');
  expect(button('Raili kaldır')!.className).toContain('min-h-11');
  await act(async () => { store().addItem(CURTAIN); });
  await click('Raili kaldır');
  const [remove, cancel] = container.querySelectorAll('[data-testid="curtain-rail-confirm-actions"] button');
  expect([remove!.className, cancel!.className].every((c) => c.includes('min-h-11'))).toBe(true);
});

it('GENEL-19 review 6: the question is announced and takes the focus; Vazgeç gives it back, and after the removal it stays in the card', async () => {
  await mount(outer(win), true);
  await act(async () => { store().addItem(CURTAIN); });
  await click('Raili kaldır');
  expect(container.querySelector('[role="alert"]')!.textContent).toContain('Üzerindeki perde de kaldırılacak.');
  expect(container.querySelector('[role="group"][aria-label="Raili kaldır"]')?.textContent).toBe('KaldırVazgeç');
  expect(document.activeElement?.textContent).toBe('Kaldır');
  await click('Vazgeç');
  expect(document.activeElement?.textContent).toBe('Raili kaldır');
  await click('Raili kaldır');
  await click('Kaldır');
  expect(document.activeElement?.textContent).toBe('Korniş ekle (tavan)');
});

it('GENEL-19 review 6: after a leftover rail the focus goes to the next one, after the last to the heading of the sheet', async () => {
  const room = RoomDocumentSchema.parse({ ...base, openings: [] });
  await mount(room, [korniş('a', 0.2, 1.3), korniş('b', 2, 1.3)]);
  await click('Kornişi kaldır');
  expect(orphans()).toHaveLength(1);
  expect(document.activeElement).toBe(orphans()[0]!.querySelector('button'));
  await click('Kornişi kaldır');
  expect(orphans()).toHaveLength(0);
  expect(document.activeElement?.textContent).toBe('Kapı & pencere');
});

it('GENEL-19 review 8: a rail saved with empty layers says why no curtain can be chosen while layers are off', async () => {
  const layered = [korniş('r1', 0.85, 1.5, { layers: [{}, {}] })];
  await mount(outer(win), layered);
  expect(card()).toContain('Henüz perde yok. Bu askıya perde eklenemiyor; kaldırıp yeniden ekleyin.');
  expect(button('Perde seç')).toBeUndefined();
  await act(async () => { useEditorStore.setState({ curtainLayersEnabled: true }); });
  expect(card()).not.toContain('Henüz perde yok.');
});

it('GENEL-19 review 6: a removal the locked editor refuses leaves the focus alone, then and later', async () => {
  await mount(outer(win), true);
  await act(async () => { useEditorStore.setState({ aiPhase: 'running' as never }); });
  await click('Raili kaldır');
  expect(store().scene!.curtainRails).toHaveLength(1);
  (document.activeElement as HTMLElement | null)?.blur();
  await act(async () => { useEditorStore.setState((s) => ({ aiPhase: 'idle', scene: { ...s.scene!, curtainRails: [] } })); });
  expect(document.activeElement).toBe(document.body);
});
