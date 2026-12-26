// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ELECTRICAL_LIMITS, type RoomDocument, type SceneDocument, type Vec2 } from '@keyif/scene-schema';
import { gestureRuns, unfinishedWork } from '../conflict/openWork';
import { editorKeydown } from '../editorShortcuts';
import { useEditorStore } from '../editor.store';
import { arrowAlong } from './ElectricalPlanLayer';
import { useElectricalEdit } from './electrical.store';
import { load, mount, pointOf, points, roomOf, sceneWith, store, type Editor } from './electricalTestKit';

const units = vi.hoisted(() => ({ unit: 'mm' as 'mm' | 'cm', canChoose: true, setUnit: () => undefined }));
vi.mock('../../lib/lengthUnit', async (original) => ({ ...(await original<object>()), useLengthUnit: () => units }));

let ui: Editor;
const keys = (event: KeyboardEvent) => editorKeydown(event, () => undefined);
beforeEach(() => { units.unit = 'mm'; units.canChoose = true; window.addEventListener('keydown', keys); });
afterEach(() => { ui.unmount(); window.removeEventListener('keydown', keys); vi.unstubAllGlobals(); });

const inner = (over: object = {}) => ({ id: 's', kind: 'WALL', shape: 'RECT', x: 2.5, z: 2, width: 2, depth: 0.1, rotationY: 0, ...over });
const door = { id: 'd', wallIndex: 0, type: 'DOOR', width: 1, height: 2.1, offset: 2, sillHeight: 0, swing: 'INWARD_LEFT' };
async function start(room: RoomDocument = roomOf(), scene: SceneDocument = sceneWith([pointOf()]), language: 'tr' | 'en' = 'tr') {
  load(room, scene);
  ui = await mount(language);
  ui.open();
}
const area = () => ui.q('electrical-place-area')!;
const ghost = () => ui.q('electrical-ghost');
const drag = (id: string, ...way: Vec2[]) => {
  const el = ui.spot(id), from = ui.middle(id);
  ui.down(el, from);
  for (const at of way) ui.move(el, at);
  return () => ui.up(el, way.at(-1)!);
};

