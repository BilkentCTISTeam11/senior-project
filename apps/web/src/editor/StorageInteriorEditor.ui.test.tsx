// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { i18n as I18n } from 'i18next';
import { axe } from 'vitest-axe';
import { carcassLayout, storageMotion } from '@keyif/scene-engine';
import { emptyScene, type PlacedItem, type StorageInterior } from '@keyif/scene-schema';
import { testI18n } from '../test-i18n';
import { useEditorStore } from './editor.store';
import { registerCameraFramer, type FrameRequest } from './kitchenCamera';
import { StorageLifecycle } from './StorageLifecycle';
import { StorageEditor } from './StorageEditor';
import type { StorageDraft } from './storage';
import { useStorageView } from './storageView.store';
import { configuredModulePlan } from './three/ConfiguredItemMesh';
import { PERF_RUNS_ROOM } from './three/cabinetTestKit';
import { STORAGE_LINE_ID, STORAGE_LINE_JSON, storageCatalog, storageProductId, storageProducts } from './three/storageTestKit';

/** CV3-09i: the interior editor in the module sheet, desktop and at 390 px, on the real Turkish copy. */
vi.mock('../auth/auth.api', () => ({ useMe: () => ({ data: { entitlements: { placementsPerDesign: { limit: 50 } } } }) }));
vi.mock('../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const seedKeys = Object.fromEntries(STORAGE_LINE_JSON.templates.map((t) => [storageProductId(t.seedKey), t.seedKey]));
const templates = storageCatalog();
const s = () => useEditorStore.getState();
const draft: StorageDraft = { preset: 'wardrobe-hinged', picks: [{ wallId: 'w0' }], look: { frontFinish: 'mel-white', handle: 'bar-chrome', carcass: 'white' } };
let root: Root;
let container: HTMLDivElement;
let i18n: I18n;
const main = (): PlacedItem => s().scene!.items.find((i) => i.runId !== undefined && seedKeys[i.productId] === 'gardirop-kapakli')!;
const interior = () => main().config!.interior!;
const by = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
const click = (el: Element) => act(() => (el as HTMLElement).click());
const chip = (group: string, text: string) => [...by(group).querySelectorAll<HTMLElement>('[role="radio"]')].find((r) => r.textContent?.trim() === text)!;
const fire = (el: Element, type: string, init: MouseEventInit = {}) => act(() => void el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init })));
const key = (el: Element, k: string, init: KeyboardEventInit = {}) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })));

async function mount(phone = false) {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: phone && q.includes('max-width'), addEventListener() {}, removeEventListener() {}, media: q }));
  s().load({
    designId: 'd', roomId: 'perf-room', name: 'D', version: 1, room: PERF_RUNS_ROOM, scene: emptyScene('perf-room'),
    products: storageProducts(), templates, customFurnitureEnabled: true, customStorageEnabled: true,
  });
  useEditorStore.setState({ storageCatalog: { status: 'ready', lineId: STORAGE_LINE_ID, seedKeys } });
  expect(s().createStorage(draft).ok).toBe(true);
  useEditorStore.setState({ past: [], future: [] });
  const id = main().id;
  const item = main();
  const plan = configuredModulePlan(templates.get(item.productId), item.productId, item.config!)!;
  useStorageView.setState({ open: {}, order: [], motion: {}, announcement: null });
  useStorageView.getState().register(id, storageMotion(carcassLayout(plan.input), plan.input.interior));
  s().openStorageTool('wardrobe-hinged', s().scene!.kitchenRuns![0]!.id);
  s().select(id);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<I18nextProvider i18n={i18n}><StorageLifecycle /><StorageEditor runId={s().scene!.kitchenRuns![0]!.id} lineOptions={undefined} onClose={() => undefined} onNewRun={() => undefined} setNote={() => undefined} onLive={() => undefined} /></I18nextProvider>));
  return id;
}

