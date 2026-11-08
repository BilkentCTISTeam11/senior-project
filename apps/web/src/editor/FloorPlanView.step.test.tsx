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
