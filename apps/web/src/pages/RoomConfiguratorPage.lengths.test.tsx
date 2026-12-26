// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { mmOf } from '@keyif/scene-engine';
import type * as SceneEngine from '@keyif/scene-engine';
import type { RoomOpening, Vec2 } from '@keyif/scene-schema';
import { act, lazy, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as AuthApi from '../auth/auth.api';
import { useAuthStore } from '../auth/auth.store';
import i18n from '../i18n';
import { clearRoomDraft, readRoomDraft, writeRoomDraft, type RoomDraft } from '../rooms/roomDraft';
import { type AiRoomDraftResponse } from '../rooms/rooms.api';
import { RoomConfiguratorPage } from './RoomConfiguratorPage';

/** docs/tasks/pro/PRO-V2-14-mm-input.md section 6a: the page with VITE_MM_INPUT, and what stays as it was without it. */
const me = vi.hoisted(() => ({ proTools: true }));
vi.mock('../auth/auth.api', async (importOriginal) => ({
  ...(await importOriginal<typeof AuthApi>()),
  useMe: () => ({ data: { entitlements: { aiEnabled: true, proTools: me.proTools } } }),
}));
const engine = vi.hoisted(() => ({ setWallLength: vi.fn() }));
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const real = await importOriginal<typeof SceneEngine>();
  engine.setWallLength.mockImplementation(real.setWallLength);
  return { ...real, setWallLength: engine.setWallLength };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const USER = 'mm-user';
let root: Root | undefined;
let qc: QueryClient | undefined;
let container: HTMLElement;
let sent: { path: string; body: Record<string, unknown> }[];
let answer: AiRoomDraftResponse;
let quotaFull: boolean;
/** Milliseconds until the API answers. */
let slow: number;
/** Milliseconds until the code of the editor is there. */
let slowEditor: number;

const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });

async function mount() {
  const Editor = lazy(async () => {
    await new Promise((resolve) => setTimeout(resolve, slowEditor));
    return { default: () => <p>editor-opened</p> };
  });
  await i18n.changeLanguage('tr');
  sent = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/v1', '');
    if (slow) await new Promise((resolve) => setTimeout(resolve, slow));
    if (path === '/rooms/ai/draft') return json(answer);
    sent.push({ path, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
    if (quotaFull) return json({ statusCode: 403, code: 'QUOTA_EXCEEDED', message: 'full', details: { quota: 'rooms' } }, 403);
    return json({ id: path === '/designs' ? 'design-1' : 'room-1', name: 'Oda' }, 201);
  }));
  const router = createMemoryRouter([{ path: '/rooms/new/configurator', element: <RoomConfiguratorPage /> }, { path: '/editor/:id', element: <Editor /> }], { initialEntries: ['/rooms/new/configurator'] });
  container = document.createElement('div');
  document.body.append(container);
  qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  await act(async () => {
    root = createRoot(container);
    root.render(<QueryClientProvider client={qc!}><Suspense fallback="loading"><RouterProvider router={router} /></Suspense></QueryClientProvider>);
  });
}
const unmount = () => { act(() => root?.unmount()); root = undefined; qc?.clear(); document.body.innerHTML = ''; };

const all = <T extends Element>(selector: string) => [...container.querySelectorAll<T>(selector)];
const byText = (text: string) => all<HTMLButtonElement>('button').find((b) => b.textContent?.trim() === text)!;
const field = (label: string, nth = 0) => document.getElementById(all<HTMLLabelElement>('label').filter((l) => l.textContent === label)[nth]!.htmlFor) as HTMLInputElement;
const errorOf = (input: HTMLInputElement) => (input.getAttribute('aria-invalid') === 'true' ? document.getElementById(input.getAttribute('aria-describedby')!)!.textContent : null);
const write = (element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, text: string) =>
  act(async () => {
    element.focus();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element) as object, 'value')!.set!.call(element, text);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
