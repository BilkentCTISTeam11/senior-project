import { act, fireEvent, render } from '@testing-library/react-native';
import { wallsOf } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { processColor } from 'react-native';
import { FloorPlanCanvas, markAt } from '../rooms/FloorPlanCanvas';
import { formatLength, roomDocument, rectangle, wallHitAtPoint } from '../rooms/configurator';
import {
  animationLog, fakeStateManager, resetAnimatedProps, flushScheduledOnRN, lastGesture, lastGestureWith, resetAnimationLog, resetGestures, resetSharedValues,
  setDeferScheduleOnRN, setReducedMotion,
} from '../test-utils/gestureMocks';
import * as canvasTransform from '../rooms/canvasTransform';
import { wallFocusCamera } from '../rooms/canvasTransform';
import { colors } from '../theme';
import { captureCheckHighlight } from '../rooms/captureCheckText';
import i18n from '../i18n';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());

test('passages are dashed, unknown doors solid, and only the selected stroke is highlighted', async () => {
  const document = roomDocument(rectangle(4, 3), 2.7, [
    { id: 'passage', type: 'OPENING', wallIndex: 0, width: 1, height: 2, offset: 0, sillHeight: 0, swing: 'NONE' },
    { id: 'door', type: 'DOOR', wallIndex: 0, width: 1, height: 2, offset: 2, sillHeight: 0, swing: 'NONE' },
  ]);
  const screen = await render(<FloorPlanCanvas document={document} highlightOpeningId="passage" />);
  expect(screen.getByTestId('opening-stroke-passage').props.strokeDasharray).toEqual(['6', '4']);
  expect(screen.getByTestId('opening-stroke-passage').props.strokeWidth).toBe(8);
  expect(screen.getByTestId('opening-stroke-passage').props.stroke).toEqual({ type: 0, payload: (processColor(colors.copper[600]) as number) >>> 0 });
  expect(screen.getByTestId('opening-stroke-door').props.strokeDasharray).toBeUndefined();
  expect(screen.getByTestId('opening-stroke-door').props.strokeWidth).toBe(2);
  await screen.rerender(<FloorPlanCanvas document={document} />);
  expect(screen.getByTestId('opening-stroke-passage').props.strokeWidth).toBe(2);
});

test('highlights visible and selected hidden objects, leaving unselected hidden boxes out of the plan', async () => {
  const document = roomDocument(rectangle(4, 3), 2.7, []);
  const box = { id: 'visible', category: 'storage', rawCategory: 'storage', width: 1, depth: 0.6, height: 1,
    position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: true, userCorrected: false };
  const objects = [box, { ...box, id: 'hidden', visible: false }, { ...box, id: 'other-hidden', visible: false }];
  const screen = await render(<FloorPlanCanvas document={document} objects={objects} highlightObjectId="hidden" />);
  expect(screen.getByTestId('captured-footprint-hidden').props.strokeDasharray).toEqual(['6', '4']);
  expect(screen.getByTestId('captured-footprint-hidden').props.strokeWidth).toBe(4);
  expect(screen.getByTestId('captured-footprint-hidden').props.stroke).toEqual({ type: 0, payload: (processColor(colors.copper[600]) as number) >>> 0 });
  expect(screen.getByTestId('captured-footprint-hidden').props.fill).toBeNull();
  expect(screen.queryByTestId('captured-footprint-other-hidden')).toBeNull();
  expect(screen.getByTestId('captured-footprint-visible').props.strokeWidth).toBe(1);
  await screen.rerender(<FloorPlanCanvas document={document} objects={objects} highlightObjectId="visible" />);
  expect(screen.getByTestId('captured-footprint-visible').props.strokeWidth).toBe(4);
  expect(screen.getByTestId('captured-footprint-visible').props.strokeDasharray).toBeUndefined();
  expect(screen.queryByTestId('captured-footprint-hidden')).toBeNull();
  await screen.rerender(<FloorPlanCanvas document={document} objects={objects} />);
  expect(screen.getByTestId('captured-footprint-visible').props.strokeWidth).toBe(1);
});

test('optional structure fills and dashed ceiling areas default to no drawing', async () => {
  const document = roomDocument(rectangle(4, 3), 2.7, []);
  const structure = { id: 's-0', kind: 'COLUMN' as const, shape: 'RECT' as const, x: 1, z: 1, width: 0.4, depth: 0.4, rotationY: 0.3 };
  const area = { id: 'c-0', x: 2, z: 1, width: 1, depth: 1, elevation: 0.3 };
  const screen = await render(<FloorPlanCanvas document={document} structures={[structure]} ceilingAreas={[area]} />);
  expect(screen.getByTestId('structure-footprint-s-0').props.fill).toEqual({ type: 0, payload: (processColor(colors.ink[950]) as number) >>> 0 });
  expect(screen.getByTestId('ceiling-footprint-c-0').props.strokeDasharray).toEqual(['6', '4']);
  await screen.rerender(<FloorPlanCanvas document={{ ...document, structures: [structure], ceilingAreas: [area] }} />);
  expect(screen.queryByTestId('structure-footprint-s-0')).toBeNull();
  expect(screen.queryByTestId('ceiling-footprint-c-0')).toBeNull();
});

test('selection highlights converted structure and ceiling footprints', async () => {
  const document = roomDocument(rectangle(4, 3), 2.7, []);
  const structure = { id: 's-0', kind: 'WALL' as const, shape: 'RECT' as const, x: 1, z: 1, width: 1, depth: 0.1, rotationY: 0.3 };
  const area = { id: 'c-0', x: 2, z: 1, width: 1, depth: 1, elevation: 0.3 };
  const screen = await render(<FloorPlanCanvas document={document} structures={[structure]} ceilingAreas={[area]} highlightStructureId="s-0" />);
  const copper = { type: 0, payload: (processColor(colors.copper[600]) as number) >>> 0 };
  expect(screen.getByTestId('structure-footprint-s-0').props.stroke).toEqual(copper);
  expect(screen.getByTestId('structure-footprint-s-0').props.strokeWidth).toBe(4);
  await screen.rerender(<FloorPlanCanvas document={document} structures={[structure]} ceilingAreas={[area]} highlightCeilingAreaId="c-0" />);
  // P3-2g-f §3: an interior wall keeps its 1.5 pt ink 950 outline when not highlighted (600 / 360 svg units per point).
  expect(screen.getByTestId('structure-footprint-s-0').props.strokeWidth).toBeCloseTo(1.5 * 600 / 360, 9);
  expect(screen.getByTestId('ceiling-footprint-c-0').props.stroke).toEqual(copper);
  expect(screen.getByTestId('ceiling-footprint-c-0').props.strokeWidth).toBe(4);
  expect(screen.getByTestId('ceiling-footprint-c-0').props.strokeDasharray).toEqual(['6', '4']);
});

test('optional platform tint and height label render in plan and default to empty', async () => {
  const document = roomDocument(rectangle(4, 3), 2.7, []);
  const area = { id: 'r-0', x: 1, z: 0, width: 2, depth: 1, elevation: 0.4 };
  const screen = await render(<FloorPlanCanvas document={document} raisedAreas={[area]} selectedWall={0} />);
  expect(screen.getByTestId('raised-footprint-r-0').props.fillOpacity).toBe(0.3);
  expect(screen.getByTestId('raised-label-r-0').props.children.props.children).toBe('+40 cm');
  await screen.rerender(<FloorPlanCanvas document={{ ...document, raisedAreas: [area] }} />);
  expect(screen.queryByTestId('raised-footprint-r-0')).toBeNull();
});

test('corner selection highlights the vertex at the start of the selected wall with a larger dot', async () => {
  const document = roomDocument(rectangle(3.2, 4.1), 2.7, []);
  const screen = await render(<FloorPlanCanvas document={document} selectedWall={0} highlightCorner={0} />);
  const copper = { type: 0, payload: (processColor(colors.copper[600]) as number) >>> 0 };
  expect(screen.getByTestId('plan-corner-0').props.fill).toEqual(copper);
  expect(screen.getByTestId('plan-corner-0').props.r).toBe(12);
  expect(screen.getByTestId('plan-corner-1').props.r).toBe(6);
  await screen.rerender(<FloorPlanCanvas document={document} />);
  expect(screen.getByTestId('plan-corner-0').props.r).toBe(6);
});

