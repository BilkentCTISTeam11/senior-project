// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { emptyScene, type CeilingArea, type RoomDocument } from '@keyif/scene-schema';
import { pointInRegion, ceilingAreaRegion } from '@keyif/scene-engine';
import { FloorPlanView } from './FloorPlanView';
import { useAreaHighlight } from './areaHighlight.store';
import { useEditorStore } from './editor.store';
import { regionLabelPoint } from './polygonLabel';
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

const ring: CeilingArea = { id: 'ring', x: 1, z: 1, width: 3, depth: 2, elevation: 0.3, polygon: [[1, 1], [4, 1], [4, 3], [1, 3]], holes: [[[1.2, 1.2], [1.2, 2.8], [3.8, 2.8], [3.8, 1.2]]] };

it('LV-8b: a ceiling ring is one even-odd path with its hole; a plain ceiling area keeps its polygon element', () => {
  const container = render({ ...baseRoom, ceilingAreas: [ring] });
  const path = container.querySelector('[data-testid="ceiling-area-ring"]')!;
  expect(path.getAttribute('fill-rule')).toBe('evenodd');
  expect((path.getAttribute('d') ?? '').match(/M/g)).toHaveLength(2);
  expect(container.querySelector('[data-testid="ceiling-area-plan"] polygon')).toBeNull();
  const plain = render({ ...baseRoom, ceilingAreas: [{ id: 'a', x: 1, z: 1, width: 1, depth: 1, elevation: 0.2 }] });
  expect(plain.querySelector('[data-testid="ceiling-area-ring"]')).toBeNull();
  expect(plain.querySelector('[data-testid="ceiling-area-plan"] polygon')).not.toBeNull();
});

it('LV-8b: the label of a thin ring never sits in its hole', () => {
  const region = ceilingAreaRegion(ring);
  const p = regionLabelPoint(region);
  expect(pointInRegion(p, region)).toBe(true);
  const container = render({ ...baseRoom, ceilingAreas: [ring] });
  const text = container.querySelector('[data-testid="ceiling-area-plan"] text')!;
  expect(pointInRegion([Number(text.getAttribute('x')), Number(text.getAttribute('y'))], region)).toBe(true);
});
