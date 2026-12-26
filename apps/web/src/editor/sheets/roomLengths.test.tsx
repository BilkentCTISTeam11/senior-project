// @vitest-environment jsdom
/** docs/tasks/pro/PRO-V2-14-mm-input.md section 7, PR 3a: the cards of doors and windows, columns and interior walls in the chosen unit. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomDocumentSchema, emptyScene, type RoomDocument, type RoomOpening, type RoomStructure } from '@keyif/scene-schema';
import type * as ApiClient from '../../api/client';
import { api } from '../../api/client';
import { meQueryKey } from '../../auth/auth.api';
import { useAuthStore } from '../../auth/auth.store';
import i18n from '../../i18n';
import { useEditorStore } from '../editor.store';
import { previewOpeningMove, resetOpeningMove } from '../openingMove';
import { RoomSheet, type RoomTab } from './StyleSheets';

vi.mock('../../api/client', async (original) => ({ ...(await original<typeof ApiClient>()), api: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Not on whole centimetres, one of them not on a whole millimetre, as a scan gives them. */
const win = { id: 'win', wallIndex: 0, type: 'WINDOW' as const, width: 1.2034, height: 1.205, sillHeight: 0.915, offset: 1.0071 };
const column: RoomStructure = { id: 'col', kind: 'COLUMN', shape: 'RECT', x: 1.2004, z: 2.807, width: 0.303, depth: 0.498, rotationY: 0.3 };
const inner: RoomStructure = { id: 'iw', kind: 'WALL', shape: 'RECT', x: 3, z: 3.0006, width: 1.5, depth: 0.1, rotationY: 0 };
const room: RoomDocument = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'CAPTURE', originClass: 'A', ceilingHeight: 2.655, floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
  openings: [win], structures: [column, inner],
});

let root: Root;
let container: HTMLDivElement;
let account = 0;
const open = async (tab: RoomTab, { flag = '1', pro = true } = {}) => {
  vi.stubEnv('VITE_MM_INPUT', flag);
  const id = `lengths-${account++}`; // the choice of a unit is kept by account
  useAuthStore.setState({ principal: { id, email: `${id}@test.local`, role: 'USER' } as never });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(meQueryKey, { entitlements: { proTools: pro } });
  qc.setQueryData(['room', 'r'], { id: 'r', updatedAt: 'x', document: room });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<QueryClientProvider client={qc}><RoomSheet tab={tab} onClose={() => {}} /></QueryClientProvider>));
};
beforeEach(async () => {
  await i18n.changeLanguage('tr');
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  resetOpeningMove();
  useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'd', version: 1, room, scene: emptyScene('r'), products: [] });
  vi.mocked(api).mockReset().mockImplementation(async (_path: string, options?: { method?: string; body?: unknown }) =>
    options?.method === 'PATCH' ? { id: 'r', updatedAt: 'y', document: { ...room, ...(options.body as object) } } : { items: [], page: 1, pageSize: 40, total: 0 },
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  useAuthStore.setState({ principal: null });
});

const labelled = (text: string, card = 0) =>
  [...[...container.querySelectorAll('[data-testid$="-card"]')][card]!.querySelectorAll('label')].filter((l) => l.textContent === text)
    .map((l) => document.getElementById(l.htmlFor) as HTMLInputElement | null).find((e) => e !== null)!;
