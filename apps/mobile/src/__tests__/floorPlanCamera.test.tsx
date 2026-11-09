import { fireEvent, render } from '@testing-library/react-native';
import type { Vec2 } from '@keyif/scene-schema';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { roomDocument } from '../rooms/configurator';
import '../i18n';

type Handlers = Record<string, (...args: unknown[]) => void>;
const gestures: Record<string, Handlers> = {};
jest.mock('react-native-gesture-handler', () => {
  const make = (kind: string) => () => {
    const handlers: Handlers = {};
    gestures[kind] = handlers;
    const gesture: object = new Proxy({}, { get: (_, key: string) => (value: unknown) => { if (typeof value === 'function') handlers[key] = value as Handlers[string]; return gesture; } });
    return gesture;
  };
  return { Gesture: { Tap: make('tap'), Pinch: make('pinch'), Pan: make('pan'), Manual: make('manual'), Simultaneous: () => ({}), Race: () => ({}) },
    GestureDetector: ({ children }: { children: unknown }) => children };
});
jest.mock('react-native-worklets', () => ({ scheduleOnRN: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) => fn(...args) }));
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  // Like the real hook, one box per component instance that survives re-renders.
  useSharedValue: (value: unknown) => jest.requireActual('react').useState(() => ({ value, get() { return this.value; }, set(next: unknown) { this.value = next; } }))[0],
}));

// The phone draft from the 2026-11-03 test: 9.73 × 5.70 m, starting at the origin.
const draft: Vec2[] = [[0, 0], [9.73, 0], [9.73, 5.7], [0, 5.7]];
const doc = (points: Vec2[]) => roomDocument(points, 2.8, [], 'B', 'freeform');

function matrixOf(screen: Awaited<ReturnType<typeof render>>): number[] {
  return screen.getByTestId('plan-camera').props.matrix as number[];
}
/** Screen point (canvas width 360 → height 288) of an untransformed view-box point. */
function toScreen(m: number[], [x, y]: Vec2): Vec2 {
  return [(m[0]! * x + m[4]!) * 360 / 600, (m[3]! * y + m[5]!) * 360 / 600];
}

test('a closed freeform draft opens centred and fitted inside the canvas', async () => {
  const screen = await render(<FloorPlanCanvas document={doc(draft)} freeform closed onWall={jest.fn()} />);
  const m = matrixOf(screen);
  expect(m[0]).toBeGreaterThan(0.85);
  const [left, top] = toScreen(m, [0, 0]);
  const [right, bottom] = toScreen(m, [9.73 * 40, 5.7 * 40]);
  expect((left + right) / 2).toBeCloseTo(180, 5);
  expect((top + bottom) / 2).toBeCloseTo(144, 5);
  expect(left).toBeGreaterThan(20);
  expect(right).toBeLessThan(340);
  expect(top).toBeGreaterThan(10);
  expect(bottom).toBeLessThan(278);
  // Every wall label sits fully inside the canvas.
  for (let i = 0; i < 4; i++) {
    const label = screen.getByTestId(`wall-label-${i}`).props;
    const size = Number(label.font?.fontSize ?? label.fontSize);
    const [x, y] = toScreen(m, [Number(label.x?.[0] ?? label.x), Number(label.y?.[0] ?? label.y)]);
    const text = String(screen.getByTestId(`wall-label-${i}`).props.children?.props?.children ?? '');
    expect(text).toMatch(/m$/);
    const halfWidth = text.length * size * 0.65 / 2 * m[0]! * 360 / 600;
    const halfHeight = size * 1.2 / 2 * m[0]! * 360 / 600;
    expect(x - halfWidth).toBeGreaterThanOrEqual(0);
    expect(x + halfWidth).toBeLessThanOrEqual(360);
    expect(y - halfHeight).toBeGreaterThanOrEqual(0);
    expect(y + halfHeight).toBeLessThanOrEqual(288);
  }
});

test('drawing from scratch keeps the untransformed 15 × 12 m grid', async () => {
  const screen = await render(<FloorPlanCanvas document={doc([[1, 1], [4, 1]])} freeform closed={false} onPoint={jest.fn()} />);
  expect(matrixOf(screen)).toEqual([1, 0, 0, 1, 0, 0]);
});

test('labels keep 14 pt on screen and move with the plan during pinch, re-render and reset', async () => {
  const screen = await render(<FloorPlanCanvas document={doc(draft)} freeform closed onWall={jest.fn()} />);
  const fitted = matrixOf(screen);
  const labelOnScreen = () => {
    const m = matrixOf(screen);
    const label = screen.getByTestId('wall-label-0').props;
    return { size: Number(label.font?.fontSize ?? label.fontSize) * m[0]! * 360 / 600, m };
  };
  expect(labelOnScreen().size).toBeCloseTo(14);
  gestures.pinch!.onStart!({ focalX: 180, focalY: 144 });
  await act(() => gestures.pinch!.onUpdate!({ scale: 2 }));
  const zoomed = labelOnScreen();
  expect(zoomed.m[0]).toBeCloseTo(Math.min(4, fitted[0]! * 2));
  expect(zoomed.size).toBeCloseTo(14);
  // A React re-render (e.g. selecting a wall) keeps the camera instead of snapping the plan back.
  await screen.rerender(<FloorPlanCanvas document={doc(draft)} freeform closed selectedWall={1} onWall={jest.fn()} />);
  expect(matrixOf(screen)).toEqual(zoomed.m);
  await fireEvent.press(screen.getByTestId('canvas-reset-view'));
  expect(matrixOf(screen)).toEqual(fitted);
  expect(labelOnScreen().size).toBeCloseTo(14);
  // The reset button stays available after use (getByTestId throws if it is gone).
  await fireEvent.press(screen.getByTestId('canvas-reset-view'));
  expect(matrixOf(screen)).toEqual(fitted);
});

