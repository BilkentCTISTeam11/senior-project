// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type * as Engine from '@keyif/scene-engine';
import { emptyScene, type CeilingFrame, type FrameStep } from '@keyif/scene-schema';
import { FloorPlanView } from './FloorPlanView';
import { useEditorStore } from './editor.store';
import { room as baseRoom } from './recessTestKit';

// No face carries any band ring (the engine's faces and the geometry disagree): the plan must not throw.
vi.mock('@keyif/scene-engine', async (original) => ({ ...(await original<typeof Engine>()), ceilingFaces: () => [] }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { document.body.innerHTML = ''; });

const step = (run: number, drop: number): FrameStep => ({ run, drop });
it('8d-1c: a profile band with no face gets no label, the rings still draw, and nothing throws', () => {
  const frame: CeilingFrame = { width: 0.7, elevation: 0.2, profile: [step(0.4, 0.2), step(0.3, 0.2)] };
  useEditorStore.setState({ room: { ...baseRoom, ceilingFrame: frame }, scene: emptyScene('r1') });
  const container = document.createElement('div');
  document.body.appendChild(container);
  expect(() => act(() => createRoot(container).render(<FloorPlanView />))).not.toThrow();
  expect(container.querySelectorAll('[data-testid="ceiling-frame-ring"]')).toHaveLength(2);
  expect(container.querySelectorAll('[data-testid="ceiling-frame-label"]')).toHaveLength(0);
});
