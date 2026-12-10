// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { i18n as I18n } from 'i18next';
import { emptyScene, type LightLine, type RoomDocument } from '@keyif/scene-schema';
import { testI18n } from '../../test-i18n';
import { useEditorStore } from '../editor.store';
import { zonesOf } from '../designZones/designZoneActions';
import { PERF_RUNS_ROOM } from '../three/cabinetTestKit';
import { LIP } from '../three/lightLineTestKit';
import { LightLinesSection } from './LightLinesSection';
import { lightLinesOf } from './lightLineActions';

/** CV3-11-5: the cove switch and the shadow gap flow of the lights sheet, on the real Turkish copy. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const s = () => useEditorStore.getState();
let root: Root;
let container: HTMLDivElement;
let i18n: I18n;

/** The 4 x 3.2 m perf room (walls w0..w3, 2.6 m ceiling). */
async function open(room: Partial<RoomDocument> = {}, flags: Partial<Parameters<ReturnType<typeof s>['load']>[0]> = {}) {
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null });
  s().load({
    designId: 'd', roomId: 'perf-room', name: 'D', version: 1, room: { ...PERF_RUNS_ROOM, ...room }, scene: emptyScene('perf-room'), products: [],
    designZonesEnabled: true, wallTreatmentsEnabled: true, designWallsEnabled: true, lightLinesEnabled: true, ...flags,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<I18nextProvider i18n={i18n}><LightLinesSection /></I18nextProvider>));
}
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: Element | null | undefined) => act(() => (el as HTMLElement).click());
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(text));
const radio = (text: string) => [...container.querySelectorAll('[role="radio"]')].find((b) => b.textContent === text);
const step = (id: string, dir: -1 | 1) => click(q(id)!.querySelectorAll('button')[dir < 0 ? 0 : 1]);
const lines = () => lightLinesOf(zonesOf());
const hostOf = (line: LightLine) => line.host as Extract<LightLine['host'], { kind: 'WALL' }>;
const steps = () => s().past.length;
const pick = async (wall: number) => {
  await click(q('light-lines-gap-new'));
  await click(button(`Duvar ${wall}`));
};

beforeEach(async () => {
  i18n = await testI18n('tr');
});
afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
  root = undefined as never;
});

describe('Kartonpiyer LED', () => {
  it('switches the room frame cove on and off, one undo step each', async () => {
    await open({ ceilingFrame: LIP });
    expect(q('light-lines-no-lip')).toBeNull();
    const before = steps();
    await click(q('light-lines-cove-switch'));
    expect(lines()).toMatchObject([{ type: 'COVE', host: { kind: 'FRAME' } }]);
    expect(q('light-lines-cove-switch')!.getAttribute('aria-checked')).toBe('true');
    expect(steps()).toBe(before + 1);
    await click(q('light-lines-cove-switch'));
    expect(lines()).toHaveLength(0);
    expect(steps()).toBe(before + 2);
    act(() => s().undo());
    expect(lines()).toHaveLength(1);
  });

  it('without a lip the switch is disabled with the hint; a cove whose lip is gone keeps its switch and says why', async () => {
    await open({ ceilingFrame: { width: 0.3, elevation: 0.12 } });
    expect(q('light-lines-no-lip')!.textContent).toBe('Önce tavan çerçevesine dudak ekleyin');
    expect((q('light-lines-cove-switch') as HTMLButtonElement).disabled).toBe(true);
    act(() => useEditorStore.setState({ scene: { ...s().scene!, designZones: [{ id: 'c', kind: 'LIGHT_LINE', type: 'COVE', host: { kind: 'FRAME' } }] } }));
    expect(q('light-lines-notice')!.dataset.code).toBe('LIGHT_COVE_NEEDS_LIP');
    await click(q('light-lines-cove-switch'));
    expect(lines()).toHaveLength(0);
  });

  it('with no frame at all there is only the hint', async () => {
    await open();
    expect(q('light-lines-no-lip')).not.toBeNull();
    expect(q('light-lines-cove-switch')).toBeNull();
  });
});

