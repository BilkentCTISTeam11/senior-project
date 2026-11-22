// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HomePlanSvg } from './HomePlanSvg';
import type { HomeDetail } from './homes.api';
import type { ZoneDrawOverlay } from './useZoneEditor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k, i18n: { resolvedLanguage: 'en' } }) }));

const home = {
  id: 'h', name: 'H', customName: null, createdAt: '', updatedAt: '',
  levels: [{ id: 'l0', name: 'G', elevation: 0, sortOrder: 0 }],
  spaces: [{ id: 'a', levelId: 'l0', kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, placed: true,
    room: { id: 'r', name: 'Salon', ceilingHeight: 2.6, floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], invalid: false, openings: [], structureOpenings: [], structures: [] } }],
  connections: [],
} as unknown as HomeDetail;
const RECT = { left: 10, top: 20, width: 400, height: 260, right: 410, bottom: 280, x: 10, y: 20, toJSON: () => ({}) };

let root: Root;
let el: HTMLElement;
const mount = async (props: Partial<React.ComponentProps<typeof HomePlanSvg>>) => {
  el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => { root.render(<HomePlanSvg home={home} levelId="l0" {...(props as object)} />); });
};
afterEach(() => { act(() => root.unmount()); el.remove(); vi.restoreAllMocks(); });

describe('zone drawing on the plan', () => {
  it('draws the suggested cuts, the preview zones with their names, the corners, the rubber band and the snap mark', async () => {
    const zoneDraw: ZoneDrawOverlay = {
      mode: 'cut',
      points: [[2, 0]],
      hover: { point: [2, 3], kind: 'wall' },
      suggestions: [[[1, 0], [1, 3]]],
      preview: [{ id: 'p0', name: 'Mutfak', polygon: [[0, 0], [2, 0], [2, 3], [0, 3]] }, { id: 'p1', name: 'Salon', polygon: [[2, 0], [4, 0], [4, 3], [2, 3]] }],
    };
    await mount({ zoneDraw });
    expect(el.querySelector('[data-testid="home-plan-zone-draw"]')!.getAttribute('data-mode')).toBe('cut');
    expect(el.querySelectorAll('[data-testid="home-plan-zone-suggestion"]')).toHaveLength(1);
    expect(el.querySelector('[data-testid="home-plan-zone-preview-0"]')!.textContent).toBe('Mutfak');
    expect(el.querySelector('[data-testid="home-plan-zone-preview-1"]')!.textContent).toBe('Salon');
    expect(el.querySelectorAll('[data-testid="home-plan-zone-point"]')).toHaveLength(1);
    expect(el.querySelector('[data-testid="home-plan-zone-line"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="home-plan-zone-hover"]')!.getAttribute('data-kind')).toBe('wall');
    expect(el.querySelector<SVGElement>('[data-testid="home-plan"]')!.style.cursor).toBe('crosshair');
  });
  it('without zoneDraw nothing is drawn and the cursor is untouched', async () => {
    await mount({});
    expect(el.querySelector('[data-testid="home-plan-zone-draw"]')).toBeNull();
    expect(el.querySelector<SVGElement>('[data-testid="home-plan"]')!.style.cursor).toBe('');
  });
  it('reports the pointer in home metres while no button is pressed, and null when it leaves; nothing during a pan', async () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(RECT);
    const onPlanHover = vi.fn();
    await mount({ onPlanHover });
    const svg = el.querySelector('svg')!;
    await act(async () => { svg.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 210, clientY: 150, buttons: 0 })); });
    const [x, z] = onPlanHover.mock.calls[0]![0] as [number, number];
    expect(x).toBeCloseTo(2, 6);
    expect(z).toBeCloseTo(1.5, 6);
    await act(async () => { svg.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 210, clientY: 150, button: 0, buttons: 1 })); });
    onPlanHover.mockClear();
    await act(async () => { svg.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 230, clientY: 150, buttons: 1 })); });
    expect(onPlanHover).not.toHaveBeenCalled();
    await act(async () => { svg.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: null })); });
    expect(onPlanHover).toHaveBeenLastCalledWith(null);
  });
});