/** The drawn SVG shapes with their plain geometry and paint props (the gesture mocks cannot be serialised). */
function shapes(screen: Awaited<ReturnType<typeof render>>) {
  const keys = ['testID', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'points', 'stroke', 'strokeWidth', 'fill', 'strokeDasharray'];
  type Node = { type: string; props: Record<string, unknown>; children: (Node | string)[] };
  const out: Record<string, unknown>[] = [];
  const walk = (node: Node | string) => {
    if (typeof node === 'string') return;
    if (/^RNSVG(Line|Circle|Polygon|Polyline|Path)$/.test(node.type)) {
      out.push({ type: node.type, ...Object.fromEntries(keys.filter((key) => node.props[key] !== undefined).map((key) => [key, node.props[key]])) });
    }
    node.children.forEach(walk);
  };
  walk(screen.root as unknown as Node);
  return out;
}

describe('P3-2f6a: callers without wallNumbers render as before', () => {
  // These snapshots were recorded before 2f6a changed FloorPlanCanvas: the selected wall stays stroke 5.
  test('configurator plan with a selected wall (configurator.tsx)', async () => {
    const document = roomDocument(rectangle(4, 3), 2.7, [
      { id: 'door', type: 'DOOR', wallIndex: 0, width: 0.9, height: 2, offset: 1, sillHeight: 0, swing: 'INWARD_LEFT' },
    ]);
    const screen = await render(<FloorPlanCanvas document={document} closed invalidEdges={[]} selectedWall={1} />);
    expect(shapes(screen)).toMatchSnapshot();
  });
  test('capture-check wall highlight (captureCheckText.ts → selectedWall)', async () => {
    const highlight = captureCheckHighlight({ code: 'WALL_SHORT', target: { kind: 'wall', index: 2 } } as never);
    expect(highlight).toEqual({ selectedWall: 2 });
    const screen = await render(<FloorPlanCanvas document={roomDocument(rectangle(5, 3.5), 2.6, [])} {...highlight} />);
    expect(shapes(screen)).toMatchSnapshot();
  });
});

describe('P3-2f6a: wall numbers, wall start and the offset dimension', () => {
  const copper = { type: 0, payload: (processColor(colors.copper[600]) as number) >>> 0 };
  const textOf = (node: { props: Record<string, unknown> }) => (node.props.children as { props: { children: unknown } }).props.children;
  test('wallNumbers draws one badge per wall with its number; nothing without the prop', async () => {
    const document = roomDocument(rectangle(4, 3), 2.7, []);
    const screen = await render(<FloorPlanCanvas document={document} wallNumbers selectedWall={2} />);
    expect([0, 1, 2, 3].map((i) => textOf(screen.getByTestId(`wall-number-${i}`)))).toEqual(['1', '2', '3', '4']);
    // The selected wall's badge is copper with white text.
    expect(screen.getByTestId('wall-number-badge-2').props.fill).toEqual(copper);
    expect(screen.getByTestId('wall-number-badge-1').props.fill).not.toEqual(copper);
    await screen.rerender(<FloorPlanCanvas document={document} selectedWall={2} />);
    expect(screen.queryByTestId('wall-number-0')).toBeNull();
  });
  test('a 0.4 m wall in a 6 m room gets no badge; the radius is 12 pt in SVG units', async () => {
    const document = roomDocument([[0, 0], [6, 0], [6, 4], [3, 4], [3, 3.6], [0, 3.6]], 2.7, []);
    const screen = await render(<FloorPlanCanvas document={document} wallNumbers />);
    expect(screen.queryByTestId('wall-number-3')).toBeNull();
    expect(screen.getByTestId('wall-number-0')).toBeTruthy();
    expect(screen.getByTestId('wall-number-badge-0').props.r).toBeCloseTo(12 * 600 / 360, 9);
    await fireEvent(screen.getByTestId('quick-preview'), 'layout', { nativeEvent: { layout: { width: 300, height: 240 } } });
    expect(screen.getByTestId('wall-number-badge-0').props.r).toBeCloseTo(24, 9);
  });
  test('the selected wall is stroke 8 only with wallNumbers', async () => {
    const document = roomDocument(rectangle(4, 3), 2.7, []);
    const wallWidths = (screen: Awaited<ReturnType<typeof render>>) =>
      shapes(screen).filter((shape) => shape.type === 'RNSVGLine' && !shape.testID).slice(0, 4).map((shape) => shape.strokeWidth);
    const screen = await render(<FloorPlanCanvas document={document} wallNumbers selectedWall={1} />);
    expect(wallWidths(screen)).toEqual([5, 8, 5, 5]);
    await screen.rerender(<FloorPlanCanvas document={document} selectedWall={1} />);
    expect(wallWidths(screen)).toEqual([5, 5, 5, 5]);
  });
  test('the wall-start dot and arrow are drawn after the corners, on the wall start', async () => {
    const polygon: Vec2[] = [[0, 0], [4, 0.5], [4.2, 3], [1, 3.4]];
    const screen = await render(<FloorPlanCanvas document={roomDocument(polygon, 2.7, [])} wallStart={1} />);
    const order = shapes(screen).map((shape) => shape.testID);
    const lastCorner = Math.max(...[0, 1, 2, 3].map((i) => order.indexOf(`plan-corner-${i}`)));
    expect(order.indexOf('plan-wall-start')).toBeGreaterThan(lastCorner);
    expect(order.indexOf('plan-wall-start-arrow')).toBeGreaterThan(lastCorner);
    const dot = screen.getByTestId('plan-wall-start').props, corner = screen.getByTestId('plan-corner-1').props;
    expect([dot.cx, dot.cy]).toEqual([corner.cx, corner.cy]);
    await screen.rerender(<FloorPlanCanvas document={roomDocument(polygon, 2.7, [])} />);
    expect(screen.queryByTestId('plan-wall-start')).toBeNull();
  });
  test('the offset dimension ends at start + dir · offset + inwardNormal · 0.2 on a rotated plan; none for 0.01 m', async () => {
    const polygon: Vec2[] = [[0.4, 0], [4, 1.1], [3.3, 4], [0, 3.2]];
    const document = roomDocument(polygon, 2.7, []);
    const screen = await render(<FloorPlanCanvas document={document} offsetDimension={{ wallIndex: 1, offset: 1.2 }} />);
    // Project plan metres with the corners' own projection (scale and origin).
    const c0 = screen.getByTestId('plan-corner-0').props, c1 = screen.getByTestId('plan-corner-1').props;
    const scale = Math.hypot(c1.cx - c0.cx, c1.cy - c0.cy) / Math.hypot(polygon[1]![0] - polygon[0]![0], polygon[1]![1] - polygon[0]![1]);
    const project = ([x, z]: Vec2) => [c0.cx + (x - polygon[0]![0]) * scale, c0.cy + (z - polygon[0]![1]) * scale];
    const wall = wallsOf(polygon)[1]!;
    const end = project([wall.start[0] + wall.dir[0] * 1.2 + wall.inwardNormal[0] * 0.2, wall.start[1] + wall.dir[1] * 1.2 + wall.inwardNormal[1] * 0.2]);
    const line = screen.getByTestId('plan-offset-dimension').props;
    expect(line.x2).toBeCloseTo(end[0]!, 6);
    expect(line.y2).toBeCloseTo(end[1]!, 6);
    expect(textOf(screen.getByTestId('plan-offset-dimension-text'))).toBe(i18n.t('configurator.metres', { value: formatLength(1.2, i18n.language) }));
    await screen.rerender(<FloorPlanCanvas document={document} offsetDimension={{ wallIndex: 1, offset: 0.01 }} />);
    expect(screen.queryByTestId('plan-offset-dimension')).toBeNull();
  });
  test('highlightObjectIds give each listed object the copper stroke', async () => {
    const box = { id: 'a', category: 'storage', rawCategory: 'storage', width: 1, depth: 0.6, height: 1,
      position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: true, userCorrected: false };
    const objects = [box, { ...box, id: 'b' }, { ...box, id: 'c' }];
    const screen = await render(<FloorPlanCanvas document={roomDocument(rectangle(4, 3), 2.7, [])} objects={objects} highlightObjectIds={['a', 'c']} />);
    expect(['a', 'b', 'c'].map((id) => screen.getByTestId(`captured-footprint-${id}`).props.strokeWidth)).toEqual([4, 1, 4]);
  });
});

