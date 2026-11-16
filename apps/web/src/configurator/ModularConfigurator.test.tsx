// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { r3f, resetR3f, setGltfPending, silenceIntrinsicWarnings } from '../test-r3f-viewer';
import { testI18n } from '../test-i18n';
import { ottomanView, storageView, view } from './modular.fixtures';
import { buildConfiguratorData, composeParamOf } from './modular.logic';
import { decodeComposeDraft } from '@keyif/scene-schema';
import { ModularConfigurator } from './ModularConfigurator';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('@react-three/fiber', async () => (await import('../test-r3f-viewer')).fiberMock);
vi.mock('@react-three/drei', async () => (await import('../test-r3f-viewer')).dreiMock);

const data = buildConfiguratorData(view())!;
let root: Root;
let container: HTMLDivElement;
const onPlace = vi.fn();
const onReady = vi.fn();

async function mount(props: Partial<React.ComponentProps<typeof ModularConfigurator>> = {}, lng: 'tr' | 'en' = 'tr') {
  const i18n = await testI18n(lng);
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <ModularConfigurator data={data} onPlace={onPlace} onReady={onReady} {...props} />
      </I18nextProvider>,
    );
  });
  await vi.waitFor(() => expect(container.querySelector('[data-testid="r3f-canvas"]')).not.toBeNull());
}
const q = (selector: string) => container.querySelector<HTMLElement>(selector);
const qa = (selector: string) => [...container.querySelectorAll<HTMLElement>(selector)];
const click = (el: Element | null) => {
  if (!el) throw new Error('element not found');
  act(() => (el as HTMLElement).click());
};
const tiles = () => qa('[data-testid^="tile-"] button[aria-pressed]').map((b) => b.getAttribute('aria-label'));
const removeButtons = () => qa('[data-testid^="tile-"] button:not([aria-pressed])');

