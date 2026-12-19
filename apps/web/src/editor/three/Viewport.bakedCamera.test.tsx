// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACESFilmicToneMapping } from 'three';
import { useEditorStore } from '../editor.store';
import { useRenderUi } from '../render/renderUi.store';
import { resetLiveCamera, setLiveCamera, useLiveCameraStore } from './liveCamera';
import { DISPLAY_GL } from './displayRig';
import { Viewport } from './Viewport';

/**
 * S7-07a §9 items 1 and 9, prop level: the Canvas `gl` prop is built from `useLiveCameraStore`, so a Viewport re-render
 * (camera mode, presentation, the loop flags) hands R3F the live tone mapping instead of a constant Neutral, and the compile
 * hold stops the frame loop. The Canvas is a stand-in that records its props.
 */
const mocks = vi.hoisted(() => ({ props: [] as Array<{ gl?: unknown; frameloop?: string }> }));
vi.mock('@react-three/fiber', () => ({
  Canvas: (props: { gl?: unknown; frameloop?: string; children?: ReactNode }) => {
    mocks.props.push({ gl: props.gl, frameloop: props.frameloop });
    return null;
  },
  useThree: () => ({ invalidate: () => undefined }),
  useFrame: () => undefined,
}));
vi.mock('../useEditorHomeStairs', () => ({ useEditorHomeStairs: () => null }));
vi.mock('./PlacedItemMesh', () => ({ PlacedItemMesh: () => null, SelectedItemToolbar: () => null }));
vi.mock('../ShellSelectionToolbar', () => ({ ShellSelectionToolbar: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const last = () => mocks.props[mocks.props.length - 1]!;
const renderer = { toneMapping: DISPLAY_GL.toneMapping as number, toneMappingExposure: 1 };

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  mocks.props = [];
  resetLiveCamera(null);
  useRenderUi.setState({ liveLoopPaused: false });
  useEditorStore.setState({ cameraMode: 'ORBIT', presenting: false });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<Viewport />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  resetLiveCamera(null);
  useRenderUi.setState({ liveLoopPaused: false });
  useEditorStore.setState({ cameraMode: 'ORBIT', presenting: false });
});

describe('Viewport gl / frameloop props follow the live camera (S7-07a)', () => {
  it('starts with the legibility rig and the loop running', () => {
    expect(last().gl).toEqual(DISPLAY_GL);
    expect(last().frameloop).toBe('always');
  });

  it('re-renders while the baked camera is active keep ACES in the gl prop (configure-reset regression)', () => {
    act(() => setLiveCamera(renderer as never, ACESFilmicToneMapping, 0.55));
    expect(last().gl).toEqual({ toneMapping: ACESFilmicToneMapping, toneMappingExposure: 0.55 });
    // Re-renders that used to hand R3F the constant DISPLAY_GL: a perspective mode change, presentation mode, a render pause.
    act(() => useEditorStore.setState({ cameraMode: 'WALKTHROUGH' }));
    act(() => useEditorStore.setState({ presenting: true }));
    act(() => useRenderUi.setState({ liveLoopPaused: true }));
    act(() => useRenderUi.setState({ liveLoopPaused: false }));
    expect(mocks.props.length).toBeGreaterThan(4);
    for (const props of mocks.props.slice(-5)) {
      expect(props.gl).toEqual({ toneMapping: ACESFilmicToneMapping, toneMappingExposure: renderer.toneMappingExposure });
    }
    expect(last().gl).toEqual(renderer);
  });

  it('the hold flag and a render pause each stop the loop', () => {
    act(() => useLiveCameraStore.setState({ hold: true }));
    expect(last().frameloop).toBe('never');
    act(() => useLiveCameraStore.setState({ hold: false }));
    expect(last().frameloop).toBe('always');
    act(() => useRenderUi.setState({ liveLoopPaused: true }));
    expect(last().frameloop).toBe('never');
  });
});
