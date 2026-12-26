// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Vec2 } from '@keyif/scene-schema';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as AuthApi from '../auth/auth.api';
import { useAuthStore } from '../auth/auth.store';
import i18n from '../i18n';
import type * as AiCard from '../rooms/AiRoomDraftCard';
import { clearRoomDraft, writeRoomDraft, type RoomDraft } from '../rooms/roomDraft';
import { RoomConfiguratorPage } from './RoomConfiguratorPage';

/** docs/tasks/pro/PRO-V2-14-mm-input.md, PR 2b: drawing an outline with a mouse, a finger and the keys. The sheet is 480 x 384 px, 40 px to a metre. */
const me = vi.hoisted(() => ({ proTools: true }));
vi.mock('../auth/auth.api', async (importOriginal) => ({
  ...(await importOriginal<typeof AuthApi>()),
  useMe: () => ({ data: { entitlements: { aiEnabled: true, proTools: me.proTools } } }),
}));
/** The AI card is drawn with every drawing of the page: its count is the page's. */
const page = vi.hoisted(() => ({ renders: 0 }));
vi.mock('../rooms/AiRoomDraftCard', async (importOriginal) => {
  const real = await importOriginal<typeof AiCard>();
  return { ...real, AiRoomDraftCard: (props: Parameters<typeof real.AiRoomDraftCard>[0]) => { page.renders += 1; return real.AiRoomDraftCard(props); } };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const USER = 'draw-user';
let root: Root | undefined;
let container: HTMLElement;
let sent: { path: string; body: { floorPolygon?: Vec2[] } }[];
let wide: boolean;
let coarse: boolean;
let mediaChanged: (() => void)[];

const json = (payload: unknown) => new Response(JSON.stringify(payload), { status: 201, headers: { 'content-type': 'application/json' } });
async function mount() {
  sent = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ path: String(input).replace('/api/v1', ''), body: JSON.parse(String(init?.body ?? '{}')) as { floorPolygon?: Vec2[] } });
    return json({ id: 'one', name: 'Oda' });
  }));
  const router = createMemoryRouter([{ path: '/', element: <RoomConfiguratorPage /> }, { path: '/editor/:id', element: <p>editor-opened</p> }]);
  container = document.createElement('div');
  document.body.append(container);
  await act(async () => {
    root = createRoot(container);
    root.render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
  });
}
const one = <T extends Element = HTMLElement>(selector: string) => container.querySelector<T>(selector)!;
const all = (id: string) => [...container.querySelectorAll(`[data-testid="${id}"]`)];
const texts = (id: string) => all(id).map((x) => x.textContent);
const sheet = () => one('[data-testid="wall-drawing"]');
const button = (name: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(name) || b.getAttribute('aria-label') === name)!;
const press = (name: string) => act(async () => button(name).click());
const field = (label: string) => document.getElementById([...container.querySelectorAll('label')].find((l) => l.textContent === label)!.htmlFor) as HTMLInputElement;
const said = () => one('[data-testid="said"]').textContent!.replace('\u00a0', '');
const refusal = () => one('[data-testid="draw-refusal"]')?.textContent ?? null;
const write = (element: HTMLInputElement, text: string) => act(async () => {
  element.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, text);
  element.dispatchEvent(new Event('input', { bubbles: true }));
});
const key = (name: string, on: Element = document.activeElement!, more: KeyboardEventInit = {}) => act(async () => {
  on.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more }));
  on.dispatchEvent(new KeyboardEvent('keyup', { key: name, bubbles: true }));
});
const keys = async (...names: string[]) => { for (const name of names) await key(name); };
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
interface PointerMore { kind?: string; id?: number; button?: number; alt?: boolean }
/** The buttons of the mouse that are down, as the browser tells them with each event. */
let held = 0;
const send = (type: string, [x, z]: readonly [number, number], more: PointerMore) => {
  if (type === 'pointerdown') held |= [1, 4, 2][more.button ?? 0]!;
  if (type === 'pointerup') held = 0;
  // React makes `pointerleave` of `pointerout`.
  const event = new MouseEvent(type === 'pointerleave' ? 'pointerout' : type, { bubbles: true, cancelable: true, clientX: x * 40, clientY: z * 40, button: more.button ?? 0, buttons: held, altKey: more.alt });
  sheet().dispatchEvent(Object.assign(event, { pointerType: more.kind ?? 'mouse', pointerId: more.id ?? 1 }));
};
/** One pointer event, in metres on the sheet as it opens, and the frame after it. */
const pointer = (type: string, at: readonly [number, number], more: PointerMore = {}) => act(async () => {
  send(type, at, more);
  await frame();
});
/** The same without waiting for a frame. */
const atOnce = (type: string, at: readonly [number, number], more: PointerMore = {}) => act(() => send(type, at, more));
const touch = (id: number) => ({ kind: 'touch', id });
/** Frames that run only when the test says so. */
const holdFrames = () => {
  const waiting = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.stubGlobal('requestAnimationFrame', (work: FrameRequestCallback) => { waiting.set(++id, work); return id; });
  vi.stubGlobal('cancelAnimationFrame', (which: number) => waiting.delete(which));
  return { waiting, run: () => act(() => { const now = [...waiting.values()]; waiting.clear(); now.forEach((work) => work(0)); }) };
};
const click = async (...at: [number, number][]) => { for (const p of at) { await pointer('pointermove', p); await pointer('pointerdown', p); await pointer('pointerup', p); } };
const finger = (type: string, at: readonly [number, number], id = 7) => pointer(type, at, { kind: 'touch', id });
const tap = async (...at: [number, number][]) => { for (const p of at) { await finger('pointerdown', p); await finger('pointerup', p); } };
const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const save = async () => { await press('Kaydet ve düzenleyiciyi aç'); await wait(20); };
const freeform = async () => { await mount(); await press('Serbest çizim'); };
const kept = async (draft: Partial<RoomDraft>) => {
  writeRoomDraft(USER, { mode: 'freeform', name: 'Oda', ceilingCm: '270', widthCm: '400', depthCm: '300', quickOpenings: [], points: [], closed: false, freeformOpenings: [], structures: null, ...draft });
  await mount();
};

