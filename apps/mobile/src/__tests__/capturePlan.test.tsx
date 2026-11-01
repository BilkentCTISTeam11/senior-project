import { act, fireEvent, render } from '@testing-library/react-native';
import { wallsOf } from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { processColor } from 'react-native';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { formatLength, roomDocument, rectangle, wallHitAtPoint } from '../rooms/configurator';
import { animationLog, lastGesture, resetAnimationLog, resetGestures, resetSharedValues, setReducedMotion, sharedValues } from '../test-utils/gestureMocks';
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
  expect(screen.getByTestId('structure-footprint-s-0').props.strokeWidth).toBe(0);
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
    await act(() => { pinch.onStart!(); pinch.onUpdate!({ scale }); pinch.onEnd!(); });
  };
  /** zoom, tx, ty: the canvas's 2nd, 4th and 5th shared values (hook order), from a fresh registry. */
  const camera = () => ({ zoom: sharedValues[1]!.value as number, tx: sharedValues[3]!.value as number, ty: sharedValues[4]!.value as number });
  beforeEach(() => { resetGestures(); resetSharedValues(); });

  test('zoomable enables pinch and pan; without it they stay off (freeform on)', async () => {
    await render(<FloorPlanCanvas document={document} zoomable />);
    expect(lastGesture('Pinch')!.enabled).toEqual([true]);
    expect(lastGesture('Pan')!.enabled).toEqual([true]);
    resetGestures();
    await render(<FloorPlanCanvas document={document} />);
    expect(lastGesture('Pinch')!.enabled).toEqual([false]);
    expect(lastGesture('Pan')!.enabled).toEqual([false]);
  });
  test('the reset overlay appears after a camera change and resets it; the freeform button is unchanged', async () => {
    const screen = await render(<FloorPlanCanvas document={document} zoomable />);
    expect(screen.queryByTestId('plan-reset-view')).toBeNull();
    expect(screen.queryByText(i18n.t('configurator.resetView'))).toBeNull();
    await pinchTo(2);
    const reset = screen.getByTestId('plan-reset-view');
    expect(reset.props.accessibilityLabel).toBe(i18n.t('configurator.resetView'));
    await fireEvent.press(reset);
    expect(camera()).toEqual({ zoom: 1, tx: 0, ty: 0 });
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
    expect(camera().zoom).toBeGreaterThan(1);
    // The real width arrives: the focus is computed again, so a tap at the centre hits wall 2's midpoint.
    await layout(screen, 300);
    await act(() => (lastGesture('Tap')!.handlers.onEnd as (event: object, success: boolean) => void)({ x: 150, y: 120 }, true));
    expect(onWall).toHaveBeenLastCalledWith(1, expect.closeTo(1.5, 3), expect.any(Number));
    // The user moves away, the same token stays: nothing; a new nonce on the same wall: back on it.
    sharedValues[3]!.value = 0;
    await screen.rerender(<FloorPlanCanvas document={document} zoomable focusWall={{ wall: 1, nonce: 1 }} onWall={onWall} />);
    expect(camera().tx).toBe(0);
    await screen.rerender(<FloorPlanCanvas document={document} zoomable focusWall={{ wall: 1, nonce: 2 }} onWall={onWall} />);
    expect(camera().tx).not.toBe(0);
  });
  test('a width change from 300 to 360 scales the pan offset by 1.2 once the user has moved', async () => {
    const screen = await render(<FloorPlanCanvas document={document} zoomable focusWall={{ wall: 1, nonce: 1 }} />);
    await layout(screen, 300);
    // A pinch ends following the focus.
    await pinchTo(1);
    const { tx, ty } = camera();
    expect(tx).not.toBe(0);
    await layout(screen, 360);
    expect(camera().tx).toBeCloseTo(tx * 1.2, 9);
    expect(camera().ty).toBeCloseTo(ty * 1.2, 9);
  });
  test('followFocus: a width change re-applies the focus until the user pinches; then it only rescales', async () => {
    const focusTx = (screen: Screen, width: number) => {
      const c0 = screen.getByTestId('plan-corner-0').props, c1 = screen.getByTestId('plan-corner-1').props;
      const projection = { origin: [c0.cx, c0.cy] as Vec2, pixelsPerMetre: (c1.cx - c0.cx) / 4 };
      return wallFocusCamera(wallsOf(rectangle(4, 3))[1]!, projection, { width, height: width * 0.8, viewBoxWidth: 600, viewBoxHeight: 480 }).offset[0];
    };
    const screen = await render(<FloorPlanCanvas document={document} zoomable focusWall={{ wall: 1, nonce: 1 }} />);
    await layout(screen, 300);
    expect(camera().tx).toBeCloseTo(focusTx(screen, 300), 9);
    // Still following the focus: the new width focuses again with the new projection.
    await layout(screen, 360);
    expect(camera().tx).toBeCloseTo(focusTx(screen, 360), 9);
    // A pinch ends it: the next width change rescales the offset instead.
    await pinchTo(1.5);
    const { tx, zoom } = camera();
    await layout(screen, 300);
    expect(camera().tx).toBeCloseTo(tx * 300 / 360, 9);
    // A re-focus would have reset the zoom to the focus zoom; the user's pinch zoom stays.
    expect(camera().zoom).toBe(zoom);
  });
  test('the focus animates with timing; with reduced motion it jumps (no animation)', async () => {
    resetAnimationLog();
    await render(<FloorPlanCanvas document={document} zoomable focusWall={{ wall: 1, nonce: 1 }} />);
    expect(animationLog.filter((entry) => entry.kind === 'timing')).toHaveLength(3);
    setReducedMotion(true);
    try {
      resetAnimationLog();
      resetSharedValues();
      await render(<FloorPlanCanvas document={document} zoomable focusWall={{ wall: 1, nonce: 1 }} />);
      expect(animationLog).toEqual([]);
      expect(camera().zoom).toBeGreaterThan(1);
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