describe('P3-2f7e: zoomable preview, focus and the start label', () => {
  type Screen = Awaited<ReturnType<typeof render>>;
  const document = roomDocument(rectangle(4, 3), 2.7, [
    { id: 'door', type: 'DOOR', wallIndex: 0, width: 0.9, height: 2, offset: 1, sillHeight: 0, swing: 'INWARD_LEFT' },
  ]);
  const layout = (screen: Screen, width: number) =>
    fireEvent(screen.getByTestId('quick-preview'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width, height: width * 0.8 } } });
  const pinchTo = async (scale: number) => {
    const pinch = lastGesture('Pinch')!.handlers as Record<string, (event?: object) => void>;
    await act(() => { pinch.onStart!({ focalX: 180, focalY: 144 }); pinch.onUpdate!({ scale }); pinch.onFinalize!(); });
  };
  /** The camera (zoom and pan offset in screen points) read back from the plan's transform, for a canvas `width` points wide. */
  const camera = (screen: Screen, width = 360) => {
    const m = screen.getByTestId('plan-camera').props.matrix as number[];
    return { zoom: m[0]!, tx: (m[4]! - 300 * (1 - m[0]!)) * width / 600, ty: (m[5]! - 240 * (1 - m[3]!)) * width / 600 };
  };
  /** A two-finger pan of `dx` points (the user moving the view). */
  const panBy = async (dx: number) => {
    const pan = lastGestureWith('Pan', 'minPointers')!.handlers as Record<string, (event?: object) => void>;
    await act(() => { pan.onStart!({}); pan.onUpdate!({ translationX: dx, translationY: 0 }); pan.onFinalize!(); });
  };
  beforeEach(() => { resetGestures(); resetSharedValues(); });

  test('zoomable enables pinch and pan; without it they stay off (freeform on)', async () => {
    await render(<FloorPlanCanvas document={document} zoomable />);
    expect(lastGesture('Pinch')!.enabled).toEqual([true]);
    expect(lastGestureWith('Pan', 'minPointers')!.enabled).toEqual([true]);
    resetGestures();
    await render(<FloorPlanCanvas document={document} />);
    expect(lastGesture('Pinch')!.enabled).toEqual([false]);
    expect(lastGestureWith('Pan', 'minPointers')!.enabled).toEqual([false]);
  });
  test('the reset overlay appears after a camera change and resets it; the freeform button is unchanged', async () => {
    const screen = await render(<FloorPlanCanvas document={document} zoomable />);
    expect(screen.queryByTestId('plan-reset-view')).toBeNull();
    expect(screen.queryByText(i18n.t('configurator.resetView'))).toBeNull();
    await pinchTo(2);
    const reset = screen.getByTestId('plan-reset-view');
    expect(reset.props.accessibilityLabel).toBe(i18n.t('configurator.resetView'));
    await fireEvent.press(reset);
    expect(camera(screen)).toEqual({ zoom: 1, tx: 0, ty: 0 });
    expect(screen.queryByTestId('plan-reset-view')).toBeNull();
    const freeform = await render(<FloorPlanCanvas document={document} freeform />);
    expect(freeform.getByText(i18n.t('configurator.resetView'))).toBeTruthy();
    expect(freeform.queryByTestId('plan-reset-view')).toBeNull();
  });
  test('with zoomable, strokes and radii at a committed zoom of 2 are half those at 1; the plan without zoomable ignores zoom', async () => {
    const props = { document, wallNumbers: true, selectedWall: 0, wallStart: 0, highlightOpeningId: 'door', offsetDimension: { wallIndex: 0, offset: 1 } };
    const sized = (screen: Screen) => shapes(screen).map((shape) => [shape.strokeWidth, shape.r]);
    const screen = await render(<FloorPlanCanvas {...props} zoomable />);
    const atOne = sized(screen);
    await pinchTo(2);
    const atTwo = sized(screen);
    expect(atTwo).toHaveLength(atOne.length);
    atTwo.forEach(([stroke, r], i) => {
      if (typeof atOne[i]![0] === 'number') expect(stroke).toBeCloseTo((atOne[i]![0] as number) / 2, 9);
      if (typeof atOne[i]![1] === 'number') expect(r).toBeCloseTo((atOne[i]![1] as number) / 2, 9);
    });
    resetGestures();
    const plain = await render(<FloorPlanCanvas {...props} />);
    const before = shapes(plain);
    await pinchTo(2);
    expect(shapes(plain)).toEqual(before);
  });
  test('a focus token zooms onto its wall; a new nonce on the same wall refocuses; onLayout re-applies it', async () => {
    const onWall = jest.fn();
    const screen = await render(<FloorPlanCanvas document={document} zoomable focusWall={{ wall: 1, nonce: 1 }} onWall={onWall} />);
    expect(camera(screen).zoom).toBeGreaterThan(1);
    // The real width arrives: the focus is computed again, so a tap at the centre hits wall 2's midpoint.
    await layout(screen, 300);
    await act(() => (lastGesture('Tap')!.handlers.onEnd as (event: object, success: boolean) => void)({ x: 150, y: 120 }, true));
    expect(onWall).toHaveBeenLastCalledWith(1, expect.closeTo(1.5, 3), expect.any(Number));
    // The user moves away, the same token stays: nothing; a new nonce on the same wall: back on it.
    const focused = camera(screen, 300).tx;
    await panBy(40);
    const moved = camera(screen, 300).tx;
    expect(moved).not.toBeCloseTo(focused, 6);
    await screen.rerender(<FloorPlanCanvas document={document} zoomable focusWall={{ wall: 1, nonce: 1 }} onWall={onWall} />);
    expect(camera(screen, 300).tx).toBeCloseTo(moved, 6);
    await screen.rerender(<FloorPlanCanvas document={document} zoomable focusWall={{ wall: 1, nonce: 2 }} onWall={onWall} />);
    expect(camera(screen, 300).tx).toBeCloseTo(focused, 6);
  });
  test('a width change from 300 to 360 scales the pan offset by 1.2 once the user has moved', async () => {
    const screen = await render(<FloorPlanCanvas document={document} zoomable focusWall={{ wall: 1, nonce: 1 }} />);
    await layout(screen, 300);
    // A pinch ends following the focus.
    await pinchTo(1);
    const { tx, ty } = camera(screen, 300);
    expect(tx).not.toBe(0);
    await layout(screen, 360);
    expect(camera(screen, 360).tx).toBeCloseTo(tx * 1.2, 6);
    expect(camera(screen, 360).ty).toBeCloseTo(ty * 1.2, 6);
  });
  test('followFocus: a width change re-applies the focus until the user pinches; then it only rescales', async () => {
    const focusTx = (screen: Screen, width: number) => {
      const c0 = screen.getByTestId('plan-corner-0').props, c1 = screen.getByTestId('plan-corner-1').props;
      const projection = { origin: [c0.cx, c0.cy] as Vec2, pixelsPerMetre: (c1.cx - c0.cx) / 4 };
      return wallFocusCamera(wallsOf(rectangle(4, 3))[1]!, projection, { width, height: width * 0.8, viewBoxWidth: 600, viewBoxHeight: 480 }).offset[0];
    };
    const screen = await render(<FloorPlanCanvas document={document} zoomable focusWall={{ wall: 1, nonce: 1 }} />);
    await layout(screen, 300);
    expect(camera(screen, 300).tx).toBeCloseTo(focusTx(screen, 300), 6);
    // Still following the focus: the new width focuses again with the new projection.
    await layout(screen, 360);
    expect(camera(screen, 360).tx).toBeCloseTo(focusTx(screen, 360), 6);
    // A pinch ends it: the next width change rescales the offset instead.
    await pinchTo(1.5);
    const { tx, zoom } = camera(screen, 360);
    await layout(screen, 300);
    expect(camera(screen, 300).tx).toBeCloseTo(tx * 300 / 360, 6);
    // A re-focus would have reset the zoom to the focus zoom; the user's pinch zoom stays.
    expect(camera(screen, 300).zoom).toBeCloseTo(zoom, 9);
  });
  // Merge with main (AI-13c): the camera is React state, so the focus is applied at once instead of animated.
  test('the focus is applied at once, with no animation, with or without reduced motion', async () => {
    resetAnimationLog();
    const screen = await render(<FloorPlanCanvas document={document} zoomable focusWall={{ wall: 1, nonce: 1 }} />);
    expect(animationLog).toEqual([]);
    expect(camera(screen).zoom).toBeGreaterThan(1);
    setReducedMotion(true);
    try {
      const reduced = await render(<FloorPlanCanvas document={document} zoomable focusWall={{ wall: 1, nonce: 1 }} />);
      expect(animationLog).toEqual([]);
      expect(camera(reduced).zoom).toBeGreaterThan(1);
    } finally {
      setReducedMotion(false);
    }
  });
  test('a tap in the reset overlay corner is not a plan tap while the overlay shows', async () => {
    const onWall = jest.fn(), onMiss = jest.fn();
    await render(<FloorPlanCanvas document={document} zoomable onWall={onWall} onMiss={onMiss} />);
    const tap = () => act(() => (lastGesture('Tap')!.handlers.onEnd as (event: object, success: boolean) => void)({ x: 340, y: 20 }, true));
    // No overlay yet: the corner tap reaches the plan (it misses every wall there).
    await tap();
    expect(onWall.mock.calls.length + onMiss.mock.calls.length).toBe(1);
    await pinchTo(2);
    await tap();
    expect(onWall.mock.calls.length + onMiss.mock.calls.length).toBe(1);
  });
  test('"Başlangıç"/"Start" next to the start dot with wallNumbers and wallStart; none without wallNumbers', async () => {
    const textOf = (node: { props: Record<string, unknown> }) => (node.props.children as { props: { children: unknown } }).props.children;
    const big = roomDocument(rectangle(5, 4), 2.7, []);
    const screen = await render(<FloorPlanCanvas document={big} wallNumbers wallStart={0} />);
    expect(textOf(screen.getByTestId('plan-wall-start-label'))).toBe('Start');
    await act(() => i18n.changeLanguage('tr'));
    try {
      await screen.rerender(<FloorPlanCanvas document={big} wallNumbers wallStart={1} />);
      expect(textOf(screen.getByTestId('plan-wall-start-label'))).toBe('Başlangıç');
    } finally {
      await act(() => i18n.changeLanguage('en'));
    }
    await screen.rerender(<FloorPlanCanvas document={big} wallStart={0} />);
    expect(screen.queryByTestId('plan-wall-start-label')).toBeNull();
  });
  test('preferWall: a tap at a shared corner returns the preferred wall', async () => {
    const onWall = jest.fn();
    const screen = await render(<FloorPlanCanvas document={roomDocument(rectangle(4, 3), 2.7, [])} onWall={onWall} preferWall={3} />);
    // The corner (0, 0): wall 1 starts there and wall 4 ends there. Same screen mapping as the P3-2f §5.3 tap test.
    const c0 = screen.getByTestId('plan-corner-0').props;
    const tap = lastGesture('Tap')!.handlers.onEnd as (event: object, success: boolean) => void;
    await act(() => tap({ x: c0.cx * 360 / 600, y: c0.cy * 360 / 600 }, true));
    expect(onWall).toHaveBeenLastCalledWith(3, expect.closeTo(3, 6), expect.any(Number));
    expect(wallHitAtPoint(rectangle(4, 3), [0, 0], 0.2, 0)!.index).toBe(0);
    expect(wallHitAtPoint(rectangle(4, 3), [0, 0], 0.2, 3)).toEqual({ index: 3, along: 3 });
  });
});

