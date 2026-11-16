import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { emptyScene, type CeilingArea, type RaisedArea, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { newEditHistory } from '@keyif/scene-engine';
import { FloorPlanView } from '../FloorPlanView';
import { useEditorStore } from '../editor.store';
import { useAreaEdit, resetAreaEditForTests } from '../areaEdit.store';
import { useAreaHighlight } from '../areaHighlight.store';
import { listDraftFromRoom, parseLists } from '../sheets/areaListDraft';
import { planRoomFrom } from './areaEditDraft';
import { planMapper } from './planMapper';
import { resetTouchGestureForTests } from '../three/touchGesture';

/** Test kit of the plan editor: a room, the store seeded like `DimensionsTab` would (history + published draft room), the plan mounted. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export const FLOOR: Vec2[] = [[0, 0], [4, 0], [4, 3], [0, 3]];
export const roomWith = (raisedAreas: RaisedArea[] = [], ceilingAreas: CeilingArea[] = [], over: Partial<RoomDocument> = {}): RoomDocument =>
  ({
    schemaVersion: 1,
    source: 'CONFIGURATOR_RECT',
    originClass: 'C',
    floorPolygon: FLOOR,
    ceilingHeight: 2.7,
    openings: [],
    capturedObjects: [],
    raisedAreas,
    ceilingAreas,
    ...over,
  }) as RoomDocument;

/** The kit's stand-in for `DimensionsTab`: it publishes the room of the draft whenever the history's draft changes. */
function Publisher({ room }: { room: RoomDocument }) {
  const draft = useAreaEdit((s) => s.history?.draft);
  useEffect(() => {
    if (!draft) return;
    const parsed = parseLists(draft, room.floorPolygon);
    if (parsed.ok) useAreaEdit.getState().publish(planRoomFrom(room, room.floorPolygon, room.ceilingHeight, parsed), parsed);
  }, [draft, room]);
  return null;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

export function mountPlan(room: RoomDocument) {
  resetAreaEditForTests();
  resetTouchGestureForTests();
  useAreaHighlight.getState().clear();
  useEditorStore.setState({ room, scene: emptyScene('r1'), planZoom: 1 });
  const owner = Symbol('test');
  useAreaEdit.setState({ owner, history: newEditHistory(listDraftFromRoom(room)), editing: true });
  container = document.createElement('div');
  document.body.appendChild(container);
  // jsdom has no layout: a 1000 x 1000 box for the SVG, the viewBox does the rest (planMapper falls back to it).
  const svgRect = () => ({ left: 0, top: 0, width: 1000, height: 1000, right: 1000, bottom: 1000, x: 0, y: 0, toJSON: () => ({}) });
  const original = SVGSVGElement.prototype.getBoundingClientRect;
  SVGSVGElement.prototype.getBoundingClientRect = svgRect as never;
  act(() => {
    root = createRoot(container!);
    root.render(
      <>
        <Publisher room={room} />
        <FloorPlanView />
      </>,
    );
  });
  const svg = () => container!.querySelector<SVGSVGElement>('[data-testid="floor-plan"]')!;
  const api = {
    container: container!,
    svg,
    q: (id: string) => container!.querySelector<HTMLElement>(`[data-testid="${id}"]`),
    qa: (id: string) => [...container!.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)],
    handle: (key: string) => container!.querySelector<SVGGElement>(`[data-handle="${key}"]`),
    /** Room metres -> client pixels through the same mapping the layer uses. */
    px: (p: Vec2) => planMapper(svg()).toScreen(p),
    unmount: () => {
      act(() => root?.unmount());
      SVGSVGElement.prototype.getBoundingClientRect = original;
      container?.remove();
      root = null;
    },
  };
  return api;
}

export type Plan = ReturnType<typeof mountPlan>;

const ptr = (type: string, x: number, y: number, init: { id?: number; pointerType?: string; primary?: boolean } = {}) =>
  Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1 }), {
    pointerId: init.id ?? 1,
    pointerType: init.pointerType ?? 'mouse',
    isPrimary: init.primary ?? true,
  });

export const pointerDown = (el: Element, x: number, y: number, init?: Parameters<typeof ptr>[3]) => act(() => void el.dispatchEvent(ptr('pointerdown', x, y, init)));
export const pointerMove = (el: Element, x: number, y: number, init?: Parameters<typeof ptr>[3]) => act(() => void el.dispatchEvent(ptr('pointermove', x, y, init)));
export const pointerUp = (el: Element, x: number, y: number, init?: Parameters<typeof ptr>[3]) => act(() => void el.dispatchEvent(ptr('pointerup', x, y, init)));
export const click = (el: Element, x = 0, y = 0) => act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y })));

/** press, move through `to` points (each flushed), release at the last one; returns nothing, read the store afterwards. */
export function dragHandle(plan: Plan, handleKey: string, to: Vec2[]) {
  const el = plan.handle(handleKey)!;
  const from = el.querySelector('circle')!;
  const cx = Number(from.getAttribute('cx'));
  const cy = Number(from.getAttribute('cy'));
  const s = plan.px([cx, cy]);
  pointerDown(el, s.x, s.y);
  for (const p of to) {
    const q = plan.px(p);
    pointerMove(el, q.x, q.y);
  }
  const last = plan.px(to[to.length - 1]!);
  pointerUp(el, last.x, last.y);
}

export const history = () => useAreaEdit.getState().history!;
export const draftArea = (kind: 'raised' | 'ceiling', id: string) => (kind === 'raised' ? history().draft.raised : history().draft.ceiling).find((r) => r.key === id)!.base;