test('two-finger pan moves the fitted view and a wall tap still hits the wall under the finger', async () => {
  const onWall = jest.fn();
  const screen = await render(<FloorPlanCanvas document={doc(draft)} freeform closed onWall={onWall} />);
  gestures.pan!.onStart!({});
  await act(() => gestures.pan!.onUpdate!({ translationX: 30, translationY: -10 }));
  const m = matrixOf(screen);
  // Midpoint of wall 1 (x = 9.73 m) on screen after fit and pan.
  const [x, y] = toScreen(m, [9.73 * 40, 2.85 * 40]);
  await act(() => { gestures.tap!.onBegin!(); gestures.tap!.onEnd!({ x, y }, true); });
  expect(onWall).toHaveBeenCalledWith(1, expect.any(Number), expect.any(Number));
});

test('a draft larger than the grid and off the origin is also centred', async () => {
  const big: Vec2[] = [[-8, -3], [14, -3], [14, 16], [-8, 16]];
  const screen = await render(<FloorPlanCanvas document={doc(big)} freeform closed onWall={jest.fn()} />);
  const m = matrixOf(screen);
  const corner = (i: number) => screen.getByTestId(`plan-corner-${i}`).props;
  const [left, top] = toScreen(m, [Number(corner(0).cx), Number(corner(0).cy)]);
  const [right, bottom] = toScreen(m, [Number(corner(2).cx), Number(corner(2).cy)]);
  expect((left + right) / 2).toBeCloseTo(180, 5);
  expect((top + bottom) / 2).toBeCloseTo(144, 5);
  expect(top).toBeGreaterThan(0);
  expect(bottom).toBeLessThan(288);
});

const planCentreOf = (screen: Awaited<ReturnType<typeof render>>, [min, max]: [Vec2, Vec2]) => {
  const m = matrixOf(screen);
  const [l, t] = toScreen(m, [min[0] * 40, min[1] * 40]);
  const [r, b] = toScreen(m, [max[0] * 40, max[1] * 40]);
  return [(l + r) / 2, (t + b) / 2];
};
const planCentre = (screen: Awaited<ReturnType<typeof render>>) => planCentreOf(screen, [[0, 0], [9.73, 5.7]]);

test('pinching a fitted plan about the canvas centre keeps it centred', async () => {
  const screen = await render(<FloorPlanCanvas document={doc(draft)} freeform closed onWall={jest.fn()} />);
  gestures.pinch!.onStart!({ focalX: 180, focalY: 144 });
  for (const scale of [1.5, 2, 3, 0.7]) {
    await act(() => gestures.pinch!.onUpdate!({ scale }));
    const [cx, cy] = planCentre(screen);
    expect(cx).toBeCloseTo(180, 5);
    expect(cy).toBeCloseTo(144, 5);
  }
});

test('pinch keeps the drawing under its focal point; a pan that joins mid-pinch adds its own movement', async () => {
  const screen = await render(<FloorPlanCanvas document={doc(draft)} freeform closed onWall={jest.fn()} />);
  const corner: Vec2 = [9.73 * 40, 0];
  const focal = toScreen(matrixOf(screen), corner);
  gestures.pinch!.onStart!({ focalX: focal[0], focalY: focal[1] });
  await act(() => gestures.pinch!.onUpdate!({ scale: 1.6 }));
  let at = toScreen(matrixOf(screen), corner);
  expect(at[0]).toBeCloseTo(focal[0], 5);
  expect(at[1]).toBeCloseTo(focal[1], 5);
  const scale = matrixOf(screen)[0];
  gestures.pan!.onStart!({});
  await act(() => gestures.pan!.onUpdate!({ translationX: 20, translationY: -8 }));
  at = toScreen(matrixOf(screen), corner);
  expect(matrixOf(screen)[0]).toBeCloseTo(scale!);
  expect(at[0]).toBeCloseTo(focal[0] + 20, 5);
  expect(at[1]).toBeCloseTo(focal[1] - 8, 5);
});