describe('PRO-V2-12 the panel', () => {
  it('opens from "Özelleştir", goes to the plan and back again', async () => {
    load(roomOf(), sceneWith([pointOf()]));
    ui = await mount();
    ui.press('Özelleştir');
    ui.press('Elektrik');
    expect(store()).toMatchObject({ sheet: 'electrical', cameraMode: 'FLOOR_PLAN' });
    expect(ui.q('electrical-layer')).not.toBeNull();
    ui.press('Kapat');
    expect(store()).toMatchObject({ sheet: null, cameraMode: 'ORBIT' });
    expect(ui.q('electrical-said')).toBeNull();
  });
  it('stays in the plan for somebody who was there, and in 3D for somebody who has turned to it', async () => {
    load(roomOf(), sceneWith([]));
    useEditorStore.setState({ cameraMode: 'FLOOR_PLAN' });
    ui = await mount();
    ui.open();
    act(() => store().openSheet(null));
    expect(store().cameraMode).toBe('FLOOR_PLAN');
    ui.open();
    act(() => store().setCameraMode('TOP'));
    expect(ui.container.textContent).toContain('Noktalar planda gösterilir');
    ui.press('Plana geç');
    expect(store().cameraMode).toBe('FLOOR_PLAN');
  });
  it('is not there with the flag off, in a read-only view and in the presentation, and neither are the points', async () => {
    load(roomOf(), sceneWith([pointOf()]), false);
    ui = await mount();
    const nothing = (entry: boolean) => {
      ui.press('Özelleştir');
      expect(Boolean(ui.button('Elektrik'))).toBe(entry);
      ui.press('Özelleştir');
      act(() => useEditorStore.setState({ sheet: 'electrical', cameraMode: 'FLOOR_PLAN' }));
      for (const id of ['electrical-layer', 'electrical-toolbar', 'electrical-said', 'electrical-point']) expect(ui.q(id), id).toBeNull();
      expect(ui.container.textContent).not.toContain('Priz');
    };
    nothing(false);
    act(() => useEditorStore.setState({ electricalPlanEnabled: true, readOnly: true, sheet: null }));
    nothing(false);
    act(() => useEditorStore.setState({ readOnly: false, presenting: true, sheet: null }));
    nothing(true);
  });
  it('draws points only while it is open', async () => {
    load(roomOf(), sceneWith([pointOf()]));
    useEditorStore.setState({ cameraMode: 'FLOOR_PLAN' });
    ui = await mount();
    expect(ui.q('electrical-point')).toBeNull();
    ui.open();
    expect(ui.q('electrical-point')).not.toBeNull();
  });
  it('says what is empty and, once there is a point, that wet rooms are not checked', async () => {
    await start(roomOf(), sceneWith([]));
    expect(ui.container.textContent).toContain('henüz yerleştirilmiş nokta yok');
    expect(ui.container.textContent).not.toContain('Islak hacim koruma');
    ui.press('Priz', 0);
    ui.press('Duvara ekle: Priz', 0);
    expect(ui.container.textContent).toContain('Islak hacim koruma bölgeleri denetlenmez.');
  });
  it('counts what it does not know and lists what has no place', async () => {
    await start(roomOf(), sceneWith([pointOf({ id: 'u', kind: 'FLOOR_BOX' }), pointOf({ id: 'far', along: 7 }), pointOf({ id: 'gone', kind: 'TV', on: { wallId: 'old' } })]));
    expect(ui.container.textContent).toContain('1 nokta bu sürümün tanımadığı bir türde');
    expect(ui.container.textContent).toContain('2 noktanın yeri yok');
    expect(ui.q('electrical-point')).toBeNull();
    ui.choose('Duvar seç', 'w:w1');
    expect(points().find((p) => p.id === 'far')).toMatchObject({ on: { wallId: 'w1' }, along: 2 });
    expect(ui.q('electrical-card')).not.toBeNull();
    ui.press('Sil: TV prizi');
    expect(points().map((p) => p.id)).toEqual(['u', 'far']);
    expect(ui.container.textContent).toContain('TV prizi silindi.');
    ui.press('Geri al');
    expect(points()).toHaveLength(3);
  });
  it('takes no more than the limit', async () => {
    await start(roomOf(), sceneWith(Array.from({ length: ELECTRICAL_LIMITS.points }, (_, i) => pointOf({ id: `p${i}`, along: i / 10 }))));
    expect(ui.button('Anahtar').disabled).toBe(true);
    expect(ui.container.textContent).toContain('en fazla 48 nokta');
  });
  it('has names for everything', async () => {
    vi.stubGlobal('ResizeObserver', undefined);
    await start(roomOf({ openings: [door] }), sceneWith([pointOf(), pointOf({ id: 'far', along: 7 })]));
    act(() => useElectricalEdit.setState({ selectedId: 'p' }));
    const result = await axe(ui.container, { rules: { 'color-contrast': { enabled: false } } });
    expect(result.violations.filter((v) => v.nodes.some((n) => /electrical/.test(n.html))).map((v) => v.id)).toEqual([]);
  });
});