describe('P3-2g-f §3: interior walls on the plan', () => {
  const fontSizeOf = (screen: Awaited<ReturnType<typeof render>>, id: string) => (screen.getByTestId(id).props.font as { fontSize: number }).fontSize;
  const color = (value: string) => ({ type: 0, payload: (processColor(value) as number) >>> 0 });
  const document = roomDocument(rectangle(4, 3), 2.7, []);
  const wall = { id: 'w-1', kind: 'WALL' as const, shape: 'RECT' as const, x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 };
  const column = { id: 'c-1', kind: 'COLUMN' as const, shape: 'RECT' as const, x: 0.5, z: 0.5, width: 0.3, depth: 0.3, rotationY: 0 };
  const testIds = (screen: Awaited<ReturnType<typeof render>>) => {
    const ids: string[] = [];
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (!node || typeof node !== 'object') return;
      const { props, children } = node as { props?: { testID?: string }; children?: unknown };
      if (props?.testID) ids.push(props.testID);
      walk(children);
    };
    walk(screen.toJSON());
    return ids;
  };

  test('a WALL is an ink 700 bar with a 1.5 pt ink 950 outline; a COLUMN is unchanged', async () => {
    const screen = await render(<FloorPlanCanvas document={document} structures={[wall, column]} />);
    const bar = screen.getByTestId('structure-footprint-w-1');
    expect(bar.props.fill).toEqual(color(colors.ink[700]));
    expect(bar.props.stroke).toEqual(color(colors.ink[950]));
    expect(bar.props.strokeWidth).toBeCloseTo(1.5 * 600 / 360, 9);
    const pillar = screen.getByTestId('structure-footprint-c-1');
    expect(pillar.props.fill).toEqual(color(colors.ink[950]));
    expect(pillar.props.strokeWidth).toBe(0);
    expect(screen.queryByTestId('structure-halo-w-1')).toBeNull();
    // Labels are opt-in.
    expect(screen.queryAllByTestId(/^structure-label-/)).toHaveLength(0);
  });
  test('the highlighted WALL gets the copper halo under its copper outline; a highlighted COLUMN keeps its outline only', async () => {
    const screen = await render(<FloorPlanCanvas document={document} structures={[wall, column]} highlightStructureId="w-1" />);
    const ids = testIds(screen);
    expect(ids.indexOf('structure-halo-w-1')).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf('structure-halo-w-1')).toBeLessThan(ids.indexOf('structure-footprint-w-1'));
    expect(screen.getByTestId('structure-halo-w-1').props.stroke).toEqual(color(colors.copper[100]));
    expect(screen.getByTestId('structure-halo-w-1').props.strokeWidth).toBe(14);
    expect(screen.getByTestId('structure-footprint-w-1').props.stroke).toEqual(color(colors.copper[600]));
    expect(screen.getByTestId('structure-footprint-w-1').props.strokeWidth).toBe(4);
    await screen.rerender(<FloorPlanCanvas document={document} structures={[wall, column]} highlightStructureId="c-1" />);
    expect(screen.queryByTestId('structure-halo-c-1')).toBeNull();
    expect(screen.queryByTestId('structure-halo-w-1')).toBeNull();
    expect(screen.getByTestId('structure-footprint-c-1').props.stroke).toEqual(color(colors.copper[600]));
    expect(screen.getByTestId('structure-footprint-c-1').props.strokeWidth).toBe(4);
  });
  test('"İn" labels: on WALLs only, a fixed 13 pt size, drawn after the openings', async () => {
    const opening = { id: 'so', structureId: 'w-1', type: 'DOOR' as const, width: 0.8, height: 2, sillHeight: 0, offset: 0.6, swing: 'NONE' as const };
    const screen = await render(<FloorPlanCanvas document={document} structures={[wall, column]} structureOpenings={[opening]}
      structureLabels={{ 'w-1': 'İ1', 'c-1': 'X' }} highlightStructureId="w-1" />);
    expect(screen.getByTestId('structure-label-w-1').props.children.props.children).toBe('İ1');
    expect(screen.queryByTestId('structure-label-c-1')).toBeNull();
    expect(fontSizeOf(screen, 'structure-label-w-1')).toBeCloseTo(13 * 600 / 360, 9);
    const ids = testIds(screen);
    expect(ids.indexOf('structure-label-w-1')).toBeGreaterThan(ids.indexOf('structure-opening-so'));
  });
  test('P3-2g-g C1: a selected interior opening gets the copper halo and a copper stroke 2 wider; its host is lightly highlighted', async () => {
    const opening = { id: 'so', structureId: 'w-1', type: 'DOOR' as const, width: 0.8, height: 2, sillHeight: 0, offset: 0.6, swing: 'NONE' as const };
    const thick = { ...wall, id: 'w-2', z: 2.5, depth: 0.32 };
    const other = { ...opening, id: 'so-2', structureId: 'w-2', type: 'WINDOW' as const };
    const props = { document, structures: [wall, column, thick], structureOpenings: [opening, other] };
    const screen = await render(<FloorPlanCanvas {...props} />);
    expect(screen.queryByTestId('floor-plan-structure-opening-selected')).toBeNull();
    expect(screen.getByTestId('structure-opening-so').props.stroke).toEqual(color(colors.copper[500]));
    await screen.rerender(<FloorPlanCanvas {...props} highlightStructureOpeningId="so" />);
    const halo = screen.getByTestId('floor-plan-structure-opening-selected');
    expect(halo.props.stroke).toEqual(color(colors.copper[100]));
    // At least the 14 pt halo; 3 pt beyond the white gap (the wall depth + 2 pt) on each side.
    const thinHalo = Number(halo.props.strokeWidth);
    expect(thinHalo).toBeGreaterThanOrEqual(14);
    const ids = testIds(screen);
    expect(ids.indexOf('floor-plan-structure-opening-selected')).toBeLessThan(ids.indexOf('structure-opening-so'));
    expect(screen.getByTestId('structure-opening-so').props.stroke).toEqual(color(colors.copper[600]));
    expect(screen.getByTestId('structure-opening-so').props.strokeWidth).toBe(4);
    // The host: the halo under it, its outline unchanged; another wall's opening is untouched.
    expect(screen.getByTestId('structure-halo-w-1')).toBeTruthy();
    expect(screen.getByTestId('structure-footprint-w-1').props.stroke).toEqual(color(colors.ink[950]));
    expect(screen.queryByTestId('structure-halo-w-2')).toBeNull();
    expect(screen.getByTestId('structure-opening-so-2').props.strokeWidth).toBe(5);
    // On a 0.32 m wall the halo stays 3 pt wider than the white gap on each side.
    await screen.rerender(<FloorPlanCanvas {...props} highlightStructureOpeningId="so-2" />);
    const thickHalo = Number(screen.getByTestId('floor-plan-structure-opening-selected').props.strokeWidth);
    expect(thickHalo - thinHalo).toBeCloseTo(((0.32 - 0.1) / 0.1) * (thinHalo - 8), 6);
    expect(screen.getByTestId('structure-opening-so-2').props.strokeWidth).toBe(7);
    expect(screen.getByTestId('structure-halo-w-2')).toBeTruthy();
    expect(screen.queryByTestId('structure-halo-w-1')).toBeNull();
  });
});

