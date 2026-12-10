// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { i18n as I18n } from 'i18next';
import { emptyScene, type PlacedItem, type WallZone } from '@keyif/scene-schema';
import { testI18n } from '../../test-i18n';
import { CustomDesignHub } from '../CustomDesignHub';
import { BuiltInLedControls, builtInLedCount } from '../defaultSpotsUi';
import { useEditorStore } from '../editor.store';
import { commitLayer, zonesOf } from '../designZones/designZoneActions';
import { builtInLedOn } from '../three/ledLook';
import { PERF_RUNS_ROOM } from '../three/cabinetTestKit';
import { STORAGE_LINE_ID, STORAGE_LINE_JSON, storageCatalog, storageProductId, storageProducts } from '../three/storageTestKit';
import { useWallTool } from './wallTool.store';
import { liningFor } from './wallToolActions';
import { WallToolSheet } from './WallToolSheet';

/** CV3-10-4: the niche editor, the "TV duvarı" preset (one undo step with its storage run) and the "Gizli LED" switch, on the real Turkish copy. */
vi.mock('../../auth/auth.api', () => ({ useMe: () => ({ data: { entitlements: { placementsPerDesign: { limit: 50 } } } }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const seedKeys = Object.fromEntries(STORAGE_LINE_JSON.templates.map((t) => [storageProductId(t.seedKey), t.seedKey]));
const s = () => useEditorStore.getState();
let root: Root;
let container: HTMLDivElement;
let i18n: I18n;

/** The 4 x 3.2 m perf room (walls w0..w3, 2.6 m ceiling) with the storage line loaded and every flag on. */
function load() {
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null });
  s().load({
    designId: 'd', roomId: 'perf-room', name: 'D', version: 1, room: PERF_RUNS_ROOM, scene: emptyScene('perf-room'), products: storageProducts(), templates: storageCatalog(),
    customFurnitureEnabled: true, customStorageEnabled: true, wallTreatmentsEnabled: true, designWallsEnabled: true, lightLinesEnabled: true,
  });
  useEditorStore.setState({ storageCatalog: { status: 'ready', lineId: STORAGE_LINE_ID, seedKeys } });
}
async function render(node: React.ReactNode) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>));
}
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element | null | undefined) => act(() => (el as HTMLElement).click());
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(text));
const plus = (id: string) => q(id)!.querySelectorAll('button')[1]!;
const minus = (id: string) => q(id)!.querySelectorAll('button')[0]!;
const treated = () => zonesOf().filter((z): z is WallZone => z.kind === 'WALL_ZONE' && !!(z as WallZone).panel);
const zone = () => treated().find((z) => z.id === useWallTool.getState().zoneId)!;
const runMembers = (): PlacedItem[] => s().scene!.items.filter((i) => i.runId !== undefined);

async function lambriOnWall(n = 1) {
  useWallTool.getState().start('lambri');
  await render(<WallToolSheet onClose={() => {}} />);
  await click(button(`Duvar ${n}`));
}

beforeEach(async () => {
  i18n = await testI18n('tr');
  load();
});
afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
  root = undefined as never;
});