beforeEach(async () => {
  await i18n.changeLanguage('tr');
  vi.stubEnv('VITE_MM_INPUT', '1');
  localStorage.clear();
  me.proTools = true;
  wide = true;
  coarse = false;
  held = 0;
  mediaChanged = [];
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() { return (wide && query.includes('min-width')) || (coarse && query.includes('coarse')); },
    addEventListener: (_: string, changed: () => void) => mediaChanged.push(changed),
    removeEventListener: () => undefined,
  }));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(480);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(384);
  Element.prototype.scrollIntoView = () => undefined;
  useAuthStore.setState({ accessToken: 'test.token', principal: { id: USER, email: 'draw@test.local', role: 'END_USER' } });
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
  clearRoomDraft();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  useAuthStore.getState().clear();
});

describe('mouse', () => {
  it('corners by click, closed on the first one, saved as drawn', async () => {
    await freeform();
    await click([1, 1], [5, 1.1], [5.05, 4], [1.04, 4.02]);
    expect(texts('drawn-length')).toEqual(['4000 mm', '3000 mm', '4000 mm']);
    await click([1.1, 1.1]);
    expect(sheet()).toBeNull();
    expect(said()).toBe('Oda kapandı, 4 duvar.');
    expect(document.activeElement).toBe(one('[data-testid="wall-tools"] select'));
    await save();
    expect(sent[0]!.body.floorPolygon).toHaveLength(4);
    const [xs, zs] = [0, 1].map((axis) => sent[0]!.body.floorPolygon!.map((p) => p[axis]!)) as [number[], number[]];
    expect([Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)]).toEqual([4, 3]);
  });

  it('a mouse that rests on the corner it just placed shows no next wall, so the new corner is not red', async () => {
    await freeform();
    await click([1, 1], [5, 1]);
    expect(all('next-corner')).toEqual([]);
    expect(sheet().querySelector('[class*="danger"]')).toBeNull();
    await pointer('pointermove', [5, 3]);
    expect(all('next-corner')).toHaveLength(1);
    // A second click there is still refused with its reason.
    await click([5, 1]);
    expect(texts('drawn-length')).toEqual(['4000 mm']);
    expect(refusal()).toBe('Burada zaten bir köşe var. Köşeyi başka bir yere koy.');
    // The sentence goes as soon as the mouse is on a good place, and not before.
    await pointer('pointermove', [5.04, 1]);
    expect(refusal()).not.toBeNull();
    await pointer('pointermove', [5, 3]);
    expect(refusal()).toBeNull();
  });

  it('a wall too short or too long by the mouse is refused in words about the corner, not about a typed value', async () => {
    await freeform();
    await click([1, 1]);
    await press('Yakala');
    await click([1.05, 1]);
    expect(refusal()).toBe('Duvar en az 100 mm olmalı. Köşeyi başka bir yere koy.');
    for (let i = 0; i < 5; i++) await press('Uzaklaştır');
    await click([11.9, 5]);
    expect(refusal()).toBe('Duvar en çok 30000 mm olabilir. Köşeyi başka bir yere koy.');
  });

  it('Alt leaves the millimetre under the mouse, and Shift is let go when the window loses the focus', async () => {
    await freeform();
    await click([1, 1]);
    await pointer('pointermove', [3.025, 1]);
    expect(texts('live-length')).toEqual(['2000 mm · 0°']);
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true })); });
    expect(texts('live-length')).toEqual(['2025 mm · 0°']);
    await pointer('pointerdown', [3.025, 1], { alt: true });
    await pointer('pointerup', [3.025, 1], { alt: true });
    expect(texts('drawn-length')).toEqual(['2025 mm']);
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt' })); });
    await pointer('pointermove', [5, 2.5]);
    const straight = texts('live-length');
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true })); });
    expect(texts('live-length')).not.toEqual(straight);
    await act(async () => { window.dispatchEvent(new Event('blur')); });
    expect(texts('live-length')).toEqual(straight);
  });

  it('a typed length goes where the mouse points; the preview shows it, and Enter in the field places it', async () => {
    await freeform();
    await click([1, 1]);
    await write(field('Uzunluk (mm)'), '3857');
    await pointer('pointermove', [3, 1.3]);
    expect(texts('live-length')).toEqual(['3857 mm · 0°']);
    await key('Enter', field('Uzunluk (mm)'));
    expect(texts('drawn-length')).toEqual(['3857 mm']);
    expect(field('Uzunluk (mm)').value).toBe('');
    expect(document.activeElement).toBe(field('Uzunluk (mm)'));
    expect(said()).toBe('1. duvar, 3857 mm, 0 derece.');
  });

  it('Shift turns the right angles around while it is held, F8 for good', async () => {
    await freeform();
    await click([1, 1]);
    await pointer('pointermove', [3, 2.5]);
    expect(texts('live-length')).toEqual(['2000 mm · 0°']);
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true })); });
    expect(texts('live-length')).toEqual(['2500 mm · 323,1°']);
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift' })); });
    expect(texts('live-length')).toEqual(['2000 mm · 0°']);
    await key('F8', sheet());
    expect(button('Dik açı').getAttribute('aria-pressed')).toBe('false');
    expect(texts('live-length')).toEqual(['2500 mm · 323,1°']);
  });

  it('names the guide the corner is caught on, and shows a refused wall before the press', async () => {
    await freeform();
    await click([1, 1], [5, 1], [5, 4]);
    await pointer('pointermove', [1.1, 4]);
    expect(texts('guide-name')).toEqual(['Kesişim']);
    expect(all('guide').length).toBeGreaterThan(0);
    await pointer('pointermove', [5, 2]);
    expect(one('[data-testid="next-corner"]').getAttribute('class')).toContain('danger');
    await click([5, 2]);
    expect(refusal()).toBe('2. ve 3. duvar neredeyse üst üste gelir. Köşeyi başka bir yere koy.');
    expect(said()).toBe(refusal());
    expect(all('drawn-corner')).toHaveLength(3);
    await pointer('pointerleave', [5, 2]);
    expect(all('next-corner')).toHaveLength(0);
  });

  it('let go outside, or another button, places nothing', async () => {
    await freeform();
    await pointer('pointerdown', [1, 1]);
    await pointer('pointerleave', [-1, 1]);
    await pointer('pointerup', [2, 2]);
    await pointer('pointerdown', [1, 1], { button: 2 });
    await pointer('pointerup', [1, 1], { button: 2 });
    expect(all('drawn-corner')).toHaveLength(0);
  });

  it('the middle button and Space move the view and place nothing', async () => {
    await freeform();
    await click([1, 1]);
    const x = () => Number(one('[data-testid="drawn-corner"]').getAttribute('cx'));
    expect(x()).toBeCloseTo(40);
    await pointer('pointerdown', [3, 3], { button: 1 });
    await pointer('pointermove', [5, 3]);
    await pointer('pointerup', [5, 3], { button: 1 });
    expect(x()).toBeCloseTo(120);
    await act(async () => { sheet().focus(); sheet().dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })); });
    await pointer('pointerdown', [3, 3]);
    await pointer('pointermove', [2, 3]);
    await pointer('pointerup', [2, 3]);
    expect(x()).toBeCloseTo(80);
    expect(all('drawn-corner')).toHaveLength(1);
  });

  it('a middle button let go outside the window ends the move of the view', async () => {
    await freeform();
    await click([1, 1]);
    const x = () => Number(one('[data-testid="drawn-corner"]').getAttribute('cx'));
    await pointer('pointerdown', [3, 3], { button: 1 });
    await pointer('pointermove', [4, 3]);
    expect(x()).toBeCloseTo(80);
    held = 0;
    await pointer('pointermove', [6, 3]);
    expect(x()).toBeCloseTo(80);
    expect(all('next-corner')).toHaveLength(1);
  });

  it('a typed wall that ends outside the sheet brings its end into view', async () => {
    await freeform();
    await click([10, 1]);
    await write(field('Uzunluk (mm)'), '5000');
    await write(field('Açı (°)'), '0');
    await press('Ekle');
    expect(Number(all('drawn-corner')[1]!.getAttribute('cx'))).toBeLessThanOrEqual(480 - 36);
  });

  it('a wheel zooms only a sheet that is worked on; beside that the page scrolls', async () => {
    await freeform();
    const wheel = async () => { const event = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }); await act(async () => { sheet().dispatchEvent(event); }); return event.defaultPrevented; };
    expect(await wheel()).toBe(false);
    act(() => sheet().focus());
    expect(await wheel()).toBe(true);
  });
});

