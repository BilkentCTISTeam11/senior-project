// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { i18n } from 'i18next';
import DxfParser from 'dxf-parser';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { wallUnfolding, type PlanSheet } from '@keyif/scene-engine';
import { PLAN_ACK_KEY, resetPlanExportAck } from '../../rooms/planExport';
import { testI18n } from '../../test-i18n';
import { useEditorStore } from '../editor.store';
import { cancelOpeningMove, useOpeningMove } from '../openingMove';
import { counter, hostItem, loadScene, sceneOf } from '../recessTestKit';
import { unfoldingInputOf, unfoldingSheet } from '../unfolding';
import { CameraMenu } from './CameraMenu';

/** PRO-V2-13 §7: "Duvar açınımını indir" in the "Kamera" menu and its dialog. */
const state = vi.hoisted(() => ({ pdf: undefined as unknown, font: async () => new Uint8Array([1]) }));
vi.mock('../../rooms/planPdf', () => ({
  loadPlanFont: () => state.font(),
  planSheetsToPdf: (...args: unknown[]) => (state.pdf as (...a: unknown[]) => unknown)(...args),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const store = () => useEditorStore.getState();
let root: Root, container: HTMLDivElement, client: QueryClient, downloads: string[], blobs: Blob[];

beforeEach(() => {
  downloads = []; blobs = [];
  vi.stubEnv('VITE_WALL_UNFOLDING', '1');
  window.localStorage.setItem(PLAN_ACK_KEY, '1');
  resetPlanExportAck();
  state.pdf = vi.fn().mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
  URL.createObjectURL = vi.fn((b: Blob) => { blobs.push(b); return 'blob:x'; });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this.download); });
  loadScene(sceneOf([hostItem()]), [counter()]);
  useEditorStore.setState({ readOnly: false, aiPhase: 'idle', kitchenDraft: null, storageDraft: null, cameraMode: 'ELEVATION', elevationWall: 1, dirty: false });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['room', store().roomId], { id: store().roomId, name: 'Mutfak', homeId: null, spaceId: null });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

const menu = async (i18n?: i18n) => {
  const language = i18n ?? await testI18n('tr');
  await act(async () => root.render(<I18nextProvider i18n={language}><QueryClientProvider client={client}><CameraMenu /></QueryClientProvider></I18nextProvider>));
  act(() => container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click());
};
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === name);
const click = (name: string) => act(async () => { button(name)!.click(); });
/** Clicks the download and waits until the dialog is no longer busy. */
const download = async (name: string) => { await click(name); await vi.waitFor(async () => { await act(async () => {}); expect(button(name)!.disabled).toBe(false); }); };
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const status = () => dialog()?.querySelector('[role="status"]')?.textContent ?? null;
const alert = () => dialog()?.querySelector('[role="alert"]')?.textContent ?? null;
const select = (label: string) => [...dialog()!.querySelectorAll('label')].find((l) => l.textContent?.startsWith(label))!.querySelector('select')!;
const pick = (label: string, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select(label), value);
  select(label).dispatchEvent(new Event('change', { bubbles: true }));
});
const text = (b: Blob) => new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.readAsText(b); });
/** The dialog is a chunk of its own: it is there a little after the click. */
const open = async () => { await menu(); await click('Duvar açınımını indir'); await vi.waitFor(async () => { await act(async () => {}); expect(dialog()?.querySelector('select')).toBeTruthy(); }, { timeout: 10_000 }); };

