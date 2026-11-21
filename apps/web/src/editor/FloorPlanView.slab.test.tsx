// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { emptyScene, type CeilingArea, type CeilingFrame, type RoomDocument } from '@keyif/scene-schema';
import { FloorPlanView } from './FloorPlanView';
import { useEditorStore } from './editor.store';
import { room as baseRoom } from './recessTestKit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { document.body.innerHTML = ''; });

/** LV-8d-3 (8d-3b): a slab area and a cove lip are drawn like their solid twins plus a thin solid inner outline; solid ones are unchanged. */
function render(room: RoomDocument) {
  useEditorStore.setState({ room, scene: emptyScene('r1') });
  const container = document.createElement('div');
  document.body.appendChild(container);
  act(() => createRoot(container).render(<FloorPlanView />));
  return container;
}
const area = (extra: Partial<CeilingArea> = {}): CeilingArea => ({ id: 'a', x: 2, z: 2, width: 2, depth: 1.5, elevation: 0.3, ...extra });
const COVE: CeilingFrame = { width: 0.57, elevation: 0.2, profile: [{ run: 0, drop: 0.2 }, { run: 0.5, drop: 0.2 }, { run: 0.07, drop: 0.2, thickness: 0.03 }] };

it('a slab area: the dashed solid-twin outline plus one thin solid inner outline; a solid area has no inner outline', () => {
  const slab = render({ ...baseRoom, ceilingAreas: [area({ thickness: 0.05 })] });
  expect(slab.querySelectorAll('[data-testid="ceiling-area-plan"] polygon')).toHaveLength(2);
  const inner = slab.querySelector('[data-testid="ceiling-slab-plan"]')!;
  expect(inner.getAttribute('stroke-dasharray')).toBeNull();
  const points = inner.getAttribute('points')!.split(' ').map((p) => p.split(',').map(Number));
  expect(Math.min(...points.map((p) => p[0]!))).toBeCloseTo(2.03, 6);
  document.body.innerHTML = '';
  const solid = render({ ...baseRoom, ceilingAreas: [area()] });
  expect(solid.querySelector('[data-testid="ceiling-slab-plan"]')).toBeNull();
  expect(solid.querySelectorAll('[data-testid="ceiling-area-plan"] polygon')).toHaveLength(1);
});

it('a refused thickness (a slope) is drawn as the solid twin', () => {
  const c = render({ ...baseRoom, ceilingAreas: [area({ thickness: 0.05, transition: { kind: 'CHAMFER', run: 0.2 } })] });
  expect(c.querySelector('[data-testid="ceiling-slab-plan"]')).toBeNull();
});

it('a cove: the rings as before plus one thin solid line for the lip; the same frame without a thickness has none', () => {
  const cove = render({ ...baseRoom, ceilingFrame: COVE });
  expect(cove.querySelectorAll('[data-testid="ceiling-frame-ring"]')).toHaveLength(2);
  expect(cove.querySelectorAll('[data-testid="ceiling-frame-lip"]')).toHaveLength(1);
  document.body.innerHTML = '';
  const solid = render({ ...baseRoom, ceilingFrame: { ...COVE, profile: COVE.profile!.map(({ run, drop }) => ({ run, drop })) } });
  expect(solid.querySelectorAll('[data-testid="ceiling-frame-ring"]')).toHaveLength(2);
  expect(solid.querySelector('[data-testid="ceiling-frame-lip"]')).toBeNull();
});

const pts = (el: Element) => el.getAttribute('points')!.split(' ').map((p) => p.split(',').map(Number) as [number, number]);

it('the cove line sits ON the lip: 3 cm outside the open ring, between the band\'s outer and inner ring (never in the opening)', () => {
  const c = render({ ...baseRoom, ceilingFrame: COVE }); // 6 x 6 room: the ledge ring is at inset 0.5, the open ring at 0.57
  const line = pts(c.querySelector('[data-testid="ceiling-frame-lip"]')!);
  const xs = line.map((p) => p[0]);
  expect(Math.min(...xs)).toBeCloseTo(0.54, 6); // 0.57 - 0.03
  expect(Math.min(...xs)).toBeGreaterThan(0.5);
  expect(Math.min(...xs)).toBeLessThan(0.57);
  expect(Math.max(...xs)).toBeCloseTo(6 - 0.54, 6);
});

it('a slab narrower than 6 cm draws no inner line (area and lip)', () => {
  const thin = render({ ...baseRoom, ceilingAreas: [area({ width: 0.05, thickness: 0.05 })] });
  expect(thin.querySelector('[data-testid="ceiling-slab-plan"]')).toBeNull();
  expect(thin.querySelectorAll('[data-testid="ceiling-area-plan"] polygon')).toHaveLength(1);
  document.body.innerHTML = '';
  const lip = render({ ...baseRoom, ceilingFrame: { width: 0.55, elevation: 0.2, profile: [{ run: 0, drop: 0.2 }, { run: 0.5, drop: 0.2 }, { run: 0.05, drop: 0.2, thickness: 0.03 }] } });
  expect(lip.querySelectorAll('[data-testid="ceiling-frame-ring"]')).toHaveLength(2);
  expect(lip.querySelector('[data-testid="ceiling-frame-lip"]')).toBeNull();
});
