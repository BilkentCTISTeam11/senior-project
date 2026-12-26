import { emptyScene, RoomDocumentSchema, SceneDocumentSchema, type ElectricalPoint, type RoomDocument, type SceneDocument, type Vec2 } from '@keyif/scene-schema';
import { act, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { testI18n } from '../../test-i18n';
import { planMapper } from '../areaEdit/planMapper';
import { ToolRail } from '../chrome/ToolRail';
import { useEditorStore } from '../editor.store';
import { FloorPlanView } from '../FloorPlanView';
import { resetTouchGestureForTests } from '../three/touchGesture';
import { electricalUi } from './electrical.store';
import { ElectricalSheet } from './ElectricalSheet';

/** The "Elektrik" panel with the plan and the tool rail, as `EditorShell` puts them together. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** 5 × 4 m. `w0` runs across at the top, `w1` down on the right, `w2` back at the bottom, `w3` up on the left. */
export const roomOf = (over: object = {}): RoomDocument =>
  RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'CONFIGURATOR_POLYGON', originClass: 'C', floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]], ceilingHeight: 2.7,
    walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }], ...over,
  });
export const pointOf = (over: Partial<ElectricalPoint> = {}): ElectricalPoint => ({ id: 'p', kind: 'SOCKET', on: { wallId: 'w0' }, along: 1.2, height: 0.4, ...over });
export const sceneWith = (points: ElectricalPoint[], over: object = {}): SceneDocument =>
  SceneDocumentSchema.parse({ ...emptyScene('r'), ...(points.length ? { electrical: { points, controls: [], ...over } } : {}) });

export const store = () => useEditorStore.getState();
export const points = () => store().scene?.electrical?.points ?? [];
export function load(room: RoomDocument, scene: SceneDocument, electricalPlanEnabled = true) {
  electricalUi.reset();
  resetTouchGestureForTests();
  store().load({ designId: 'd', roomId: 'r', name: 'R', version: 1, room, scene, products: [], electricalPlanEnabled });
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null, readOnly: false, planZoom: 1 });
}

/** How often the panel was drawn. */
export const drawn = { panel: 0 };
function Editor() {
  const open = useEditorStore((s) => s.sheet === 'electrical' && s.electricalPlanEnabled && !s.readOnly && !s.presenting);
  const plan = useEditorStore((s) => s.cameraMode === 'FLOOR_PLAN');
  return <div data-testid="editor">{plan && <FloorPlanView />}<ToolRail />{open && <Profiler id="panel" onRender={() => { drawn.panel++; }}><ElectricalSheet onClose={() => store().openSheet(null)} /></Profiler>}</div>;
}

type Pointer = { id?: number; pointerType?: string; isPrimary?: boolean; buttons?: number };
const pointer = (type: string, { x, y }: { x: number; y: number }, { id = 1, pointerType = 'mouse', isPrimary = true, buttons = 1 }: Pointer = {}) =>
  Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons }), { pointerId: id, pointerType, isPrimary });

export async function mount(language: 'tr' | 'en' = 'tr') {
  const i18n = await testI18n(language);
  const container = document.body.appendChild(document.createElement('div')), root: Root = createRoot(container);
  // jsdom has no layout: 1000 × 1000 px for the plan, the view box does the rest.
  const original = SVGSVGElement.prototype.getBoundingClientRect;
  SVGSVGElement.prototype.getBoundingClientRect = (() => ({ left: 0, top: 0, width: 1000, height: 1000, right: 1000, bottom: 1000, x: 0, y: 0 })) as never;
  act(() => root.render(<I18nextProvider i18n={i18n}><Editor /></I18nextProvider>));
  const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const svg = () => container.querySelector<SVGSVGElement>('[data-testid="floor-plan"]')!;
  const px = (p: Vec2) => planMapper(svg()).toScreen(p);
  const fire = (el: Element, event: Event) => act(() => void el.dispatchEvent(event));
  const spot = (id: string) => container.querySelector<SVGCircleElement>(`[data-electrical-id="${id}"] [role="button"]`)!;
  const middle = (id: string): Vec2 => [Number(spot(id).getAttribute('cx')), Number(spot(id).getAttribute('cy'))];
  const button = (name: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name)!;
  const labelled = (label: string) => [...container.querySelectorAll('label')].find((l) => l.textContent?.startsWith(label))!;
  return {
    container, q, px, spot, middle, button, fire,
    open: () => act(() => store().openSheet('electrical')),
    /** `detail` 1 is a click with the pointer, 0 one with the keyboard. */
    press: (name: string, detail = 1) => fire(button(name), new MouseEvent('click', { bubbles: true, detail })),
    /** A press with the keyboard: the button has the focus, as in a browser. */
    enter: (name: string) => { act(() => button(name).focus()); fire(button(name), new MouseEvent('click', { bubbles: true, detail: 0 })); },
    focused: () => document.activeElement as HTMLElement,
    cancel: (el: Element) => fire(el, pointer('pointercancel', { x: 0, y: 0 })),
    down: (el: Element, at: Vec2, init?: Pointer) => fire(el, pointer('pointerdown', px(at), init)),
    move: (el: Element, at: Vec2, init?: Pointer) => fire(el, pointer('pointermove', px(at), init)),
    up: (el: Element, at: Vec2, init?: Pointer) => fire(el, pointer('pointerup', px(at), { buttons: 0, ...init })),
    key: (el: Element, key: string, init: KeyboardEventInit = {}) => { const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }); fire(el, event); return event; },
    choose: (label: string, value: string) => {
      const select = labelled(label).querySelector('select')!;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value);
      fire(select, new Event('change', { bubbles: true }));
    },
    field: (label: string) => document.getElementById(labelled(label).htmlFor) as HTMLInputElement,
    type(label: string, value: string) {
      const input = this.field(label);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      fire(input, new Event('input', { bubbles: true }));
      fire(input, new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    },
    said: () => q('electrical-said')!.textContent!.replace('\u00a0', ''),
    refused: () => container.querySelector('[data-testid="electrical-refused"]')?.textContent ?? null,
    unmount: () => { act(() => root.unmount()); container.remove(); SVGSVGElement.prototype.getBoundingClientRect = original; },
  };
}
export type Editor = Awaited<ReturnType<typeof mount>>;