beforeEach(() => {
  resetR3f();
  silenceIntrinsicWarnings();
  for (const row of view().mapping) setGltfPending(row.product.mobileGlb!);
  onPlace.mockReset();
  onReady.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

it('shows the presets, swatches, module strip, total, size and a text alternative for the view', async () => {
  await mount();
  expect(qa('[data-testid^="preset-"]').map((b) => b.textContent)).toEqual(['Düz', 'L sağ']);
  expect(qa('[data-testid^="finish-"]').map((b) => b.textContent)).toEqual(['Dove', 'Keten', 'Taş']);
  expect(tiles()).toEqual(['laf-loveseat, Dove', 'armless-chair, Dove', 'raf-loveseat, Dove']);
  expect(q('[data-testid="total"]')!.textContent).toContain('3.000');
  expect(q('[data-testid="module-count"]')!.textContent).toBe('toplam 3 modül');
  expect(q('[data-testid="dimensions"]')!.textContent).toMatch(/^\d+ × \d+ cm$/);
  expect(q('[role="img"]')!.getAttribute('aria-label')).toMatch(/^Kanepe önizlemesi\. Ölçüler: \d+ × \d+ cm\. Modüller: laf-loveseat, armless-chair, raf-loveseat\.$/);
  expect(q('[aria-live="polite"] [data-testid="total"]')).not.toBeNull();
  expect(onReady).toHaveBeenCalledTimes(1);
  // Every target is at least 44 px (tile buttons set a 44 px minimum height; the icon buttons are size-11).
  expect(q('[data-testid="add-end"]')).toBeNull();
});

it('requests one model per unique URL and clears them from the cache on unmount', async () => {
  await mount();
  const unique = new Set(r3f.gltfRequests);
  expect([...unique].sort()).toEqual(['/armless-chair-dove-m.glb', '/laf-loveseat-dove-m.glb', '/raf-loveseat-dove-m.glb']);
  act(() => root.unmount());
  expect(r3f.clear.mock.calls.map((c) => c[0]).sort()).toEqual([...unique].sort());
  root = createRoot(container);
});

it('changes the preset directly while clean and asks first once edited', async () => {
  await mount();
  click(q('[data-testid="preset-l-right"]'));
  expect(tiles()).toEqual(['laf-sofa, Dove', 'corner, Dove', 'raf-loveseat, Dove']);
  click(q('[data-testid="finish-stone"]'));
  click(q('[data-testid="preset-straight"]'));
  const dialog = q('[role="dialog"]')!;
  expect(dialog.getAttribute('aria-label')).toBe('Düzen değiştirilsin mi?');
  expect(dialog.contains(document.activeElement)).toBe(true);
  act(() => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(q('[role="dialog"]')).toBeNull();
  expect(tiles()[0]).toContain('laf-sofa');
  click(q('[data-testid="preset-straight"]'));
  click(q('[data-testid="preset-confirm"]'));
  // The group finish (Taş) is kept; the loveseats are not sold in it and keep Dove as a per-module finish.
  expect(tiles()).toEqual(['laf-loveseat, Dove', 'armless-chair, Taş', 'raf-loveseat, Dove']);
});

it('adds a module at the open right end through the picker, and traps focus in it', async () => {
  await mount();
  click(removeButtons()[2]!);
  expect(tiles()).toHaveLength(2);
  const add = q('[data-testid="add-end"]')!;
  expect(add.getAttribute('aria-label')).toBe('Sağ uca modül ekle');
  add.focus();
  click(add);
  const dialog = q('[role="dialog"]')!;
  expect(dialog.getAttribute('aria-modal')).toBe('true');
  const first = qa('[role="dialog"] button')[0]!;
  const last = qa('[role="dialog"] button').at(-1)!;
  last.focus();
  act(() => last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })));
  expect(document.activeElement).toBe(first);
  // The arm module fits; a second ARM_LEFT does not (no join).
  expect(q('[data-testid="candidate-raf-loveseat"]')).not.toBeNull();
  expect(q('[data-testid="candidate-laf-loveseat"]')).toBeNull();
  act(() => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(q('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(q('[data-testid="add-end"]'));
  click(q('[data-testid="add-end"]'));
  click(q('[data-testid="candidate-raf-loveseat"]'));
  expect(tiles()).toEqual(['laf-loveseat, Dove', 'armless-chair, Dove', 'raf-loveseat, Dove']);
  expect(q('[role="dialog"]')).toBeNull();
});

it('warns about an open end and disables placing only for BLOCK issues', async () => {
  await mount();
  click(removeButtons()[2]!);
  const messages = q('[data-testid="messages"]')!;
  expect(messages.getAttribute('aria-live')).toBe('polite');
  expect(messages.querySelector('[data-severity="WARNING"]')!.textContent).toBe('Bu modüler grubun açık bir ucu var.');
  expect((q('[data-testid="place"]') as HTMLButtonElement).disabled).toBe(false);
});

it('a group finish that some modules lack says so; a selected tile gets its own finish and "Grupla aynı"', async () => {
  await mount();
  click(q('[data-testid="preset-l-right"]'));
  click(q('[data-testid="finish-linen"]'));
  expect(q('[data-testid="notice"]')!.textContent).toBe('1 modülde yok');
  expect(q('[data-testid="finish-linen"]')!.getAttribute('aria-pressed')).toBe('true');
  // Select the second tile (corner, kept on its finish): its own swatches apply.
  click(qa('[data-testid^="tile-"] button[aria-pressed]')[1]!);
  expect(qa('[data-testid^="tile-"] button[aria-pressed]')[1]!.getAttribute('aria-pressed')).toBe('true');
  expect((q('[data-testid="finish-linen"]') as HTMLButtonElement).disabled).toBe(true);
  expect(q('[data-testid="finish-same"]')).not.toBeNull();
  click(q('[data-testid="finish-stone"]'));
  expect(q('[data-testid="finish-stone"]')!.getAttribute('aria-pressed')).toBe('true');
});

it('selecting a tile sets a per-module finish and "Grupla aynı" clears it', async () => {
  await mount();
  click(qa('[data-testid^="tile-"] button[aria-pressed]')[1]!);
  click(q('[data-testid="finish-stone"]'));
  expect(tiles()[1]).toBe('armless-chair, Taş');
  expect(q('[data-testid="finish-same"]')).not.toBeNull();
  click(q('[data-testid="finish-same"]'));
  expect(tiles()[1]).toBe('armless-chair, Dove');
});

it('a tap on a member in the view selects its tile', async () => {
  await mount();
  const member = q('group[name]:not([name=""])')!;
  click(member);
  const id = member.getAttribute('name')!;
  expect(q(`[data-testid="tile-${id}"] button[aria-pressed]`)!.getAttribute('aria-pressed')).toBe('true');
});

it('undo and redo buttons and Ctrl+Z walk the edits', async () => {
  await mount();
  const [undo, redo] = qa('button[aria-label="Geri al"], button[aria-label="Yinele"]') as HTMLButtonElement[];
  expect(undo!.disabled).toBe(true);
  click(removeButtons()[2]!);
  expect(tiles()).toHaveLength(2);
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true })));
  expect(tiles()).toHaveLength(3);
  expect(redo!.disabled).toBe(false);
  click(redo!);
  expect(tiles()).toHaveLength(2);
});