test('P3-2g §6.3: structure openings are drawn after the structure footprints, on their host, with an arc only for a known swing', async () => {
  const document = roomDocument(rectangle(4, 3), 2.7, []);
  const host = { id: 'w-0', kind: 'WALL' as const, shape: 'RECT' as const, x: 1.5, z: 1.5, width: 3, depth: 0.1, rotationY: 0 };
  const structureOpenings = [
    { id: 'so-0', structureId: 'w-0', type: 'DOOR' as const, width: 0.9, height: 2.1, sillHeight: 0, offset: 0.5, swing: 'NONE' as const },
    { id: 'so-1', structureId: 'w-0', type: 'OPENING' as const, width: 1, height: 2.1, sillHeight: 0, offset: 1.8, swing: 'NONE' as const },
    { id: 'orphan', structureId: 'w-9', type: 'DOOR' as const, width: 0.9, height: 2.1, sillHeight: 0, offset: 0, swing: 'NONE' as const },
  ];
  const screen = await render(<FloorPlanCanvas document={document} structures={[host]} structureOpenings={structureOpenings} />);
  const ids: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== 'object') return;
    const { props, children } = node as { props?: { testID?: string }; children?: unknown };
    if (props?.testID) ids.push(props.testID);
    walk(children);
  };
  walk(screen.toJSON());
  const footprint = ids.indexOf('structure-footprint-w-0');
  expect(footprint).toBeGreaterThanOrEqual(0);
  expect(ids.indexOf('structure-opening-so-0')).toBeGreaterThan(footprint);
  expect(ids.indexOf('structure-opening-so-1')).toBeGreaterThan(footprint);
  // Without its host an opening is not drawn.
  expect(screen.queryByTestId('structure-opening-orphan')).toBeNull();
  expect(screen.getByTestId('structure-opening-so-1').props.strokeDasharray).toEqual(['6', '4']);
  expect(screen.queryAllByTestId(/^structure-opening-/)).toHaveLength(2);
  // Opt-in: without the prop nothing is drawn.
  await screen.rerender(<FloorPlanCanvas document={document} structures={[host]} />);
  expect(screen.queryAllByTestId(/^structure-opening-/)).toHaveLength(0);
});

describe('P3-2f8a: the selected wall keeps its openings readable', () => {
  const paint = (color: string) => ({ type: 0, payload: (processColor(color) as number) >>> 0 });
  type Screen = Awaited<ReturnType<typeof render>>;
  /** The wall bodies: the lines without a testID in a plan without openings. */
  const wallLines = (screen: Screen) => shapes(screen).filter((shape) => shape.type === 'RNSVGLine' && !shape.testID);
  const plain = roomDocument(rectangle(4, 3), 2.7, []);

  test('the halo comes before every wall body; the selected body is dark ink 8 over a copper[100] halo 14', async () => {
    const screen = await render(<FloorPlanCanvas document={plain} wallNumbers selectedWall={1} />);
    const order = shapes(screen);
    const halo = order.findIndex((shape) => shape.testID === 'plan-selected-wall-halo');
    const firstWall = order.findIndex((shape) => shape.type === 'RNSVGLine' && !shape.testID);
    expect(halo).toBeGreaterThanOrEqual(0);
    expect(halo).toBeLessThan(firstWall);
    expect(screen.getAllByTestId('plan-selected-wall-halo')).toHaveLength(1);
    const haloProps = screen.getByTestId('plan-selected-wall-halo').props;
    expect(haloProps.stroke).toEqual(paint(colors.copper[100]));
    expect(haloProps.strokeWidth).toBe(14);
    expect(haloProps.strokeLinecap).toBe(1);
    // On wall 2's line.
    const wall = wallLines(screen)[1]!;
    expect([haloProps.x1, haloProps.y1, haloProps.x2, haloProps.y2]).toEqual([wall.x1, wall.y1, wall.x2, wall.y2]);
    expect(wallLines(screen).map((line) => [line.stroke, line.strokeWidth])).toEqual([
      [paint(colors.ink[950]), 5], [paint(colors.ink[950]), 8], [paint(colors.ink[950]), 5], [paint(colors.ink[950]), 5],
    ]);
  });
  test('a danger selected wall stays red with no halo; no halo without wallNumbers', async () => {
    const screen = await render(<FloorPlanCanvas document={plain} wallNumbers selectedWall={1} invalidEdges={[1]} />);
    expect(screen.queryByTestId('plan-selected-wall-halo')).toBeNull();
    expect(wallLines(screen)[1]!.stroke).toEqual(paint(colors.danger));
    await screen.rerender(<FloorPlanCanvas document={plain} selectedWall={1} />);
    expect(screen.queryByTestId('plan-selected-wall-halo')).toBeNull();
    // Without wallNumbers the selected wall stays copper 5 (the callers of P3-2f6a's snapshots).
    expect([wallLines(screen)[1]!.stroke, wallLines(screen)[1]!.strokeWidth]).toEqual([paint(colors.copper[600]), 5]);
  });
  test('the highlighted window, door and passage keep their type, 2 wider in copper[600]; the others stay 5/2/2', async () => {
    const document = roomDocument(rectangle(6, 3), 2.7, [
      { id: 'window', type: 'WINDOW', wallIndex: 0, width: 1, height: 1.2, offset: 0.2, sillHeight: 0.9, swing: 'NONE' },
      { id: 'door', type: 'DOOR', wallIndex: 0, width: 0.9, height: 2, offset: 2, sillHeight: 0, swing: 'INWARD_LEFT' },
      { id: 'passage', type: 'OPENING', wallIndex: 0, width: 1, height: 2, offset: 4, sillHeight: 0, swing: 'NONE' },
    ]);
    const stroke = (screen: Screen, id: string) => {
      const props = screen.getByTestId(`opening-stroke-${id}`).props;
      return [props.stroke, props.strokeWidth, props.strokeDasharray];
    };
    const screen = await render(<FloorPlanCanvas document={document} wallNumbers selectedWall={0} />);
    expect(['window', 'door', 'passage'].map((id) => stroke(screen, id))).toEqual([
      [paint(colors.copper[500]), 5, undefined], [paint(colors.copper[500]), 2, undefined], [paint(colors.copper[500]), 2, ['6', '4']],
    ]);
    const widths: Record<string, number> = { window: 7, door: 4, passage: 4 };
    for (const id of ['window', 'door', 'passage']) {
      await screen.rerender(<FloorPlanCanvas document={document} wallNumbers selectedWall={0} highlightOpeningId={id} />);
      expect(stroke(screen, id)).toEqual([paint(colors.copper[600]), widths[id], id === 'passage' ? ['6', '4'] : undefined]);
    }
  });
  test('zoomable at a committed zoom of 2: halo 7, body 4', async () => {
    resetGestures();
    const screen = await render(<FloorPlanCanvas document={plain} wallNumbers selectedWall={0} zoomable />);
    const pinch = lastGesture('Pinch')!.handlers as Record<string, (event?: object) => void>;
    await act(() => { pinch.onStart!({ focalX: 180, focalY: 144 }); pinch.onUpdate!({ scale: 2 }); pinch.onFinalize!(); });
    expect(screen.getByTestId('plan-selected-wall-halo').props.strokeWidth).toBe(7);
    expect(wallLines(screen)[0]!.strokeWidth).toBe(4);
  });
});