describe('PRO-V2-12 placing', () => {
  it('follows the pointer on the nearest wall, one press places the point and ends the choice', async () => {
    await start(roomOf(), sceneWith([]));
    ui.press('İkili priz');
    expect(unfinishedWork()).toBe(true);
    ui.move(area(), [1.5, 0.4], { buttons: 0 });
    expect(ghost()).not.toBeNull();
    expect(store().past).toHaveLength(0);
    ui.move(area(), [4.6, 1.5], { buttons: 0 });
    ui.down(area(), [4.6, 1.5]);
    ui.up(area(), [4.6, 1.5]);
    expect(points()).toMatchObject([{ kind: 'SOCKET_DOUBLE', on: { wallId: 'w1' }, height: 0.4 }]);
    // A pixel of this plan is some millimetres.
    expect(points()[0]!.along).toBeCloseTo(1.5, 1);
    expect(store().past).toHaveLength(1);
    expect(unfinishedWork()).toBe(false);
    expect(ghost()).toBeNull();
    expect(ui.q('electrical-card')).not.toBeNull();
    expect(ui.said()).toMatch(/^İkili priz, Duvar 2, soldan 1[45]\d\d mm, yükseklik 400 mm$/);
  });
  it('says why a place is refused and goes on', async () => {
    await start(roomOf({ openings: [door] }), sceneWith([]));
    ui.press('Priz');
    ui.move(area(), [2.5, 0.2], { buttons: 0 });
    expect(ghost()!.dataset.refused).toBe('IN_OPENING');
    expect(ui.refused()).toBe('Burada kapı, pencere ya da boşluk var.');
    ui.down(area(), [2.5, 0.2]);
    ui.up(area(), [2.5, 0.2]);
    expect(points()).toEqual([]);
    expect(ui.said()).toBe('Burada kapı, pencere ya da boşluk var.');
    ui.down(area(), [3.5, 0.2]);
    ui.up(area(), [3.5, 0.2]);
    expect(points()).toHaveLength(1);
    expect(ui.refused()).toBeNull();
  });
  it('Escape ends the choice, the next one closes the panel', async () => {
    await start();
    ui.press('Priz');
    const event = ui.key(document.body, 'Escape');
    expect(event.defaultPrevented).toBe(true);
    expect(area()).toBeNull();
    expect(store().sheet).toBe('electrical');
    ui.key(document.body, 'Escape');
    expect(store().sheet).toBeNull();
  });
  it('a finger puts the panel aside and gets it back with the card; a second finger places nothing', async () => {
    await start(roomOf(), sceneWith([]));
    ui.press('Priz');
    expect(store().sheetSnap).toBe('small');
    expect(ui.q('electrical-toolbar')!.textContent).toContain('Priz: planda bir duvara dokun');
    ui.down(area(), [1, 0.2], { pointerType: 'touch' });
    ui.down(area(), [3, 2], { pointerType: 'touch', id: 2, isPrimary: false });
    ui.up(area(), [1, 0.2], { pointerType: 'touch' });
    ui.up(area(), [3, 2], { pointerType: 'touch', id: 2, isPrimary: false });
    expect(points()).toEqual([]);
    ui.down(area(), [1, 0.2], { pointerType: 'touch' });
    ui.up(area(), [1, 0.2], { pointerType: 'touch' });
    expect(points()).toHaveLength(1);
    expect(store().sheetSnap).toBe('half');
  });
  it('leaving the plan or closing the panel ends it', async () => {
    await start();
    ui.press('Priz');
    act(() => store().setCameraMode('TOP'));
    expect(unfinishedWork()).toBe(false);
    ui.press('Priz');
    expect(store().cameraMode).toBe('FLOOR_PLAN');
    act(() => store().openSheet(null));
    expect(unfinishedWork()).toBe(false);
  });
});

describe('PRO-V2-12 dragging', () => {
  it('goes along the wall and round the corner, as one step', async () => {
    await start();
    const release = drag('p', [2, 0.2], [4.9, 0.9], [4.9, 1.4]);
    expect(gestureRuns()).toBe(true);
    expect(store().past).toHaveLength(0);
    release();
    expect(gestureRuns()).toBe(false);
    expect(points()[0]!.on).toEqual({ wallId: 'w1' });
    expect(store().past).toHaveLength(1);
    act(() => store().undo());
    expect(points()).toEqual([pointOf()]);
  });
  it('a refused place leaves the point where it was, with the reason', async () => {
    await start(roomOf({ openings: [door] }));
    drag('p', [2.5, 0.1])();
    expect(points()).toEqual([pointOf()]);
    expect(ui.refused()).toBe('Burada kapı, pencere ya da boşluk var.');
  });
  it('Escape and a second finger end it without a change', async () => {
    await start();
    let release = drag('p', [2, 0.1]);
    ui.key(document.body, 'Escape');
    release();
    expect(points()).toEqual([pointOf()]);
    ui.down(ui.spot('p'), ui.middle('p'), { pointerType: 'touch' });
    ui.move(ui.spot('p'), [3, 0.1], { pointerType: 'touch' });
    release = () => ui.up(ui.spot('p'), [3, 0.1], { pointerType: 'touch' });
    ui.down(ui.spot('p'), [3, 2], { pointerType: 'touch', id: 2, isPrimary: false });
    release();
    expect(points()).toEqual([pointOf()]);
    expect(gestureRuns()).toBe(false);
  });
  it('a tap where two are close asks which one, and the chosen one is the one that moves', async () => {
    await start(roomOf(), sceneWith([pointOf(), pointOf({ id: 'q', kind: 'SWITCH', height: 1.1 })]));
    expect(ui.middle('p')).not.toEqual(ui.middle('q'));
    ui.down(ui.spot('q'), ui.middle('q'));
    ui.up(ui.spot('q'), ui.middle('q'));
    const list = [...ui.q('electrical-choices')!.querySelectorAll('button')];
    expect(list.map((b) => b.textContent)).toEqual(['Priz, Duvar 1, soldan 1200 mm, yükseklik 400 mm', 'Anahtar, Duvar 1, soldan 1200 mm, yükseklik 1100 mm']);
    ui.fire(list[0]!, new MouseEvent('click', { bubbles: true }));
    expect(useElectricalEdit.getState()).toMatchObject({ selectedId: 'p', choices: [] });
    // The press is on the other one, but the chosen one is under it too.
    const [x, z] = ui.middle('q');
    ui.down(ui.spot('q'), [x, z]);
    ui.move(ui.spot('q'), [x + 1, z]);
    ui.up(ui.spot('q'), [x + 1, z]);
    expect(points()[0]!.along).toBeCloseTo(2.2, 1);
    expect(points()[1]!.along).toBe(1.2);
  });
});

