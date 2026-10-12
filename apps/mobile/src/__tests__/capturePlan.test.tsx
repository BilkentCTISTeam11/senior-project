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
