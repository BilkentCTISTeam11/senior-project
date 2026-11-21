// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { alongInterval, layoutRuns } from '@keyif/scene-engine';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import type { i18n as I18n } from 'i18next';
import { testI18n } from '../test-i18n';
import { dimsOf, useEditorStore } from './editor.store';
import { editorKeydown } from './editorShortcuts';
import { KitchenAnnouncer } from './KitchenAnnouncer';
import { KitchenMemberToolbar } from './KitchenMemberToolbar';
import { KitchenModuleSheet } from './KitchenModuleSheet';
import { KitchenModulePicker } from './KitchenModulePicker';
import { KitchenTargetList } from './KitchenTargetList';
import { insertTargets } from './kitchenTargets';
import { LINE_ID, lineCatalog, lineProducts } from './three/cabinetTestKit';

/** CV3-05a §6.2 / §6.4 (05a3): module editing. K2: an L in a 3.0 × 2.4 room (Q = wall 1, P = wall 4). */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(3, 2.4), ceilingHeight: 2.6,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
};
const templates = lineCatalog();
const products = lineProducts();
const s = () => useEditorStore.getState();
let root: Root;
let container: HTMLDivElement;
let i18n: I18n;

/** The member of the BASE run on `wall` (w0 = Q by default) starting at wall `u`. */
function q(u: number, wall = 'w0'): string {
  const layout = layoutRuns(room, s().scene!, null, templates);
  for (const l of layout.runs.values()) {
    if (l.run.kind !== 'BASE' || !('wallId' in l.run.wall) || l.run.wall.wallId !== wall) continue;
    const m = l.members.find((x) => Math.abs(alongInterval(l.frame!, x.t0, x.t1)[0] - u) < 1e-6);
    if (m) return m.item.id;
  }
  throw new Error(`no member at ${u}`);
}
const item = (id: string) => s().scene!.items.find((i) => i.id === id)!;
async function render(node: React.ReactNode) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>));
}
const button = (text: string | RegExp) =>
  [...container.querySelectorAll('button')].find((b) => (typeof text === 'string' ? b.textContent?.trim() === text || b.getAttribute('aria-label') === text : text.test(b.textContent ?? '')))!;
const click = (el: Element) => act(() => (el as HTMLElement).click());

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  i18n = await testI18n('tr');
  s().load({ designId: 'd', roomId: 'r', name: 'K', version: 1, room, scene: emptyScene('r'), products, templates, customFurnitureEnabled: true });
  useEditorStore.setState({ kitchenCatalog: { status: 'ready', lineId: LINE_ID } });
  s().createKitchen({ picks: [{ wallId: 'w3' }, { wallId: 'w0' }], fridge: { kind: 'SOLO', width: 0.7 } });
  useEditorStore.setState({ past: [], future: [], runNotice: null });
});
afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('insert targets (§6.2)', () => {
  it('chips only where the engine accepts the module: Q’s far end, never beside a corner module; a gap gets its own', () => {
    const dims = dimsOf(s().products);
    const targets = insertTargets(room, s().scene!, templates, dims, 'tpl-alt-dolap', 0.6);
    expect(targets.map((x) => [x.at, x.t, x.width])).toEqual([['far', 2.218, 0.6]]);
    // A 0.40 gap between the sink and the 50 (moved): a 40 fits there, without a ripple.
    s().moveModule(q(2.2), 2.6);
    s().moveModule(q(1.7), 2.1);
    const gap = insertTargets(room, s().scene!, templates, dims, 'tpl-alt-dolap', 0.6);
    // 2.618 + 0.30 is the widest standard before the wall (3.00).
    expect(gap.map((x) => [x.at, x.t, x.width])).toEqual([['far', 2.618, 0.3], ['gap', 1.7, 0.4]]);
    // A wall unit has no place in a BASE run; a 90 no longer fits at Q's far end.
    expect(insertTargets(room, s().scene!, templates, dims, 'tpl-alt-dolap', 0.9).filter((x) => x.at === 'far')[0]!.width).toBeLessThan(0.9);
  });
});

