// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { i18n as I18n } from 'i18next';
import { emptyScene, SceneDocumentSchema, type LightLine, type RoomDocument } from '@keyif/scene-schema';
import { testI18n } from '../../test-i18n';
import { useEditorStore } from '../editor.store';
import { zonesOf } from '../designZones/designZoneActions';
import { PERF_RUNS_ROOM } from '../three/cabinetTestKit';
import { LIP, STEPS } from '../three/lightLineTestKit';
import { LightLinesSection } from './LightLinesSection';
import { createSlot, lightLinesOf, lineIssues, setCove } from './lightLineActions';

/** CV3-11-5/6: the cove switch, the shadow gap, slot and washer flows of the lights sheet, on the real Turkish copy. */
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

  it('GENEL-28: the lip and the gap between two steps have a switch each; switching one never touches the other line or its id', async () => {
    await open({ ceilingFrame: STEPS });
    expect(q('light-lines-cove')!.textContent).toContain('Son dudak');
    expect(q('light-lines-cove')!.textContent).toContain('Basamak arası');
    expect([q('light-lines-no-lip'), q('light-lines-no-gap')]).toEqual([null, null]);
    const before = steps();
    await click(q('light-lines-cove-switch'));
    const lip = lines()[0]!;
    expect('gap' in lip).toBe(false);
    expect(q('light-lines-cove-gap-switch')!.getAttribute('aria-checked')).toBe('false');
    await click(q('light-lines-cove-gap-switch'));
    expect(steps()).toBe(before + 2);
    expect(lines()[0]).toEqual(lip);
    const between = lines()[1]!;
    expect(between).toEqual({ id: between.id, kind: 'LIGHT_LINE', type: 'COVE', gap: 1, host: { kind: 'FRAME' } });
    expect(between.id).not.toBe(lip.id);
    expect(q('light-lines-orphan')).toBeNull();
    expect(q('light-lines-notice')).toBeNull();
    // On again while on changes nothing: the id stays.
    act(() => void setCove(undefined, true, 1));
    expect(lines()).toEqual([lip, between]);
    await click(q('light-lines-cove-switch'));
    expect(lines()).toEqual([between]);
    expect(q('light-lines-cove-gap-switch')!.getAttribute('aria-checked')).toBe('true');
    act(() => s().undo());
    expect(lines()).toEqual([lip, between]);
    await click(q('light-lines-cove-gap-switch'));
    expect(lines()).toEqual([lip]);
  });

  it('GENEL-28: without a gap the text says which steps make one; a stored line whose gap is gone can be switched off', async () => {
    await open({ ceilingFrame: LIP });
    expect(q('light-lines-no-gap')!.textContent).toMatch(/iki alçak basamağın arasında/);
    expect((q('light-lines-cove-gap-switch') as HTMLButtonElement).disabled).toBe(true);
    expect((q('light-lines-cove-switch') as HTMLButtonElement).disabled).toBe(false);
    act(() => useEditorStore.setState({ scene: { ...s().scene!, designZones: [{ id: 'g', kind: 'LIGHT_LINE', type: 'COVE', gap: 1, host: { kind: 'FRAME' } }] } }));
    expect(q('light-lines-notice')!.dataset.code).toBe('LIGHT_COVE_NEEDS_LIP');
    expect(q('light-lines-notice')!.textContent).toMatch(/Basamak arası/);
    await click(q('light-lines-cove-gap-switch'));
    expect(lines()).toHaveLength(0);
  });

  it('GENEL-28: straight after a save, a stored line the room takes the place of is a warning, not a blocker', async () => {
    await open({ ceilingFrame: STEPS });
    act(() => void setCove(undefined, true, 1));
    act(() => void createSlot({ a: [1, 1.6], b: [3, 1.6], width: 0.035 }));
    expect(lines()).toHaveLength(2);
    // What a save does: the server's answer becomes the baseline, the scene on screen stays the one the editor wrote.
    const saved = SceneDocumentSchema.parse(JSON.parse(JSON.stringify(s().scene)));
    const room = { ...s().room!, ceilingFrame: LIP, ceilingAreas: [{ id: 'a', x: 2, z: 1, width: 1, depth: 1, elevation: 0.2 }] } as RoomDocument;
    act(() => useEditorStore.setState({ designZonesBaseline: saved.designZones, room }));
    expect(lineIssues(room, s().scene!, s().designZonesBaseline).map((i) => [i.code, i.severity])).toEqual([
      ['LIGHT_COVE_NEEDS_LIP', 'WARNING'],
      ['LIGHT_SLOT_CROSSES_PLANE', 'WARNING'],
    ]);
  });

  it('GENEL-28: steps that do not fit the room switch nothing on, and the text says so', async () => {
    await open({ ceilingFrame: STEPS, floorPolygon: [[0, 0], [1.2, 0], [1.2, 1.2], [0, 1.2]] });
    for (const id of ['light-lines-cove-switch', 'light-lines-cove-gap-switch']) expect((q(id) as HTMLButtonElement).disabled).toBe(true);
    for (const id of ['light-lines-no-lip', 'light-lines-no-gap']) expect(q(id)!.textContent).toMatch(/odaya sığmıyor/);
    act(() => useEditorStore.setState({ scene: { ...s().scene!, designZones: [{ id: 'g', kind: 'LIGHT_LINE', type: 'COVE', gap: 1, host: { kind: 'FRAME' } }] } }));
    expect(q('light-lines-notice')!.textContent).toMatch(/odaya sığmıyor/);
  });

  it('with no frame at all there is only the hint', async () => {
    await open();
    expect(q('light-lines-no-lip')).not.toBeNull();
    expect(q('light-lines-cove-switch')).toBeNull();
    expect(q('light-lines-cove-gap-switch')).toBeNull();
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

  it('24 lines disable every "Ekle"', async () => {
    await open();
    const zones = Array.from({ length: 24 }, (_, i): LightLine => ({ id: `g${i}`, kind: 'LIGHT_LINE', type: 'SHADOW_GAP', host: { kind: 'WALL', wallId: 'w2', from: i * 0.1, to: i * 0.1 + 0.05, edge: 'FLOOR' } }));
    act(() => useEditorStore.setState({ scene: { ...s().scene!, designZones: zones } }));
    for (const id of ['light-lines-gap-new', 'light-lines-washer-new', 'light-lines-slot-new']) expect((q(id) as HTMLButtonElement).disabled).toBe(true);
    expect(q('light-lines-cap')!.textContent).toContain('24');
  });
});