it('"Odaya yerleştir" hands over the compose parameter and the first product', async () => {
  await mount();
  click(q('[data-testid="place"]'));
  expect(onPlace).toHaveBeenCalledTimes(1);
  const request = onPlace.mock.calls[0]![0] as { compose: string; productId: string };
  expect(request.productId).toBe('p-laf-loveseat-dove');
  expect(request.compose).toMatch(/^[A-Za-z0-9_-]+$/);
});

it('a lost WebGL context swaps the view for a retry panel', async () => {
  await mount();
  act(() => {
    const event = new Event('webglcontextlost', { cancelable: true });
    r3f.state.gl.domElement.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
  expect(q('[data-testid="canvas-lost"]')!.textContent).toContain('3B görünüm kesildi.');
  expect(q('[data-testid="r3f-canvas"]')).toBeNull();
  click(q('[data-testid="canvas-lost"] button'));
  await vi.waitFor(() => expect(q('[data-testid="r3f-canvas"]')).not.toBeNull());
});

it('speaks English with the English labels', async () => {
  await mount({}, 'en');
  expect(q('[data-testid="place"]')!.textContent).toBe('Place in a room');
  expect(q('[data-testid="finish-linen"]')!.textContent).toBe('Linen');
});

it('preset chips say which layout is on; the pressed one follows the chain', async () => {
  await mount();
  const pressed = () => qa('[data-testid^="preset-"]').map((b) => b.getAttribute('aria-pressed'));
  expect(pressed()).toEqual(['true', 'false']);
  click(q('[data-testid="preset-l-right"]'));
  expect(pressed()).toEqual(['false', 'true']);
  click(removeButtons()[2]!);
  expect(pressed()).toEqual(['false', 'false']);
});

it('after an add that removes the "+", focus moves to the new tile; after a remove, to the strip', async () => {
  await mount();
  click(removeButtons()[2]!);
  expect(document.activeElement).toBe(q('ul[aria-label="Modüller"]'));
  const add = q('[data-testid="add-end"]')!;
  add.focus();
  click(add);
  click(q('[data-testid="candidate-raf-loveseat"]'));
  expect(q('[data-testid="add-end"]')).toBeNull();
  const last = qa('[data-testid^="tile-"]').at(-1)!;
  expect(document.activeElement).toBe(last.querySelector('button'));
});

it('lists each finish fallback of a restored draft as its own notice line', async () => {
  await mount({
    init: { notice: { kind: 'restored', dropped: 1, fallbacks: [{ moduleKey: 'corner', requested: 'linen', used: 'dove' }] } },
  });
  const lines = qa('[data-testid="notice"] p').map((p) => p.textContent);
  expect(lines).toEqual(['1 modül artık sunulmuyor, çıkarıldı.', 'corner modülü Keten renginde yok, Dove kullanıldı']);
});

it('removes the context-loss listener when it unmounts', async () => {
  await mount();
  const canvas = r3f.state.gl.domElement;
  const remove = vi.spyOn(canvas, 'removeEventListener');
  act(() => root.unmount());
  expect(remove).toHaveBeenCalledWith('webglcontextlost', expect.any(Function));
  root = createRoot(container);
});

describe('MOD-7 7b-2: free modules (ottoman)', () => {
  const withOttoman = buildConfiguratorData(ottomanView())!;
  const mountOttoman = async (lng: 'tr' | 'en' = 'tr') => {
    for (const finish of ['dove', 'linen']) setGltfPending(`/footrest-${finish}-m.glb`);
    await mount({ data: withOttoman }, lng);
  };
  const freeTiles = () => qa('[data-testid^="tile-"][data-free] button[aria-pressed]');

  it('shows "Puf ekle" only when the revision has a free module', async () => {
    await mount();
    expect(q('[data-testid^="free-add-"]')).toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    await mountOttoman();
    const add = q('[data-testid="free-add-footrest"]')!;
    expect(add.textContent).toBe('Puf ekle');
    expect(add.getAttribute('aria-label')).toBe('Puf ekle: Puf');
  });

  it('adds the ottoman as its own tile, priced and counted, without changing the dimensions', async () => {
    await mountOttoman();
    const dims = q('[data-testid="dimensions"]')!.textContent;
    const add = q('[data-testid="free-add-footrest"]')!;
    act(() => add.focus());
    click(add);
    expect(freeTiles().map((b) => b.getAttribute('aria-label'))).toEqual(['Puf, Dove']);
    // Focus moves to the new ottoman tile; the canvas text alternative names it.
    expect(document.activeElement).toBe(freeTiles()[0]);
    expect(q('[role="img"]')!.getAttribute('aria-label')).toMatch(/Modüller: laf-loveseat, armless-chair, raf-loveseat, Puf\.$/);
    expect(freeTiles()[0]!.getAttribute('aria-pressed')).toBe('true');
    expect(q('[data-testid="total"]')!.textContent).toContain('4.000');
    expect(q('[data-testid="module-count"]')!.textContent).toBe('toplam 4 modül');
    expect(q('[data-testid="dimensions"]')!.textContent).toBe(dims);
    expect(r3f.gltfRequests).toContain('/footrest-dove-m.glb');
    // Its own finish through the module swatches.
    click(q('[data-testid="finish-linen"]'));
    expect(freeTiles()[0]!.getAttribute('aria-label')).toBe('Puf, Keten');
    // The hand-off carries it.
    click(q('[data-testid="place"]'));
    const decoded = decodeComposeDraft(onPlace.mock.calls[0]![0].compose);
    expect(decoded.ok && decoded.draft.o?.map((o) => [o[0], o[3]])).toEqual([['footrest', 'linen']]);
    expect(onPlace.mock.calls[0]![0].compose).toBe(composeParamOf(onPlace.mock.calls[0]![1], withOttoman));
  });

  it('shows Sola / Öne / Sağa on the selected ottoman, moves it and nudges it with the arrow keys', async () => {
    await mountOttoman();
    expect(q('[data-testid="free-placement"]')).toBeNull();
    click(q('[data-testid="free-add-footrest"]'));
    const buttons = qa('[data-testid="free-placement"] button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Sola', 'Öne', 'Sağa']);
    // Label in Name: the accessible name is the visible word (the group names the purpose).
    expect(buttons.every((b) => !b.hasAttribute('aria-label'))).toBe(true);
    expect(q('[data-testid="free-placement"]')!.getAttribute('aria-label')).toBe('Pufun yeri');
    expect(buttons.every((b) => b.className.includes('min-h-11'))).toBe(true);
    const poseOf = () => {
      const decoded = decodeComposeDraft(onPlaceCompose());
      return decoded.ok ? decoded.draft.o![0]! : null;
    };
    const onPlaceCompose = () => {
      onPlace.mockReset();
      click(q('[data-testid="place"]'));
      return onPlace.mock.calls[0]![0].compose as string;
    };
    const front = poseOf()!;
    click(q('[data-testid="free-left"]'));
    expect(poseOf()![1]).toBeLessThan(0);
    click(q('[data-testid="free-right"]'));
    expect(poseOf()![1]).toBeGreaterThan(front[1]);
    click(q('[data-testid="free-front"]'));
    expect(poseOf()).toEqual(front);
    const tile = freeTiles()[0]!;
    act(() => tile.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })));
    act(() => tile.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
    const nudged = poseOf()!;
    expect(nudged[1]).toBeCloseTo(front[1] + 0.05, 5);
    expect(nudged[2]).toBeCloseTo(front[2] + 0.05, 5);
    // Deselecting hides the placement buttons; a seat tile never shows them.
    click(tile);
    expect(q('[data-testid="free-placement"]')).toBeNull();
    click(qa('[data-testid^="tile-"]:not([data-free]) button[aria-pressed]')[0]!);
    expect(q('[data-testid="free-placement"]')).toBeNull();
  });

  it('removes the ottoman with its ×, and disables "Puf ekle" with the reason at the limit', async () => {
    await mountOttoman('en');
    click(q('[data-testid="free-add-footrest"]'));
    click(q('[data-testid="free-add-footrest"]'));
    expect(freeTiles()).toHaveLength(2);
    expect(q('[data-testid="free-add-footrest"]')!.hasAttribute('disabled')).toBe(true);
    expect(q('[data-testid="free-add-reason-footrest"]')!.textContent).toBe('The ottoman limit is reached.');
    expect(q('[data-testid="free-add-footrest"]')!.textContent).toBe('Add ottoman');
    click(qa('[data-testid^="tile-"][data-free] button:not([aria-pressed])')[0]!);
    expect(freeTiles()).toHaveLength(1);
    expect(q('[data-testid="free-add-footrest"]')!.hasAttribute('disabled')).toBe(false);
  });

  it('keeps the last seat × off and says why while an ottoman stays', async () => {
    await mountOttoman();
    for (let i = 0; i < 2; i++) click(removeButtons()[removeButtons().length - 1]!);
    expect(tiles()).toHaveLength(1);
    expect(q('[data-testid="last-seat-reason"]')).toBeNull();
    click(q('[data-testid="free-add-footrest"]'));
    const seatX = qa('[data-testid^="tile-"]:not([data-free]) button:not([aria-pressed])')[0]!;
    expect(seatX.hasAttribute('disabled')).toBe(true);
    expect(seatX.getAttribute('title')).toBe('Pufu bırakmak için en az bir oturma modülü gerekir.');
    expect(seatX.getAttribute('aria-describedby')).toBe('last-seat-reason');
    expect(q('#last-seat-reason')!.textContent).toBe('Pufu bırakmak için en az bir oturma modülü gerekir.');
  });
});