describe('palette, toolbar, module sheet', () => {
  it('a module card inserts after the selected member; without one it starts "Hedef seçin"; the price shows as tahmini (05a5c)', async () => {
    await render(
      <>
        <KitchenModulePicker />
        <KitchenTargetList />
      </>,
    );
    expect(container.textContent).toMatch(/~₺[\d.]+/);
    expect(container.textContent).not.toMatch(/TRY|\bV\b/);
    s().select(q(1.7));
    await click(container.querySelector('[data-testid="kitchen-module-card-tpl-alt-dolap"]')!);
    expect(s().scene!.items.filter((i) => i.productId === 'tpl-alt-dolap').length).toBeGreaterThan(0);
    const added = item(s().selectedId!);
    expect(added.runOffset).toBe(2.2);
    expect(s().past).toHaveLength(1);
    act(() => {
      s().undo();
      s().select(null);
    });
    await click(container.querySelector('[data-testid="kitchen-module-card-tpl-cekmeceli-alt"]')!);
    expect(s().kitchenInsert).toEqual({ productId: 'tpl-cekmeceli-alt' });
    expect(container.querySelector('[data-testid="kitchen-target-hint"]')).not.toBeNull();
  });

  it('the member toolbar: ◀ ▶ disabled on a corner module; Ayarla opens the module sheet; Kaldır closes the gap', async () => {
    await render(<KitchenMemberToolbar item={item(q(0))} />);
    expect(button('Soldakiyle yer değiştir').getAttribute('aria-disabled')).toBe('true');
    expect(button('Sağdakiyle yer değiştir').getAttribute('title')).toContain('Köşe modülünün yeri değiştirilemez');
    act(() => root.unmount());
    await render(<KitchenMemberToolbar item={item(q(0.9))} />);
    await click(button('Ayarla'));
    expect(s().kitchenModule).toBe(q(0.9));
    const sink = q(0.9);
    await click(button('Kaldır'));
    expect(s().scene!.items.some((i) => i.id === sink)).toBe(false);
    expect(item(q(0.9)).productId).toBe('tpl-alt-dolap');
  });

  it('module sheet: width chips name why a size is refused; the cm stepper is one coalesced, checked step; options; Esc closes it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // P's drawer (its chain reaches the wall): 90 would push the 45 and the scribe past the wall.
    const drawer = q(0.5, 'w3');
    await render(<KitchenModuleSheet id={drawer} />);
    const pWidths = [...container.querySelectorAll('[role="radiogroup"]')].find((g) => document.getElementById(g.getAttribute('aria-labelledby')!)?.textContent === 'Genişlik')!;
    const w90 = [...pWidths.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => b.textContent === '90 cm')!;
    expect(w90.disabled).toBe(true);
    expect(document.getElementById(w90.getAttribute('aria-describedby')!)!.textContent).toBe('Modül dizinin sonuna sığmıyor.');
    act(() => root.unmount());
    const id = q(1.7);
    act(() => s().openKitchenModule(id));
    await render(<KitchenModuleSheet id={id} />);
    const stepper = container.querySelector('[data-testid="kitchen-width-stepper"]')!;
    const plus = [...stepper.querySelectorAll('button')].find((b) => b.textContent === '+1')!;
    await click(plus);
    await click(plus);
    expect(item(id).config!.width).toBe(0.52);
    expect(s().past).toHaveLength(0);
    act(() => vi.advanceTimersByTime(700));
    expect(s().past).toHaveLength(1);
    s().undo();
    expect(item(id).config!.width).toBe(0.5);
    // Options from the declarations (hinge, shelves).
    await click(button('Sağ'));
    await click(button('Sol'));
    expect(item(id).config!.options.hinge).toBe('L');
    // Esc on the sheet closes it (the kitchen sheet stays).
    useEditorStore.setState({ sheet: 'kitchen' });
    await act(async () => container.querySelector('[data-kitchen-module] [role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(s().kitchenModule).toBeNull();
    expect(s().sheet).toBe('kitchen');
  });

  it('a blind corner shows its blind side read-only; "Konum" moves it', async () => {
    s().setCorner(0, 'BASE', { type: 'BLIND', owner: 'Q' });
    const blind = q(0.055);
    await render(<KitchenModuleSheet id={blind} />);
    expect(container.textContent).toContain('köşeye göre belirlenir');
    act(() => root.unmount());
    const panel = q(2.355);
    await render(<KitchenModuleSheet id={panel} />);
    const pos = container.querySelector('[data-testid="kitchen-position-stepper"]')!;
    await click(pos.querySelector('button[aria-label="Konum: 5 cm sağa"]')!);
    expect(item(panel).runOffset).toBe(2.405);
  });
});

describe('keys and announcements (§6.4, §6.5)', () => {
  const key = (k: string, extra: Partial<KeyboardEventInit> = {}) => editorKeydown(new KeyboardEvent('keydown', { key: k, ...extra }), () => undefined);
  it('←/→ move 1 cm (Shift 10 cm), Alt swaps, Enter opens the module sheet, Esc closes it before the kitchen sheet', () => {
    const panel = q(2.2);
    s().select(panel);
    key('ArrowRight');
    s().flushRunSteps();
    expect(item(panel).runOffset).toBe(2.21);
    key('ArrowRight', { shiftKey: true });
    s().flushRunSteps();
    expect(item(panel).runOffset).toBe(2.31);
    const sink = q(0.9);
    s().select(sink);
    key('ArrowRight', { altKey: true });
    expect(item(sink).runOffset).toBe(1.4);
    useEditorStore.setState({ sheet: 'kitchen' });
    key('Enter');
    expect(s().kitchenModule).toBe(sink);
    key('Escape');
    expect(s().kitchenModule).toBeNull();
    expect(s().sheet).toBe('kitchen');
    key('Escape');
    expect(s().sheet).toBeNull();
  });

  it('a refusal is announced in the live region with its text', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await render(<KitchenAnnouncer />);
    act(() => void s().swapModule(q(0), 1));
    act(() => vi.advanceTimersByTime(100));
    const live = container.querySelector('[data-testid="kitchen-notice"]')!;
    expect(live.getAttribute('role')).toBe('status');
    expect(live.textContent).toBe('Köşe modülünün yeri değiştirilemez; köşe türünü Dizi sekmesinden değiştir.');
  });
});