describe('P3-2f8b: labels and screen-sized drawings at any zoom and width', () => {
  type Screen = Awaited<ReturnType<typeof render>>;
  const W = 600;
  const document = roomDocument(rectangle(4, 3), 2.7, []);
  const layout = (screen: Screen, width: number) =>
    fireEvent(screen.getByTestId('quick-preview'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width, height: width * 0.8 } } });
  const pinchTo = async (scale: number) => {
    const pinch = lastGesture('Pinch')!.handlers as Record<string, (event?: object) => void>;
    await act(() => { pinch.onStart!({ focalX: 180, focalY: 144 }); pinch.onUpdate!({ scale }); pinch.onFinalize!(); });
  };
  const fontSizeOf = (screen: Screen, id: string) => (screen.getByTestId(id).props.font as { fontSize: number }).fontSize;
  beforeEach(() => { resetGestures(); resetSharedValues(); resetAnimatedProps(); });

  test('the label font size is a plain prop, 14 pt in SVG units, and follows a new layout width', async () => {
    const screen = await render(<FloorPlanCanvas document={document} zoomable />);
    expect(fontSizeOf(screen, 'wall-label-0')).toBeCloseTo(14 * W / 360, 9);
    await layout(screen, 262);
    expect(fontSizeOf(screen, 'wall-label-0')).toBeCloseTo(14 * W / 262, 9);
  });
  // Merge with main (AI-13c): the labels are drawn from the React camera, so the plan's zoom divides their font size in SVG units
  // (the camera group scales it back to 14 pt on screen), and they are laid out again on every camera change.
  test('after a pinch to 4 the label font size in SVG units is 1/4, so it stays 14 pt on screen; after reset it is back', async () => {
    const screen = await render(<FloorPlanCanvas document={document} zoomable />);
    const atOne = fontSizeOf(screen, 'wall-label-0');
    expect(atOne).toBeCloseTo(14 * W / 360, 9);
    await pinchTo(4);
    const matrix = screen.getByTestId('plan-camera').props.matrix as number[];
    expect(matrix[0]).toBe(4);
    expect(fontSizeOf(screen, 'wall-label-0')).toBeCloseTo(atOne / 4, 9);
    expect(fontSizeOf(screen, 'wall-label-0') * matrix[0]! * 360 / W).toBeCloseTo(14, 9);
    await fireEvent.press(screen.getByTestId('plan-reset-view'));
    expect(fontSizeOf(screen, 'wall-label-0')).toBeCloseTo(atOne, 9);
  });
  test('after a pinch to 2: raised, object, structure, ceiling and interior-opening strokes, dashes and the raised label are halved', async () => {
    const box = { id: 'hidden', category: 'storage', rawCategory: 'storage', width: 1, depth: 0.6, height: 1,
      position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: false, userCorrected: false };
    const structure = { id: 's-0', kind: 'WALL' as const, shape: 'RECT' as const, x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 };
    const passage = { id: 'so-0', structureId: 's-0', type: 'OPENING' as const, width: 0.8, height: 2, sillHeight: 0, offset: 0.5, swing: 'NONE' as const };
    const props = {
      document: roomDocument(rectangle(4, 3), 2.7, [{ id: 'p', type: 'OPENING', wallIndex: 0, width: 1, height: 2, offset: 1, sillHeight: 0, swing: 'NONE' }]),
      objects: [box], highlightObjectId: 'hidden', structures: [structure], highlightStructureId: 's-0', structureOpenings: [passage],
      ceilingAreas: [{ id: 'c-0', x: 1, z: 1, width: 1, depth: 1, elevation: 0.3 }],
      raisedAreas: [{ id: 'r-0', x: 2.5, z: 2, width: 1, depth: 0.8, elevation: 0.4 }],
    };
    const ids = ['raised-footprint-r-0', 'captured-footprint-hidden', 'structure-footprint-s-0', 'ceiling-footprint-c-0', 'structure-opening-so-0', 'opening-stroke-p'];
    const read = (screen: Screen) => ({
      strokes: ids.map((id) => screen.getByTestId(id).props.strokeWidth as number),
      dashes: ids.map((id) => (screen.getByTestId(id).props.strokeDasharray as string[] | undefined)?.map(Number)),
      label: fontSizeOf(screen, 'raised-label-r-0'),
    });
    const screen = await render(<FloorPlanCanvas {...props} zoomable />);
    const atOne = read(screen);
    expect(atOne.dashes.filter(Boolean)).toEqual([[6, 4], [6, 4], [6, 4], [6, 4]]);
    await pinchTo(2);
    const atTwo = read(screen);
    atTwo.strokes.forEach((stroke, i) => expect(stroke).toBeCloseTo(atOne.strokes[i]! / 2, 9));
    expect(atTwo.dashes).toEqual(atOne.dashes.map((dash) => dash?.map((value) => value / 2)));
    expect(atTwo.label).toBeCloseTo(atOne.label / 2, 9);
  });
});