describe('keys only', () => {
  it('a room of 3850 x 2400 mm, one wall taken back, a door wall by its list', async () => {
    await freeform();
    act(() => sheet().focus());
    await keys('Enter');
    expect(said()).toBe('İlk köşe kondu.');
    await keys('ArrowRight', '3');
    // The digit goes to the field, with the focus.
    expect(document.activeElement).toBe(field('Uzunluk (mm)'));
    expect(field('Uzunluk (mm)').value).toBe('3');
    await write(field('Uzunluk (mm)'), '3850');
    await keys('Enter');
    await write(field('Uzunluk (mm)'), '999');
    await keys('ArrowDown', 'Enter');
    act(() => sheet().focus());
    await keys('Backspace');
    expect(said()).toBe('Son köşe silindi.');
    await write(field('Uzunluk (mm)'), '2400');
    await keys('ArrowDown', 'Enter');
    await write(field('Uzunluk (mm)'), '3850');
    act(() => sheet().focus());
    await keys('ArrowLeft', 'Enter');
    expect(texts('drawn-length')).toEqual(['3850 mm', '2400 mm', '3850 mm']);
    await press('Kapat');
    expect(document.activeElement).toBe(one('[data-testid="wall-tools"] select'));
    await save();
    const polygon = sent[0]!.body.floorPolygon!;
    expect(polygon.map((p, i) => Math.round(Math.hypot(polygon[(i + 1) % 4]![0] - p[0], polygon[(i + 1) % 4]![1] - p[1]) * 1e6) / 1000)).toEqual(expect.arrayContaining([3850, 2400]));
  });

  it('digits typed on the sheet are added to the length', async () => {
    await freeform();
    act(() => sheet().focus());
    await keys('Enter');
    for (const digit of ['3', '8', '5']) await key(digit, sheet());
    expect(field('Uzunluk (mm)').value).toBe('385');
  });

  it('a key that is held down counts once: Enter, Backspace and F8 on the sheet, Enter in the bar', async () => {
    await freeform();
    await click([1, 1], [5, 1], [5, 4]);
    act(() => sheet().focus());
    const again = { repeat: true };
    await key('F8', sheet());
    await key('F8', sheet(), again);
    expect(button('Dik açı').getAttribute('aria-pressed')).toBe('false');
    await key('Backspace', sheet());
    await key('Backspace', sheet(), again);
    expect(all('drawn-corner')).toHaveLength(2);
    await pointer('pointermove', [8, 5]);
    await key('Enter', sheet(), again);
    expect(all('drawn-corner')).toHaveLength(2);
    await write(field('Uzunluk (mm)'), '3000');
    await key('Enter', field('Uzunluk (mm)'));
    await key('Enter', field('Uzunluk (mm)'), again);
    expect(all('drawn-corner')).toHaveLength(3);
    // In the text of a field a held key is the field's own.
    const event = new KeyboardEvent('keydown', { key: 'Backspace', repeat: true, bubbles: true, cancelable: true });
    act(() => void field('Uzunluk (mm)').dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
    const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
    act(() => void button('Geri al').dispatchEvent(held));
    expect(held.defaultPrevented).toBe(true);
  });

  it('a held arrow or Escape says its sentence once; in a field left and right stay with the text', async () => {
    await freeform();
    act(() => sheet().focus());
    await keys('Enter', 'ArrowLeft');
    const text = () => one('[data-testid="said"]').textContent;
    const once = async (name: string, on: Element) => {
      await key(name, on);
      const first = text();
      for (let i = 0; i < 3; i++) await key(name, on, { repeat: true });
      expect(text(), name).toBe(first);
    };
    for (const name of ['ArrowRight', 'ArrowDown', 'Escape']) await once(name, sheet());
    // Held, Escape does not go on to leave the sheet.
    expect(document.activeElement).toBe(sheet());
    const length = field('Uzunluk (mm)');
    await write(length, '3850');
    for (const name of ['ArrowUp', 'ArrowDown', 'Escape']) await once(name, length);
    for (const [name, taken] of [['ArrowLeft', false], ['ArrowRight', false], ['Backspace', false], ['ArrowUp', true]] as const) {
      const event = new KeyboardEvent('keydown', { key: name, repeat: true, bubbles: true, cancelable: true });
      act(() => void length.dispatchEvent(event));
      expect(event.defaultPrevented, name).toBe(taken);
    }
  });

  it('what an arrow, F8 and Escape did is said, on the sheet and in the fields', async () => {
    await freeform();
    act(() => sheet().focus());
    await keys('Enter', 'ArrowLeft');
    expect(said()).toBe('Yön: Sola.');
    await keys('F8');
    expect(said()).toBe('Dik açı kapalı.');
    await keys('F8');
    expect(said()).toBe('Dik açı açık.');
    await keys('Escape');
    expect(said()).toBe('Yazılan silindi.');
    act(() => field('Uzunluk (mm)').focus());
    await keys('ArrowDown');
    expect(said()).toBe('Yön: Aşağı.');
    await keys('F8');
    expect(said()).toBe('Dik açı kapalı.');
    await keys('Escape');
    expect(said()).toBe('Yazılan silindi.');
  });

  it('the sheet names its keys', async () => {
    await freeform();
    const named = document.getElementById(sheet().getAttribute('aria-describedby')!)!.textContent;
    for (const name of ['Enter', 'ok tuşları', 'rakamlar', 'F8', 'Esc']) expect(named).toContain(name);
  });

  it('Escape takes back what was typed, then leaves the sheet; arrows do not scroll, the zoom keys of the browser stay its own', async () => {
    await freeform();
    act(() => sheet().focus());
    await keys('Enter', 'ArrowUp');
    expect(button('Ekle').getAttribute('aria-disabled')).toBeNull();
    await keys('Escape');
    expect(button('Ekle').getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(sheet());
    await keys('Escape');
    expect(document.activeElement).toBe(field('Uzunluk (mm)'));
    const event = (name: string, more = {}) => { const e = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more }); act(() => void sheet().dispatchEvent(e)); return e.defaultPrevented; };
    expect(event('ArrowDown')).toBe(true);
    expect(event('0', { ctrlKey: true })).toBe(false);
    expect(event('Tab')).toBe(false);
  });
});