describe('MOD-9c: a storage system', () => {
  const storage = buildConfiguratorData(storageView())!;
  beforeEach(() => {
    for (const row of storageView().mapping) setGltfPending(row.product.mobileGlb!);
  });

  it('reads the storage wording, shows W × D × H and no ottoman controls', async () => {
    await mount({ data: storage });
    expect(q('[data-testid="dimensions"]')!.textContent).toBe('120 × 29 × 120 cm');
    expect(q('[role="img"]')!.getAttribute('aria-label')).toBe('Raf sistemi önizlemesi. Ölçüler: 120 × 29 × 120 cm. Modüller: cx-1, cx-2, cx-3.');
    expect(container.textContent).toContain('Renk (tüm raf sistemi)');
    expect(q('[role="group"][aria-label="Renk (tüm raf sistemi)"]')).not.toBeNull();
    expect(container.textContent).not.toMatch(/kanepe|Puf/i);
    expect(qa('[data-testid^="free-add-"]')).toEqual([]);
    expect(q('[data-testid="dimension-height"]')!.textContent).toBe('120 cm');
    expect(q('[data-testid="dimension-width"]')!.textContent).toBe('120 cm');
    expect(q('[data-testid="dimension-depth"]')!.textContent).toBe('29 cm');
  });

  it('the placeholder boxes follow the product height of the current finish and the view refits when it changes', async () => {
    await mount({ data: storage });
    const box = (itemId: string) => q(`mesh[name="grey-${itemId}"] boxgeometry`)!.getAttribute('args');
    const ids = qa('[data-testid^="tile-"]').map((el) => el.dataset.testid!.slice(5));
    expect(ids.map(box)).toEqual(['0.4,1.2,0.29', '0.4,1.2,0.29', '0.4,1.2,0.29']);
    const fits = r3f.boundsFit.mock.calls.length;
    click(q('[data-testid="finish-oak"]'));
    expect(ids.map(box)).toEqual(['0.4,0.9,0.29', '0.4,0.8,0.29', '0.4,0.9,0.29']);
    expect(q('[data-testid="dimensions"]')!.textContent).toBe('120 × 29 × 90 cm');
    expect(q('[data-testid="dimension-height"]')!.textContent).toBe('90 cm');
    expect(r3f.boundsFit.mock.calls.length).toBeGreaterThan(fits);
  });

  it('English storage wording', async () => {
    await mount({ data: storage }, 'en');
    expect(q('[role="img"]')!.getAttribute('aria-label')).toBe('Shelf system preview. Size: 120 × 29 × 120 cm. Modules: cx-1, cx-2, cx-3.');
    expect(container.textContent).toContain('Colour (whole shelf system)');
  });
});

it('MOD-9c: a sofa keeps W × D, the sofa wording and no height line', async () => {
  await mount();
  expect(q('[data-testid="dimensions"]')!.textContent).toMatch(/^\d+ × \d+ cm$/);
  expect(container.textContent).toContain('Renk (tüm kanepe)');
  expect(q('[data-testid="dimension-height"]')).toBeNull();
  expect(q('[data-testid="dimension-width"]')).not.toBeNull();
});