test('the grid covers the whole canvas in the fitted and zoomed-out views', async () => {
  const screen = await render(<FloorPlanCanvas document={doc(draft)} freeform closed onWall={jest.fn()} />);
  const covers = () => {
    const m = matrixOf(screen);
    const lines = screen.getByTestId('plan-grid').props.children.flat() as { props: { x1: number; y1: number; x2: number; y2: number } }[];
    const xs = lines.map(({ props }) => toScreen(m, [Number(props.x1), Number(props.y1)]));
    const ends = lines.map(({ props }) => toScreen(m, [Number(props.x2), Number(props.y2)]));
    const all = [...xs, ...ends];
    expect(Math.min(...all.map((p) => p[0]))).toBeLessThanOrEqual(0);
    expect(Math.max(...all.map((p) => p[0]))).toBeGreaterThanOrEqual(360);
    expect(Math.min(...all.map((p) => p[1]))).toBeLessThanOrEqual(0);
    expect(Math.max(...all.map((p) => p[1]))).toBeGreaterThanOrEqual(288);
  };
  covers();
  gestures.pinch!.onStart!({ focalX: 180, focalY: 144 });
  await act(() => gestures.pinch!.onUpdate!({ scale: 0.1 }));
  expect(matrixOf(screen)[0]).toBe(0.5);
  covers();
});

test('undo on a fitted draft keeps the view; clear returns to the grid and closing a new outline does not jump', async () => {
  const screen = await render(<FloorPlanCanvas document={doc(draft)} freeform closed onWall={jest.fn()} />);
  const fitted = matrixOf(screen);
  await screen.rerender(<FloorPlanCanvas document={doc(draft)} freeform closed={false} onPoint={jest.fn()} />);
  expect(matrixOf(screen)).toEqual(fitted);
  // Clear after undo also starts over on the grid.
  await screen.rerender(<FloorPlanCanvas document={doc([])} freeform closed={false} onPoint={jest.fn()} />);
  expect(matrixOf(screen)).toEqual([1, 0, 0, 1, 0, 0]);
  // Clear straight from the closed draft.
  await screen.rerender(<FloorPlanCanvas key="clear" document={doc(draft)} freeform closed onWall={jest.fn()} />);
  expect(matrixOf(screen)).toEqual(fitted);
  await screen.rerender(<FloorPlanCanvas key="clear" document={doc([])} freeform closed={false} onPoint={jest.fn()} />);
  expect(matrixOf(screen)).toEqual([1, 0, 0, 1, 0, 0]);
  await screen.rerender(<FloorPlanCanvas key="clear" document={doc([[1, 1], [4, 1], [4, 3]])} freeform closed onWall={jest.fn()} />);
  expect(matrixOf(screen)).toEqual([1, 0, 0, 1, 0, 0]);
  // Reset on a closed outline fits it.
  await fireEvent.press(screen.getByTestId('canvas-reset-view'));
  expect(matrixOf(screen)[0]).toBeGreaterThan(1);
  expect(planCentreOf(screen, [[1, 1], [4, 3]])).toEqual([expect.closeTo(180, 5), expect.closeTo(144, 5)]);
});

test('a remount (mode switch key) opens the plan fitted again after a pinch', async () => {
  const screen = await render(<FloorPlanCanvas key="freeform-1" document={doc(draft)} freeform closed onWall={jest.fn()} />);
  const fitted = matrixOf(screen);
  gestures.pinch!.onStart!({ focalX: 10, focalY: 10 });
  await act(() => gestures.pinch!.onUpdate!({ scale: 2.5 }));
  expect(matrixOf(screen)).not.toEqual(fitted);
  await screen.rerender(<FloorPlanCanvas key="freeform-2" document={doc(draft)} freeform closed onWall={jest.fn()} />);
  expect(matrixOf(screen)).toEqual(fitted);
});

test('a finger lifting early keeps the other gesture\'s progress', async () => {
  const screen = await render(<FloorPlanCanvas document={doc(draft)} freeform closed onWall={jest.fn()} />);
  const fitted = matrixOf(screen);
  gestures.pinch!.onStart!({ focalX: 180, focalY: 144 });
  gestures.pan!.onStart!({});
  await act(() => gestures.pinch!.onUpdate!({ scale: 2 }));
  await act(() => gestures.pan!.onUpdate!({ translationX: 10, translationY: 0 }));
  const zoomed = matrixOf(screen);
  expect(zoomed[0]).toBeCloseTo(fitted[0]! * 2);
  gestures.pinch!.onFinalize!();
  await act(() => gestures.pan!.onUpdate!({ translationX: 25, translationY: 0 }));
  expect(matrixOf(screen)[0]).toBeCloseTo(fitted[0]! * 2);
  expect((matrixOf(screen)[4]! - zoomed[4]!) * 360 / 600).toBeCloseTo(15);
  gestures.pan!.onFinalize!();
  // A new pinch after both ended starts from the current view.
  const before = matrixOf(screen);
  gestures.pinch!.onStart!({ focalX: 180, focalY: 144 });
  await act(() => gestures.pinch!.onUpdate!({ scale: 1 }));
  matrixOf(screen).forEach((value, i) => expect(value).toBeCloseTo(before[i]!));
});

async function act(callback: () => void) {
  const { act: run } = jest.requireActual('@testing-library/react-native');
  await run(async () => { callback(); });
}