describe('the entry in the camera menu', () => {
  it.each([['', false], ['0', false], ['true', false], ['1', true]])('the flag %j: %s', async (flag, there) => {
    vi.stubEnv('VITE_WALL_UNFOLDING', flag);
    await menu();
    expect(button('Duvar açınımını indir') !== undefined).toBe(there);
  });
  it('is absent without the flag, for a viewer and in the walkthrough', async () => {
    await menu();
    expect(button('Duvar açınımını indir')).toBeDefined();
    act(() => useEditorStore.setState({ readOnly: true }));
    expect(button('Duvar açınımını indir')).toBeUndefined();
    act(() => useEditorStore.setState({ readOnly: false, cameraMode: 'WALKTHROUGH' }));
    expect(button('Duvar açınımını indir')).toBeUndefined();
    vi.stubEnv('VITE_WALL_UNFOLDING', '');
    act(() => useEditorStore.setState({ cameraMode: 'ORBIT' }));
    expect(button('Duvar açınımını indir')).toBeUndefined();
  });
  it('is disabled with its reason while the screen shows a proposal or something unfinished', async () => {
    await menu();
    const reason = () => document.getElementById(button('Duvar açınımını indir')!.getAttribute('aria-describedby') ?? '')?.textContent;
    const proposal = 'Önce açık öneriyi kabul et ya da kapat.', unfinished = 'Bitmemiş bir düzenleme var. Kaydet ya da vazgeç, sonra tekrar dene.';
    const during = (change: () => void, undo: () => void) => { act(change); const said = [button('Duvar açınımını indir')!.disabled, reason()]; act(undo); expect([button('Duvar açınımını indir')!.disabled, reason()]).toEqual([false, undefined]); return said; };
    const patch = (value: Record<string, unknown>, idle: Record<string, unknown>) => during(() => useEditorStore.setState(value as never), () => useEditorStore.setState(idle as never));
    expect(patch({ aiPhase: 'review' }, { aiPhase: 'idle' })).toEqual([true, proposal]);
    // A layout alternative is shown without an AI phase.
    expect(patch({ aiPreview: store().scene }, { aiPreview: null })).toEqual([true, proposal]);
    expect(patch({ kitchenDraft: {} }, { kitchenDraft: null })).toEqual([true, unfinished]);
    expect(patch({ structureDrafts: [] }, { structureDrafts: null })).toEqual([true, unfinished]);
    // A new door that is not confirmed is in the room already, and nothing counts as unsaved.
    expect(during(() => void store().addOpeningDraft(0, 'DOOR'), () => store().cancelOpeningDraft())).toEqual([true, unfinished]);
    // A saved door that was dragged: the save has not answered yet.
    expect(during(() => useOpeningMove.setState({ live: { id: 'd', offset: 1, sillHeight: 0 } }), () => cancelOpeningMove())).toEqual([true, unfinished]);
  });
});