describe('PRO-V2-12 with the keyboard only', () => {
  it('an arrow goes where it points to on the screen', () => {
    expect(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'a'].map((k) => arrowAlong([1, 0], k))).toEqual([-1, 1, 0, 0, 0]);
    expect(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].map((k) => arrowAlong([0, -1], k))).toEqual([0, 0, 1, -1]);
    expect(['ArrowLeft', 'ArrowUp'].map((k) => arrowAlong([-0.8, 0.6], k))).toEqual([1, 0]);
  });
  it.each([
    ['w0', { wallId: 'w0' }, 'ArrowRight', 1], ['w2', { wallId: 'w2' }, 'ArrowRight', -1], ['w1', { wallId: 'w1' }, 'ArrowDown', 1], ['w3', { wallId: 'w3' }, 'ArrowDown', -1],
    ['side A', { structureId: 's', side: 'A' as const }, 'ArrowRight', 1], ['side B', { structureId: 's', side: 'B' as const }, 'ArrowRight', 1],
  ])('moves a point on %s by 10 mm, with Shift by 100 mm, each press one step', async (_name, on, key, sign) => {
    await start(roomOf({ structures: [inner()] }), sceneWith([pointOf({ on, along: 1.0034 })]));
    const [x, z] = ui.middle('p');
    expect(ui.key(ui.spot('p'), key).defaultPrevented).toBe(true);
    expect(points()[0]!.along).toBeCloseTo(1.0034 + sign * 0.01, 9);
    const [x2, z2] = ui.middle('p');
    expect(key === 'ArrowRight' ? x2 > x : z2 > z).toBe(true);
    ui.key(ui.spot('p'), key, { shiftKey: true });
    expect(points()[0]!.along).toBeCloseTo(1.0034 + sign * 0.11, 9);
    ui.key(ui.spot('p'), key, { repeat: true });
    ui.key(ui.spot('p'), key === 'ArrowRight' ? 'ArrowUp' : 'ArrowLeft');
    expect(store().past).toHaveLength(2);
  });
  it('adds in the free middle of a wall, reads out what happened, deletes and takes that back', async () => {
    await start(roomOf({ openings: [door] }), sceneWith([]));
    ui.press('Anahtar', 0);
    expect(store().sheetSnap).not.toBe('small');
    ui.press('Duvara ekle: Anahtar', 0);
    expect(points()[0]!.along).toBeCloseTo(1, 1);
    const id = points()[0]!.id;
    ui.choose('Duvar', 'w:w3');
    expect(ui.said()).toBe('Anahtar, Duvar 4, soldan 2000 mm, yükseklik 1100 mm');
    act(() => ui.spot(id).focus());
    ui.key(ui.spot(id), 'Delete');
    expect(points()).toEqual([]);
    expect(ui.said()).toBe('Anahtar silindi.');
    expect(document.activeElement?.textContent).toBe('Geri al');
    ui.press('Geri al', 0);
    expect(points()[0]!.id).toBe(id);
    ui.key(ui.spot(id), 'Enter');
    expect(ui.q('electrical-card')).not.toBeNull();
  });
  it('a warning is read out and shown', async () => {
    await start(roomOf({ openings: [door] }), sceneWith([pointOf({ kind: 'SWITCH', height: 1.1, along: 0.99 })]));
    ui.key(ui.spot('p'), 'ArrowRight', { shiftKey: true });
    expect(ui.said()).toBe('Anahtar, Duvar 1, soldan 1090 mm, yükseklik 1100 mm. Açılan kapının arkasında kalabilir.');
    expect(ui.q('electrical-warned')).not.toBeNull();
    expect(ui.q('electrical-card')!.textContent).toContain('Açılan kapının arkasında kalabilir.');
  });
});