describe('P3-2f8c: span handles on the zoomable plan', () => {
  type Screen = Awaited<ReturnType<typeof render>>;
  type Touch = { id: number; x: number; y: number };
  type Handlers = Record<string, (...args: unknown[]) => void>;
  const document = roomDocument(rectangle(4, 3), 2.7, []);
  const handlePan = () => lastGestureWith('Pan', 'manualActivation')!;
  const on = () => handlePan().handlers as unknown as Handlers;
  const touches = (all: Touch[], changed: Touch[] = all.slice(-1)) => ({ numberOfTouches: all.length, allTouches: all, changedTouches: changed });
  /** Wall 1 (0,0)–(4,0) at zoom 1 on the 360 pt placeholder canvas: screen points of `along` metres, `inward` pt into the room. */
  const geometry = (screen: Screen) => {
    const c0 = screen.getByTestId('plan-corner-0').props, c1 = screen.getByTestId('plan-corner-1').props;
    const scale = (c1.cx - c0.cx) / 4;
    const pointsPerMetre = scale * 360 / 600;
    return { pointsPerMetre, at: (along: number, inward = 0): Touch => ({ id: 1, x: (c0.cx + along * scale) * 0.6, y: c0.cy * 0.6 + inward }) };
  };
  const renderHandles = async (props: Partial<Parameters<typeof FloorPlanCanvas>[0]> = {}) => {
    const onDrag = jest.fn();
    const screen = await render(<FloorPlanCanvas document={document} zoomable spanHandles={{ wallIndex: 0, offset: 1, width: 1, onDrag }} {...props} />);
    return { screen, onDrag, ...geometry(screen) };
  };
  /** Touch down at `from`, move it to `to` (activating past 6 pt) and run onStart. */
  const startDrag = async (from: Touch, to: Touch) => {
    const manager = fakeStateManager();
    await act(() => {
      on().onTouchesDown!(touches([from]), manager);
      on().onTouchesMove!(touches([to]), manager);
      on().onStart!();
    });
    return manager;
  };
  const moveTo = (touch: Touch, manager = fakeStateManager()) => act(() => { on().onTouchesMove!(touches([touch]), manager); on().onUpdate!({}); });
  beforeEach(() => { resetGestures(); resetSharedValues(); });
  afterEach(() => { setDeferScheduleOnRN(false); });

  test('both bars render across the wall at offset and offset + width', async () => {
    const { screen, at } = await renderHandles();
    for (const [id, along] of [['plan-span-handle-start', 1], ['plan-span-handle-end', 2]] as const) {
      const bar = screen.getByTestId(id).props;
      const point = at(along);
      expect(((bar.x1 + bar.x2) / 2) * 0.6).toBeCloseTo(point.x, 9);
      expect(((bar.y1 + bar.y2) / 2) * 0.6).toBeCloseTo(point.y, 9);
      // Across the wall (wall 1 runs along x): 28 pt long, 4 pt wide.
      expect(bar.x1).toBeCloseTo(bar.x2, 9);
      expect(Math.abs(bar.y2 - bar.y1) * 0.6).toBeCloseTo(28, 9);
      expect(bar.strokeWidth * 0.6).toBeCloseTo(4, 9);
    }
    expect(handlePan().enabled).toEqual([true]);
  });
  test('a touch near a bar activates after a 6 pt move; a far touch fails; a second touch before activation fails', async () => {
    const { at } = await renderHandles();
    const near = fakeStateManager();
    on().onTouchesDown!(touches([at(2, 10)]), near);
    expect(near.fail).not.toHaveBeenCalled();
    on().onTouchesMove!(touches([at(2, 15)]), near);
    expect(near.activate).not.toHaveBeenCalled();
    on().onTouchesMove!(touches([at(2, 16)]), near);
    expect(near.activate).toHaveBeenCalledTimes(1);
    await act(() => on().onFinalize!());
    const far = fakeStateManager();
    on().onTouchesDown!(touches([at(3.2, 40)]), far);
    expect(far.fail).toHaveBeenCalled();
    // Two fingers at once, or a second one before the 6 pt move: the plan keeps pinch and pan.
    const both = fakeStateManager();
    on().onTouchesDown!(touches([at(1), { ...at(2), id: 2 }]), both);
    expect(both.fail).toHaveBeenCalled();
    const second = fakeStateManager();
    on().onTouchesDown!(touches([at(1)]), second);
    on().onTouchesDown!(touches([at(1), { ...at(3), id: 2 }]), second);
    expect(second.fail).toHaveBeenCalled();
    const secondMove = fakeStateManager();
    on().onTouchesDown!(touches([at(1)]), secondMove);
    on().onTouchesMove!(touches([at(1), { ...at(3), id: 2 }]), secondMove);
    expect(secondMove.fail).toHaveBeenCalled();
    expect(secondMove.activate).not.toHaveBeenCalled();
  });
  test('a second touch after activation is ignored and the drag follows the first pointer', async () => {
    const { at, pointsPerMetre, onDrag } = await renderHandles();
    const manager = await startDrag(at(2), at(2.1));
    await act(() => on().onTouchesDown!(touches([at(2.1), { ...at(0.5), id: 2 }]), manager));
    expect(manager.fail).not.toHaveBeenCalled();
    // The second finger moves far; the first moves to 2.5 m.
    await act(() => { on().onTouchesMove!(touches([at(2.5), { ...at(0.5, 50), id: 2 }]), manager); on().onUpdate!({}); });
    expect(onDrag).toHaveBeenLastCalledWith('end', expect.closeTo(2.5, 6), expect.closeTo(1 / pointsPerMetre, 9));
  });
  test('the plan composes Race(handle pan, Simultaneous(tap, pinch, two-finger pan))', async () => {
    await renderHandles();
    const race = lastGesture('Race')!;
    expect(race.children!.map((child) => child.kind)).toEqual(['Pan', 'Simultaneous']);
    expect(race.children![0]).toBe(handlePan());
    const simultaneous = race.children![1]!;
    expect(simultaneous.children!.map((child) => child.kind)).toEqual(['Tap', 'Pinch', 'Pan']);
    expect(simultaneous.children![2]).toBe(lastGestureWith('Pan', 'minPointers'));
  });
  test('activate then finalize without onStart (cancelled before it started) emits nothing', async () => {
    const { screen, at, onDrag } = await renderHandles();
    const manager = fakeStateManager();
    await act(() => {
      on().onTouchesDown!(touches([at(2)]), manager);
      on().onTouchesMove!(touches([at(2.5)]), manager);
    });
    expect(manager.activate).toHaveBeenCalled();
    // Activation alone is not a drag yet: an update does nothing either.
    await act(() => { on().onUpdate!({}); on().onFinalize!(); });
    expect(onDrag).not.toHaveBeenCalled();
    expect(screen.getByTestId('plan-span-handle-end').props.strokeWidth * 0.6).toBeCloseTo(4, 9);
  });
  test('the tracked pointer lifting ends the drag; another pointer lifting does not', async () => {
    const { at } = await renderHandles();
    const manager = await startDrag(at(2), at(2.3));
    await act(() => on().onTouchesUp!(touches([at(2.3)], [{ ...at(0.5), id: 2 }]), manager));
    expect(manager.end).not.toHaveBeenCalled();
    await act(() => on().onTouchesUp!({ numberOfTouches: 0, allTouches: [], changedTouches: [at(2.3)] }, manager));
    expect(manager.end).toHaveBeenCalledTimes(1);
    // RNGH then finalizes the ended gesture.
    await act(() => on().onFinalize!());
    // Lifting before the drag started fails the handle pan instead.
    const early = fakeStateManager();
    on().onTouchesDown!(touches([at(2)]), early);
    on().onTouchesUp!({ numberOfTouches: 0, allTouches: [], changedTouches: [at(2)] }, early);
    expect(early.fail).toHaveBeenCalled();
    expect(early.end).not.toHaveBeenCalled();
  });
  test('two updates inside the same centimetre give one onDrag', async () => {
    const { at, onDrag } = await renderHandles();
    await startDrag(at(2), at(2.3));
    await moveTo(at(2.301));
    await moveTo(at(2.303));
    expect(onDrag).toHaveBeenCalledTimes(1);
    await moveTo(at(2.32));
    expect(onDrag).toHaveBeenCalledTimes(2);
  });
  test('three updates while one call is pending deliver only the latest', async () => {
    const { at, onDrag } = await renderHandles();
    setDeferScheduleOnRN(true);
    await startDrag(at(2), at(2.3));
    await moveTo(at(2.4));
    await moveTo(at(2.5));
    await moveTo(at(2.6));
    expect(onDrag).not.toHaveBeenCalled();
    await act(() => flushScheduledOnRN());
    expect(onDrag).toHaveBeenCalledTimes(1);
    expect(onDrag).toHaveBeenLastCalledWith('end', expect.closeTo(2.6, 6), expect.any(Number));
    // The next update schedules again.
    await moveTo(at(2.7));
    await act(() => flushScheduledOnRN());
    expect(onDrag).toHaveBeenCalledTimes(2);
  });
  test('onFinalize after a cancel emits the last value once', async () => {
    const { at, onDrag } = await renderHandles();
    await startDrag(at(1), at(0.6));
    await moveTo(at(0.4));
    onDrag.mockClear();
    await act(() => on().onFinalize!());
    expect(onDrag).toHaveBeenCalledTimes(1);
    expect(onDrag).toHaveBeenCalledWith('start', expect.closeTo(0.4, 6), expect.any(Number));
    // Finalized: a later update does nothing.
    await act(() => on().onUpdate!({}));
    expect(onDrag).toHaveBeenCalledTimes(1);
  });
  test('grab offset: a touch 15 pt beside the end bar does not move it until the finger moves', async () => {
    const { at, pointsPerMetre, onDrag } = await renderHandles();
    const beside = at(2 + 15 / pointsPerMetre);
    const manager = fakeStateManager();
    await act(() => { on().onTouchesDown!(touches([beside]), manager); on().onStart!(); on().onUpdate!({}); });
    expect(onDrag.mock.calls.every(([, along]) => Math.abs((along as number) - 2) < 1e-9)).toBe(true);
    // 0.5 m further: the end moves by 0.5 m, not to the finger.
    await moveTo({ ...beside, x: beside.x + 0.5 * pointsPerMetre }, manager);
    expect(onDrag).toHaveBeenLastCalledWith('end', expect.closeTo(2.5, 6), expect.any(Number));
  });
  test('the body drag moves the start edge by the finger, clamped to wall length − width', async () => {
    const onDrag = jest.fn();
    const { at } = await renderHandles({ spanHandles: { wallIndex: 0, offset: 0.5, width: 3, onDrag } });
    await startDrag(at(2), at(2.2));
    expect(onDrag).not.toHaveBeenCalled();
    await moveTo(at(2.3));
    expect(onDrag).toHaveBeenLastCalledWith('body', expect.closeTo(0.8, 6), expect.any(Number));
    // 4 m − 3 m: the body stops at offset 1.
    await moveTo(at(3.5));
    expect(onDrag).toHaveBeenLastCalledWith('body', expect.closeTo(1, 6), expect.any(Number));
  });
  test('the dragged bar is 6 pt after onStart and 4 pt after onFinalize', async () => {
    const { screen, at } = await renderHandles();
    const width = () => screen.getByTestId('plan-span-handle-end').props.strokeWidth * 0.6;
    await startDrag(at(2), at(2.1));
    expect(width()).toBeCloseTo(6, 9);
    expect(screen.getByTestId('plan-span-handle-start').props.strokeWidth * 0.6).toBeCloseTo(4, 9);
    await act(() => on().onFinalize!());
    expect(width()).toBeCloseTo(4, 9);
  });
  test('without zoomable the handle pan is off and no bars are drawn', async () => {
    const screen = await render(<FloorPlanCanvas document={document} spanHandles={{ wallIndex: 0, offset: 1, width: 1, onDrag: jest.fn() }} />);
    expect(handlePan().enabled).toEqual([false]);
    expect(screen.queryByTestId('plan-span-handle-start')).toBeNull();
    expect(screen.queryByTestId('plan-span-handle-end')).toBeNull();
  });
  test('no handles on a wall shorter than 0.30 m, or for a half-typed span', async () => {
    // Wall 4 runs from (0.25, 3) to (0, 3): 0.25 m.
    const short = roomDocument([[0, 0], [4, 0], [4, 3], [0.25, 3], [0, 3]], 2.7, []);
    const screen = await render(<FloorPlanCanvas document={short} zoomable spanHandles={{ wallIndex: 3, offset: 0, width: 0.25, onDrag: jest.fn() }} />);
    expect(screen.queryByTestId('plan-span-handle-start')).toBeNull();
    expect(handlePan().enabled).toEqual([false]);
    await screen.rerender(<FloorPlanCanvas document={document} zoomable spanHandles={{ wallIndex: 0, offset: 1, width: Number.NaN, onDrag: jest.fn() }} />);
    expect(screen.queryByTestId('plan-span-handle-start')).toBeNull();
  });
  test('the hit test excludes the reset corner only while the overlay shows', async () => {
    const hit = jest.spyOn(canvasTransform, 'spanHandleHit');
    try {
      const { at } = await renderHandles();
      on().onTouchesDown!(touches([at(2)]), fakeStateManager());
      expect(hit.mock.calls.at(-1)![5]).toBe(0);
      await act(() => on().onFinalize!());
      const pinch = lastGesture('Pinch')!.handlers as Record<string, (event?: object) => void>;
      await act(() => { pinch.onStart!({ focalX: 180, focalY: 144 }); pinch.onUpdate!({ scale: 2 }); pinch.onFinalize!(); });
      expect(handlePan().enabled).toEqual([true]);
      on().onTouchesDown!(touches([{ id: 1, x: 340, y: 20 }]), fakeStateManager());
      expect(hit.mock.calls.at(-1)![5]).toBe(48);
    } finally {
      hit.mockRestore();
    }
  });
});