describe('the dialog', () => {
  it('opens on the wall of the elevation, over the closed menu, and Escape closes only it', async () => {
    await open();
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(dialog()!.textContent).toContain('Duvar açınımını dışa aktar');
    expect(select('Duvar').value).toBe('1');
    expect([...select('Duvar').options].map((o) => o.textContent)).toEqual(['Bütün duvarlar (4)', 'Duvar 1', 'Duvar 2', 'Duvar 3', 'Duvar 4']);
    expect(document.activeElement?.id).toBe('unfolding-title');
    const behind = vi.fn();
    window.addEventListener('keydown', behind);
    act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    window.removeEventListener('keydown', behind);
    expect(dialog()).toBeNull();
    expect(behind).not.toHaveBeenCalled();
  });
  it('downloads the DXF of the chosen wall, which a CAD parser reads', async () => {
    await open();
    await pick('Duvar', '0');
    await download('DXF indir');
    expect(downloads).toEqual(['mutfak-duvar-1-acinim.dxf']);
    const dxf = new DxfParser().parseSync(await text(blobs[0]!))!;
    const texts = dxf.entities.filter((e) => e.type === 'TEXT').map((e) => (e as unknown as { text: string }).text);
    expect(dxf.entities.some((e) => e.layer === 'A-ELEV--E-')).toBe(true);
    expect(texts.every((s) => s.trim() !== '')).toBe(true);
    expect(texts.join('\n')).toContain('Mutfak');
  });
  it('downloads the PDF of one page with the title block; A3 and the largest scale that fits come first', async () => {
    await open();
    await pick('Biçim', 'pdf');
    expect([select('Kâğıt').value, select('Ölçek').value]).toEqual(['A3', 'auto']);
    expect([...select('Ölçek').options].map((o) => o.textContent)).toEqual(['Sığan en büyük', '1/20', '1/50', '1/100']);
    await download('PDF indir');
    expect(downloads).toEqual(['mutfak-duvar-2-acinim-pafta.pdf']);
    const [sheets, , meta] = (state.pdf as ReturnType<typeof vi.fn>).mock.calls[0] as [PlanSheet[], unknown, { title: string }];
    expect(sheets).toHaveLength(1);
    expect(meta.title).toBe('Duvar açınımı – Mutfak, Duvar 2');
  });
  it('shows that it is busy before the drawing starts, which can take seconds', async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f));
    await open();
    await click('DXF indir');
    expect([button('DXF indir')!.disabled, downloads.length]).toEqual([true, 0]);
    await act(async () => { frames.forEach((f) => f(0)); await new Promise((done) => setTimeout(done, 5)); });
    expect([button('DXF indir')!.disabled, downloads.length]).toEqual([false, 1]);
  });
  it('a sheet that does not fit downloads nothing and says what to try; another choice takes the answer away', async () => {
    await open();
    await pick('Biçim', 'pdf');
    await pick('Kâğıt', 'A4');
    await pick('Ölçek', '50');
    await download('PDF indir');
    expect(downloads).toEqual([]);
    expect(alert()).toMatch(/^Duvar 2 .* A3 seçin\.$/);
    expect(alert()).not.toContain('1/100');
    await pick('Ölçek', '100');
    expect(alert()).toBeNull();
  });
  it('says at which scale the sheet was made, and what that scale does not show', async () => {
    const module = { config: { templateRev: 1, width: 0.6, height: 0.86, depth: 0.6, options: {} } };
    const none = 'Bu ölçekte kapak açılışları gösterilmez.';
    await open();
    await pick('Biçim', 'pdf');
    expect(status()).toBe('');
    await download('PDF indir');
    expect(status()).toBe('Pafta 1/20 ölçekle hazırlandı.');
    await pick('Ölçek', '50');
    // No modules, no openings to speak of.
    expect([status(), dialog()!.textContent!.includes(none)]).toEqual(['', false]);
    act(() => useEditorStore.setState({ scene: { ...store().scene!, items: store().scene!.items.map((i) => ({ ...i, ...module })) } as never }));
    expect(dialog()!.textContent).toContain(none);
    await download('PDF indir');
    expect(status()).toBe('Pafta 1/50 ölçekle hazırlandı; bu ölçekte kapak açılışları gösterilmez.');
    for (const scale of ['20', 'auto']) { await pick('Ölçek', scale); expect(dialog()!.textContent).not.toContain(none); }
    await download('PDF indir');
    expect(status()).toBe('Pafta 1/20 ölçekle hazırlandı.');
    await pick('Biçim', 'dxf');
    expect(status()).toBe('');
  });
  it.each([['Duvar', '0', ''], ['Kâğıt', 'A4', ''], ['Ölçek', '100', ''], [null, '', 'Pafta 1/20 ölçekle hazırlandı.']])('%s changed while the writer loads: the scale of the earlier sheet is not said', async (field, value, said) => {
    const font = state.font;
    let ready = () => {};
    state.font = () => new Promise((done) => { ready = () => done(new Uint8Array([1])); });
    try {
      await open();
      await pick('Biçim', 'pdf');
      await click('PDF indir');
      await vi.waitFor(async () => { await act(async () => {}); expect(ready.toString()).toContain('done'); });
      if (field) await pick(field, value);
      ready();
      await vi.waitFor(async () => { await act(async () => {}); expect(button('PDF indir')!.disabled).toBe(false); });
      expect([downloads, status()]).toEqual([['mutfak-duvar-2-acinim-pafta.pdf'], said]);
    } finally { state.font = font; }
  });
  it('what to try when a wall does not fit: one step at a time on A3, the DXF at the end', async () => {
    const wide = (length: number) => act(() => {
      const room = store().room!;
      useEditorStore.setState({ elevationWall: 0, room: { ...room, floorPolygon: [[0, 0], [length, 0], [length, 3], [0, 3]] } });
    });
    wide(9);
    await open();
    await pick('Biçim', 'pdf');
    await pick('Ölçek', '20');
    await download('PDF indir');
    expect(alert()).toMatch(/ 1\/50 seçin\.$/);
    await pick('Ölçek', 'auto');
    await download('PDF indir');
    expect([alert(), status()]).toEqual([null, 'Pafta 1/50 ölçekle hazırlandı.']);
    wide(20);
    await pick('Ölçek', '50');
    await download('PDF indir');
    expect(alert()).toMatch(/ 1\/100 seçin\.$/);
    wide(60);
    for (const scale of ['100', 'auto']) {
      await pick('Ölçek', scale);
      await download('PDF indir');
      expect(alert()).toMatch(/DXF kullanın\.$/);
    }
    expect(downloads).toHaveLength(1);
  });
  it('a wall that cannot be drawn downloads nothing', async () => {
    await open();
    act(() => useEditorStore.setState({ room: { ...store().room!, capturedObjects: null } as never }));
    await download('DXF indir');
    expect(downloads).toEqual([]);
    expect(alert()).toBe('Bu duvar çizilemedi. Hiçbir dosya indirilmedi.');
  });
  it('a wall that goes while the dialog is open: the first one is chosen, on the screen and in the file', async () => {
    const room = store().room!;
    act(() => useEditorStore.setState({ elevationWall: 4, room: { ...room, floorPolygon: [...room.floorPolygon, [-0.5, 1]] } }));
    await open();
    expect(select('Duvar').value).toBe('4');
    act(() => useEditorStore.setState({ room }));
    expect(select('Duvar').value).toBe('0');
    await download('DXF indir');
    expect(downloads).toEqual(['mutfak-duvar-1-acinim.dxf']);
  });
  describe('interior walls', () => {
    const part = (id: string, z: number) => ({ id, kind: 'WALL' as const, shape: 'RECT' as const, x: 1.5, z, width: 1.5, depth: 0.1, rotationY: 0 });
    const names = (label = 'Duvar') => [...select(label).options].map((o) => o.textContent);
    const face = { structureId: 'p', side: 'B' as const };
    beforeEach(() => {
      const scene = store().scene!;
      useEditorStore.setState({ room: { ...store().room!, structures: [part('p', 1)] }, scene: { ...scene, items: scene.items.map((i) => ({ ...i, runId: 'r', runOffset: 0 })), kitchenRuns: [{ id: 'r', kind: 'BASE', wall: face, fixedEnd: 'START', inset: 0 }] } as never });
    });
    it('both faces stand after the walls of the room, and the one with cabinets says so', async () => {
      await open();
      expect(names()).toEqual(['Bütün duvarlar (6)', 'Duvar 1', 'Duvar 2', 'Duvar 3', 'Duvar 4', 'Bölme 1, A yüzü', 'Bölme 1, B yüzü (dolap var)']);
      expect(select('Duvar').value).toBe('1');
      expect((await axe(dialog()!)).violations).toEqual([]);
    });
    it('the DXF, the sheet and their files have the name of the face, without the word about cabinets', async () => {
      await open();
      await pick('Duvar', 'B:p');
      await download('DXF indir');
      expect(await text(blobs[0]!)).toContain('Mutfak, B\\U+00F6lme 1, B y\\U+00FCz\\U+00FC');
      await pick('Biçim', 'pdf');
      await download('PDF indir');
      expect(downloads).toEqual(['mutfak-bolme-1-b-yuzu-acinim.dxf', 'mutfak-bolme-1-b-yuzu-acinim-pafta.pdf']);
      expect((state.pdf as ReturnType<typeof vi.fn>).mock.calls[0]![2]).toMatchObject({ title: 'Duvar açınımı – Mutfak, Bölme 1, B yüzü' });
    });
    it('a wall that is deleted while the dialog is open: back to the first wall, never to another interior wall', async () => {
      act(() => useEditorStore.setState({ room: { ...store().room!, structures: [part('p', 1), part('q', 1.4)] } as never }));
      await open();
      await pick('Duvar', 'A:p');
      act(() => useEditorStore.setState({ room: { ...store().room!, structures: [part('q', 1.4)] } as never }));
      expect(names().slice(5)).toEqual(['Bölme 1, A yüzü', 'Bölme 1, B yüzü']);
      expect(select('Duvar').value).toBe('0');
      await download('DXF indir');
      expect(downloads).toEqual(['mutfak-duvar-1-acinim.dxf']);
    });
    it('a refusal names the face; English', async () => {
      act(() => useEditorStore.setState({ room: { ...store().room!, structures: [{ ...part('p', 1), width: 60 }] } as never }));
      await menu(await testI18n('en'));
      await click('Download wall elevation');
      await vi.waitFor(async () => { await act(async () => {}); expect(dialog()?.querySelector('select')).toBeTruthy(); }, { timeout: 10_000 });
      expect(names('Wall').at(-1)).toBe('Partition 1, side B (has cabinets)');
      await pick('Wall', 'A:p');
      await pick('Format', 'pdf');
      await download('Download PDF');
      expect(alert()).toMatch(/^Partition 1, side A /);
      expect(downloads).toEqual([]);
    });
  });
  describe('several walls', () => {
    const none = 'Bu ölçekte kapak açılışları gösterilmez. 1/20 seçersen duvarlar ayrı sayfalara bölünebilir; bir duvar kendi sayfasına sığmazsa dosya hazırlanmaz.';
    const run = (id: string, wallId: string) => ({ id, kind: 'BASE', wall: { wallId }, fixedEnd: 'START', inset: 0 });
    const names = () => [...select('Duvar').options].map((o) => o.textContent);
    const sheetsOf = (call = 0) => (state.pdf as ReturnType<typeof vi.fn>).mock.calls[call]![0] as PlanSheet[];
    const written = (sheet: PlanSheet) => sheet.items.flatMap((i) => (i.kind === 'text' ? [i.text] : []));
    /** A room of 4 × 3 m with a run on wall 4 and on wall 1. */
    const kitchen = () => {
      const scene = store().scene!, room = store().room!;
      const items = ['r', 's'].map((runId, i) => ({ ...scene.items[0]!, id: runId, runId, runOffset: 0, position: { x: 1 + i, y: 0, z: 1 }, config: { templateRev: 1, width: 0.6, height: 0.86, depth: 0.6, options: {} } }));
      useEditorStore.setState({ room: { ...room, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], walls: [0, 1, 2, 3].map((i) => ({ id: `w${i}` })) }, scene: { ...scene, items, kitchenRuns: [run('r', 'w3'), run('s', 'w0')] } } as never);
    };
    it('the walls with cabinets come first in the list, then all walls; with one such wall only all of them', async () => {
      kitchen();
      await open();
      expect(names()).toEqual(['Dolaplı duvarlar (2)', 'Bütün duvarlar (4)', 'Duvar 1 (dolap var)', 'Duvar 2', 'Duvar 3', 'Duvar 4 (dolap var)']);
      expect(select('Duvar').value).toBe('1');
      expect(dialog()!.textContent).toContain('Seçilen duvar; kapı ve pencereler');
      await pick('Duvar', 'group:cabinets');
      expect(dialog()!.textContent).toContain('Seçilen duvarlar aynı ölçekte yan yana; kapı ve pencereler');
      expect((await axe(dialog()!)).violations).toEqual([]);
      act(() => useEditorStore.setState({ scene: { ...store().scene!, kitchenRuns: [run('s', 'w0')] } } as never));
      expect(names()).toEqual(['Bütün duvarlar (4)', 'Duvar 1 (dolap var)', 'Duvar 2', 'Duvar 3', 'Duvar 4']);
      // The group is gone: the first wall, as for a wall that was deleted.
      expect(select('Duvar').value).toBe('0');
      await download('DXF indir');
      expect(downloads).toEqual(['mutfak-duvar-1-acinim.dxf']);
    });
    it('one DXF with the walls in the order of the corner', async () => {
      kitchen();
      await open();
      await pick('Duvar', 'group:cabinets');
      await download('DXF indir');
      expect(downloads).toEqual(['mutfak-dolapli-duvarlar-acinim.dxf']);
      const texts = (new DxfParser().parseSync(await text(blobs[0]!))!).entities.flatMap((e) => (e.type === 'TEXT' && e.layer === 'A-ELEV--T-' ? [(e as unknown as { text: string }).text] : []));
      expect(texts.filter((x) => /^Duvar \d$/.test(x))).toEqual(['Duvar 4', 'Duvar 1']);
    });
    it('one page at 1/50 says how to get the openings; at 1/20 there is a page for each wall', async () => {
      kitchen();
      await open();
      await pick('Duvar', 'group:cabinets');
      await pick('Biçim', 'pdf');
      await download('PDF indir');
      expect(downloads).toEqual(['mutfak-dolapli-duvarlar-acinim-pafta.pdf']);
      expect(sheetsOf()).toHaveLength(1);
      expect((state.pdf as ReturnType<typeof vi.fn>).mock.calls[0]![2]).toMatchObject({ title: 'Duvar açınımı – Mutfak, dolaplı duvarlar' });
      expect(status()).toBe(`1 sayfa, 1/50 ölçekle hazırlandı. ${none}`);
      await pick('Ölçek', '50');
      expect([status(), dialog()!.textContent!.split(none).length - 1]).toEqual(['', 1]);
      await download('PDF indir');
      expect(status()).toBe('1 sayfa, 1/50 ölçekle hazırlandı.');
      await pick('Ölçek', '20');
      expect(dialog()!.textContent).not.toContain('açılışları gösterilmez');
      await download('PDF indir');
      expect(status()).toBe('2 sayfa, 1/20 ölçekle hazırlandı.');
      expect(sheetsOf(2).map((s) => written(s).filter((x) => /^\d\/\d$/.test(x)))).toEqual([['1/2'], ['2/2']]);
    });
    it('all walls, in English', async () => {
      await menu(await testI18n('en'));
      await click('Download wall elevation');
      await vi.waitFor(async () => { await act(async () => {}); expect(dialog()?.querySelector('select')).toBeTruthy(); }, { timeout: 10_000 });
      await pick('Wall', 'group:all');
      await pick('Format', 'pdf');
      await download('Download PDF');
      expect(downloads).toEqual(['mutfak-butun-duvarlar-acinim-pafta.pdf']);
      expect(status()).toMatch(/^1 page was made at 1\/\d+\.$/);
      await pick('Scale', '20');
      await download('Download PDF');
      expect(status()).toMatch(/^[2-4] pages were made at 1\/20\.$/);
      expect(dialog()!.textContent).toContain('The chosen walls beside each other');
    });
    it('a wall that does not fit by itself is named in the language of the editor, and nothing is downloaded', async () => {
      kitchen();
      act(() => useEditorStore.setState({ room: { ...store().room!, floorPolygon: [[0, 0], [4, 0], [4, 9], [0, 9]] } } as never));
      await menu(await testI18n('en'));
      await click('Download wall elevation');
      await vi.waitFor(async () => { await act(async () => {}); expect(dialog()?.querySelector('select')).toBeTruthy(); }, { timeout: 10_000 });
      await pick('Wall', 'group:all');
      await pick('Format', 'pdf');
      await pick('Scale', '20');
      await download('Download PDF');
      expect(alert()).toMatch(/^Wall 2 does not fit this paper at this scale .* Choose 1\/50\.$/);
      expect([downloads, status()]).toEqual([[], '']);
    });
    it('a wall that is refused only in the group: the dialog says that it may fit alone, and it does', async () => {
      const refused = async (ceilingHeight: number) => {
        act(() => useEditorStore.setState({ room: { ...store().room!, ceilingHeight } } as never));
        await pick('Duvar', 'group:cabinets');
        await download('PDF indir');
        expect([downloads, status()]).toEqual([[], '']);
        return alert();
      };
      kitchen();
      await open();
      await pick('Duvar', 'group:cabinets');
      await pick('Biçim', 'pdf');
      await pick('Ölçek', '20');
      expect(await refused(4)).toMatch(/^Duvar 1 bu kâğıda bu ölçekte sığmıyor .* 1\/50 seçin\. Bu duvarı tek başına seçersen sığabilir\.$/);
      // Too high for the paper by itself as well: then nothing is promised.
      expect(await refused(4.6)).toMatch(/^Duvar 1 bu kâğıda bu ölçekte sığmıyor .* 1\/50 seçin\.$/);
      await pick('Duvar', '0');
      await download('PDF indir');
      expect(alert()).toMatch(/^Duvar 1 bu kâğıda bu ölçekte sığmıyor .* 1\/50 seçin\.$/);
      act(() => useEditorStore.setState({ room: { ...store().room!, ceilingHeight: 4 } } as never));
      await download('PDF indir');
      expect(downloads).toEqual(['mutfak-duvar-1-acinim-pafta.pdf']);
    });
    it('an automatic 1/20 says nothing about openings that are not shown', async () => {
      kitchen();
      act(() => useEditorStore.setState({ room: { ...store().room!, floorPolygon: [[0, 0], [1.6, 0], [1.6, 1.5], [0, 1.5]] } } as never));
      await open();
      await pick('Duvar', 'group:cabinets');
      await pick('Biçim', 'pdf');
      await download('PDF indir');
      expect(status()).toBe('1 sayfa, 1/20 ölçekle hazırlandı.');
    });
    it('walls that cannot be drawn: said of all of them', async () => {
      await open();
      await pick('Duvar', 'group:all');
      act(() => useEditorStore.setState({ room: { ...store().room!, capturedObjects: null } as never }));
      await download('DXF indir');
      expect(downloads).toEqual([]);
      expect(alert()).toBe('Bu duvarlar çizilemedi. Hiçbir dosya indirilmedi.');
    });
  });
  it('a proposal that arrives while the dialog is open: nothing is downloaded, and the reason is said', async () => {
    await open();
    act(() => useEditorStore.setState({ aiPhase: 'review' }));
    await download('DXF indir');
    expect(downloads).toEqual([]);
    expect(alert()).toBe('Önce açık öneriyi kabul et ya da kapat.');
    act(() => useEditorStore.setState({ aiPhase: 'idle' }));
    await download('DXF indir');
    expect(downloads).toHaveLength(1);
    expect(alert()).toBeNull();
  });
  it('whoever chooses something else while the PDF writer loads is not told that the earlier sheet failed', async () => {
    const { font, pdf } = state;
    try {
      await open();
      await pick('Biçim', 'pdf');
      for (const at of ['font', 'pdf'] as const) {
        let fail = (_: Error) => {}, asked = false;
        const waiting = () => new Promise<never>((_, reject) => { asked = true; fail = reject; });
        state.font = at === 'font' ? waiting : font;
        state.pdf = at === 'pdf' ? waiting : pdf;
        await click('PDF indir');
        await vi.waitFor(async () => { await act(async () => {}); expect(asked).toBe(true); });
        await pick('Kâğıt', at === 'font' ? 'A4' : 'A3');
        await act(async () => fail(new TypeError('Failed to fetch')));
        await vi.waitFor(async () => { await act(async () => {}); expect(button('PDF indir')!.disabled).toBe(false); });
        expect([alert(), status(), downloads]).toEqual([null, '', []]);
      }
    } finally { state.font = font; state.pdf = pdf; }
  });
  it('a part of the PDF writer that does not load is not called a fault of the wall, and the next try works', async () => {
    const missing = 'Dosyayı hazırlayan bölüm yüklenemedi. Bağlantını denetleyip tekrar dene; olmazsa tasarımı kaydet ve sayfayı yenile.', font = state.font, pdf = state.pdf;
    await open();
    await pick('Biçim', 'pdf');
    state.font = async () => { throw new TypeError('Failed to fetch'); };
    await download('PDF indir');
    expect(alert()).toBe(missing);
    state.font = font;
    state.pdf = async () => { throw new TypeError('Failed to fetch dynamically imported module: https://app.test/pdf.js'); };
    await download('PDF indir');
    expect(alert()).toBe(missing);
    expect(downloads).toEqual([]);
    state.pdf = pdf;
    await download('PDF indir');
    expect(alert()).toBeNull();
    expect(downloads).toHaveLength(1);
  });
  it('says that unsaved changes are drawn', async () => {
    await open();
    expect(dialog()!.textContent).not.toContain('kaydedilmemiş');
    act(() => useEditorStore.setState({ dirty: true }));
    expect(dialog()!.textContent).toContain('Ekrandaki tasarım çizilir; kaydedilmemiş değişiklikler de paftadadır.');
  });
  it('does not download before the acknowledgement', async () => {
    window.localStorage.removeItem(PLAN_ACK_KEY);
    resetPlanExportAck();
    await open();
    expect(button('DXF indir')!.disabled).toBe(true);
  });
  it.each(['dxf', 'pdf'])('axe finds nothing in the dialog (%s)', async (format) => {
    await open();
    await pick('Biçim', format);
    expect((await axe(dialog()!)).violations).toEqual([]);
  });
  it('speaks English in the English editor', async () => {
    await menu(await testI18n('en'));
    await click('Download wall elevation');
    expect(dialog()!.textContent).toContain('Export the wall elevation');
    expect([...select('Wall').options].slice(0, 2).map((o) => o.textContent)).toEqual(['All walls (4)', 'Wall 1']);
    await pick('Format', 'pdf');
    expect(select('Scale').options[0]!.textContent).toBe('Largest that fits');
    await download('Download PDF');
    expect(status()).toBe('The sheet was made at 1/20.');
    expect(dialog()!.textContent).not.toMatch(/editor\.|homes\./);
  });
  it('prefills the PDF title block project field with the linked client project name', async () => {
    client.setQueryData(['room', store().roomId], { id: store().roomId, name: 'Mutfak', homeId: 'h1', spaceId: 's1' });
    client.setQueryData(['homes', 'h1'], { id: 'h1', name: 'Mutfak Evi', project: { id: 'p1', name: 'Çankaya 3+1 Daire Tadilatı' } });
    await open();
    await pick('Biçim', 'pdf');
    const projectInput = dialog()!.querySelector<HTMLInputElement>('input[maxlength="60"]')!;
    expect(projectInput.value).toBe('Çankaya 3+1 Daire Tadilatı');
  });
});