describe('phone test: close X, list chevron, grouped module sheet', () => {
  it('the target bar has a 44 px X ("Hedef seçmeyi kapat") that leaves "Hedef seçin"', async () => {
    await render(<KitchenTargetList />);
    act(() => s().setKitchenInsert({ productId: 'tpl-cekmeceli-alt' }));
    const x = container.querySelector<HTMLButtonElement>('[data-testid="kitchen-target-close"]')!;
    expect(x.getAttribute('aria-label')).toBe('Hedef seçmeyi kapat'); // not the sheet's own "Kapat" (m7)
    expect(x.className).toContain('size-11');
    expect(x.className).toContain('active:');
    await click(x);
    expect(s().kitchenInsert).toBeNull();
    expect(container.querySelector('[data-testid="kitchen-target-hint"]')).toBeNull();
  });

  it('"Dizideki modüller" is a toggle with aria-expanded and a chevron that turns', async () => {
    const { KitchenModuleList } = await import('./KitchenModuleList');
    await render(<KitchenModuleList />);
    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="kitchen-module-list-toggle"]')!;
    const body = container.querySelector<HTMLElement>('[data-testid="kitchen-module-list"]')!;
    const chevron = toggle.querySelector('svg')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-controls')).toBe(body.id);
    expect(chevron.getAttribute('class')).toContain('rotate-180');
    await click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(body.hidden).toBe(true);
    expect(chevron.getAttribute('class')).not.toContain('rotate-180');
  });

  it('the module sheet groups its controls: Ölçüler open, the rest collapsed, each a disclosure', async () => {
    await render(<KitchenModuleSheet id={q(1.7)} />);
    const group = (k: string) => container.querySelector<HTMLElement>(`[data-testid="kitchen-group-${k}"]`)!;
    const toggle = (k: string) => group(k).querySelector<HTMLButtonElement>(':scope > h3 > button')!;
    expect(toggle('size').textContent).toBe('Ölçüler');
    expect(toggle('size').getAttribute('aria-expanded')).toBe('true');
    for (const k of ['position', 'more']) {
      expect(toggle(k).getAttribute('aria-expanded')).toBe('false');
      expect(document.getElementById(toggle(k).getAttribute('aria-controls')!)!.hidden).toBe(true);
    }
    await click(toggle('position'));
    expect(toggle('position').getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(toggle('position').getAttribute('aria-controls')!)!.hidden).toBe(false);
    // Every stepper / chip button carries a pressed style.
    for (const b of container.querySelectorAll('[data-testid="kitchen-width-stepper"] button')) expect(b.className).toContain('active:');
  });
});