describe('niş and gömme raf', () => {
  it('"Niş ekle" deepens the lambri lining to 15 cm and adds a 60 x 60 cm recess, one commit each; the last removal thins it back', async () => {
    await lambriOnWall();
    const thin = zone().protrusion;
    const steps = s().past.length;
    await click(q('wall-recess-add'));
    expect(zone().protrusion).toBe(0.15);
    expect(zone().recesses).toHaveLength(1);
    expect(zone().recesses![0]).toMatchObject({ from: 1.7, to: 2.3, bottom: 0.9, top: 1.5, depth: 0.13 });
    await click(q('wall-recess-add'));
    expect(zone().recesses).toHaveLength(2);
    expect(s().past.length).toBe(steps + 2);
    // Shelves and the recess LED on the second (open) recess.
    await click(plus('wall-recess-shelves'));
    await click(plus('wall-recess-shelves'));
    await click(q('wall-recess-led'));
    expect(zone().recesses![1]).toMatchObject({ shelves: 2, led: true });
    await click(minus('wall-recess-shelves'));
    await click(minus('wall-recess-shelves'));
    expect('shelves' in zone().recesses![1]!).toBe(false);
    // Moving a recess is a 1 cm-snapped pair change.
    const was = zone().recesses![1]!;
    await click(plus('wall-recess-bottom'));
    expect(zone().recesses![1]).toMatchObject({ bottom: Number((was.bottom + 0.05).toFixed(2)), top: Number((was.top + 0.05).toFixed(2)) });
    await click(q('wall-recess-remove'));
    await click(q('wall-recess-remove'));
    expect('recesses' in zone()).toBe(false);
    expect(zone().protrusion).toBe(thin);
    expect(zone().protrusion).toBe(liningFor(zone().panel!));
  });

  it('the steppers stop at the lining depth and the panel margin (no BLOCK); stored data past them shows the engine BLOCK text, and the recess stays', async () => {
    await lambriOnWall();
    await click(q('wall-recess-add'));
    await click(button('10 cm'));
    expect(zone().protrusion).toBe(0.1);
    expect(zone().recesses![0]!.depth).toBe(0.08);
    await click(plus('wall-recess-depth'));
    expect(zone().recesses![0]!.depth).toBe(0.08);
    expect(q('wall-tool-notice')).toBeNull();
    // To the panel's left end: the move stops 5 cm inside it and keeps the width.
    const width = zone().recesses![0]!.to - zone().recesses![0]!.from;
    for (let i = 0; i < 40; i++) await click(minus('wall-recess-from'));
    expect(q('wall-tool-notice')).toBeNull();
    expect(zone().recesses![0]!.from).toBeCloseTo(zone().from + 0.05, 6);
    expect(zone().recesses![0]!.to - zone().recesses![0]!.from).toBeCloseTo(width, 6);
    for (let i = 0; i < 40; i++) await click(plus('wall-recess-height'));
    expect(zone().recesses![0]!.top).toBeCloseTo(2.55, 6);
    expect(q('wall-tool-notice')).toBeNull();
    // Stored data past the lining (an older client, a hand-edited scene): the next edit shows the engine BLOCK text, the recess stays.
    const z = zone();
    act(() => void commitLayer(zonesOf().map((x) => (x.id === z.id ? { ...z, recesses: [{ ...z.recesses![0]!, depth: 0.09 }] } : x))));
    await click(plus('wall-recess-shelves'));
    expect(q('wall-tool-notice')!.dataset.code).toBe('RECESS_TOO_DEEP');
    expect(q('wall-tool-notice')!.textContent).toContain('arkasında 1,8 cm pano kalmalı');
    expect(zone().recesses).toHaveLength(1);
    // The depth stepper brings it back inside the lining.
    await click(minus('wall-recess-depth'));
    expect(zone().recesses![0]!.depth).toBe(0.08);
    expect(q('wall-tool-notice')).toBeNull();
  });

  it('a fifth niche is refused with the tool notice', async () => {
    await lambriOnWall();
    for (let i = 0; i < 4; i++) await click(q('wall-recess-add'));
    expect(zone().recesses).toHaveLength(4);
    expect((q('wall-recess-add') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('CV3-11 niche light extras', () => {
  const open = () => zone().recesses![0]!;
  const sw = (id: string) => q(`wall-recess-${id}`) as HTMLButtonElement;
  /** One click, one undo step. */
  async function toggle(id: string) {
    const steps = s().past.length;
    await click(sw(id));
    expect(s().past.length).toBe(steps + 1);
  }
  async function niche() {
    await lambriOnWall();
    await click(q('wall-recess-add'));
  }

  it('each switch is one undo step; off drops the key', async () => {
    await niche();
    await click(plus('wall-recess-shelves'));
    for (const [id, key] of [['led-sides', 'ledSides'], ['led-shelves', 'ledShelves'], ['back-glow', 'backGlow']] as const) {
      await toggle(id);
      expect(open()[key]).toBe(true);
      expect(sw(id).getAttribute('aria-checked')).toBe('true');
      await act(async () => s().undo());
      expect(key in open()).toBe(false);
      await act(async () => s().redo());
      await toggle(id);
      expect(key in open()).toBe(false);
    }
    expect(q('wall-tool-notice')).toBeNull();
  });

  it('the shelf light is disabled at 0 shelves, and taking the last shelf away drops it in the same step', async () => {
    await niche();
    expect(sw('led-shelves').disabled).toBe(true);
    await click(plus('wall-recess-shelves'));
    expect(sw('led-shelves').disabled).toBe(false);
    await toggle('led-shelves');
    const steps = s().past.length;
    await click(minus('wall-recess-shelves'));
    expect(s().past.length).toBe(steps + 1);
    expect('shelves' in open()).toBe(false);
    expect('ledShelves' in open()).toBe(false);
    expect(sw('led-shelves').disabled).toBe(true);
  });

  it('the back light takes the back finish off; stored data with both shows the engine BLOCK text', async () => {
    await niche();
    const store = (extra: object) => {
      const z = zone();
      act(() => void commitLayer(zonesOf().map((x) => (x.id === z.id ? { ...z, recesses: [{ ...z.recesses![0]!, ...extra }] } : x))));
    };
    store({ backFinish: { key: 'paint.white' } });
    await toggle('back-glow');
    expect(open().backGlow).toBe(true);
    expect('backFinish' in open()).toBe(false);
    await act(async () => s().undo());
    expect(open().backFinish).toEqual({ key: 'paint.white' });
    store({ backGlow: true });
    await toggle('led-sides');
    expect(q('wall-tool-notice')!.dataset.code).toBe('RECESS_BACKGLOW_WITH_FINISH');
    expect(q('wall-tool-notice')!.textContent).toContain('ayrıca kaplama seçilemez');
  });

  it('the three switches are hidden without features.lightLines; the top strip switch stays', async () => {
    useEditorStore.setState({ lightLinesEnabled: false });
    await niche();
    expect(q('wall-recess-led')).not.toBeNull();
    for (const id of ['led-sides', 'led-shelves', 'back-glow']) expect(q(`wall-recess-${id}`)).toBeNull();
  });
});

describe('TV duvarı', () => {
  it('lays the TV unit, a SLAT centre band and two FLAT side panels with lit niches in ONE undo step; undo removes all of it', async () => {
    useWallTool.getState().start('lambri');
    await render(<WallToolSheet onClose={() => {}} />);
    await click(button('TV duvarı'));
    expect(useWallTool.getState().preset).toBe('tv');
    const steps = s().past.length;
    await click(button('Duvar 1'));
    const zones = treated().sort((a, b) => a.from - b.from);
    expect(zones.map((z) => z.panel!.style)).toEqual(['FLAT', 'SLAT', 'FLAT']);
    expect(new Set(zones.map((z) => z.groupId)).size).toBe(1);
    expect(runMembers()).toHaveLength(1);
    expect(s().past.length).toBe(steps + 1);
    // The centre band stands over the unit, the sides end at it; the sides carry a lit recess with 3 shelves on a 15 cm lining.
    const unit = runMembers()[0]!;
    const height = (unit.config as { height: number }).height;
    expect(zones[1]!.bottom).toBeGreaterThan(height);
    expect(zones[1]!.panel!.led).toBe('TOP');
    for (const side of [zones[0]!, zones[2]!]) expect(side).toMatchObject({ protrusion: 0.15, recesses: [{ shelves: 3, led: true }] });
    expect(zones[0]!.to).toBeLessThanOrEqual(zones[1]!.from);
    expect(zones[2]!.from).toBeGreaterThanOrEqual(zones[1]!.to);
    expect(s().validation?.issues.filter((i) => i.severity === 'BLOCK') ?? []).toEqual([]);
    // The tool opens on the centre band with the parts bar.
    expect(useWallTool.getState().zoneId).toBe(zones[1]!.id);
    expect(q('wall-tool-group')!.textContent).toContain('Orta bant');
    await click(button('Sol panel'));
    expect(useWallTool.getState().zoneId).toBe(zones[0]!.id);
    // A part stays on the group's wall, and a side panel cannot be stepped over the TV unit (it ends at the centre band).
    expect(button('Duvarı değiştir')).toBeUndefined();
    for (let i = 0; i < 3; i++) await click(plus('wall-tool-to'));
    expect(treated().find((z) => z.id === zones[0]!.id)!.to).toBeLessThanOrEqual(zones[1]!.from);
    await click(button('Sağ panel'));
    for (let i = 0; i < 3; i++) await click(minus('wall-tool-from'));
    expect(treated().find((z) => z.id === zones[2]!.id)!.from).toBeGreaterThanOrEqual(zones[1]!.to);
    await act(async () => s().undo());
    expect(treated()).toHaveLength(0);
    expect(runMembers()).toHaveLength(0);
    // Redo brings all of it back in one step.
    await act(async () => s().redo());
    expect(treated()).toHaveLength(3);
    expect(runMembers()).toHaveLength(1);
  });

  it('keeps the plan placement limit like the storage flow: over it, nothing is laid and the tool says why', async () => {
    useEditorStore.setState({ placementLimit: 0 });
    useWallTool.getState().start('lambri', null, 'tv');
    await render(<WallToolSheet onClose={() => {}} />);
    const steps = s().past.length;
    await click(button('Duvar 1'));
    expect(q('wall-tool-notice')!.dataset.code).toBe('tvLimit');
    expect(treated()).toHaveLength(0);
    expect(runMembers()).toHaveLength(0);
    expect(s().past.length).toBe(steps);
    useEditorStore.setState({ placementLimit: undefined });
  });

  it('"Hepsini sil" removes the panels in one commit; the TV unit stays a storage run; the hub lists one TV duvarı row', async () => {
    useWallTool.getState().start('panel', null, 'tv');
    await render(<WallToolSheet onClose={() => {}} />);
    await click(button('Duvar 2'));
    const groupId = treated()[0]!.groupId!;
    act(() => root.unmount());
    container.remove();
    await render(<CustomDesignHub onClose={() => {}} />);
    expect(container.querySelectorAll('[data-testid^="hub-wall"]')).toHaveLength(1);
    expect(q(`hub-wall-group-${groupId}`)!.textContent).toContain('TV duvarı');
    await click(q(`hub-wall-group-${groupId}`));
    expect(treated().find((z) => z.id === useWallTool.getState().zoneId)!.panel!.style).toBe('SLAT');
    act(() => root.unmount());
    container.remove();
    await render(<WallToolSheet onClose={() => {}} />);
    const steps = s().past.length;
    await click(q('wall-tool-remove-group'));
    expect(treated()).toHaveLength(0);
    expect(runMembers()).toHaveLength(1);
    expect(s().past.length).toBe(steps + 1);
  });

  it('a storage catalogue that is not ready refuses the preset with the tool notice (nothing committed)', async () => {
    useEditorStore.setState({ storageCatalog: { status: 'unavailable', lineId: null, seedKeys: {} } });
    useWallTool.getState().start('lambri', null, 'tv');
    await render(<WallToolSheet onClose={() => {}} />);
    const steps = s().past.length;
    await click(button('Duvar 1'));
    expect(q('wall-tool-notice')!.dataset.code).toBe('tvUnavailable');
    expect(s().past.length).toBe(steps);
  });
});

describe('"Gizli LED" switch', () => {
  it('CV3-11: counts light lines and the recess side, shelf and back lights, so the switch shows for them alone', async () => {
    const recess = { id: 'r', from: 0.4, to: 1, bottom: 0.8, top: 1.8, depth: 0.12, shelves: 3, ledSides: true, ledShelves: true, backGlow: true };
    const line = { id: 'l', kind: 'LIGHT_LINE', type: 'SLOT', host: { kind: 'CEILING', a: [0, 0], b: [1, 0] } };
    const zone = { id: 'z', kind: 'WALL_ZONE', wallId: 'w', from: 0, to: 2, top: 2.4, protrusion: 0.15, recesses: [recess] };
    expect(builtInLedCount({ items: [], designZones: [line] as never })).toBe(1);
    // 2 sides + 3 shelves + 1 back glow, plus the line.
    expect(builtInLedCount({ items: [], designZones: [zone, line] as never })).toBe(7);
    expect(builtInLedCount({ items: [], designZones: [{ ...zone, recesses: [{ ...recess, ledSides: false, ledShelves: false, backFinish: { key: 'paint.white' } }] }] as never })).toBe(0);
    useEditorStore.setState((st) => ({ scene: { ...st.scene!, designZones: [line] as never } }));
    await render(<BuiltInLedControls />);
    expect(q('built-in-led')!.textContent).toContain('1 şerit');
  });

  it('shows with a built-in strip; off writes builtInLedOn: false (wall and storage strips read it), on removes the key; one commit each', async () => {
    await render(<BuiltInLedControls />);
    expect(q('built-in-led')).toBeNull();
    // A TV duvarı: the centre band's top strip and two lit recesses; plus a storage module with interior LED.
    expect(builtInLedCount({ items: [{ id: 'i', config: { interior: { bays: [{ zones: [{ kind: 'SHELVES' }] }], led: true } } } as unknown as PlacedItem], designZones: [] })).toBe(1);
    // A module whose every section is switched off draws no strip, so it is not counted.
    expect(builtInLedCount({ items: [{ id: 'i', config: { interior: { bays: [{ zones: [{ kind: 'SHELVES', led: false }] }], led: true } } } as unknown as PlacedItem], designZones: [] })).toBe(0);
    useWallTool.getState().start('lambri', null, 'tv');
    act(() => root.unmount());
    container.remove();
    await render(<><WallToolSheet onClose={() => {}} /><BuiltInLedControls /></>);
    await click(button('Duvar 1'));
    expect(q('built-in-led')!.textContent).toContain('3 şerit');
    const sw = q('built-in-led')!.querySelector('[role="switch"]')!;
    expect(sw.getAttribute('aria-checked')).toBe('true');
    const steps = s().past.length;
    await click(sw);
    expect(s().scene!.lighting.builtInLedOn).toBe(false);
    expect(builtInLedOn(s().scene!.lighting)).toBe(false);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    await click(sw);
    expect('builtInLedOn' in s().scene!.lighting).toBe(false);
    expect(s().past.length).toBe(steps + 2);
  });
});