describe('the largest scale that fits', () => {
  const sheet = (length: number, scale: 'auto' | 20 | 50 | 100, paper: 'A3' | 'A4' = 'A3') => {
    loadScene(sceneOf([]), []);
    const room = store().room!, input = unfoldingInputOf({ ...store(), room: { ...room, floorPolygon: [[0, 0], [length, 0], [length, 3], [0, 3]] } }, 'Mutfak', { planStairs: [], ceilingRings: [] })!;
    const built = unfoldingSheet(input, 0, { paper, scale, title: { project: 'P', client: '', drawnBy: '', revision: '' }, date: new Date(0) });
    return built.ok ? built.scale : `${built.part} ${Math.round(built.need.w)}`;
  };
  it('goes from 1/20 to 1/50 to 1/100', () => expect([4, 9, 20].map((l) => sheet(l, 'auto'))).toEqual([20, 50, 100]));
  it('never changes a scale that was chosen by hand', () => expect([sheet(4, 50), sheet(4, 100)]).toEqual([50, 100]));
  it('says the size at 1/100 when none fits, also for a wall that is longer than the paper at every scale', () => {
    expect(sheet(60, 'auto')).toBe(sheet(60, 100));
    expect(sheet(60, 'auto')).toMatch(/^plan 6\d\d$/);
  });
});