const type = (field: HTMLInputElement, text: string) =>
  act(async () => {
    if (document.activeElement !== field) field.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
const key = (field: HTMLElement, name: string) => act(async () => void field.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));
/** Enter in a field: the key, and then the submit of the browser. */
const enter = async (field: HTMLInputElement) => {
  await key(field, 'Enter');
  await act(async () => void field.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
};
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;
const press = (b: HTMLElement) => act(async () => { (document.activeElement as HTMLElement | null)?.blur(); b.click(); });
const sent = () => vi.mocked(api).mock.calls.filter((c) => (c[1] as { method?: string } | undefined)?.method === 'PATCH').map((c) => (c[1] as { body: Partial<RoomDocument> }).body);
const switches = () => container.querySelectorAll('[role="group"][aria-label="Uzunluk birimi"]');

describe('the switch', () => {
  it('stands once above the sections with lengths of the room, for Pro', async () => {
    for (const tab of ['openings', 'structures'] as const) {
      await open(tab);
      expect(switches()).toHaveLength(1);
      act(() => root.unmount());
    }
    await open('floor');
    expect(switches()).toHaveLength(0);
  });

  it.each([['without Pro', { pro: false }], ['with the flag off', { flag: '' }]] as const)('%s there is none, no label of it either, and the fields say cm', async (_name, account) => {
    for (const tab of ['openings', 'structures'] as const) {
      await open(tab, account);
      expect(switches()).toHaveLength(0);
      expect(container.textContent).not.toMatch(/Uzunluk birimi|mm/);
      expect(labelled('Genişlik (cm)').value).toBe(`${tab === 'openings' ? '120' : '30'}${'flag' in account ? '' : ',3'}`);
      act(() => root.unmount());
    }
    await open('openings', account);
  });

  it('changes the numbers and the labels, and nothing to save', async () => {
    await open('openings');
    expect([labelled('Genişlik (mm)').value, labelled('Soldan uzaklık (mm)').value]).toEqual(['1203', '1007']);
    await press(button('cm'));
    expect([labelled('Genişlik (cm)').value, labelled('Yükseklik (cm)').value, labelled('Yerden yükseklik (cm)').value]).toEqual(['120,3', '120,5', '91,5']);
    await enter(labelled('Genişlik (cm)'));
    expect(sent()).toEqual([]);
  });
});

describe('a door or window', () => {
  it('sends the typed millimetres and leaves every other number as stored', async () => {
    await open('openings');
    await type(labelled('Genişlik (mm)'), '1150');
    await enter(labelled('Genişlik (mm)'));
    expect(sent()).toHaveLength(1);
    expect(sent()[0]!.openings![0]).toMatchObject({ width: 1.15, height: 1.205, sillHeight: 0.915, offset: 1.0071 } satisfies Partial<RoomOpening>);
    expect(container.textContent).toContain(i18n.t('editor.openingSizeSaved'));
  });

  it('takes a change of less than a millimetre, and a press on the button right after typing', async () => {
    await open('openings');
    await type(labelled('Soldan uzaklık (mm)'), '1008');
    await press(button(i18n.t('editor.saveOpeningSize')));
    await act(async () => void container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(sent()[0]!.openings![0]!.offset).toBe(1.008);
  });

  it('sends nothing while a text is refused, says why, and goes to that field', async () => {
    await open('openings');
    await type(labelled('Yükseklik (mm)'), '1300');
    await type(labelled('Genişlik (mm)'), '1.150');
    await enter(labelled('Genişlik (mm)'));
    expect(sent()).toEqual([]);
    expect(container.textContent).toContain('Milimetreyi ayraçsız yaz: 3850.');
    expect(document.activeElement).toBe(labelled('Genişlik (mm)'));
    await type(labelled('Genişlik (mm)'), '250');
    await enter(labelled('Genişlik (mm)'));
    expect(container.textContent).toContain('300 ile 6000 mm');
    expect(sent()).toEqual([]);
  });

  it('a size that does not fit keeps what was typed, with the reason in the card', async () => {
    await open('openings');
    await type(labelled('Yerden yükseklik (mm)'), '1500');
    await enter(labelled('Yerden yükseklik (mm)'));
    expect(sent()).toEqual([]);
    expect(container.textContent).toContain(i18n.t('editor.openingSizeTooTall'));
    expect(labelled('Yerden yükseklik (mm)').value).toBe('1500');
  });

  it('dragged in 3D it shows the live place, also over a text that was refused', async () => {
    await open('openings');
    await type(labelled('Soldan uzaklık (mm)'), 'abc');
    await act(async () => labelled('Soldan uzaklık (mm)').blur());
    expect(labelled('Soldan uzaklık (mm)').value).toBe('abc');
    await act(async () => previewOpeningMove({ id: 'win', wallIndex: 0, offset: 2.25, sillHeight: 0.915 } as never));
    expect(labelled('Soldan uzaklık (mm)').value).toBe('2250');
  });
});

describe('columns and interior walls', () => {
  it('follow each keystroke in the room, and Escape takes it back', async () => {
    await open('structures');
    const width = () => labelled('Genişlik (mm)');
    expect([width().value, labelled('Merkez X (soldan, mm)').value, labelled('Açı (°)').value]).toEqual(['303', '1200', '17']);
    await type(width(), '450');
    expect(useEditorStore.getState().structureDrafts!.find((s) => s.id === 'col')).toEqual({ ...column, width: 0.45 });
    await key(width(), 'Escape');
    expect(width().value).toBe('303');
    expect(useEditorStore.getState().structureDrafts!.find((s) => s.id === 'col')).toEqual(column);
    expect(button(i18n.t('editor.structures.save')).disabled).toBe(true);
  });

  it('send the typed millimetres only', async () => {
    await open('structures');
    await type(labelled('Kalınlık (mm)', 1), '125');
    await enter(labelled('Kalınlık (mm)', 1));
    expect(sent()).toEqual([{ structures: [column, { ...inner, depth: 0.125 }], baseUpdatedAt: 'x' }]);
  });

  it('a value out of range is said in the unit of the field, once, and is not saved; "Geri al" clears it', async () => {
    await open('structures');
    await type(labelled('Kalınlık (mm)', 1), '900');
    await enter(labelled('Kalınlık (mm)', 1));
    expect(sent()).toEqual([]);
    expect(container.textContent).toContain('50 ile 500 mm');
    expect(container.textContent).not.toContain(i18n.t('editor.structures.invalidNumbers'));
    await press(button(i18n.t('editor.structures.revert')));
    expect(labelled('Kalınlık (mm)', 1).value).toBe('100');
    container.querySelector('[data-testid="said"]')!.remove(); // what was read out may stay
    expect(container.textContent).not.toContain('50 ile 500 mm');
  });

  it('the slider and another wall fill the field again, over a refused text', async () => {
    await open('structures');
    await press(button(i18n.t('editor.structures.addWall')));
    const place = () => labelled('Konum (mm)', 2);
    expect(place().value).toBe('2500');
    await type(labelled('Uzunluk (mm)', 2), '20000x');
    await type(place(), 'x');
    await act(async () => place().blur());
    const slider = container.querySelector<HTMLInputElement>('input[type="range"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, '123');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(place().value).toBe('1230');
    expect(labelled('Uzunluk (mm)', 2).value).toBe('20000x'); // the other field keeps its own text
  });
});