describe('what is missing or refused is said, in the sheet and in the live region', () => {
  it('no direction, no length, too few corners, a separator, a wrong angle', async () => {
    await freeform();
    expect(sheet().parentElement!.textContent).toContain('Köşe eklemek için alana dokun ya da uzunluk yaz.');
    await press('Kapat');
    expect(refusal()).toBe('Kapatmak için en az 3 köşe gerekir. Önce köşe ekle.');
    await press('Ekle');
    expect(all('drawn-corner')).toHaveLength(1);
    await write(field('Uzunluk (mm)'), '3850');
    expect(refusal()).toBeNull();
    await press('Ekle');
    expect(refusal()).toBe('Önce bir yön seç: ok tuşu, açı ya da işaretçi.');
    await write(field('Uzunluk (mm)'), '3.850');
    await write(field('Açı (°)'), '0');
    await press('Ekle');
    expect(refusal()).toBe('Milimetreyi ayraçsız yaz: 3850.');
    expect(field('Uzunluk (mm)').getAttribute('aria-invalid')).toBe('true');
    await write(field('Uzunluk (mm)'), '99');
    await press('Ekle');
    expect(said()).toBe('100 ile 30000 mm arasında bir değer yaz.');
    // A good place of the mouse does not make a wrong text right.
    await pointer('pointermove', [8, 2]);
    expect(refusal()).toBe('100 ile 30000 mm arasında bir değer yaz.');
    await pointer('pointerleave', [8, 2]);
    await write(field('Uzunluk (mm)'), '3850');
    await write(field('Açı (°)'), '400');
    await press('Ekle');
    expect(refusal()).toBe('0 ile 360 arasında bir açı yaz.');
    expect(all('drawn-corner')).toHaveLength(1);
    // The same refusal twice is another text for the region, so it is read again.
    const before = one('[data-testid="said"]').textContent;
    await press('Ekle');
    expect(one('[data-testid="said"]').textContent).not.toBe(before);
  });

  it('the length fields of the rectangle and of the wall list too, once', async () => {
    await mount();
    await write(field('Genişlik (mm)'), '3.850');
    await act(async () => field('Genişlik (mm)').blur());
    expect(said()).toBe('Milimetreyi ayraçsız yaz: 3850.');
  });

  it('walls that cross are red and named, and may be closed', async () => {
    await freeform();
    await press('Dik açı');
    await click([1, 1], [5, 1], [5, 4], [3, 0.2]);
    expect(all('drawn-wall').map((w) => w.getAttribute('class')!.includes('danger'))).toEqual([true, false, true]);
    expect(sheet().parentElement!.textContent).toContain('Kırmızı duvarlar kesişiyor.');
    expect(said()).toContain('3. duvar');
    expect(said()).toContain('Kırmızı duvarlar kesişiyor.');
    // Said once, not with every wall after it.
    await click([2, 0.2]);
    expect(said()).not.toContain('kesişiyor');
  });

  it('walls that cross are said when the last wall makes them', async () => {
    await freeform();
    await press('Dik açı');
    await click([1, 1], [5, 1], [1, 4], [5, 4]);
    expect(said()).not.toContain('kesişiyor');
    await press('Kapat');
    expect(said()).toContain('Oda kapandı, 4 duvar.');
    expect(said()).toContain('Kırmızı duvarlar kesişiyor.');
  });

  it('a wall that ends beside the first corner is refused with the way out, and "Kapat" closes the room', async () => {
    await freeform();
    await click([1, 1], [5, 1], [5, 4], [1, 4]);
    await write(field('Uzunluk (mm)'), '2997');
    await write(field('Açı (°)'), '90');
    await press('Ekle');
    expect(refusal()).toBe("Bu köşe ilk köşeye çok yakın. Odayı kapatmak için Kapat'a bas.");
    expect(said()).toBe(refusal());
    await press('Kapat');
    expect(sheet()).toBeNull();
    expect(said()).toBe('Oda kapandı, 4 duvar. Son duvar 3000 mm oldu.');
    expect(texts('last-wall')).toEqual(['Son duvar 3000 mm oldu.']);
    // Gone with the next change of the walls.
    await press('Son köşeyi geri al');
    await click([1.1, 1.1]);
    expect(all('last-wall')).toHaveLength(0);
  });

  it('what closing made of the last wall is told in the unit that is shown, until a wall changes', async () => {
    await kept({ points: [[1, 1], [5, 1], [5, 4], [1, 4], [1, 1.03]] });
    await press('Kapat');
    expect(texts('last-wall')).toEqual(['Son duvar 3000 mm oldu.']);
    await press('cm');
    expect(texts('last-wall')).toEqual(['Son duvar 300 cm oldu.']);
    await write(field('Uzunluk (cm)'), '350');
    await key('Enter');
    expect(all('last-wall')).toHaveLength(0);
    // The page remembers the unit beyond this test.
    await press('mm');
  });

  it('a room that "Kapat" cannot close for its last corner: the way out is "Geri al"', async () => {
    await kept({ points: [[1, 1], [5, 1], [9, 1]] });
    await press('Kapat');
    expect(refusal()).toBe('2. ve 3. duvar neredeyse üst üste gelir. Geri al\'a bas, sonra son köşeyi başka bir yere koy.');
  });

  it('a kept drawing that ends beside its first corner can be closed', async () => {
    await kept({ points: [[1, 1], [5, 1], [5, 4], [1, 4], [1, 1.03]] });
    await press('Kapat');
    expect(sheet()).toBeNull();
    expect(texts('last-wall')).toEqual(['Son duvar 3000 mm oldu.']);
  });
});