describe('Gölge boşluğu', () => {
  it('creates over the whole wall so neighbours meet, edits the span and edge, removes: one undo step each', async () => {
    await open();
    const before = steps();
    await pick(1);
    expect(lines()).toMatchObject([{ type: 'SHADOW_GAP', host: { wallId: 'w0', from: 0, to: 4, edge: 'CEILING' } }]);
    expect(steps()).toBe(before + 1);
    await pick(2);
    expect(hostOf(lines()[1]!)).toMatchObject({ wallId: 'w1', from: 0, to: 3.2 });
    // The same wall and edge again only opens the stored line.
    await pick(1);
    expect(lines()).toHaveLength(2);
    expect(q('light-lines-gap-1')!.getAttribute('aria-pressed')).toBe('true');
    const created = steps();
    await step('light-lines-from', 1);
    expect(hostOf(lines()[0]!)).toMatchObject({ from: 0.05, to: 4 });
    expect(steps()).toBe(created + 1);
    await step('light-lines-to', -1);
    expect(hostOf(lines()[0]!)).toMatchObject({ from: 0.05, to: 3.95 });
    await click(radio('Zemin'));
    expect(hostOf(lines()[0]!)).toMatchObject({ from: 0.05, to: 3.95, edge: 'FLOOR' });
    expect(steps()).toBe(created + 3);
    await click(q('light-lines-remove'));
    expect(lines()).toHaveLength(1);
    expect(steps()).toBe(created + 4);
    act(() => s().undo());
    expect(lines()).toHaveLength(2);
  });

  it('a floor gap defaults to the longest stretch beside a door and refuses to run under it', async () => {
    await open({ openings: [{ id: 'door', type: 'DOOR', wallIndex: 0, offset: 1, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' }] as RoomDocument['openings'] });
    await click(q('light-lines-gap-new'));
    await click(radio('Zemin'));
    await click(button('Duvar 1'));
    expect(hostOf(lines()[0]!)).toMatchObject({ from: 1.9, to: 4, edge: 'FLOOR' });
    const before = steps();
    await step('light-lines-from', -1);
    expect(q('light-lines-notice')!.dataset.code).toBe('LIGHT_LINE_OVER_OPENING');
    expect(hostOf(lines()[0]!).from).toBe(1.9);
    expect(steps()).toBe(before);
  });

  it('across a ceiling step: the gap wording, and the span is narrowed in the draft before "Hat ekle"', async () => {
    await open({ ceilingAreas: [{ id: 'a', x: 3.5, z: 0, width: 0.5, depth: 1, elevation: 0.2 }] as RoomDocument['ceilingAreas'] });
    const before = steps();
    await pick(1);
    expect(lines()).toHaveLength(0);
    expect(q('light-lines-notice')!.textContent).toContain('Gölge boşluğu tek bir tavan yüksekliğinde');
    for (let i = 0; i < 20; i++) await step('light-lines-to', -1);
    expect(steps()).toBe(before);
    await click(q('light-lines-add'));
    expect(hostOf(lines()[0]!)).toMatchObject({ from: 0, to: 3 });
    expect(steps()).toBe(before + 1);
  });

  it('a stored invalid gap is edited back to valid in a draft, then applied in one undo step', async () => {
    await open({ ceilingAreas: [{ id: 'a', x: 3.5, z: 0, width: 0.5, depth: 1, elevation: 0.2 }] as RoomDocument['ceilingAreas'] });
    act(() => useEditorStore.setState({ scene: { ...s().scene!, designZones: [{ id: 'g', kind: 'LIGHT_LINE', type: 'SHADOW_GAP', host: { kind: 'WALL', wallId: 'w0', from: 0, to: 4, edge: 'CEILING' } }] } }));
    await click(q('light-lines-gap-1'));
    const before = steps();
    for (let i = 0; i < 10; i++) await step('light-lines-to', -1);
    expect(hostOf(lines()[0]!).to).toBe(4);
    expect(steps()).toBe(before);
    await click(q('light-lines-apply'));
    expect(hostOf(lines()[0]!)).toMatchObject({ from: 0, to: 3.5 });
    expect(steps()).toBe(before + 1);
    expect(q('light-lines-apply')).toBeNull();
    expect(q('light-lines-notice')).toBeNull();
  });

  it('under a ceiling frame a ceiling gap points to the cove, with no draft', async () => {
    await open({ ceilingFrame: LIP });
    await pick(1);
    expect(q('light-lines-notice')!.dataset.code).toBe('LIGHT_LINE_UNDER_FRAME');
    expect(q('light-lines-gap-open')).toBeNull();
    expect(lines()).toHaveLength(0);
  });

  it('names a deleted wall as missing, not "Duvar 0"', async () => {
    await open();
    act(() => useEditorStore.setState({ scene: { ...s().scene!, designZones: [{ id: 'g', kind: 'LIGHT_LINE', type: 'SHADOW_GAP', host: { kind: 'WALL', wallId: 'w9', from: 0, to: 1, edge: 'FLOOR' } }] } }));
    await click(q('light-lines-gap-1'));
    expect(q('light-lines-gap-open')!.textContent).toContain('Duvar yok');
    expect(q('light-lines-gap-open')!.textContent).not.toContain('Duvar 0');
  });

  it('shows the engine cap text and adds nothing past it', async () => {
    await open();
    const zones = Array.from({ length: 24 }, (_, i): LightLine => ({ id: `g${i}`, kind: 'LIGHT_LINE', type: 'SHADOW_GAP', host: { kind: 'WALL', wallId: 'w2', from: i * 0.1, to: i * 0.1 + 0.05, edge: 'FLOOR' } }));
    act(() => useEditorStore.setState({ scene: { ...s().scene!, designZones: zones } }));
    await pick(1);
    expect(q('light-lines-notice')!.dataset.code).toBe('DESIGN_ZONES_OVER_CAP');
    expect(lines()).toHaveLength(24);
  });
});

describe('flags (§10)', () => {
  it('hidden without features.lightLines', async () => {
    await open({ ceilingFrame: LIP }, { lightLinesEnabled: false });
    expect(q('light-lines')).toBeNull();
  });
  it('both need design zones; the shadow gap also wall treatments and design walls', async () => {
    await open({ ceilingFrame: LIP }, { wallTreatmentsEnabled: false });
    expect(q('light-lines-cove')).not.toBeNull();
    expect(q('light-lines-gap')).toBeNull();
    act(() => useEditorStore.setState({ wallTreatmentsEnabled: true, designWallsEnabled: false }));
    expect(q('light-lines-gap')).toBeNull();
    act(() => useEditorStore.setState({ designWallsEnabled: true, designZonesEnabled: false }));
    expect(q('light-lines')).toBeNull();
  });
});
