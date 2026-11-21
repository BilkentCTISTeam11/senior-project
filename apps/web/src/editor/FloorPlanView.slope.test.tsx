// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { emptyScene, type RoomDocument } from '@keyif/scene-schema';
import { FloorPlanView } from './FloorPlanView';
import { useEditorStore } from './editor.store';
import { room as baseRoom } from './recessTestKit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => { document.body.innerHTML = ''; });

function render(room: RoomDocument) {
  useEditorStore.setState({ room, scene: emptyScene('r1') });
  const container = document.createElement('div');
  document.body.appendChild(container);
  act(() => createRoot(container).render(<FloorPlanView />));
  return container;
}

const lowEdges = (container: HTMLElement) =>
  [...container.querySelectorAll('[data-testid="ceiling-slope-low-edge"]')].map((l) =>
    ['x1', 'y1', 'x2', 'y2'].map((a) => Number(l.getAttribute(a))),
  );

it('LV-5e: a chamfered area gets a hatched slope face per free edge, each with a dashed low edge on the inner line', () => {
  // 6 x 6 room, height 3; a 2 x 2 area at (2, 2) dropping 0.3 over a 0.3 m run.
  const container = render({
    ...baseRoom,
    ceilingAreas: [{ id: 'a', x: 2, z: 2, width: 2, depth: 2, elevation: 0.3, transition: { kind: 'CHAMFER', run: 0.3 } }],
  });
  expect(container.querySelectorAll('[data-testid="ceiling-slope-face"]')).toHaveLength(4);
  const edges = lowEdges(container);
  expect(edges).toHaveLength(4);
  // Every low edge lies on the inner square (2.3 .. 3.7), not on the outline (2 .. 4).
  for (const [x1, y1, x2, y2] of edges) {
    for (const v of [x1!, y1!, x2!, y2!]) expect(v).toBeGreaterThan(2.29);
    for (const v of [x1!, y1!, x2!, y2!]) expect(v).toBeLessThan(3.71);
  }
  const dash = container.querySelector('[data-testid="ceiling-slope-low-edge"]')!.getAttribute('stroke-dasharray');
  expect(dash).toBeTruthy();
  expect(container.querySelector('[data-testid="ceiling-slope-face"] polygon')!.getAttribute('fill')).toMatch(/^url\(#/);
  // The outline is still drawn as before.
  expect(container.querySelector('[data-testid="ceiling-area-plan"] polygon')!.getAttribute('points')).toBe('2,2 4,2 4,4 2,4');
});

it('LV-5e: a FULL triangle step is one slope face with no dashed low edge (its lowest point is a single corner)', () => {
  const container = render({
    ...baseRoom,
    ceilingAreas: [
      {
        id: 'step', x: 0, z: 0, width: 6, depth: 6, elevation: 0.3, transition: { kind: 'FULL' },
        polygon: [[0, 0], [6, 0], [0, 6]], split: { a: [6, 0], b: [0, 6], side: 1 },
      },
    ],
  });
  expect(container.querySelectorAll('[data-testid="ceiling-slope-face"]')).toHaveLength(1);
  expect(lowEdges(container)).toHaveLength(0);
});

it('LV-5e: a FULL quad step parallel to a wall has its low side on the wall, so no dashed line is drawn there', () => {
  const container = render({
    ...baseRoom,
    ceilingAreas: [
      {
        id: 'step', x: 0, z: 0, width: 6, depth: 2, elevation: 0.3, transition: { kind: 'FULL' },
        polygon: [[0, 0], [6, 0], [6, 2], [0, 2]], split: { a: [0, 2], b: [6, 2], side: -1 },
      },
    ],
  });
  expect(container.querySelectorAll('[data-testid="ceiling-slope-face"]')).toHaveLength(1);
  expect(lowEdges(container)).toHaveLength(0);
});

it('LV-5e: a frame with FULL draws its ring slopes but no dashed line on the wall line', () => {
  const container = render({ ...baseRoom, ceilingFrame: { width: 0.5, elevation: 0.3, transition: { kind: 'FULL' } } });
  expect(container.querySelectorAll('[data-testid="ceiling-slope-face"]')).toHaveLength(4);
  expect(lowEdges(container)).toHaveLength(0);
});

it('LV-5e: rooms without a transition draw no slope layer', () => {
  const container = render({
    ...baseRoom,
    ceilingAreas: [{ id: 'a', x: 2, z: 2, width: 2, depth: 2, elevation: 0.3 }],
    ceilingFrame: { width: 0.5, elevation: 0.3 },
  });
  expect(container.querySelector('[data-testid="ceiling-slope-plan"]')).toBeNull();
  expect(container.querySelector('pattern')).toBeNull();
});