const leave = () => act(async () => (document.activeElement as HTMLElement | null)?.blur());
const enter = (element: Element) => act(async () => void element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
/** Types a length and leaves the field. */
const put = async (label: string, text: string, nth = 0) => { await write(field(label, nth), text); await leave(); };
const click = async (element: Element) => { await leave(); await act(async () => (element as HTMLElement).click()); };
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const save = async () => { await click(byText('Kaydet ve düzenleyiciyi aç')); await flush(); };
const askAi = async () => { await write(container.querySelector('textarea')!, 'bir oda'); await click(byText('AI ile doldur')); await flush(); };
const freeform = () => click(all('[role="tab"]').find((x) => x.textContent?.includes('Serbest çizim'))!);
const quick = () => click(all('[role="tab"]').find((x) => x.textContent?.includes('Dikdörtgen'))!);
const cards = () => all('[data-testid="opening-card"]');
const faults = () => container.querySelector('#opening-faults')?.textContent ?? null;
const labels = () => all('[data-testid="plan-panel"] svg text').map((x) => x.textContent).filter((x) => / [cm]?m$/.test(x ?? ''));
const marked = () => all('[data-marked]').map((line) => [all('[data-testid="plan-panel"] g').indexOf(line.parentElement!), line.getAttribute('data-marked')]);

const win = (id: string, wallIndex: number, offset: number, width = 1.2): RoomOpening => ({ id, wallIndex, offset, width, type: 'WINDOW', height: 1.2, sillHeight: 0.9, swing: 'NONE' });
const door = (id: string, wallIndex: number, offset: number): RoomOpening => ({ id, wallIndex, offset, width: 0.9, type: 'DOOR', height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' });
const L: Vec2[] = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];
/** Opens the page with this form, as after a full quota. */
const open = async (draft: Partial<RoomDraft>) => {
  writeRoomDraft(USER, { mode: 'quick', name: 'Oda', ceilingCm: '270', widthCm: '400', depthCm: '300', quickOpenings: [], points: [], closed: false, freeformOpenings: [], structures: null, ...draft });
  await mount();
};
const outline = (points: Vec2[], openings: RoomOpening[] = []) => open({ mode: 'freeform', points, closed: true, freeformOpenings: openings });
const rect = (width: number, depth: number, ceilingHeight = 2.7, openings: RoomOpening[] = []): AiRoomDraftResponse => ({
  operationId: 'op', document: {} as AiRoomDraftResponse['document'], summary: '', assumptions: [], warnings: [], notes: [],
  draft: { kind: 'RECT', body: { name: 'Salon', ceilingHeight, width, depth, openings: openings.map(({ id: _id, ...o }) => o) } },
} as AiRoomDraftResponse);

beforeEach(() => {
  vi.stubEnv('VITE_MM_INPUT', '1');
  localStorage.clear();
  Element.prototype.scrollIntoView = () => undefined; // not in jsdom
  me.proTools = true;
  quotaFull = false;
  slow = 0;
  slowEditor = 0;
  answer = rect(4, 3);
  engine.setWallLength.mockClear();
  useAuthStore.setState({ accessToken: 'test.token', principal: { id: USER, email: 'mm@test.local', role: 'USER' } as never });
});
afterEach(() => { unmount(); clearRoomDraft(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); useAuthStore.getState().clear(); });

describe('without the flag nothing changes, also for a Pro account', () => {
  for (const flag of ['', '0', 'true']) it(`VITE_MM_INPUT=${JSON.stringify(flag)}`, async () => {
    vi.stubEnv('VITE_MM_INPUT', flag);
    answer = rect(3.857, 3.004, 2.655);
    await mount();
    expect(container.querySelector('[aria-label="Uzunluk birimi"]')).toBeNull();
    expect(field('Genişlik (cm)').type).toBe('number');
    expect(labels()).toContain('4.20 m');
    await askAi();
    expect([field('Genişlik (cm)').value, field('Derinlik (cm)').value, field('Tavan yüksekliği (cm)').value]).toEqual(['386', '300', '266']);
    await freeform();
    expect(container.querySelector('[data-testid="freeform-grid"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="wall-tools"]')).toBeNull();
  });

  it('a kept draft is read as it is, and a window slides with its corner as before', async () => {
    vi.stubEnv('VITE_MM_INPUT', '');
    await open({ widthCm: '385.55', quickOpenings: [win('a', 2, 0.5)] });
    expect(field('Genişlik (cm)').value).toBe('385.55');
    await write(field('Genişlik (cm)'), '500');
    await save();
    expect(sent[0]!.body).toMatchObject({ width: 5, openings: [{ offset: 0.5 }] });
  });
});

describe('rectangle', () => {
  it('3850 × 2400 mm goes out as 3.85 and 2.4, and the plan follows on leaving, not while typing', async () => {
    await open({});
    expect(labels()).toEqual(['4000 mm', '3000 mm', '4000 mm', '3000 mm']);
    await write(field('Genişlik (mm)'), '3850');
    expect(labels()[0]).toBe('4000 mm');
    await leave();
    expect(labels()[0]).toBe('3850 mm');
    await write(field('Derinlik (mm)'), '2400');
    await enter(field('Derinlik (mm)'));
    expect(labels()[1]).toBe('2400 mm');
    expect(sent).toEqual([]); // Enter only commits
    await put('Tavan yüksekliği (mm)', '3857'); // 385.7 / 100 is not 3.857
    await save();
    expect(sent[0]).toMatchObject({ path: '/rooms/rect', body: { width: 3.85, depth: 2.4, ceilingHeight: 3.857 } });
  });

  it('every whole millimetre that a division by 100 misses is exact in the request', async () => {
    const off = Array.from({ length: 29_001 }, (_, i) => 1000 + i).filter((mm) => Number(String(mm / 10)) / 100 !== mm / 1000);
    expect(off).toHaveLength(7430);
    const some = [3857, ...off.filter((_, i) => i % 1000 === 0)];
    for (const mm of some) {
      await open({});
      await put('Genişlik (mm)', String(mm));
      await save();
      expect(sent[0]!.body.width).toBe(mm / 1000);
      unmount();
    }
  });

  it('"3.850" sends nothing, says why and takes the focus; the plan keeps the last good value', async () => {
    await open({});
    await put('Genişlik (mm)', '3.850');
    expect(errorOf(field('Genişlik (mm)'))).toBe('Milimetreyi ayraçsız yaz: 3850.');
    await save();
    expect(sent).toEqual([]);
    expect(document.activeElement).toBe(field('Genişlik (mm)'));
    expect(labels()[0]).toBe('4000 mm');
    await put('Genişlik (mm)', '3850');
    await save();
    expect(sent[0]!.body.width).toBe(3.85);
  });

  it('a kept draft stays readable for the old page, with a point and without the refused text', async () => {
    quotaFull = true;
    await open({});
    await put('Genişlik (mm)', '3855');
    await put('Derinlik (mm)', '3850');
    await put('Tavan yüksekliği (mm)', '2.700');
    expect(readRoomDraft(USER)).toMatchObject({ widthCm: '385.5', depthCm: '385', ceilingCm: '270' });
    unmount();
    vi.stubEnv('VITE_MM_INPUT', '');
    await mount();
    expect(field('Genişlik (cm)').value).toBe('385.5');
  });

  it('an AI draft keeps its millimetres', async () => {
    answer = rect(3.857, 3.004, 2.655);
    await mount();
    await askAi();
    expect([field('Genişlik (mm)').value, field('Derinlik (mm)').value, field('Tavan yüksekliği (mm)').value]).toEqual(['3857', '3004', '2655']);
    await save();
    expect(sent[0]!.body).toMatchObject({ width: 3.857, depth: 3.004, ceilingHeight: 2.655 });
  });

  it('a window on the 3rd wall stays in its place, is moved back when it runs off, and blocks when it is too wide', async () => {
    await open({ quickOpenings: [win('a', 2, 0.5)] });
    const place = () => field('Duvar başlangıcından uzaklık (mm)').value;
    await put('Genişlik (mm)', '5000');
    expect(place()).toBe('1500');
    await put('Genişlik (mm)', '3000'); // 0.5 m past the new corner
    expect([place(), container.querySelector('[data-testid="openings-moved"]')?.textContent]).toEqual(['0', '1 açıklık yeni duvara sığsın diye kaydırıldı.']);
    expect(faults()).toBeNull();
    await put('Genişlik (mm)', '1000');
    expect(faults()).toBe('Duvara sığmıyor: 1. Pencere. Daralt, taşı ya da kaldır.');
    expect(container.querySelector('[data-testid="openings-moved"]')).toBeNull();
    await save();
    expect(sent).toEqual([]);
    await put('Açıklık genişliği (mm)', '900');
    expect(faults()).toBeNull();
    await save();
    expect(sent[0]!.body).toMatchObject({ width: 1, openings: [{ width: 0.9, offset: 0 }] });
  });
});

describe('unit', () => {
  it('the switch rewrites the texts and never the values; without Pro there is none and lengths are in cm', async () => {
    await open({ widthCm: '385.7' });
    const chips = () => all('[aria-label="Uzunluk birimi"] button');
    expect(chips().map((c) => [c.textContent, c.getAttribute('aria-pressed')])).toEqual([['mm', 'true'], ['cm', 'false']]);
    await click(chips()[1]!);
    expect(field('Genişlik (cm)').value).toBe('385,7');
    expect(labels()[0]).toBe('385,7 cm');
    await put('Derinlik (cm)', '240,5');
    await save();
    expect(sent[0]!.body).toMatchObject({ width: 3.857, depth: 2.405 });
    unmount();
    await open({});
    expect(field('Genişlik (cm)').value).toBe('400'); // remembered
    await click(chips()[0]!);
    unmount();
    me.proTools = false;
    localStorage.clear();
    await open({});
    expect(chips()).toEqual([]);
    expect(field('Genişlik (cm)').value).toBe('400');
  });
});

describe('refused fields', () => {
  const refuseWidth = async () => { await put('Genişlik (mm)', '3.850'); expect(errorOf(field('Genişlik (mm)'))).not.toBeNull(); };

  it('in the other mode a refused width does not count, and it is clean on the way back', async () => {
    await open({ points: L, closed: true });
    await refuseWidth();
    await freeform();
    await save();
    expect(sent[0]!.path).toBe('/rooms/polygon');
    unmount();
    await open({});
    await refuseWidth();
    await freeform();
    await quick();
    expect([field('Genişlik (mm)').value, errorOf(field('Genişlik (mm)'))]).toEqual(['4000', null]);
  });

  it('a removed card and another wall in the card take the refusal along', async () => {
    await outline(L, [win('a', 0, 0.5), win('b', 1, 0.2)]);
    await put('Açıklık genişliği (mm)', '1.2');
    await click(all('[aria-label="Açıklığı kaldır"]')[0]!);
    await put('Duvar başlangıcından uzaklık (mm)', 'x');
    await save();
    expect(sent).toEqual([]);
    await write(cards()[0]!.querySelector('select')!, '5');
    expect(field('Duvar başlangıcından uzaklık (mm)').value).toBe('0');
    await save();
    expect(sent[0]!.body.openings).toMatchObject([{ wallIndex: 5, offset: 0, width: 1.2 }]);
  });

  it('another chosen wall takes the refusal along, and the marks with it', async () => {
    await outline(L);
    await put('Uzunluk (mm)', '1500');
    expect(marked()).toEqual([[0, 'chosen'], [2, 'refused']]);
    await write(container.querySelector('[data-testid="wall-tools"] select')!, '4');
    expect(marked()).toEqual([[4, 'chosen']]);
    expect([field('Uzunluk (mm)').value, errorOf(field('Uzunluk (mm)'))]).toEqual(['2000', null]);
    await save();
    expect(sent[0]!.body.floorPolygon).toEqual(L);
  });

  it('an AI draft asks first and resets every field, also when the value is the same', async () => {
    await mount();
    answer = rect(4.2, 3.6);
    await refuseWidth(); // the stored values are the ones the page began with
    await askAi();
    expect(errorOf(field('Genişlik (mm)'))).not.toBeNull();
    expect(container.textContent).toContain('değişikliklerin üzerine yazılacak');
    await click(byText('Üzerine yaz'));
    await flush();
    expect([field('Genişlik (mm)').value, errorOf(field('Genişlik (mm)'))]).toEqual(['4200', null]);
    await save();
    expect(sent[0]!.body.width).toBe(4.2);
  });

  it('"Baştan başla" resets them too', async () => {
    await open({});
    await refuseWidth();
    await click(byText('Baştan başla'));
    expect([field('Genişlik (mm)').value, errorOf(field('Genişlik (mm)'))]).toEqual(['4200', null]);
  });

  it('an old kept text stays, says why, blocks, is kept as it was, and a good value repairs it', async () => {
    for (const [text, sentence] of [['', 'Bir uzunluk yaz.'], ['38', '1000 ile 30000 mm arasında bir değer yaz.'], ['1e2', 'Yalnız sayı yaz, örneğin 3850.'], ['385.55', 'En küçük ölçü 1 mm. Daha az basamak yaz.']] as const) {
      await open({ widthCm: text, quickOpenings: [win('a', 2, 0.5)] });
      const shown = text ? `${text} cm` : '';
      expect([field('Genişlik (mm)').value, errorOf(field('Genişlik (mm)'))]).toEqual([shown, sentence]);
      await save();
      expect(sent).toEqual([]);
      expect(readRoomDraft(USER)?.widthCm).toBe(text);
      await put('Genişlik (mm)', '3857');
      expect(field('Duvar başlangıcından uzaklık (mm)').value).toBe('500');
      expect(readRoomDraft(USER)?.widthCm).toBe('385.7');
      await save();
      expect(sent[0]!.body.width).toBe(3.857);
      unmount();
    }
    me.proTools = false;
    await open({ widthCm: '385.55' });
    expect([field('Genişlik (cm)').value, errorOf(field('Genişlik (cm)'))]).toEqual(['385.55', 'En küçük ölçü 1 mm. Daha az basamak yaz.']);
  });
});

describe('a press on "Kaydet"', () => {
  const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
  const paths = () => sent.map((x) => x.path);
  const button = () => byText('Kaydet ve düzenleyiciyi aç');

  it('that does not move the focus, as assistive tools do it, saves the length that was typed', async () => {
    await open({});
    await write(field('Genişlik (mm)'), '3857');
    await act(async () => button().click());
    await flush();
    expect(sent[0]!.body.width).toBe(3.857);
  });

  it('with a refused text sends nothing and shows the field', async () => {
    await open({});
    await write(field('Genişlik (mm)'), '3.850');
    await act(async () => button().click());
    await flush();
    expect(sent).toEqual([]);
    expect(errorOf(field('Genişlik (mm)'))).toBe('Milimetreyi ayraçsız yaz: 3850.');
    expect(document.activeElement).toBe(field('Genişlik (mm)'));
  });

  it('twice makes one room: at once, and while the answer is on its way', async () => {
    slow = 40;
    await open({});
    await act(async () => { button().click(); button().click(); });
    await wait(10);
    expect(button().disabled).toBe(true);
    await act(async () => button().click());
    await wait(150);
    expect(paths()).toEqual(['/rooms/rect', '/designs']);
  });

  it('after the room is saved stays locked until the editor is drawn', async () => {
    slowEditor = 80;
    await open({});
    await act(async () => button().click());
    await wait(30);
    expect(paths()).toEqual(['/rooms/rect', '/designs']);
    expect(container.textContent).not.toContain('editor-opened');
    expect(button().disabled).toBe(true);
    await act(async () => button().click());
    await wait(150);
    expect(paths()).toEqual(['/rooms/rect', '/designs']);
    expect(container.textContent).toContain('editor-opened');
  });

  it('counts again after a refused save', async () => {
    quotaFull = true;
    await open({});
    await save();
    await save();
    expect(paths()).toEqual(['/rooms/rect', '/rooms/rect']);
  });

  it('while an AI draft is written does nothing, also in the moment it starts; "Bu duvara ekle" neither', async () => {
    slow = 40;
    await outline(L);
    await write(container.querySelector('textarea')!, 'bir oda');
    await click(byText('AI ile doldur')); // asks: a kept drawing is an edit
    await act(async () => { byText('Üzerine yaz').click(); button().click(); });
    await wait(10);
    expect(button().disabled).toBe(true);
    await act(async () => { button().click(); byText('Bu duvara ekle').click(); });
    expect(cards()).toHaveLength(0);
    await wait(150);
    expect(sent).toEqual([]);
    expect(field('Genişlik (mm)').value).toBe('4000');
    await save();
    await wait(150);
    expect(paths()).toEqual(['/rooms/rect', '/designs']);
  });
});

describe('doors and windows: one check on what is there now', () => {
  it('a fault made by a typed width, a typed place or another wall blocks, names the opening, and goes when it is put right', async () => {
    await outline(L, [win('a', 0, 0.5), win('b', 0, 2.5)]);
    expect(faults()).toBeNull();
    await put('Açıklık genişliği (mm)', '5000');
    expect(faults()).toBe('Duvara sığmıyor: 1. Pencere. Daralt, taşı ya da kaldır.');
    expect(cards()[0]!.className).toContain('border-danger-600');
    expect(cards()[1]!.className).not.toContain('border-danger-600');
    await put('Açıklık genişliği (mm)', '1200');
    await put('Duvar başlangıcından uzaklık (mm)', '3500', 1);
    expect(faults()).toBe('Duvara sığmıyor: 2. Pencere. Daralt, taşı ya da kaldır.');
    await put('Duvar başlangıcından uzaklık (mm)', '1000', 1);
    expect(faults()).toBe('Üst üste geliyor: 1. Pencere, 2. Pencere. Birini taşı ya da daralt.');
    expect(byText('Kaydet ve düzenleyiciyi aç').getAttribute('aria-disabled')).toBe('true');
    await save();
    expect(sent).toEqual([]);
    expect(cards()[0]!.contains(document.activeElement)).toBe(true);
    await write(cards()[1]!.querySelector('select')!, '1');
    expect(faults()).toBeNull();
    await write(cards()[0]!.querySelector('select')!, '1');
    expect(faults()).toContain('Üst üste geliyor');
    await write(cards()[0]!.querySelector('select')!, '5');
    await save();
    expect(sent[0]!.body.openings).toHaveLength(2);
  });

  it('the same for a kept draft and an AI draft', async () => {
    await open({ quickOpenings: [win('a', 1, 2.5)] });
    expect(faults()).toContain('1. Pencere');
    answer = rect(4, 3, 2.7, [win('x', 0, 0, 5)]);
    await askAi();
    await click(byText('Üzerine yaz'));
    await flush();
    expect(faults()).toBe('Duvara sığmıyor: 1. Pencere. Daralt, taşı ya da kaldır.');
    await save();
    expect(sent).toEqual([]);
  });

  it('a kept width the page does not take is said at its field, blocks the save and leads there; a good one repairs it', async () => {
    for (const [width, text] of [[0, '0 cm'], [0.1, '10 cm'], [0.2996, '29.96 cm'], [7, '700 cm']] as const) {
      await open({ widthCm: '1000', quickOpenings: [win('a', 0, 0.5), win('b', 2, 0.5, width)] });
      const wrong = () => field('Açıklık genişliği (mm)', 1);
      expect(wrong().value).toBe(text);
      expect(errorOf(wrong())).toBe(width === 0.2996 ? 'En küçük ölçü 1 mm. Daha az basamak yaz.' : '300 ile 6000 mm arasında bir değer yaz.');
      expect(errorOf(field('Açıklık genişliği (mm)'))).toBeNull();
      await save();
      expect(sent).toEqual([]);
      expect(document.activeElement).toBe(wrong());
      await put('Açıklık genişliği (mm)', '900', 1);
      await save();
      expect(sent[0]!.body.openings).toMatchObject([{ width: 1.2 }, { width: 0.9, offset: 0.5 }]);
      unmount();
      clearRoomDraft();
    }
  });

  it('with 20 openings "Bu duvara ekle" says why nothing is added, and so does a tap on the wall', async () => {
    const twenty = Array.from({ length: 20 }, (_, i) => win(`w${i}`, i % 2 ? 0 : 5, Math.floor(i / 2) * 0.3, 0.3));
    await outline(L, twenty);
    await click(byText('Bu duvara ekle'));
    expect(cards()).toHaveLength(20);
    expect(container.querySelector('[data-testid="opening-notice"]')!.textContent).toBe('Bir odada en çok 20 kapı ve pencere olabilir. Önce birini kaldır.');
  });

  it('"Bu duvara ekle" puts what is chosen on the chosen wall: the middle, then a free gap, then the sentence that it is full', async () => {
    await outline(L);
    await click(byText('Pencere'));
    await write(container.querySelector('[data-testid="wall-tools"] select')!, '5');
    for (const count of [1, 2, 3]) { await click(byText('Bu duvara ekle')); expect(cards()).toHaveLength(count); }
    expect(field('Duvar başlangıcından uzaklık (mm)').value).toBe('1400');
    await click(byText('Bu duvara ekle'));
    expect(cards()).toHaveLength(3);
    expect(container.querySelector('[data-testid="opening-notice"]')!.textContent).toBe('6. duvarda boş yer yok.');
    await save();
    for (const o of sent[0]!.body.openings as RoomOpening[]) expect([o.wallIndex, mmOf(o.offset) / 1000]).toEqual([5, o.offset]);
  });
});

describe('wall length', () => {
  it('is applied once, on Enter or on leaving, and keeps right angles and every door', async () => {
    await outline(L, [door('hand', 0, 2.9), win('b', 5, 1)]);
    const select = () => [...container.querySelector<HTMLSelectElement>('[data-testid="wall-tools"] select')!.options].map((o) => o.text);
    expect(select()[0]).toBe('1. duvar, 4000 mm');
    for (const text of ['3', '38', '385', '3850']) await write(field('Uzunluk (mm)'), text);
    expect(engine.setWallLength).not.toHaveBeenCalled();
    await enter(field('Uzunluk (mm)'));
    await leave();
    expect(engine.setWallLength).toHaveBeenCalledTimes(1);
    expect(select()[0]).toBe('1. duvar, 3850 mm');
    expect(cards()).toHaveLength(2);
    await put('Uzunluk (mm)', '2500'); // the door runs off and is moved back
    expect(field('Duvar başlangıcından uzaklık (mm)').value).toBe('1600');
    expect(container.querySelector('[data-testid="openings-moved"]')).not.toBeNull();
    await save();
    expect(sent[0]!.body).toMatchObject({ floorPolygon: [[0, 0], [2.5, 0], [2.5, 2], [2, 2], [2, 4], [0, 4]], openings: [{ offset: 1.6, width: 0.9 }, { offset: 1 }] });
  });

  it('a wall that runs to the left grows to the left; the walls and doors nobody touched stay on the sheet', async () => {
    await outline(L, [win('a', 0, 1), win('b', 5, 1)]);
    await write(container.querySelector('[data-testid="wall-tools"] select')!, '4');
    await put('Uzunluk (mm)', '2500');
    await save();
    expect(sent[0]!.body).toMatchObject({ floorPolygon: [[-0.5, 0], [4, 0], [4, 2], [2, 2], [2, 4], [-0.5, 4]], openings: [{ wallIndex: 0, offset: 1.5 }, { wallIndex: 5, offset: 1 }] });
  });

  it('a tap on a number in the plan chooses the wall', async () => {
    await outline(L);
    await act(async () => void all('[data-testid="plan-panel"] svg text')[4]!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(marked()).toEqual([[4, 'chosen']]);
    expect(field('Uzunluk (mm)').value).toBe('2000');
  });

  it('says why a length is refused and what to do, marks the walls, moves nothing and blocks the save', async () => {
    const wayOut = ' Başka bir uzunluk yaz ya da önce komşu duvarı değiştir.';
    const cases: [Vec2[], number, string, string, number[]][] = [
      [L, 0, '1500', 'Bu uzunluk 3. duvarı ters çevirir.', [2]],
      [L, 0, '2050', 'Bu uzunlukla 3. duvar 100 mm altında kalır.', [2]],
      [[[0, 0], [6, 0], [6, 4], [4, 4], [4, 1], [2, 1], [2, 4], [0, 4]], 3, '5000', 'Bu uzunlukla 1. ve 4. duvar kesişir.', [0, 3]],
      [[[0, 0], [2, 0], [3, 0.01], [3, 3], [0, 3]], 0, '4000', '1. ve 2. duvar neredeyse üst üste gelir.', [0, 1]],
    ];
    for (const [points, wall, text, sentence, walls] of cases) {
      await outline(points);
      await write(container.querySelector('[data-testid="wall-tools"] select')!, String(wall));
      const before = labels();
      await put('Uzunluk (mm)', text);
      expect([field('Uzunluk (mm)').value, errorOf(field('Uzunluk (mm)'))]).toEqual([text, sentence + wayOut]);
      expect(all('[data-marked="refused"]')).toHaveLength(walls.length);
      for (const w of walls) expect(marked()).toContainEqual([w, 'refused']);
      expect(labels()).toEqual(before);
      await save();
      expect(sent).toEqual([]);
      expect(document.activeElement).toBe(field('Uzunluk (mm)'));
      unmount();
    }
  });

  it('crossing walls of a kept outline are said in a sentence of their own', async () => {
    await outline([[0, 0], [4, 4], [4, 0], [0, 3]]);
    await save();
    expect(sent).toEqual([]);
    expect(container.textContent).toContain('Kırmızı duvarlar kesişiyor. Kaydetmeden önce düzelt.');
  });
});

it('the small controls are 44 px with the flag', async () => {
  await outline(L, [win('a', 0, 0.5)]);
  const small = all<HTMLButtonElement>('button').filter((b) => !b.closest('[data-testid="ai-room-draft"]') && b.getAttribute('aria-label') !== 'Geri' && !/\bh-1[24]\b/.test(b.className));
  expect(small.length).toBeGreaterThanOrEqual(11);
  for (const b of small) expect(/min-h-11|\bh-11\b|size-11/.test(b.className), b.outerHTML.slice(0, 200)).toBe(true);
});