test('draws detector suggestions unfilled with a copper[600] 2 px 4 3 dash, apart from hidden objects and the 4 px selection', async () => {
  const document = roomDocument(rectangle(4, 3), 2.7, []);
  const box = { id: 'object-0', category: 'decor.plant', source: 'DETECTOR' as const, width: 0.5, depth: 0.5, height: 0.8,
    position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: true, userCorrected: false };
  const objects = [box, { ...box, id: 'object-1' }, { ...box, id: 'object-2', visible: false }];
  const screen = await render(<FloorPlanCanvas document={document} objects={objects} suggestedObjectIds={['object-0']} highlightObjectId="object-2" />);
  const suggested = screen.getByTestId('captured-footprint-object-0');
  expect(suggested.props.strokeDasharray).toEqual(['4', '3']);
  expect(suggested.props.strokeWidth).toBe(2);
  expect(suggested.props.fill).toBeNull();
  expect(suggested.props.stroke).toEqual({ type: 0, payload: (processColor(colors.copper[600]) as number) >>> 0 });
  expect(screen.getByTestId('captured-footprint-object-2').props.strokeWidth).toBe(4);
  expect(screen.getByTestId('captured-footprint-object-1').props.strokeDasharray).toBeUndefined();
  expect(screen.getByTestId('captured-footprint-object-2').props.strokeDasharray).toEqual(['6', '4']);
});

test('a highlighted wall item also gets a 6 px segment along its width; floor items do not', async () => {
  const document = roomDocument(rectangle(4, 3), 2.7, []);
  const box = { id: 'wall-item', category: 'climate.radiator', width: 1, depth: 0.1, height: 0.5,
    position: { x: 2, y: 0.5, z: 0 }, rotationY: 0, visible: true, userCorrected: false, anchor: 'WALL' as const };
  const floorBox = { ...box, id: 'floor-item', anchor: 'FLOOR' as const };
  const screen = await render(<FloorPlanCanvas document={document} objects={[box, floorBox]} highlightObjectId="wall-item" />);
  const segment = screen.getByTestId('captured-wall-highlight-wall-item');
  expect(segment.props.strokeWidth).toBe(6);
  expect(Number(segment.props.x2) - Number(segment.props.x1)).toBeGreaterThan(0);
  expect(segment.props.y1).toBe(segment.props.y2);
  await screen.rerender(<FloorPlanCanvas document={document} objects={[box, floorBox]} highlightObjectId="floor-item" />);
  expect(screen.queryByTestId('captured-wall-highlight-wall-item')).toBeNull();
  expect(screen.queryByTestId('captured-wall-highlight-floor-item')).toBeNull();
});

test('draws numbered dots for the focused surface-lane row at their room-local positions', async () => {
  const document = roomDocument(rectangle(4, 3), 2.7, []);
  const screen = await render(<FloorPlanCanvas document={document} surfaceMarkers={[{ n: 1, x: 1, z: 1 }, { n: 3, x: 2, z: 2 }]} />);
  expect(screen.getByTestId('plan-surface-marker-1')).toBeTruthy();
  expect(screen.getByTestId('plan-surface-marker-3')).toBeTruthy();
  expect(screen.queryByTestId('plan-surface-marker-2')).toBeNull();
  await screen.rerender(<FloorPlanCanvas document={document} />);
  expect(screen.queryByTestId('plan-surface-marker-1')).toBeNull();
});

test('item marks keep their screen size, tap in a 44 pt circle with the nearest winning, and walk through stacked ones', async () => {
  resetGestures();
  const document = roomDocument(rectangle(4, 3), 2.7, []);
  const onMarkPress = jest.fn();
  const marks = [{ n: 4, x: 2, z: 1.5 }, { n: 5, x: 2, z: 1.5 }, { n: 6, x: 3, z: 1.5, area: [[2.5, 1], [3.5, 1], [3.5, 2], [2.5, 2]] as Vec2[] }];
  const screen = await render(<FloorPlanCanvas document={document} wallNumbers wallLabelPrefix="W" zoomable marks={marks} onMarkPress={onMarkPress} />);
  expect(screen.getByTestId('plan-mark-4')).toBeTruthy();
  // 11 pt on a 360 pt wide canvas.
  expect(screen.getByTestId('plan-mark-dot-4').props.r).toBeCloseTo(11 * 600 / 360, 9);
  expect(screen.getByTestId('wall-number-0').props.children.props.children).toBe('W1');
  expect(markAt(marks, [2.1, 1.5], 0.3, 0.05)).toBe(4);
  expect(markAt(marks.map((mark) => ({ ...mark, selected: mark.n === 4 })), [2, 1.5], 0.3, 0.05)).toBe(5);
  expect(markAt(marks, [2.8, 1.5], 0.5, 0.05)).toBe(6);
  // Outside every circle, the footprint still counts.
  expect(markAt(marks, [3.4, 1.9], 0.1, 0.05)).toBe(6);
  expect(markAt(marks, [0.2, 0.2], 0.1, 0.05)).toBeUndefined();
});