beforeEach(async () => {
  i18n = await testI18n('tr');
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the wardrobe editor and its interior editor (desktop)', () => {
  it('shows the storage sheet with the elevation: one cell per zone, dividers, the template default', async () => {
    await mount();
    expect(by('storage-interior-editor')).not.toBeNull();
    const zones = [...container.querySelectorAll('[data-testid^="storage-zone-"]')];
    expect(zones).toHaveLength(interior().bays.reduce((n, b) => n + b.zones.length, 0));
    expect(by('storage-divider-h-b1-1').getAttribute('role')).toBe('slider');
    expect(by('storage-select-hint')).not.toBeNull();
  });

  it('selecting a zone opens its front in 3D (auto), frames the camera, and closing the sheet closes it', async () => {
    const id = await mount();
    const frames: FrameRequest[] = [];
    const off = registerCameraFramer((r) => (frames.push(r), true));
    await click(by('storage-zone-b1z2'));
    off();
    expect(s().storageSelection).toEqual({ itemId: id, bay: 0, zone: 1 });
    expect(useStorageView.getState().open[id]?.auto).toBe(true);
    expect(Object.values(useStorageView.getState().open[id]!.groups).some(Boolean)).toBe(true);
    expect(frames).toHaveLength(1);
    expect(frames[0]!.normal).toEqual([0, 1]);
    expect(by('storage-zone-panel')).not.toBeNull();
    act(() => s().openSheet(null));
    expect(useStorageView.getState().open[id]).toBeUndefined();
    expect(s().storageSelection).toBeNull();
  });

  it('arrow keys move the selection; +/- change the count', async () => {
    await mount();
    await click(by('storage-zone-b1z1'));
    key(by('storage-zone-b1z1'), 'ArrowUp');
    expect(s().storageSelection).toMatchObject({ bay: 0, zone: 1 });
    key(by('storage-zone-b1z2'), 'ArrowDown');
    expect(s().storageSelection).toMatchObject({ bay: 0, zone: 0 });
    key(by('storage-zone-b1z1'), '+');
    expect(interior().bays[0]!.zones[0]!.n).toBe(3);
    key(by('storage-zone-b1z1'), '-');
    expect(interior().bays[0]!.zones[0]!.n).toBe(2);
  });

  it('kind, count, front, height and the remainder: each edit writes the expected interior in its own undo step', async () => {
    await mount();
    await click(by('storage-zone-b1z1'));
    await click(chip('storage-kind', 'Raf'));
    expect(interior().bays[0]!.zones[0]).toMatchObject({ kind: 'SHELVES', n: 2 });
    expect(s().past).toHaveLength(1);
    await click(chip('storage-front', 'Kapaksız'));
    expect(interior().bays[0]!.zones[0]!.front).toBe('OPEN');
    expect(s().past).toHaveLength(2);
    await click(by('storage-count-plus'));
    expect(interior().bays[0]!.zones[0]!.n).toBe(3);
    // The remainder zone is the hanging one: its stepper moves its neighbour above.
    await click(by('storage-zone-b1z2'));
    expect(by('storage-remainder').textContent).toBe('kalan boşluk');
    const before = interior().bays[0]!.zones[2]!.h!;
    await click(by('storage-height-stepper-plus'));
    expect(interior().bays[0]!.zones[2]!.h).toBe(before - 10);
    expect(interior().bays[0]!.zones[1]!.h).toBeUndefined();
    s().flushRunSteps();
  });

  it('with the LED option on, a section has its own LED switch (44 px label), one undo step each way; drawers have none', async () => {
    await mount();
    await click(by('storage-zone-b1z2'));
    expect(by('storage-zone-led')).toBeNull();
    await click(by('storage-led-toggle'));
    const box = by('storage-zone-led') as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(box.closest('label')!.className).toContain('min-h-11');
    expect(box.closest('label')!.textContent).toBe("Bu alanın tüm LED'leri");
    const before = s().past.length;
    await click(by('storage-zone-led'));
    expect(interior().bays[0]!.zones[1]!.led).toBe(false);
    expect(interior().led).toBe(true);
    expect(s().past).toHaveLength(before + 1);
    await click(by('storage-zone-led'));
    expect(interior().bays[0]!.zones[1]).not.toHaveProperty('led');
    await click(by('storage-zone-b1z1'));
    await click(chip('storage-kind', 'Çekmece'));
    expect(by('storage-zone-led')).toBeNull();
  });

  it('a shelf zone has one 44 px LED button per level, numbered from the top, and the all switch', async () => {
    await mount();
    act(() => void s().setModuleConfig(main().id, { interior: { led: true, bays: [{ zones: [{ kind: 'SHELVES', front: 'OPEN', n: 2, h: 600 }, { kind: 'SHELVES', front: 'OPEN', n: 3 }] }, interior().bays[1]!] } }));
    await click(by('storage-zone-b1z2'));
    expect(by('storage-led-cell-1').textContent).toContain('1 · en üst');
    expect(by('storage-led-cell-4').textContent).toContain('4 · en alt');
    expect(by('storage-led-cell-5')).toBeNull();
    expect(by('storage-led-cell-2').className).toContain('h-11');
    await click(by('storage-led-cell-2'));
    expect(interior().bays[0]!.zones[1]!.ledOff).toBe(0b10);
    expect(by('storage-led-cell-2').getAttribute('aria-pressed')).toBe('false');
    expect((by('storage-zone-led') as HTMLInputElement).indeterminate).toBe(true);
    await click(by('storage-zone-led'));
    expect(interior().bays[0]!.zones[1]).not.toHaveProperty('ledOff');
    expect(interior().bays[0]!.zones[1]).not.toHaveProperty('led');
  });

  it('split, remove and presets change the zones; reset puts the template default back', async () => {
    await mount();
    act(() => void s().setModuleConfig(main().id, { interior: { bays: [{ zones: [{ kind: 'SHELVES', front: 'OPEN', n: 3, h: 600 }, { kind: 'SHELVES', front: 'OPEN', n: 3 }] }, interior().bays[1]!] } }));
    useEditorStore.setState({ past: [] });
    await click(by('storage-zone-b1z2'));
    const n = interior().bays[0]!.zones.length;
    await click(by('storage-add-zone'));
    expect(interior().bays[0]!.zones).toHaveLength(n + 1);
    await click(by('storage-remove-zone'));
    expect(interior().bays[0]!.zones).toHaveLength(n);
    await click(by('storage-preset-longHang'));
    expect(interior().bays[0]!.zones.map((z) => z.kind)).toEqual(['HANG']);
    await click(by('storage-reset'));
    expect(interior().bays[0]!.zones.map((z) => z.kind)).toEqual(['DRAWERS', 'HANG', 'SHELVES']);
    expect(s().past).toHaveLength(4);
    expect(s().storageSelection).toBeNull();
  });

  it('bays: add up to the template limit (2), the button then disables; remove, split need the limit too', async () => {
    await mount();
    await click(by('storage-zone-b1z1'));
    const bays = () => interior().bays.length;
    expect(bays()).toBe(2);
    expect(by('storage-add-bay').hasAttribute('disabled')).toBe(true);
    await click(by('storage-remove-bay'));
    expect(bays()).toBe(1);
    await click(by('storage-zone-b1z1'));
    await click(by('storage-add-bay'));
    expect(bays()).toBe(2);
  });

  it('an engine refusal is shown inline in its own words and nothing is written', async () => {
    await mount();
    await click(by('storage-zone-b1z1'));
    const field = by('storage-height-field') as HTMLInputElement;
    act(() => {
      field.value = '90';
    });
    key(field, 'Enter');
    expect(by('storage-interior-notice').textContent).toMatch(/yüksekliği uygun değil/);
    expect(s().past).toHaveLength(0);
  });

  it('the front control offers the three fronts of a hinged wardrobe', async () => {
    await mount();
    await click(by('storage-zone-b1z2'));
    const chips = [...by('storage-front').querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(chips.map((c) => c.textContent)).toEqual(['Kapaksız', 'Kapaklı', 'Camlı']);
    expect(chips.every((c) => c.getAttribute('aria-disabled') !== 'true')).toBe(true);
  });

  it('a divider drag snaps to 1 cm, previews without writing, and commits ONE undo step on release', async () => {
    await mount();
    const divider = by('storage-divider-h-b1-1');
    const scale = Number(by('storage-elevation').getAttribute('data-scale'));
    const before = interior().bays[0]!.zones[0]!.h!;
    fire(divider, 'pointerdown', { clientX: 10, clientY: 200, button: 0 });
    const sceneBefore = s().scene;
    // 47 mm up (rounded onto the 1 cm grid by the move).
    fire(divider, 'pointermove', { clientX: 10, clientY: 200 - 20 * scale * 2.35 });
    fire(divider, 'pointermove', { clientX: 10, clientY: 200 - 47 * scale });
    expect(s().scene).toBe(sceneBefore);
    expect(s().past).toHaveLength(0);
    expect(by('storage-divider-h-b1-1').getAttribute('aria-valuenow')).toBe(String(Math.round((before + 50) / 10)));
    fire(divider, 'pointerup', { clientX: 10, clientY: 200 - 47 * scale });
    expect(interior().bays[0]!.zones[0]!.h).toBe(before + 50);
    expect(s().past).toHaveLength(1);
    s().undo();
    expect(interior().bays[0]!.zones[0]!.h).toBe(before);
  });

  it('a drag past a bound stops at it (drawer zone: at most 32 cm per drawer); a refused move keeps the last good draft', async () => {
    await mount();
    const divider = by('storage-divider-h-b1-1');
    const scale = Number(by('storage-elevation').getAttribute('data-scale'));
    fire(divider, 'pointerdown', { clientX: 10, clientY: 300, button: 0 });
    fire(divider, 'pointermove', { clientX: 10, clientY: 300 - 900 * scale });
    fire(divider, 'pointerup', { clientX: 10, clientY: 300 - 900 * scale });
    expect(interior().bays[0]!.zones[0]!.h).toBe(640);
    expect(s().past).toHaveLength(1);
  });

  it('Escape cancels a drag; the keyboard moves a divider by 1 cm per press (one undo step per chain)', async () => {
    await mount();
    const divider = by('storage-divider-h-b1-1');
    const before = interior().bays[0]!.zones[0]!.h!;
    fire(divider, 'pointerdown', { clientX: 10, clientY: 300, button: 0 });
    // The handle takes focus on pointerdown, so a real Escape keydown lands on it.
    expect(document.activeElement).toBe(divider);
    fire(divider, 'pointermove', { clientX: 10, clientY: 250 });
    key(divider, 'Escape');
    fire(divider, 'pointerup', { clientX: 10, clientY: 250 });
    expect(interior().bays[0]!.zones[0]!.h).toBe(before);
    key(divider, 'ArrowUp');
    key(divider, 'ArrowUp');
    expect(interior().bays[0]!.zones[0]!.h).toBe(before + 20);
    s().flushRunSteps();
    expect(s().past).toHaveLength(1);
  });

  it('a bay divider drag changes the two bay widths and commits once', async () => {
    await mount();
    const divider = by('storage-divider-v-1');
    const scale = Number(by('storage-elevation').getAttribute('data-scale'));
    fire(divider, 'pointerdown', { clientX: 100, clientY: 100, button: 0 });
    fire(divider, 'pointermove', { clientX: 100 + 30 * scale, clientY: 100 });
    fire(divider, 'pointerup', { clientX: 100 + 30 * scale, clientY: 100 });
    const [a, b] = interior().bays;
    expect(a!.w).toBeGreaterThan(0);
    expect(b!.w).toBeUndefined();
    expect(s().past).toHaveLength(1);
  });

  it('STORAGE_FRONT_BLOCKED of this module is listed with its zone and marked', async () => {
    const id = await mount();
    act(() =>
      useEditorStore.setState({
        validation: { ok: true, issues: [{ code: 'STORAGE_FRONT_BLOCKED', severity: 'WARNING', itemIds: [id], message: 'x', details: { runId: 'r', zone: 'b1z2', group: 'g' } }] } as never,
      }),
    );
    expect(by('storage-front-blocked').textContent).toContain('1. sütun, 2. alan');
  });

  it('is axe-clean', async () => {
    await mount();
    await click(by('storage-zone-b1z2'));
    const results = await axe(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    expect(results.violations.map((v) => v.id)).toEqual([]);
  });
});

describe('the interior editor at 390 px', () => {
  it('no dividers to drag; every control of the panels is a 44 px target; zone hit boxes are at least 44 px', async () => {
    await mount(true);
    expect(by('storage-interior-editor').getAttribute('data-phone')).toBe('true');
    expect(container.querySelector('[data-testid^="storage-divider"]')).toBeNull();
    await click(by('storage-zone-b1z1'));
    for (const b of container.querySelectorAll<HTMLElement>('[data-testid="storage-zone-panel"] button, [data-testid="storage-bay-panel"] button')) {
      expect(b.className, b.textContent ?? '').toMatch(/h-11|min-h-11/);
    }
    for (const z of container.querySelectorAll<HTMLElement>('[data-testid^="storage-zone-b"]')) {
      expect(parseFloat(z.style.width)).toBeGreaterThanOrEqual(44);
      expect(parseFloat(z.style.height)).toBeGreaterThanOrEqual(44);
    }
  });

  it('the steppers change a zone height and a bay width (one undo step per chain)', async () => {
    await mount(true);
    await click(by('storage-zone-b1z1'));
    const before = interior().bays[0]!.zones[0]!.h!;
    await click(by('storage-height-stepper-plus'));
    await click(by('storage-height-stepper-plus'));
    s().flushRunSteps();
    expect(interior().bays[0]!.zones[0]!.h).toBe(before + 20);
    expect(s().past).toHaveLength(1);
    await click(by('storage-width-stepper-plus'));
    s().flushRunSteps();
    expect(interior().bays[0]!.w).toBeGreaterThan(0);
    expect(s().past).toHaveLength(2);
  });

  it('is axe-clean', async () => {
    await mount(true);
    await click(by('storage-zone-b1z2'));
    const results = await axe(document.body, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
    expect(results.violations.map((v) => v.id)).toEqual([]);
  });
});

describe('the pinned elevation (09m2)', () => {
  it('at 390 px the elevation sits in the sticky block, at most 40 % of the screen, and is still there after a zone is selected and the toolbar is used', async () => {
    await mount(true);
    const sticky = by('storage-pin-slot');
    expect(sticky.contains(by('storage-elevation'))).toBe(true);
    await click(by('storage-zone-b1z2'));
    expect(by('storage-zone-panel')).not.toBeNull();
    // The zone toolbar is below the sticky block, not inside it: the picture is never pushed off by it.
    expect(sticky.contains(by('storage-zone-panel'))).toBe(false);
    expect(sticky.contains(by('storage-elevation'))).toBe(true);
    const scale = Number(by('storage-elevation').getAttribute('data-scale'));
    expect(scale).toBeGreaterThan(0);
    expect(Number(by('storage-elevation').style.height.replace('px', ''))).toBeLessThanOrEqual(window.innerHeight * 0.4 + 2);
    expect(by('storage-interior-editor').getAttribute('data-phone')).toBe('true');
  });

  it('cells are named by position and in words, and drawn with a label inside', async () => {
    await mount();
    const label = by('storage-zone-b1z2').getAttribute('aria-label')!;
    expect(label).toMatch(/^(Sol|Orta|Sağ) sütun, |^1\. sütun, |^[a-zçğıöşü]+, /i);
    expect(label).toMatch(/askı|raf|çekmece/);
    expect(by('storage-cell-label-b1z2').textContent).toMatch(/Askı/);
  });

  it('cell text: kind and size with the unit; two lines or the size alone (the glyph says the kind) in a narrow cell; nothing in a sliver', async () => {
    const { cellText } = await import('./StorageInteriorEditor');
    const t = ((k: string, o?: Record<string, unknown>) =>
      ({ 'editor.storage.interior.cm': `${o?.cm} cm`, 'editor.storage.interior.kind.SHELVES': 'Raf', 'editor.storage.interior.kind.HANG': 'Askı', 'editor.storage.interior.cell.count': `${o?.kind} ×${o?.n}`, 'editor.storage.interior.zoneTitleWords': `${o?.kind} · ${o?.cm} cm` })[k] ?? k) as never;
    expect(cellText(t, 'SHELVES', 1, 36, 200, 60)).toEqual(['Raf ×1 · 36 cm']);
    expect(cellText(t, 'HANG', undefined, 152, 200, 150)).toEqual(['Askı · 152 cm']);
    expect(cellText(t, 'SHELVES', 3, 36, 70, 60)).toEqual(['Raf ×3', '36 cm']);
    expect(cellText(t, 'SHELVES', 3, 36, 52, 30)).toEqual(['36 cm']);
    expect(cellText(t, 'SHELVES', 3, 36, 30, 30)).toBeNull();
    expect(cellText(t, 'SHELVES', 3, 6, 200, 12)).toBeNull();
  });

  it('the toolbar names the zone by what is in it, with Yatay böl / Dikey böl / Sil and the rarer controls under Daha fazla', async () => {
    await mount();
    await click(by('storage-zone-b1z2'));
    expect(by('storage-zone-title').textContent).toMatch(/^Askı · \d+ cm/);
    expect(by('storage-add-zone').textContent).toBe('Yatay böl');
    expect(by('storage-split-bay').textContent).toBe('Dikey böl');
    expect(by('storage-remove-zone').textContent).toBe('Sil');
    expect(by('storage-zone-more').textContent).toContain('Daha fazla');
    expect(by('storage-zone-more').contains(by('storage-front'))).toBe(true);
  });
});

describe('a stale interior', () => {
  it('names the reason and offers the reset', async () => {
    await mount();
    const bad: StorageInterior = { bays: [{ zones: [{ kind: 'HANG', front: 'DOOR', h: 400 }, { kind: 'SHELVES', front: 'OPEN', n: 1 }] }] };
    act(() => {
      const items = s().scene!.items.map((i) => (i.id === main().id ? { ...i, config: { ...i.config!, interior: bad } } : i));
      useEditorStore.setState({ scene: { ...s().scene!, items } });
    });
    expect(by('storage-interior-stale').textContent).toMatch(/uymuyor/);
    await click(by('storage-reset'));
    expect(by('storage-zone-b1z1')).not.toBeNull();
  });
});
