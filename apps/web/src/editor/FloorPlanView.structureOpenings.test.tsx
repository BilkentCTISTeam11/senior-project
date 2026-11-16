// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { emptyScene, type RoomDocument } from '@keyif/scene-schema';
import { FloorPlanView } from './FloorPlanView';
import { useEditorStore } from './editor.store';
import { room as baseRoom } from './recessTestKit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.innerHTML = '';
  useEditorStore.setState({ structureDrafts: null, activeOpeningId: null });
});

function render(room: RoomDocument) {
  useEditorStore.setState({ room, scene: emptyScene('r1') });
  const container = document.createElement('div');
  document.body.appendChild(container);
  act(() => createRoot(container).render(<FloorPlanView />));
  return container;
}

const wall = { id: 'iw', kind: 'WALL' as const, shape: 'RECT' as const, x: 2, z: 1, width: 2, depth: 0.1, rotationY: 0 };
const opening = (id: string, type: 'DOOR' | 'WINDOW', swing: 'INWARD_LEFT' | 'NONE') => ({
  id, structureId: 'iw', type, width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5, swing,
});

it('P3-2g-e: draws an interior-wall door white with its swing arc and a window blue without one, after the wall body', () => {
  const container = render({ ...baseRoom, structures: [wall], structureOpenings: [opening('d', 'DOOR', 'INWARD_LEFT'), opening('w', 'WINDOW', 'NONE')] });
  const groups = [...container.querySelectorAll('[data-testid="structure-opening-plan"]')];
  expect(groups).toHaveLength(2);
  const door = groups[0]!;
  const line = door.querySelector('line')!;
  expect(line.getAttribute('stroke')).toBe('#ffffff');
  // wall axis runs x 1..3 at z 1; offset 0.5, width 0.9
  expect(Number(line.getAttribute('x1'))).toBeCloseTo(1.5);
  expect(Number(line.getAttribute('x2'))).toBeCloseTo(2.4);
  expect(Number(line.getAttribute('y1'))).toBeCloseTo(1);
  expect(door.querySelector('[data-testid="structure-opening-arc"]')).not.toBeNull();
  expect(groups[1]!.querySelector('line')!.getAttribute('stroke')).toBe('#5b8fc9');
  expect(groups[1]!.querySelector('[data-testid="structure-opening-arc"]')).toBeNull();
  const wallEl = container.querySelector('[data-testid="structure-plan"]')!;
  expect(wallEl.compareDocumentPosition(door) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('P3-2g-e: a dragged wall draft carries its door, and the active opening is outlined', () => {
  useEditorStore.setState({ structureDrafts: [{ ...wall, z: 2 }], activeOpeningId: 'd' });
  const container = render({ ...baseRoom, structures: [wall], structureOpenings: [opening('d', 'DOOR', 'NONE')] });
  const group = container.querySelector('[data-testid="structure-opening-plan"]')!;
  expect(Number(group.querySelector('line:last-of-type')!.getAttribute('y1'))).toBeCloseTo(2);
  expect(group.getAttribute('data-selected')).toBe('true');
  expect(group.querySelectorAll('line')).toHaveLength(2);
});

it('P3-2g-e: an opening whose host is missing is not drawn', () => {
  const container = render({ ...baseRoom, structures: [], structureOpenings: [opening('d', 'DOOR', 'NONE')] });
  expect(container.querySelector('[data-testid="structure-opening-plan"]')).toBeNull();
});