describe('finger', () => {
  beforeEach(() => { wide = false; });

  it('a tap places a corner, "Geri al" takes it back', async () => {
    await freeform();
    await tap([1, 1], [5, 1]);
    expect(texts('drawn-length')).toEqual(['4000 mm']);
    await press('Geri al');
    expect(all('drawn-corner')).toHaveLength(1);
    // Without a finger there is no pointer left that could point.
    expect(all('next-corner')).toHaveLength(0);
  });

  it('closing with a tap leaves the page where it is, "Kapat" may bring the wall list into view', async () => {
    const focused = vi.spyOn(HTMLSelectElement.prototype, 'focus');
    await freeform();
    await tap([1, 1], [5, 1], [5, 4], [1, 4], [1.1, 1.1]);
    expect(sheet()).toBeNull();
    expect(focused).toHaveBeenLastCalledWith({ preventScroll: true });
    await press('Son köşeyi geri al');
    await press('Kapat');
    expect(focused).toHaveBeenLastCalledWith({ preventScroll: false });
  });

  it('a finger that taps catches from 24 px away and the corner goes there', async () => {
    await freeform();
    await tap([2, 2], [6, 2], [6, 5], [2.5, 5]);
    expect(texts('drawn-length')).toEqual(['4000 mm', '3000 mm', '4000 mm']);
  });

  it('one of two fingers that leaves before the frame leaves no work behind', async () => {
    await freeform();
    await tap([3, 3]);
    for (const end of ['pointerup', 'pointercancel']) {
      const frames = holdFrames();
      atOnce('pointerdown', [2, 3], touch(1));
      atOnce('pointerdown', [4, 3], touch(2));
      atOnce('pointermove', [1, 3], touch(1));
      expect(frames.waiting.size).toBe(1);
      atOnce(end, [4, 3], touch(2));
      expect(() => frames.run()).not.toThrow();
      atOnce('pointerup', [1, 3], touch(1));
      frames.run();
      expect(all('drawn-corner')).toHaveLength(1);
    }
  });

  it('of three fingers one leaves: the view does not jump', async () => {
    await freeform();
    await tap([3, 3]);
    const x = () => Number(one('[data-testid="drawn-corner"]').getAttribute('cx'));
    const frames = holdFrames();
    atOnce('pointerdown', [2, 3], touch(1));
    atOnce('pointerdown', [4, 3], touch(2));
    atOnce('pointerdown', [8, 3], touch(3));
    atOnce('pointerup', [2, 3], touch(1));
    const before = x();
    atOnce('pointermove', [8.01, 3], touch(3));
    frames.run();
    expect(Math.abs(x() - before)).toBeLessThan(3);
  });

  it('a second finger ends the rest of the first: no magnifier comes', async () => {
    await freeform();
    await finger('pointerdown', [2, 3], 1);
    await finger('pointerdown', [4, 3], 2);
    await finger('pointerup', [4, 3], 2);
    await wait(260);
    expect(all('loupe')).toHaveLength(0);
    await finger('pointerup', [2, 3], 1);
    expect(all('drawn-corner')).toHaveLength(0);
  });

  it('a tablet has the arrows too, and they stay where they are', async () => {
    wide = true;
    coarse = true;
    await freeform();
    expect(button('Sağa')).toBeDefined();
    await tap([1, 1]);
    await write(field('Uzunluk (mm)'), '3850');
    await press('Sağa');
    await press('Ekle');
    expect(texts('drawn-length')).toEqual(['3850 mm']);
    expect(button('Sağa')).toBeDefined();
  });

  it('with a mouse only the bar has no arrows', async () => {
    wide = true;
    await freeform();
    expect(button('Sağa')).toBeUndefined();
  });

  it('beside the first corner "Kapat" is at hand although a length is typed', async () => {
    await freeform();
    await tap([1, 1], [5, 1], [5, 4], [1, 4]);
    await write(field('Uzunluk (mm)'), '2990');
    await press('Yukarı');
    await press('Ekle');
    expect(refusal()).toContain('ilk köşeye çok yakın');
    await press('Kapat');
    expect(texts('last-wall')).toEqual(['Son duvar 3000 mm oldu.']);
  });

  it('turning the phone keeps the focus in the field, with its text', async () => {
    await freeform();
    await tap([1, 1]);
    await write(field('Uzunluk (mm)'), '2400');
    await act(async () => { wide = true; mediaChanged.forEach((changed) => changed()); });
    expect(document.activeElement).toBe(field('Uzunluk (mm)'));
    expect(field('Uzunluk (mm)').value).toBe('2400');
    await write(field('Açı (°)'), '90');
    await act(async () => { wide = false; mediaChanged.forEach((changed) => changed()); });
    expect(document.activeElement).toBe(field('Açı (°)'));
    act(() => field('Açı (°)').blur());
    await act(async () => { wide = true; mediaChanged.forEach((changed) => changed()); });
    expect(document.activeElement).toBe(document.body);
  });

  it('a swipe that the page takes for scrolling places nothing, nor one that it does not take', async () => {
    await freeform();
    await finger('pointerdown', [3, 3]);
    await finger('pointermove', [3, 2.5]);
    await finger('pointercancel', [3, 2.4]);
    await finger('pointerdown', [3, 3]);
    await finger('pointermove', [3, 2.5]);
    await finger('pointerup', [3, 2]);
    expect(all('drawn-corner')).toHaveLength(0);
  });

  it('resting aims: the magnifier shows the corner, it follows the finger, and lifting places it', async () => {
    await freeform();
    await tap([1, 1]);
    await finger('pointerdown', [4, 1]);
    expect(all('loupe')).toHaveLength(0);
    const scroll = () => { const e = new Event('touchmove', { bubbles: true, cancelable: true }); Object.assign(e, { touches: [1] }); sheet().dispatchEvent(e); return e.defaultPrevented; };
    expect(scroll()).toBe(false);
    await wait(260);
    expect(all('loupe')).toHaveLength(1);
    expect(scroll()).toBe(true);
    await finger('pointermove', [4.62, 1.2]);
    expect(texts('live-length')).toEqual(['3600 mm · 0°']);
    // On the side away from the finger.
    expect(Number(one('[data-testid="loupe"] text').getAttribute('x'))).toBeGreaterThan(240);
    await finger('pointermove', [8, 1.2]);
    expect(Number(one('[data-testid="loupe"] text').getAttribute('x'))).toBeLessThan(240);
    await finger('pointerup', [4.62, 1.2]);
    expect(texts('drawn-length')).toEqual(['3600 mm']);
    expect(all('loupe')).toHaveLength(0);
  });

  it('a tap catches a guide from 24 px away, an aiming finger from 12 px: the magnifier shows where it is', async () => {
    await freeform();
    await tap([2, 2], [6, 2], [6, 5]);
    await finger('pointerdown', [2.5, 5]);
    expect(texts('guide-name')).toEqual(['Kesişim']);
    await wait(260);
    expect(texts('guide-name')).toEqual([]);
    expect(texts('live-length')).toEqual(['3500 mm · 180°']);
    await finger('pointermove', [2.2, 5]);
    expect(texts('live-length')).toEqual(['4000 mm · 180°']);
  });

  it('sideways aims at once; lifted outside the sheet it places nothing', async () => {
    await freeform();
    await finger('pointerdown', [4, 3]);
    await finger('pointermove', [5, 3.1]);
    expect(all('loupe')).toHaveLength(1);
    await finger('pointermove', [13, 3]);
    expect(all('next-corner')).toHaveLength(0);
    await finger('pointerup', [13, 3]);
    expect(all('drawn-corner')).toHaveLength(0);
  });

  it('two fingers move and zoom the view and place nothing, also when one of them stays longer', async () => {
    await freeform();
    await tap([3, 3]);
    const at = () => ['cx', 'cy'].map((a) => Number(one('[data-testid="drawn-corner"]').getAttribute(a)));
    expect(at()).toEqual([120, 120]);
    await finger('pointerdown', [2, 3], 1);
    await finger('pointerdown', [4, 3], 2);
    await finger('pointermove', [1, 3], 1);
    await finger('pointermove', [5, 3], 2);
    expect(at()[0]).toBeCloseTo(120);
    const edge = () => all('drawn-corner').length;
    await finger('pointerup', [5, 3], 2);
    await finger('pointermove', [2, 5], 1);
    await finger('pointerup', [2, 5], 1);
    expect(edge()).toBe(1);
    await tap([5, 3]);
    // Twice as near: 2 m of the sheet as it opened are 1 m now.
    expect(texts('drawn-length')).toEqual(['1000 mm']);
  });

  it('the bar stands where the save bar stood; the arrows come while a length is typed, and "Araçlar" opens the rest', async () => {
    await freeform();
    expect(button('Kaydet ve düzenleyiciyi aç')).toBeUndefined();
    expect(button('Sağa')).toBeUndefined();
    await tap([1, 1]);
    await write(field('Uzunluk (mm)'), '3850');
    expect(button('Geri al')).toBeUndefined();
    await press('Sağa');
    expect(button('Sağa').getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(field('Uzunluk (mm)'));
    await press('Ekle');
    expect(texts('drawn-length')).toEqual(['3850 mm']);
    await press('Araçlar');
    expect(document.activeElement).not.toBe(field('Uzunluk (mm)'));
    for (const name of ['Yakala', 'Yakınlaştır', 'Uzaklaştır', 'Sığdır', 'Temizle']) expect(button(name), name).toBeDefined();
    act(() => field('Uzunluk (mm)').focus());
    expect(button('Sığdır')).toBeUndefined();
    await press('Araçlar');
    await press('Temizle');
    expect(all('drawn-corner')).toHaveLength(0);
    expect(said()).toBe('Çizim silindi.');
    await tap([1, 1], [5, 1], [5, 4], [1, 4]);
    await press('Kapat');
    expect(button('Kaydet ve düzenleyiciyi aç')).toBeDefined();
    expect(one('[data-testid="draw-bar"]')).toBeNull();
  });
});

describe('the page around it', () => {
  it('a pointer move draws neither the page nor the walls that stand', async () => {
    const zigzag: Vec2[] = Array.from({ length: 39 }, (_, i) => [0.5 + i * 0.25, i % 2 === 0 ? 1 : 2]);
    await kept({ points: zigzag });
    await pointer('pointermove', [3, 5]);
    const changed: string[] = [];
    const observer = new MutationObserver((records) => records.forEach((r) => changed.push(String((r.target as Element).getAttribute?.('data-testid')))));
    observer.observe(one('[data-testid="wall-drawing"] svg g g'), { subtree: true, attributes: true, childList: true });
    page.renders = 0;
    for (let i = 0; i < 20; i++) await pointer('pointermove', [3 + i / 10, 5]);
    expect(page.renders).toBe(0);
    expect([...changed, ...observer.takeRecords()]).toEqual([]);
    observer.disconnect();
  });

  it('of many moves before a frame only the last one is drawn', async () => {
    await freeform();
    await click([1, 1]);
    const frames = holdFrames();
    const asked = vi.fn(requestAnimationFrame);
    vi.stubGlobal('requestAnimationFrame', asked);
    for (let i = 0; i < 10; i++) atOnce('pointermove', [3 + i / 5, 1]);
    expect(asked).toHaveBeenCalledTimes(1);
    frames.run();
    expect(texts('live-length')).toEqual(['3800 mm · 0°']);
  });

  it('leaves nothing behind when it goes: listeners, a frame, the rest of a finger', async () => {
    await freeform();
    const open = new Map<string, number>();
    const count = (target: EventTarget, by: 1 | -1, name: 'addEventListener' | 'removeEventListener') => {
      const real = target[name].bind(target) as typeof target.addEventListener;
      vi.spyOn(target, name as 'addEventListener').mockImplementation((type, listener, options) => { open.set(type, (open.get(type) ?? 0) + by); real(type, listener, options); });
    };
    await press('Dikdörtgen (hızlı)');
    count(window, 1, 'addEventListener');
    count(window, -1, 'removeEventListener');
    const frames = holdFrames();
    await press('Serbest çizim');
    expect(open.get('keydown')).toBeGreaterThan(0);
    const cleared = vi.spyOn(window, 'clearTimeout');
    const waits = vi.spyOn(window, 'setTimeout');
    atOnce('pointerdown', [2, 2], touch(1));
    const hold = waits.mock.results[waits.mock.calls.findIndex(([, ms]) => ms === 220)]!.value as number;
    atOnce('pointermove', [2.05, 2], touch(1));
    expect(frames.waiting.size).toBe(1);
    await press('Dikdörtgen (hızlı)');
    expect(frames.waiting.size).toBe(0);
    expect(cleared).toHaveBeenCalledWith(hold);
    for (const type of ['keydown', 'keyup', 'blur']) expect(open.get(type), type).toBe(0);
  });

  it('a kept open drawing loses doubled corners and is shown whole; a closed one is as it was', async () => {
    await kept({ points: [[1, 1], [1, 1], [20, 1], [20, 1], [20, 4]] });
    expect(all('drawn-corner')).toHaveLength(3);
    for (const corner of all('drawn-corner')) {
      expect(Number(corner.getAttribute('cx'))).toBeGreaterThan(0);
      expect(Number(corner.getAttribute('cx'))).toBeLessThan(480);
    }
  });

  it('"Son köşeyi geri al" on a closed outline opens the sheet again, with the focus', async () => {
    await kept({ points: [[1, 1], [1, 4], [5, 4], [5, 1]], closed: true });
    await press('Son köşeyi geri al');
    expect(document.activeElement).toBe(sheet());
    expect(all('drawn-corner')).toHaveLength(4);
  });

  it('closed by Enter in a field: opened again the sheet has the focus, and after "Temizle" no field takes it', async () => {
    for (const again of ['Son köşeyi geri al', 'Temizle']) {
      await kept({ points: [[1, 1], [5, 1], [5, 4], [1, 4]] });
      await write(field('Uzunluk (mm)'), '3000');
      await write(field('Açı (°)'), '90');
      await key('Enter', field('Açı (°)'));
      expect(sheet()).toBeNull();
      await press(again);
      expect(document.activeElement === sheet(), again).toBe(again !== 'Temizle');
      expect(document.activeElement, again).not.toBe(field('Açı (°)'));
      act(() => root!.unmount());
      document.body.innerHTML = '';
    }
  });

  it('walls that the server refused are no longer marked once the room was closed anew', async () => {
    await kept({ points: [[1, 1], [1, 4], [5, 4], [5, 1]], closed: true });
    const marked = () => [...container.querySelectorAll('svg [class*="danger"]')].length;
    const before = marked();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ statusCode: 400, code: 'POLYGON_INVALID', message: 'x', details: [{ code: 'X', edgeIndex: 0 }] }), { status: 400, headers: { 'content-type': 'application/json' } })));
    await save();
    expect(marked()).toBeGreaterThan(before);
    await press('Son köşeyi geri al');
    await press('Kapat');
    expect(marked()).toBe(before);
  });

  it('when the on-screen keyboard opens the sheet comes up, clear of the bar', async () => {
    wide = false;
    const vv = Object.assign(new EventTarget(), { offsetTop: 0, height: window.innerHeight });
    vi.stubGlobal('visualViewport', vv);
    const scrolled = vi.fn();
    await freeform();
    Element.prototype.scrollIntoView = function (this: Element, options) { scrolled(this.getAttribute('data-testid'), options); };
    act(() => { vv.height = window.innerHeight - 330; vv.dispatchEvent(new Event('resize')); });
    expect(scrolled).toHaveBeenCalledExactlyOnceWith('wall-drawing', { block: 'start' });
    expect((one('[data-testid="draw-bar"]').parentElement as HTMLElement).style.bottom).toBe('330px');
  });

  it('without Pro in cm', async () => {
    me.proTools = false;
    await freeform();
    await click([1, 1], [5, 1]);
    expect(texts('drawn-length')).toEqual(['400 cm']);
    await write(field('Uzunluk (cm)'), '385,5');
    await write(field('Açı (°)'), '270');
    await press('Ekle');
    expect(texts('drawn-length')).toEqual(['400 cm', '385,5 cm']);
  });

  it('without the flag the older grid is there, and a kept draft is read as it is', async () => {
    vi.stubEnv('VITE_MM_INPUT', '');
    await kept({ points: [[1, 1], [1, 1], [5, 1]] });
    expect(sheet()).toBeNull();
    expect(one('[data-testid="draw-bar"]')).toBeNull();
    expect(one('[data-testid="said"]')).toBeNull();
    expect(one('[data-testid="freeform-grid"]').querySelectorAll('circle')).toHaveLength(3);
  });
});