describe('PRO-V2-12 the card', () => {
  const chosen = async (...args: Parameters<typeof start>) => { await start(...args); act(() => useElectricalEdit.setState({ selectedId: 'p' })); };
  it('has the distances from both ends, also as seen on side B', async () => {
    for (const side of ['A', 'B'] as const) {
      await chosen(roomOf({ structures: [inner()] }), sceneWith([pointOf({ on: { structureId: 's', side }, along: 0.5 })]));
      const left = Number(ui.field('Soldan (mm)').value), right = Number(ui.field('Sağdan (mm)').value);
      expect([left, right].sort()).toEqual([1500, 500]);
      ui.type('Soldan (mm)', '805');
      expect(ui.field('Sağdan (mm)').value).toBe('1195');
      ui.type('Sağdan (mm)', '700');
      expect(ui.field('Soldan (mm)').value).toBe('1300');
      expect(points()[0]!.along).toBeCloseTo(left === 500 ? 1.3 : 0.7, 9);
      ui.press('10 mm sola');
      expect(ui.field('Soldan (mm)').value).toBe('1290');
      ui.unmount();
    }
    await chosen();
  });
  it('keeps a typed millimetre, and a refused text with its reason', async () => {
    await chosen(roomOf({ openings: [door] }));
    ui.type('Soldan (mm)', '1205');
    expect(points()[0]!.along).toBe(1.205);
    ui.type('Soldan (mm)', '2500');
    expect(points()[0]!.along).toBe(1.205);
    expect(ui.field('Soldan (mm)').value).toBe('2500');
    expect(ui.q('electrical-card')!.textContent).toContain('Burada kapı, pencere ya da boşluk var.');
    ui.type('Yükseklik (mm)', '333');
    expect(points()[0]!.height).toBe(0.333);
  });
  it('is in cm for an account without mm', async () => {
    units.unit = 'cm'; units.canChoose = false;
    await chosen();
    expect(ui.field('Soldan (cm)').value).toBe('120');
    expect(ui.button('1 cm sola')).toBeTruthy();
  });
  it('changes the kind, the wall and the mark, and closes', async () => {
    await chosen(roomOf({ structures: [inner()] }));
    ui.choose('Tür', 'TV');
    ui.choose('Duvar', 'B:s');
    ui.fire(ui.container.querySelector('input[type="checkbox"]')!, new MouseEvent('click', { bubbles: true }));
    expect(points()).toEqual([{ id: 'p', kind: 'TV', on: { structureId: 's', side: 'B' }, along: 1, height: 0.4, existing: true }]);
    ui.press('Bitti');
    expect(ui.q('electrical-card')).toBeNull();
  });
  it('gives the height above a raised floor too', async () => {
    await chosen(roomOf({ raisedAreas: [{ id: 'r', x: 0, z: 0, width: 2, depth: 1, elevation: 0.15 }] }));
    expect(ui.q('electrical-floor')!.textContent).toBe('Önündeki yükseltilmiş zeminden 250 mm yukarıda.');
  });
  it('goes when a product is chosen', async () => {
    await chosen();
    act(() => useEditorStore.setState({ selectedId: 'item' }));
    expect(ui.q('electrical-card')).toBeNull();
  });
  it('speaks English too', async () => {
    await chosen(roomOf(), sceneWith([pointOf()]), 'en');
    expect(ui.spot('p').getAttribute('aria-label')).toBe('Socket, Wall 1, 1200 mm from the left, height 400 mm');
  });
});
