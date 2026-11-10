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

it('LV-5c: draws a ceiling area with a polygon along its outline and a rectangle area as before', () => {
  const triangle: [number, number][] = [[0, 0], [6, 0], [0, 6]];
  const container = render({
    ...baseRoom,
    ceilingAreas: [
      { id: 'step', x: 0, z: 0, width: 6, depth: 6, elevation: 0.15, polygon: triangle, split: { a: [6, 0], b: [0, 6], side: 1 } },
      { id: 'rect', x: 3, z: 3, width: 1, depth: 1, elevation: 0.1 },
    ],
  });
  const groups = container.querySelectorAll('[data-testid="ceiling-area-plan"]');
  expect(groups).toHaveLength(2);
  expect(groups[0]!.querySelector('polygon')!.getAttribute('points')).toBe('0,0 6,0 0,6');
  expect(groups[1]!.querySelector('polygon')!.getAttribute('points')).toBe('3,3 4,3 4,4 3,4');
});

it('LV-5c: puts the label inside a concave outline, not at its vertex mean', () => {
  const lShape: [number, number][] = [[0, 0], [6, 0], [6, 1], [1, 1], [1, 6], [0, 6]];
  const container = render({
    ...baseRoom,
    ceilingAreas: [{ id: 'l', x: 0, z: 0, width: 6, depth: 6, elevation: 0.15, polygon: lShape }],
  });
  const text = container.querySelector('[data-testid="ceiling-area-plan"] text')!;
  const [x, z] = [Number(text.getAttribute('x')), Number(text.getAttribute('y'))];
  const inside = (x >= 0 && x <= 6 && z >= 0 && z <= 1) || (x >= 0 && x <= 1 && z >= 0 && z <= 6);
  expect(inside).toBe(true);
});

it('P3-2g-i: draws a hanging wall dashed with its drop label, and a full wall solid', () => {
  const wall = { shape: 'RECT' as const, kind: 'WALL' as const, x: 2, z: 1, width: 2, depth: 0.1, rotationY: 0 };
  const container = render({ ...baseRoom, structures: [{ ...wall, id: 'full' }, { ...wall, id: 'beam', z: 2, drop: 0.4 }] });
  const polys = container.querySelectorAll('polygon[data-testid="structure-plan"]');
  expect(polys).toHaveLength(2);
  expect(polys[0]!.getAttribute('stroke-dasharray')).toBeNull();
  expect(polys[1]!.getAttribute('stroke-dasharray')).toBeTruthy();
  const labels = container.querySelectorAll('[data-testid="structure-plan-drop"]');
  expect(labels).toHaveLength(1);
  expect(labels[0]!.getAttribute('data-cm')).toBe('40');
});

it('P3-2g-i: the drop label of a wall rotated 90 degrees sits above its footprint, not inside it', () => {
  const container = render({
    ...baseRoom,
    structures: [{ id: 'beam', kind: 'WALL', shape: 'RECT', x: 2, z: 2, width: 2, depth: 0.1, rotationY: Math.PI / 2, drop: 0.4 }],
  });
  const label = container.querySelector('[data-testid="structure-plan-drop"]')!;
  const pts = container.querySelector('polygon[data-testid="structure-plan"]')!.getAttribute('points')!
    .split(' ').map((p) => Number(p.split(',')[1]));
  expect(Number(label.getAttribute('y'))).toBeLessThan(Math.min(...pts));
});

it('LV-4m: draws a raised area with a polygon along its outline, labelled inside it, and a rectangle as before', () => {
  const triangle: [number, number][] = [[0, 0], [6, 0], [0, 6]];
  const container = render({
    ...baseRoom,
    raisedAreas: [
      { id: 'side', x: 0, z: 0, width: 6, depth: 6, elevation: 0.15, polygon: triangle, split: { a: [6, 0], b: [0, 6], side: 1 } },
      { id: 'rect', x: 3, z: 3, width: 1, depth: 1, elevation: 0.1 },
    ],
  });
  const groups = container.querySelectorAll('[data-testid="raised-area-plan"]');
  expect(groups).toHaveLength(2);
  expect(groups[0]!.querySelector('polygon')!.getAttribute('points')).toBe('0,0 6,0 0,6');
  const text = groups[0]!.querySelector('text')!;
  const [x, z] = [Number(text.getAttribute('x')), Number(text.getAttribute('y'))];
  expect(x + z).toBeLessThan(6);
  expect(groups[1]!.querySelector('rect')).not.toBeNull();
});