describe('what is drawn', () => {
  it('takes items from the scene, listed sizes and no seller for a template', () => {
    const p = counter('counter', { width: 2.1, vendor: { id: 'v', slug: 'v', companyName: 'Örnek Mağaza' } });
    loadScene(sceneOf([hostItem()]), [p]);
    const input = unfoldingInputOf(store(), 'Mutfak', { planStairs: [], ceilingRings: [] })!;
    expect(input.scene).toBe(store().scene);
    expect(input.dims.get('counter')!.width).toBe(2.1);
    expect(input.products.get('counter')).toMatchObject({ vendorName: 'Örnek Mağaza' });
    loadScene(sceneOf([hostItem()]), [{ ...p, configTemplate: { line: 'x' } as never }]);
    expect(unfoldingInputOf(store(), 'Mutfak', { planStairs: [], ceilingRings: [] })!.products.get('counter')!.vendorName).toBeNull();
  });
  it('the design zones of the scene reach the sheet: a light line on the wall is in a note', () => {
    loadScene(sceneOf([]), []);
    const room = store().room!, walls = room.floorPolygon.map((_, i) => ({ id: `w${i}` }));
    const light = { id: 'l', kind: 'LIGHT_LINE', type: 'WASHER', host: { kind: 'WALL', wallId: 'w1', from: 0.5, to: 1.5, edge: 'CEILING' } };
    const input = unfoldingInputOf({ ...store(), room: { ...room, walls }, scene: { ...store().scene!, designZones: [light] as never } }, 'Mutfak', { planStairs: [], ceilingRings: [] })!;
    const note = (wall: number) => wallUnfolding(input, wall).notes.includes('Işık hattı ve gizli LED çizilmedi.');
    expect([note(1), note(3)]).toEqual([true, false]);
  });
});
