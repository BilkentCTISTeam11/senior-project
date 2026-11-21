// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { emptyScene, type CeilingFrame, type FrameStep, type RoomDocument } from '@keyif/scene-schema';
import { FloorPlanView } from './FloorPlanView';
import { useEditorStore } from './editor.store';
import { room as baseRoom } from './recessTestKit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { document.body.innerHTML = ''; });

/** LV-8d (8d-1c): the plan draws every ring of a frame profile dashed and one label per flat band at its drop. */
function render(room: RoomDocument) {
  useEditorStore.setState({ room, scene: emptyScene('r1') });
  const container = document.createElement('div');
  document.body.appendChild(container);
  act(() => createRoot(container).render(<FloorPlanView />));
  return container;
}
const step = (run: number, drop: number): FrameStep => ({ run, drop });
const frameOf = (profile: FrameStep[]): CeilingFrame => ({ width: profile.reduce((s, e) => s + e.run, 0), elevation: Math.max(...profile.map((e) => e.drop)), profile });
const labels = (c: HTMLElement) => [...c.querySelectorAll('[data-testid="ceiling-frame-label"]')].map((e) => e.textContent);
const rings = (c: HTMLElement) => [...c.querySelectorAll('[data-testid="ceiling-frame-ring"]')];

it('the salon profile: both rings dashed, ONE label (the flat ledge) at its drop, the slope hatch face-driven', () => {
  const c = render({ ...baseRoom, ceilingFrame: frameOf([step(0.4, 0.2), step(0.3, 0.2)]) });
  expect(rings(c)).toHaveLength(2);
  for (const ring of rings(c)) expect(ring.getAttribute('stroke-dasharray')).toBeTruthy();
  expect(labels(c)).toHaveLength(1);
  expect(c.querySelectorAll('[data-testid="ceiling-slope-face"]')).toHaveLength(4);
  expect(c.querySelector('[data-testid="ceiling-frame-plan"]')!.getAttribute('data-profile')).toBe('true');
});

it('the double tray: two rings, one label per flat band, at 25 and 12', () => {
  const c = render({ ...baseRoom, ceilingFrame: frameOf([step(0, 0.25), step(0.3, 0.25), step(0, 0.12), step(0.3, 0.12)]) });
  expect(rings(c)).toHaveLength(2);
  expect(labels(c)).toHaveLength(2);
  expect(c.textContent).toContain('25');
  expect(c.textContent).toContain('12');
});

it('the label of a band sits inside that band (between its two rings), on the biggest wall quad', () => {
  const c = render({ ...baseRoom, ceilingFrame: frameOf([step(0, 0.25), step(0.3, 0.25), step(0, 0.12), step(0.3, 0.12)]) });
  const [first, second] = [...c.querySelectorAll('[data-testid="ceiling-frame-label"]')];
  const dist = (el: Element) => {
    const x = Number(el.getAttribute('x'));
    const z = Number(el.getAttribute('y'));
    // the 6 x 6 test room: the smallest distance to a wall
    return Math.min(x, z, 6 - x, 6 - z);
  };
  expect(dist(first!)).toBeGreaterThan(0);
  expect(dist(first!)).toBeLessThan(0.3);
  expect(dist(second!)).toBeGreaterThan(0.3);
  expect(dist(second!)).toBeLessThan(0.6);
});

it('a legacy frame is unchanged: one dashed open-centre ring and one centred label, no profile marks', () => {
  const c = render({ ...baseRoom, ceilingFrame: { width: 0.5, elevation: 0.3 } });
  const g = c.querySelector('[data-testid="ceiling-frame-plan"]')!;
  expect(g.querySelectorAll('polygon')).toHaveLength(1);
  expect(g.querySelectorAll('text')).toHaveLength(1);
  expect(g.querySelector('text')!.textContent).toBe('-30 cm');
  expect(g.getAttribute('data-profile')).toBeNull();
  expect(rings(c)).toHaveLength(0);
});

it('a degenerate stored profile draws no frame; one that does not fit the outline falls back to its flat band ring', () => {
  expect(render({ ...baseRoom, ceilingFrame: { width: 0.5, elevation: 0.3, profile: [] } }).querySelector('[data-testid="ceiling-frame-plan"]')).toBeNull();
  document.body.innerHTML = '';
  const c = render({ ...baseRoom, ceilingFrame: { width: 0.5, elevation: 0.3, profile: [step(0.3, 0.2), step(0, 0.4)] } }); // trailing riser: unusable
  const g = c.querySelector('[data-testid="ceiling-frame-plan"]')!;
  expect(g.getAttribute('data-profile')).toBeNull();
  expect(g.querySelectorAll('polygon')).toHaveLength(1);
});