/** Taps the plan at a room point: the SVG is given 100 px per metre of its view box. */
const tap = async (x: number, z: number) => {
  const svg = container.querySelector('[data-testid="kitchen-plan-picker"]')!;
  const [vx, vz, w, h] = svg.getAttribute('viewBox')!.split(' ').map(Number) as [number, number, number, number];
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: w * 100, height: h * 100 }) as DOMRect;
  await act(async () => {
    svg.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: (x - vx) * 100, clientY: (z - vz) * 100 }));
  });
};
const slotHost = (line: LightLine) => line.host as Extract<LightLine['host'], { kind: 'CEILING' }>;
const draw = async (a: [number, number], b: [number, number]) => {
  await click(q('light-lines-slot-new'));
  await tap(...a);
  await tap(...b);
};

describe('Lineer slot ışık', () => {
  // Room corner [x0, z0]; the perf room is 4 x 3.2 m.
  const at = (x: number, z: number): [number, number] => {
    const [x0, z0] = [Math.min(...PERF_RUNS_ROOM.floorPolygon.map((p) => p[0])), Math.min(...PERF_RUNS_ROOM.floorPolygon.map((p) => p[1]))];
    return [x0 + x, z0 + z];
  };

  it('draws A to B to 1 cm (a near-straight end made straight), edits the width, re-draws and removes: one undo step each', async () => {
    await open();
    const before = steps();
    await draw(at(0.5, 1), at(2.504, 1.03));
    expect(lines()).toMatchObject([{ type: 'SLOT', width: 0.05, host: { kind: 'CEILING', a: at(0.5, 1), b: at(2.5, 1) } }]);
    expect(steps()).toBe(before + 1);
    expect(q('light-lines-slot-1')!.textContent).toContain('2,00 m · 5 cm');
    await click(radio('8 cm'));
    expect(lines()[0]!.width).toBe(0.08);
    expect(steps()).toBe(before + 2);
    await click(q('light-lines-slot-redraw'));
    await tap(...at(1, 0.5));
    await tap(...at(1, 2));
    expect(slotHost(lines()[0]!)).toMatchObject({ a: at(1, 0.5), b: at(1, 2) });
    expect(lines()[0]!.width).toBe(0.08);
    expect(steps()).toBe(before + 3);
    await click(q('light-lines-slot-remove'));
    expect(lines()).toHaveLength(0);
    expect(steps()).toBe(before + 4);
    act(() => s().undo());
    expect(lines()).toHaveLength(1);
  });

  it('says LIGHT_LINE_AT_WALL for a point nearer 10 cm and shows the distance', async () => {
    await open();
    await click(q('light-lines-slot-new'));
    expect(q('plan-line-clearance')).not.toBeNull();
    await tap(...at(0.05, 1));
    expect(q('light-lines-notice')!.dataset.code).toBe('LIGHT_LINE_AT_WALL');
    expect(q('light-lines-slot-readout')!.textContent).toContain('Duvara 5 cm');
    expect(q('plan-line-start')).toBeNull();
    await tap(...at(0.5, 1));
    expect(q('plan-line-start')).not.toBeNull();
    expect(q('light-lines-notice')).toBeNull();
    expect(lines()).toHaveLength(0);
  });

  it('across a ceiling step: LIGHT_SLOT_CROSSES_PLANE, and nothing is added', async () => {
    const [x, z] = at(2, 0);
    await open({ ceilingAreas: [{ id: 'a', x, z, width: 2, depth: 3.2, elevation: 0.2 }] as RoomDocument['ceilingAreas'] });
    await draw(at(1, 1), at(3, 1));
    expect(q('light-lines-notice')!.textContent).toContain('Slot ışık tek bir tavan düzleminde');
    expect(lines()).toHaveLength(0);
  });

  it('a stored invalid slot is re-drawn or kept as a draft with "Uygula", and can be removed', async () => {
    await open();
    act(() => useEditorStore.setState({ scene: { ...s().scene!, designZones: [{ id: 's', kind: 'LIGHT_LINE', type: 'SLOT', width: 0.05, host: { kind: 'CEILING', a: at(0.02, 1), b: at(2, 1) } }] } }));
    await click(q('light-lines-slot-1'));
    expect(q('light-lines-notice')!.dataset.code).toBe('LIGHT_LINE_AT_WALL');
    const before = steps();
    await click(radio('8 cm'));
    expect(q('light-lines-slot-apply')).not.toBeNull();
    expect(steps()).toBe(before);
    await click(q('light-lines-slot-redraw'));
    await tap(...at(0.5, 1));
    await tap(...at(2, 1));
    expect(lines()).toMatchObject([{ width: 0.08, host: { a: at(0.5, 1) } }]);
    expect(steps()).toBe(before + 1);
    expect(q('light-lines-slot-apply')).toBeNull();
    await click(q('light-lines-slot-remove'));
    expect(lines()).toHaveLength(0);
  });

  it('12 segments disable "Ekle"', async () => {
    await open();
    const zones = Array.from({ length: 12 }, (_, i): LightLine => ({ id: `s${i}`, kind: 'LIGHT_LINE', type: 'SLOT', host: { kind: 'CEILING', a: at(0.5, 0.2 + i * 0.2), b: at(1.5, 0.2 + i * 0.2) } }));
    act(() => useEditorStore.setState({ scene: { ...s().scene!, designZones: zones } }));
    expect((q('light-lines-slot-new') as HTMLButtonElement).disabled).toBe(true);
    expect(q('light-lines-cap')!.textContent).toContain('12');
    expect((q('light-lines-washer-new') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('Duvar yıkayıcı', () => {
  const pickWall = async (wall: number) => {
    await click(q('light-lines-washer-new'));
    await click(button(`Duvar ${wall}`));
  };

  it('keeps 10 cm from both ends, steps the span and the offset (20-60 cm), removes: one undo step each', async () => {
    await open();
    const before = steps();
    await pickWall(1);
    expect(lines()).toMatchObject([{ type: 'WASHER', host: { wallId: 'w0', from: 0.1, to: 3.9, edge: 'CEILING', offset: 0.3 } }]);
    expect(steps()).toBe(before + 1);
    // The same wall again opens it.
    await pickWall(1);
    expect(lines()).toHaveLength(1);
    await step('light-lines-washer-from', -1);
    expect(hostOf(lines()[0]!).from).toBe(0.1);
    await step('light-lines-washer-to', 1);
    expect(hostOf(lines()[0]!).to).toBe(3.9);
    expect(steps()).toBe(before + 1);
    await step('light-lines-washer-offset', 1);
    expect(hostOf(lines()[0]!).offset).toBe(0.35);
    for (let i = 0; i < 8; i++) await step('light-lines-washer-offset', 1);
    expect(hostOf(lines()[0]!).offset).toBe(0.6);
    expect(steps()).toBe(before + 7);
    await click(q('light-lines-washer-remove'));
    expect(lines()).toHaveLength(0);
    expect(steps()).toBe(before + 8);
    act(() => s().undo());
    expect(lines()).toHaveLength(1);
  });

  it('under a cove frame the default 30 cm and the span ends fall on it: the pick insets and moves out, one undo step', async () => {
    await open({ ceilingFrame: LIP });
    const before = steps();
    await pickWall(1);
    expect(q('light-lines-notice')).toBeNull();
    expect(hostOf(lines()[0]!)).toMatchObject({ wallId: 'w0', from: 0.3, to: 3.7, offset: 0.35 });
    expect(steps()).toBe(before + 1);
    expect(q('light-lines-washer-moved')!.textContent).toContain('duvardan 35 cm');
    await step('light-lines-washer-offset', 1);
    expect(q('light-lines-washer-moved')).toBeNull();
  });

  // In the washer's way at the default 30 cm: a shallow dropped area along wall 0, or a column on it. With and without a frame.
  const [x0, z0] = [Math.min(...PERF_RUNS_ROOM.floorPolygon.map((p) => p[0])), Math.min(...PERF_RUNS_ROOM.floorPolygon.map((p) => p[1]))];
  const area = { ceilingAreas: [{ id: 'a', x: x0 + 1, z: z0, width: 2, depth: 0.32, elevation: 0.1 }] as RoomDocument['ceilingAreas'] };
  const column = { structures: [{ id: 'col', kind: 'COLUMN', shape: 'RECT', x: x0 + 2, z: z0 + 0.3, width: 0.3, depth: 0.3, rotationY: 0 }] as RoomDocument['structures'] };
  it.each([
    ['a shallow dropped area', area],
    ['a column', column],
    ['a shallow dropped area under a cove frame', { ...area, ceilingFrame: LIP }],
    ['a column under a cove frame', { ...column, ceilingFrame: LIP }],
  ])('%s never moves the washer: refused where it was picked, nothing added', async (_name, room) => {
    await open(room);
    const before = steps();
    await pickWall(1);
    expect(lines()).toHaveLength(0);
    expect(steps()).toBe(before);
    expect(q('light-lines-notice')!.dataset.code).toBe('LIGHT_SLOT_CROSSES_PLANE');
    expect(q('light-lines-washer-moved')).toBeNull();
    expect(q('light-lines-washer-open')!.textContent).toContain('30 cm');
  });

  it('a stored invalid washer is edited in a draft and applied; a refused new one waits for "Hat ekle"', async () => {
    const [x, z] = [Math.max(...PERF_RUNS_ROOM.floorPolygon.map((p) => p[0])) - 0.5, Math.min(...PERF_RUNS_ROOM.floorPolygon.map((p) => p[1]))];
    await open({ ceilingAreas: [{ id: 'a', x, z, width: 0.5, depth: 1, elevation: 0.2 }] as RoomDocument['ceilingAreas'] });
    await pickWall(1);
    expect(lines()).toHaveLength(0);
    expect(q('light-lines-notice')!.textContent).toContain('Duvar yıkayıcı tek bir tavan yüksekliğinde');
    for (let i = 0; i < 12; i++) await step('light-lines-washer-to', -1);
    await click(q('light-lines-washer-add'));
    expect(lines()).toHaveLength(1);
    act(() => useEditorStore.setState({ scene: { ...s().scene!, designZones: [{ id: 'w', kind: 'LIGHT_LINE', type: 'WASHER', host: { kind: 'WALL', wallId: 'w0', from: 0, to: 4, edge: 'CEILING' } }] } }));
    await click(q('light-lines-washer-1'));
    const before = steps();
    await step('light-lines-washer-from', 1);
    for (let i = 0; i < 12; i++) await step('light-lines-washer-to', -1);
    expect(steps()).toBe(before);
    await click(q('light-lines-washer-apply'));
    expect(hostOf(lines()[0]!).from).toBe(0.1);
    expect(hostOf(lines()[0]!).to).toBeLessThan(3.5);
    expect(steps()).toBe(before + 1);
  });
});

describe('flags (§10)', () => {
  it('hidden without features.lightLines', async () => {
    await open({ ceilingFrame: LIP }, { lightLinesEnabled: false });
    expect(q('light-lines')).toBeNull();
  });
  it('all need design zones; the shadow gap and the washer also wall treatments and design walls', async () => {
    await open({ ceilingFrame: LIP }, { wallTreatmentsEnabled: false });
    expect(q('light-lines-cove')).not.toBeNull();
    expect(q('light-lines-gap')).toBeNull();
    expect(q('light-lines-washer')).toBeNull();
    expect(q('light-lines-slot')).not.toBeNull();
    act(() => useEditorStore.setState({ wallTreatmentsEnabled: true, designWallsEnabled: false }));
    expect(q('light-lines-gap')).toBeNull();
    act(() => useEditorStore.setState({ designWallsEnabled: true, designZonesEnabled: false }));
    expect(q('light-lines')).toBeNull();
  });
});
