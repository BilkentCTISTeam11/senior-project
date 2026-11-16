import { act } from '@testing-library/react-native';
import type { Vec2 } from '@keyif/scene-schema';
import { fakeStateManager } from './gestureMocks';

/**
 * P3-3d review: a stand-in for the native arbitration between the manual-activation Pan and the Tap behind it (the gesture mocks do no
 * recognition). A touch is played through the recorded handlers the way gesture-handler would call them:
 * - the pan fails at touch down (a miss) or when the finger lifts before it activated: the Tap runs ('tap');
 * - the pan activates (at touch down, or in `onTouchesMove`): onStart, onUpdate per move, onEnd and onFinalize run ('drag');
 * - the pan neither activates nor fails by the time the finger lifts: 'stuck' (the Tap would never run: a bug).
 */
type Handlers = Record<string, (...args: unknown[]) => void>;

export const touches = (points: Vec2[]) => ({
  numberOfTouches: points.length,
  changedTouches: [{ id: 0, x: points.at(-1)?.[0] ?? 0, y: points.at(-1)?.[1] ?? 0 }],
  allTouches: points.map((p, id) => ({ id, x: p[0], y: p[1] })),
});

export interface TouchResult { outcome: 'tap' | 'drag' | 'stuck'; manager: ReturnType<typeof fakeStateManager> }

export async function playTouch(pan: Handlers, tap: Handlers, down: Vec2, moves: Vec2[] = [], up: Vec2 = moves.at(-1) ?? down): Promise<TouchResult> {
  const manager = fakeStateManager();
  const activated = () => manager.activate.mock.calls.length > 0;
  let started = false;
  const start = async (at: Vec2) => {
    started = true;
    await act(() => { pan.onStart!({ x: down[0], y: down[1] }); pan.onUpdate!({ x: at[0], y: at[1] }); });
  };
  await act(() => { pan.onTouchesDown!(touches([down]), manager); });
  if (manager.fail.mock.calls.length > 0) {
    await act(() => { pan.onFinalize!({}, false); tap.onEnd!({ x: up[0], y: up[1] }, true); });
    return { outcome: 'tap', manager };
  }
  if (activated()) await start(down);
  for (const move of moves) {
    if (started) { await act(() => { pan.onUpdate!({ x: move[0], y: move[1] }); }); continue; }
    await act(() => { pan.onTouchesMove?.(touches([move]), manager); });
    if (activated()) await start(move);
  }
  await act(() => { pan.onTouchesUp!(touches([up]), manager); });
  if (started) {
    await act(() => { pan.onEnd!({ x: up[0], y: up[1] }, true); pan.onFinalize!({}, true); });
    return { outcome: 'drag', manager };
  }
  if (manager.fail.mock.calls.length > 0) {
    await act(() => { pan.onFinalize!({}, false); tap.onEnd!({ x: up[0], y: up[1] }, true); });
    return { outcome: 'tap', manager };
  }
  return { outcome: 'stuck', manager };
}
