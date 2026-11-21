// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { emptyScene, type RoomDocument } from '@keyif/scene-schema';
import { FloorPlanView } from './FloorPlanView';
import { useAreaHighlight } from './areaHighlight.store';
import { useEditorStore } from './editor.store';
import { room as baseRoom } from './recessTestKit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { document.body.innerHTML = ''; useAreaHighlight.getState().clear(); });

function render(room: RoomDocument) {
  useEditorStore.setState({ room, scene: emptyScene('r1') });
  const container = document.createElement('div');
  document.body.appendChild(container);
  act(() => createRoot(container).render(<FloorPlanView />));
  return container;
}

const ring = { id: 'ring', x: 1, z: 1, width: 3, depth: 2, elevation: 0.3, polygon: [[1, 1], [4, 1], [4, 3], [1, 3]] as [number, number][], holes: [[[2, 1.5], [3, 1.5], [3, 2.5], [2, 2.5]] as [number, number][]] };

it('LV-8a: a ring is one even-odd path with its hole, and one plain area draws no riser lines', () => {
  const container = render({ ...baseRoom, raisedAreas: [ring] });
  const path = container.querySelector('[data-testid="raised-area-ring"]')!;
  expect(path.getAttribute('fill-rule')).toBe('evenodd');
  expect((path.getAttribute('d') ?? '').match(/M/g)).toHaveLength(2);
  const plain = render({ ...baseRoom, raisedAreas: [{ id: 'a', x: 1, z: 1, width: 1, depth: 1, elevation: 0.2 }] });
  expect(plain.querySelectorAll('[data-testid="raised-riser-plan"]')).toHaveLength(0);
  expect(plain.querySelector('[data-testid="raised-area-ring"]')).toBeNull();
});

it('LV-8a: two areas draw riser lines, and the selected row is drawn with a thicker stroke', () => {
  const room: RoomDocument = { ...baseRoom, raisedAreas: [
    { id: 'a', x: 1, z: 1, width: 1, depth: 1, elevation: 0.2 },
    { id: 'b', x: 3, z: 1, width: 1, depth: 1, elevation: 0.3 },
  ] };
  const container = render(room);
  expect(container.querySelectorAll('[data-testid="raised-riser-plan"]').length).toBeGreaterThan(0);
  const strokeOf = (c: HTMLElement, i: number) => c.querySelectorAll('[data-testid="raised-area-plan"]')[i]!.querySelector('rect')!.getAttribute('stroke-width');
  expect(strokeOf(container, 1)).toBe('0.045');
  act(() => useAreaHighlight.getState().set(['b']));
  expect(strokeOf(container, 1)).toBe('0.09');
  expect(container.querySelectorAll('[data-testid="raised-area-plan"]')[1]!.getAttribute('data-highlighted')).toBe('true');
});
