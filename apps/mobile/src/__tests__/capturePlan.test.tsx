import { render } from '@testing-library/react-native';
import { processColor } from 'react-native';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { roomDocument, rectangle } from '../rooms/configurator';
import { colors } from '../theme';
import '../i18n';

jest.mock('react-native-gesture-handler', () => {
  const gesture: object = new Proxy({}, { get: () => () => gesture });
  return { Gesture: { Tap: () => gesture, Pinch: () => gesture, Pan: () => gesture, Simultaneous: () => gesture },
    GestureDetector: jest.requireActual('react-native').View };
});
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: { createAnimatedComponent: (component: unknown) => component },
  useAnimatedProps: (callback: () => unknown) => callback(),
  useSharedValue: (value: number | boolean) => ({ value, get() { return this.value; }, set(next: number | boolean) { this.value = next; } }),
}));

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
